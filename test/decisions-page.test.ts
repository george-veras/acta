import { test } from "node:test";
import assert from "node:assert/strict";
import type { LogRecord } from "../src/log.ts";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BOARD_SCRIPT,
  ageOf,
  awaitingHeading,
  decisionBoard,
  decisionsHistoryData,
  decisionsHistoryStamp,
  historyFacets,
  historyHtml,
  historyMatches,
  historyRows,
  historySummaryHtml,
  awaitingSummary,
  openBlockHtml,
  waitsBlockHtml,
  readDecisionsArchive,
  recentBlockHtml,
  renderDecisionsHistoryHtml,
  renderDecisionsHtml,
  type DecisionsArchive,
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
    `${BOARD_SCRIPT}; return { decisionBoard, openBlockHtml, recentBlockHtml, ageOf, awaitingHeading };`,
  )() as {
    decisionBoard: typeof decisionBoard;
    openBlockHtml: typeof openBlockHtml;
    recentBlockHtml: typeof recentBlockHtml;
    ageOf: typeof ageOf;
    awaitingHeading: typeof awaitingHeading;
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
  assert.equal(
    mirror.awaitingHeading(decisionBoard(LOG).open),
    awaitingHeading(decisionBoard(LOG).open),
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

test("the awaiting heading counts the same open list the section renders", () => {
  // Zero, one and several, each heading confronted with the
  // cards painted under it. The answered decision in LOG never
  // counts, because the number is the open list's own length
  // and not a second fold that could drift from it.
  const cards = (html: string) =>
    html
      .slice(html.indexOf('<div id="dp-open">'), html.indexOf("Recently answered"))
      .split('data-state="open"').length - 1;
  const cases: { records: LogRecord[]; heading: string; open: number }[] = [
    { records: [], heading: "Awaiting you (0 decisions · 0 waits in your name)", open: 0 },
    { records: [LOG[0]], heading: "Awaiting you (1 decision · 0 waits in your name)", open: 1 },
    { records: LOG, heading: "Awaiting you (2 decisions · 0 waits in your name)", open: 2 },
  ];
  for (const { records, heading, open } of cases) {
    const board = decisionBoard(records);
    assert.equal(board.open.length, open);
    assert.equal(awaitingHeading(board.open), heading);
    const html = renderDecisionsHtml("/tmp/operation.jsonl", records, {
      answerPath: "/agora/answer",
    });
    assert.ok(html.includes(`<h2 id="dp-awaiting-title">${heading}</h2>`), heading);
    assert.equal(cards(html), open, heading);
  }
  // An answer arriving in the live records drops the count with
  // the card, and the embedded render writes the heading from
  // the same board it paints the cards from, so the page never
  // needs a reload for the number to follow the list.
  const answered = decisionBoard([
    ...LOG,
    record(6, "decisionAnswered", { decision: "older", option: "yes" }),
  ]);
  assert.equal(awaitingHeading(answered.open), "Awaiting you (1 decision · 0 waits in your name)");
  assert.deepEqual(answered.open.map((d) => d.decision), ["newer"]);
  const html = renderDecisionsHtml("/tmp/operation.jsonl", LOG, {});
  assert.ok(
    html.includes(
      'document.getElementById("dp-awaiting-title").textContent = awaitingHeading(board.open, board.waits);',
    ),
  );
  assert.ok(
    html.includes('document.getElementById("dp-open").innerHTML = openBlockHtml(board.open,'),
  );
});

// The complete history: every answered decision below the queue,
// the frozen archive carrying only what an import left behind.

const ARCHIVE: DecisionsArchive = {
  path: "/tmp/decisions-archive.json",
  status: "ok",
  reason: null,
  frozenAt: "2026-12-13T00:15:13Z",
  sourceFile: "painel-arquivo-2026-12-12.json",
  sourceSha256: "f3ad28d4379c5bf0affe87dabd5359771b4cbff0ad6328898830e7345fd0dc7b",
  sourceDescription: "the old panel, read whole",
  note: "Frozen complement, never written by the serve.",
  earlierHistory: {
    asOf: "2026-12-18",
    label: "Company decision map",
    where: "company-decision-map.md, mirrored in Notion",
    note: "A distilled timeline from May 2026.",
  },
  decisions: [
    {
      slug: "answered-one",
      title: "The one already answered?",
      context: "O contexto inteiro da decisão, com acento.",
      area: "Operação do time",
      waitingSince: "2026-11-04T08:15:21.298Z",
      answeredAt: "2026-12-18T12:15:00-07:00",
      chosenOptionId: "b",
      chosenOptionLabel: "Option B",
      linkedFrontId: "frente-x",
      expectativa: "A escolha destrava a frente.",
      desfecho: { fonte: "PR 1 MERGED", lidoEm: "2026-12-09T19:43:03Z" },
      dataRevisao: { data: "2026-12-15", motivo: null },
      options: [
        { id: "a", label: "Option A", suggestion: true },
        { id: "b", label: "Option B", suggestion: false },
      ],
    },
    {
      slug: "never-imported",
      title: "A decision the import missed?",
      context: "Only the archive knows it.",
      area: "Brasil",
      waitingSince: "2026-11-01T00:00:00Z",
      answeredAt: "2026-11-02T00:00:00Z",
      chosenOptionId: "sim",
      chosenOptionLabel: "Sim, seguir",
      options: [{ id: "sim", label: "Sim, seguir", suggestion: true }],
    },
  ],
};

test("the history reconciles log and archive, naming each row's provenance", () => {
  const rows = historyRows(decisionBoard(LOG).answered, ARCHIVE);
  assert.equal(rows.length, 2);
  const imported = rows.find((r) => r.decision === "answered-one")!;
  assert.equal(imported.provenance, "panel");
  assert.equal(imported.area, "Operação do time");
  assert.equal(imported.chosenId, "b");
  // The log decides the question and the choice; the archive
  // only fills what the import left behind.
  assert.equal(imported.question, "The one already answered?");
  const only = rows.find((r) => r.decision === "never-imported")!;
  assert.equal(only.provenance, "archive-only");
  // The original day orders the history, not the import seq.
  assert.equal(rows[0].decision, "answered-one");
  const summary = historySummaryHtml(rows, ARCHIVE);
  assert.match(summary, /2 answered decisions/);
  assert.match(summary, /1 imported from the old panel, 0 born in the log, 1 only in the archive/);
  assert.match(summary, /Frozen complement/);
  assert.match(summary, /Before the cards/);
  assert.match(summary, /company-decision-map\.md/);
});

test("without an archive the history still stands from the log alone", () => {
  const rows = historyRows(decisionBoard(LOG).answered, null);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].provenance, "log");
  assert.match(historySummaryHtml(rows, null), /No frozen archive/);
});

