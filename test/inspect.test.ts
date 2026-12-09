import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { foldLog, inspectLog, renderInspectHtml } from "../src/inspect.ts";
import type { LogRecord } from "../src/log.ts";

const execFileAsync = promisify(execFile);

async function runCli(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(process.execPath, ["src/cli.ts", ...args], {
    cwd: new URL("..", import.meta.url).pathname,
  });
  return stdout.trim();
}

// The Corpus inspector: a fold of a log alone into the sessions
// and deadlines it proves. The fixtures are small logs the tests
// write themselves, in the record shape of SPEC.md and the
// payloads of the S5 launcher flow (examples/launcher.ts).

function record(
  seq: number,
  transition: string,
  seat: string,
  payload: unknown,
  slice = "sessions",
): LogRecord {
  return {
    seq,
    version: seq,
    at: `2026-12-07T10:0${seq}:00.000Z`,
    seat,
    transition,
    slice,
    payload,
    baseVersion: seq - 1,
  };
}

function deposit(seq: number, session: string, head = "abc123"): LogRecord {
  return record(seq, "deposit", "launcher", {
    session,
    report: `/tmp/${session}-report.md`,
    head,
  });
}

test("fold: a deposit then its verdict reads as deposited and verified", () => {
  const folded = foldLog("log.jsonl", [
    deposit(1, "alpha"),
    record(2, "verified", "verifier", { session: "alpha" }),
  ]);
  assert.equal(folded.entries, 2);
  assert.equal(folded.sessions.length, 1);
  const alpha = folded.sessions[0];
  assert.equal(alpha.session, "alpha");
  assert.equal(alpha.deposit?.head, "abc123");
  assert.equal(alpha.deposit?.report, "/tmp/alpha-report.md");
  assert.equal(alpha.verdict, "verified");
  assert.equal(alpha.verdictAt, "2026-12-07T10:02:00.000Z");
  assert.equal(folded.deadlines.length, 0);
});

test("fold: a deposit with no verdict stands pending", () => {
  const folded = foldLog("log.jsonl", [deposit(1, "alpha")]);
  assert.equal(folded.sessions[0].verdict, "pending");
  assert.equal(folded.sessions[0].deposit?.seq, 1);
});

test("fold: a failed verdict keeps its error", () => {
  const folded = foldLog("log.jsonl", [
    deposit(1, "alpha"),
    record(2, "verificationFailed", "verifier", {
      session: "alpha",
      error: "report not found: /tmp/alpha-report.md",
    }),
  ]);
  assert.equal(folded.sessions[0].verdict, "failed");
  assert.match(folded.sessions[0].verificationError ?? "", /report not found/);
});

