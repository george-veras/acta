import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Acta } from "../src/index.ts";
import { md5, sidecarOf, spawnFront, type SpawnOutcome, type SpawnRecord } from "../src/spawn.ts";
import { birthConfig } from "../examples/launcher.ts";

// acta spawn (src/spawn.ts): one firing from a declared record. Every
// proof runs on scratch state in a temp directory: a scratch log, a
// scratch pulse, scratch probes. Each gate's refusal is proven by
// name, the deadline refusal aborts before any birth, and one firing
// completes through a stub launcher that writes the birth the way the
// operation's wrapper does.

const CLI = resolve("src/cli.ts");
const GATES = ["decision-present", "mechanism6-stop", "correction-block", "brief-and-prompt", "disk-floor", "gpg-probe", "quota-headroom", "parallelism", "no-double-fire"];

interface Scratch {
  dir: string;
  logPath: string;
  configPath: string;
  record: SpawnRecord;
  pulse: (p: Record<string, unknown>) => void;
  run: (record?: unknown) => Promise<SpawnOutcome>;
  done: () => void;
}

function exe(path: string, body: string): string {
  writeFileSync(path, `#!/bin/bash\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

function scratch(): Scratch {
  const dir = mkdtempSync(join(tmpdir(), "acta-spawn-"));
  const logPath = join(dir, "operation.jsonl");
  const configPath = join(dir, "config.ts");
  writeFileSync(configPath, `export { birthConfig as default } from ${JSON.stringify(resolve("examples/launcher.ts"))};\n`);
  const brief = join(dir, "brief.md");
  const prompt = join(dir, "prompt.md");
  writeFileSync(brief, "# brief\n");
  writeFileSync(prompt, "You are a scratch session.\n");
  const quota = join(dir, "usage-latest.txt");
  writeFileSync(quota, "token_present: True\nHTTP 200\nfive_hour utilization: 10.0 | resets_at: None\nseven_day utilization: 30.0 | resets_at: None\n");
  const pulsePath = join(dir, "pulso-estado.json");
  const pulse = (p: Record<string, unknown>) =>
    writeFileSync(pulsePath, JSON.stringify({ paradaMecanismo6: { ativa: false }, bloqueiosCorrecao: [], tetoParalelismo: 4, ...p }));
  pulse({});
  const repo = join(dir, "repo");
  mkdirSync(repo);
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  execFileSync("git", ["-C", repo, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "base"]);
  const record: SpawnRecord = {
    front: "front-spawn",
    session: "front-spawn",
    band: "3-5",
    ceiling: 7,
    checkpoints: ["brief-read", "suite-green", "pr-opened"],
    work: { task: "front-spawn-build", worker: "front-spawn", class: "agent", front: "front-spawn" },
    decision: { seat: "coordinator", ref: "EPICO acta/spawn-strategy 2026-12-12" },
    brief,
    briefMd5: md5(readFileSync(brief)),
    prompt,
    promptMd5: md5(readFileSync(prompt)),
    epic: "acta",
    repo,
    worktree: join(dir, "wt"),
    branch: "feat/front-spawn",
    base: "main",
    report: join(dir, "report.md"),
    depositWindowHours: 3,
    launcher: join(dir, "no-launcher.sh"),
    pulse: pulsePath,
    sidecar: join(dir, "front-spawn-declared.json"),
    gpg: { binary: exe(join(dir, "gpg-ok"), "cat >/dev/null; exit 0"), key: "SCRATCHKEY", boundSeconds: 5 },
    disk: { volume: "/", floorGi: 0 },
    quota: { file: quota, reservePoints: 15 },
    parallelism: { processPattern: `acta-spawn-test-no-such-process-${process.pid}` },
    proof: { transcripts: join(dir, "transcripts"), intervalSeconds: 0.5, timeoutSeconds: 20 },
    watchdog: { offsetMinutes: 240, ownerGoal: "verify the front's deposit", chat: "scratch-chat" },
  };
  return {
    dir,
    logPath,
    configPath,
    record,
    pulse,
    run: (r: unknown = record) => spawnFront({ config: birthConfig, configPath, logPath, record: r }),
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function refused(outcome: SpawnOutcome, name: string): string {
  assert.equal(outcome.ok, false, `expected a refusal at ${name}, got ${JSON.stringify(outcome)}`);
  if (outcome.ok) throw new Error("unreachable");
  assert.equal(outcome.refused.name, name, outcome.reason);
  return outcome.reason;
}

// The birth the operation's wrapper writes, by hand, for fixtures.
async function declare(s: Scratch, session: string, front: string) {
  const acta = new Acta(birthConfig, { logPath: s.logPath });
  const out = await acta.propose("launcher", "sessionDeclared", { session, front, checkpoints: ["one-a", "two-b", "three-c"], band: "1-2", ceiling: 3 });
  assert.equal(out.ok, true, JSON.stringify(out));
  await acta.settle();
}

test("decision-present: a record with no decision, or with either half missing, is refused naming what is missing", async () => {
  const s = scratch();
  try {
    const { decision: _d, ...none } = s.record;
    assert.match(refused(await s.run(none), "decision-present"), /decision missing/);
    assert.match(refused(await s.run({ ...s.record, decision: { ref: "EPICO x" } }), "decision-present"), /decision\.seat missing/);
    const reason = refused(await s.run({ ...s.record, decision: { seat: "coordinator", ref: "" } }), "decision-present");
    assert.match(reason, /decision\.ref missing/);
    assert.doesNotMatch(reason, /decision\.seat/);
    assert.equal(existsSync(s.logPath), false, "nothing written");
  } finally {
    s.done();
  }
});

test("record-valid: a missing field, and a record the launcher would refuse at birth, fail before any act", async () => {
  const s = scratch();
  try {
    const { launcher: _l, ...noLauncher } = s.record;
    assert.match(refused(await s.run(noLauncher), "record-valid"), /launcher is missing/);
    assert.match(refused(await s.run({ ...s.record, checkpoints: ["a", "b"] }), "record-valid"), /3 to 6/);
    assert.match(refused(await s.run({ ...s.record, work: { ...s.record.work, class: "build" } }), "record-valid"), /workDeclared payload refused by the config schema/);
    await declare(s, "front-spawn", "other-front");
    assert.match(refused(await s.run(), "record-valid"), /sessionDeclared refused by the config guard/);
  } finally {
    s.done();
  }
});

test("mechanism6-stop: a standing stop refuses; a stop whose named resolution is this firing passes; a pulse without the field fails closed", async () => {
  const s = scratch();
  try {
    s.pulse({ paradaMecanismo6: { ativa: true, motivo: "scratch stop" } });
    assert.match(refused(await s.run(), "mechanism6-stop"), /stop stands/);
    s.pulse({ paradaMecanismo6: { ativa: true, resolucao: { frente: "front-spawn" } }, bloqueiosCorrecao: [{ epico: "acta" }] });
    const out = await s.run();
    refused(out, "correction-block");
    assert.equal(out.gates[1].gate, "mechanism6-stop");
    assert.equal(out.gates[1].ok, true);
    assert.match(out.gates[1].reason ?? "", /named resolution is this firing/);
    writeFileSync(s.record.pulse, JSON.stringify({ bloqueiosCorrecao: [], tetoParalelismo: 4 }));
    assert.match(refused(await s.run(), "mechanism6-stop"), /source unreadable/);
    rmSync(s.record.pulse);
    assert.match(refused(await s.run(), "mechanism6-stop"), /source unreadable/);
  } finally {
    s.done();
  }
});

test("correction-block: a standing entry for the record's epic refuses; another epic's or a resolved one does not", async () => {
  const s = scratch();
  try {
    s.pulse({ bloqueiosCorrecao: [{ epico: "acta", motivo: "scratch" }] });
    assert.match(refused(await s.run(), "correction-block"), /epic acta/);
    s.pulse({ bloqueiosCorrecao: [{ epico: "oficio" }, { epico: "acta", resolvido: true }], tetoParalelismo: "x" });
    refused(await s.run(), "parallelism");
  } finally {
    s.done();
  }
});

test("brief-and-prompt: a brief whose hash no longer confers with the record fails by name", async () => {
  const s = scratch();
  try {
    writeFileSync(s.record.brief, "# brief, edited after staging\n");
    assert.match(refused(await s.run(), "brief-and-prompt"), /brief .* is stale or moved/);
  } finally {
    s.done();
  }
});

test("disk-floor: the median of three readings below the floor refuses", async () => {
  const s = scratch();
  try {
    const out = await s.run({ ...s.record, disk: { volume: "/", floorGi: 1e9 } });
    assert.match(refused(out, "disk-floor"), /median .* below the floor/);
    assert.equal((out.ok ? null : (out.reading as { readingsGi: number[] }))?.readingsGi.length, 3);
  } finally {
    s.done();
  }
});

test("gpg-probe: a failing probe refuses as failed; a probe past its bound refuses as unproven, never cold", async () => {
  const s = scratch();
  try {
    const fail = exe(join(s.dir, "gpg-fail"), "cat >/dev/null; exit 2");
    assert.match(refused(await s.run({ ...s.record, gpg: { ...s.record.gpg, binary: fail } }), "gpg-probe"), /rc 2/);
    const hang = exe(join(s.dir, "gpg-hang"), "sleep 10");
    const out = await s.run({ ...s.record, gpg: { ...s.record.gpg, binary: hang, boundSeconds: 1 } });
    const reason = refused(out, "gpg-probe");
    assert.match(reason, /^unproven/);
    assert.doesNotMatch(reason, /cold/);
    assert.equal((out as { reading: { verdict: string } }).reading.verdict, "unproven");
  } finally {
    s.done();
  }
});

test("quota-headroom: a stale quota file refuses", async () => {
  const s = scratch();
  try {
    const old = new Date(Date.now() - 31 * 60000);
    utimesSync(s.record.quota.file, old, old);
    assert.match(refused(await s.run(), "quota-headroom"), /stale/);
  } finally {
    s.done();
  }
});

test("parallelism: live sessions at tetoParalelismo refuse; an out-of-bounds ceiling counts as 2 and is named a defect", async () => {
  const s = scratch();
  try {
    await declare(s, "other-one", "other-front");
    s.pulse({ tetoParalelismo: 1 });
    assert.match(refused(await s.run(), "parallelism"), /1 live build sessions against a ceiling of 1/);
    await declare(s, "other-two", "other-front-2");
    s.pulse({ tetoParalelismo: 40 });
    const out = await s.run();
    assert.match(refused(out, "parallelism"), /ceiling of 2/);
    assert.match(String((out as { reading: { defect: string } }).reading.defect), /outside the sanity bounds/);
  } finally {
    s.done();
  }
});

test("no-double-fire: a live session for the front in the fold refuses, and so does a standing worktree", async () => {
  const s = scratch();
  try {
    await declare(s, "front-spawn-earlier", "front-spawn");
    assert.match(refused(await s.run(), "no-double-fire"), /live session stands for the front front-spawn/);
  } finally {
    s.done();
  }
  const t = scratch();
  try {
    mkdirSync(t.record.worktree);
    assert.match(refused(await t.run(), "no-double-fire"), /worktree already stands/);
  } finally {
    t.done();
  }
});

test("deposit-deadline: a refused registration aborts the firing before any worktree, sidecar or birth", async () => {
  const s = scratch();
  try {
    const acta = new Acta(birthConfig, { logPath: s.logPath });
    assert.equal(acta.registerDeadline({ name: "front-spawn-deposit", dueAt: new Date(Date.now() + 3600000).toISOString(), awaiting: "deposit", expiryTransition: "depositMissed", seat: "watcher" }).ok, true);
    const out = await s.run();
    assert.match(refused(out, "deposit-deadline"), /already registered and still open/);
    assert.deepEqual((out as { standing: string[] }).standing, []);
    assert.equal(existsSync(s.record.worktree), false);
    assert.equal(existsSync(s.record.sidecar), false);
    assert.equal(existsSync(s.logPath) ? readFileSync(s.logPath, "utf8") : "", "");
  } finally {
    s.done();
  }
});

test("a complete firing through a stub launcher: gates in order, deadline, worktree, sidecar, birth read back, production proof, watchdog spec", async () => {
  const s = scratch();
  try {
    const stub = exe(join(s.dir, "stub-session"), `mkdir -p "${s.record.proof.transcripts}"; for i in $(seq 1 16); do echo "{\\"line\\":$i}" >> "${s.record.proof.transcripts}/t.jsonl"; sleep 0.25; done`);
    const node = process.execPath;
    const launcher = exe(join(s.dir, "launcher.sh"), `set -u
SIDE="$5"
pick() { "${node}" -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));const w=d.work;console.log(JSON.stringify(process.argv[2]==="sd"?{session:d.session,front:d.front,checkpoints:d.checkpoints,band:d.band,ceiling:d.ceiling}:{task:w.task,worker:w.worker,class:w.class,front:w.front}))' "$SIDE" "$1"; }
"${node}" "${CLI}" call --config "$ACTA_HOOK_CONFIG" --log "$ACTA_HOOK_LOG" --seat launcher --transition sessionDeclared --payload "$(pick sd)" >/dev/null || exit 1
"${node}" "${CLI}" call --config "$ACTA_HOOK_CONFIG" --log "$ACTA_HOOK_LOG" --seat launcher --transition workDeclared --payload "$(pick wd)" >/dev/null || exit 1
"${stub}"
"${node}" "${CLI}" call --config "$ACTA_HOOK_CONFIG" --log "$ACTA_HOOK_LOG" --seat launcher --transition deposit --payload "{\\"session\\":\\"$1\\",\\"report\\":\\"$4\\",\\"head\\":\\"${"a".repeat(40)}\\"}" >/dev/null
touch "${s.dir}/launcher.done"`);
    const out = await s.run({ ...s.record, launcher });
    assert.equal(out.ok, true, JSON.stringify(out, null, 2));
    if (!out.ok) return;
    assert.deepEqual(out.gates.map((g) => g.gate), GATES);
    assert.ok(out.gates.every((g) => g.ok));
    assert.equal(out.deadline.name, "front-spawn-deposit");
    assert.equal(Date.parse(out.deadline.dueAt) - Date.parse(out.firedAt), 3 * 3600000);
    assert.equal(execFileSync("git", ["-C", s.record.worktree, "branch", "--show-current"], { encoding: "utf8" }).trim(), "feat/front-spawn");
    assert.equal(readFileSync(s.record.sidecar, "utf8"), sidecarOf(s.record));
    assert.equal(out.sidecar.md5, md5(readFileSync(s.record.sidecar)));
    assert.ok(out.birth.sessionDeclared < out.birth.workDeclared);
    const [first, second] = out.production.readings;
    assert.ok(first.wrapperAlive && second.wrapperAlive);
    assert.ok(first.sessionPids.length > 0 && second.sessionPids.length > 0);
    assert.ok(second.transcriptBytes > first.transcriptBytes);
    assert.match(out.watchdog.cronId, /^mandato-verificacao-front-spawn-\d{4}$/);
    assert.equal(Date.parse(out.watchdog.runAt) - Date.parse(out.firedAt), 240 * 60000);
    assert.deepEqual(out.watchdog.body, { front: "front-spawn", brief: s.record.brief, report: s.record.report, band: "3-5", ceiling: 7 });
    assert.match(out.watchdog.arming, /coordinator act/);
    // The stub's deposit satisfies the deadline registered before birth.
    for (let i = 0; i < 100 && !existsSync(join(s.dir, "launcher.done")); i++) await new Promise((r) => setTimeout(r, 200));
    const status = new Acta(birthConfig, { logPath: s.logPath }).deadlineStatus("front-spawn-deposit");
    assert.equal(status, "satisfied");
  } finally {
    s.done();
  }
});

test("the CLI: exit 2 without --record, exit 1 with the refusal as JSON data", () => {
  const s = scratch();
  try {
    const usage = spawnSync(process.execPath, [CLI, "spawn", "--config", s.configPath, "--log", s.logPath], { encoding: "utf8" });
    assert.equal(usage.status, 2);
    const { decision: _d, ...none } = s.record;
    const path = join(s.dir, "record.json");
    writeFileSync(path, JSON.stringify(none));
    const out = spawnSync(process.execPath, [CLI, "spawn", "--config", s.configPath, "--log", s.logPath, "--record", path], { encoding: "utf8" });
    assert.equal(out.status, 1, out.stderr);
    const outcome = JSON.parse(out.stdout);
    assert.equal(outcome.ok, false);
    assert.deepEqual(outcome.refused, { stage: "gate", name: "decision-present" });
  } finally {
    s.done();
  }
});