test("search folds accents and the facets carry area and period", () => {
  const rows = historyRows(decisionBoard(LOG).answered, ARCHIVE);
  const imported = rows.find((r) => r.decision === "answered-one")!;
  assert.equal(historyMatches(imported, { text: "decisao acento", area: "", month: "", provenance: "" }), true);
  assert.equal(historyMatches(imported, { text: "inexistente", area: "", month: "", provenance: "" }), false);
  assert.equal(historyMatches(imported, { text: "", area: "Brasil", month: "", provenance: "" }), false);
  assert.equal(historyMatches(imported, { text: "", area: "", month: "2026-12", provenance: "panel" }), true);
  assert.deepEqual(historyFacets(rows).months, ["2026-12", "2026-11"]);
  assert.ok(historyFacets(rows).areas.includes("Brasil"));
});

test("a history row shows the original day, every option and the choice", () => {
  const html = historyHtml(historyRows(decisionBoard(LOG).answered, ARCHIVE));
  assert.match(html, /2026-12-18T12:15:00-07:00/);
  assert.match(html, /imported from the old panel/);
  assert.match(html, /Chosen: <strong>Option B<\/strong>/);
  assert.match(html, /Option A/);
  assert.match(html, /the import, not the day the decision was made/);
  assert.match(html, /Expectation recorded on the panel/);
  assert.match(html, /PR 1 MERGED/);
});