test("fold: a depositMissed expiry marks its deadline missed, on the session that never came", () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-inspect-"));
  const logPath = join(dir, "log.jsonl");
  try {
    writeFileSync(
      logPath,
      JSON.stringify(
        record(
          1,
          "depositMissed",
          "watcher",
          { deadline: "ghost-front-deposit" },
          "missed",
        ),
      ) + "\n",
      "utf8",
    );
    writeFileSync(
      logPath + ".deadlines.json",
      JSON.stringify({
        "ghost-front-deposit": {
          name: "ghost-front-deposit",
          dueAt: "2026-12-07T10:10:00.000Z",
          awaiting: "deposit",
          matchPayload: { session: "ghost-front" },
          expiryTransition: "depositMissed",
          seat: "watcher",
          registeredAtVersion: 0,
          status: "open",
        },
      }) + "\n",
      "utf8",
    );
    const folded = inspectLog(logPath);
    assert.equal(folded.deadlines.length, 1);
    assert.equal(folded.deadlines[0].name, "ghost-front-deposit");
    assert.equal(folded.deadlines[0].status, "missed");
    assert.equal(folded.deadlines[0].session, "ghost-front");
    const ghost = folded.sessions.find((s) => s.session === "ghost-front");
    assert.ok(ghost, "the session that never deposited still earns its card");
    assert.equal(ghost.deposit, null);
    assert.equal(ghost.verdict, "not-deposited");
    assert.equal(ghost.deadlines[0]?.status, "missed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fold: an expiry record alone, with no registry beside the log, still proves the miss", () => {
  const folded = foldLog("log.jsonl", [
    record(1, "depositMissed", "watcher", { deadline: "lost-front-deposit" }, "missed"),
  ]);
  assert.equal(folded.deadlines.length, 1);
  assert.equal(folded.deadlines[0].name, "lost-front-deposit");
  assert.equal(folded.deadlines[0].status, "missed");
});

test("fold: a deposit after registration satisfies its deadline", () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-inspect-"));
  const logPath = join(dir, "log.jsonl");
  try {
    writeFileSync(logPath, JSON.stringify(deposit(1, "alpha")) + "\n", "utf8");
    writeFileSync(
      logPath + ".deadlines.json",
      JSON.stringify({
        "alpha-deposit": {
          name: "alpha-deposit",
          dueAt: "2026-12-07T10:10:00.000Z",
          awaiting: "deposit",
          matchPayload: { session: "alpha" },
          expiryTransition: "depositMissed",
          seat: "watcher",
          registeredAtVersion: 0,
          status: "open",
        },
      }) + "\n",
      "utf8",
    );
    const folded = inspectLog(logPath);
    assert.equal(folded.deadlines[0].status, "satisfied");
    assert.equal(folded.deadlines[0].resolvedAt, "2026-12-07T10:01:00.000Z");
    assert.equal(folded.sessions[0].deadlines[0]?.status, "satisfied");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("html: the page names the sessions, the count and the empty deadlines statement", () => {
  const folded = foldLog("some/log.jsonl", [
    deposit(1, "alpha"),
    record(2, "verified", "verifier", { session: "alpha" }),
  ]);
  const page = renderInspectHtml(folded);
  assert.match(page, /some\/log\.jsonl/);
  assert.match(page, /entries: 2/);
  assert.match(page, /alpha/);
  assert.match(page, /records no deadlines/);
  // Newest first: the verdict's row stands above the deposit's.
  assert.ok(page.indexOf("verified") < page.indexOf("abc123"));
});

test("html: a missed deadline is rendered with its name and outcome", () => {
  const folded = foldLog("log.jsonl", [
    record(1, "depositMissed", "watcher", { deadline: "lost-front-deposit" }, "missed"),
  ]);
  const page = renderInspectHtml(folded);
  assert.match(page, /lost-front-deposit/);
  assert.match(page, /missed/);
  assert.doesNotMatch(page, /records no deadlines/);
});

test("cli: the positional form writes the page and prints the fold as JSON", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-inspect-cli-"));
  const logPath = join(dir, "log.jsonl");
  const outPath = join(dir, "page.html");
  try {
    writeFileSync(
      logPath,
      [deposit(1, "alpha"), record(2, "verified", "verifier", { session: "alpha" })]
        .map((r) => JSON.stringify(r))
        .join("\n") + "\n",
      "utf8",
    );
    const wrote = await runCli(["inspect", logPath, "--out", outPath]);
    assert.match(wrote, /wrote/);
    const page = readFileSync(outPath, "utf8");
    assert.match(page, /alpha/);
    assert.match(page, /entries: 2/);

    const json = JSON.parse(await runCli(["inspect", logPath, "--json"])) as {
      entries: number;
      sessions: { session: string; verdict: string }[];
    };
    assert.equal(json.entries, 2);
    assert.equal(json.sessions[0].session, "alpha");
    assert.equal(json.sessions[0].verdict, "verified");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cli: the config form of inspect is unchanged", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-inspect-cli-"));
  const logPath = join(dir, "log.jsonl");
  try {
    writeFileSync(logPath, JSON.stringify(deposit(1, "alpha")) + "\n", "utf8");
    const repoRoot = new URL("..", import.meta.url).pathname;
    const out = await runCli([
      "inspect",
      "--config", join(repoRoot, "examples", "launcher.ts"),
      "--log", logPath,
    ]);
    assert.match(out, /version: 1/);
    assert.match(out, /log records: 1/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function landed(seq: number, front: string, pr = "350", merge = "7f1c3dd"): LogRecord {
  return record(seq, "landed", "coordinator", { front, pr, merge }, "landings");
}

test("fold: a landing for a front that never deposited stands beside an empty deposit state", () => {
  const folded = foldLog("log.jsonl", [landed(1, "item21-templates-email")]);
  assert.equal(folded.sessions.length, 1);
  const card = folded.sessions[0];
  assert.equal(card.session, "item21-templates-email");
  assert.equal(card.deposit, null);
  assert.equal(card.verdict, "not-deposited");
  assert.equal(card.landing?.seq, 1);
  assert.equal(card.landing?.seat, "coordinator");
  assert.equal(card.landing?.pr, "350");
  assert.equal(card.landing?.merge, "7f1c3dd");
  assert.equal(card.landing?.at, "2026-12-07T10:01:00.000Z");
});

test("fold: a deposited and verified session with a landing shows both facts", () => {
  const folded = foldLog("log.jsonl", [
    deposit(1, "alpha"),
    record(2, "verified", "verifier", { session: "alpha" }),
    landed(3, "alpha", "351", "49f90b8"),
  ]);
  const alpha = folded.sessions[0];
  assert.equal(alpha.verdict, "verified");
  assert.equal(alpha.deposit?.head, "abc123");
  assert.equal(alpha.landing?.pr, "351");
  assert.equal(alpha.landing?.merge, "49f90b8");
});

test("html: the landing line renders beside the verdict, never in place of it", () => {
  const byHand = renderInspectHtml(foldLog("log.jsonl", [landed(1, "item21-templates-email")]));
  assert.match(byHand, /verdict: none, the deposit never came/);
  assert.match(
    byHand,
    /landing: merged as PR 350, merge commit 7f1c3dd, recorded 2026-12-07T10:01:00\.000Z, seat coordinator/,
  );
  const both = renderInspectHtml(
    foldLog("log.jsonl", [
      deposit(1, "alpha"),
      record(2, "verified", "verifier", { session: "alpha" }),
      landed(3, "alpha", "351", "49f90b8"),
    ]),
  );
  assert.match(both, /verdict: verified/);
  assert.match(both, /landing: merged as PR 351, merge commit 49f90b8/);
  // Timeline: the landing row names its front as its subject.
  assert.match(both, /landed<\/td><td>alpha<\/td>/);
});

test("cli: the JSON form carries the landing inside the card", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-inspect-landing-"));
  const logPath = join(dir, "log.jsonl");
  try {
    writeFileSync(
      logPath,
      [
        deposit(1, "alpha"),
        record(2, "verified", "verifier", { session: "alpha" }),
        landed(3, "alpha", "351", "49f90b8"),
        landed(4, "item21-templates-email"),
      ]
        .map((r) => JSON.stringify(r))
        .join("\n") + "\n",
      "utf8",
    );
    const json = JSON.parse(await runCli(["inspect", logPath, "--json"])) as {
      entries: number;
      sessions: {
        session: string;
        verdict: string;
        landing: { pr: string; merge: string; seat: string } | null;
      }[];
    };
    assert.equal(json.entries, 4);
    const alpha = json.sessions.find((s) => s.session === "alpha");
    assert.equal(alpha?.verdict, "verified");
    assert.equal(alpha?.landing?.merge, "49f90b8");
    const item21 = json.sessions.find((s) => s.session === "item21-templates-email");
    assert.equal(item21?.verdict, "not-deposited");
    assert.equal(item21?.landing?.pr, "350");
    assert.equal(item21?.landing?.merge, "7f1c3dd");
    assert.equal(item21?.landing?.seat, "coordinator");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function workDeclared(
  seq: number,
  task: string,
  front: string,
  worker = "agent-n1",
  workerClass = "agent",
): LogRecord {
  return record(
    seq,
    "workDeclared",
    "coordinator",
    { task, worker, class: workerClass, front },
    "work",
  );
}

function workDeposited(seq: number, task: string, artifact: string): LogRecord {
  return record(seq, "workDeposited", "coordinator", { task, artifact }, "work");
}

test("fold: a declared agent task closed by its deposit stands beside its front", () => {
  const folded = foldLog("log.jsonl", [
    workDeclared(1, "n1-pacote", "correcao-n1"),
    workDeposited(2, "n1-pacote", "/tmp/n1/v1-fecho.md"),
  ]);
  assert.equal(folded.work.length, 1);
  const entry = folded.work[0];
  assert.equal(entry.task, "n1-pacote");
  assert.equal(entry.worker, "agent-n1");
  assert.equal(entry.workerClass, "agent");
  assert.equal(entry.front, "correcao-n1");
  assert.equal(entry.status, "deposited");
  assert.equal(entry.artifact, "/tmp/n1/v1-fecho.md");
  assert.equal(entry.declaredSeq, 1);
  assert.equal(entry.closedSeq, 2);
  const card = folded.sessions.find((s) => s.session === "correcao-n1");
  assert.ok(card, "the front the work serves earns its card");
  assert.equal(card.work.length, 1);
  assert.equal(card.work[0].task, "n1-pacote");
  const page = renderInspectHtml(folded);
  assert.match(page, /work: task n1-pacote, worker agent-n1 \(agent\)/);
  assert.match(page, /deposit: \/tmp\/n1\/v1-fecho\.md/);
});

test("fold: a declaration with no deposit stands open, on the card and in the work list", () => {
  const folded = foldLog("log.jsonl", [workDeclared(1, "v1-pecas", "correcao-v1")]);
  assert.equal(folded.work.length, 1);
  assert.equal(folded.work[0].status, "declared");
  const page = renderInspectHtml(folded);
  assert.match(page, /deposit: none recorded, the declaration stands open/);
  assert.match(page, /<h2>Work<\/h2>/);
});

test("fold: an instantaneous act is a single recorded entry, never a pair", () => {
  const folded = foldLog("log.jsonl", [
    record(
      1,
      "actRecorded",
      "coordinator",
      { kind: "plano-sucessor", front: "plano-sucessor", artifact: "/tmp/plano-vigente.md" },
      "work",
    ),
  ]);
  assert.equal(folded.work.length, 1);
  const entry = folded.work[0];
  assert.equal(entry.task, null);
  assert.equal(entry.kind, "plano-sucessor");
  assert.equal(entry.status, "recorded");
  assert.equal(entry.artifact, "/tmp/plano-vigente.md");
  const card = folded.sessions.find((s) => s.session === "plano-sucessor");
  assert.equal(card?.work.length, 1);
  const page = renderInspectHtml(folded);
  assert.match(page, /act: plano-sucessor, recorded/);
});

test("fold: a deposit whose declaration the log does not carry still stands", () => {
  const folded = foldLog("log.jsonl", [workDeposited(1, "orfa", "/tmp/orfa.md")]);
  assert.equal(folded.work.length, 1);
  assert.equal(folded.work[0].status, "deposited");
  assert.equal(folded.work[0].artifact, "/tmp/orfa.md");
  assert.equal(folded.work[0].declaredSeq, undefined);
});

test("fold: a second deposit for the same task does not overwrite the first", () => {
  const folded = foldLog("log.jsonl", [
    workDeclared(1, "n1-pacote", "correcao-n1"),
    workDeposited(2, "n1-pacote", "/tmp/first.md"),
    workDeposited(3, "n1-pacote", "/tmp/second.md"),
  ]);
  assert.equal(folded.work.length, 1);
  assert.equal(folded.work[0].artifact, "/tmp/first.md");
  assert.equal(folded.work[0].closedSeq, 2);
});
