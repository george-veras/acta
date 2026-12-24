import { test } from "node:test";
import assert from "node:assert/strict";
import { Acta } from "../src/index.ts";
import { capacityConfig, readCapacity } from "../examples/capacity.ts";

// Capacity, readiness and the pull effect, proven by the names of
// the cases in the brief of 2026-12-20. Synthetic logs, faithful
// facts. This is the author's proof, in shadow: every proposal is
// a transition in the log and nothing here spawns anything.
// Staging by another hand is a separate act.

type Rec = Record<string, any>;

function house(start = "2026-12-20T16:43:00.000Z") {
  let clock = Date.parse(start);
  const acta = new Acta(capacityConfig as any, { now: () => new Date(clock) });
  const write = async (seat: string, transition: string, payload: unknown) => {
    const r = await acta.propose(seat, transition, payload);
    assert.ok(r.ok, `${transition}: ${JSON.stringify(r)}`);
    return r;
  };
  const refuse = async (seat: string, transition: string, payload: unknown, why: RegExp) => {
    const r = await acta.propose(seat, transition, payload);
    assert.equal(r.ok, false, `expected ${transition} refused matching ${why}, got ${JSON.stringify(r)}`);
    if (!r.ok) assert.match(r.reason, why);
    return r;
  };
  const settle = () => acta.settle();
  const state = () => acta.snapshot().state as Rec;
  const read = (now: string) => readCapacity(state(), { now });
  const at = (iso: string) => { clock = Date.parse(iso); };
  return { acta, write, refuse, settle, state, read, at };
}

const reading = (engine: string, seatsTotal: number, quota: Rec[], extra: Rec = {}) => ({
  engine,
  seatsTotal,
  quota,
  source: "house-pulse",
  observedAt: "2026-12-20T16:43:00.000Z",
  expiresAt: "2026-12-20T17:43:00.000Z",
  ...extra,
});

test("today, restaged: free seats on the coordinator engine, ready pieces dated by convenience, the pull proposes without George detecting", async () => {
  const h = house();
  await h.write("coordinator", "capacityObserved", reading("deco", 10, [{ name: "weekly", remainingPct: 60 }]));
  // The piece was scheduled for a clock hour out of convenience;
  // readiness replaces the clock: it is declared ready, now.
  await h.write("coordinator", "readyDeclared", {
    front: "front-a", task: "piece-a", cost: { turns: 12, quota: [{ window: "weekly", pct: 5 }] }, engines: ["deco"],
  });
  await h.settle();
  const out = h.read("2026-12-20T16:44:00.000Z");
  assert.equal(out.proposals.length, 1);
  assert.equal(out.proposals[0].task, "piece-a");
  assert.equal(out.proposals[0].engine, "deco");
  assert.equal(out.proposals[0].shadow, true);
  assert.equal(out.proposals[0].claim.task, "piece-a");
  assert.ok(Date.parse(out.proposals[0].claim.expiresAt) > Date.parse("2026-12-20T16:44:00.000Z"));
  assert.equal(out.engines.find((e) => e.engine === "deco")!.seatsFree, 10);
});

test("today, the stale reading variant: the pull does not propose and says it does not know", async () => {
  const h = house();
  await h.write("coordinator", "readyDeclared", {
    front: "front-a", task: "piece-a", cost: { turns: 12, quota: [{ window: "weekly", pct: 5 }] }, engines: ["deco"],
  });
  await h.settle();
  assert.equal(h.read("2026-12-20T16:44:00.000Z").proposals.length, 0, "no reading yet, no proposal");
  // A tick whose only reading is already expired: dry, with the reason.
  h.at("2026-12-20T19:00:00.000Z");
  await h.write("coordinator", "pullTick", {
    at: "2026-12-20T19:00:00.000Z",
    readings: [reading("deco", 10, [{ name: "weekly", remainingPct: 60 }], { observedAt: "2026-12-20T16:43:00.000Z", expiresAt: "2026-12-20T17:43:00.000Z" })],
  });
  await h.settle();
  const out = h.read("2026-12-20T19:00:00.000Z");
  assert.equal(out.proposals.length, 0, "a stale reading proposes nothing");
  const last = out.assessments.at(-1)!;
  assert.equal(last.outcome, "dry");
  assert.ok(last.reasons.some((r) => r.code === "stale-capacity"), JSON.stringify(last));
});