test("the archive reader names missing and refused files", () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-archive-"));
  assert.equal(readDecisionsArchive(join(dir, "nope.json")).status, "missing");
  const bad = join(dir, "bad.json");
  writeFileSync(bad, "{ not json");
  const refused = readDecisionsArchive(bad);
  assert.equal(refused.status, "refused");
  assert.match(refused.reason ?? "", /JSON/);
  const good = join(dir, "decisions-archive.json");
  writeFileSync(good, JSON.stringify({ frozenAt: "2026-12-13T00:15:13Z", decisions: [] }));
  assert.equal(readDecisionsArchive(good).status, "ok");
});

test("the page keeps the queue first and folds the history below it", () => {
  const html = renderDecisionsHtml("/tmp/operation.jsonl", LOG, {
    answerPath: "/agora/answer",
    archive: ARCHIVE,
  });
  assert.ok(html.indexOf("Awaiting you") < html.indexOf("Recently answered"));
  assert.ok(html.indexOf("Recently answered") < html.indexOf("Complete history (2 answered decisions)"));
  assert.match(html, /<details class="dp-history"/);
  assert.doesNotMatch(html, /<details class="dp-history" open/);
  // First paint carries the history's count, summary and
  // controls, and names where the history lives. The rows
  // themselves travel only when the reader opens the section,
  // which is what keeps the queue light; the tests below pin
  // both readings of the rows.
  assert.doesNotMatch(html, /A decision the import missed\?/);
  assert.match(html, /id="dp-q"/);
  assert.match(html, /All areas/);
  assert.match(html, /The 2 answered decisions load when you open this section/);
  assert.match(html, /href="\/decisions\/history"/);
});

test("the queue travels whole and the log behind it does not travel at all", () => {
  const heavy: LogRecord[] = Array.from({ length: 2000 }, (_, i) => ({
    ...record(100 + i, "actRecorded", { note: "x".repeat(400), task: `t-${i}` }),
    slice: "work",
  }));
  const page = renderDecisionsHtml("/tmp/operation.jsonl", LOG, { answerPath: "/agora/answer", archive: ARCHIVE });
  const grown = renderDecisionsHtml("/tmp/operation.jsonl", [...LOG, ...heavy], { answerPath: "/agora/answer", archive: ARCHIVE });
  // Two thousand work records move the entry count and nothing
  // else a reader downloads.
  assert.ok(Math.abs(grown.length - page.length) < 200, `${page.length} grew to ${grown.length}`);
  assert.ok(!grown.includes("x".repeat(100)), "work records ride the decisions page");
  assert.ok(!grown.includes('"records"'), "the log still rides embedded");
  assert.ok(!grown.includes("O contexto inteiro"), "the frozen archive still rides the queue");
  // What awaits the owner is whole in both paints.
  const data = JSON.parse(/id="acta-data">([^<]+)</.exec(grown)![1].replaceAll("\\u003c", "<"));
  assert.equal(data.entries, 2005);
  assert.deepEqual(data.board.open, decisionBoard(LOG).open);
  assert.equal(data.board.recent.length, 1);
  assert.equal(data.board.recent[0].label, "Option B, as tapped");
  assert.ok(!("detail" in data.board.recent[0]) && !("options" in data.board.recent[0]), "the recent block carries history fields");
  assert.equal(data.history.count, 2);
  assert.match(grown, /The premise, named in full\./);
  assert.match(grown, /shape=signal/, "the page still wakes on the full envelope");
});

