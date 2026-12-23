import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Acta, foldObligations, shadowObligations } from "../src/index.ts";
import type { LogRecord } from "../src/log.ts";
import { obligationsConfig, replenishment } from "../examples/obligations.ts";

const execFileAsync = promisify(execFile);

// The three cases of 2026-12-18, as tests instead of prose: red
// checks whose repair belongs to nobody, preparation stopped while
// stock sat below target, and the session that stopped at 03:04Z
// with no deposit and no successor. Each test asks the same
// question of its case. Does the state accuse by itself, from the
// log alone, with no sweep and no cadence between the fact and the
// finding?
//
// One mutant per case was run against this file and died, and the
// mutants are named here so the next reader knows which lines these
// tests actually hold:
//   red checks: dropping the empty-seat check in
//     store.ts obligationProblem lets the seatless red observation
//     commit, and the first test fails on the refusal.
//   preparation: counting every undeposited preparation as live in
//     obligations.ts, instead of only the open ones, hides the
//     stopped reading behind a preparation that already died.
//   dead session: letting firstMatch accept the creating record
//     itself makes every session its own successor, and the dropped
//     front stops being accused.

function house(start = "2026-12-18T03:01:22.000Z") {
  let clock = new Date(start);
  const acta = new Acta(obligationsConfig, { now: () => clock });
  const records: LogRecord[] = [];
  const at = (iso: string) => {
    clock = new Date(iso);
  };
  const write = async (seat: string, transition: string, payload: unknown) => {
    const r = await acta.propose(seat, transition, payload);
    assert.ok(r.ok, JSON.stringify(r));
    if (r.ok) records.push(r.record);
    return r;
  };
  const refuse = async (seat: string, transition: string, payload: unknown, why: RegExp) => {
    const r = await acta.propose(seat, transition, payload);
    assert.equal(r.ok, false, `expected a refusal matching ${why}, got ${JSON.stringify(r)}`);
    if (!r.ok) assert.match(r.reason, why);
    return r;
  };
  const fold = (asOf: string, withStock = false) =>
    foldObligations("log.jsonl", records, {
      asOf,
      ...(withStock ? { replenishment } : {}),
    });
  return { acta, records, at, write, refuse, fold };
}

const codes = (findings: { code: string }[]) => findings.map((f) => f.code);

test("red checks create a repair obligation with an owner, and red checks with nobody named cannot be written", async () => {
  const h = house();
  // The prevention itself: the observation does not commit without
  // the seat that owes the repair, so the log never holds the red
  // queue with an empty chair beside it.
  await h.refuse(
    "watcher",
    "checksObserved",
    { front: "payments", status: "red" },
    /has no seat; work that belongs to nobody cannot be written/,
  );
  assert.equal(h.acta.currentVersion, 0);
  assert.deepEqual((h.acta.read("operation").value as { events: string[] }).events, []);
  await h.refuse(
    "watcher",
    "checksObserved",
    { front: "payments", status: "red", repairSeat: "somebody" },
    /which the configuration does not declare/,
  );

  // Green owes nothing.
  await h.write("watcher", "checksObserved", { front: "landing", status: "green" });
  assert.equal(h.records[0].obligations, undefined);

  // Red, with an owner, commits with the duty on the same record.
  await h.write("watcher", "checksObserved", {
    front: "payments",
    status: "red",
    repairSeat: "builder",
    repairDueAt: "2026-12-18T07:00:00.000Z",
  });
  assert.equal(h.records[1].obligations?.[0].seat, "builder");
  assert.deepEqual(codes(h.fold("2026-12-18T06:59:00.000Z").findings), []);

  // No sweep ran between those two readings. The same records,
  // read at a later instant, accuse by construction.
  const overdue = h.fold("2026-12-18T09:00:00.000Z");
  assert.deepEqual(codes(overdue.findings), ["obligation-overdue"]);
  assert.equal(overdue.findings[0].seat, "builder");
  assert.equal(overdue.findings[0].overdueMs, 2 * 3600000);

  // Another front's repair is not this front's deposit.
  h.at("2026-12-18T09:10:00.000Z");
  await h.write("builder", "repairDeposited", { front: "landing", artifact: "pr:1" });
  assert.deepEqual(codes(h.fold("2026-12-18T09:20:00.000Z").findings), ["obligation-overdue"]);

  // The deposit closes it, marked late rather than kept as a grudge.
  h.at("2026-12-18T09:30:00.000Z");
  await h.write("builder", "repairDeposited", { front: "payments", artifact: "pr:2" });
  const closed = h.fold("2026-12-18T10:00:00.000Z");
  assert.deepEqual(closed.findings, []);
  assert.equal(closed.obligations[0].status, "deposited");
  assert.equal(closed.obligations[0].late, true);
});