test("front 178 at 09:31: five free seats, 293 minutes early, the weekly window at 92 percent spent", async () => {
  const h = house("2026-12-20T17:31:00.000Z");
  await h.write("coordinator", "capacityObserved", reading("claude", 6, [
    { name: "five-hour", remainingPct: 79 },
    { name: "weekly", remainingPct: 8 },
  ], { observedAt: "2026-12-20T17:31:00.000Z", expiresAt: "2026-12-20T18:31:00.000Z" }));
  await h.write("coordinator", "workDeclaredOnEngine", { front: "other", task: "running-one", engine: "claude" });
  await h.write("coordinator", "readyDeclared", {
    front: "front-178", task: "front-178-whole",
    cost: { turns: 40, quota: [{ window: "weekly", pct: 15 }, { window: "five-hour", pct: 20 }] },
    engines: ["claude"],
  });
  await h.write("coordinator", "readyDeclared", {
    front: "front-178", task: "front-178-segment",
    cost: { turns: 10, quota: [{ window: "weekly", pct: 5 }, { window: "five-hour", pct: 10 }] },
    engines: ["claude"],
  });
  await h.settle();
  const out = h.read("2026-12-20T17:32:00.000Z");
  assert.equal(out.engines.find((e) => e.engine === "claude")!.seatsFree, 5);
  assert.deepEqual(out.proposals.map((p) => p.task), ["front-178-segment"], "the segment that fits is proposed, the whole that does not fit is not");
  const judged = (h.state().capacity.pieces as Rec[]).find((p) => p.task === "front-178-whole")!;
  assert.equal(judged.status, "ready", "the unfitted piece stays ready and named, not silently dropped");
});

test("a seat frees at three in the morning: the deposit proposes the next ready piece with nobody awake", async () => {
  const h = house("2026-12-21T11:00:00.000Z");
  await h.write("coordinator", "capacityObserved", reading("deco", 1, [{ name: "weekly", remainingPct: 50 }], { observedAt: "2026-12-21T11:00:00.000Z", expiresAt: "2026-12-21T13:00:00.000Z" }));
  await h.write("coordinator", "workDeclaredOnEngine", { front: "night", task: "night-work", engine: "deco" });
  await h.write("coordinator", "readyDeclared", { front: "dawn", task: "dawn-piece", cost: { turns: 8 }, engines: ["deco"] });
  await h.settle();
  assert.equal(h.read("2026-12-21T11:01:00.000Z").proposals.length, 0, "no free seat, no proposal");
  h.at("2026-12-21T11:00:00.000Z");
  await h.write("coordinator", "workDepositedOnEngine", { front: "night", task: "night-work", engine: "deco" });
  await h.settle();
  const out = h.read("2026-12-21T11:02:00.000Z");
  assert.deepEqual(out.proposals.map((p) => p.task), ["dawn-piece"]);
});

test("the last gate opens: the landing turns the piece ready and the pull proposes it in the same chain", async () => {
  const h = house();
  await h.write("coordinator", "capacityObserved", reading("deco", 4, [{ name: "weekly", remainingPct: 50 }]));
  await h.write("coordinator", "blockedDeclared", {
    front: "waiting-front", task: "gated-piece", cost: { turns: 6 }, engines: ["deco"],
    gates: [{ id: "landing-of-x", condition: { transition: "landed", match: { front: "x-front", task: "x-task" } } }],
  });
  await h.settle();
  assert.equal(h.read("2026-12-20T16:44:00.000Z").proposals.length, 0);
  await h.write("coordinator", "landed", { front: "other-front", task: "other-task", pr: 99, merge: "abc" });
  await h.settle();
  assert.equal(h.read("2026-12-20T16:44:00.000Z").proposals.length, 0, "a landing for another front and task opens nothing");
  await h.write("coordinator", "landed", { front: "x-front", task: "x-task", pr: 100, merge: "def" });
  await h.settle();
  const out = h.read("2026-12-20T16:45:00.000Z");
  assert.deepEqual(out.proposals.map((p) => p.task), ["gated-piece"]);
  const piece = out.pieces.find((p) => p.task === "gated-piece")!;
  assert.equal(piece.gates![0].opened !== undefined, true);
});

