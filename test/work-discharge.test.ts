import { test } from "node:test";
import assert from "node:assert/strict";
import { Acta } from "../src/index.ts";
import { watchConfig } from "../examples/coordinator-watch.ts";

// workDischarged, the third exit from declared, and the guard
// context that makes its proof checkable. The standing case is a
// build session that lost its deposit while a second session did
// the same front's work and landed it: closing the first
// declaration with the second session's artifact would be a lie,
// and leaving it open forever makes every reading carry a corpse.
// Each abuse the guard was built against gets its own refusal
// here, because a transition that closes anything with a sentence
// is worse than a declaration open forever.

type Rec = Record<string, unknown>;

function house() {
  const acta = new Acta(watchConfig);
  const write = async (seat: string, transition: string, payload: unknown) => {
    const r = await acta.propose(seat, transition, payload);
    assert.ok(r.ok, JSON.stringify(r));
    return r;
  };
  const refuse = async (seat: string, transition: string, payload: unknown, why: RegExp) => {
    const r = await acta.propose(seat, transition, payload);
    assert.equal(r.ok, false, `expected a refusal matching ${why}, got ${JSON.stringify(r)}`);
    if (!r.ok) assert.match(r.reason, why);
    return r;
  };
  const declare = (task: string, worker: string, front = "front-a") =>
    write("launcher", "workDeclared", { task, worker, class: "agent", front });
  const deposit = (task: string, artifact = "pr:27") =>
    write("coordinator", "workDeposited", { task, artifact });
  const died = (worker: string) =>
    write("watcher", "depositMissed", { deadline: `${worker}-deposit`, session: worker });
  const work = () => (acta.read("work").value as { records: Rec[] }).records;
  const record = (task: string) => work().find((r) => r.task === task && r.status !== "missed");
  return { acta, write, refuse, declare, deposit, died, work, record };
}

const superseded = (over: Rec = {}) => ({
  task: "build",
  outcome: "superseded",
  death: { kind: "deposit-missed", ref: "session-1-deposit" },
  completedBy: "build-2",
  reason: "the first session lost its deposit; the second did the front and landed it",
  ...over,
});

test("the standing case closes truthfully, with its whole history in the fold", async () => {
  const h = house();
  await h.declare("build", "session-1");
  await h.died("session-1");
  await h.declare("build-2", "session-2");
  await h.deposit("build-2");
  await h.write("coordinator", "workDischarged", superseded());
  const r = h.record("build")!;
  assert.equal(r.status, "discharged");
  assert.equal(r.outcome, "superseded");
  assert.equal(r.deathKind, "deposit-missed");
  assert.equal(r.deathRef, "session-1-deposit");
  assert.equal(r.completedBy, "build-2");
  assert.equal(r.worker, "session-1");
  assert.equal(r.front, "front-a");
  assert.equal(typeof r.declaredSeq, "number");
  assert.equal(typeof r.dischargedSeq, "number");
  assert.equal(h.record("build-2")!.status, "deposited");
});

test("nobody discharges a task on their own word that it died", async () => {
  const h = house();
  await h.declare("build", "session-1");
  await h.declare("build-2", "session-2");
  await h.deposit("build-2");
  // No watcher record at all: the coordinator's sentence is not a death.
  await h.refuse("coordinator", "workDischarged", superseded(), /the watcher attests a death/);
  // And the coordinator cannot write the death herself.
  await h.refuse("coordinator", "depositMissed", { deadline: "session-1-deposit" }, /may not emit|manifest/);
});

test("another session's missed deadline proves nothing about this task", async () => {
  const h = house();
  await h.declare("build", "session-1");
  await h.died("someone-else");
  await h.declare("build-2", "session-2");
  await h.deposit("build-2");
  await h.refuse(
    "coordinator",
    "workDischarged",
    superseded({ death: { kind: "deposit-missed", ref: "someone-else-deposit" } }),
    /not its own/,
  );
});

