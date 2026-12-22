// acta spawn: one complete firing of a front from its declared
// record. Phase 1 of the spawn strategy: the executor-de-disparo
// checklist and the firing acts a coordinator performs by hand,
// run once, when a coordinator runs the command. Nothing here
// watches, polls a queue, schedules or fires uninvited.
//
// The authority boundary is the first gate: spawn executes only a
// record that carries a named decision (decision.seat and
// decision.ref). Code never decides what is decided; it executes a
// decision the state already signs, and every refusal comes back as
// data naming the gate or act, its reading and the front.
//
// Order: decision-present, then the record's own validation (the
// launcher's sidecar rules plus the config's birth schemas and
// guards, so a record the launcher would refuse at birth fails
// here, earlier and cheaper), then gates 2 to 9, each read fresh
// from its named source, then the firing acts: the deposit deadline,
// the worktree, the sidecar, the birth through the launcher, the
// production proof, and the watchdog specification as data (arming
// the cron stays a coordinator act: the cron surface is outside
// this CLI). The Mechanism 6 stop has one source, the pulse field
// paradaMecanismo6, read at run time; no other path supplies it.

import { spawn as spawnChild, spawnSync, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ActaConfig } from "./config.ts";
import { Acta } from "./store.ts";
import { Log, type LogRecord } from "./log.ts";
import { validate } from "./validate.ts";

export interface SpawnRecord {
  front: string;
  session: string;
  band: string;
  ceiling: number;
  checkpoints: string[];
  work: { task: string; worker: string; class: string; front: string };
  decision: { seat: string; ref: string };
  brief: string;
  briefMd5: string;
  prompt: string;
  promptMd5: string;
  epic: string;
  repo: string;
  worktree: string;
  branch: string;
  base: string;
  report: string;
  depositWindowHours: number;
  launcher: string;
  pulse: string;
  sidecar: string;
  gpg: { binary: string; key: string; boundSeconds: number };
  disk: { volume: string; floorGi: number };
  quota: { file: string; reservePoints: number };
  parallelism: { processPattern: string };
  proof: { transcripts: string; intervalSeconds: number; timeoutSeconds: number };
  watchdog: { offsetMinutes: number; ownerGoal: string; chat: string };
}

export interface GateReading {
  gate: string;
  ok: boolean;
  reading: unknown;
  reason?: string;
}

export interface SpawnRefusal {
  ok: false;
  front: string | null;
  refused: { stage: "record" | "gate" | "act"; name: string };
  reason: string;
  reading?: unknown;
  gates: GateReading[];
  standing: string[];
  residue?: string;
}

export interface SpawnReceipt {
  ok: true;
  front: string;
  session: string;
  firedAt: string;
  decision: { seat: string; ref: string };
  gates: GateReading[];
  deadline: { name: string; dueAt: string };
  worktree: { path: string; branch: string; base: string };
  sidecar: { path: string; md5: string };
  birth: { sessionDeclared: number; workDeclared: number; wrapperPid: number };
  production: ProductionProof;
  watchdog: WatchdogSpec;
}

export type SpawnOutcome = SpawnReceipt | SpawnRefusal;

export interface ProductionReading {
  at: string;
  wrapperAlive: boolean;
  sessionPids: number[];
  transcriptBytes: number;
}

export interface ProductionProof {
  wrapperPid: number;
  transcript: string;
  readings: [ProductionReading, ProductionReading];
}

export interface WatchdogSpec {
  cronId: string;
  runAt: string;
  ownerGoal: string;
  chat: string;
  arming: string;
  body: { front: string; brief: string; report: string; band: string; ceiling: number };
}

export interface SpawnOptions {
  config: ActaConfig;
  configPath: string;
  logPath: string;
  record: unknown;
  env?: NodeJS.ProcessEnv;
  now?: () => Date;
}

const KEBAB = /^[a-z0-9][a-z0-9-]*$/;
const QUOTA_MAX_AGE_MS = 30 * 60 * 1000;
const TETO_MIN = 1;
const TETO_MAX = 8;
const TETO_DEFECT_VALUE = 2;
const TERMINAL = new Set(["deposit", "verified", "verificationFailed", "depositMissed"]);

