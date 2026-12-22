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

// The cases of the screen audit of 2026-12-19, by name, because
// steps and the shape of work were built from lines on a real
// screen that read wrong. Every case below goes through the commit
// path of examples/obligations.ts, guard, obligations and store
// validation included, except the hand-written records whose whole
// point is that the commit path would never have written them. This
// is the author's proof. The staging by another hand is a separate
// act, and it owes the neighbourhood a copy under the live file
// name and concurrent writes, which no test in this file claims.

const stepsOf = (signalDue: string, depositDue: string, extra: Record<string, unknown> = {}) => [
  { step: "signal", dueAt: signalDue, awaiting: ["workPieceDeposited"] },
  { step: "deposit", dueAt: depositDue, awaiting: ["workDeposited"], ...extra },
];

test("the 19:15 job declared in the morning is not started before its hour, never a missing signal", async () => {
  const h = house("2026-12-19T17:00:00.000Z");
  await h.write("coordinator", "workDeclared", {
    task: "evening-job",
    seat: "builder",
    front: "reports",
    // The offsets are the case, not decoration: the job was declared
    // in a Pacific morning for a Pacific evening, and the reading
    // has to hold on a machine sitting anywhere else.
    startsAt: "2026-12-19T19:15:00-08:00",
    piecesTotal: 1,
    pieces: ["report"],
    steps: stepsOf("2026-12-19T20:15:00-08:00", "2026-12-20T09:00:00-08:00"),
  });
  assert.equal(h.records[0].obligations?.length, 2);
  assert.equal(h.records[0].obligations?.[0].task, "evening-job");
  assert.equal(h.records[0].obligations?.[0].step, "signal");

  const noon = h.fold("2026-12-19T12:00:00-08:00");
  assert.deepEqual(noon.findings, []);
  assert.equal(noon.work[0].status, "not-started");
  assert.equal(noon.work[0].silence.cause, "not-started-yet");
  assert.equal(noon.work[0].silence.until, "2026-12-19T19:15:00-08:00");
  assert.match(noon.work[0].silence.detail, /the silence before its hour is the plan/);
  assert.deepEqual(noon.obligations.map((o) => o.status), ["not-started", "not-started"]);
  assert.equal(noon.notStarted, 2);
  assert.equal(noon.overdue, 0);

  // After the hour the same silence changes its meaning, first to
  // an expectation still running and then to a step that passed.
  const started = h.fold("2026-12-19T19:30:00-08:00");
  assert.equal(started.work[0].status, "awaiting-first-signal");
  assert.deepEqual(started.findings, []);
  const late = h.fold("2026-12-19T21:00:00-08:00");
  assert.equal(late.work[0].status, "overdue");
  assert.deepEqual(codes(late.findings), ["obligation-overdue"]);
  assert.equal(late.findings[0].obligation, "evening-job-signal");
});

