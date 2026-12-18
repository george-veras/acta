import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Acta, Log, type LogRecord } from "../src/index.ts";
import { successorObligations } from "../src/successors-view.ts";
import config, { conversionDeadline, type Landings } from "../examples/checkpoints.ts";

// The landing successor obligation in the reference config: the
// landed guard and the declaration it carries, the discharge and
// the missed transitions, and the conversion deadline kind proven
// end to end on the standing deadline machinery.

const BASE = { front: "front-a", pr: "https://github.com/acme/acta/pull/1", merge: "abc123" };
const CONVERT_BY = "2026-12-13T12:00:00.000Z";
const CHECKPOINTS = ["brief-read", "build-ready", "pr-open"];

function landingsOf(acta: Acta): Landings {
  return acta.snapshot().state.landings as Landings;
}

async function refusal(acta: Acta, seat: string, transition: string, payload: unknown): Promise<string> {
  const outcome = await acta.propose(seat, transition, payload);
  assert.equal(outcome.ok, false, `${transition} ${JSON.stringify(payload)} was not refused`);
  return (outcome as { reason: string }).reason;
}

test("landed: every guard refusal comes back as data", async () => {
  const acta = new Acta(config);
  assert.ok((await acta.propose("coordinator", "landed", { ...BASE, noSuccessor: "last front of the phasing" })).ok);
  const other = { ...BASE, front: "front-b" };
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ ...BASE, noSuccessor: "again" }, /guard refused: front "front-a" already has a recorded landing/],
    [{ ...other, successor: "front-c", successorConvertBy: CONVERT_BY, noSuccessor: "none" }, /guard refused: .*one form, never both/],
    [{ ...other, successorConvertBy: CONVERT_BY, noSuccessor: "none" }, /guard refused: .*one form, never both/],
    [{ ...other }, /guard refused: front "front-b" lands without a successor declaration: missing successor with successorConvertBy, or noSuccessor/],
    [{ ...other, successor: "front-c" }, /guard refused: successor "front-c" carries no successorConvertBy: missing the instant/],
    [{ ...other, successorConvertBy: CONVERT_BY }, /guard refused: front "front-b" carries successorConvertBy without successor: missing the successor front's name/],
    [{ ...other, successor: "front-c", successorConvertBy: "soon" }, /guard refused: successorConvertBy "soon" is not a readable instant/],
    [{ ...other, successor: "front-b", successorConvertBy: CONVERT_BY }, /guard refused: front "front-b" names itself as its successor/],
  ];
  for (const [payload, reason] of cases) {
    assert.match(await refusal(acta, "coordinator", "landed", payload), reason);
  }
  // The schema keeps its own refusals: empty strings and unknown properties.
  await refusal(acta, "coordinator", "landed", { ...other, successor: "", successorConvertBy: CONVERT_BY });
  await refusal(acta, "coordinator", "landed", { ...other, noSuccessor: "" });
  await refusal(acta, "coordinator", "landed", { ...other, noSuccessor: "x", successors: ["front-c"] });
  assert.equal(landingsOf(acta).landings.length, 1);
});

test("landed: the successor form and the discharge form fold with the declaration on the entry", async () => {
  const acta = new Acta(config);
  const successorForm = { ...BASE, successor: "front-b", successorConvertBy: CONVERT_BY };
  const dischargeForm = { ...BASE, front: "front-c", detail: "closing act", noSuccessor: "the registry phasing ends here" };
  assert.ok((await acta.propose("coordinator", "landed", successorForm)).ok);
  assert.ok((await acta.propose("coordinator", "landed", dischargeForm)).ok);
  assert.deepEqual(landingsOf(acta), { landings: [successorForm, dischargeForm] });
});

test("landed: a pre-rule landing record replays clean, no declaration invented", () => {
  const records = [
    { seq: 1, version: 1, at: "2026-12-12T09:00:00.000Z", seat: "coordinator", transition: "landed", slice: "landings", payload: BASE, baseVersion: 0 },
    { seq: 2, version: 2, at: "2026-12-12T09:00:01.000Z", seat: "coordinator", transition: "landed", slice: "landings", payload: { ...BASE, front: "front-b", detail: "pre-rule with detail" }, baseVersion: 1 },
  ] as unknown as LogRecord[];
  const { state, version } = Acta.replay(config, records);
  assert.equal(version, 2);
  assert.deepEqual(state.landings, { landings: [BASE, { ...BASE, front: "front-b", detail: "pre-rule with detail" }] });
  assert.deepEqual(successorObligations(records), []);
});

