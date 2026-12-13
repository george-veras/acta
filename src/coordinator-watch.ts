// acta coordinator-watch: one reading of the watch over the
// coordinator. Two nets, each copied from a shape the house already
// runs for sessions, each writing only its own watcher-seat
// transition through the core:
//
// Net one, the deadline on the declaration. Fold the work slice; a
// coordinator-class declaration that still stands declared (no
// workDeposited closed it), whose effective due instant has passed
// (its payload's dueAt, else its record instant plus the context's
// defaultWindowMinutes), and that carries no miss yet, earns one
// workMissed. A deposit that lands after the due instant but before
// the reading closes the declaration and earns no miss: the cadence
// the operation runs this command on is the lag bound.
//
// Net two, reconciliation against mechanical evidence. Read the
// context's sources (commits in the build clones, the repository's
// remote branches or the prCommand's pull requests, front-naming
// artifact files), name each item's front by the house naming, and
// write one workUndeclared for every item whose front no
// workDeclared or sessionDeclared in the log names. A source that
// cannot be read fails closed: it is named unreadable in the
// outcome, writes nothing, and the other sources still complete.
//
// The authority boundary: this module proposes workMissed and
// workUndeclared under the watcher seat, nothing else. It never
// writes a declaration or a deposit, never clears a miss or a
// finding, and blocks nothing. It runs once, when its operation runs
// it; the cadence is the operation's configuration, never a constant
// here. Every number it uses comes from the context.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import type { ActaConfig } from "./config.ts";
import { Acta } from "./store.ts";
import { Log, type LogRecord } from "./log.ts";

export interface WatchContext {
  defaultWindowMinutes: number;
  clones: string[];
  repo: string;
  prCommand?: string;
  artifactRoots: string[];
  lookbackDays: number;
}

export type EvidenceKind = "commit" | "branch" | "pull-request" | "artifact";

export interface EvidenceItem {
  evidence: EvidenceKind;
  ref: string;
  front: string;
  names: string[];
  at: string;
  source: string;
}

export interface SourceReading {
  source: "log" | "clone" | "remote-branches" | "pull-requests" | "artifacts";
  target: string;
  readable: boolean;
  items?: number;
  reason?: string;
}

export interface MissWritten {
  task: string;
  worker?: string;
  front?: string;
  declaredSeq: number;
  dueAt: string;
  form: "payload-dueAt" | "default-window";
  seq?: number;
  version?: number;
  refused?: string;
}

export interface FindingWritten {
  evidence: EvidenceKind;
  ref: string;
  front: string;
  at: string;
  seq?: number;
  version?: number;
  refused?: string;
}

export interface WatchReading {
  ok: boolean;
  command: "coordinator-watch";
  readingAt: string;
  sources: SourceReading[];
  unreadable: string[];
  misses: MissWritten[];
  findings: FindingWritten[];
}

export interface WatchRefusal {
  ok: false;
  command: "coordinator-watch";
  refusal: "context";
  reason: string;
}

export type WatchOutcome = WatchReading | WatchRefusal;

export interface WatchOptions {
  config: ActaConfig;
  logPath: string;
  context: unknown;
  now?: () => Date;
}

const WATCHER = "watcher";
const ARTIFACT = /^(acta-.+)-(brief\.md|prompt\.txt|report\.md|declared\.json)$/;

const home = (p: string) => (p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);
const lines = (s: string) => s.split("\n").filter(Boolean);

// The house naming: a branch feat/<stem> (local, or under a remote)
// names the front acta-<stem>, or the stem itself when it already
// carries the prefix (the early branches feat/acta-inspect and
// feat/acta-serve); a worktree directory acta-<front> names itself.
export function frontOfBranch(ref: string): string | null {
  const m = /^(?:[^/]+\/)?feat\/(.+)$/.exec(ref);
  if (!m) return null;
  return m[1].startsWith("acta-") ? m[1] : `acta-${m[1]}`;
}

export function frontOfWorktree(path: string): string | null {
  const name = basename(resolve(path));
  return name.startsWith("acta-") ? name : null;
}

export function frontOfArtifact(file: string): string | null {
  const m = ARTIFACT.exec(file);
  return m ? m[1] : null;
}

