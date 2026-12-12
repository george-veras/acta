import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Acta, type ProposeResult } from "../src/index.ts";
import { inspectLog } from "../src/inspect.ts";
import { agoraBoard } from "../src/agora.ts";
import type { LogRecord } from "../src/log.ts";
import config, { missingCheckpoints } from "../examples/checkpoints.ts";

// A build session's declared life (examples/checkpoints.ts): the
// birth entry with its declared checkpoints, the hits the session
// writes as it works, the guard that refuses any name outside the
// declared set, the completeness check at deposit time, and the
// fold that shows declared, hits and missing on the session card.

const HEAD = "c".repeat(40);
const DECLARED = ["brief-read", "suite-green", "pr-opened"];

interface DepositCard {
  session: string;
  verdict: string;
  detail?: string;
}

interface SessionsSlice {
  deposits: DepositCard[];
  declared: { session: string; front: string; checkpoints: string[]; hits: string[] }[];
}

function scratch(): { dir: string; logPath: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "acta-checkpoints-"));
  return {
    dir,
    logPath: join(dir, "operation.jsonl"),
    done: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function writeReport(dir: string, session: string): string {
  const path = join(dir, `${session}-report.md`);
  writeFileSync(path, `# ${session}\n\nDEPOSIT commit: ${HEAD}\nDEPOSIT PR: https://example.test/pull/1\n`);
  return path;
}

function reasonOf(result: ProposeResult): string {
  return "reason" in result && typeof result.reason === "string" ? result.reason : "";
}

function sessionsOf(acta: Acta): SessionsSlice {
  return acta.read("sessions").value as SessionsSlice;
}

function declare(acta: Acta, session: string, checkpoints = DECLARED): Promise<ProposeResult> {
  return acta.propose("launcher", "sessionDeclared", {
    session,
    front: `front-${session}`,
    checkpoints,
    band: "5-7",
    ceiling: 9,
  });
}

function hit(acta: Acta, session: string, checkpoint: string): Promise<ProposeResult> {
  return acta.propose("launcher", "checkpointHit", { session, checkpoint });
}

async function depositAndSettle(
  acta: Acta,
  dir: string,
  session: string,
): Promise<DepositCard | undefined> {
  const result = await acta.propose("launcher", "deposit", {
    session,
    report: writeReport(dir, session),
    head: HEAD,
  });
  assert.equal(result.ok, true, reasonOf(result));
  await acta.settle();
  return sessionsOf(acta).deposits.find((d) => d.session === session);
}

test("a declaration lands on the sessions slice and a second one for the same session is refused", async () => {
  const acta = new Acta(config);
  const first = await declare(acta, "alpha");
  assert.equal(first.ok, true, reasonOf(first));
  const declared = sessionsOf(acta).declared;
  assert.equal(declared.length, 1);
  assert.equal(declared[0].session, "alpha");
  assert.equal(declared[0].front, "front-alpha");
  assert.deepEqual(declared[0].checkpoints, DECLARED);
  assert.deepEqual(declared[0].hits, []);

  const second = await declare(acta, "alpha", ["other-one", "other-two", "other-three"]);
  assert.equal(second.ok, false);
  assert.match(reasonOf(second), /session "alpha" is already declared/);
  assert.deepEqual(sessionsOf(acta).declared[0].checkpoints, DECLARED);
});

test("a declaration outside three to six unique kebab-case names is refused", async () => {
  const acta = new Acta(config);
  const short = await declare(acta, "few", ["one", "two"]);
  assert.match(reasonOf(short), /declares 3 to 6 checkpoints, not 2/);
  const long = await declare(acta, "many", ["a", "b", "c", "d", "e", "f", "g"]);
  assert.match(reasonOf(long), /declares 3 to 6 checkpoints, not 7/);
  const twice = await declare(acta, "twice", ["one", "two", "one"]);
  assert.match(reasonOf(twice), /checkpoint "one" is declared twice/);
  const malformed = await declare(acta, "malformed", ["one", "Two Words", "three"]);
  assert.match(reasonOf(malformed), /checkpoint name "Two Words" is not kebab-case/);
  assert.deepEqual(sessionsOf(acta).declared, []);
});

test("a hit inside the declared set lands; outside the set, for an undeclared session, or twice, it is refused", async () => {
  const acta = new Acta(config);
  await declare(acta, "alpha");

  const inside = await hit(acta, "alpha", "suite-green");
  assert.equal(inside.ok, true, reasonOf(inside));
  assert.deepEqual(sessionsOf(acta).declared[0].hits, ["suite-green"]);

  const outside = await hit(acta, "alpha", "invented-on-the-fly");
  assert.equal(outside.ok, false);
  assert.match(
    reasonOf(outside),
    /checkpoint "invented-on-the-fly" is not declared for session "alpha" \(declared: brief-read, suite-green, pr-opened\)/,
  );

  const undeclared = await hit(acta, "ghost", "suite-green");
  assert.equal(undeclared.ok, false);
  assert.match(reasonOf(undeclared), /session "ghost" has no declaration/);

  const again = await hit(acta, "alpha", "suite-green");
  assert.equal(again.ok, false);
  assert.match(reasonOf(again), /checkpoint "suite-green" is already hit for session "alpha"/);

  assert.deepEqual(sessionsOf(acta).declared[0].hits, ["suite-green"]);
  assert.deepEqual(missingCheckpoints(acta.read("sessions").value, "alpha"), [
    "brief-read",
    "pr-opened",
  ]);
  assert.equal(missingCheckpoints(acta.read("sessions").value, "ghost"), null);
});

test("a deposit with every declared checkpoint hit earns the clean verified verdict", async () => {
  const { dir, done } = scratch();
  try {
    const acta = new Acta(config);
    await declare(acta, "alpha");
    for (const name of DECLARED) {
      const result = await hit(acta, "alpha", name);
      assert.equal(result.ok, true, reasonOf(result));
    }
    const card = await depositAndSettle(acta, dir, "alpha");
    assert.equal(card?.verdict, "verified");
    assert.equal(card?.detail, undefined);
  } finally {
    done();
  }
});

test("a deposit with checkpoints unhit earns a verdict naming the missing ones", async () => {
  const { dir, done } = scratch();
  try {
    const acta = new Acta(config);
    await declare(acta, "alpha");
    await hit(acta, "alpha", "brief-read");
    await hit(acta, "alpha", "suite-green");
    const one = await depositAndSettle(acta, dir, "alpha");
    assert.equal(one?.verdict, "failed");
    assert.equal(one?.detail, "deposit incomplete: missing checkpoints pr-opened");

    await declare(acta, "beta");
    await hit(acta, "beta", "brief-read");
    const two = await depositAndSettle(acta, dir, "beta");
    assert.equal(two?.verdict, "failed");
    assert.equal(two?.detail, "deposit incomplete: missing checkpoints suite-green, pr-opened");
  } finally {
    done();
  }
});

test("a session with no declaration verifies exactly as before", async () => {
  const { dir, done } = scratch();
  try {
    const acta = new Acta(config);
    await declare(acta, "someone-else");
    const card = await depositAndSettle(acta, dir, "plain");
    assert.equal(card?.verdict, "verified");
    assert.equal(card?.detail, undefined);

    // The report checks still come first: a head the report does
    // not carry fails on the report, declaration or not.
    const mismatch = await acta.propose("launcher", "deposit", {
      session: "wrong-head",
      report: writeReport(dir, "wrong-head"),
      head: "d".repeat(40),
    });
    assert.equal(mismatch.ok, true, reasonOf(mismatch));
    await acta.settle();
    const failed = sessionsOf(acta).deposits.find((d) => d.session === "wrong-head");
    assert.equal(failed?.verdict, "failed");
    assert.match(failed?.detail ?? "", /does not match the deposit head/);
  } finally {
    done();
  }
});

test("the inspect fold carries declared, hits with instants, missing and last activity on the session card", async () => {
  const { dir, logPath, done } = scratch();
  try {
    let tick = Date.parse("2026-12-11T12:00:00.000Z");
    const acta = new Acta(config, { logPath, now: () => new Date((tick += 60_000)) });
    await declare(acta, "alpha");
    await hit(acta, "alpha", "brief-read");
    await hit(acta, "alpha", "suite-green");
    await hit(acta, "alpha", "not-in-the-set");
    await depositAndSettle(acta, dir, "alpha");
    await depositAndSettle(acta, dir, "plain");

    const before = inspectLog(logPath);
    const card = before.sessions.find((s) => s.session === "alpha");
    assert.ok(card?.checkpoints, "the declared session carries its checkpoints block");
    const checkpoints = card.checkpoints;
    const atOf = (transition: string, match: (p: Record<string, unknown>) => boolean): string[] =>
      before.records
        .filter((r) => r.transition === transition && match(r.payload as Record<string, unknown>))
        .map((r) => r.at);

    assert.equal(checkpoints.front, "front-alpha");
    assert.deepEqual(checkpoints.declared, DECLARED);
    assert.equal(checkpoints.band, "5-7");
    assert.equal(checkpoints.ceiling, 9);
    assert.equal(checkpoints.declaredAt, atOf("sessionDeclared", (p) => p.session === "alpha")[0]);
    assert.deepEqual(
      checkpoints.hits.map((h) => [h.checkpoint, h.at]),
      [
        ["brief-read", atOf("checkpointHit", (p) => p.checkpoint === "brief-read")[0]],
        ["suite-green", atOf("checkpointHit", (p) => p.checkpoint === "suite-green")[0]],
      ],
    );
    assert.deepEqual(checkpoints.missing, ["pr-opened"]);
    assert.equal(card.verdict, "failed");
    assert.equal(card.verificationError, "deposit incomplete: missing checkpoints pr-opened");
    assert.equal(checkpoints.lastActivityAt, atOf("verificationFailed", (p) => p.session === "alpha")[0]);

    const plain = before.sessions.find((s) => s.session === "plain");
    assert.equal(plain?.checkpoints, null);
    assert.equal(plain?.verdict, "verified");

    // The late hit still lands after the deposit: the card's gap
    // closes and the last activity moves to the hit's instant.
    const late = await hit(acta, "alpha", "pr-opened");
    assert.equal(late.ok, true, reasonOf(late));
    const after = inspectLog(logPath).sessions.find((s) => s.session === "alpha")?.checkpoints;
    assert.deepEqual(after?.missing, []);
    assert.deepEqual(after?.hits.map((h) => h.checkpoint), DECLARED);
    assert.equal(after?.lastActivityAt, after?.hits[2].at);
  } finally {
    done();
  }
});

test("the Agora board prefers the named checkpoint field and keeps the detail parsing as fallback", () => {
  const act = (seq: number, payload: Record<string, unknown>): LogRecord =>
    ({
      seq,
      version: seq,
      at: `2026-12-11T12:0${seq}:00.000Z`,
      seat: "coordinator",
      transition: "actRecorded",
      slice: "work",
      payload,
    }) as LogRecord;
  const board = agoraBoard([
    act(1, {
      kind: "checkpoint",
      front: "acta-checkpoints-sessao",
      artifact: "report",
      checkpoint: "suite-green",
      detail: "Checkpoint something-else reached",
    }),
    act(2, {
      kind: "checkpoint",
      front: "acta-checkpoints-sessao",
      artifact: "report",
      detail: "Checkpoint pr-opened reached",
    }),
  ]);
  const front = board.fronts.find((f) => f.name === "acta-checkpoints-sessao");
  assert.deepEqual(front?.checkpoints, ["suite-green", "pr-opened"]);
});