test("two ready pieces colliding on the same file: one is proposed, the other waits with the collision named", async () => {
  const h = house();
  await h.write("coordinator", "capacityObserved", reading("deco", 4, [{ name: "weekly", remainingPct: 50 }]));
  await h.write("coordinator", "readyDeclared", {
    front: "f1", task: "piece-one", cost: { turns: 5 }, engines: ["deco"],
    collidesWith: [{ front: "f2", task: "piece-two" }],
  });
  await h.write("coordinator", "readyDeclared", {
    front: "f2", task: "piece-two", cost: { turns: 5 }, engines: ["deco"],
    collidesWith: [{ front: "f1", task: "piece-one" }],
  });
  await h.settle();
  const out = h.read("2026-12-20T16:44:00.000Z");
  assert.equal(out.proposals.length, 1);
  h.at("2026-12-20T16:50:00.000Z");
  await h.write("coordinator", "pullTick", { at: "2026-12-20T16:50:00.000Z", readings: [reading("deco", 4, [{ name: "weekly", remainingPct: 50 }], { observedAt: "2026-12-20T16:50:00.000Z", expiresAt: "2026-12-20T17:50:00.000Z" })] });
  await h.settle();
  const out2 = h.read("2026-12-20T16:50:00.000Z");
  assert.equal(out2.proposals.length, 1, "the tick does not propose the colliding piece either");
});

test("nothing ready with a free seat: the state says dry queue with the reason and what preparation is missing", async () => {
  const h = house();
  h.at("2026-12-20T18:00:00.000Z");
  await h.write("coordinator", "pullTick", {
    at: "2026-12-20T18:00:00.000Z",
    readings: [reading("deco", 3, [{ name: "weekly", remainingPct: 80 }], { observedAt: "2026-12-20T18:00:00.000Z", expiresAt: "2026-12-20T19:00:00.000Z" })],
  });
  await h.settle();
  const out = h.read("2026-12-20T18:00:00.000Z");
  assert.equal(out.proposals.length, 0);
  const last = out.assessments.at(-1)!;
  assert.equal(last.outcome, "dry");
  assert.ok(last.reasons.some((r) => r.code === "nothing-ready"), JSON.stringify(last));
  assert.ok(out.dry !== null && /nothing-ready/.test(out.dry.reason));
});

test("the neighbourhood: duplicates, empty lists, zoneless and future instants, and a second proposal for the same piece", async () => {
  const h = house();
  await h.refuse("coordinator", "capacityObserved", reading("deco", 2, []), /empty list/);
  await h.refuse("coordinator", "capacityObserved", reading("deco", 2, [{ name: "weekly", remainingPct: 50 }], { observedAt: "2026-12-20T16:43:00" }), /not an instant with a zone/);
  await h.refuse("coordinator", "capacityObserved", reading("deco", 2, [{ name: "weekly", remainingPct: 50 }, { name: "weekly", remainingPct: 40 }]), /read twice/);
  await h.refuse("coordinator", "readyDeclared", { front: "f", task: "t", cost: { turns: 3 }, engines: [] }, /fits no engine/);
  await h.refuse("coordinator", "readyDeclared", { front: "f", task: "t", cost: { turns: 3 }, engines: ["deco"], notBefore: "2026-12-21T00:00:00.000Z" }, /no reason in field/);
  await h.refuse("coordinator", "blockedDeclared", {
    front: "f", task: "t2", cost: { turns: 3 }, engines: ["deco"],
    gates: [
      { id: "g1", condition: { transition: "landed", match: { front: "a", task: "b" } } },
      { id: "g2", condition: { transition: "landed", match: { front: "a", task: "b" } } },
    ],
  }, /same condition/);
  await h.refuse("coordinator", "pullTick", {
    at: "2026-12-20T18:00:00.000Z",
    readings: [reading("deco", 2, [{ name: "weekly", remainingPct: 50 }], { observedAt: "2026-12-20T19:00:00.000Z", expiresAt: "2026-12-20T20:00:00.000Z" })],
  }, /in the future/);
  await h.write("coordinator", "capacityObserved", reading("deco", 2, [{ name: "weekly", remainingPct: 50 }]));
  await h.write("coordinator", "readyDeclared", { front: "f", task: "t", cost: { turns: 3 }, engines: ["deco"] });
  await h.refuse("coordinator", "readyDeclared", { front: "f", task: "t", cost: { turns: 3 }, engines: ["deco"] }, /already declared/);
  await h.settle();
  const out = h.read("2026-12-20T16:44:00.000Z");
  assert.equal(out.proposals.filter((p) => p.task === "t").length, 1, "the effect ran on several versions and proposed the piece exactly once");
  await h.refuse("puller", "dispatchProposed", { front: "f", task: "t", engine: "deco", judgedAtVersion: 1, claimExpiresAt: "2026-12-20T20:00:00.000Z" }, /already has a standing proposal|status/);
});

