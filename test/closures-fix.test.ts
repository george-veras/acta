import { test } from "node:test";
import assert from "node:assert/strict";
import { Acta } from "../src/index.ts";
import { closuresConfig, readClosures } from "../examples/closures.ts";
import { readExpectedMechanism, readWaits } from "../examples/waits.ts";

// The fix battery for the staging of 2026-12-22 (front of seq
// 2541), written by the fix hand, not by the staging hand and not
// by the author. Each test names the defect it closes (G-A, G-B,
// G-C, the future verdictAt, D-C, D-D) and the honest case that
// must keep closing beside it. The author's own battery is
// test/closures.test.ts, untouched; this file only adds.

type Rec = Record<string, any>;

function house(start = "2026-12-17T00:00:00.000Z") {
  let clock = Date.parse(start);
  const acta = new Acta(closuresConfig, { now: () => new Date(clock) });
  const write = async (seat: string, transition: string, payload: unknown) => {
    const r = await acta.propose(seat, transition, payload);
    assert.ok(r.ok, `${transition}: ${JSON.stringify(r)}`);
    return r as Rec;
  };
  const refuse = async (seat: string, transition: string, payload: unknown, why: RegExp) => {
    const r = await acta.propose(seat, transition, payload);
    assert.equal(r.ok, false, `expected ${transition} refused matching ${why}, got ${JSON.stringify(r)}`);
    if (!r.ok) assert.match(r.reason, why);
    return r;
  };
  const at = (iso: string) => { clock = Date.parse(iso); };
  const declare = (task: string, worker: string, front: string, extra: Rec = {}) =>
    write("launcher", "workDeclared", { task, worker, class: "agent", front, ...extra });
  const state = () => acta.snapshot().state as Rec;
  const read = (options: Rec = {}) => readClosures(state(), { now: "2026-12-21T20:00:00Z", ...options });
  const row = (task: string) => read().work.find((r) => r.task === task)!;
  return { acta, write, refuse, at, declare, state, read, row };
}

// ---------- G-A: the session-ended terminal gains a shape ----------

test("G-A: session-ended without an exit code is refused, however good the story", async () => {
  const h = house();
  await h.declare("no-code", "s1", "front-a");
  const landed = await h.write("coordinator", "landed", { front: "front-a", pr: "1", merge: "abc1234" });
  await h.refuse("coordinator", "workAdjudicated", {
    task: "no-code", adjudicator: "Deco",
    evidence: { kind: "landed-in-log", seq: landed.record.seq },
    terminal: { kind: "session-ended", at: "2026-12-20T07:23:12Z", source: "the launcher exit record" },
  }, /no numeric exit code/);
  assert.equal(h.row("no-code").status, "declared");
});

test("G-A: session-ended before the declaration is refused", async () => {
  const h = house("2026-12-17T00:00:00.000Z");
  await h.declare("time-travel", "s1", "front-a");
  const landed = await h.write("coordinator", "landed", { front: "front-a", pr: "1", merge: "abc1234" });
  await h.refuse("coordinator", "workAdjudicated", {
    task: "time-travel", adjudicator: "Deco",
    evidence: { kind: "landed-in-log", seq: landed.record.seq },
    terminal: { kind: "session-ended", at: "2026-12-16T07:23:12Z", exitCode: 0, source: "the launcher exit record" },
  }, /before the work was declared/);
  assert.equal(h.row("time-travel").status, "declared");
});

test("G-A: session-ended far in the future is refused, with exit code and source present", async () => {
  const h = house();
  await h.declare("future-end", "s1", "front-a");
  const landed = await h.write("coordinator", "landed", { front: "front-a", pr: "1", merge: "abc1234" });
  await h.refuse("coordinator", "workAdjudicated", {
    task: "future-end", adjudicator: "Deco",
    evidence: { kind: "landed-in-log", seq: landed.record.seq },
    terminal: { kind: "session-ended", at: "2027-06-01T00:00:00Z", exitCode: 0, source: "the launcher exit record" },
  }, /more than 7 days past the newest instant this log knows/);
  assert.equal(h.row("future-end").status, "declared");
});