test("a batch of six pieces between windows says which pieces are missing, and it is not a missing deposit", async () => {
  const h = house("2026-12-19T08:00:00.000Z");
  await h.write("coordinator", "workDeclared", {
    task: "batch",
    seat: "builder",
    startsAt: "2026-12-19T08:00:00.000Z",
    piecesTotal: 6,
    pieces: ["a", "b", "c", "d", "e", "f"],
    steps: [
      { step: "signal", dueAt: "2026-12-19T09:00:00.000Z", awaiting: ["workPieceDeposited"], matchPayload: { piece: "a" } },
      { step: "deposit", dueAt: "2026-12-22T08:00:00.000Z", awaiting: ["workDeposited"] },
    ],
  });
  for (const [piece, at] of [["a", "08:30"], ["b", "09:10"], ["c", "09:40"]] as const) {
    h.at(`2026-12-19T${at}:00.000Z`);
    await h.write("builder", "workPieceDeposited", {
      task: "batch",
      piece,
      pieceOutcome: "deposited",
      ...(piece === "c" ? { nextRunAt: "2026-12-20T08:00:00.000Z" } : {}),
    });
  }

  const between = h.fold("2026-12-19T18:00:00.000Z");
  assert.deepEqual(between.findings, []);
  const w = between.work[0];
  assert.equal(w.status, "between-windows");
  assert.equal(w.silence.cause, "between-windows");
  assert.equal(w.silence.until, "2026-12-20T08:00:00.000Z");
  assert.deepEqual(w.piecesDeposited, ["a", "b", "c"]);
  assert.deepEqual(w.piecesMissing, ["d", "e", "f"]);
  assert.equal(w.piecesMissingCount, 3);
  assert.equal(w.nextRunAt, "2026-12-20T08:00:00.000Z");
  assert.equal(w.lastProgress?.piece, "c");
  assert.match(w.silence.detail, /a batch between windows and not a missing deposit/);

  // The window opening ends the excuse, and the deposit step
  // passing ends it harder. The same three missing pieces are a
  // plan in one reading and a debt in the other, because the
  // declaration said when each one was true.
  assert.equal(h.fold("2026-12-20T09:00:00.000Z").work[0].status, "in-progress");
  const debt = h.fold("2026-12-22T09:00:00.000Z");
  assert.equal(debt.work[0].status, "overdue");
  assert.deepEqual(codes(debt.findings), ["obligation-overdue"]);

  // A piece the declaration never named cannot be written at all.
  await h.refuse(
    "builder",
    "workPieceDeposited",
    { task: "batch", piece: "z", pieceOutcome: "deposited" },
    /never named a piece "z"/,
  );
});

test("a retroactive deposit keeps the work's own duration, and a repeat neither duplicates nor reopens it", async () => {
  const h = house("2026-12-14T08:00:00.000Z");
  await h.write("coordinator", "workDeclared", {
    task: "retro",
    seat: "builder",
    startsAt: "2026-12-14T08:00:00.000Z",
    piecesTotal: 1,
    steps: stepsOf("2026-12-14T09:00:00.000Z", "2026-12-15T08:00:00.000Z"),
  });
  // Finished Monday at noon, written down Wednesday. A third of the
  // reference log's deposits look like this, and without finishedAt
  // the work reads as two days of effort and a day of lateness.
  h.at("2026-12-16T10:00:00.000Z");
  await h.write("coordinator", "workDeposited", {
    task: "retro",
    finishedAt: "2026-12-14T12:00:00.000Z",
    finishedAtProvenance: { source: "artifact-stamp", ref: "report.md" },
    artifact: "report.md",
  });
  h.at("2026-12-17T10:00:00.000Z");
  await h.write("launcher", "workDeposited", {
    task: "retro",
    finishedAt: "2026-12-15T12:00:00.000Z",
    finishedAtProvenance: { source: "wrapper-exit" },
  });

  const reading = h.fold("2026-12-18T08:00:00.000Z");
  const w = reading.work[0];
  assert.equal(w.status, "finished");
  assert.equal(w.finishedAt, "2026-12-14T12:00:00.000Z");
  assert.deepEqual(w.finishedAtProvenance, { source: "artifact-stamp", ref: "report.md" });
  assert.equal(w.durationMs, 4 * 3600000);
  assert.equal(w.recordingLagMs, Date.parse("2026-12-16T10:00:00.000Z") - Date.parse("2026-12-14T12:00:00.000Z"));
  assert.equal(w.late, false);
  assert.equal(w.duplicateDeposits.length, 1);
  assert.equal(w.deposit?.seq, 2);
  // The finish closes the signal step too. That step is late by
  // the finish itself, three hours past its hour, and the deposit
  // step is not late at all, whatever the record's stamp says.
  assert.deepEqual(reading.obligations.map((o) => [o.status, o.late]), [
    ["deposited", true],
    ["deposited", false],
  ]);
  assert.deepEqual(reading.findings, []);

  // A finishedAt with no evidence behind it cannot be written here.
  await h.write("coordinator", "workDeclared", {
    task: "unproven",
    seat: "builder",
    piecesTotal: 1,
    steps: stepsOf("2026-12-17T11:00:00.000Z", "2026-12-18T08:00:00.000Z"),
  });
  await h.refuse(
    "builder",
    "workDeposited",
    { task: "unproven", finishedAt: "2026-12-17T10:30:00.000Z", finishedAtProvenance: { source: "" } },
    /invalid payload|no provenance/,
  );
});