test("promotion: the slice is born in shadow, and a shadow proposal refuses the claim by name", async () => {
  const h = house();
  await h.write("coordinator", "capacityObserved", reading("deco", 2, [{ name: "weekly", remainingPct: 50 }]));
  await h.write("coordinator", "readyDeclared", { front: "f", task: "shadow-piece", cost: { turns: 3 }, engines: ["deco"] });
  await h.settle();
  const out = h.read("2026-12-20T16:44:00.000Z");
  assert.equal(out.mode, "shadow");
  assert.equal(out.proposals.length, 1);
  assert.equal(out.proposals[0].shadow, true);
  await h.refuse("dispatcher", "dispatchClaimed", { front: "f", task: "shadow-piece", engine: "deco", proposalSeq: out.proposals[0].seq }, /shadow proposal/);
});

test("promotion: the mode is declared with its reason, and a live proposal is claimed into open work in one record", async () => {
  const h = house();
  await h.refuse("coordinator", "pullModeDeclared", { mode: "live", reason: " " }, /no reason in field/);
  await h.write("coordinator", "pullModeDeclared", { mode: "live", reason: "owner order of 2026-12-23: the shadow judgement moved forward" });
  await h.refuse("coordinator", "pullModeDeclared", { mode: "live", reason: "again" }, /already stands/);
  await h.write("coordinator", "capacityObserved", reading("deco", 2, [{ name: "weekly", remainingPct: 50 }]));
  await h.write("coordinator", "readyDeclared", { front: "f", task: "live-piece", cost: { turns: 3 }, engines: ["deco"] });
  await h.settle();
  const out = h.read("2026-12-20T16:44:00.000Z");
  assert.equal(out.mode, "live");
  assert.equal(out.proposals.length, 1);
  assert.equal(out.proposals[0].shadow, false);
  const seq = out.proposals[0].seq;
  await h.refuse("dispatcher", "dispatchClaimed", { front: "f", task: "live-piece", engine: "claude", proposalSeq: seq }, /stands for/);
  await h.refuse("dispatcher", "dispatchClaimed", { front: "f", task: "live-piece", engine: "deco", proposalSeq: seq + 999 }, /no standing proposal/);
  await h.write("dispatcher", "dispatchClaimed", { front: "f", task: "live-piece", engine: "deco", proposalSeq: seq, session: "adapter-run-1" });
  await h.settle();
  const after = h.read("2026-12-20T16:45:00.000Z");
  assert.equal(after.proposals.length, 0, "the claimed proposal is taken down in the same record that opens the work");
  assert.equal(after.engines.find((e) => e.engine === "deco")!.seatsFree, 1, "the claimed piece occupies its seat in the fold");
  await h.refuse("dispatcher", "dispatchClaimed", { front: "f", task: "live-piece", engine: "deco", proposalSeq: seq }, /no standing proposal/);
});

test("promotion: an expired live claim refuses the claim, and the mode can be declared back to shadow", async () => {
  const h = house();
  await h.write("coordinator", "pullModeDeclared", { mode: "live", reason: "owner order" });
  await h.write("coordinator", "capacityObserved", reading("deco", 1, [{ name: "weekly", remainingPct: 50 }]));
  await h.write("coordinator", "readyDeclared", { front: "f", task: "expiring-piece", cost: { turns: 3 }, engines: ["deco"] });
  await h.settle();
  const seq = h.read("2026-12-20T16:44:00.000Z").proposals[0].seq;
  // Three hours later an unrelated open-work record stamps the
  // fold past the claim's expiry without re-judging the piece:
  // the claim attempt meets the expired claim standing.
  h.at("2026-12-20T19:50:00.000Z");
  await h.write("coordinator", "workDeclaredOnEngine", { front: "other", task: "other-work", engine: "claude" });
  await h.refuse("dispatcher", "dispatchClaimed", { front: "f", task: "expiring-piece", engine: "deco", proposalSeq: seq }, /expired/);
  await h.write("coordinator", "pullModeDeclared", { mode: "shadow", reason: "the owner paused the pull" });
  assert.equal(h.read("2026-12-20T19:51:00.000Z").mode, "shadow");
});