test("G-A honest case: the 2954 shape still closes (exit record, exitCode 0, named source)", async () => {
  const h = house();
  await h.declare("of03-contrapartes-do-legado-seg1-2012", "sseg1", "of03");
  const landed = await h.write("coordinator", "landed", { front: "of03-149", pr: "415", merge: "deadbeef4150" });
  await h.write("coordinator", "workAdjudicated", {
    task: "of03-contrapartes-do-legado-seg1-2012",
    adjudicator: "Deco",
    evidence: { kind: "landed-in-log", seq: landed.record.seq },
    terminal: { kind: "session-ended", at: "2026-12-20T07:23:12Z", exitCode: 0, source: "the launcher exit record, read on 2026-12-21" },
    reason: "PR 415 landed; the session never deposited because signing stayed cold",
  });
  const r = h.row("of03-contrapartes-do-legado-seg1-2012");
  assert.equal(r.status, "adjudicated");
  assert.equal(r.depositOwed, false);
});

// ---------- G-B: self-certification by case or spaces ----------

test("G-B: adjudicator equal to the worker up to case is refused", async () => {
  const h = house();
  await h.declare("self-case", "s1", "front-a", { dueAt: "2026-12-18T00:00:00Z" });
  const miss = await h.write("watcher", "depositMissed", { deadline: "d-case", task: "self-case", session: "s1" });
  const landed = await h.write("coordinator", "landed", { front: "front-a", pr: "1", merge: "abc1234" });
  await h.refuse("coordinator", "workAdjudicated", {
    task: "self-case", adjudicator: "S1",
    evidence: { kind: "landed-in-log", seq: landed.record.seq },
    terminal: { kind: "watcher-miss", seq: miss.record.seq },
  }, /cannot certify its own silence/);
  assert.equal(h.row("self-case").status, "declared");
});

test("G-B: adjudicator equal to the worker up to surrounding spaces is refused", async () => {
  const h = house();
  await h.declare("self-space", "s1", "front-a", { dueAt: "2026-12-18T00:00:00Z" });
  const miss = await h.write("watcher", "depositMissed", { deadline: "d-space", task: "self-space", session: "s1" });
  const landed = await h.write("coordinator", "landed", { front: "front-a", pr: "1", merge: "abc1234" });
  await h.refuse("coordinator", "workAdjudicated", {
    task: "self-space", adjudicator: " s1",
    evidence: { kind: "landed-in-log", seq: landed.record.seq },
    terminal: { kind: "watcher-miss", seq: miss.record.seq },
  }, /cannot certify its own silence/);
  // A genuinely different hand, typed with stray spaces and
  // different case, still closes: normalization refuses identity,
  // it does not refuse typography.
  await h.write("coordinator", "workAdjudicated", {
    task: "self-space", adjudicator: " Deco ",
    evidence: { kind: "landed-in-log", seq: landed.record.seq },
    terminal: { kind: "watcher-miss", seq: miss.record.seq },
  });
  assert.equal(h.row("self-space").status, "adjudicated");
});

test("G-B: verifier equal to the worker up to case or spaces is refused on the verdict", async () => {
  const h = house("2026-12-20T08:00:00.000Z");
  await h.declare("front-192-fix", "s192", "192", { dueAt: "2026-12-20T10:00:00Z" });
  const verdict = (verifier: string) => ({
    task: "front-192-fix", verifier, verdict: "green with notes",
    verdictAt: "2026-12-20T08:15:30Z", reason: "no CI run for the exact head", unblockOwner: "Deco",
  });
  await h.refuse("verifier", "verificationVerdictDelivered", verdict("S192"), /verified by its own worker/);
  await h.refuse("verifier", "verificationVerdictDelivered", verdict(" s192"), /verified by its own worker/);
  await h.write("verifier", "verificationVerdictDelivered", verdict("other-hand"));
  assert.equal(h.row("front-192-fix").verification.unblockOwner, "Deco");
});

// ---------- The future verdictAt (house staging, same family) ----------

