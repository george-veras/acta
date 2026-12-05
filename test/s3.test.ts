import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Acta, type ActaConfig } from "../src/index.ts";
import config from "../examples/effects.ts";

function tempPaths(): { dir: string; logPath: string } {
  const dir = mkdtempSync(join(tmpdir(), "acta-s3-"));
  return { dir, logPath: join(dir, "log.jsonl") };
}

function verified(acta: Acta): string[] {
  return (acta.read("checks").value as { verified: string[] }).verified;
}

test("a deposit fires the verification effect exactly once per version", async () => {
  const acta = new Acta(config);
  const first = await acta.propose("builder", "deposit", { front: "alpha" });
  const second = await acta.propose("builder", "deposit", { front: "beta" });
  assert.ok(first.ok && second.ok);
  await acta.settle();
  assert.deepEqual(verified(acta), ["alpha", "beta"]);

  // Settling again changes nothing: the idempotency keys already stand.
  await acta.settle();
  assert.deepEqual(verified(acta), ["alpha", "beta"]);

  // A commit on the same slice by a transition the effect does not
  // subscribe to (land, not deposit) does not retrigger it.
  await acta.propose("coordinator", "land", { front: "alpha" });
  await acta.settle();
  assert.deepEqual(verified(acta), ["alpha", "beta"]);
  // Effects are asynchronous: an effect's own commits interleave with
  // later proposals, so the deposits' versions are read from their
  // results, never assumed.
  if (first.ok) assert.equal(acta.effectOutcome("verify-deposit", first.version)?.status, "done");
  if (second.ok) {
    assert.equal(acta.effectOutcome("verify-deposit", second.version)?.status, "done");
  }
});

test("a forced effect failure appears in the state as a failure transition", async () => {
  const acta = new Acta(config);
  const deposit = await acta.propose("builder", "deposit", { front: "boom" });
  assert.ok(deposit.ok);
  await acta.settle();
  const alerts = acta.read("alerts").value as {
    failures: { effect: string; version: number; error: string }[];
  };
  assert.equal(alerts.failures.length, 1);
  assert.equal(alerts.failures[0].effect, "verify-deposit");
  if (deposit.ok) assert.equal(alerts.failures[0].version, deposit.version);
  assert.match(alerts.failures[0].error, /exploded/);
  if (deposit.ok) {
    assert.equal(acta.effectOutcome("verify-deposit", deposit.version)?.status, "failed");
  }
  assert.deepEqual(verified(acta), []);
});

test("effect bookkeeping survives a restart: no effect runs twice for a version", async () => {
  const { dir, logPath } = tempPaths();
  try {
    const first = new Acta(config, { logPath });
    await first.propose("builder", "deposit", { front: "alpha" });
    await first.settle();
    assert.deepEqual(verified(first), ["alpha"]);

    const second = new Acta(config, { logPath });
    await second.settle();
    assert.deepEqual(verified(second), ["alpha"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a version committed before the effects existed is caught up at boot", async () => {
  const { dir, logPath } = tempPaths();
  try {
    const bare: ActaConfig = { ...config, effects: [] };
    const before = new Acta(bare, { logPath });
    await before.propose("builder", "deposit", { front: "gamma" });
    await before.settle();
    assert.deepEqual(verified(before), []);

    const after = new Acta(config, { logPath });
    await after.settle();
    assert.deepEqual(verified(after), ["gamma"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
