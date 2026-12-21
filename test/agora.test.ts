import { test } from "node:test";
import assert from "node:assert/strict";
import type { LogRecord } from "../src/log.ts";
import { agoraBoard } from "../src/agora.ts";
import { renderAgoraHtml } from "../src/agora-page.ts";

// The Agora board: the fold read as what stands open, what
// landed and what verified, with the acts each front carries.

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
    at: `2026-12-09T21:0${seq}:00.000Z`,
    seat,
    transition,
    slice,
    payload,
    baseVersion: seq - 1,
  };
}

const LOG: LogRecord[] = [
  record(1, "deposit", "launcher", { session: "alpha", head: "aaa" }),
  record(2, "verified", "verifier", { session: "alpha" }),
  record(3, "depositMissed", "watcher", { session: "beta" }, "missed"),
  record(4, "landed", "coordinator", { front: "front-a", pr: 7 }, "landings"),
  record(
    5,
    "workDeclared",
    "coordinator",
    { task: "build-x", worker: "deco", class: "coordinator", front: "front-a" },
    "work",
  ),
  record(
    6,
    "actRecorded",
    "coordinator",
    {
      kind: "checkpoint",
      front: "front-a",
      artifact: "state:log",
      actor: "deco",
      detail: "Checkpoint estado-lido: the fold was read.",
    },
    "work",
  ),
  record(7, "workDeposited", "coordinator", { task: "build-x", artifact: "/tmp/x" }, "work"),
  record(
    8,
    "workDeclared",
    "coordinator",
    { task: "build-y", worker: "executor-de-mesa", class: "agent", front: "front-a" },
    "work",
  ),
];

test("the board derives sessions, tasks and fronts from the fold alone", () => {
  const board = agoraBoard(LOG);
  assert.equal(board.entries, 8);
  const alpha = board.sessions.find((s) => s.name === "alpha");
  assert.equal(alpha?.status, "verified");
  const beta = board.sessions.find((s) => s.name === "beta");
  assert.equal(beta?.status, "missed");
  const x = board.tasks.find((t) => t.name === "build-x");
  assert.equal(x?.status, "deposited");
  assert.equal(x?.worker, "deco");
  const y = board.tasks.find((t) => t.name === "build-y");
  assert.equal(y?.status, "open");
  const front = board.fronts.find((f) => f.name === "front-a");
  assert.equal(front?.landedPr, 7);
  assert.deepEqual(front?.checkpoints, ["estado-lido"]);
  assert.equal(front?.acts.length, 1);
  assert.equal(front?.acts[0].actor, "deco");
});

test("the page carries the board sections and the stream wiring", () => {
  const page = renderAgoraHtml("/tmp/operation.jsonl", LOG);
  for (const id of ["agora-now", "agora-tasks", "agora-fronts", "agora-sessions", "agora-feed"]) {
    assert.ok(page.includes(`id="${id}"`), `section ${id} missing`);
  }
  assert.ok(page.includes('new EventSource(hooks.eventsPath || "/events")'), "the page never opens the stream");
  assert.ok(!page.includes("shape=signal"), "a page that renders the records asked for the signal alone");
  assert.ok(page.includes("function board(records)"), "the page carries no board derivation");
});