test("superseded is not the polite word for unfinished", async () => {
  const h = house();
  await h.declare("build", "session-1");
  await h.died("session-1");
  // A successor that never deposited.
  await h.declare("build-2", "session-2");
  await h.refuse("coordinator", "workDischarged", superseded(), /not deposited/);
  // Nobody named at all.
  await h.refuse(
    "coordinator",
    "workDischarged",
    (() => { const p = superseded() as Rec; delete p.completedBy; return p; })(),
    /names nobody/,
  );
  // The dead task as its own successor.
  await h.refuse("coordinator", "workDischarged", superseded({ completedBy: "build" }), /its own successor/);
  // A successor nobody declared.
  await h.refuse("coordinator", "workDischarged", superseded({ completedBy: "ghost" }), /was never declared/);
  // Another front's finished work.
  await h.declare("other", "session-3", "front-b");
  await h.deposit("other");
  await h.refuse("coordinator", "workDischarged", superseded({ completedBy: "other" }), /belongs to front/);
});

test("work that already stood cannot have replaced a task declared after it", async () => {
  const h = house();
  await h.declare("earlier", "session-0");
  await h.deposit("earlier");
  await h.declare("build", "session-1");
  await h.died("session-1");
  await h.refuse("coordinator", "workDischarged", superseded({ completedBy: "earlier" }), /before task/);
});

test("abandoned stays under its own name, and the two outcomes do not mix", async () => {
  const h = house();
  await h.declare("build", "session-1");
  await h.died("session-1");
  await h.refuse(
    "coordinator",
    "workDischarged",
    superseded({ outcome: "abandoned" }),
    /do not mix/,
  );
  await h.write("coordinator", "workDischarged", {
    task: "build",
    outcome: "abandoned",
    death: { kind: "deposit-missed", ref: "session-1-deposit" },
    reason: "nobody redid it, and the front was dropped by decision",
  });
  const r = h.record("build")!;
  assert.equal(r.status, "discharged");
  assert.equal(r.outcome, "abandoned");
  assert.equal(r.completedBy, undefined);
});

test("a workMissed record attests a coordinator task's death, and only its own", async () => {
  const h = house();
  await h.write("coordinator", "workDeclared", {
    task: "desk",
    worker: "Deco",
    class: "coordinator",
    front: "front-a",
    dueAt: "2026-12-13T00:00:00Z",
  });
  const payload = {
    task: "desk",
    outcome: "abandoned",
    death: { kind: "work-missed", ref: "desk" },
    reason: "the due instant passed and the work was dropped",
  };
  await h.refuse("coordinator", "workDischarged", payload, /the watcher attests a death/);
  await h.write("watcher", "workMissed", { task: "desk", dueAt: "2026-12-13T00:00:00Z", declaredSeq: 1 });
  await h.refuse(
    "coordinator",
    "workDischarged",
    { ...payload, death: { kind: "work-missed", ref: "other" } },
    /this very task/,
  );
  await h.write("coordinator", "workDischarged", payload);
  assert.equal(h.record("desk")!.status, "discharged");
  // The miss stands beside the discharge, untouched.
  assert.ok(h.work().some((r) => r.task === "desk" && r.status === "missed"));
});

test("a discharge neither erases nor resurrects", async () => {
  const h = house();
  await h.declare("build", "session-1");
  await h.died("session-1");
  await h.declare("build-2", "session-2");
  await h.deposit("build-2");
  await h.write("coordinator", "workDischarged", superseded());
  await h.refuse("coordinator", "workDeposited", { task: "build", artifact: "late" }, /stands discharged/);
  await h.refuse("coordinator", "workDischarged", superseded(), /stands discharged/);
  await h.refuse(
    "coordinator",
    "workDischarged",
    superseded({ task: "build-2", death: { kind: "deposit-missed", ref: "session-2-deposit" } }),
    /stands deposited/,
  );
  await h.refuse("coordinator", "workDischarged", superseded({ task: "ghost" }), /was never declared/);
});