test("the history data is one form of the rows, and its stamp moves only with a decision", () => {
  const data = decisionsHistoryData(LOG, ARCHIVE);
  assert.equal(data.entries, LOG.length);
  assert.deepEqual(data.answered, decisionBoard(LOG).answered);
  assert.equal(data.archive, ARCHIVE);
  assert.deepEqual(
    historyRows(data.answered, data.archive).map((r) => r.decision),
    ["answered-one", "never-imported"],
  );
  const checkpoint = { ...record(6, "actRecorded", { note: "still working" }), slice: "work" };
  const declared = record(7, "decisionDeclared", { decision: "fresh", question: "New?", options: [] });
  const answered = record(8, "decisionAnswered", { decision: "fresh", option: "a" });
  // A checkpoint and even a new open decision change no history
  // row, so neither may make a page pull the history again.
  assert.equal(decisionsHistoryStamp([...LOG, checkpoint, declared], ARCHIVE), data.stamp);
  assert.notEqual(decisionsHistoryStamp([...LOG, declared, answered], ARCHIVE), data.stamp);
  assert.notEqual(decisionsHistoryStamp(LOG, null), data.stamp);
});

test("the standalone history page carries every row and no script", () => {
  const html = renderDecisionsHistoryHtml("/tmp/operation.jsonl", LOG, { archive: ARCHIVE });
  assert.match(html, /complete history \(2 answered decisions\)/);
  assert.match(html, /A decision the import missed\?/);
  assert.match(html, /O contexto inteiro/);
  assert.match(html, /2 of 2 answered decisions shown/);
  assert.ok(!html.includes("<script"), "the no-scripting reading carries a script");
  assert.match(html, /href="\/decisions"/);
});

// Waits in the owner's name, beside the decisions. Every
// fixture here is invented; no live operation data rides in a
// public test.

function waitRecord(seq: number, transition: string, payload: unknown, at: string): LogRecord {
  return { ...record(seq, transition, payload, at), slice: "waits" };
}

const NOW = Date.parse("2026-12-19T15:25:00.000Z");

function ownerWait(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    wait: "vendor-login",
    kind: "human-bottleneck",
    title: "Sign in to the vendor console",
    owner: "the owner, for the sign-in; the house for the reading after",
    ownerAction: "Sign in once and leave the session alive. No credential passes through this page.",
    unlocks: "The house reads the verdict whole.",
    ifItStands: "The verdict stays unread and nobody knows what it says.",
    readiness: "ready",
    since: "2026-12-18T14:26:36.000Z",
    expiresAt: "2026-12-21T17:00:00.000Z",
    probeAt: "2026-12-21T16:00:00.000Z",
    probe: "the Monday probe, as a safety net",
    ...over,
  };
}

const WAITS: LogRecord[] = [
  waitRecord(10, "waitDeclared", ownerWait(), "2026-12-18T20:00:00.000Z"),
  waitRecord(11, "waitDeclared", ownerWait({
    wait: "mailbox-reconnect", title: "Reconnect the mailbox",
    since: "2026-12-15T00:00:00.000Z", expiresAt: "2026-12-19T20:00:00.000Z",
  }), "2026-12-18T20:01:00.000Z"),
  waitRecord(12, "waitDeclared", ownerWait({
    wait: "store-submission", title: "Record and submit the build", readiness: "house-first",
    since: "2026-12-16T23:46:00.000Z",
  }), "2026-12-18T20:02:00.000Z"),
  waitRecord(13, "waitDeclared", ownerWait({
    wait: "pricing-gates", title: "Pricing package behind its gates", readiness: "gated",
    since: "2026-12-17T06:03:00.000Z",
  }), "2026-12-18T20:03:00.000Z"),
  // The house's own wait: no ownerAction, so it never reaches
  // the owner's page, whatever its kind claims.
  waitRecord(14, "waitDeclared", {
    wait: "house-verification", kind: "human-bottleneck",
    unlock: "a verification run", since: "2026-12-19T00:00:00.000Z",
  }, "2026-12-19T00:00:00.000Z"),
];