test("bureaucracy does not borrow production's stamp: a rescheduled deadline is not progress", async () => {
  const h = house("2026-12-19T08:00:00.000Z");
  await h.write("coordinator", "workDeclared", {
    task: "front-x",
    seat: "builder",
    front: "x",
    piecesTotal: 2,
    pieces: ["a", "b"],
    steps: [
      { step: "signal", dueAt: "2026-12-19T09:30:00.000Z", awaiting: ["workPieceDeposited"], matchPayload: { piece: "a" } },
      { step: "afternoon", dueAt: "2026-12-19T17:00:00.000Z", awaiting: ["workPieceDeposited"], matchPayload: { piece: "b" } },
      { step: "deposit", dueAt: "2026-12-21T08:00:00.000Z", awaiting: ["workDeposited"] },
    ],
  });
  h.at("2026-12-19T09:00:00.000Z");
  await h.write("builder", "workPieceDeposited", { task: "front-x", piece: "a", pieceOutcome: "deposited" });
  // The freshest record on the task, and on the front, is paperwork
  // about a deadline. In the real log that stamp was the front's
  // last signal on the screen.
  h.at("2026-12-19T20:00:00.000Z");
  await h.write("coordinator", "deadlineRescheduled", {
    task: "front-x",
    front: "x",
    dueAt: "2026-12-22T08:00:00.000Z",
    reason: "the queue moved",
  });

  const reading = h.fold("2026-12-19T21:00:00.000Z");
  const w = reading.work[0];
  assert.equal(w.lastAct?.transition, "deadlineRescheduled");
  assert.equal(w.lastProgress?.at, "2026-12-19T09:00:00.000Z");
  assert.equal(w.lastProgress?.piece, "a");
  assert.equal(w.status, "overdue");
  assert.deepEqual(codes(reading.findings), ["obligation-overdue"]);
  assert.equal(reading.findings[0].obligation, "front-x-afternoon");
  // The paperwork did not move the expectation either. The steps
  // stand as the declaration set them until declared work replaces
  // them, which is a new declaration and not a note.
  assert.equal(reading.obligations[2].dueAt, "2026-12-21T08:00:00.000Z");
});