test("the guard context carries the whole state, and old guards ignore it", async () => {
  // The deposit-missed proof above already crosses slices, which a
  // slice-only guard could not check at all. Here the context
  // itself, read by a guard that wants it, beside a two-argument
  // guard written before the context existed.
  const { defineActa } = await import("../src/index.ts");
  let seen: Rec | undefined;
  const config = defineActa({
    slices: {
      a: { schema: { type: "object" }, initial: { n: 1 } },
      b: { schema: { type: "object" }, initial: { m: 2 } },
    },
    transitions: {
      probe: {
        slice: "a",
        seats: ["coordinator"],
        input: { type: "object" },
        guard: (_slice: unknown, _payload: unknown, context: Rec) => {
          seen = context;
          return true;
        },
        apply: (slice: unknown) => slice,
      },
      old: {
        slice: "b",
        seats: ["coordinator"],
        input: { type: "object" },
        guard: (slice: unknown) => ((slice as Rec).m === 2 ? true : "no"),
        apply: (slice: unknown) => slice,
      },
    },
    seats: { coordinator: { manifest: { transitions: ["probe", "old"] } } },
  });
  const acta = new Acta(config);
  assert.ok((await acta.propose("coordinator", "probe", {})).ok);
  assert.deepEqual((seen!.state as Rec).b, { m: 2 });
  assert.equal(seen!.seat, "coordinator");
  assert.equal(seen!.transition, "probe");
  assert.ok((await acta.propose("coordinator", "old", {})).ok);
});

test("an old death under a reused name does not close new work", async () => {
  // The attack an independent verification landed on the first
  // version of this guard: the store frees a resolved deadline's
  // name, so a worker can die, come back under the same name and
  // hold open work while the old miss still stands in the list.
  const h = house();
  await h.declare("build", "session-1");
  await h.died("session-1");
  await h.write("coordinator", "workDischarged", {
    task: "build",
    outcome: "abandoned",
    death: { kind: "deposit-missed", ref: "session-1-deposit" },
    reason: "the session died and nobody redid it",
  });
  await h.declare("build-again", "session-1");
  await h.refuse(
    "coordinator",
    "workDischarged",
    {
      task: "build-again",
      outcome: "abandoned",
      death: { kind: "deposit-missed", ref: "session-1-deposit" },
      reason: "inconvenient, so call it dead",
    },
    /reused name/,
  );
  // The extreme form: a death recorded before the task existed.
  await h.died("ghost");
  await h.declare("late", "ghost");
  await h.refuse(
    "coordinator",
    "workDischarged",
    {
      task: "late",
      outcome: "abandoned",
      death: { kind: "deposit-missed", ref: "ghost-deposit" },
      reason: "it was dead before it was born",
    },
    /reused name/,
  );
  // A fresh death after the declaration closes it honestly.
  await h.died("session-1");
  await h.write("coordinator", "workDischarged", {
    task: "build-again",
    outcome: "abandoned",
    death: { kind: "deposit-missed", ref: "session-1-deposit" },
    reason: "the second session under this name died too",
  });
  assert.equal(h.record("build-again")!.status, "discharged");
});

test("the reading surfaces say dead work is dead, never open and never done", async () => {
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { inspectLog, renderInspectHtml } = await import("../src/index.ts");
  const logPath = join(mkdtempSync(join(tmpdir(), "acta-discharge-")), "op.jsonl");
  const acta = new Acta(watchConfig, { logPath });
  const write = async (seat: string, transition: string, payload: unknown) => {
    const r = await acta.propose(seat, transition, payload);
    assert.ok(r.ok, JSON.stringify(r));
  };
  await write("launcher", "workDeclared", { task: "build", worker: "s1", class: "agent", front: "f" });
  await write("watcher", "depositMissed", { deadline: "s1-deposit", session: "s1" });
  await write("coordinator", "workDischarged", {
    task: "build",
    outcome: "abandoned",
    death: { kind: "deposit-missed", ref: "s1-deposit" },
    reason: "nobody redid it",
  });
  const html = renderInspectHtml(inspectLog(logPath));
  assert.match(html, /discharged: abandoned, nobody did the work/);
  assert.match(html, /reason: nobody redid it/);
  assert.doesNotMatch(html, /the declaration stands open/);
});

test("a conversion deadline expiring does not erase a death's stamp", async () => {
  // The second verification's attack: successorMissed writes the
  // same slice, and a copy of the apply that rebuilt it from names
  // alone wiped every stamp, so an honest discharge became
  // impossible with the watcher's record standing right there.
  const h = house();
  await h.declare("build", "session-1");
  await h.died("session-1");
  await h.write("watcher", "successorMissed", {
    deadline: "next-front-conversion",
    successor: "next-front",
  });
  await h.write("coordinator", "workDischarged", {
    task: "build",
    outcome: "abandoned",
    death: { kind: "deposit-missed", ref: "session-1-deposit" },
    reason: "the session died, and a later conversion miss changes nothing about it",
  });
  assert.equal(h.record("build")!.status, "discharged");
});
