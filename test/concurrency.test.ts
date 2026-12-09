import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Acta, Log } from "../src/index.ts";
import config from "../examples/effects.ts";

// Regression test for the concurrent-writer defect found by the
// 2026-12-09 installation audit: the store kept its version and seq
// counters in per-process memory and compared baseVersion only
// against that memory, so two processes booted from the same file
// snapshot assigned the same versions and seqs. Replay skips records
// whose version does not advance, so the losing deposits vanished
// from the folded state while every client still saw ok. The effects
// sidecar lost keys the same way: each process rewrote the whole
// file from its boot snapshot, last writer wins.
//
// Six worker processes boot from one seeded log behind a barrier,
// then deposit at once. Whatever the interleaving, the log must end
// with unique monotonic seqs and versions, the fold must contain
// every deposit, and the effects book must carry one verify-deposit
// key per deposit record.

const here = dirname(fileURLToPath(import.meta.url));
const WORKERS = 6;

interface WorkerResult {
  ok: boolean;
  version?: number;
  reason?: string;
}

function runWorker(
  logPath: string,
  readyFile: string,
  goFile: string,
  front: string,
): Promise<{ code: number | null; result: WorkerResult }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [join(here, "concurrency-worker.ts"), logPath, readyFile, goFile, front],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      const line = out.trim().split("\n").pop() ?? "";
      try {
        resolve({ code, result: JSON.parse(line) as WorkerResult });
      } catch {
        reject(new Error(`worker for ${front} printed no result (code ${code}): ${out} ${err}`));
      }
    });
  });
}

async function waitFor(path: string): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!existsSync(path)) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${path}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test(
  "six processes depositing against one log lose nothing",
  { timeout: 60_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "acta-concurrency-"));
    const logPath = join(dir, "log.jsonl");
    try {
      const seed = new Acta(config, { logPath });
      await seed.propose("builder", "deposit", { front: "seed-a" });
      await seed.propose("builder", "deposit", { front: "seed-b" });
      await seed.settle();

      const goFile = join(dir, "go");
      const fronts = Array.from({ length: WORKERS }, (_, i) => `worker-${i}`);
      const runs = fronts.map((front, i) =>
        runWorker(logPath, join(dir, `ready-${i}`), goFile, front),
      );
      await Promise.all(fronts.map((_, i) => waitFor(join(dir, `ready-${i}`))));
      writeFileSync(goFile, "go\n", "utf8");
      const outcomes = await Promise.all(runs);

      for (const { code, result } of outcomes) {
        assert.equal(code, 0);
        assert.ok(result.ok, `deposit refused: ${result.reason ?? "unknown"}`);
      }
      const versions = outcomes.map(({ result }) => result.version);
      assert.equal(
        new Set(versions).size,
        WORKERS,
        `deposit versions must be pairwise distinct, got ${versions.join(", ")}`,
      );

      const records = new Log(logPath).readAll();
      assert.deepEqual(
        records.map((r) => r.seq),
        records.map((_, i) => i + 1),
        "seqs must be unique and monotonic in file order",
      );
      assert.deepEqual(
        records.map((r) => r.version),
        records.map((_, i) => i + 1),
        "versions must be unique and monotonic in file order",
      );

      const deposits = records.filter((r) => r.transition === "deposit");
      assert.equal(deposits.length, WORKERS + 2);

      const folded = Acta.replay(config, records);
      const queue = folded.state.queue as { fronts: { id: string }[] };
      assert.deepEqual(
        queue.fronts.map((f) => f.id).sort(),
        ["seed-a", "seed-b", ...fronts].sort(),
        "the fold must contain every deposit",
      );
      const checks = folded.state.checks as { verified: string[] };
      for (const front of ["seed-a", "seed-b", ...fronts]) {
        assert.ok(checks.verified.includes(front), `fold is missing the verify of ${front}`);
      }

      const fxBook = JSON.parse(readFileSync(logPath + ".effects.json", "utf8")) as Record<
        string,
        { status: string }
      >;
      const fxKeys = Object.keys(fxBook).filter((k) => k.startsWith("verify-deposit@"));
      assert.equal(
        fxKeys.length,
        deposits.length,
        "the effects book must carry one verify-deposit key per deposit record",
      );
      for (const record of deposits) {
        assert.equal(
          fxBook[`verify-deposit@${record.version}`]?.status,
          "done",
          `missing done key for the deposit at version ${record.version}`,
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
