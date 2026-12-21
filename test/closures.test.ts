import { test } from "node:test";
import assert from "node:assert/strict";
import { Acta, defineActa } from "../src/index.ts";
import { closuresConfig, readClosures } from "../examples/closures.ts";
import { setLegacyDeadlineResolver, watchConfig } from "../examples/coordinator-watch.ts";
import { evaluateWaits, readExpectedMechanism, readWaits } from "../examples/waits.ts";

// The closures and gates front, proven by the names of the cases
// that grew it. The logs here are synthetic and faithful to the
// facts: where the design asks for an anchor, the seq is the real
// one from the reference operation, reached through the commit
// path with a padding seat rather than faked in a fixture. Worker
// names and some front names are synthetic where the brief did
// not carry them. This is the author's proof; staging by another
// hand is a separate act and nothing here replaces it.

type Rec = Record<string, any>;

const config = defineActa({
  ...closuresConfig,
  slices: {
    ...closuresConfig.slices,
    ticks: { schema: { type: "object", properties: { n: { type: "number" } } }, initial: { n: 0 } },
  },
  transitions: {
    ...closuresConfig.transitions,
    tick: {
      slice: "ticks",
      seats: ["padder"],
      input: { type: "object", additionalProperties: false, properties: {} },
      apply: (slice: unknown) => ({ n: (slice as { n: number }).n + 1 }),
    },
  },
  seats: { ...closuresConfig.seats, padder: { manifest: { transitions: ["tick"] } } },
});

function house(start = "2026-12-17T00:00:00.000Z") {
  let clock = Date.parse(start);
  const acta = new Acta(config, { now: () => new Date(clock) });
  let seq = 0;
  const write = async (seat: string, transition: string, payload: unknown) => {
    const r = await acta.propose(seat, transition, payload);
    assert.ok(r.ok, `${transition}: ${JSON.stringify(r)}`);
    if (r.ok) seq = r.record.seq;
    return r;
  };
  const refuse = async (seat: string, transition: string, payload: unknown, why: RegExp) => {
    const r = await acta.propose(seat, transition, payload);
    assert.equal(r.ok, false, `expected ${transition} refused matching ${why}, got ${JSON.stringify(r)}`);
    if (!r.ok) assert.match(r.reason, why);
    return r;
  };
  // Reach a real seq through the commit path, one tick at a time.
  const until = async (target: number) => {
    while (seq < target - 1) await write("padder", "tick", {});
    assert.equal(seq, target - 1, `padding to ${target}`);
  };
  const at = (iso: string) => { clock = Date.parse(iso); };
  const declare = (task: string, worker: string, front: string, extra: Rec = {}) =>
    write("launcher", "workDeclared", { task, worker, class: "agent", front, ...extra });
  const state = () => acta.snapshot().state as Rec;
  const read = (options: Rec = {}) => readClosures(state(), { now: "2026-12-21T20:00:00Z", ...options });
  const row = (task: string) => read().work.find((r) => r.task === task)!;
  return { acta, write, refuse, until, at, declare, state, read, row, seq: () => seq };
}

const adjudicate = (task: string, seq: number, terminalSeq: number, extra: Rec = {}) => ({
  task,
  adjudicator: "Deco",
  evidence: { kind: "landed-in-log", seq },
  terminal: { kind: "watcher-miss", seq: terminalSeq },
  ...extra,
});

