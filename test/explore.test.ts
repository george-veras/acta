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
  surfaceStampOfPage,
  exploreSurfaceStamp,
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

test("subjectOfPayload reads front, after session and deadline", () => {
  assert.equal(subjectOfPayload({ front: "item21-templates-email" }), "item21-templates-email");
  assert.equal(subjectOfPayload({ session: "alpha", front: "other" }), "alpha");
  assert.equal(subjectOfPayload({ deadline: "d1", front: "other" }), "d1");
});

test("a landing accumulates under its front in the landings slice", () => {
  const log: LogRecord[] = [
    record(
      1,
      "landed",
      "coordinator",
      { front: "item21-templates-email", pr: "350", merge: "7f1c3dd" },
      "landings",
    ),
  ];
  const points = foldExplorer(log);
  const landings = points[1].slices.landings;
  assert.equal(landings.entries, 1);
  assert.equal(landings.lastSeat, "coordinator");
  assert.equal(landings.lastTransition, "landed");
  const subject = landings.subjects["item21-templates-email"];
  assert.ok(subject, "the landing stands under its front, not in the loose bucket");
  assert.equal(subject.fields.pr, "350");
  assert.equal(subject.fields.merge, "7f1c3dd");
  assert.equal(subject.seat, "coordinator");
  assert.equal(subject.transition, "landed");
  assert.deepEqual(landings.loose, {});
  const tree = publicTree(points[1]);
  const slices = tree.slices as Record<string, { subjects: Record<string, Record<string, unknown>> }>;
  assert.equal(slices.landings.subjects["item21-templates-email"].merge, "7f1c3dd");
});

test("the live page carries the feed: newest first, pollable data, the follow rule", () => {
  const page = renderExploreHtml("/tmp/operation.jsonl", LOG, { live: true });
  // The records ride a second time in an element the poller
  // can re-read out of a fetched page.
  assert.ok(page.includes('<script type="application/json" id="acta-data">'));
  // The entry list is built newest first: the build walks
  // the records in reverse, so the freshest entry's button is
  // the first one in the list and the older ones roll down.
  assert.ok(page.includes("for (let index = records.length - 1; index >= 0; index -= 1)"));
  assert.ok(page.includes("function buildEntries()"));
  // Selection reads the fold point off the button's data,
  // never off its place in the list.
  assert.ok(page.includes("button.dataset.point = String(index + 1)"));
  assert.ok(page.includes("Number(button.dataset.point) === selected"));
  // The one cadence and the follow threshold are in the page.
  assert.ok(page.includes("const LIVE_HEARTBEAT_MS = 5000"));
  assert.ok(page.includes("setInterval(tick, LIVE_HEARTBEAT_MS)"));
  assert.ok(page.includes("const FOLLOW_TOP_PX = 4"));
  assert.ok(page.includes("entriesEl.scrollTop <= FOLLOW_TOP_PX"));
  assert.ok(page.includes('id="live-line"'));
  assert.ok(page.includes("live: connecting, page served"));
  // The records are mutable in the live form: a poll replaces them.
  assert.ok(page.includes("let records = DATA.records"));
});

test("the static page carries none of the live machinery and keeps log order", () => {
  const page = renderExploreHtml("/tmp/operation.jsonl", LOG);
  assert.ok(!page.includes("acta-data"));
  assert.ok(!page.includes("POLL_MS"));
  assert.ok(!page.includes("startLiveClock"));
  assert.ok(!page.includes("live: polling"));
  assert.ok(!page.includes("dataset.point"));
  assert.ok(!page.includes("buildEntries"));
  assert.ok(page.includes("const records = DATA.records"));
  // Log order: the first entry's record precedes the last one's.
  assert.ok(page.indexOf('"seq":1') < page.indexOf('"seq":4'));
});

test("the rendered page's inline fold knows the front field too", () => {
  const page = renderExploreHtml("/tmp/operation.jsonl", [
    record(
      1,
      "landed",
      "coordinator",
      { front: "item21-templates-email", pr: "350", merge: "7f1c3dd" },
      "landings",
    ),
  ]);
  // The page folds in the browser: its inline subjectOf must
  // carry the same front rule as the TypeScript fold, or the
  // two folds would part on a landing record.
  assert.ok(page.includes('typeof record.front === "string"'));
  assert.ok(page.includes("item21-templates-email"));
});

test("subjectOfPayload reads task, after deadline and before front", () => {
  assert.equal(subjectOfPayload({ task: "n1-pacote", front: "correcao-n1" }), "n1-pacote");
  assert.equal(subjectOfPayload({ deadline: "d1", task: "t1", front: "f1" }), "d1");
  assert.equal(subjectOfPayload({ session: "s1", task: "t1" }), "s1");
});

test("a work record accumulates under its task in the work slice, its front in the fields", () => {
  const log: LogRecord[] = [
    record(
      1,
      "workDeclared",
      "coordinator",
      { task: "n1-pacote", worker: "agent-n1", class: "agent", front: "correcao-n1" },
      "work",
    ),
    record(2, "workDeposited", "coordinator", { task: "n1-pacote", artifact: "/tmp/v1-fecho.md" }, "work"),
  ];
  const points = foldExplorer(log);
  const work = points[2].slices.work;
  assert.equal(work.entries, 2);
  assert.equal(work.lastSeat, "coordinator");
  const subject = work.subjects["n1-pacote"];
  assert.ok(subject, "the work stands under its task, not in the loose bucket");
  assert.equal(subject.fields.front, "correcao-n1");
  assert.equal(subject.fields.artifact, "/tmp/v1-fecho.md");
  assert.equal(subject.writes, 2);
  assert.deepEqual(work.loose, {});
});

