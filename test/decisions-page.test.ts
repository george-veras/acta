import { test } from "node:test";
import assert from "node:assert/strict";
import type { LogRecord } from "../src/log.ts";
import {
  BOARD_SCRIPT,
  ageOf,
  decisionBoard,
  openBlockHtml,
  recentBlockHtml,
  renderDecisionsHtml,
} from "../src/decisions-page.ts";

// The decisions page: what awaits the owner first, whole, and
// the recent answers below it, from the records alone.

function record(seq: number, transition: string, payload: unknown, at?: string): LogRecord {
  return {
    seq,
    version: seq,
    at: at ?? `2026-12-18T1${seq}:00:00.000Z`,
    seat: "coordinator",
    transition,
    slice: "decisions",
    payload,
    baseVersion: seq - 1,
  };
}

const LOG: LogRecord[] = [
  record(1, "decisionDeclared", {
    decision: "older",
    question: "The older question, whole?",
    detail: "The premise, named in full.",
    options: [
      { id: "yes", label: "Yes, do it" },
      { id: "no", label: "Not now" },
    ],
    suggested: "yes",
  }, "2026-12-18T10:00:00.000Z"),
  record(2, "decisionDeclared", {
    decision: "answered-one",
    question: "The one already answered?",
    options: [{ id: "a", label: "Option A" }, { id: "b", label: "Option B" }],
    suggested: "a",
  }, "2026-12-18T11:00:00.000Z"),
  record(3, "decisionDeclared", {
    decision: "newer",
    question: "The newer question?",
    options: [{ id: "x", label: "Option X" }],
  }, "2026-12-18T12:00:00.000Z"),
  record(4, "decisionAnswered", {
    decision: "answered-one",
    option: "b",
    answeredAt: "2026-12-18T12:15:00-07:00",
    evidence: { source: "chat do Mandato", at: "2026-12-18T12:15:00-07:00", words: "Option B, as tapped" },
  }),
  record(5, "decisionExecuted", { decision: "answered-one" }),
];

test("the board puts the oldest open decision first and keeps answers below", () => {
  const board = decisionBoard(LOG);
  assert.deepEqual(board.open.map((d) => d.decision), ["older", "newer"]);
  assert.equal(board.open[0].detail, "The premise, named in full.");
  assert.equal(board.recent.length, 1);
  assert.equal(board.recent[0].label, "Option B, as tapped");
  assert.equal(board.recent[0].outcome, "executed");
  assert.equal(board.recent[0].question, "The one already answered?");
});

test("the open block carries the whole question, detail, age, slug, seq and suggestion", () => {
  const now = Date.parse("2026-12-18T13:30:00.000Z");
  const html = openBlockHtml(decisionBoard(LOG).open, "/agora/answer", now);
  assert.match(html, /The older question, whole\?/);
  assert.match(html, /The premise, named in full\./);
  assert.match(html, /3h 30min old/);
  assert.match(html, /older · seq 1/);
  assert.match(html, /data-dp-answer="1" data-decision="older" data-option="yes"/);
  assert.match(html, /dp-suggested/);
  assert.doesNotMatch(html, /answered-one/);
});

test("without the endpoint the page offers no button", () => {
  const html = openBlockHtml(decisionBoard(LOG).open, null, Date.now());
  assert.doesNotMatch(html, /<button/);
  assert.match(html, /Yes, do it/);
});

test("the empty state is a sentence, not a blank", () => {
  assert.match(openBlockHtml([], "/agora/answer", Date.now()), /Nothing awaits you/);
  assert.match(recentBlockHtml([]), /No answer stands/);
});

test("ages read in the unit a reader acts on", () => {
  const now = Date.parse("2026-12-18T13:30:00.000Z");
  assert.equal(ageOf("2026-12-18T13:29:30.000Z", now), "just now");
  assert.equal(ageOf("2026-12-18T13:00:00.000Z", now), "30 min old");
  assert.equal(ageOf("2026-12-16T13:30:00.000Z", now), "2 days 0h old");
});

test("the embedded script mirrors the typed derivation", () => {
  const mirror = new Function(
    `${BOARD_SCRIPT}; return { decisionBoard, openBlockHtml, recentBlockHtml, ageOf };`,
  )() as {
    decisionBoard: typeof decisionBoard;
    openBlockHtml: typeof openBlockHtml;
    recentBlockHtml: typeof recentBlockHtml;
    ageOf: typeof ageOf;
  };
  const now = Date.parse("2026-12-18T13:30:00.000Z");
  assert.deepEqual(mirror.decisionBoard(LOG), decisionBoard(LOG));
  assert.equal(
    mirror.openBlockHtml(decisionBoard(LOG).open, "/agora/answer", now),
    openBlockHtml(decisionBoard(LOG).open, "/agora/answer", now),
  );
  assert.equal(
    mirror.recentBlockHtml(decisionBoard(LOG).recent),
    recentBlockHtml(decisionBoard(LOG).recent),
  );
});

test("the page renders its first paint on the server, read-only", () => {
  const html = renderDecisionsHtml("/tmp/operation.jsonl", LOG, { answerPath: "/agora/answer" });
  assert.match(html, /Awaiting you/);
  assert.match(html, /Recently answered/);
  assert.match(html, /The older question, whole\?/);
  assert.match(html, /Option B, as tapped/);
  assert.match(html, /name="viewport"/);
});