const text = (v: unknown): v is string => typeof v === "string" && v !== "";
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const obj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const md5 = (bytes: string | Buffer) => createHash("md5").update(bytes).digest("hex");

// The fields the firing needs, each read from the record, none
// invented at run time. [path, kind]; kind "text" is a non-empty
// string, "number" a finite number, "positive" a number above 0.
const REQUIRED: [string, "text" | "number" | "positive"][] = [
  ["front", "text"], ["session", "text"], ["band", "text"], ["ceiling", "number"],
  ["work.task", "text"], ["work.worker", "text"], ["work.class", "text"], ["work.front", "text"],
  ["brief", "text"], ["briefMd5", "text"], ["prompt", "text"], ["promptMd5", "text"],
  ["epic", "text"], ["repo", "text"], ["worktree", "text"], ["branch", "text"], ["base", "text"],
  ["report", "text"], ["depositWindowHours", "positive"], ["launcher", "text"],
  ["pulse", "text"], ["sidecar", "text"],
  ["gpg.binary", "text"], ["gpg.key", "text"], ["gpg.boundSeconds", "positive"],
  ["disk.volume", "text"], ["disk.floorGi", "number"],
  ["quota.file", "text"], ["quota.reservePoints", "number"],
  ["parallelism.processPattern", "text"],
  ["proof.transcripts", "text"], ["proof.intervalSeconds", "positive"], ["proof.timeoutSeconds", "positive"],
  ["watchdog.offsetMinutes", "number"], ["watchdog.ownerGoal", "text"], ["watchdog.chat", "text"],
];

function at(record: Record<string, unknown>, path: string): unknown {
  return path.split(".").reduce<unknown>((v, k) => (obj(v) ? v[k] : undefined), record);
}

// The sidecar's standing shape: the record's sidecar fields and
// nothing else, keys sorted the way the coordinator stages them.
export function sidecarOf(r: SpawnRecord): string {
  const w = r.work;
  return JSON.stringify({
    band: r.band,
    ceiling: r.ceiling,
    checkpoints: r.checkpoints,
    front: r.front,
    session: r.session,
    work: { class: w.class, front: w.front, task: w.task, worker: w.worker },
  });
}

function birthPayloads(r: SpawnRecord) {
  return {
    sessionDeclared: { session: r.session, front: r.front, checkpoints: r.checkpoints, band: r.band, ceiling: r.ceiling },
    workDeclared: { task: r.work.task, worker: r.work.worker, class: r.work.class, front: r.work.front },
  };
}

// Gate 1. The authority boundary: no named decision, no firing.
function decisionPresent(raw: unknown): GateReading {
  const d = obj(raw) ? raw.decision : undefined;
  const missing: string[] = [];
  if (!obj(d)) missing.push("decision");
  else {
    if (!text(d.seat)) missing.push("decision.seat");
    if (!text(d.ref)) missing.push("decision.ref");
  }
  return missing.length === 0
    ? { gate: "decision-present", ok: true, reading: d }
    : {
        gate: "decision-present",
        ok: false,
        reading: d ?? null,
        reason: `the record carries no named decision: ${missing.join(", ")} missing; spawn never treats a briefed front as a decided front`,
      };
}

