import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Acta } from "../src/index.ts";
import config from "../examples/deadlines.ts";

function tempPaths(): { dir: string; logPath: string } {
  const dir = mkdtempSync(join(tmpdir(), "acta-s4-"));
  return { dir, logPath: join(dir, "log.jsonl") };
}

function clock(startIso: string): { now: () => Date; advanceMs: (ms: number) => void } {
  let t = Date.parse(startIso);
  return {
    now: () => new Date(t),
    advanceMs: (ms: number) => {
      t += ms;
    },
  };
}

const HOUR = 3_600_000;

test("a call outside a seat's manifest is refused with the reason", async () => {
  const acta = new Acta(config);
  const landed = await acta.propose("builder", "land", { front: "alpha" }, { token: "builder-token" });
  assert.equal(landed.ok, false);
  if (!landed.ok) assert.match(landed.reason, /manifest does not include/);

  const deposited = await acta.propose(
    "builder",
    "deposit",
    { front: "alpha" },
    { token: "builder-token" },
  );
  assert.ok(deposited.ok);
});

test("a seat with a declared token refuses proposals that do not present it", async () => {
  const acta = new Acta(config);
  const noToken = await acta.propose("builder", "deposit", { front: "alpha" });
  assert.equal(noToken.ok, false);
  if (!noToken.ok) assert.match(noToken.reason, /requires its token/);

  const wrongToken = await acta.propose(
    "builder",
    "deposit",
    { front: "alpha" },
    { token: "not-the-token" },
  );
  assert.equal(wrongToken.ok, false);

  const rightToken = await acta.propose(
    "builder",
    "deposit",
    { front: "alpha" },
    { token: "builder-token" },
  );
  assert.ok(rightToken.ok);

  // A seat with no declared token is not asked for one.
  const coordinator = await acta.propose("coordinator", "deposit", { front: "beta" });
  assert.ok(coordinator.ok);
});

test("a deposit before the due time satisfies the deadline forever", async () => {
  const c = clock("2026-12-05T00:00:00Z");
  const acta = new Acta(config, { now: c.now });
  const registered = acta.registerDeadline({
    name: "alpha-deposit",
    dueAt: "2026-12-05T01:00:00Z",
    awaiting: "deposit",
    expiryTransition: "depositMissed",
    seat: "coordinator",
  });
  assert.ok(registered.ok);

  await acta.propose("builder", "deposit", { front: "alpha" }, { token: "builder-token" });
  assert.equal(acta.deadlineStatus("alpha-deposit"), "satisfied");

  c.advanceMs(2 * HOUR);
  const outcomes = await acta.checkDeadlines();
  assert.deepEqual(outcomes, []);
  assert.deepEqual((acta.read("alerts").value as { missed: string[] }).missed, []);
});

test("a deadline passing without its deposit writes the expiry transition by itself", async () => {
  const c = clock("2026-12-05T00:00:00Z");
  const acta = new Acta(config, { now: c.now });
  acta.registerDeadline({
    name: "beta-deposit",
    dueAt: "2026-12-05T01:00:00Z",
    awaiting: "deposit",
    expiryTransition: "depositMissed",
    seat: "coordinator",
  });

  // Not yet due: the check is silent.
  assert.deepEqual(await acta.checkDeadlines(), []);

  c.advanceMs(2 * HOUR);
  const outcomes = await acta.checkDeadlines();
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].name, "beta-deposit");
  assert.ok(outcomes[0].result.ok);
  assert.equal(acta.deadlineStatus("beta-deposit"), "expired");
  assert.deepEqual((acta.read("alerts").value as { missed: string[] }).missed, ["beta-deposit"]);

  // The expiry is written once; a later check does not repeat it.
  assert.deepEqual(await acta.checkDeadlines(), []);
  assert.deepEqual((acta.read("alerts").value as { missed: string[] }).missed, ["beta-deposit"]);
});

test("deadlines persist across a restart, satisfaction re-derived from the log", async () => {
  const { dir, logPath } = tempPaths();
  try {
    const c = clock("2026-12-05T00:00:00Z");
    const first = new Acta(config, { logPath, now: c.now });
    first.registerDeadline({
      name: "kept-deposit",
      dueAt: "2026-12-05T01:00:00Z",
      awaiting: "deposit",
      matchPayload: { front: "kept" },
      expiryTransition: "depositMissed",
      seat: "coordinator",
    });
    first.registerDeadline({
      name: "lost-deposit",
      dueAt: "2026-12-05T01:00:00Z",
      awaiting: "deposit",
      matchPayload: { front: "lost" },
      expiryTransition: "depositMissed",
      seat: "coordinator",
    });
    await first.propose("builder", "deposit", { front: "kept" }, { token: "builder-token" });
    // The deposit of "kept" satisfies only its own deadline: the
    // matchPayload keeps the other front's deadline open.
    assert.equal(first.deadlineStatus("kept-deposit"), "satisfied");
    assert.equal(first.deadlineStatus("lost-deposit"), "open");

    const second = new Acta(config, { logPath, now: c.now });
    assert.equal(second.deadlineStatus("kept-deposit"), "satisfied");
    assert.equal(second.deadlineStatus("lost-deposit"), "open");
    c.advanceMs(2 * HOUR);
    const outcomes = await second.checkDeadlines();
    assert.equal(outcomes.length, 1);
    assert.equal(outcomes[0].name, "lost-deposit");
    assert.deepEqual((second.read("alerts").value as { missed: string[] }).missed, [
      "lost-deposit",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an open deadline registered before a restart expires after it", async () => {
  const { dir, logPath } = tempPaths();
  try {
    const c = clock("2026-12-05T00:00:00Z");
    const first = new Acta(config, { logPath, now: c.now });
    first.registerDeadline({
      name: "gamma-deposit",
      dueAt: "2026-12-05T01:00:00Z",
      awaiting: "deposit",
      expiryTransition: "depositMissed",
      seat: "coordinator",
    });

    const second = new Acta(config, { logPath, now: c.now });
    assert.equal(second.deadlineStatus("gamma-deposit"), "open");
    c.advanceMs(2 * HOUR);
    const outcomes = await second.checkDeadlines();
    assert.equal(outcomes.length, 1);
    assert.ok(outcomes[0].result.ok);
    assert.deepEqual((second.read("alerts").value as { missed: string[] }).missed, [
      "gamma-deposit",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