test("the founding log: 385, 387, 391, the gantt, seg2 and 2954, at their real seqs", async () => {
  const h = house();
  // 385: declared 1775, miss 1818, landed under another front at 2286.
  await h.until(1775);
  await h.declare("ios-exclusao-reparo-teste-1712", "s385", "ios-exclusao-reparo", { dueAt: "2026-12-18T00:00:00Z" });
  await h.until(1818);
  await h.write("watcher", "depositMissed", { deadline: "s385-deposit-c2b", task: "ios-exclusao-reparo-teste-1712", session: "s385" });
  // 387: declared 1826, miss 1892, landed under another front at 2064.
  await h.until(1826);
  await h.declare("livro-valor-reparo-387-1812", "s387", "livro-valor", { dueAt: "2026-12-18T12:00:00Z" });
  // 391/376: declared 1834, landed 1882 before its deadline, miss 1911.
  await h.until(1834);
  await h.declare("oficio-proveniencia-reparo-376-1812", "s391", "oficio-proveniencia", { dueAt: "2026-12-18T13:00:00Z" });
  await h.until(1882);
  await h.write("coordinator", "landed", { front: "oficio-proveniencia", pr: "391", merge: "a1b2c3d4e5f6" });
  await h.until(1892);
  await h.write("watcher", "depositMissed", { deadline: "livro-387-dep-x", task: "livro-valor-reparo-387-1812", session: "s387" });
  await h.until(1911);
  await h.write("watcher", "depositMissed", { deadline: "s391-c1-deposit-9", task: "oficio-proveniencia-reparo-376-1812", session: "s391" });
  // The legitimate successor of 387, open on the same front.
  await h.until(2000);
  await h.declare("livro-valor-reserva-material", "s387b", "livro-valor");
  await h.until(2064);
  await h.write("coordinator", "landed", { front: "livro-valor-f1-trava-387", pr: "387", merge: "bd6c81ab49e6" });
  await h.until(2286);
  await h.write("coordinator", "landed", { front: "ios-exclusao-prova-e-app", pr: "385", merge: "873046179f9f" });
  // acta-dashboard-gantt: workMissed, landed 2741 as Acta PR 34,
  // declaration open and hidden. In the live log it later closed
  // by an ordinary deposit at seq 4073; here it is a design case
  // in a copy, and it must close by the same path as the three.
  await h.until(2600);
  await h.declare("acta-dashboard-gantt", "sgantt", "acta-dashboard", { dueAt: "2026-12-19T00:00:00Z" });
  await h.until(2650);
  await h.write("watcher", "workMissed", { task: "acta-dashboard-gantt", dueAt: "2026-12-19T00:00:00Z", declaredSeq: 2600 });
  await h.until(2741);
  await h.write("coordinator", "landed", { front: "acta-dashboard-gantt-front", pr: "34", merge: "c0ffee123456" });
  // 2954: no deadline, no miss, no report. The session ended rc=0
  // at 2026-12-20T07:23:12Z, PR 415 landed at 4358.
  await h.until(2954);
  await h.declare("of03-contrapartes-do-legado-seg1-2012", "sseg1", "of03");
  // seg2, the precedent on the other side of the rule: deadline,
  // depositMissed 3867, late deposit 4169.
  await h.until(3000);
  await h.declare("of03-seg2", "sseg2", "of03", { dueAt: "2026-12-20T06:00:00Z", dueKind: "deposit", dueReason: "the session owes its deposit at the end of the run" });
  await h.until(3867);
  await h.write("watcher", "depositMissed", { deadline: "sseg2-deposit-c3", task: "of03-seg2", session: "sseg2" });
  await h.until(4169);
  await h.write("coordinator", "workDeposited", {
    task: "of03-seg2", artifact: "pr:416", depositKind: "coordinator-late",
    sessionReport: "the session report names the deposit and the head",
  });
  await h.until(4358);
  await h.write("coordinator", "landed", { front: "of03-149", pr: "415", merge: "deadbeef4150" });

  // Before the closures, the three reds stand stalled and 2954 has
  // no honest deposit: the three facts do not stand.
  assert.equal(h.row("ios-exclusao-reparo-teste-1712").stalled, true);
  await h.refuse("coordinator", "workDeposited",
    { task: "of03-contrapartes-do-legado-seg1-2012", artifact: "pr:415", depositKind: "coordinator-late" },
    /cannot take a coordinator's late deposit.*adjudication with cited proof/s);

  await h.write("coordinator", "workAdjudicated", adjudicate("ios-exclusao-reparo-teste-1712", 2286, 1818));
  await h.write("coordinator", "workAdjudicated", adjudicate("livro-valor-reparo-387-1812", 2064, 1892));
  await h.write("coordinator", "workAdjudicated", adjudicate("oficio-proveniencia-reparo-376-1812", 1882, 1911));
  await h.write("coordinator", "workAdjudicated", adjudicate("acta-dashboard-gantt", 2741, 2650));
  await h.write("coordinator", "workAdjudicated", {
    task: "of03-contrapartes-do-legado-seg1-2012",
    adjudicator: "Deco",
    evidence: { kind: "landed-in-log", seq: 4358 },
    terminal: { kind: "session-ended", at: "2026-12-20T07:23:12Z", exitCode: 0, source: "the launcher exit record, read on 2026-12-21" },
    reason: "PR 415, landed at seq 4358; the session never deposited because signing stayed cold",
  });

  for (const task of ["ios-exclusao-reparo-teste-1712", "livro-valor-reparo-387-1812", "oficio-proveniencia-reparo-376-1812", "acta-dashboard-gantt", "of03-contrapartes-do-legado-seg1-2012"]) {
    const r = h.row(task);
    assert.equal(r.status, "adjudicated", task);
    assert.equal(r.stalled, false, `${task} must not paint stalled`);
    assert.equal(r.depositOwed, false, `${task} must not owe an impossible deposit`);
    assert.equal(r.adjudication.evidence.kind, "landed-in-log");
  }
  // The history still says the deposit never came: miss and
  // adjudication stand side by side, with both instants readable.
  const r385 = h.row("ios-exclusao-reparo-teste-1712");
  assert.equal(r385.miss.seq, 1818);
  assert.ok(r385.adjudication.at >= r385.miss.at);
  assert.equal(h.row("acta-dashboard-gantt").adjudication.miss.seq, 2650);
  // The open successor did not block 387, and it stands named.
  assert.deepEqual(h.row("livro-valor-reparo-387-1812").adjudication.openSuccessors, ["livro-valor-reserva-material"]);
  assert.equal(h.row("livro-valor-reserva-material").status, "declared");
  // seg2 keeps the closure it already had; the new transition
  // neither reopens nor rewrites it.
  assert.equal(h.row("of03-seg2").status, "deposited");
  assert.equal(h.row("of03-seg2").depositedSeq, 4169);
  assert.equal(h.row("of03-seg2").dueKind, "deposit");
  await h.refuse("coordinator", "workAdjudicated", adjudicate("of03-seg2", 4358, 3867), /stands deposited.*never rewrites/);
});

test("the adjudication refusals: no proof, invented proof, self, slow and alive, a reused anchor", async () => {
  const h = house();
  await h.declare("build", "s1", "front-a", { dueAt: "2026-12-18T00:00:00Z" });
  await h.write("watcher", "depositMissed", { deadline: "whatever-c2", task: "build", session: "s1" }); // seq 2
  await h.write("coordinator", "landed", { front: "front-a-other", merge: "abc1234" }); // seq 3
  const ok = adjudicate("build", 3, 2);
  await h.refuse("coordinator", "workAdjudicated", { ...ok, evidence: { kind: "landed-in-log" } }, /no seq/);
  await h.refuse("coordinator", "workAdjudicated", adjudicate("build", 999, 2), /no fact stands there/);
  // A deposit fact cited as a landing.
  await h.declare("other", "s2", "front-b");
  await h.write("coordinator", "workDeposited", { task: "other", artifact: "pr:9" }); // seq 5
  await h.refuse("coordinator", "workAdjudicated", adjudicate("build", 5, 2), /already closed "other"/);
  await h.write("verifier", "workVerified", { front: "front-b", verifier: "v1", verdict: "verified" }); // seq 6
  await h.refuse("coordinator", "workAdjudicated", adjudicate("build", 6, 2), /that record is a workVerified/);
  await h.refuse("coordinator", "workAdjudicated", { ...ok, adjudicator: "s1" }, /cannot certify its own silence/);
  await h.refuse("coordinator", "workAdjudicated",
    { ...ok, evidence: { kind: "external-head", reference: "PR 415", headCommit: "415" } },
    /no immutable head commit/);
  // Slow work, still alive, with a good story: the refusal that matters.
  await h.declare("slow", "s3", "front-c");
  await h.refuse("coordinator", "workAdjudicated",
    { task: "slow", adjudicator: "Deco", evidence: { kind: "landed-in-log", seq: 3 }, terminal: { kind: "watcher-miss", seq: 777 }, reason: "I am sure it finished" },
    /no miss stands there; work that may still be alive/);
  await h.refuse("coordinator", "workAdjudicated",
    { task: "slow", adjudicator: "Deco", evidence: { kind: "landed-in-log", seq: 3 }, terminal: { kind: "session-ended", at: "2026-12-20T07:23:12Z" } },
    /names no source/);
  await h.refuse("coordinator", "workAdjudicated",
    { task: "slow", adjudicator: "Deco", evidence: { kind: "landed-in-log", seq: 3 }, terminal: { kind: "session-ended", at: "2026-12-20T07:23:12", source: "exit record" } },
    /not an instant with a zone/);
  assert.equal(h.row("slow").status, "declared");
  // The honest closure, then the same anchor refused for a second task.
  await h.write("coordinator", "workAdjudicated", ok);
  await h.declare("twin", "s4", "front-a", { dueAt: "2026-12-18T00:00:00Z" });
  const miss = await h.write("watcher", "depositMissed", { deadline: "twin-x", task: "twin", session: "s4" });
  await h.refuse("coordinator", "workAdjudicated", adjudicate("twin", 3, (miss as Rec).record.seq), /already closed "build"/);
  // An external head with its immutable part closes the twin.
  await h.write("coordinator", "workAdjudicated", {
    task: "twin", adjudicator: "Deco",
    evidence: { kind: "external-head", reference: "PR 415", headCommit: "deadbeef4150" },
    terminal: { kind: "watcher-miss", seq: (miss as Rec).record.seq },
  });
  assert.equal(h.row("twin").status, "adjudicated");
});

test("a verification anchor closes verified work that never landed", async () => {
  const h = house();
  await h.declare("checked", "s1", "front-a");
  await h.write("watcher", "depositMissed", { deadline: "d1", session: "s1" });
  await h.write("verifier", "workVerified", { front: "front-a", task: "checked", verifier: "v1", verdict: "verified, not landed" });
  await h.write("coordinator", "workAdjudicated", {
    task: "checked", adjudicator: "Deco",
    evidence: { kind: "verification", seq: 3 },
    terminal: { kind: "watcher-miss", seq: 2 },
  });
  assert.equal(h.row("checked").status, "adjudicated");
});

test("the Meta sitting: the partial links the remainder in the same act, ages kept apart", async () => {
  const h = house("2026-12-19T20:00:00.000Z");
  await h.declare("meta-sitting", "Deco", "meta");
  await h.write("coordinator", "workPartiallyClosed", {
    task: "meta-sitting",
    completed: "the app review answers were submitted",
    wait: {
      wait: "meta-review", kind: "portao-externo", unlock: "Meta answers the review",
      since: "2026-12-10T20:00:00Z",
      gates: [{
        id: "meta-answer", owner: "meta",
        condition: { kind: "external", name: "the Meta review answer" },
        expectedMechanism: { name: "meta-probe", nextRunAt: "2026-12-22T02:20:00Z", readAt: "2026-12-21T19:00:00Z" },
      }],
    },
  });
  const r = h.row("meta-sitting");
  assert.equal(r.status, "partially-closed");
  assert.equal(r.partial.wait, "meta-review");
  const w = h.read().waits.rows[0];
  assert.equal(w.remainderOf, "meta-sitting");
  assert.equal(w.front, "meta");
  // Nine days as a fact, two as a record, never merged.
  assert.equal(w.factAgeMs - w.recordAgeMs, 9 * 24 * 60 * 60 * 1000);
  // The refused shape: a wait that cannot be born refuses the whole closure.
  await h.declare("second", "Deco", "meta");
  await h.refuse("coordinator", "workPartiallyClosed", {
    task: "second", completed: "x",
    wait: { wait: "meta-review", kind: "portao-externo", unlock: "again" },
  }, /remainder wait cannot be born: wait "meta-review" is already open/);
  assert.equal(h.row("second").status, "declared", "half a partial closure must not stand");
});

test("of03 in a copy: the landing at 2482 clears the wait with no hand, the front appears once", async () => {
  const h = house();
  await h.declare("front-153", "s153", "153");
  await h.write("coordinator", "waitDeclared", {
    wait: "of03", kind: "portao-externo", unlock: "153 lands", front: "of03", task: "of03-next",
    gates: [{ id: "153-landed", owner: "Deco", condition: { kind: "log-fact", transition: "landed", match: { front: "153" } } }],
  });
  await h.write("coordinator", "waitDeclared", {
    wait: "of03-pair", kind: "portao-externo", unlock: "153 lands and the probe runs", front: "of03",
    gates: [
      { id: "153-landed", owner: "Deco", condition: { kind: "log-fact", transition: "landed", match: { front: "153" } } },
      { id: "probe", owner: "george", condition: { kind: "external", name: "the probe answer" }, expectedMechanism: { name: "probe", nextRunAt: "2026-12-22T02:00:00Z", readAt: "2026-12-21T19:00:00Z" } },
    ],
  });
  await h.until(2482);
  await h.write("coordinator", "landed", { front: "153", pr: "400", merge: "153abc123456" });
  const read = h.read({ owner: "george" });
  assert.equal(read.resolvedWaits.filter((w: Rec) => w.wait === "of03").length, 1);
  assert.equal(read.resolvedWaits[0].resolvedBy, "gates");
  assert.equal(read.resolvedWaits[0].resolvedSeq, 2482);
  assert.equal(read.waits.rows.some((w) => w.wait === "of03"), false);
  // The pair demotes in fields instead of standing escalated.
  const pair = read.waits.rows.find((w) => w.wait === "of03-pair")!;
  assert.deepEqual(pair.gateStanding, { opened: 1, total: 2, remaining: ["probe"], remainingOwners: ["george"] });
  assert.equal(pair.ownerStanding, "last-of-many");
  // The same landing never counts twice.
  await h.refuse("coordinator", "landed", { front: "153", merge: "153abc123456" }, /never counts twice/);
  const waits = h.state().work.waits;
  assert.equal(evaluateWaits(waits, { transition: "landed", seq: 2482, at: "2026-12-19T00:00:00Z", fields: { front: "153" } }), waits);
});

test("gates read deposits, closures and resolutions from the log, by field", async () => {
  const h = house();
  await h.declare("a", "s1", "front-a");
  const gate = (id: string, transition: string, match: Rec) => ({ id, owner: "Deco", condition: { kind: "log-fact", transition, match } });
  await h.write("coordinator", "waitDeclared", { wait: "w-deposit", kind: "ambiente", unlock: "a deposits", gates: [gate("g", "workDeposited", { task: "a", front: "front-a" })] });
  await h.write("coordinator", "waitDeclared", { wait: "w-close", kind: "ambiente", unlock: "b closes", gates: [gate("g", "workPartiallyClosed", { task: "b" })] });
  await h.write("coordinator", "waitDeclared", { wait: "w-res", kind: "ambiente", unlock: "w-deposit resolves", gates: [gate("g", "waitResolved", { wait: "manual" })] });
  await h.write("coordinator", "waitDeclared", { wait: "manual", kind: "ambiente", unlock: "by hand" });
  await h.declare("b", "s2", "front-b");
  await h.write("coordinator", "workDeposited", { task: "a", artifact: "pr:1" });
  await h.write("coordinator", "workPartiallyClosed", { task: "b", completed: "half", wait: { wait: "b-rest", kind: "ambiente", unlock: "the rest" } });
  await h.write("coordinator", "waitResolved", { wait: "manual", resolution: "done by hand" });
  const resolved = h.read().resolvedWaits.map((w: Rec) => w.wait).sort();
  assert.deepEqual(resolved, ["manual", "w-close", "w-deposit", "w-res"]);
  // A log-fact gate refuses a sentence in place of the fact.
  await h.write("coordinator", "waitDeclared", { wait: "w-x", kind: "ambiente", unlock: "x", gates: [gate("g", "landed", { front: "zzz" })] });
  await h.refuse("coordinator", "waitGateOpened", { wait: "w-x", gate: "g", openedBy: "Deco", proof: "trust me" }, /a sentence is not the fact/);
});

test("the four waits with your seal: only two are yours, and last of five is its own answer", async () => {
  const h = house();
  const ext = (id: string, owner: string) => ({
    id, owner, condition: { kind: "external", name: `${id} answer` },
    expectedMechanism: { name: `${id}-probe`, nextRunAt: "2026-12-22T02:00:00Z", readAt: "2026-12-21T19:00:00Z" },
  });
  const declareWait = (wait: string, gates: Rec[]) =>
    h.write("coordinator", "waitDeclared", { wait, kind: "gargalo-george", unlock: "see gates", owner: "george", gates });
  await declareWait("yours-one", [ext("sign", "george")]);
  await declareWait("yours-two", [ext("call", "george")]);
  await declareWait("price-package", [ext("p1", "Deco"), ext("p2", "Deco"), ext("p3", "accounting"), ext("p4", "Deco"), ext("p5", "Deco")]);
  await declareWait("brazilian-cycle", [ext("partners", "lucas-partners")]);
  for (const g of ["p1", "p2", "p3", "p4"]) {
    await h.write("coordinator", "waitGateOpened", { wait: "price-package", gate: g, openedBy: "Deco", proof: "read in the source" });
  }
  const read = h.read({ owner: "george" }).waits;
  assert.equal(read.ownerCount, 2, "the header must not bill George for somebody else's gate");
  assert.deepEqual(read.chargedToOwner.sort(), ["yours-one", "yours-two"]);
  assert.equal(read.rows.find((r) => r.wait === "yours-one")!.ownerStanding, "sole-gate-owner");
  assert.equal(read.rows.find((r) => r.wait === "price-package")!.ownerStanding, "not-a-gate-owner");
  assert.deepEqual(read.rows.find((r) => r.wait === "price-package")!.gateStanding,
    { opened: 4, total: 5, remaining: ["p5"], remainingOwners: ["Deco"] });
  // You are the last of five: a different answer from only you.
  await declareWait("last-of-five", [ext("a", "Deco"), ext("b", "Deco"), ext("c", "x"), ext("d", "Deco"), ext("e", "george")]);
  for (const g of ["a", "b", "c", "d"]) await h.write("coordinator", "waitGateOpened", { wait: "last-of-five", gate: g, openedBy: "Deco", proof: "p" });
  const again = h.read({ owner: "george" }).waits;
  assert.equal(again.rows.find((r) => r.wait === "last-of-five")!.ownerStanding, "last-of-many");
  assert.equal(again.ownerCount, 3);
});

test("gate shapes the guard refuses, and the parked wait absorbed by hand", async () => {
  const h = house();
  const w = (gates: unknown) => ({ wait: "w", kind: "ambiente", unlock: "x", gates });
  await h.refuse("coordinator", "waitDeclared", w([]), /empty gates list/);
  const g = { id: "g", owner: "Deco", condition: { kind: "log-fact", transition: "landed", match: { front: "a" } } };
  await h.refuse("coordinator", "waitDeclared", w([g, g]), /declares gate "g" twice/);
  await h.refuse("coordinator", "waitDeclared", w([{ ...g, condition: { kind: "log-fact", transition: "landed", match: {} } }]), /prose with a type on it/);
  await h.refuse("coordinator", "waitDeclared", w([{ id: "g", owner: "x", condition: { kind: "external", name: "answer" } }]), /no expected mechanism/);
  await h.refuse("coordinator", "waitDeclared", { wait: "w", kind: "ambiente", unlock: "x", since: "2026-12-10T20:00:00" }, /not an instant with a zone/);
  await h.write("coordinator", "waitDeclared", { wait: "device-proof", kind: "estacionada-por-decisao-do-george", unlock: "George reopens it", expiresAt: "2027-01-15T00:00:00Z" });
  await h.refuse("coordinator", "waitDeclared",
    { wait: "p2", kind: "estacionada-por-decisao-do-george", unlock: "x", ownerAction: "poke him" },
    /must not poke the owner/);
});

test("the expected mechanism: the right hour, and every mismatch by name", () => {
  const expected = { name: "day-one-check", nextRunAt: "2026-12-22T02:20:00Z", readAt: "2026-12-21T19:00:00Z" };
  const now = "2026-12-21T20:00:00Z";
  const read = (observed: Rec[], over: Rec = {}, options: Rec = {}) =>
    readExpectedMechanism({ ...expected, ...over }, observed as any, { now, ...options });
  assert.equal(read([{ name: "day-one-check", nextRunAt: expected.nextRunAt, enabled: true }]).status, "as-expected");
  assert.equal(read([{ name: "day-one-check", nextRunAt: "2026-12-23T02:20:00Z" }]).status, "rescheduled");
  assert.equal(read([{ name: "day-one-check", nextRunAt: expected.nextRunAt, enabled: false }]).status, "disabled");
  assert.equal(read([]).status, "missing");
  assert.equal(read([{ name: "day-one-check", nextRunAt: expected.nextRunAt }], { readAt: "2026-12-18T19:00:00Z" }).status, "stale-reading");
  assert.equal(read([], { readAt: "2026-12-22T19:00:00Z" }).status, "future-reading");
  assert.equal(read([], { nextRunAt: "2026-12-22T02:20:00" }).status, "unreadable-instant");
  // And on the wait row a shell consumes, not only in the helper.
  const waits = { open: [{ wait: "w", kind: "ambiente", unlock: "x", expectedMechanism: expected, declaredSeq: 1, declaredAt: now }], resolved: [] };
  const row = readWaits(waits as any, { now, observedMechanisms: [] }).rows[0];
  assert.equal(row.mechanisms[0].status, "missing");
});

test("192: a verdict on disk is not a miss, and the unblock has an owner", async () => {
  const h = house("2026-12-20T08:00:00.000Z");
  await h.declare("front-192", "s192", "192", { dueAt: "2026-12-20T10:00:00Z", dueKind: "verification", dueReason: "another hand verifies before the landing" });
  await h.write("verifier", "verificationVerdictDelivered", {
    task: "front-192", verifier: "other-hand", verdict: "green with notes",
    verdictAt: "2026-12-20T08:15:30Z", reason: "no CI run for the exact head",
    unblockOwner: "Deco", evidence: "the verdict file on disk",
  });
  h.at("2026-12-20T10:46:05.000Z");
  await h.refuse("watcher", "workMissed", { task: "front-192", dueAt: "2026-12-20T10:00:00Z", declaredSeq: 1 },
    /verdict delivered at 2026-12-20T08:15:30Z.*it came/s);
  await h.refuse("watcher", "depositMissed", { deadline: "s192-c2", task: "front-192", session: "s192" }, /a miss here would be false/);
  const r = h.row("front-192");
  assert.equal(r.stalled, false);
  assert.equal(r.depositOwed, false);
  assert.equal(r.verification.unblockOwner, "Deco");
  assert.equal(r.dueKind, "verification");
  assert.match(r.dueReason, /another hand/);
});

test("continuations of 156 and 188 carry their own deadline, never the mother's miss", async () => {
  const h = house();
  for (const n of ["156", "188"]) {
    await h.declare(`front-${n}`, `s${n}`, n, { dueAt: "2026-12-18T00:00:00Z", dueKind: "deposit", dueReason: "the run ends" });
    await h.write("watcher", "depositMissed", { deadline: `s${n}-c9`, task: `front-${n}`, session: `s${n}` });
    await h.declare(`front-${n}-continuation`, `s${n}`, n, {
      continues: `front-${n}`, dueAt: "2026-12-23T03:00:00Z",
      dueKind: "continuation", dueReason: "the continuation's own window",
    });
    const c = h.row(`front-${n}-continuation`);
    assert.equal(c.miss, undefined, `${n}: the continuation must not inherit red`);
    assert.equal(c.stalled, false);
    assert.equal(c.dueAt, "2026-12-23T03:00:00Z");
    assert.equal(c.dueKind, "continuation");
    assert.equal(h.row(`front-${n}`).stalled, true);
  }
});

test("the deadline name fix: crooked names reach the discharge, a reused name closes nothing new", async () => {
  const acta = new Acta(watchConfig);
  const write = async (seat: string, t: string, p: unknown) => {
    const r = await acta.propose(seat, t, p);
    assert.ok(r.ok, `${t}: ${JSON.stringify(r)}`);
    return r;
  };
  // The three reachable cases, under names the old exact suffix refused.
  for (const [task, worker, deadline] of [
    ["ios-exclusao-reparo-teste-1712", "s385", "s385-deposit-c2b"],
    ["livro-valor-reparo-387-1812", "s387", "livro-387-dep-x"],
    ["oficio-proveniencia-reparo-376-1812", "s391", "s391-c1-deposit-9"],
  ]) {
    await write("launcher", "workDeclared", { task, worker, class: "agent", front: "f" });
    await write("watcher", "depositMissed", { deadline, task, session: worker });
    await write("coordinator", "workDischarged", {
      task, outcome: "abandoned", death: { kind: "deposit-missed", ref: deadline },
      reason: "the field charges this task, whatever the deadline was called",
    });
  }
  // A deadline wearing this worker's name, charging somebody else.
  await write("launcher", "workDeclared", { task: "victim", worker: "s9", class: "agent", front: "f" });
  await write("watcher", "depositMissed", { deadline: "s9-deposit", task: "somebody-else", session: "s-other" });
  let r = await acta.propose("coordinator", "workDischarged", {
    task: "victim", outcome: "abandoned", death: { kind: "deposit-missed", ref: "s9-deposit" }, reason: "x",
  });
  assert.equal(r.ok, false);
  if (!r.ok) assert.match(r.reason, /not its own/);
  // A reused name: the old death stands before the new declaration.
  await write("launcher", "workDeclared", { task: "again", worker: "s385", class: "agent", front: "f" });
  r = await acta.propose("coordinator", "workDischarged", {
    task: "again", outcome: "abandoned", death: { kind: "deposit-missed", ref: "s385-deposit-c2b" }, reason: "x",
  });
  assert.equal(r.ok, false, "an old death under a reused name must not close new work");
  // No writer erases the seq: a conversion miss leaves every stamp.
  const before = (acta.read("missed").value as Rec).stamped;
  await write("watcher", "successorMissed", { deadline: "next-conversion", successor: "next" });
  const after = (acta.read("missed").value as Rec).stamped;
  assert.deepEqual(after.slice(0, before.length), before);
  // A legacy stamp with no field closes nothing until the embedder
  // injects a resolver that knows its own old names.
  await write("launcher", "workDeclared", { task: "legacy", worker: "s-old", class: "agent", front: "f" });
  await write("watcher", "depositMissed", { deadline: "old-shape-123" });
  const discharge = { task: "legacy", outcome: "abandoned", death: { kind: "deposit-missed", ref: "old-shape-123" }, reason: "x" };
  r = await acta.propose("coordinator", "workDischarged", discharge);
  assert.equal(r.ok, false);
  setLegacyDeadlineResolver((deadline, d) => deadline === "old-shape-123" && d.worker === "s-old");
  try {
    await write("coordinator", "workDischarged", discharge);
  } finally {
    setLegacyDeadlineResolver(undefined);
  }
});