test("zero decisions with waits standing never says nothing awaits you", () => {
  const board = decisionBoard(WAITS, NOW);
  assert.equal(board.open.length, 0);
  assert.equal(board.waits.length, 4);
  const html = renderDecisionsHtml("/tmp/operation.jsonl", WAITS, { answerPath: "/agora/answer" });
  // The embedded records may carry the words; the painted page
  // may not. Slice the paint out before judging it.
  const paint = html.slice(0, html.indexOf('<script type="application/json"'));
  assert.doesNotMatch(paint, /Nothing awaits you/);
  assert.match(paint, /Awaiting you \(0 decisions · 4 waits in your name\)/);
  assert.match(paint, /2 of those waits are ready for you now/);
  assert.match(paint, /That is not the whole story: 4 waits below carry your name, 2 of them ready/);
  // The heading counts equal the lists they head.
  assert.equal(paint.split('data-state="wait-open"').length - 1, board.waits.length);
  assert.equal(paint.split('data-state="open"').length - 1, board.open.length);
});

test("nothing awaits you only when both counts are zero", () => {
  assert.match(openBlockHtml([], null, NOW, []), /Nothing awaits you/);
  const board = decisionBoard(WAITS, NOW);
  assert.doesNotMatch(openBlockHtml([], null, NOW, board.waits), /Nothing awaits you/);
});

test("a wait without ownerAction never leaks into the owner's groups", () => {
  const board = decisionBoard(WAITS, NOW);
  assert.ok(!board.waits.some((w) => w.wait === "house-verification"));
  assert.doesNotMatch(waitsBlockHtml(board.waits, board.clearedWaits, NOW), /house-verification/);
});

test("groups stand in order, oldest first, and an empty group leaves no orphan title", () => {
  const board = decisionBoard(WAITS, NOW);
  assert.deepEqual(board.waits.map((w) => w.wait),
    ["mailbox-reconnect", "vendor-login", "store-submission", "pricing-gates"]);
  const html = waitsBlockHtml(board.waits, [], NOW);
  assert.ok(html.indexOf("Needs you now (2)") < html.indexOf("The house goes first (1)"));
  assert.ok(html.indexOf("The house goes first (1)") < html.indexOf("Gated, nothing for you to move (1)"));
  assert.match(html, /4 days 15h old/);
  assert.match(html, /Only you can/);
  assert.match(html, /What it unlocks/);
  assert.match(html, /If it stands/);
  assert.match(html, /the house reads it again: the Monday probe/);
  const onlyReady = waitsBlockHtml(board.waits.filter((w) => w.readiness === "ready"), [], NOW);
  assert.doesNotMatch(onlyReady, /house goes first|Gated/);
});

test("a resolved wait leaves the open list and stands in recently cleared with its fact", () => {
  const records = [...WAITS, waitRecord(20, "waitResolved",
    { wait: "mailbox-reconnect", resolution: "The mailbox opened on a fresh probe." },
    "2026-12-19T14:00:00.000Z")];
  const board = decisionBoard(records, NOW);
  assert.equal(board.waits.length, 3);
  assert.equal(board.clearedWaits.length, 1);
  assert.equal(board.clearedWaits[0].title, "Reconnect the mailbox");
  const html = waitsBlockHtml(board.waits, board.clearedWaits, NOW);
  assert.match(html, /Recently cleared \(1\)/);
  assert.match(html, /The mailbox opened on a fresh probe\./);
  // Past seven days the clearing retires on its own.
  assert.equal(decisionBoard(records, NOW + 8 * 86400000).clearedWaits.length, 0);
});