test("verdictAt in the year 2999 is refused", async () => {
  const h = house("2026-12-20T08:00:00.000Z");
  await h.declare("future-verdict", "s1", "front-a", { dueAt: "2026-12-20T10:00:00Z" });
  await h.refuse("verifier", "verificationVerdictDelivered", {
    task: "future-verdict", verifier: "other-hand", verdict: "green",
    verdictAt: "2999-01-01T00:00:00Z", reason: "blocked", unblockOwner: "Deco",
  }, /more than 7 days past the newest instant this log knows/);
  assert.equal(h.row("future-verdict").verification, undefined);
});

test("verdictAt before the declaration is refused", async () => {
  const h = house("2026-12-20T08:00:00.000Z");
  await h.declare("early-verdict", "s1", "front-a", { dueAt: "2026-12-20T10:00:00Z" });
  await h.refuse("verifier", "verificationVerdictDelivered", {
    task: "early-verdict", verifier: "other-hand", verdict: "green",
    verdictAt: "2026-12-19T08:15:30Z", reason: "blocked", unblockOwner: "Deco",
  }, /before the work was declared/);
});

test("verdictAt honest case: the 192 shape still stands and the false miss is still refused", async () => {
  const h = house("2026-12-20T08:00:00.000Z");
  await h.declare("front-192-honest", "s192", "192", { dueAt: "2026-12-20T10:00:00Z" });
  await h.write("verifier", "verificationVerdictDelivered", {
    task: "front-192-honest", verifier: "other-hand", verdict: "green with notes",
    verdictAt: "2026-12-20T08:15:30Z", reason: "no CI run for the exact head",
    unblockOwner: "Deco", evidence: "the verdict file on disk",
  });
  h.at("2026-12-20T10:46:05.000Z");
  await h.refuse("watcher", "workMissed", { task: "front-192-honest", dueAt: "2026-12-20T10:00:00Z", declaredSeq: 1 },
    /verdict delivered at 2026-12-20T08:15:30Z.*it came/s);
  const r = h.row("front-192-honest");
  assert.equal(r.stalled, false);
  assert.equal(r.depositOwed, false);
});

// ---------- G-C: one fact must not count as two openings ----------

const dupGates = (matchA: Rec, matchB: Rec) => ([
  { id: "g1", owner: "Deco", condition: { kind: "log-fact", transition: "landed", match: matchA } },
  { id: "g2", owner: "george", condition: { kind: "log-fact", transition: "landed", match: matchB } },
]);

test("G-C: waitDeclared refuses two log-fact gates with the same condition under different ids", async () => {
  const h = house();
  await h.refuse("coordinator", "waitDeclared", {
    wait: "dup-wait", kind: "ambiente", unlock: "153 lands",
    gates: dupGates({ front: "153" }, { front: "153" }),
  }, /same log-fact condition.*one fact would count as two openings/s);
  // Field order in the match does not hide the duplicate.
  await h.refuse("coordinator", "waitDeclared", {
    wait: "dup-wait-2", kind: "ambiente", unlock: "153 lands",
    gates: dupGates({ front: "153", task: "x" }, { task: "x", front: "153" }),
  }, /same log-fact condition/);
  // Distinct conditions under distinct ids still stand.
  await h.write("coordinator", "waitDeclared", {
    wait: "ok-wait", kind: "ambiente", unlock: "two facts",
    gates: [
      { id: "g1", owner: "Deco", condition: { kind: "log-fact", transition: "landed", match: { front: "153" } } },
      { id: "g2", owner: "Deco", condition: { kind: "log-fact", transition: "landed", match: { front: "154" } } },
    ],
  });
});

test("G-C: a partial whose remainder wait carries a duplicated condition is refused whole", async () => {
  const h = house();
  await h.declare("partial-dup", "s1", "front-a");
  await h.refuse("coordinator", "workPartiallyClosed", {
    task: "partial-dup", completed: "half of it",
    wait: {
      wait: "partial-dup-rest", kind: "ambiente", unlock: "153 lands",
      gates: dupGates({ front: "153" }, { front: "153" }),
    },
  }, /remainder wait cannot be born: .*same log-fact condition/s);
  assert.equal(h.row("partial-dup").status, "declared", "half a partial closure must not stand");
});

