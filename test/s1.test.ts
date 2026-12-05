import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Acta, Log } from "../src/index.ts";
import config from "../examples/sketch.ts";

function tempLog(): { dir: string; logPath: string } {
  const dir = mkdtempSync(join(tmpdir(), "acta-s1-"));
  return { dir, logPath: join(dir, "log.jsonl") };
}

test("two scripted callers commit concurrently and the log shows them serialized, each with its version", async () => {
  const { dir, logPath } = tempLog();
  try {
    const acta = new Acta(config, { logPath });
    const calls: Promise<unknown>[] = [];
    for (let i = 0; i < 10; i++) {
      calls.push(acta.propose("builder", "deposit", { front: `front-${i}` }));
    }
    for (let i = 0; i < 5; i++) {
      calls.push(acta.propose("watcher", "stop", { cause: `check-${i}` }));
    }
    const results = (await Promise.all(calls)) as { ok: boolean; version?: number }[];
    assert.ok(results.every((r) => r.ok));
    const versions = results.map((r) => r.version).sort((a, b) => (a ?? 0) - (b ?? 0));
    assert.deepEqual(versions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    const records = new Log(logPath).readAll();
    assert.equal(records.length, 15);
    records.forEach((record, index) => {
      assert.equal(record.seq, index + 1);
      assert.equal(record.version, index + 1);
      assert.equal(record.baseVersion, index);
    });
    assert.equal(acta.currentVersion, 15);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("replay reproduces the state at any version", async () => {
  const acta = new Acta(config);
  const seen: { version: number; state: unknown }[] = [];
  const records = [];
  for (const front of ["a", "b", "c"]) {
    const result = await acta.propose("builder", "deposit", { front });
    assert.ok(result.ok);
    if (result.ok) records.push(result.record);
    seen.push({ version: acta.currentVersion, state: acta.read("queue").value });
  }
  const landed = await acta.propose("coordinator", "land", { front: "b" });
  assert.ok(landed.ok);
  if (landed.ok) records.push(landed.record);
  seen.push({ version: acta.currentVersion, state: acta.read("queue").value });

  for (const point of seen) {
    const replayed = Acta.replay(config, records, { toVersion: point.version });
    assert.equal(replayed.version, point.version);
    assert.deepEqual(replayed.state["queue"], point.state);
  }
  const full = Acta.replay(config, records);
  assert.deepEqual(full.state["queue"], acta.read("queue").value);
});

test("a refused transition returns the reason as data and does not advance the version", async () => {
  const acta = new Acta(config);
  const first = await acta.propose("builder", "deposit", { front: "x" });
  assert.ok(first.ok);

  const duplicate = await acta.propose("builder", "deposit", { front: "x" });
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) assert.match(duplicate.reason, /already deposited/);

  const wrongSeat = await acta.propose("coordinator", "deposit", { front: "y" });
  assert.equal(wrongSeat.ok, false);
  if (!wrongSeat.ok) assert.match(wrongSeat.reason, /may not emit/);

  const badPayload = await acta.propose("builder", "deposit", { front: 42 });
  assert.equal(badPayload.ok, false);
  if (!badPayload.ok) assert.match(badPayload.reason, /invalid payload/);

  const stale = await acta.propose("builder", "deposit", { front: "z" }, { baseVersion: 99 });
  assert.equal(stale.ok, false);
  if (!stale.ok) assert.match(stale.reason, /baseVersion/);

  assert.equal(acta.currentVersion, 1);
});

test("a fresh Acta over an existing log rebuilds the same state", async () => {
  const { dir, logPath } = tempLog();
  try {
    const first = new Acta(config, { logPath });
    await first.propose("builder", "deposit", { front: "persisted" });
    await first.propose("coordinator", "land", { front: "persisted" });
    const second = new Acta(config, { logPath });
    assert.equal(second.currentVersion, 2);
    assert.deepEqual(second.read("queue").value, first.read("queue").value);
    assert.equal(second.read("queue").version, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