// The record's own validation: every field present, the launcher's
// sidecar rules, and the birth payloads against the config's own
// schemas, seats and guards over the current fold.
function recordProblems(raw: Record<string, unknown>, config: ActaConfig, records: LogRecord[], logPath: string): string[] {
  const problems: string[] = [];
  for (const [path, kind] of REQUIRED) {
    const v = at(raw, path);
    if (kind === "text" ? !text(v) : kind === "number" ? !num(v) : !(num(v) && v > 0)) {
      problems.push(`${path} is missing or not ${kind === "text" ? "a non-empty string" : kind === "number" ? "a number" : "a positive number"}`);
    }
  }
  const ck = raw.checkpoints;
  if (!Array.isArray(ck) || ck.length < 3 || ck.length > 6) {
    problems.push(`checkpoints: a session declares 3 to 6, not ${Array.isArray(ck) ? ck.length : JSON.stringify(ck ?? null)}`);
  } else {
    ck.forEach((n, i) => {
      if (typeof n !== "string" || !KEBAB.test(n)) problems.push(`checkpoint ${JSON.stringify(n)} is not kebab-case`);
      else if (ck.indexOf(n) !== i) problems.push(`checkpoint ${JSON.stringify(n)} is declared twice`);
    });
  }
  if (problems.length > 0) return problems;
  const r = raw as unknown as SpawnRecord;
  const payloads = birthPayloads(r);
  const launcher = config.seats["launcher"];
  if (!launcher) return ["the config declares no launcher seat; the birth cannot be written"];
  let state: Record<string, unknown>;
  try {
    state = Acta.replay(config, records).state as Record<string, unknown>;
  } catch (caught) {
    return [`the fold failed: ${(caught as Error).message}`];
  }
  for (const [name, payload] of Object.entries(payloads)) {
    const decl = config.transitions[name];
    if (!decl) {
      problems.push(`the config declares no ${name} transition; the birth cannot be written`);
      continue;
    }
    if (!decl.seats.includes("launcher")) problems.push(`the launcher seat may not emit ${name}`);
    const checked = validate(payload, decl.input);
    if (!checked.ok) problems.push(`${name} payload refused by the config schema: ${checked.errors.join("; ")}`);
    else if (decl.guard) {
      const verdict = decl.guard(structuredClone(state[decl.slice]), structuredClone(payload), {
        state: structuredClone(state),
        seat: "launcher",
        transition: name,
        version: records.length,
        // The same paths the commit would carry, because the
        // store below is built from this very logPath. A dry
        // validation with a poorer context than the commit
        // proves a different program.
        logPath,
        deadlinesPath: logPath + ".deadlines.json",
      });
      if (verdict !== true) problems.push(`${name} refused by the config guard: ${verdict}`);
    }
  }
  return problems;
}

function readPulse(path: string): Record<string, unknown> | string {
  try {
    const p = JSON.parse(readFileSync(path, "utf8"));
    return obj(p) ? p : `pulse ${path} is not a JSON object`;
  } catch (caught) {
    return `pulse ${path} unreadable: ${(caught as Error).message}`;
  }
}

function namesFiring(v: unknown, r: SpawnRecord): boolean {
  if (typeof v === "string") return v === r.front || v === r.session;
  if (obj(v)) return [v.frente, v.front, v.disparo, v.session, v.sessao].some((x) => x === r.front || x === r.session);
  return false;
}

// Gate 2. paradaMecanismo6, the stop's single source. Accepted
// shapes: false/null (no stop), true (stop), a string ("inativa"
// and its kin mean no stop, anything else stands as a stop), or an
// object whose ativa/active/ativo flag (or status) says whether it
// stands, with an optional named resolution (resolucao/resolution)
// that passes the gate when it names this firing. Absent or
// undeterminable: the source is unreadable, and the gate fails.
function mechanism6Stop(pulse: Record<string, unknown> | string, r: SpawnRecord): GateReading {
  const gate = "mechanism6-stop";
  if (typeof pulse === "string") return { gate, ok: false, reading: null, reason: `source unreadable: ${pulse}` };
  if (!("paradaMecanismo6" in pulse)) {
    return { gate, ok: false, reading: null, reason: "source unreadable: the pulse carries no paradaMecanismo6 field" };
  }
  const v = pulse.paradaMecanismo6;
  let stands: boolean | undefined;
  let resolution: unknown;
  if (v === false || v === null) stands = false;
  else if (v === true) stands = true;
  else if (typeof v === "string") stands = !/^(inativa|inativo|inactive|off|false|none|nenhuma)$/i.test(v.trim());
  else if (obj(v)) {
    const flag = v.ativa ?? v.active ?? v.ativo;
    if (typeof flag === "boolean") stands = flag;
    else if (typeof v.status === "string") stands = /^(ativa|ativo|active|parada|stopped)$/i.test(v.status);
    resolution = v.resolucao ?? v.resolution;
  }
  if (stands === undefined) {
    return { gate, ok: false, reading: v, reason: "source unreadable: paradaMecanismo6 has no determinable standing" };
  }
  if (!stands) return { gate, ok: true, reading: v };
  if (namesFiring(resolution, r)) {
    return { gate, ok: true, reading: v, reason: `the stop stands and its named resolution is this firing (${r.front})` };
  }
  return { gate, ok: false, reading: v, reason: "the Mechanism 6 stop stands in the pulse; every spawn is refused" };
}

