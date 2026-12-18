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
  historyFacets,
  historyHtml,
  historyMatches,
  historyRows,
  historySummaryHtml,
  openBlockHtml,
  readDecisionsArchive,
  recentBlockHtml,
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
    { records: [], heading: "Awaiting you (0)", open: 0 },
    { records: [LOG[0]], heading: "Awaiting you (1)", open: 1 },
    { records: LOG, heading: "Awaiting you (2)", open: 2 },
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
  assert.equal(awaitingHeading(answered.open), "Awaiting you (1)");
  assert.deepEqual(answered.open.map((d) => d.decision), ["newer"]);
  const html = renderDecisionsHtml("/tmp/operation.jsonl", LOG, {});
  assert.ok(
    html.includes(
      'document.getElementById("dp-awaiting-title").textContent = awaitingHeading(board.open);',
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
  // First paint carries the whole history and the controls.
  assert.match(html, /A decision the import missed\?/);
  assert.match(html, /id="dp-q"/);
  assert.match(html, /All areas/);
  assert.match(html, /2 of 2 answered decisions shown/);
});