test("successorDischarged: refusals as data, the discharge folds beside the landings", async () => {
  const acta = new Acta(config);
  assert.ok((await acta.propose("coordinator", "landed", { ...BASE, successor: "front-b", successorConvertBy: CONVERT_BY })).ok);
  assert.match(await refusal(acta, "coordinator", "successorDischarged", { successor: "front-z", reason: "r" }), /guard refused: no landing names successor "front-z"/);
  await refusal(acta, "coordinator", "successorDischarged", { successor: "front-b" });
  await refusal(acta, "watcher", "successorDischarged", { successor: "front-b", reason: "r" });
  assert.ok((await acta.propose("coordinator", "successorDischarged", { successor: "front-b", reason: "folded into front-x" })).ok);
  assert.match(await refusal(acta, "coordinator", "successorDischarged", { successor: "front-b", reason: "twice" }), /guard refused: successor "front-b" is already discharged/);
  assert.ok((await acta.propose("coordinator", "landed", { ...BASE, front: "front-d", noSuccessor: "none" })).ok);
  assert.deepEqual(landingsOf(acta).discharges, [{ successor: "front-b", reason: "folded into front-x" }]);
  assert.equal(landingsOf(acta).landings.length, 2);
});

test("successorMissed: the watcher folds the deadline name like depositMissed, the successor as data", async () => {
  const acta = new Acta(config);
  await refusal(acta, "coordinator", "successorMissed", { deadline: "front-b-conversion", successor: "front-b" });
  assert.ok((await acta.propose("watcher", "depositMissed", { deadline: "s1-deposit" })).ok);
  assert.ok((await acta.propose("watcher", "successorMissed", { deadline: "front-b-conversion", successor: "front-b" })).ok);
  const missed = acta.snapshot().state.missed as { missed: string[]; stamped: { deadline: string; seq: number }[] };
  assert.deepEqual(missed.missed, ["s1-deposit", "front-b-conversion"]);
  assert.deepEqual(missed.stamped.map((m) => m.deadline), ["s1-deposit", "front-b-conversion"]);
  assert.ok(missed.stamped[1].seq > missed.stamped[0].seq);
});

test("conversion deadline: satisfied by the successor's declaration, missed when it never comes, then discharged", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-conversion-"));
  try {
    const logPath = join(dir, "log.jsonl");
    let t = Date.parse("2026-12-12T10:00:00.000Z");
    const acta = new Acta(config, { logPath, now: () => new Date(t) });

    // Outcome one: the landing act writes the landed record and the
    // registration; the successor declares; the check writes nothing.
    assert.ok((await acta.propose("coordinator", "landed", { ...BASE, successor: "front-b", successorConvertBy: "2026-12-12T12:00:00.000Z" })).ok);
    assert.deepEqual(acta.registerDeadline(conversionDeadline("front-b", "2026-12-12T12:00:00.000Z")), { ok: true });
    const twice = acta.registerDeadline(conversionDeadline("front-b", "2026-12-12T12:00:00.000Z"));
    assert.equal(twice.ok, false);
    assert.ok((await acta.propose("launcher", "sessionDeclared", { session: "front-b", front: "front-b", checkpoints: CHECKPOINTS })).ok);
    t = Date.parse("2026-12-12T13:00:00.000Z");
    assert.deepEqual(await acta.checkDeadlines(), []);
    assert.deepEqual(acta.snapshot().state.missed, { missed: [] });

    // Outcome two: the next landing's successor never declares.
    assert.ok((await acta.propose("coordinator", "landed", { ...BASE, front: "front-b", successor: "front-c", successorConvertBy: "2026-12-12T14:00:00.000Z" })).ok);
    assert.deepEqual(acta.registerDeadline(conversionDeadline("front-c", "2026-12-12T14:00:00.000Z")), { ok: true });
    t = Date.parse("2026-12-12T15:00:00.000Z");
    const expired = await acta.checkDeadlines();
    assert.equal(expired.length, 1);
    assert.equal(expired[0].name, "front-c-conversion");
    assert.ok(expired[0].result.ok);
    assert.deepEqual(await acta.checkDeadlines(), []);
    await acta.settle();
    const records = new Log(logPath).readAll();
    const missed = records.filter((r) => r.transition === "successorMissed");
    assert.equal(missed.length, 1);
    assert.equal(missed[0].seat, "watcher");
    assert.deepEqual(missed[0].payload, { deadline: "front-c-conversion", successor: "front-c" });
    assert.deepEqual(
      successorObligations(records).map((o) => [o.front, o.successor, o.state]),
      [["front-a", "front-b", "satisfied"], ["front-b", "front-c", "missed"]],
    );

    // The discharge closes the open obligation.
    assert.ok((await acta.propose("coordinator", "successorDischarged", { successor: "front-c", reason: "folded into front-b's follow-up" })).ok);
    await acta.settle();
    assert.deepEqual(
      successorObligations(new Log(logPath).readAll()).map((o) => o.state),
      ["satisfied", "discharged"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