// Gate 3. bloqueiosCorrecao: no standing entry for the epic.
function correctionBlock(pulse: Record<string, unknown> | string, r: SpawnRecord): GateReading {
  const gate = "correction-block";
  if (typeof pulse === "string") return { gate, ok: false, reading: null, reason: `source unreadable: ${pulse}` };
  const v = pulse.bloqueiosCorrecao;
  if (v === undefined) return { gate, ok: false, reading: null, reason: "source unreadable: the pulse carries no bloqueiosCorrecao field" };
  const resolved = (e: Record<string, unknown>) =>
    e.resolvido === true || e.resolved === true || (typeof e.status === "string" && /^(resolvido|resolved|fechado|closed)$/i.test(e.status));
  let standing: unknown[];
  if (v === null) standing = [];
  else if (Array.isArray(v)) {
    standing = v.filter((e) => e === r.epic || (obj(e) && (e.epico ?? e.epic) === r.epic && !resolved(e)));
  } else if (obj(v)) {
    const e = v[r.epic];
    standing = e === undefined || e === null || e === false || (obj(e) && resolved(e)) ? [] : [e];
  } else {
    return { gate, ok: false, reading: v, reason: "source unreadable: bloqueiosCorrecao is neither a list nor a map" };
  }
  return standing.length === 0
    ? { gate, ok: true, reading: { epic: r.epic, standing: [] } }
    : { gate, ok: false, reading: { epic: r.epic, standing }, reason: `a correction block stands for the epic ${r.epic}` };
}

// Gate 4. The brief and prompt at the record's paths, hashes conferred.
function briefAndPrompt(r: SpawnRecord): GateReading {
  const gate = "brief-and-prompt";
  const reading: Record<string, unknown> = {};
  for (const [name, path, want] of [["brief", r.brief, r.briefMd5], ["prompt", r.prompt, r.promptMd5]] as const) {
    if (!existsSync(path)) return { gate, ok: false, reading, reason: `the ${name} is missing at ${path}` };
    const got = md5(readFileSync(path));
    reading[name] = { path, md5: got, expected: want };
    if (got !== want) return { gate, ok: false, reading, reason: `the ${name} at ${path} is stale or moved: md5 ${got}, the record carries ${want}` };
  }
  return { gate, ok: true, reading };
}

function diskFreeGi(volume: string): number | string {
  const out = spawnSync("df", ["-k", volume], { encoding: "utf8" });
  if (out.status !== 0) return `df -k ${volume} failed: ${(out.stderr || "").trim() || `rc ${out.status}`}`;
  const fields = out.stdout.trim().split("\n")[1]?.trim().split(/\s+/) ?? [];
  const kib = Number(fields[3]);
  return Number.isFinite(kib) ? kib / 1024 / 1024 : `df -k ${volume} printed no available column`;
}

// Gate 5. The median of three readings against the floor.
function diskFloor(r: SpawnRecord): GateReading {
  const gate = "disk-floor";
  const readings: number[] = [];
  for (let i = 0; i < 3; i++) {
    const g = diskFreeGi(r.disk.volume);
    if (typeof g === "string") return { gate, ok: false, reading: { readings }, reason: `source unreadable: ${g}` };
    readings.push(Number(g.toFixed(2)));
  }
  const median = [...readings].sort((a, b) => a - b)[1];
  const reading = { volume: r.disk.volume, readingsGi: readings, medianGi: median, floorGi: r.disk.floorGi };
  return median >= r.disk.floorGi
    ? { gate, ok: true, reading }
    : { gate, ok: false, reading, reason: `the disk median ${median} Gi is below the floor of ${r.disk.floorGi} Gi` };
}