test("the rendered page's inline fold knows the task field too", () => {
  const page = renderExploreHtml("/tmp/operation.jsonl", [
    record(
      1,
      "workDeclared",
      "coordinator",
      { task: "n1-pacote", worker: "agent-n1", class: "agent", front: "correcao-n1" },
      "work",
    ),
  ]);
  assert.ok(page.includes('typeof record.task === "string"'));
  assert.ok(page.includes("n1-pacote"));
});

const WORK_LOG: LogRecord[] = [
  record(
    1,
    "workDeclared",
    "coordinator",
    { task: "contract-build", worker: "deco-agent", class: "agent", front: "acta-agora-ao-vivo" },
    "work",
  ),
  record(
    2,
    "workDeposited",
    "coordinator",
    { task: "contract-build", artifact: "/tmp/build" },
    "work",
  ),
  record(3, "deposit", "launcher", { session: "alpha", report: "/tmp/a.md", head: "aaa" }),
];

test("the fold names the actor: declared by the worker, inherited by the subject's later records", () => {
  const points = foldExplorer(WORK_LOG);
  const atDeposit = publicTree(points[2]) as {
    slices: { work: { subjects: Record<string, Record<string, unknown>> } };
  };
  assert.equal(atDeposit.slices.work.subjects["contract-build"]._actor, "deco-agent");
  const full = publicTree(points[3]) as {
    slices: { sessions: { subjects: Record<string, Record<string, unknown>> } };
  };
  assert.equal(full.slices.sessions.subjects.alpha._actor, undefined);
});

test("the page's entry lines carry the actor beside the seat, in both forms", () => {
  for (const live of [false, true]) {
    const page = renderExploreHtml("/tmp/operation.jsonl", WORK_LOG, { live });
    assert.ok(page.includes("function actorFor(record)"), `actorFor missing (live=${live})`);
    assert.ok(page.includes('class="actor"'), `actor span missing (live=${live})`);
    assert.ok(page.includes("#entries .actor"), `actor style missing (live=${live})`);
  }
});

test("the surface stamp rides every page and moves with the code only, never with the data", () => {
  const stampOf = (page: string): string => {
    const match = /name="acta-surface" content="([0-9a-f]+)"/.exec(page);
    assert.ok(match, "the page carries no acta-surface stamp");
    return match[1];
  };
  const small = renderExploreHtml("/tmp/a.jsonl", WORK_LOG);
  const bigger = renderExploreHtml("/tmp/other.jsonl", [...WORK_LOG, ...WORK_LOG]);
  assert.equal(stampOf(small), stampOf(bigger));
  const liveSmall = renderExploreHtml("/tmp/a.jsonl", WORK_LOG, { live: true });
  const liveBigger = renderExploreHtml("/tmp/other.jsonl", [...WORK_LOG, ...WORK_LOG], { live: true });
  assert.equal(stampOf(liveSmall), stampOf(liveBigger));
  assert.notEqual(stampOf(liveSmall), stampOf(small));
  assert.notEqual(
    surfaceStampOfPage("<script>let a = 1;</script>", "DATA", "LOG", 1),
    surfaceStampOfPage("<script>let a = 2;</script>", "DATA", "LOG", 1),
  );
});

test("the live page reloads itself when its code is stale, restoring the reader's point", () => {
  const page = renderExploreHtml("/tmp/operation.jsonl", WORK_LOG, { live: true });
  assert.ok(page.includes("surfacePending"), "the poller carries no surface watch");
  assert.ok(page.includes('meta[name="acta-surface"]'), "the poller never reads the stamp");
  assert.ok(page.includes('"point-" + selected'), "the reload does not preserve the point");
  assert.ok(page.includes("#point-"), "the point is never restored after the reload");
});

test("the live page streams: it opens the events stream and keeps the poll as the floor under it", () => {
  const page = renderExploreHtml("/tmp/operation.jsonl", WORK_LOG, { live: true });
  assert.ok(page.includes('new EventSource(hooks.eventsPath || "/events")'), "the page never opens the stream");
  assert.ok(!page.includes("shape=signal"), "a page that renders the records asked for the signal alone");
  assert.ok(page.includes("function acceptFresh(fresh)"), "the page has no shared fold acceptance");
  assert.ok(page.includes("function startLiveClock(hooks)"), "the shared live clock is missing");
  assert.ok(page.includes("envelope.records"), "the page ignores the records the envelope carries");
  assert.ok(page.includes("setInterval(tick, LIVE_HEARTBEAT_MS)"), "the poll floor does not run on the cadence");
});

test("the surface stamp helper reads the same stamp a live page carries", () => {
  const page = renderExploreHtml("/tmp/operation.jsonl", WORK_LOG, { live: true });
  const match = /name="acta-surface" content="([0-9a-f]+)"/.exec(page);
  assert.ok(match);
  assert.equal(exploreSurfaceStamp("/tmp/operation.jsonl"), match[1]);
});