export function contextProblem(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return "the context is not a JSON object";
  const c = raw as Record<string, unknown>;
  const positive = (k: string) => (typeof c[k] === "number" && (c[k] as number) > 0 ? null : `${k} must be a positive number`);
  const paths = (k: string) =>
    Array.isArray(c[k]) && (c[k] as unknown[]).every((p) => typeof p === "string" && p.length > 0)
      ? null
      : `${k} must be a list of paths`;
  return (
    positive("defaultWindowMinutes") ??
    positive("lookbackDays") ??
    paths("clones") ??
    paths("artifactRoots") ??
    (typeof c.repo === "string" && c.repo.length > 0 ? null : "repo must be a path") ??
    (c.prCommand === undefined || (typeof c.prCommand === "string" && c.prCommand.length > 0)
      ? null
      : "prCommand, when named, must be a command string")
  );
}

function git(dir: string, args: string[]): string {
  const out = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  if (out.error) throw new Error(`git could not run in ${dir}: ${out.error.message}`);
  if (out.status !== 0) {
    throw new Error(`git ${args[0]} failed in ${dir}: ${(out.stderr || "").trim() || `exit ${out.status}`}`);
  }
  return out.stdout;
}

interface CommitSeen {
  at: string;
  names: string[];
  source: string;
}