test("lifecycle: a claimed piece that is discharged is judged again and proposed anew", async () => {
  const h = house();
  await h.write("coordinator", "pullModeDeclared", { mode: "live", reason: "owner order" });
  await h.write("coordinator", "capacityObserved", reading("deco", 1, [{ name: "weekly", remainingPct: 50 }]));
  await h.write("coordinator", "readyDeclared", { front: "f", task: "round-trip", cost: { turns: 3 }, engines: ["deco"] });
  await h.settle();
  const first = h.read("2026-12-20T16:44:00.000Z").proposals[0];
  await h.write("dispatcher", "dispatchClaimed", { front: "f", task: "round-trip", engine: "deco", proposalSeq: first.seq });
  await h.settle();
  assert.equal(h.read("2026-12-20T16:45:00.000Z").pieces.find((p) => p.task === "round-trip")!.status, "open");
  await h.write("coordinator", "workDischargedOnEngine", { front: "f", task: "round-trip", engine: "deco" });
  await h.settle();
  const out = h.read("2026-12-20T16:46:00.000Z");
  assert.equal(out.pieces.find((p) => p.task === "round-trip")!.status, "proposed", "a discharged piece is judged again, never wedged as already-proposed with no proposal standing");
  assert.equal(out.proposals.length, 1);
  assert.notEqual(out.proposals[0].seq, first.seq);
  assert.equal(out.proposals[0].shadow, false);
});

test("lifecycle: a claimed piece that deposits is done and is never proposed again", async () => {
  const h = house();
  await h.write("coordinator", "pullModeDeclared", { mode: "live", reason: "owner order" });
  await h.write("coordinator", "capacityObserved", reading("deco", 2, [{ name: "weekly", remainingPct: 50 }]));
  await h.write("coordinator", "readyDeclared", { front: "f", task: "one-way", cost: { turns: 3 }, engines: ["deco"] });
  await h.settle();
  const proposal = h.read("2026-12-20T16:44:00.000Z").proposals[0];
  await h.write("dispatcher", "dispatchClaimed", { front: "f", task: "one-way", engine: "deco", proposalSeq: proposal.seq });
  await h.write("coordinator", "workDepositedOnEngine", { front: "f", task: "one-way", engine: "deco" });
  await h.settle();
  await h.write("coordinator", "pullTick", { at: "2026-12-20T16:50:00.000Z", readings: [reading("deco", 2, [{ name: "weekly", remainingPct: 50 }])] });
  await h.settle();
  const out = h.read("2026-12-20T16:51:00.000Z");
  assert.equal(out.pieces.find((p) => p.task === "one-way")!.status, "done");
  assert.equal(out.proposals.filter((p) => p.task === "one-way").length, 0, "a deposited piece is not proposed again");
});

test("lifecycle: an original that fires on its own opens the piece, and the judge writes no second proposal for it", async () => {
  const h = house();
  await h.write("coordinator", "capacityObserved", reading("deco", 2, [{ name: "weekly", remainingPct: 50 }]));
  await h.write("coordinator", "readyDeclared", { front: "f", task: "self-fired", cost: { turns: 3 }, engines: ["deco"] });
  await h.settle();
  await h.write("coordinator", "workDeclaredOnEngine", { front: "f", task: "self-fired", engine: "deco" });
  await h.settle();
  await h.write("coordinator", "pullTick", { at: "2026-12-20T16:50:00.000Z", readings: [reading("deco", 2, [{ name: "weekly", remainingPct: 50 }])] });
  await h.settle();
  const out = h.read("2026-12-20T16:51:00.000Z");
  assert.equal(out.pieces.find((p) => p.task === "self-fired")!.status, "open");
  assert.equal(out.proposals.filter((p) => p.task === "self-fired" && !p.stale).length, 0, "no live second proposal stands for work already open");
});

test("the claim in the proposal: an original that fires on its own makes the standing proposal stale, never doubled", async () => {
  const h = house();
  await h.write("coordinator", "capacityObserved", reading("claude", 3, [{ name: "weekly", remainingPct: 50 }]));
  await h.write("coordinator", "readyDeclared", { front: "runonce-front", task: "runonce-piece", cost: { turns: 4 }, engines: ["claude"] });
  await h.settle();
  assert.equal(h.read("2026-12-20T16:44:00.000Z").proposals.length, 1);
  // The original scheduled job fires on its own clock and declares
  // its work in the same log: the proposal reads stale in the open.
  await h.write("coordinator", "workDeclaredOnEngine", { front: "runonce-front", task: "runonce-piece", engine: "claude" });
  await h.settle();
  const out = h.read("2026-12-20T16:45:00.000Z");
  assert.equal(out.proposals.length, 1);
  assert.ok(out.proposals[0].stale !== undefined, "the reader names the proposal stale instead of proposing a second dispatch");
});
