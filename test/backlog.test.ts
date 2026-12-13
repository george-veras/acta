import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { foldBacklog, formatDuration, renderBacklogText } from "../src/backlog.ts";
import type { LogRecord } from "../src/log.ts";

const execFileAsync = promisify(execFile);

async function runCli(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(process.execPath, ["src/cli.ts", ...args], {
    cwd: new URL("..", import.meta.url).pathname,
  });
  return stdout.trim();
}

// The verification backlog: a fold of a log alone into the
// deposits still waiting for a verdict, the queue's depth now, its
// peak across the history, and the age of the oldest waiting
// deposit. The seeded log below has known deposits and verdicts,
// and one deposit (gamma) whose verdict never lands.

const MINUTE = 60_000;

function record(
  seq: number,
  time: string,
  transition: string,
  seat: string,
  payload: unknown,
  slice = "sessions",
): LogRecord {
  return {
    seq,
    version: seq,
    at: `2026-12-07T${time}:00.000Z`,
    seat,
    transition,
    slice,
    payload,
    baseVersion: seq - 1,
  };
}

function deposit(seq: number, time: string, session: string): LogRecord {
  return record(seq, time, "deposit", "launcher", {
    session,
    report: `/tmp/${session}-report.md`,
    head: "abc123",
  });
}

// depth after each record:  1     2     3     2     1     2     1     1
const SEEDED: LogRecord[] = [
  deposit(1, "10:00", "alpha"),
  deposit(2, "10:05", "beta"),
  deposit(3, "10:10", "gamma"),
  record(4, "10:20", "verified", "verifier", { session: "alpha" }),
  record(5, "10:30", "verificationFailed", "verifier", { session: "beta", error: "report not found" }),
  deposit(6, "10:40", "delta"),
  record(7, "10:50", "verified", "verifier", { session: "delta" }),
  record(8, "11:00", "checkpointHit", "launcher", { session: "epsilon", checkpoint: "brief-lido" }),
];

test("backlog: the three numbers on a seeded log, with a verdict that never lands", () => {
  const backlog = foldBacklog("log.jsonl", SEEDED, { asOf: "2026-12-07T12:10:00.000Z" });
  assert.equal(backlog.entries, 8);
  assert.equal(backlog.version, 8);
  // Current depth: gamma alone still waits.
  assert.equal(backlog.depth, 1);
  assert.deepEqual(
    backlog.unverified.map((entry) => [entry.session, entry.seq, entry.seat]),
    [["gamma", 3, "launcher"]],
  );
  // Peak depth: alpha, beta and gamma all waited at once, first at #3.
  assert.equal(backlog.peakDepth, 3);
  assert.deepEqual(backlog.peakAt, { seq: 3, version: 3, at: "2026-12-07T10:10:00.000Z" });
  // Age of the oldest unverified deposit: gamma, from 10:10 to 12:10.
  assert.equal(backlog.oldestAgeMs, 120 * MINUTE);
  // The history behind the numbers.
  assert.equal(backlog.deposits, 4);
  assert.equal(backlog.drained, 3);
  assert.deepEqual(
    backlog.series.map((point) => [point.seq, point.depth]),
    [[1, 1], [2, 2], [3, 3], [4, 2], [5, 1], [6, 2], [7, 1]],
  );
  // The deposit whose verdict never lands is also the longest wait.
  assert.equal(backlog.longestWait?.session, "gamma");
  assert.equal(backlog.longestWait?.verdict, "unverified");
  assert.equal(backlog.longestWait?.waitMs, 120 * MINUTE);
});

test("backlog: by default the age is measured to the last record read, so the fold is deterministic", () => {
  const backlog = foldBacklog("log.jsonl", SEEDED);
  assert.equal(backlog.asOf, "2026-12-07T11:00:00.000Z");
  assert.equal(backlog.oldestAgeMs, 50 * MINUTE);
  assert.deepEqual(foldBacklog("log.jsonl", SEEDED), backlog);
});