// Gate 6. The decisive probe, bound on the gpg process itself; only
// rc 0 passes, a timeout is unproven (never cold) and fails.
function gpgProbe(r: SpawnRecord): GateReading {
  const gate = "gpg-probe";
  const started = Date.now();
  const out = spawnSync(r.gpg.binary, ["--batch", "--pinentry-mode", "error", "-u", r.gpg.key, "--sign"], {
    input: "x",
    timeout: r.gpg.boundSeconds * 1000,
    killSignal: "SIGKILL",
    stdio: ["pipe", "ignore", "pipe"],
  });
  const elapsedMs = Date.now() - started;
  const code = (out.error as NodeJS.ErrnoException | undefined)?.code;
  const reading = { binary: r.gpg.binary, boundSeconds: r.gpg.boundSeconds, rc: out.status, signal: out.signal, elapsedMs };
  if (code === "ETIMEDOUT") {
    return { gate, ok: false, reading: { ...reading, verdict: "unproven" }, reason: `unproven: the probe did not return inside its ${r.gpg.boundSeconds} s bound` };
  }
  if (out.error) return { gate, ok: false, reading: { ...reading, verdict: "failed" }, reason: `the probe could not run: ${out.error.message}` };
  return out.status === 0
    ? { gate, ok: true, reading: { ...reading, verdict: "passed" } }
    : { gate, ok: false, reading: { ...reading, verdict: "failed" }, reason: `the probe returned rc ${out.status}${out.signal ? ` (${out.signal})` : ""}` };
}

// Gate 7. The quota file: HTTP 200, fresh, headroom for the band.
// Headroom stands when the five-hour utilization leaves the record's
// reserve of points unallocated and the seven-day window is not spent.
function quotaHeadroom(r: SpawnRecord, now: Date): GateReading {
  const gate = "quota-headroom";
  let body: string;
  let mtime: Date;
  try {
    body = readFileSync(r.quota.file, "utf8");
    mtime = statSync(r.quota.file).mtime;
  } catch (caught) {
    return { gate, ok: false, reading: null, reason: `source unreadable: ${(caught as Error).message}` };
  }
  const ageMinutes = Number(((now.getTime() - mtime.getTime()) / 60000).toFixed(1));
  const five = Number(body.match(/five_hour utilization:\s*([0-9.]+)/)?.[1]);
  const seven = Number(body.match(/seven_day utilization:\s*([0-9.]+)/)?.[1]);
  const http200 = /^HTTP 200\b/m.test(body);
  const reading = { file: r.quota.file, http200, ageMinutes, fiveHour: five, sevenDay: seven, reservePoints: r.quota.reservePoints, band: r.band };
  if (!http200) return { gate, ok: false, reading, reason: "the quota file carries no HTTP 200 line" };
  if (now.getTime() - mtime.getTime() >= QUOTA_MAX_AGE_MS) return { gate, ok: false, reading, reason: `the quota file is stale: ${ageMinutes} minutes old, the limit is 30` };
  if (!Number.isFinite(five) || !Number.isFinite(seven)) return { gate, ok: false, reading, reason: "source unreadable: the quota file carries no utilization readings" };
  if (five > 100 - r.quota.reservePoints) return { gate, ok: false, reading, reason: `no headroom for the band ${r.band}: five-hour utilization ${five} leaves less than ${r.quota.reservePoints} points` };
  if (seven >= 100) return { gate, ok: false, reading, reason: `no headroom for the band ${r.band}: the seven-day window is spent (${seven})` };
  return { gate, ok: true, reading };
}

// Sessions declared in the log with no terminal record against them.
function liveSessions(records: LogRecord[]): { session: string; front: string }[] {
  const declared = new Map<string, string>();
  const ended = new Set<string>();
  for (const rec of records) {
    const p = (obj(rec.payload) ? rec.payload : {}) as Record<string, unknown>;
    if (rec.transition === "sessionDeclared" && text(p.session)) declared.set(p.session, text(p.front) ? p.front : p.session);
    if (TERMINAL.has(rec.transition)) {
      if (text(p.session)) ended.add(p.session);
      if (text(p.deadline) && p.deadline.endsWith("-deposit")) ended.add(p.deadline.slice(0, -"-deposit".length));
    }
  }
  return [...declared].filter(([s]) => !ended.has(s)).map(([session, front]) => ({ session, front }));
}

