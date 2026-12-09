import { test } from "node:test";
import assert from "node:assert/strict";
import type { LogRecord } from "../src/log.ts";
import {
  applyRecord,
  diffTrees,
  emptyExploredState,
  foldExplorer,
  publicTree,
  renderExploreHtml,
  subjectOfPayload,
} from "../src/explore.ts";

// The store explorer: a prefix fold of a log alone. The
// fixtures are small logs in the record shape of SPEC.md and
// the payloads of the S5 launcher flow.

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

const LOG: LogRecord[] = [
  record(1, "deposit", "launcher", { session: "alpha", report: "/tmp/a.md", head: "aaa" }),
  record(2, "verified", "verifier", { session: "alpha" }),
  record(3, "deposit", "launcher", { session: "beta", report: "/tmp/b.md", head: "bbb" }),
  record(4, "note", "coordinator", { text: "shelf checked" }, "board"),
];

test("subjectOfPayload reads session, then deadline, then nothing", () => {
  assert.equal(subjectOfPayload({ session: "alpha" }), "alpha");
  assert.equal(subjectOfPayload({ deadline: "d1" }), "d1");
  assert.equal(subjectOfPayload({ text: "loose" }), null);
  assert.equal(subjectOfPayload("not an object"), null);
});

test("the fold visits every point: point 0 empty, point N after entry N", () => {
  const points = foldExplorer(LOG);
  assert.equal(points.length, LOG.length + 1);
  assert.deepEqual(points[0], emptyExploredState());
  assert.equal(points[4].version, 4);
  const sessions = points[4].slices.sessions;
  assert.equal(sessions.entries, 3);
  assert.equal(sessions.lastSeat, "launcher");
  assert.equal(sessions.lastVersion, 3);
});

test("a subject accumulates its payloads, later fields overwriting", () => {
  const points = foldExplorer(LOG);
  const alpha = points[2].slices.sessions.subjects.alpha;
  assert.equal(alpha.fields.report, "/tmp/a.md");
  assert.equal(alpha.fields.head, "aaa");
  assert.equal(alpha.writes, 2);
  assert.equal(alpha.seat, "verifier");
  assert.equal(alpha.transition, "verified");
  assert.equal(alpha.version, 2);
});

test("a subject-less payload accumulates at the slice level, as loose", () => {
  const points = foldExplorer(LOG);
  assert.deepEqual(points[4].slices.board.loose, { text: "shelf checked" });
  assert.deepEqual(Object.keys(points[4].slices.board.subjects), []);
});

test("applyRecord does not mutate the state it was given", () => {
  const before = foldExplorer(LOG)[1];
  const frozen = JSON.stringify(before);
  applyRecord(before, LOG[1]);
  assert.equal(JSON.stringify(before), frozen);
});

test("the diff between two points names the leaves the entry changed", () => {
  const points = foldExplorer(LOG);
  const diff = diffTrees(publicTree(points[0]), publicTree(points[1]));
  const added = diff.filter((leaf) => leaf.kind === "added").map((leaf) => leaf.path);
  assert.ok(added.includes(".slices.sessions.subjects.alpha.head"));
  assert.ok(added.includes(".slices.sessions.subjects.alpha._seat"));
  const step = diffTrees(publicTree(points[1]), publicTree(points[2]));
  const changed = step.filter((leaf) => leaf.kind === "changed");
  assert.ok(
    changed.some(
      (leaf) =>
        leaf.path === ".slices.sessions.subjects.alpha._transition" &&
        leaf.before === "deposit" &&
        leaf.after === "verified",
    ),
  );
  assert.ok(
    changed.some(
      (leaf) => leaf.path === ".slices.sessions.subjects.alpha._writes" && leaf.after === 2,
    ),
  );
});

test("the rendered page embeds the records and carries its fold", () => {
  const page = renderExploreHtml("/tmp/operation.jsonl", LOG);
  assert.ok(page.includes("acta explore"));
  assert.ok(page.includes("alpha"));
  assert.ok(page.includes("SNAP_EVERY = 32"));
  assert.ok(page.includes("foldAt"));
  assert.ok(!page.includes("http://") && !page.includes("https://"));
});