// One clone: the commits on its checked-out branch that the base
// (main, origin/main) does not carry, named by the branch and the
// worktree directory; and, once per repository, the commits on every
// local feat/<stem> branch the base does not carry.
function readClone(path: string, since: string, sinceMs: number, commonDirs: Set<string>, seen: Map<string, CommitSeen>): number {
  if (!existsSync(path)) throw new Error(`no clone at ${path}`);
  git(path, ["rev-parse", "--show-toplevel"]);
  const common = resolve(path, git(path, ["rev-parse", "--git-common-dir"]).trim());
  const base = lines(git(path, ["for-each-ref", "--format=%(refname)", "refs/heads/main", "refs/remotes/origin/main"]));
  const not = base.length ? ["--not", ...base] : [];
  let count = 0;
  const scan = (rev: string, names: string[]) => {
    for (const line of lines(git(path, ["log", rev, `--since=${since}`, "--format=%H%x09%cI", ...not]))) {
      const [sha, at] = line.split("\t");
      if (Date.parse(at) < sinceMs) continue;
      count++;
      const prior = seen.get(sha);
      if (prior) {
        for (const n of names) if (!prior.names.includes(n)) prior.names.push(n);
      } else {
        seen.set(sha, { at, names: [...names], source: path });
      }
    }
  };
  const head = git(path, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  const headNames = [frontOfBranch(head), frontOfWorktree(path)].filter((n): n is string => n !== null);
  if (headNames.length) scan("HEAD", [...new Set(headNames)]);
  if (!commonDirs.has(common)) {
    commonDirs.add(common);
    for (const branch of lines(git(path, ["for-each-ref", "--format=%(refname:short)", "refs/heads/feat/"]))) {
      scan(`refs/heads/${branch}`, [frontOfBranch(branch)!]);
    }
  }
  return count;
}

function readRemoteBranches(repo: string, sinceMs: number): EvidenceItem[] {
  if (!existsSync(repo)) throw new Error(`no repository at ${repo}`);
  const items: EvidenceItem[] = [];
  for (const line of lines(git(repo, ["for-each-ref", "--format=%(refname:short)%09%(committerdate:iso-strict)", "refs/remotes/"]))) {
    const [ref, at] = line.split("\t");
    const front = frontOfBranch(ref);
    if (!front || Date.parse(at) < sinceMs) continue;
    items.push({ evidence: "branch", ref, front, names: [front], at, source: repo });
  }
  return items;
}

function readPullRequests(command: string, sinceMs: number): EvidenceItem[] {
  const out = spawnSync("/bin/sh", ["-c", command], { encoding: "utf8", timeout: 120000 });
  if (out.error) throw new Error(`prCommand could not run: ${out.error.message}`);
  if (out.status !== 0) throw new Error(`prCommand exited ${out.status}: ${(out.stderr || "").trim()}`);
  let list: unknown;
  try {
    list = JSON.parse(out.stdout);
  } catch {
    throw new Error("prCommand printed output that is not JSON");
  }
  if (!Array.isArray(list)) throw new Error("prCommand printed JSON that is not a list");
  const items: EvidenceItem[] = [];
  for (const pr of list as Record<string, unknown>[]) {
    if (
      typeof pr !== "object" || pr === null ||
      typeof pr.number !== "number" || typeof pr.headRefName !== "string" ||
      typeof pr.createdAt !== "string" || Number.isNaN(Date.parse(pr.createdAt))
    ) {
      throw new Error(`prCommand printed an unreadable pull request: ${JSON.stringify(pr)}`);
    }
    const front = frontOfBranch(pr.headRefName);
    if (!front || Date.parse(pr.createdAt) < sinceMs) continue;
    items.push({ evidence: "pull-request", ref: String(pr.number), front, names: [front], at: pr.createdAt, source: command });
  }
  return items;
}

function readArtifacts(root: string, sinceMs: number): EvidenceItem[] {
  if (!existsSync(root) || !statSync(root).isDirectory()) throw new Error(`no artifact directory at ${root}`);
  const items: EvidenceItem[] = [];
  for (const file of readdirSync(root)) {
    const front = frontOfArtifact(file);
    if (!front) continue;
    const path = join(root, file);
    const stat = statSync(path);
    if (!stat.isFile() || stat.mtimeMs < sinceMs) continue;
    items.push({ evidence: "artifact", ref: path, front, names: [front], at: stat.mtime.toISOString(), source: root });
  }
  return items;
}

interface WorkRecord {
  task?: string;
  kind?: string;
  worker?: string;
  class?: string;
  front?: string;
  status: string;
  evidence?: string;
  ref?: string;
}

export async function coordinatorWatch(opts: WatchOptions): Promise<WatchOutcome> {
  const problem = contextProblem(opts.context);
  if (problem) return { ok: false, command: "coordinator-watch", refusal: "context", reason: problem };
  const ctx = opts.context as WatchContext;
  const now = opts.now ?? (() => new Date());
  const reading = now();
  const readingAt = reading.toISOString();
  const sinceMs = reading.getTime() - ctx.lookbackDays * 86400000;
  const since = new Date(sinceMs).toISOString().replace(/\.\d{3}Z$/, "Z");
  const sources: SourceReading[] = [];

  const acta = new Acta(opts.config, { logPath: opts.logPath, now });
  const records: LogRecord[] = new Log(opts.logPath).readAll();
  const work = (acta.read("work").value as { records: WorkRecord[] }).records;
  sources.push({ source: "log", target: opts.logPath, readable: true, items: records.length });

  // Net one: the deadline on the coordinator's declarations.
  const misses: MissWritten[] = [];
  const hasMiss = new Set(work.filter((r) => r.status === "missed" && r.task).map((r) => r.task!));
  for (const r of work) {
    if (r.class !== "coordinator" || r.status !== "declared" || !r.task || hasMiss.has(r.task)) continue;
    const decl = records.find(
      (rec) => rec.transition === "workDeclared" && (rec.payload as { task?: string })?.task === r.task,
    );
    if (!decl) continue;
    const own = (decl.payload as { dueAt?: unknown }).dueAt;
    const ownMs = typeof own === "string" ? Date.parse(own) : Number.NaN;
    const form: MissWritten["form"] = Number.isNaN(ownMs) ? "default-window" : "payload-dueAt";
    const dueMs = form === "payload-dueAt" ? ownMs : Date.parse(decl.at) + ctx.defaultWindowMinutes * 60000;
    if (reading.getTime() < dueMs) continue;
    const dueAt = new Date(dueMs).toISOString();
    const detail =
      form === "payload-dueAt"
        ? `due instant set by the declaration's own dueAt; reading instant ${readingAt}`
        : `due instant set by the default window: ${ctx.defaultWindowMinutes} minutes from the declaration's record instant ${decl.at}` +
          (typeof own === "string" ? ` (its dueAt "${own}" is not a readable instant)` : "") +
          `; reading instant ${readingAt}`;
    const result = await acta.propose(WATCHER, "workMissed", { task: r.task, dueAt, declaredSeq: decl.seq, detail });
    misses.push({
      task: r.task, worker: r.worker, front: r.front, declaredSeq: decl.seq, dueAt, form,
      ...(result.ok ? { seq: result.record.seq, version: result.version } : { refused: result.reason }),
    });
  }

  // Net two: reconciliation against mechanical evidence.
  const items: EvidenceItem[] = [];
  const failed = (source: SourceReading["source"], target: string, caught: unknown) =>
    sources.push({ source, target, readable: false, reason: (caught as Error).message });
  const seen = new Map<string, CommitSeen>();
  const commonDirs = new Set<string>();
  for (const raw of ctx.clones) {
    const path = home(raw);
    try {
      sources.push({ source: "clone", target: path, readable: true, items: readClone(path, since, sinceMs, commonDirs, seen) });
    } catch (caught) {
      failed("clone", path, caught);
    }
  }
  for (const [sha, c] of seen) {
    items.push({ evidence: "commit", ref: sha, front: c.names[0], names: c.names, at: c.at, source: c.source });
  }
  if (ctx.prCommand) {
    try {
      const prs = readPullRequests(ctx.prCommand, sinceMs);
      sources.push({ source: "pull-requests", target: ctx.prCommand, readable: true, items: prs.length });
      items.push(...prs);
    } catch (caught) {
      failed("pull-requests", ctx.prCommand, caught);
    }
  } else {
    const repo = home(ctx.repo);
    try {
      const branches = readRemoteBranches(repo, sinceMs);
      sources.push({ source: "remote-branches", target: repo, readable: true, items: branches.length });
      items.push(...branches);
    } catch (caught) {
      failed("remote-branches", repo, caught);
    }
  }
  for (const raw of ctx.artifactRoots) {
    const root = home(raw);
    try {
      const found = readArtifacts(root, sinceMs);
      sources.push({ source: "artifacts", target: root, readable: true, items: found.length });
      items.push(...found);
    } catch (caught) {
      failed("artifacts", root, caught);
    }
  }

  // An item is matched when any workDeclared or sessionDeclared in
  // the log names it: its front, a declared session, or a declared
  // worker (a re-fired front's worktree and branch carry the
  // session's name, which the birth declares).
  const declared = new Set<string>();
  for (const rec of records) {
    if (rec.transition !== "workDeclared" && rec.transition !== "sessionDeclared") continue;
    const p = rec.payload as { front?: unknown; session?: unknown; worker?: unknown };
    for (const v of [p.front, p.session, p.worker]) if (typeof v === "string") declared.add(v);
  }
  const already = new Set(work.filter((r) => r.kind === "undeclared").map((r) => `${r.evidence}\u0000${r.ref}`));
  items.sort((a, b) => a.at.localeCompare(b.at) || a.evidence.localeCompare(b.evidence) || a.ref.localeCompare(b.ref));
  const findings: FindingWritten[] = [];
  for (const item of items) {
    if (item.names.some((n) => declared.has(n))) continue;
    const key = `${item.evidence}\u0000${item.ref}`;
    if (already.has(key)) continue;
    already.add(key);
    const detail =
      `read from ${item.source}; names read: ${item.names.join(", ")}; ` +
      `no workDeclared or sessionDeclared names it at the reading instant ${readingAt}`;
    const result = await acta.propose(WATCHER, "workUndeclared", {
      evidence: item.evidence, ref: item.ref, front: item.front, at: item.at, detail,
    });
    findings.push({
      evidence: item.evidence, ref: item.ref, front: item.front, at: item.at,
      ...(result.ok ? { seq: result.record.seq, version: result.version } : { refused: result.reason }),
    });
  }
  await acta.settle();

  const unreadable = sources.filter((s) => !s.readable).map((s) => `${s.source} ${s.target}`);
  const refused = [...misses, ...findings].some((w) => w.refused !== undefined);
  return { ok: unreadable.length === 0 && !refused, command: "coordinator-watch", readingAt, sources, unreadable, misses, findings };
}

export function readContext(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8"));
}