test("preparation stopped: stock below target accuses only while nobody is preparing, and dead preparation does not count as live", async () => {
  const h = house("2026-12-18T00:00:00.000Z");
  await h.write("coordinator", "frontReady", { front: "a" });
  await h.write("coordinator", "frontReady", { front: "b" });
  assert.deepEqual(codes(h.fold("2026-12-18T01:00:00.000Z", true).findings), []);

  // One front starts, depth drops below target, and no preparation
  // stands anywhere. Nobody had to check both lanes.
  h.at("2026-12-18T01:00:00.000Z");
  await h.write("coordinator", "frontStarted", { front: "a" });
  const stopped = h.fold("2026-12-18T01:30:00.000Z", true);
  assert.deepEqual(codes(stopped.findings), ["preparation-stopped"]);
  assert.equal(stopped.replenishment?.depth, 1);
  assert.equal(stopped.replenishment?.targetDepth, 2);
  assert.match(stopped.findings[0].detail, /stock last moved at #3 frontStarted/);

  // A live preparation declaration answers the accusation.
  h.at("2026-12-18T02:00:00.000Z");
  await h.write("coordinator", "preparationDeclared", {
    task: "brief-c",
    seat: "coordinator",
    dueAt: "2026-12-18T04:00:00.000Z",
  });
  assert.deepEqual(codes(h.fold("2026-12-18T03:00:00.000Z", true).findings), []);

  // Past its due instant that preparation is not live any more, so
  // both findings stand: the duty is overdue and the house is
  // again preparing nothing.
  assert.deepEqual(codes(h.fold("2026-12-18T05:00:00.000Z", true).findings), [
    "obligation-overdue",
    "preparation-stopped",
  ]);

  // The deposit plus the front it prepared closes the whole thing.
  h.at("2026-12-18T05:10:00.000Z");
  await h.write("coordinator", "preparationDeposited", { task: "brief-c", artifact: "brief.md" });
  await h.write("coordinator", "frontReady", { front: "c" });
  assert.deepEqual(codes(h.fold("2026-12-18T06:00:00.000Z", true).findings), []);
});

test("the session that dies without a deposit and without a successor is accused at its due instant, and a successor changes the accusation, not the duty", async () => {
  const h = house();
  await h.write("launcher", "sessionDeclared", {
    session: "ios-repair",
    front: "ios-repair",
    dueAt: "2026-12-18T05:00:00.000Z",
  });
  assert.deepEqual(codes(h.fold("2026-12-18T04:59:00.000Z").findings), []);

  // At the due instant the fold already knows. In the real log the
  // watcher wrote depositMissed sixteen minutes later and nothing
  // anywhere said the front had been dropped.
  const dead = h.fold("2026-12-18T05:00:00.000Z");
  assert.deepEqual(codes(dead.findings), ["obligation-overdue", "overdue-without-successor"]);
  assert.match(dead.findings[1].detail, /the front was dropped, not handed on/);

  // A successor for the same front answers the second finding. The
  // first duty stays overdue, because the work was still owed and
  // the successor carries an obligation of its own.
  h.at("2026-12-18T06:00:00.000Z");
  await h.write("launcher", "sessionDeclared", {
    session: "ios-repair-2",
    front: "ios-repair",
    dueAt: "2026-12-18T08:00:00.000Z",
  });
  const taken = h.fold("2026-12-18T06:30:00.000Z");
  assert.deepEqual(codes(taken.findings), ["obligation-overdue"]);
  assert.equal(taken.obligations.length, 2);
  assert.equal(taken.obligations[0].successor?.seq, 2);

  // The successor's deposit does not retroactively become the dead
  // session's deposit.
  h.at("2026-12-18T07:00:00.000Z");
  await h.write("launcher", "deposit", { session: "ios-repair-2", report: "report.md" });
  const after = h.fold("2026-12-18T07:30:00.000Z");
  assert.equal(after.obligations[0].status, "overdue");
  assert.equal(after.obligations[1].status, "deposited");
});

test("obligations the state will not write, and the ones a hand-written log still gets accused for", async () => {
  const h = house();
  await h.refuse(
    "coordinator",
    "preparationDeclared",
    { task: "brief-x", seat: "coordinator", dueAt: "whenever" },
    /unparseable dueAt/,
  );
  await h.write("launcher", "sessionDeclared", { session: "s1", front: "f1" });
  // A name is an obligation's identity, so the log does not reuse it
  // even for a different front.
  await h.refuse(
    "launcher",
    "sessionDeclared",
    { session: "s1", front: "other" },
    /already stands in the log/,
  );

  // The commit path is not the only way records exist. A log written
  // by hand gets the same accusation in the fold.
  const hand: LogRecord[] = [
    {
      seq: 1,
      version: 1,
      at: "2026-12-18T00:00:00.000Z",
      seat: "watcher",
      transition: "checksObserved",
      slice: "operation",
      payload: { front: "payments", status: "red" },
      baseVersion: 0,
      obligations: [
        { name: "payments-repair", seat: "", dueAt: "", awaiting: ["repairDeposited"] },
      ],
    },
  ];
  const reading = foldObligations("hand.jsonl", hand, { asOf: "2026-12-18T12:00:00.000Z" });
  assert.deepEqual(codes(reading.findings), [
    "obligation-without-seat",
    "obligation-without-due-instant",
  ]);
  assert.equal(reading.obligations[0].status, "malformed");
});

test("an obligation survives the disk, because it stands on the record and not beside it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-obligations-"));
  try {
    const logPath = join(dir, "operation.jsonl");
    const first = new Acta(obligationsConfig, {
      logPath,
      now: () => new Date("2026-12-18T03:01:22.000Z"),
    });
    const r = await first.propose("launcher", "sessionDeclared", {
      session: "s1",
      front: "f1",
    });
    assert.ok(r.ok);
    // A fresh process, the log alone, no sidecar to trust: the name
    // is still taken and the fold still accuses.
    const second = new Acta(obligationsConfig, { logPath });
    const again = await second.propose("launcher", "sessionDeclared", {
      session: "s1",
      front: "f1",
    });
    assert.equal(again.ok, false);
    const records = readFileSync(logPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as LogRecord);
    assert.equal(records.length, 1);
    assert.equal(records[0].obligations?.[0].dueAt, "2026-12-18T05:01:22.000Z");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function legacy(seq: number, at: string, transition: string, seat: string, payload: unknown): LogRecord {
  return { seq, version: seq, at, seat, transition, slice: "sessions", payload, baseVersion: seq - 1 };
}

test("shadow maps a legacy log in memory, compares it with the watcher, and writes nothing", async () => {
  const records: LogRecord[] = [
    legacy(1, "2026-12-18T03:01:22.000Z", "sessionDeclared", "launcher", { session: "ios", front: "ios" }),
    legacy(2, "2026-12-18T03:01:25.000Z", "workDeclared", "launcher", { task: "ios-1712", worker: "ios", class: "agent", front: "ios" }),
    legacy(3, "2026-12-18T03:04:13.000Z", "checkpointHit", "launcher", { session: "ios", checkpoint: "proof" }),
    legacy(4, "2026-12-18T04:00:00.000Z", "actRecorded", "coordinator", { kind: "checkpoint", front: "stock" }),
    legacy(5, "2026-12-18T05:16:00.000Z", "depositMissed", "watcher", { deadline: "ios-deposit-1712" }),
    legacy(6, "2026-12-18T06:00:00.000Z", "verificationFailed", "verifier", { session: "other", error: "missing" }),
    legacy(7, "2026-12-18T14:17:16.000Z", "sessionDeclared", "launcher", { session: "next", front: "next" }),
  ];
  const shadow = shadowObligations("operation.jsonl", records, {
    asOf: "2026-12-18T14:30:00.000Z",
    since: "2026-12-18T00:00:00.000Z",
    depositWindowMinutes: 120,
    targetDepth: 1,
  });
  assert.equal(shadow.mapped.sessionBackedWorkSkipped, 1);
  assert.ok(codes(shadow.findings).includes("overdue-without-successor"));
  assert.ok(codes(shadow.findings).includes("obligation-without-seat"));
  const ios = shadow.comparisons.find((c) => c.obligation === "ios-deposit");
  assert.equal(ios?.watcher?.seq, 5);
  assert.equal(ios?.lagMs, Date.parse("2026-12-18T05:16:00.000Z") - Date.parse("2026-12-18T05:01:22.000Z"));
  // The house stood with no live session from the due instant to the
  // next birth, and the checkpoint act inside it was not preparation.
  const gap = shadow.preparation.intervalsBelowTarget.find((i) => i.from.startsWith("2026-12-18T05:01"));
  assert.ok(gap, JSON.stringify(shadow.preparation.intervalsBelowTarget));
  assert.equal(gap.liveSessions, 0);
  assert.equal(shadow.preparation.typedPreparationDeclarations, 0);

  // The command form, over a real file, leaves the file untouched.
  const dir = mkdtempSync(join(tmpdir(), "acta-shadow-"));
  try {
    const logPath = join(dir, "operation.jsonl");
    const body = records.map((r) => JSON.stringify(r)).join("\n") + "\n";
    writeFileSync(logPath, body, "utf8");
    const { stdout } = await execFileAsync(
      process.execPath,
      [
        "src/cli.ts",
        "obligations",
        logPath,
        "--shadow",
        "--since",
        "2026-12-18T00:00:00.000Z",
        "--now",
        "2026-12-18T14:30:00.000Z",
      ],
      { cwd: new URL("..", import.meta.url).pathname },
    );
    assert.match(stdout, /read only, nothing written/);
    assert.match(stdout, /overdue-without-successor/);
    assert.match(stdout, /preparation-stopped \(proxy\)/);
    assert.equal(readFileSync(logPath, "utf8"), body);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a batch carries obligations on its records and one unit cannot declare the same obligation twice", async () => {
  const h = house();
  // The seam this base exists to close: obligations were judged in
  // the single-commit path, and the atomic batch replaced that path
  // with staging. A unit must therefore carry the duty on the record
  // it appends, and a name staged earlier in the same unit counts as
  // taken even though nothing has appended yet.
  const good = await h.acta.proposeBatch([
    {
      id: "prepare",
      transitions: [
        {
          seat: "coordinator",
          transition: "preparationDeclared",
          payload: { task: "brief-a", seat: "builder", dueAt: "2026-12-18T07:00:00.000Z" },
        },
      ],
    },
  ]);
  assert.equal(good.units[0].ok, true, JSON.stringify(good));
  if (good.units[0].ok) {
    assert.equal(good.units[0].records[0].obligations?.[0].name, "brief-a");
  }

  const doubled = await h.acta.proposeBatch([
    {
      id: "twice",
      transitions: [
        {
          seat: "coordinator",
          transition: "preparationDeclared",
          payload: { task: "brief-b", seat: "builder", dueAt: "2026-12-18T07:00:00.000Z" },
        },
        {
          seat: "coordinator",
          transition: "preparationDeclared",
          payload: { task: "brief-b", seat: "builder", dueAt: "2026-12-18T08:00:00.000Z" },
        },
      ],
    },
  ]);
  assert.equal(doubled.units[0].ok, false, JSON.stringify(doubled));
  if (!doubled.units[0].ok) assert.match(doubled.units[0].reason, /already stands in the log/);
  // Nothing of the refused unit landed, and its name was not burned:
  // the same preparation stands fine on its own afterwards.
  assert.equal(h.acta.currentVersion, 1);
  await h.write("coordinator", "preparationDeclared", {
    task: "brief-b",
    seat: "builder",
    dueAt: "2026-12-18T07:00:00.000Z",
  });
  // A name that did land stays taken across both paths.
  await h.refuse(
    "coordinator",
    "preparationDeclared",
    { task: "brief-a", seat: "builder", dueAt: "2026-12-18T09:00:00.000Z" },
    /already stands in the log/,
  );
});
