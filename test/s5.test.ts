import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActaClient, awaitTransition } from "../src/client.ts";

const execFileAsync = promisify(execFile);

async function runCli(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(process.execPath, ["src/cli.ts", ...args], {
    cwd: new URL("..", import.meta.url).pathname,
  });
  return stdout.trim();
}

// S5 preparation acceptance: the launcher flow end to end through
// the shipped one-shot client. A wrapper deposits its session; the
// verification effect writes the verdict into the state; a second
// deposit of the same session is refused; a deposit naming a report
// that does not exist earns a failed verdict with the reason; and a
// fresh client booting on the same log sees the settled state.

const repoRoot = new URL("..", import.meta.url).pathname;
const configPath = join(repoRoot, "examples", "launcher.ts");

interface Deposit {
  session: string;
  report: string;
  head: string;
  verdict: string;
  detail?: string;
}

test("one-shot client: deposit, effect verdict, refusal, failed verdict", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-s5-"));
  const logPath = join(dir, "log.jsonl");
  const reportPath = join(dir, "session-one-report.md");
  writeFileSync(reportPath, "STATE: done\nhead: abc123\n", "utf8");
  const launcher = new ActaClient({ config: configPath, log: logPath, seat: "launcher" });
  try {
    const info = await launcher.initialize();
    assert.equal(info.name, "acta");
    const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
      version: string;
    };
    assert.equal(info.version, pkg.version);

    const deposited = await launcher.call("deposit", {
      session: "session-one",
      report: reportPath,
      head: "abc123",
    });
    assert.equal(deposited.ok, true);
    assert.equal(deposited.version, 1);

    const verdict = await awaitTransition(logPath, ["verified", "verificationFailed"], {
      session: "session-one",
      timeoutMs: 10_000,
    });
    assert.ok(verdict, "the verification effect wrote a verdict");
    assert.equal(verdict.transition, "verified");

    const read = await launcher.read("sessions");
    const deposits = (read.value as { deposits: Deposit[] }).deposits;
    assert.equal(deposits.length, 1);
    assert.equal(deposits[0].verdict, "verified");

    const duplicate = await launcher.call("deposit", {
      session: "session-one",
      report: reportPath,
      head: "abc123",
    });
    assert.equal(duplicate.ok, false);
    assert.match(duplicate.reason ?? "", /already deposited/);

    const missing = await launcher.call("deposit", {
      session: "session-two",
      report: join(dir, "no-such-report.md"),
      head: "def456",
    });
    assert.equal(missing.ok, true);
    const failed = await awaitTransition(logPath, ["verified", "verificationFailed"], {
      session: "session-two",
      timeoutMs: 10_000,
    });
    assert.ok(failed, "the missing report earned its verdict");
    assert.equal(failed.transition, "verificationFailed");

    const read2 = await launcher.read("sessions");
    const deposits2 = (read2.value as { deposits: Deposit[] }).deposits;
    const two = deposits2.find((d) => d.session === "session-two");
    assert.equal(two?.verdict, "failed");
    assert.match(two?.detail ?? "", /report not found/);
  } finally {
    await launcher.close();
  }

  // A fresh boot on the same log sees the settled verdicts, and the
  // effect bookkeeping means no verdict is written twice.
  const reader = new ActaClient({ config: configPath, log: logPath, seat: "watcher" });
  try {
    await reader.initialize();
    const read = await reader.read("sessions");
    const deposits = (read.value as { deposits: Deposit[] }).deposits;
    assert.equal(deposits.length, 2);
    assert.equal(deposits.filter((d) => d.verdict === "verified").length, 1);
    assert.equal(deposits.filter((d) => d.verdict === "failed").length, 1);
  } finally {
    await reader.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("deadline commands: a registered deadline whose deposit never comes writes its own expiry", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-s5-dl-"));
  const logPath = join(dir, "log.jsonl");
  try {
    const registered = await runCli([
      "deadline",
      "--config", configPath,
      "--log", logPath,
      "--name", "ghost-front-deposit",
      "--due", new Date(Date.now() - 1000).toISOString(),
      "--awaiting", "deposit",
      "--match", "session=ghost-front",
      "--expiry", "depositMissed",
      "--seat", "watcher",
    ]);
    assert.equal(JSON.parse(registered).ok, true);

    const checked = await runCli([
      "check-deadlines",
      "--config", configPath,
      "--log", logPath,
    ]);
    const outcomes = JSON.parse(checked) as { name: string; ok: boolean }[];
    assert.equal(outcomes.length, 1);
    assert.equal(outcomes[0].name, "ghost-front-deposit");
    assert.equal(outcomes[0].ok, true);

    const reader = new ActaClient({ config: configPath, log: logPath, seat: "watcher" });
    try {
      await reader.initialize();
      const missed = await reader.read("missed");
      assert.deepEqual((missed.value as { missed: string[] }).missed, ["ghost-front-deposit"]);
    } finally {
      await reader.close();
    }

    // The expiry wrote exactly once: a second check finds nothing due.
    const rechecked = await runCli([
      "check-deadlines",
      "--config", configPath,
      "--log", logPath,
    ]);
    assert.deepEqual(JSON.parse(rechecked), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