test("a redisposition of the same slug leaves one open card and no false clearing", () => {
  const records = [
    waitRecord(10, "waitDeclared", ownerWait(), "2026-12-18T20:00:00.000Z"),
    waitRecord(11, "waitResolved",
      { wait: "vendor-login", resolution: "Redisposition to carry the new fields, not a clearing." },
      "2026-12-19T10:00:00.000Z"),
    waitRecord(12, "waitDeclared", ownerWait({ title: "Sign in, fields complete" }),
      "2026-12-19T10:00:30.000Z"),
  ];
  const board = decisionBoard(records, NOW);
  assert.equal(board.waits.length, 1);
  assert.equal(board.clearedWaits.length, 0);
  // The age still runs from the original since.
  assert.equal(board.waits[0].since, "2026-12-18T14:26:36.000Z");
  assert.match(waitsBlockHtml(board.waits, board.clearedWaits, NOW), /1 day 0h old/);
});

test("an expired record names the house's debt; a live one says expiry is not your deadline", () => {
  const records = [waitRecord(10, "waitDeclared",
    ownerWait({ expiresAt: "2026-12-19T10:00:00.000Z" }), "2026-12-18T20:00:00.000Z")];
  const expired = decisionBoard(records, NOW);
  assert.equal(expired.waits.length, 1); // expiry never drops the card
  assert.match(waitsBlockHtml(expired.waits, [], NOW),
    /the house owes a fresh reading\. The wait still stands, and the debt is the house's, not yours/);
  const live = decisionBoard(WAITS, NOW);
  assert.match(waitsBlockHtml(live.waits, [], NOW), /it is not a deadline for you/);
});

test("the waits section carries no button, no form and no writing route", () => {
  const board = decisionBoard([...WAITS,
    waitRecord(20, "waitResolved", { wait: "pricing-gates", resolution: "The gates opened." },
      "2026-12-19T14:00:00.000Z")], NOW);
  const html = waitsBlockHtml(board.waits, board.clearedWaits, NOW);
  assert.doesNotMatch(html, /<button|<form|<input|<select|<a\s|fetch\(|POST|data-dp-answer|\/agora\/answer|action=/i);
});

test("wait text carrying HTML comes out escaped", () => {
  const records = [waitRecord(10, "waitDeclared", ownerWait({
    title: 'A <script>alert("x")</script> title',
    ownerAction: "Do <b>this</b> & that",
  }), "2026-12-18T20:00:00.000Z")];
  const html = waitsBlockHtml(decisionBoard(records, NOW).waits, [], NOW);
  assert.doesNotMatch(html, /<script>|<b>this/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /&lt;b&gt;this&lt;\/b&gt; &amp; that/);
});

test("the mirror returns the same bytes as the typed form for waits too", () => {
  const mirror = new Function(
    `${BOARD_SCRIPT}; return { decisionBoard, openBlockHtml, waitsBlockHtml, awaitingHeading, awaitingSummary };`,
  )() as {
    decisionBoard: typeof decisionBoard;
    openBlockHtml: typeof openBlockHtml;
    waitsBlockHtml: typeof waitsBlockHtml;
    awaitingHeading: typeof awaitingHeading;
    awaitingSummary: typeof awaitingSummary;
  };
  const records = [...LOG, ...WAITS,
    waitRecord(20, "waitResolved", { wait: "mailbox-reconnect", resolution: "Opened." },
      "2026-12-19T14:00:00.000Z")];
  const typed = decisionBoard(records, NOW);
  assert.deepEqual(mirror.decisionBoard(records, NOW), typed);
  assert.equal(mirror.waitsBlockHtml(typed.waits, typed.clearedWaits, NOW),
    waitsBlockHtml(typed.waits, typed.clearedWaits, NOW));
  assert.equal(mirror.openBlockHtml([], null, NOW, typed.waits), openBlockHtml([], null, NOW, typed.waits));
  assert.equal(mirror.awaitingHeading(typed.open, typed.waits), awaitingHeading(typed.open, typed.waits));
  assert.equal(mirror.awaitingSummary(typed.waits), awaitingSummary(typed.waits));
  assert.equal(mirror.waitsBlockHtml([], [], NOW), waitsBlockHtml([], [], NOW));
});