function processCount(pattern: string): number | string {
  const out = spawnSync("pgrep", ["-f", pattern], { encoding: "utf8" });
  if (out.status === 1) return 0;
  if (out.status !== 0) return `pgrep -f failed: rc ${out.status}`;
  return out.stdout.split("\n").filter((l) => l && Number(l) !== process.pid).length;
}

// Gate 8. Live build sessions, from the fold and the process
// evidence, below tetoParalelismo read from the pulse at run time.
function parallelism(pulse: Record<string, unknown> | string, r: SpawnRecord, records: LogRecord[]): GateReading {
  const gate = "parallelism";
  if (typeof pulse === "string") return { gate, ok: false, reading: null, reason: `source unreadable: ${pulse}` };
  const raw = obj(pulse.tetoParalelismo) ? (pulse.tetoParalelismo.valor ?? pulse.tetoParalelismo.value) : pulse.tetoParalelismo;
  if (!num(raw)) return { gate, ok: false, reading: { tetoParalelismo: raw ?? null }, reason: "source unreadable: the pulse carries no numeric tetoParalelismo" };
  const inBounds = Number.isInteger(raw) && raw >= TETO_MIN && raw <= TETO_MAX;
  const ceiling = inBounds ? raw : TETO_DEFECT_VALUE;
  const fold = liveSessions(records);
  const processes = processCount(r.parallelism.processPattern);
  if (typeof processes === "string") return { gate, ok: false, reading: { fold: fold.length }, reason: `source unreadable: ${processes}` };
  const live = Math.max(fold.length, processes);
  const reading = {
    tetoParalelismo: raw,
    ceiling,
    ...(inBounds ? {} : { defect: `tetoParalelismo ${raw} is outside the sanity bounds ${TETO_MIN} to ${TETO_MAX}; counted as ${TETO_DEFECT_VALUE}` }),
    liveFromFold: fold.map((s) => s.session),
    liveFromProcesses: processes,
    live,
  };
  return live < ceiling
    ? { gate, ok: true, reading }
    : { gate, ok: false, reading, reason: `the parallelism ceiling is reached: ${live} live build sessions against a ceiling of ${ceiling}` };
}

// Gate 9. No live session for this front, no worktree at the path.
function noDoubleFire(r: SpawnRecord, records: LogRecord[]): GateReading {
  const gate = "no-double-fire";
  const live = liveSessions(records).filter((s) => s.front === r.front || s.session === r.session);
  const worktreeStands = existsSync(r.worktree);
  const reading = { liveForFront: live.map((s) => s.session), worktree: r.worktree, worktreeStands };
  if (live.length > 0) return { gate, ok: false, reading, reason: `a live session stands for the front ${r.front}: ${live.map((s) => s.session).join(", ")}` };
  if (worktreeStands) return { gate, ok: false, reading, reason: `a worktree already stands at ${r.worktree}` };
  return { gate, ok: true, reading };
}

function ddmm(d: Date): string {
  return String(d.getDate()).padStart(2, "0") + String(d.getMonth() + 1).padStart(2, "0");
}

export function watchdogSpec(r: SpawnRecord, firedAt: Date): WatchdogSpec {
  return {
    cronId: `mandato-verificacao-${r.front}-${ddmm(firedAt)}`,
    runAt: new Date(firedAt.getTime() + r.watchdog.offsetMinutes * 60000).toISOString(),
    ownerGoal: r.watchdog.ownerGoal,
    chat: r.watchdog.chat,
    arming: "a coordinator act in phase 1: the cron surface lives outside the Acta CLI, which neither reads nor writes it; the firing is not complete in the coordinator's records until she arms this spec",
    body: { front: r.front, brief: r.brief, report: r.report, band: r.band, ceiling: r.ceiling },
  };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function childPids(pid: number): number[] {
  const out = spawnSync("pgrep", ["-P", String(pid)], { encoding: "utf8" });
  return out.status === 0 ? out.stdout.split("\n").filter(Boolean).map(Number) : [];
}

function newestTranscript(dir: string, since: number): string | null {
  if (!existsSync(dir)) return null;
  let best: { path: string; mtime: number } | null = null;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const s = statSync(path);
    if (s.isFile() && s.mtimeMs >= since && (!best || s.mtimeMs > best.mtime)) best = { path, mtime: s.mtimeMs };
  }
  return best?.path ?? null;
}