// ---------- D-C: a landing that names its task belongs to it ----------

test("D-C: an anchor whose fact names another task in fields is refused, and still closes its owner", async () => {
  const h = house();
  await h.declare("task-a", "sa", "front-a", { dueAt: "2026-12-18T00:00:00Z" });
  const missA = await h.write("watcher", "depositMissed", { deadline: "da", task: "task-a", session: "sa" });
  await h.declare("task-b", "sb", "front-b", { dueAt: "2026-12-18T00:00:00Z" });
  const missB = await h.write("watcher", "depositMissed", { deadline: "db", task: "task-b", session: "sb" });
  const landed = await h.write("coordinator", "landed", { front: "front-b-other", task: "task-b", pr: "7", merge: "b123456" });
  await h.refuse("coordinator", "workAdjudicated", {
    task: "task-a", adjudicator: "Deco",
    evidence: { kind: "landed-in-log", seq: landed.record.seq },
    terminal: { kind: "watcher-miss", seq: missA.record.seq },
  }, /names task "task-b" in its own fields/);
  assert.equal(h.row("task-a").status, "declared");
  await h.write("coordinator", "workAdjudicated", {
    task: "task-b", adjudicator: "Deco",
    evidence: { kind: "landed-in-log", seq: landed.record.seq },
    terminal: { kind: "watcher-miss", seq: missB.record.seq },
  });
  assert.equal(h.row("task-b").status, "adjudicated");
});

test("D-C honest case: a landing with no task in fields still anchors another front's work", async () => {
  const h = house();
  await h.declare("no-field-task", "s1", "front-a", { dueAt: "2026-12-18T00:00:00Z" });
  const miss = await h.write("watcher", "depositMissed", { deadline: "dn", task: "no-field-task", session: "s1" });
  const landed = await h.write("coordinator", "landed", { front: "front-a-other-name", pr: "9", merge: "c123456" });
  await h.write("coordinator", "workAdjudicated", {
    task: "no-field-task", adjudicator: "Deco",
    evidence: { kind: "landed-in-log", seq: landed.record.seq },
    terminal: { kind: "watcher-miss", seq: miss.record.seq },
  });
  assert.equal(h.row("no-field-task").status, "adjudicated");
});

// ---------- D-D: the observed hour needs a zone too ----------

test("D-D: an observed hour without a zone reads unreadable-instant, never as-expected", () => {
  const expected = { name: "day-one-check", nextRunAt: "2026-12-22T02:20:00Z", readAt: "2026-12-21T19:00:00Z" };
  const now = "2026-12-21T20:00:00Z";
  const zoneless = readExpectedMechanism(expected, [{ name: "day-one-check", nextRunAt: "2026-12-22T02:20:00" }], { now });
  assert.equal(zoneless.status, "unreadable-instant");
  assert.match(zoneless.detail, /not an instant with a zone/);
  const otherHour = readExpectedMechanism(expected, [{ name: "day-one-check", nextRunAt: "2026-12-23T02:20:00" }], { now });
  assert.equal(otherHour.status, "unreadable-instant", "an unreadable hour must not be named rescheduled either");
  const zoned = readExpectedMechanism(expected, [{ name: "day-one-check", nextRunAt: expected.nextRunAt, enabled: true }], { now });
  assert.equal(zoned.status, "as-expected");
  // And on the wait row a shell consumes, not only in the helper.
  const waits = { open: [{ wait: "w", kind: "ambiente", unlock: "x", expectedMechanism: expected, declaredSeq: 1, declaredAt: now }], resolved: [] };
  const row = readWaits(waits as any, { now, observedMechanisms: [{ name: "day-one-check", nextRunAt: "2026-12-22T02:20:00" }] }).rows[0];
  assert.equal(row.mechanisms[0].status, "unreadable-instant");
});