test("backlog: read at a past version, the queue stands as it stood then", () => {
  const atPeak = foldBacklog("log.jsonl", SEEDED, { toVersion: 3 });
  assert.equal(atPeak.version, 3);
  assert.equal(atPeak.depth, 3);
  assert.deepEqual(atPeak.unverified.map((entry) => entry.session), ["alpha", "beta", "gamma"]);
  assert.equal(atPeak.oldestAgeMs, 10 * MINUTE);
  assert.equal(atPeak.peakDepth, 3);

  const afterFailure = foldBacklog("log.jsonl", SEEDED, { toVersion: 5 });
  assert.equal(afterFailure.depth, 1);
  assert.equal(afterFailure.peakDepth, 3);
  assert.equal(afterFailure.oldestAgeMs, 20 * MINUTE);
  // Beta's failed verdict drained it: the queue counts work no
  // verifier has read yet, not work that passed.
  assert.ok(!afterFailure.unverified.some((entry) => entry.session === "beta"));
  assert.equal(afterFailure.longestWait?.session, "beta");
  assert.equal(afterFailure.longestWait?.verdict, "failed");
  assert.equal(afterFailure.longestWait?.waitMs, 25 * MINUTE);
});

test("backlog: an empty queue reads zero, no peak position, no oldest age", () => {
  const empty = foldBacklog("log.jsonl", []);
  assert.equal(empty.depth, 0);
  assert.equal(empty.peakDepth, 0);
  assert.equal(empty.peakAt, null);
  assert.equal(empty.oldestAgeMs, null);
  assert.equal(empty.longestWait, null);

  const drained = foldBacklog("log.jsonl", SEEDED.slice(0, 2).concat([
    record(3, "10:06", "verified", "verifier", { session: "alpha" }),
    record(4, "10:07", "verified", "verifier", { session: "beta" }),
  ]));
  assert.equal(drained.depth, 0);
  assert.equal(drained.oldestAgeMs, null);
  assert.equal(drained.peakDepth, 2);
});

test("backlog: a verdict with no waiting deposit drains nothing; a second deposit while waiting adds nothing; a deposit after its verdict enters again", () => {
  const backlog = foldBacklog("log.jsonl", [
    record(1, "10:00", "verified", "verifier", { session: "stray" }),
    deposit(2, "10:01", "alpha"),
    deposit(3, "10:02", "alpha"),
    record(4, "10:03", "verificationFailed", "verifier", { session: "alpha", error: "head mismatch" }),
    deposit(5, "10:04", "alpha"),
  ]);
  assert.equal(backlog.deposits, 2);
  assert.equal(backlog.drained, 1);
  assert.equal(backlog.peakDepth, 1);
  assert.equal(backlog.depth, 1);
  assert.equal(backlog.unverified[0].seq, 5);
});

test("backlog: the text reading names the three numbers", () => {
  const text = renderBacklogText(foldBacklog("log.jsonl", SEEDED, { asOf: "2026-12-07T12:10:00.000Z" }));
  assert.match(text, /^unverified now: 1$/m);
  assert.match(text, /^oldest unverified age: 2h 0m 0s$/m);
  assert.match(text, /^peak depth: 3 \(first reached at #3 v3 2026-12-07T10:10:00.000Z\)$/m);
  assert.match(text, /unverified: gamma #3 v3/);
  assert.equal(formatDuration(90_061_000), "1d 1h 1m 1s");
  assert.equal(formatDuration(0), "0ms");
  assert.equal(formatDuration(19), "19ms");
  assert.equal(formatDuration(60_000), "1m 0s");
});

test("backlog CLI: reads a log alone, at the current version and at --to", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-backlog-"));
  try {
    const logPath = join(dir, "operation.jsonl");
    writeFileSync(logPath, SEEDED.map((entry) => JSON.stringify(entry)).join("\n") + "\n", "utf8");

    const json = JSON.parse(await runCli(["backlog", logPath, "--now", "2026-12-07T12:10:00.000Z", "--json"]));
    assert.equal(json.depth, 1);
    assert.equal(json.peakDepth, 3);
    assert.equal(json.oldestAgeMs, 120 * MINUTE);

    const past = JSON.parse(await runCli(["backlog", "--log", logPath, "--to", "3", "--json"]));
    assert.equal(past.version, 3);
    assert.equal(past.depth, 3);
    assert.equal(past.oldestAgeMs, 10 * MINUTE);

    const text = await runCli(["backlog", logPath, "--now", "2026-12-07T12:10:00.000Z"]);
    assert.match(text, /^unverified now: 1$/m);
    assert.match(text, /^peak depth: 3 /m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