test("an overdue step whose artifact already stands reads as finished without a deposit, on an injected probe and on the real disk", async () => {
  const h = house("2026-12-19T08:00:00.000Z");
  await h.write("coordinator", "workDeclared", {
    task: "meta-sitting",
    seat: "builder",
    piecesTotal: 1,
    pieces: ["letter"],
    steps: [
      { step: "signal", dueAt: "2026-12-19T09:00:00.000Z", awaiting: ["workPieceDeposited"] },
      {
        step: "deposit",
        dueAt: "2026-12-19T17:00:00.000Z",
        awaiting: ["workDeposited"],
        consequence: "check-artifact-first",
        artifact: "letter.md",
      },
    ],
  });
  h.at("2026-12-19T08:30:00.000Z");
  await h.write("builder", "workPieceDeposited", { task: "meta-sitting", piece: "letter", pieceOutcome: "deposited" });
  const asOf = "2026-12-20T08:00:00.000Z";

  // No disk to probe: the accusation stands, and it carries its
  // consequence with it, so nobody goes and asks the seat first.
  const blind = h.fold(asOf);
  assert.deepEqual(codes(blind.findings), ["obligation-overdue"]);
  assert.match(blind.findings[0].detail, /check letter\.md before asking builder/);

  // The artifact is not there: the seat really is the next question.
  const absent = foldObligations("log.jsonl", h.records, { asOf, artifactProbe: () => false });
  assert.deepEqual(codes(absent.findings), ["obligation-overdue"]);
  assert.match(absent.findings[0].detail, /letter\.md is not there/);

  // The artifact stands. The session finished and never deposited,
  // which is what the reading says, in the finding, the step and
  // the task alike.
  const probed = foldObligations("log.jsonl", h.records, {
    asOf,
    artifactProbe: (artifact) => ({ artifact, exists: true, at: "2026-12-19T16:12:00.000Z" }),
  });
  assert.deepEqual(codes(probed.findings), ["finished-without-deposit"]);
  assert.match(probed.findings[0].detail, /the work finished and nobody deposited it/);
  assert.match(probed.findings[0].detail, /not to be asked why the work stopped/);
  assert.equal(probed.obligations[1].status, "finished-without-deposit");
  assert.equal(probed.obligations[1].artifactReading?.at, "2026-12-19T16:12:00.000Z");
  assert.equal(probed.work[0].status, "finished-without-deposit");
  assert.equal(probed.overdue, 0);
  assert.equal(probed.finishedWithoutDeposit, 1);

  // The command form probes the real disk, relative to the log, and
  // writes nothing while it does it.
  const dir = mkdtempSync(join(tmpdir(), "acta-steps-"));
  try {
    const logPath = join(dir, "operation.jsonl");
    const body = h.records.map((r) => JSON.stringify(r)).join("\n") + "\n";
    writeFileSync(logPath, body, "utf8");
    writeFileSync(join(dir, "letter.md"), "finished, undeposited\n", "utf8");
    const { stdout } = await execFileAsync(
      process.execPath,
      ["src/cli.ts", "obligations", logPath, "--now", asOf],
      { cwd: new URL("..", import.meta.url).pathname },
    );
    assert.match(stdout, /finished-without-deposit: meta-sitting-deposit/);
    assert.match(stdout, /meta-sitting: finished-without-deposit/);
    assert.equal(readFileSync(logPath, "utf8"), body);
    const pure = await execFileAsync(
      process.execPath,
      ["src/cli.ts", "obligations", logPath, "--now", asOf, "--no-artifact-probe"],
      { cwd: new URL("..", import.meta.url).pathname },
    );
    assert.match(pure.stdout, /obligation-overdue: meta-sitting-deposit/);
    assert.match(pure.stdout, /check letter\.md before asking builder/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a long deadline does not replace the short net, and the same work with steps stands fine", async () => {
  const h = house("2026-12-19T08:00:00.000Z");
  // No startsAt, so the ceiling counts from the declaration itself.
  // The guard never sees the record's stamp; the commit path does,
  // and this refusal is its judgement.
  await h.refuse(
    "coordinator",
    "workDeclared",
    {
      task: "alibi",
      seat: "builder",
      piecesTotal: 1,
      steps: [{ step: "deposit", dueAt: "2026-12-22T08:00:00.000Z", awaiting: ["workDeposited"] }],
    },
    /past the declared ceiling of 180 minutes of initial silence; a long deadline does not replace the short net/,
  );
  // With a start, the ceiling counts from the start, and declaring
  // the work days early does not buy silence after it begins.
  await h.refuse(
    "coordinator",
    "workDeclared",
    {
      task: "alibi",
      seat: "builder",
      startsAt: "2026-12-20T08:00:00.000Z",
      piecesTotal: 1,
      steps: [{ step: "deposit", dueAt: "2026-12-23T08:00:00.000Z", awaiting: ["workDeposited"] }],
    },
    /does not replace the short net/,
  );
  assert.equal(h.acta.currentVersion, 0);

  await h.write("coordinator", "workDeclared", {
    task: "alibi",
    seat: "builder",
    piecesTotal: 2,
    pieces: ["a", "b"],
    steps: [
      { step: "signal", dueAt: "2026-12-19T09:00:00.000Z", awaiting: ["workPieceDeposited"], matchPayload: { piece: "a" } },
      { step: "afternoon", dueAt: "2026-12-19T17:00:00.000Z", awaiting: ["workPieceDeposited"], matchPayload: { piece: "b" } },
      { step: "deposit", dueAt: "2026-12-22T08:00:00.000Z", awaiting: ["workDeposited"] },
    ],
  });
  assert.deepEqual(h.records[0].obligations?.map((o) => o.step), ["signal", "afternoon", "deposit"]);

  // Steps that do not rise, a consequence with no artifact behind
  // it, pieces that disagree with their own count, and a task
  // declared twice are all refused where the writer can fix them.
  await h.refuse("coordinator", "workDeclared", {
    task: "tangled", seat: "builder", piecesTotal: 1,
    steps: stepsOf("2026-12-19T10:00:00.000Z", "2026-12-19T09:00:00.000Z"),
  }, /steps do not rise/);
  await h.refuse("coordinator", "workDeclared", {
    task: "tangled", seat: "builder", piecesTotal: 1,
    steps: stepsOf("2026-12-19T09:00:00.000Z", "2026-12-20T08:00:00.000Z", { consequence: "check-artifact-first" }),
  }, /names no artifact to check/);
  await h.refuse("coordinator", "workDeclared", {
    task: "tangled", seat: "builder", piecesTotal: 3, pieces: ["a", "b"],
    steps: stepsOf("2026-12-19T09:00:00.000Z", "2026-12-20T08:00:00.000Z"),
  }, /the count and the names have to agree/);
  await h.refuse("coordinator", "workDeclared", {
    task: "alibi", seat: "builder", piecesTotal: 1,
    steps: stepsOf("2026-12-19T09:00:00.000Z", "2026-12-20T08:00:00.000Z"),
  }, /already stands declared/);
});

test("without a declared ceiling the old behaviour does not change", async () => {
  const { defineActa, workObligations } = await import("../src/index.ts");
  const config = defineActa({
    slices: { s: { schema: { type: "object" }, initial: {} } },
    transitions: {
      declare: {
        slice: "s", seats: ["a"],
        input: { type: "object", required: ["task"], properties: { task: { type: "string" } } },
        apply: (slice) => slice,
        obligations: () => workObligations({
          task: "slow", seat: "a", piecesTotal: 1,
          steps: [{ step: "deposit", dueAt: "2026-12-25T08:00:00.000Z", awaiting: ["declare"] }],
        }),
      },
    },
    seats: { a: {} },
  });
  const acta = new Acta(config, { now: () => new Date("2026-12-19T08:00:00.000Z") });
  const r = await acta.propose("a", "declare", { task: "slow" });
  assert.ok(r.ok, JSON.stringify(r));
  if (r.ok) assert.equal(r.record.obligations?.[0].maxInitialSilenceMinutes, undefined);
});

test("the neighbourhood an author's proof can hold: an empty log, the same stamp twice, a source from the future, and instants without a timezone", async () => {
  const empty = foldObligations("empty.jsonl", [], { asOf: "2026-12-19T08:00:00.000Z" });
  assert.deepEqual([empty.work, empty.obligations, empty.findings], [[], [], []]);

  const h = house("2026-12-19T08:00:00.000Z");
  // Instants without a timezone are refused by name at the commit,
  // in the declaration and in the deposit alike.
  await h.refuse("coordinator", "workDeclared", {
    task: "clockless", seat: "builder", startsAt: "2026-12-19T19:15:00", piecesTotal: 1,
    steps: stepsOf("2026-12-19T09:00:00.000Z", "2026-12-20T08:00:00.000Z"),
  }, /carries no timezone/);
  await h.write("coordinator", "workDeclared", {
    task: "clockless", seat: "builder", piecesTotal: 4,
    steps: stepsOf("2026-12-19T09:00:00.000Z", "2026-12-20T08:00:00.000Z"),
  });
  await h.refuse("builder", "workDeposited", {
    task: "clockless", finishedAt: "2026-12-19T12:00:00",
    finishedAtProvenance: { source: "artifact-stamp" },
  }, /carries no timezone/);

  // The same piece twice under one stamp is one piece standing, and
  // a declaration that only gave a count gets a count back, never
  // invented names.
  h.at("2026-12-19T08:30:00.000Z");
  await h.write("builder", "workPieceDeposited", { task: "clockless", piece: "a", pieceOutcome: "deposited" });
  await h.write("builder", "workPieceDeposited", { task: "clockless", piece: "a", pieceOutcome: "deposited" });
  const twice = h.fold("2026-12-19T10:00:00.000Z").work[0];
  assert.deepEqual(twice.piecesDeposited, ["a"]);
  assert.equal(twice.pieces[0].acts, 2);
  assert.equal(twice.piecesMissing, null);
  assert.equal(twice.piecesMissingCount, 3);
  await h.write("builder", "workPieceDeposited", { task: "clockless", piece: "b", pieceOutcome: "skipped" });
  await h.write("builder", "workPieceDeposited", { task: "clockless", piece: "c", pieceOutcome: "failed" });
  assert.equal(h.fold("2026-12-19T10:00:00.000Z").work[0].piecesMissingCount, 2);

  // A deposit written before the finish it claims. The work closes,
  // the instant is accused, and no duration comes out of it.
  h.at("2026-12-19T12:00:00.000Z");
  await h.write("builder", "workDeposited", {
    task: "clockless",
    finishedAt: "2026-12-20T12:00:00.000Z",
    finishedAtProvenance: { source: "artifact-stamp", ref: "x.md" },
  });
  const future = h.fold("2026-12-21T08:00:00.000Z");
  assert.deepEqual(codes(future.findings), ["finished-at-in-the-future"]);
  assert.equal(future.work[0].status, "finished");
  assert.equal(future.work[0].durationMs, null);
  assert.equal(future.work[0].recordingLagMs, null);

  // Hand-written records get the same judgements in the fold: a due
  // instant with no timezone is malformed rather than read in the
  // reader's city, and a deposit with no provenance closes the work
  // without its instant being trusted.
  const hand: LogRecord[] = [
    {
      seq: 1, version: 1, at: "2026-12-19T08:00:00.000Z", seat: "coordinator",
      transition: "workDeclared", slice: "work", baseVersion: 0,
      payload: { task: "hand", piecesTotal: 1 },
      obligations: [
        { name: "hand-signal", seat: "builder", dueAt: "2026-12-19T09:00:00", awaiting: ["workPieceDeposited"], task: "hand", step: "signal" },
        { name: "hand-deposit", seat: "builder", dueAt: "2026-12-20T08:00:00.000Z", awaiting: ["workDeposited"], matchPayload: { task: "hand" }, task: "hand", step: "deposit" },
      ],
    },
    {
      seq: 2, version: 2, at: "2026-12-21T08:00:00.000Z", seat: "builder",
      transition: "workDeposited", slice: "work", baseVersion: 1,
      payload: { task: "hand", finishedAt: "2026-12-19T12:00:00.000Z" },
    },
  ];
  const reading = foldObligations("hand.jsonl", hand, { asOf: "2026-12-22T08:00:00.000Z" });
  assert.deepEqual(codes(reading.findings), ["obligation-without-due-instant", "deposit-without-provenance"]);
  assert.match(reading.findings[0].detail, /carries no timezone/);
  assert.equal(reading.obligations[0].status, "malformed");
  assert.equal(reading.work[0].status, "finished");
  assert.equal(reading.work[0].durationMs, null);
  assert.equal(reading.work[0].late, true);
});

// The repairs of 2026-12-22, staged by another hand against head
// 9c1fcb0: a bureaucracy act closing a work step (A1b), an artifact
// older than the work converting an overdue step (A2), settled
// pieces past the declared total passing in silence (A3), and a
// deposit finishing the work before its declared start (A4).

test("repair A1b: a work step awaiting a bureaucracy transition is not satisfied by that bureaucracy, and a real piece act still satisfies its step", async () => {
  const h = house("2026-12-21T08:00:00.000Z");
  await h.write("coordinator", "workDeclared", {
    task: "paper-signal",
    seat: "builder",
    piecesTotal: 1,
    steps: [
      { step: "sinal", dueAt: "2026-12-21T09:00:00.000Z", awaiting: ["deadlineRescheduled"] },
      { step: "deposito", dueAt: "2026-12-24T08:00:00.000Z", awaiting: ["workDeposited"] },
    ],
  });
  h.at("2026-12-21T08:30:00.000Z");
  await h.write("coordinator", "deadlineRescheduled", {
    task: "paper-signal",
    dueAt: "2026-12-25T08:00:00.000Z",
    reason: "adiar",
  });
  const folded = h.fold("2026-12-21T12:00:00.000Z");
  const step = folded.obligations.find((o) => o.task === "paper-signal" && o.step === "sinal");
  assert.equal(step?.status, "overdue");
  assert.ok(codes(folded.findings).includes("obligation-overdue"));
  assert.equal(folded.work.find((w) => w.task === "paper-signal")?.lastProgress, null);

  // The neighbouring case that keeps passing: a piece act
  // satisfies the step that awaits it.
  await h.write("coordinator", "workDeclared", {
    task: "real-signal",
    seat: "builder",
    piecesTotal: 1,
    pieces: ["a"],
    steps: [
      { step: "sinal", dueAt: "2026-12-21T09:00:00.000Z", awaiting: ["workPieceDeposited"] },
      { step: "deposito", dueAt: "2026-12-24T08:00:00.000Z", awaiting: ["workDeposited"] },
    ],
  });
  await h.write("builder", "workPieceDeposited", { task: "real-signal", piece: "a", pieceOutcome: "deposited" });
  const closed = h.fold("2026-12-21T12:00:00.000Z");
  assert.equal(
    closed.obligations.find((o) => o.task === "real-signal" && o.step === "sinal")?.status,
    "deposited",
  );
});

test("repair A2: an artifact stamped before the work began does not convert the overdue step, and a stamp from the work's own span still does", async () => {
  const h = house("2026-12-21T08:00:00.000Z");
  await h.write("coordinator", "workDeclared", {
    task: "old-artifact",
    seat: "builder",
    startsAt: "2026-12-21T08:00:00.000Z",
    piecesTotal: 1,
    steps: [
      {
        step: "sinal",
        dueAt: "2026-12-21T09:00:00.000Z",
        awaiting: ["workPieceDeposited"],
        consequence: "check-artifact-first",
        artifact: "saida.md",
      },
      { step: "deposito", dueAt: "2026-12-24T08:00:00.000Z", awaiting: ["workDeposited"] },
    ],
  });
  // No startsAt on this one: the declaration's own instant is the
  // start the artifact is judged against.
  await h.write("coordinator", "workDeclared", {
    task: "old-artifact-no-start",
    seat: "builder",
    piecesTotal: 1,
    steps: [
      {
        step: "sinal",
        dueAt: "2026-12-21T09:00:00.000Z",
        awaiting: ["workPieceDeposited"],
        consequence: "check-artifact-first",
        artifact: "velho.md",
      },
      { step: "deposito", dueAt: "2026-12-24T08:00:00.000Z", awaiting: ["workDeposited"] },
    ],
  });
  const asOf = "2026-12-21T12:00:00.000Z";
  const stale = foldObligations("log.jsonl", h.records, {
    asOf,
    artifactProbe: (artifact) => ({ artifact, exists: true, at: "2026-12-01T00:00:00.000Z" }),
  });
  for (const task of ["old-artifact", "old-artifact-no-start"]) {
    const step = stale.obligations.find((o) => o.task === task && o.step === "sinal");
    assert.equal(step?.status, "overdue", task);
    assert.equal(stale.work.find((w) => w.task === task)?.status, "overdue", task);
  }
  const staleFindings = stale.findings.filter((f) => f.code === "obligation-overdue");
  assert.equal(staleFindings.length, 2);
  assert.match(staleFindings[0].detail, /saida\.md already existed before the work began, stamped 2026-12-01T00:00:00\.000Z/);
  assert.match(staleFindings[1].detail, /velho\.md already existed before the work began/);
  assert.ok(!codes(stale.findings).includes("finished-without-deposit"));

  // The neighbouring case that keeps passing: a stamp inside the
  // work's own span converts the step the way it always did.
  const fresh = foldObligations("log.jsonl", h.records, {
    asOf,
    artifactProbe: (artifact) => ({ artifact, exists: true, at: "2026-12-21T10:00:00.000Z" }),
  });
  assert.equal(
    fresh.obligations.find((o) => o.task === "old-artifact" && o.step === "sinal")?.status,
    "finished-without-deposit",
  );
  assert.ok(codes(fresh.findings).includes("finished-without-deposit"));
});

test("repair A3: settled pieces past the declared total are accused in the fold, with or without declared names, and the missing count does not move", async () => {
  const h = house("2026-12-21T08:00:00.000Z");
  await h.write("coordinator", "workDeclared", {
    task: "overfull",
    seat: "builder",
    piecesTotal: 2,
    steps: [
      { step: "sinal", dueAt: "2026-12-21T09:00:00.000Z", awaiting: ["workPieceDeposited"] },
      { step: "deposito", dueAt: "2026-12-24T08:00:00.000Z", awaiting: ["workDeposited"] },
    ],
  });
  for (const piece of ["a", "b", "c", "d"]) {
    await h.write("builder", "workPieceDeposited", { task: "overfull", piece, pieceOutcome: "deposited" });
  }
  const folded = h.fold("2026-12-21T12:00:00.000Z");
  const w = folded.work[0];
  assert.deepEqual(w.piecesDeposited, ["a", "b", "c", "d"]);
  assert.equal(w.piecesMissingCount, 0);
  assert.deepEqual(w.piecesUndeclared, []);
  const excess = folded.findings.filter((f) => f.code === "pieces-exceed-declared-total");
  assert.equal(excess.length, 1);
  assert.match(excess[0].detail, /4 pieces stand settled \(deposited or skipped\) against a declared piecesTotal of 2/);

  // With declared names the same excess is accused too, on a
  // hand-written log whose acts name a piece the declaration
  // never did (the commit path refuses that act, which is why
  // this half stands on hand-written records).
  const hand: LogRecord[] = [
    {
      seq: 1, version: 1, at: "2026-12-19T08:00:00.000Z", seat: "coordinator",
      transition: "workDeclared", slice: "work", baseVersion: 0,
      payload: { task: "hand-excess", piecesTotal: 2, pieces: ["a", "b"] },
      obligations: [
        { name: "hand-excess-deposit", seat: "builder", dueAt: "2026-12-22T08:00:00.000Z", awaiting: ["workDeposited"], task: "hand-excess", step: "deposit" },
      ],
    },
    ...["a", "b", "c"].map((piece, i): LogRecord => ({
      seq: i + 2, version: i + 2, at: "2026-12-19T09:00:00.000Z", seat: "builder",
      transition: "workPieceDeposited", slice: "work", baseVersion: i + 1,
      payload: { task: "hand-excess", piece, pieceOutcome: "deposited" },
    })),
  ];
  const reading = foldObligations("hand.jsonl", hand, { asOf: "2026-12-19T12:00:00.000Z" });
  const handExcess = reading.findings.filter((f) => f.code === "pieces-exceed-declared-total");
  assert.equal(handExcess.length, 1);
  assert.match(handExcess[0].detail, /3 pieces stand settled \(deposited or skipped\) against a declared piecesTotal of 2/);
});

test("repair A4: the example's deposit guard refuses a finishedAt before the stored startsAt, and a deposit at or after the start still commits", async () => {
  const h = house("2026-12-21T08:00:00.000Z");
  await h.write("coordinator", "workDeclared", {
    task: "early-finish",
    seat: "builder",
    startsAt: "2026-12-21T08:00:00.000Z",
    piecesTotal: 1,
    steps: stepsOf("2026-12-21T09:00:00.000Z", "2026-12-24T08:00:00.000Z"),
  });
  await h.refuse(
    "builder",
    "workDeposited",
    {
      task: "early-finish",
      finishedAt: "2026-12-20T08:00:00.000Z",
      finishedAtProvenance: { source: "mtime-do-artefato", ref: "saida.md" },
    },
    /finishedAt 2026-12-20T08:00:00\.000Z falls before its declared start 2026-12-21T08:00:00\.000Z/,
  );
  // At the start itself the deposit stands, and a declaration
  // that stored no startsAt is judged exactly as before.
  await h.write("builder", "workDeposited", {
    task: "early-finish",
    finishedAt: "2026-12-21T08:00:00.000Z",
    finishedAtProvenance: { source: "mtime-do-artefato", ref: "saida.md" },
  });
  await h.write("coordinator", "workDeclared", {
    task: "no-start-stored",
    seat: "builder",
    piecesTotal: 1,
    steps: stepsOf("2026-12-21T09:00:00.000Z", "2026-12-24T08:00:00.000Z"),
  });
  await h.write("builder", "workDeposited", {
    task: "no-start-stored",
    finishedAt: "2026-12-21T09:30:00.000Z",
    finishedAtProvenance: { source: "relato", ref: "x" },
  });
});