export async function spawnFront(opts: SpawnOptions): Promise<SpawnOutcome> {
  const { config, record: raw } = opts;
  const now = opts.now ?? (() => new Date());
  const configPath = resolve(opts.configPath);
  const logPath = resolve(opts.logPath);
  const gates: GateReading[] = [];
  const standing: string[] = [];
  const front = obj(raw) && text(raw.front) ? raw.front : null;
  const refuse = (stage: SpawnRefusal["refused"]["stage"], name: string, reason: string, reading?: unknown, residue?: string): SpawnRefusal => ({
    ok: false,
    front,
    refused: { stage, name },
    reason,
    ...(reading === undefined ? {} : { reading }),
    gates,
    standing: [...standing],
    ...(residue ? { residue } : {}),
  });

  const decision = decisionPresent(raw);
  gates.push(decision);
  if (!decision.ok) return refuse("gate", decision.gate, decision.reason!, decision.reading);

  let records: LogRecord[];
  try {
    records = new Log(logPath).readAll();
  } catch (caught) {
    return refuse("record", "fold", `source unreadable: the log ${logPath} failed to read: ${(caught as Error).message}`);
  }
  const problems = recordProblems(raw as Record<string, unknown>, config, records, logPath);
  if (problems.length > 0) return refuse("record", "record-valid", `the record is refused before any act: ${problems.join("; ")}`, { problems });
  const r = raw as unknown as SpawnRecord;

  const pulse = readPulse(r.pulse);
  const checklist: (() => GateReading)[] = [
    () => mechanism6Stop(pulse, r),
    () => correctionBlock(pulse, r),
    () => briefAndPrompt(r),
    () => diskFloor(r),
    () => gpgProbe(r),
    () => quotaHeadroom(r, now()),
    () => parallelism(pulse, r, records),
    () => noDoubleFire(r, records),
  ];
  for (const run of checklist) {
    const reading = run();
    gates.push(reading);
    if (!reading.ok) return refuse("gate", reading.gate, reading.reason!, reading.reading);
  }

  // Act 1. The deposit deadline, registered before birth.
  const firedAt = now();
  const deadline = {
    name: `${r.session}-deposit`,
    dueAt: new Date(firedAt.getTime() + r.depositWindowHours * 3600000).toISOString(),
  };
  const acta = new Acta(config, { logPath });
  const registered = acta.registerDeadline({
    name: deadline.name,
    dueAt: deadline.dueAt,
    awaiting: "deposit",
    matchPayload: { session: r.session },
    expiryTransition: "depositMissed",
    seat: "watcher",
  });
  await acta.settle();
  if (!registered.ok) return refuse("act", "deposit-deadline", `the deposit deadline was refused; no birth follows: ${registered.reason}`, registered);
  standing.push(`deposit deadline ${deadline.name} registered, due ${deadline.dueAt}`);
  const residue = `the deadline ${deadline.name} stands registered with no birth; it expires as depositMissed at ${deadline.dueAt} unless the coordinator discharges it`;

  // Act 2. The worktree, cut from the base on the branch.
  try {
    execFileSync("git", ["-C", r.repo, "worktree", "add", "-b", r.branch, r.worktree, r.base], { stdio: "pipe" });
  } catch (caught) {
    const e = caught as { stderr?: Buffer; message: string };
    return refuse("act", "worktree", `the worktree was not cut: ${(e.stderr?.toString() || e.message).trim()}`, { repo: r.repo, worktree: r.worktree, branch: r.branch, base: r.base }, residue);
  }
  standing.push(`worktree ${r.worktree} cut on ${r.branch} from ${r.base}`);

  // Act 3. The sidecar, staged and read back by hash.
  const staged = sidecarOf(r);
  const want = md5(staged);
  try {
    writeFileSync(r.sidecar, staged, "utf8");
  } catch (caught) {
    return refuse("act", "sidecar", `the sidecar was not staged at ${r.sidecar}: ${(caught as Error).message}`, undefined, residue);
  }
  standing.push(`sidecar staged at ${r.sidecar}`);
  const got = md5(readFileSync(r.sidecar));
  if (got !== want) return refuse("act", "sidecar", `the staged sidecar's md5 ${got} does not match the staging ${want}; no birth`, { want, got }, residue);

  // Act 4. The birth through the launcher, detached, read back.
  const env = { ...(opts.env ?? process.env), ACTA_HOOK_LOG: logPath, ACTA_HOOK_CONFIG: configPath };
  const wrapper = spawnChild("bash", [r.launcher, r.session, r.worktree, r.prompt, r.report, r.sidecar], {
    detached: true,
    stdio: "ignore",
    env,
  });
  let exit: number | null | undefined;
  wrapper.on("exit", (code) => (exit = code));
  wrapper.on("error", () => (exit = exit ?? -1));
  wrapper.unref();
  const wrapperPid = wrapper.pid ?? -1;
  const deadlineMs = Date.now() + r.proof.timeoutSeconds * 1000;
  const payloads = birthPayloads(r);
  let birth: { sessionDeclared: number; workDeclared: number } | null = null;
  while (Date.now() < deadlineMs) {
    const recs = new Log(logPath).readAll();
    const sd = recs.find((x) => x.transition === "sessionDeclared" && x.seat === "launcher" && (x.payload as { session?: string })?.session === r.session);
    const wd = sd && recs.find((x) => x.seq > sd.seq && x.transition === "workDeclared" && x.seat === "launcher" && (x.payload as { task?: string })?.task === payloads.workDeclared.task);
    if (sd && wd) {
      birth = { sessionDeclared: sd.seq, workDeclared: wd.seq };
      break;
    }
    if (exit !== undefined) break;
    await sleep(200);
  }
  if (!birth) {
    return refuse("act", "birth", exit !== undefined
      ? `the launcher exited ${exit} before the birth read back (sessionDeclared then workDeclared under the launcher seat); its refusal is in the operation's hook.log`
      : `the birth did not read back from the log within ${r.proof.timeoutSeconds} s`, { wrapperPid, exit: exit ?? null }, residue);
  }
  standing.push(`birth written: sessionDeclared seq ${birth.sessionDeclared}, workDeclared seq ${birth.workDeclared}`);

  // Act 5. The production proof: two readings of the wrapper, the
  // session process and the transcript, the transcript growing.
  let transcript: string | null = null;
  while (Date.now() < deadlineMs && !transcript) {
    transcript = newestTranscript(r.proof.transcripts, firedAt.getTime() - 1000);
    if (!transcript) await sleep(250);
  }
  if (!transcript) {
    return refuse("act", "production-proof", `no transcript appeared under ${r.proof.transcripts} within ${r.proof.timeoutSeconds} s`, { wrapperPid, wrapperAlive: alive(wrapperPid) });
  }
  const read = (): ProductionReading => ({
    at: new Date().toISOString(),
    wrapperAlive: alive(wrapperPid),
    sessionPids: childPids(wrapperPid),
    transcriptBytes: existsSync(transcript!) ? statSync(transcript!).size : -1,
  });
  const first = read();
  await sleep(r.proof.intervalSeconds * 1000);
  const second = read();
  const production: ProductionProof = { wrapperPid, transcript, readings: [first, second] };
  const proven = first.wrapperAlive && second.wrapperAlive && first.sessionPids.length > 0 && second.sessionPids.length > 0 && second.transcriptBytes > first.transcriptBytes;
  if (!proven) return refuse("act", "production-proof", "production is not proven: the wrapper and the session must stand alive in both readings and the transcript must grow between them", production);
  standing.push(`production proven: wrapper ${wrapperPid}, transcript ${first.transcriptBytes} -> ${second.transcriptBytes} bytes`);

  // Act 6. The watchdog specification, as data.
  return {
    ok: true,
    front: r.front,
    session: r.session,
    firedAt: firedAt.toISOString(),
    decision: r.decision,
    gates,
    deadline,
    worktree: { path: r.worktree, branch: r.branch, base: r.base },
    sidecar: { path: r.sidecar, md5: got },
    birth: { ...birth, wrapperPid },
    production,
    watchdog: watchdogSpec(r, firedAt),
  };
}
