import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Acta } from "../src/index.ts";
import { birthConfig, launch, type DeclaredData, type LauncherPropose } from "../examples/launcher.ts";

// The launcher's birth step (examples/launcher.ts): declared data read
// before the session runs, sessionDeclared and workDeclared written by
// the launcher seat before the session's first act, a refusal aborting
// the birth with nothing spawned, and a launch without declared data
// spawning exactly as before, with nothing written.

interface Rec {
  seq: number;
  seat: string;
  transition: string;
  payload: Record<string, unknown>;
}

function scratch(): { dir: string; logPath: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "acta-birth-"));
  return { dir, logPath: join(dir, "operation.jsonl"), done: () => rmSync(dir, { recursive: true, force: true }) };
}

function records(logPath: string): Rec[] {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Rec);
}

function sidecar(dir: string, session: string, task = `${session}-build`): string {
  const data: DeclaredData = {
    session,
    front: "front-birth",
    band: "3-5",
    ceiling: 7,
    checkpoints: ["brief-read", "suite-green", "pr-opened"],
    work: { task, worker: session, class: "agent", front: "front-birth" },
  };
  const path = join(dir, `${session}-declared.json`);
  writeFileSync(path, JSON.stringify(data, null, 2));
  return path;
}

function launcherOf(acta: Acta): LauncherPropose {
  return (transition, payload) => acta.propose("launcher", transition, payload);
}

test("a birth writes sessionDeclared then workDeclared before the session's first act", async () => {
  const s = scratch();
  try {
    const acta = new Acta(birthConfig, { logPath: s.logPath });
    let seenAtSpawn: string[] = [];
    const outcome = await launch({
      session: "s-born",
      declaredPath: sidecar(s.dir, "s-born"),
      propose: launcherOf(acta),
      spawn: async () => {
        seenAtSpawn = records(s.logPath).map((r) => `${r.seat} ${r.transition}`);
        const hit = await acta.propose("launcher", "checkpointHit", { session: "s-born", checkpoint: "brief-read" });
        assert.equal(hit.ok, true);
      },
    });
    assert.deepEqual(outcome, { spawned: true, written: ["sessionDeclared", "workDeclared"] });
    assert.deepEqual(seenAtSpawn, ["launcher sessionDeclared", "launcher workDeclared"]);
    const log = records(s.logPath);
    assert.deepEqual(log.map((r) => [r.seq, r.transition]), [[1, "sessionDeclared"], [2, "workDeclared"], [3, "checkpointHit"]]);
    assert.deepEqual(log[0].payload, {
      session: "s-born",
      front: "front-birth",
      checkpoints: ["brief-read", "suite-green", "pr-opened"],
      band: "3-5",
      ceiling: 7,
    });
    assert.deepEqual(log[1].payload, { task: "s-born-build", worker: "s-born", class: "agent", front: "front-birth" });
  } finally {
    s.done();
  }
});

test("a refused declaration (a duplicate session) aborts the birth with nothing spawned", async () => {
  const s = scratch();
  try {
    const acta = new Acta(birthConfig, { logPath: s.logPath });
    let spawns = 0;
    const path = sidecar(s.dir, "s-twice");
    const first = await launch({ session: "s-twice", declaredPath: path, propose: launcherOf(acta), spawn: () => spawns++ });
    assert.equal(first.spawned, true);
    const before = records(s.logPath).length;
    const second = await launch({ session: "s-twice", declaredPath: path, propose: launcherOf(acta), spawn: () => spawns++ });
    assert.equal(second.spawned, false);
    assert.deepEqual(second.written, []);
    assert.match(second.reason ?? "", /sessionDeclared refused: .*already declared/);
    assert.equal(spawns, 1);
    assert.equal(records(s.logPath).length, before);
  } finally {
    s.done();
  }
});

test("a refused work declaration aborts with nothing spawned and names the split birth", async () => {
  const s = scratch();
  try {
    const acta = new Acta(birthConfig, { logPath: s.logPath });
    const desk = await acta.propose("coordinator", "workDeclared", {
      task: "taken-build",
      worker: "desk",
      class: "coordinator",
      front: "front-birth",
    });
    assert.equal(desk.ok, true);
    let spawns = 0;
    const outcome = await launch({
      session: "s-split",
      declaredPath: sidecar(s.dir, "s-split", "taken-build"),
      propose: launcherOf(acta),
      spawn: () => spawns++,
    });
    assert.equal(outcome.spawned, false);
    assert.deepEqual(outcome.written, ["sessionDeclared"]);
    assert.match(outcome.reason ?? "", /workDeclared refused: .*already declared.*split birth/);
    assert.equal(spawns, 0);
    assert.deepEqual(records(s.logPath).map((r) => `${r.seat} ${r.transition}`), ["coordinator workDeclared", "launcher sessionDeclared"]);
  } finally {
    s.done();
  }
});

test("a launch without declared data spawns as before, with nothing written", async () => {
  const s = scratch();
  try {
    let spawns = 0;
    const outcome = await launch({
      session: "s-legacy",
      propose: () => {
        throw new Error("a legacy launch writes nothing");
      },
      spawn: () => spawns++,
    });
    assert.deepEqual(outcome, { spawned: true, written: [] });
    assert.equal(spawns, 1);
    assert.deepEqual(records(s.logPath), []);
  } finally {
    s.done();
  }
});
