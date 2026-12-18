import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { LogRecord } from "./log.ts";
import { LIVE_CLOCK_SCRIPT } from "./live-clock.ts";
import { surfaceStampOfPage } from "./explore.ts";

// The decisions page: GET /decisions on the explore serve, the
// one surface whose whole job is the owner's pending choices.
// The Agora page already carries decisions among waits, fronts
// and sessions, and that is exactly how a choice gets lost: on
// 2026-12-18 five decisions stood in the chat at once and the
// owner asked for the old panel back, on this serve, at this
// address. So this page answers one question first, what awaits
// the owner, oldest at the top, each decision with its whole
// question, its declared detail, its age, its slug and seq, and
// its options with the suggestion marked. Below, the recent
// answers, so a choice already made never reads as a choice
// still owed.
//
// Below the recent answers stands the complete history, every
// answered decision the log holds, searchable and filterable,
// folded shut so it never buries the queue. It exists because
// the owner read the new page on 2026-12-18 and asked whether
// the old panel's history had been thrown away: it had not (the
// 2026-12-12 import carried all 366 panel decisions into the
// log, question, options, suggestion, choice and original
// answeredAt exact), but a page showing twenty answers hides a
// history as effectively as losing it.
//
// The import did not carry everything. Context, area,
// waitingSince and the linked front, plus the outcome,
// expectation and review date recorded on a few decisions,
// stayed in the frozen panel archive. The page reads that
// archive as a named complement (decisions-archive.json beside
// the log, the epicos.json convention) rather than rewriting
// the log to pretend those fields arrived with it: the log
// stays the live source for which decisions exist and what was
// chosen, the archive is frozen and dated and the serve never
// writes it, and the page says on its face which is which and
// where each row came from. A decision found only in the
// archive would still stand in the history, named as such, so
// the reconciliation can never silently drop one.
//
// Nothing here is a second source. The board derives from the
// records alone, folded fresh on every request and kept live by
// the shared live clock, and answering writes through the one
// endpoint the site already has (POST /agora/answer,
// src/answer.ts), which commits decisionAnswered through the
// core and witnesses the tap. Without that endpoint mounted the
// page reads only and says so on its face; no dead button ever
// claims an answering path.
//
// The typed derivation below and BOARD_SCRIPT, its mirror as the
// script text the page embeds, must stay in step;
// test/decisions-page.test.ts pins them against each other.

export interface BoardOption {
  id: string;
  label: string;
}

export interface BoardOpen {
  decision: string;
  question: string;
  detail: string;
  options: BoardOption[];
  suggested: string | null;
  declaredAt: string;
  declaredSeq: number;
}

export interface BoardAnswered {
  decision: string;
  question: string;
  detail: string;
  options: BoardOption[];
  suggested: string | null;
  declaredAt: string;
  declaredSeq: number;
  option: string;
  optionLabel: string;
  words: string;
  label: string;
  answeredAt: string;
  answeredSeq: number;
  source: string;
  outcome: string; // awaiting execution, executed, or discharged
}

export interface DecisionBoard {
  open: BoardOpen[];
  recent: BoardAnswered[];
  // Every answered decision in the log, newest answer first by
  // seq; the history re-sorts by the original answeredAt, since
  // an imported decision's seq is its import, not its day.
  answered: BoardAnswered[];
}

// How many answers the page keeps in sight above the history:
// enough that a choice made this week is findable at a glance,
// while the complete history stands folded below.
export const RECENT_ANSWERS = 20;

function asRecord(payload: unknown): Record<string, unknown> | null {
  return typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>)
    : null;
}

function optionsOf(raw: unknown): BoardOption[] {
  if (!Array.isArray(raw)) return [];
  const options: BoardOption[] = [];
  for (const item of raw) {
    const option = asRecord(item);
    if (!option || typeof option.id !== "string" || !option.id) continue;
    options.push({
      id: option.id,
      label: typeof option.label === "string" && option.label ? option.label : option.id,
    });
  }
  return options;
}

export function decisionBoard(records: LogRecord[]): DecisionBoard {
  const open = new Map<string, BoardOpen>();
  const declared = new Map<string, BoardOpen>();
  const answered = new Map<string, BoardAnswered>();
  for (const record of records) {
    if (record.slice !== "decisions") continue;
    const payload = asRecord(record.payload);
    if (!payload || typeof payload.decision !== "string") continue;
    const id = payload.decision;
    if (record.transition === "decisionDeclared") {
      const entry: BoardOpen = {
        decision: id,
        question: typeof payload.question === "string" ? payload.question : "",
        detail: typeof payload.detail === "string" ? payload.detail : "",
        options: optionsOf(payload.options),
        suggested:
          typeof payload.suggested === "string" && payload.suggested ? payload.suggested : null,
        declaredAt: record.at,
        declaredSeq: record.seq,
      };
      open.set(id, entry);
      declared.set(id, entry);
    } else if (record.transition === "decisionAnswered") {
      open.delete(id);
      const declaration = declared.get(id);
      const option = typeof payload.option === "string" ? payload.option : "";
      const evidence = asRecord(payload.evidence);
      const words =
        evidence && typeof evidence.words === "string" && evidence.words ? evidence.words : "";
      const declaredLabel = declaration?.options.find((o) => o.id === option)?.label ?? "";
      answered.set(id, {
        decision: id,
        question: declaration?.question ?? "",
        detail: declaration?.detail ?? "",
        options: declaration?.options ?? [],
        suggested: declaration?.suggested ?? null,
        declaredAt: declaration?.declaredAt ?? "",
        declaredSeq: declaration?.declaredSeq ?? 0,
        option,
        optionLabel: declaredLabel,
        words,
        // The owner's own words when the evidence carries them,
        // the declared label otherwise; never a bare id alone
        // when the log knows better.
        label: words || declaredLabel || option,
        answeredAt: typeof payload.answeredAt === "string" ? payload.answeredAt : record.at,
        answeredSeq: record.seq,
        source: evidence && typeof evidence.source === "string" ? evidence.source : "",
        outcome: "awaiting execution",
      });
    } else if (record.transition === "decisionExecuted" || record.transition === "decisionDischarged") {
      open.delete(id);
      const prior = answered.get(id);
      if (prior) {
        prior.outcome = record.transition === "decisionExecuted" ? "executed" : "discharged";
      }
    }
  }
  const all = [...answered.values()].sort((a, b) => b.answeredSeq - a.answeredSeq);
  return {
    open: [...open.values()].sort(
      (a, b) => a.declaredAt.localeCompare(b.declaredAt) || a.declaredSeq - b.declaredSeq,
    ),
    recent: all.slice(0, RECENT_ANSWERS),
    answered: all,
  };
}

// The age a reader can act on: minutes inside the hour, hours
// inside the day, days past it.
export function ageOf(instant: string, now: number): string {
  const then = Date.parse(instant);
  if (Number.isNaN(then)) return "age unknown";
  const minutes = Math.max(0, Math.floor((now - then) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return minutes + " min old";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + "h " + (minutes % 60) + "min old";
  const days = Math.floor(hours / 24);
  return days + (days === 1 ? " day " : " days ") + (hours % 24) + "h old";
}

// The heading carries how many decisions await the owner, and
// the number is the length of the very list the section renders
// below it, never a second count folded elsewhere. One list,
// one number: a heading that could disagree with its own cards
// would teach the reader to trust neither. The owner asked for
// the count beside the heading on 2026-12-18, minutes after
// answering a queue of five, because the list alone made him
// count cards by eye.
export function awaitingHeading(open: BoardOpen[]): string {
  return "Awaiting you (" + open.length + ")";
}

function esc(text: string): string {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function openBlockHtml(open: BoardOpen[], answerPath: string | null, now: number): string {
  if (!open.length) {
    return '<p class="empty">Nothing awaits you: no decision stands open in the fold.</p>';
  }
  return open
    .map((d) => {
      const choices = !d.options.length
        ? ""
        : answerPath
          ? '<div class="dp-answer">'
            + d.options
              .map(
                (o) =>
                  '<button type="button" class="dp-choice'
                  + (o.id === d.suggested ? " dp-suggested" : "")
                  + '" data-dp-answer="1" data-decision="' + esc(d.decision)
                  + '" data-option="' + esc(o.id) + '" data-label="' + esc(o.label) + '">'
                  + esc(o.label)
                  + (o.id === d.suggested ? ' <span class="dp-tag">suggested</span>' : "")
                  + "</button>",
              )
              .join("")
            + '<span class="dp-status meta"></span></div>'
          : '<ul class="dp-options">'
            + d.options
              .map(
                (o) =>
                  "<li>" + esc(o.label)
                  + (o.id === d.suggested ? ' <span class="dp-tag">suggested</span>' : "")
                  + ' <span class="meta">(' + esc(o.id) + ")</span></li>",
              )
              .join("")
            + "</ul>";
      return '<article class="dp-card" data-decision="' + esc(d.decision) + '" data-state="open">'
        + '<p class="meta"><span class="chip live">open</span> <strong>' + esc(ageOf(d.declaredAt, now)) + "</strong>"
        + " · " + esc(d.decision) + " · seq " + d.declaredSeq
        + " · declared " + esc(d.declaredAt) + "</p>"
        + '<p class="dp-question">' + esc(d.question) + "</p>"
        + (d.detail ? '<p class="dp-detail">' + esc(d.detail) + "</p>" : "")
        + choices + "</article>";
    })
    .join("");
}

export function recentBlockHtml(recent: BoardAnswered[]): string {
  if (!recent.length) return '<p class="empty">No answer stands in the fold yet.</p>';
  return recent
    .map(
      (d) =>
        '<div class="row" data-decision="' + esc(d.decision) + '" data-state="answered">'
        + '<span class="chip ok">answered</span> <strong>' + esc(d.label) + "</strong>"
        + '<div class="meta">' + esc(d.decision) + " · seq " + d.answeredSeq
        + " · answered " + esc(d.answeredAt)
        + (d.source ? " · " + esc(d.source) : "")
        + " · " + esc(d.outcome) + "</div>"
        + (d.question ? '<div class="dp-was">' + esc(d.question) + "</div>" : "")
        + "</div>",
    )
    .join("");
}

// The mirror of the derivation and the two blocks, as the script
// text the page embeds.
export const BOARD_SCRIPT = `
const RECENT_ANSWERS = ${RECENT_ANSWERS};
function dpAsRecord(payload) {
  return typeof payload === "object" && payload !== null ? payload : null;
}
function dpOptionsOf(raw) {
  if (!Array.isArray(raw)) return [];
  const options = [];
  for (const item of raw) {
    const option = dpAsRecord(item);
    if (!option || typeof option.id !== "string" || !option.id) continue;
    options.push({ id: option.id, label: typeof option.label === "string" && option.label ? option.label : option.id });
  }
  return options;
}
function decisionBoard(records) {
  const open = new Map();
  const declared = new Map();
  const answered = new Map();
  for (const record of records) {
    if (record.slice !== "decisions") continue;
    const payload = dpAsRecord(record.payload);
    if (!payload || typeof payload.decision !== "string") continue;
    const id = payload.decision;
    if (record.transition === "decisionDeclared") {
      const entry = {
        decision: id,
        question: typeof payload.question === "string" ? payload.question : "",
        detail: typeof payload.detail === "string" ? payload.detail : "",
        options: dpOptionsOf(payload.options),
        suggested: typeof payload.suggested === "string" && payload.suggested ? payload.suggested : null,
        declaredAt: record.at,
        declaredSeq: record.seq,
      };
      open.set(id, entry);
      declared.set(id, entry);
    } else if (record.transition === "decisionAnswered") {
      open.delete(id);
      const declaration = declared.get(id);
      const option = typeof payload.option === "string" ? payload.option : "";
      const evidence = dpAsRecord(payload.evidence);
      const words = evidence && typeof evidence.words === "string" && evidence.words ? evidence.words : "";
      const found = declaration ? declaration.options.find((o) => o.id === option) : null;
      answered.set(id, {
        decision: id,
        question: declaration ? declaration.question : "",
        detail: declaration ? declaration.detail : "",
        options: declaration ? declaration.options : [],
        suggested: declaration ? declaration.suggested : null,
        declaredAt: declaration ? declaration.declaredAt : "",
        declaredSeq: declaration ? declaration.declaredSeq : 0,
        option,
        optionLabel: found ? found.label : "",
        words,
        label: words || (found ? found.label : "") || option,
        answeredAt: typeof payload.answeredAt === "string" ? payload.answeredAt : record.at,
        answeredSeq: record.seq,
        source: evidence && typeof evidence.source === "string" ? evidence.source : "",
        outcome: "awaiting execution",
      });
    } else if (record.transition === "decisionExecuted" || record.transition === "decisionDischarged") {
      open.delete(id);
      const prior = answered.get(id);
      if (prior) prior.outcome = record.transition === "decisionExecuted" ? "executed" : "discharged";
    }
  }
  const all = [...answered.values()].sort((a, b) => b.answeredSeq - a.answeredSeq);
  return {
    open: [...open.values()].sort((a, b) => a.declaredAt.localeCompare(b.declaredAt) || a.declaredSeq - b.declaredSeq),
    recent: all.slice(0, RECENT_ANSWERS),
    answered: all,
  };
}
function ageOf(instant, now) {
  const then = Date.parse(instant);
  if (Number.isNaN(then)) return "age unknown";
  const minutes = Math.max(0, Math.floor((now - then) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return minutes + " min old";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + "h " + (minutes % 60) + "min old";
  const days = Math.floor(hours / 24);
  return days + (days === 1 ? " day " : " days ") + (hours % 24) + "h old";
}
function awaitingHeading(open) {
  return "Awaiting you (" + open.length + ")";
}
function dpEsc(text) {
  return String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
function openBlockHtml(open, answerPath, now) {
  if (!open.length) return '<p class="empty">Nothing awaits you: no decision stands open in the fold.</p>';
  return open.map((d) => {
    const choices = !d.options.length ? "" : answerPath
      ? '<div class="dp-answer">' + d.options.map((o) =>
          '<button type="button" class="dp-choice' + (o.id === d.suggested ? " dp-suggested" : "")
          + '" data-dp-answer="1" data-decision="' + dpEsc(d.decision)
          + '" data-option="' + dpEsc(o.id) + '" data-label="' + dpEsc(o.label) + '">'
          + dpEsc(o.label) + (o.id === d.suggested ? ' <span class="dp-tag">suggested</span>' : "")
          + "</button>").join("") + '<span class="dp-status meta"></span></div>'
      : '<ul class="dp-options">' + d.options.map((o) =>
          "<li>" + dpEsc(o.label)
          + (o.id === d.suggested ? ' <span class="dp-tag">suggested</span>' : "")
          + ' <span class="meta">(' + dpEsc(o.id) + ")</span></li>").join("") + "</ul>";
    return '<article class="dp-card" data-decision="' + dpEsc(d.decision) + '" data-state="open">'
      + '<p class="meta"><span class="chip live">open</span> <strong>' + dpEsc(ageOf(d.declaredAt, now)) + "</strong>"
      + " \\u00b7 " + dpEsc(d.decision) + " \\u00b7 seq " + d.declaredSeq
      + " \\u00b7 declared " + dpEsc(d.declaredAt) + "</p>"
      + '<p class="dp-question">' + dpEsc(d.question) + "</p>"
      + (d.detail ? '<p class="dp-detail">' + dpEsc(d.detail) + "</p>" : "")
      + choices + "</article>";
  }).join("");
}
function recentBlockHtml(recent) {
  if (!recent.length) return '<p class="empty">No answer stands in the fold yet.</p>';
  return recent.map((d) =>
    '<div class="row" data-decision="' + dpEsc(d.decision) + '" data-state="answered">'
    + '<span class="chip ok">answered</span> <strong>' + dpEsc(d.label) + "</strong>"
    + '<div class="meta">' + dpEsc(d.decision) + " \\u00b7 seq " + d.answeredSeq
    + " \\u00b7 answered " + dpEsc(d.answeredAt)
    + (d.source ? " \\u00b7 " + dpEsc(d.source) : "")
    + " \\u00b7 " + dpEsc(d.outcome) + "</div>"
    + (d.question ? '<div class="dp-was">' + dpEsc(d.question) + "</div>" : "")
    + "</div>").join("");
}
`;

// ----------------------------------------------------------------
// The frozen archive beside the log.
//
// Shape: { kind: "acta-decisions-archive", version: 1, frozenAt,
// sourceFile, sourceSha256, sourceDescription, note,
// earlierHistory: { asOf, label, where, note } | null, decisions }
// where decisions is the old panel's answered list verbatim, each
// entry carrying slug, title, context, area, options,
// chosenOptionId, chosenOptionLabel, answeredAt, waitingSince
// and, where the panel recorded them, linkedFrontId, desfecho,
// expectativa and dataRevisao. The file is written once, by hand,
// from the panel archive it names by sha256; the serve only reads
// it, fresh on every request, and a missing or malformed file
// renders its named state while the log's own history still
// stands.

export interface DecisionsArchive {
  path: string;
  status: "ok" | "missing" | "refused";
  reason: string | null;
  frozenAt: string;
  sourceFile: string;
  sourceSha256: string;
  sourceDescription: string;
  note: string;
  earlierHistory: { asOf: string; label: string; where: string; note: string } | null;
  decisions: unknown[];
}

export const DECISIONS_ARCHIVE_FILE = "decisions-archive.json";

export function decisionsArchivePathOf(logPath: string): string {
  return join(dirname(logPath), DECISIONS_ARCHIVE_FILE);
}

export function readDecisionsArchive(path: string): DecisionsArchive {
  const blank = {
    path,
    frozenAt: "",
    sourceFile: "",
    sourceSha256: "",
    sourceDescription: "",
    note: "",
    earlierHistory: null,
    decisions: [] as unknown[],
  };
  if (!existsSync(path)) return { ...blank, status: "missing", reason: null };
  const refused = (reason: string): DecisionsArchive => ({ ...blank, status: "refused", reason });
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (caught) {
    return refused(
      "the file cannot be read as JSON: " + (caught instanceof Error ? caught.message : String(caught)),
    );
  }
  const bag = asRecord(parsed);
  if (!bag) return refused("the file is not an object");
  if (!Array.isArray(bag.decisions)) return refused("the file carries no decisions list");
  if (typeof bag.frozenAt !== "string" || !bag.frozenAt) {
    return refused("the file names no frozenAt, so its age cannot be read on its face");
  }
  const text = (value: unknown): string => (typeof value === "string" ? value : "");
  const earlier = asRecord(bag.earlierHistory);
  return {
    path,
    status: "ok",
    reason: null,
    frozenAt: bag.frozenAt,
    sourceFile: text(bag.sourceFile),
    sourceSha256: text(bag.sourceSha256),
    sourceDescription: text(bag.sourceDescription),
    note: text(bag.note),
    earlierHistory: earlier
      ? {
          asOf: text(earlier.asOf),
          label: text(earlier.label),
          where: text(earlier.where),
          note: text(earlier.note),
        }
      : null,
    decisions: bag.decisions,
  };
}

// The history derivation and rendering, written once as the script
// text the page embeds; the server compiles and runs the same text
// for the first paint, the epicos-page discipline, so the two
// paints cannot drift. It leans on dpEsc and dpAsRecord from
// BOARD_SCRIPT, which always rides before it.
export const HISTORY_SCRIPT = `
function dpText(value) { return typeof value === "string" ? value : ""; }
function dpFold(text) {
  return String(text || "").normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase();
}
function dpFieldText(value) {
  if (typeof value === "string") return value;
  const bag = dpAsRecord(value);
  if (!bag) return "";
  return Object.keys(bag)
    .filter((k) => bag[k] !== null && bag[k] !== undefined && bag[k] !== "")
    .map((k) => k + ": " + String(bag[k]))
    .join(" \\u00b7 ");
}
function dpHistoryRows(answered, archive) {
  const frozen = new Map();
  const list = archive && archive.status === "ok" && Array.isArray(archive.decisions) ? archive.decisions : [];
  for (const item of list) {
    const entry = dpAsRecord(item);
    if (entry && typeof entry.slug === "string" && entry.slug) frozen.set(entry.slug, entry);
  }
  const rows = [];
  const seen = new Set();
  function finish(row) {
    row.month = /^\\d{4}-\\d{2}/.test(row.answeredAt) ? row.answeredAt.slice(0, 7) : "";
    row.search = dpFold([
      row.decision, row.question, row.context, row.detail, row.area, row.chosenId,
      row.chosenLabel, row.words, row.answeredAt, row.linkedFrontId, row.expectativa,
      row.desfecho, row.options.map((o) => o.id + " " + o.label).join(" "),
    ].join("\\n"));
    rows.push(row);
  }
  function frozenFields(entry) {
    if (!entry) return { context: "", area: "", waitingSince: "", linkedFrontId: "", expectativa: "", desfecho: "", dataRevisao: "" };
    return {
      context: dpText(entry.context),
      area: dpText(entry.area),
      waitingSince: dpText(entry.waitingSince),
      linkedFrontId: dpText(entry.linkedFrontId),
      expectativa: dpText(entry.expectativa),
      desfecho: dpFieldText(entry.desfecho),
      dataRevisao: dpFieldText(entry.dataRevisao),
    };
  }
  for (const d of answered) {
    seen.add(d.decision);
    const entry = frozen.get(d.decision) || null;
    finish(Object.assign(frozenFields(entry), {
      decision: d.decision,
      question: d.question || (entry ? dpText(entry.title) : ""),
      detail: d.detail,
      options: d.options.map((o) => ({ id: o.id, label: o.label, suggested: o.id === d.suggested })),
      chosenId: d.option,
      chosenLabel: d.optionLabel || (entry ? dpText(entry.chosenOptionLabel) : "") || d.option,
      words: d.words,
      answeredAt: d.answeredAt,
      declaredSeq: d.declaredSeq,
      declaredAt: d.declaredAt,
      answeredSeq: d.answeredSeq,
      source: d.source,
      // The fold calls every answer without an execution record
      // awaiting execution, which is true of a log-born decision
      // and not a claim this page may make about an imported one:
      // the panel's executions happened before the log existed.
      outcome: entry && d.outcome === "awaiting execution" ? "" : d.outcome,
      provenance: entry ? "panel" : "log",
      provenanceLabel: entry ? "imported from the old panel" : "born in the log",
    }));
  }
  for (const [slug, entry] of frozen) {
    if (seen.has(slug)) continue;
    const options = (Array.isArray(entry.options) ? entry.options : [])
      .map((item) => dpAsRecord(item))
      .filter((o) => o && typeof o.id === "string" && o.id)
      .map((o) => ({ id: o.id, label: dpText(o.label) || o.id, suggested: o.suggestion === true }));
    finish(Object.assign(frozenFields(entry), {
      decision: slug,
      question: dpText(entry.title),
      detail: "",
      options,
      chosenId: dpText(entry.chosenOptionId),
      chosenLabel: dpText(entry.chosenOptionLabel) || dpText(entry.chosenOptionId),
      words: "",
      answeredAt: dpText(entry.answeredAt),
      declaredSeq: 0,
      declaredAt: "",
      answeredSeq: 0,
      source: "",
      outcome: "",
      provenance: "archive-only",
      provenanceLabel: "only in the frozen archive, not in the log",
    }));
  }
  // The original day decides the order, newest first; an imported
  // decision's seq says when it was imported, never when it was made.
  rows.sort((a, b) => b.answeredAt.localeCompare(a.answeredAt) || b.answeredSeq - a.answeredSeq);
  return rows;
}
function dpHistoryMatches(row, filter) {
  if (filter.area && (filter.area === "__none" ? row.area : row.area !== filter.area)) return false;
  if (filter.month && row.month !== filter.month) return false;
  if (filter.provenance && row.provenance !== filter.provenance) return false;
  const terms = dpFold(filter.text).split(/\\s+/).filter(Boolean);
  return terms.every((term) => row.search.includes(term));
}
function dpHistoryFacets(rows) {
  const areas = [...new Set(rows.map((r) => r.area).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const months = [...new Set(rows.map((r) => r.month).filter(Boolean))].sort().reverse();
  return { areas, months, hasNoArea: rows.some((r) => !r.area) };
}
function dpHistoryRowHtml(d) {
  const meta = [
    d.area || "no area recorded",
    d.decision,
    d.answeredSeq ? "answered seq " + d.answeredSeq : "",
    d.outcome,
    d.source,
  ].filter(Boolean).join(" \\u00b7 ");
  const record = [
    d.context ? '<p class="dp-detail">' + dpEsc(d.context) + "</p>" : "",
    d.detail ? '<p class="dp-detail">' + dpEsc(d.detail) + "</p>" : "",
    d.expectativa ? '<p class="dp-note"><strong>Expectation recorded on the panel:</strong> ' + dpEsc(d.expectativa) + "</p>" : "",
    d.desfecho ? '<p class="dp-note"><strong>Outcome recorded on the panel:</strong> ' + dpEsc(d.desfecho) + "</p>" : "",
    d.dataRevisao ? '<p class="dp-note"><strong>Review date:</strong> ' + dpEsc(d.dataRevisao) + "</p>" : "",
    d.waitingSince ? '<p class="meta">waiting since ' + dpEsc(d.waitingSince) + "</p>" : "",
    d.declaredSeq ? '<p class="meta">declared seq ' + d.declaredSeq + (d.declaredAt ? " at " + dpEsc(d.declaredAt) : "")
      + (d.provenance === "panel" ? " (the import, not the day the decision was made)" : "") + "</p>" : "",
    d.linkedFrontId ? '<p class="meta">linked front: ' + dpEsc(d.linkedFrontId) + "</p>" : "",
  ].join("");
  return '<article class="dp-hist" data-decision="' + dpEsc(d.decision) + '" data-state="history"'
    + ' data-provenance="' + dpEsc(d.provenance) + '" data-area="' + dpEsc(d.area) + '" data-month="' + dpEsc(d.month) + '">'
    + '<p class="meta"><strong>' + dpEsc(d.answeredAt) + '</strong> <span class="chip">' + dpEsc(d.provenanceLabel) + "</span></p>"
    + '<p class="dp-question">' + dpEsc(d.question) + "</p>"
    + '<p class="dp-chosen">Chosen: <strong>' + dpEsc(d.chosenLabel) + "</strong>"
    + ' <span class="meta">(' + dpEsc(d.chosenId) + ")</span>"
    + (d.words && d.words !== d.chosenLabel ? '<br><span class="meta">in your words: ' + dpEsc(d.words) + "</span>" : "")
    + "</p>"
    + (d.options.length
      ? '<ul class="dp-options">' + d.options.map((o) =>
          '<li' + (o.id === d.chosenId ? ' class="dp-was-chosen"' : "") + ">" + dpEsc(o.label)
          + (o.id === d.chosenId ? ' <span class="dp-tag">chosen</span>' : "")
          + (o.suggested ? ' <span class="dp-tag">suggested</span>' : "")
          + ' <span class="meta">(' + dpEsc(o.id) + ")</span></li>").join("") + "</ul>"
      : "")
    + '<p class="meta">' + dpEsc(meta) + "</p>"
    + (record ? "<details><summary>Context and record</summary>" + record + "</details>" : "")
    + "</article>";
}
function dpHistoryHtml(rows) {
  if (!rows.length) return '<p class="empty">No answered decision matches this search.</p>';
  return rows.map(dpHistoryRowHtml).join("");
}
function dpHistorySummaryHtml(rows, archive) {
  const panel = rows.filter((r) => r.provenance === "panel").length;
  const born = rows.filter((r) => r.provenance === "log").length;
  const only = rows.filter((r) => r.provenance === "archive-only").length;
  const discharged = rows.filter((r) => r.outcome === "discharged").length;
  const days = rows.map((r) => r.answeredAt).filter(Boolean).sort();
  let html = "<p>" + rows.length + " answered decisions, "
    + (days.length ? "from " + dpEsc(days[0].slice(0, 10)) + " to " + dpEsc(days[days.length - 1].slice(0, 10)) + ": " : "")
    + panel + " imported from the old panel, " + born + " born in the log"
    + (discharged ? " (" + discharged + " of the log's discharged, kept here so the count reconciles)" : "")
    + ", " + only + " only in the archive. The log above is the live source for which decisions exist and what was chosen.</p>";
  if (!archive || archive.status === "missing") {
    html += '<p class="meta">No frozen archive stands beside the log'
      + (archive && archive.path ? " (" + dpEsc(archive.path) + ")" : "")
      + ", so the context and area an import did not carry cannot be shown here.</p>";
  } else if (archive.status === "refused") {
    html += '<p class="meta">The frozen archive at ' + dpEsc(archive.path) + " was refused: " + dpEsc(archive.reason || "") + "</p>";
  } else {
    html += '<p class="meta">Frozen complement: ' + dpEsc(archive.path) + ", frozen " + dpEsc(archive.frozenAt)
      + (archive.sourceFile ? ", from " + dpEsc(archive.sourceFile) : "")
      + (archive.sourceSha256 ? " (sha256 " + dpEsc(archive.sourceSha256.slice(0, 16)) + "\\u2026)" : "")
      + ". It is never written by this serve; it only carries what the import left behind, and nothing in it enters the log pretending it happened today.</p>";
    if (archive.note) html += '<p class="meta">' + dpEsc(archive.note) + "</p>";
    if (archive.earlierHistory) {
      const e = archive.earlierHistory;
      html += '<p class="meta"><strong>Before the cards:</strong> ' + dpEsc(e.label)
        + (e.asOf ? " (as read " + dpEsc(e.asOf) + ")" : "") + ". " + dpEsc(e.note)
        + "<br>Where it lives: " + dpEsc(e.where) + "</p>";
    }
  }
  return html;
}
`;

export interface HistoryRow {
  decision: string;
  question: string;
  detail: string;
  context: string;
  area: string;
  month: string;
  options: { id: string; label: string; suggested: boolean }[];
  chosenId: string;
  chosenLabel: string;
  words: string;
  answeredAt: string;
  provenance: string;
  provenanceLabel: string;
  outcome: string;
  [key: string]: unknown;
}

interface HistoryForm {
  dpHistoryRows: (answered: BoardAnswered[], archive: DecisionsArchive | null) => HistoryRow[];
  dpHistoryHtml: (rows: HistoryRow[]) => string;
  dpHistorySummaryHtml: (rows: HistoryRow[], archive: DecisionsArchive | null) => string;
  dpHistoryMatches: (
    row: HistoryRow,
    filter: { text: string; area: string; month: string; provenance: string },
  ) => boolean;
  dpHistoryFacets: (rows: HistoryRow[]) => { areas: string[]; months: string[]; hasNoArea: boolean };
}

let compiledHistory: HistoryForm | null = null;
function historyForm(): HistoryForm {
  if (!compiledHistory) {
    compiledHistory = new Function(
      `${BOARD_SCRIPT}\n${HISTORY_SCRIPT}\nreturn { dpHistoryRows, dpHistoryHtml, dpHistorySummaryHtml, dpHistoryMatches, dpHistoryFacets };`,
    )() as HistoryForm;
  }
  return compiledHistory;
}

export function historyRows(
  answered: BoardAnswered[],
  archive: DecisionsArchive | null,
): HistoryRow[] {
  return historyForm().dpHistoryRows(answered, archive);
}

export function historyHtml(rows: HistoryRow[]): string {
  return historyForm().dpHistoryHtml(rows);
}

export function historySummaryHtml(rows: HistoryRow[], archive: DecisionsArchive | null): string {
  return historyForm().dpHistorySummaryHtml(rows, archive);
}

export function historyMatches(
  row: HistoryRow,
  filter: { text: string; area: string; month: string; provenance: string },
): boolean {
  return historyForm().dpHistoryMatches(row, filter);
}

export function historyFacets(rows: HistoryRow[]): { areas: string[]; months: string[]; hasNoArea: boolean } {
  return historyForm().dpHistoryFacets(rows);
}

function optionsHtml(values: string[], extra: string): string {
  return extra + values.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join("");
}


export interface DecisionsPageOptions {
  answerPath?: string | null;
  archive?: DecisionsArchive | null;
}

export function renderDecisionsHtml(
  logPath: string,
  records: LogRecord[],
  options: DecisionsPageOptions = {},
): string {
  const answer = options.answerPath ?? null;
  const archive = options.archive ?? null;
  const data = JSON.stringify({ logPath, records, answer, archive }).replaceAll("<", "\\u003c");
  const script = `${BOARD_SCRIPT}
${HISTORY_SCRIPT}
let dpRows = [];
function dpFilter() {
  return {
    text: document.getElementById("dp-q").value || "",
    area: document.getElementById("dp-area").value || "",
    month: document.getElementById("dp-month").value || "",
    provenance: document.getElementById("dp-prov").value || "",
  };
}
function dpFillSelect(id, values, keep) {
  const el = document.getElementById(id);
  const first = el.options.length ? el.options[0].outerHTML : "";
  const extra = id === "dp-area" && dpHistoryFacets(dpRows).hasNoArea
    ? '<option value="__none">(no area recorded)</option>' : "";
  el.innerHTML = first + extra + values.map((v) => '<option value="' + dpEsc(v) + '">' + dpEsc(v) + "</option>").join("");
  el.value = [...el.options].some((o) => o.value === keep) ? keep : "";
}
function dpApplyFilter() {
  const shown = dpRows.filter((row) => dpHistoryMatches(row, dpFilter()));
  document.getElementById("dp-history-list").innerHTML = dpHistoryHtml(shown);
  document.getElementById("dp-history-count").textContent =
    shown.length + " of " + dpRows.length + " answered decisions shown";
}
function dpRenderHistory(board) {
  const keep = dpFilter();
  dpRows = dpHistoryRows(board.answered, DATA.archive || null);
  const facets = dpHistoryFacets(dpRows);
  dpFillSelect("dp-area", facets.areas, keep.area);
  dpFillSelect("dp-month", facets.months, keep.month);
  document.getElementById("dp-history-summary").innerHTML = dpHistorySummaryHtml(dpRows, DATA.archive || null);
  document.getElementById("dp-history-title").textContent =
    "Complete history (" + dpRows.length + " answered decisions)";
  dpApplyFilter();
}
for (const id of ["dp-q", "dp-area", "dp-month", "dp-prov"]) {
  const el = document.getElementById(id);
  if (el && typeof el.addEventListener === "function") {
    el.addEventListener("input", dpApplyFilter);
    el.addEventListener("change", dpApplyFilter);
  }
}
function render(records) {
  const board = decisionBoard(records);
  document.getElementById("entries-line").textContent =
    records.length + " entries \\u00b7 version " + (records.length ? records[records.length - 1].version : 0)
    + " \\u00b7 " + board.open.length + (board.open.length === 1 ? " decision awaits you" : " decisions await you");
  document.getElementById("dp-awaiting-title").textContent = awaitingHeading(board.open);
  document.getElementById("dp-open").innerHTML = openBlockHtml(board.open, DATA.answer || null, Date.now());
  document.getElementById("dp-recent").innerHTML = recentBlockHtml(board.recent);
  dpRenderHistory(board);
}
document.getElementById("dp-answer-line").textContent = DATA.answer
  ? "Tap an option to answer: the serve writes decisionAnswered to the log through the core, under the coordinator seat, and witnesses the tap. Once written, the answer stands and cannot be changed here."
  : "Answering is not mounted on this serve (it needs --config), so this page reads only and offers no button.";
function dpAnswerClick(event) {
  const button = event.target && event.target.closest ? event.target.closest("button[data-dp-answer]") : null;
  if (!button || !DATA.answer) return;
  const decision = button.getAttribute("data-decision");
  const option = button.getAttribute("data-option");
  const label = button.getAttribute("data-label") || option;
  if (typeof confirm === "function"
    && !confirm("Answer " + decision + " with \\u201c" + label + "\\u201d? Once written to the log, the answer stands.")) return;
  const card = button.closest(".dp-card");
  const status = card ? card.querySelector(".dp-status") : null;
  const buttons = card ? Array.from(card.querySelectorAll("button[data-dp-answer]")) : [button];
  buttons.forEach((b) => { b.disabled = true; });
  if (status) status.textContent = "writing the answer to the log\\u2026";
  fetch(DATA.answer, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ decision, option }),
  })
    .then((response) => response.json().catch(() => ({
      ok: false, refusal: "bad-response", reason: "the serve answered " + response.status + " with no JSON body",
    })))
    .then((result) => {
      if (result.ok) {
        // The server already re-read the log after the write; a
        // fresh page is the same honesty here, folded anew.
        if (status) status.textContent = "answered at seq " + result.seq + ", reloading the fold\\u2026";
        location.reload();
        return;
      }
      buttons.forEach((b) => { b.disabled = false; });
      if (status) status.textContent = "refused (" + result.refusal + "): " + result.reason;
    })
    .catch((error) => {
      buttons.forEach((b) => { b.disabled = false; });
      if (status) status.textContent = "the answer did not reach the serve: " + (error && error.message ? error.message : String(error));
    });
}
if (typeof document.addEventListener === "function") document.addEventListener("click", dpAnswerClick);
let records = DATA.records;
render(records);
${LIVE_CLOCK_SCRIPT}startLiveClock({
  currentRecords: () => records,
  accept: (fresh) => { records = fresh; render(records); },
  atTop: () => window.scrollY <= 4,
  beforeReload: () => {},
});
`;
  const raw = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>acta decisions: ${esc(logPath)}</title>
<style>
  body { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
         margin: 1.5rem auto; max-width: 52rem; padding: 0 1rem; color: #1a1a1a;
         background: #fdfdfc; line-height: 1.5; }
  h1 { font-size: 1.25rem; font-weight: 600; }
  h2 { font-size: 1rem; font-weight: 600; margin: 0 0 0.5rem; }
  .meta { color: #555; font-size: 0.85rem; }
  .panel { border: 1px solid #d8d8d2; padding: 0.8rem 1rem; margin-bottom: 1rem; }
  .row { padding: 0.5rem 0; border-bottom: 1px solid #eeeee8; font-size: 0.88rem; }
  .row:last-child { border-bottom: none; }
  .chip { display: inline-block; border: 1px solid #bdbdb2; padding: 0 0.4rem;
          font-size: 0.75rem; background: #f6f6f0; }
  .chip.ok { background: #e4f0e2; }
  .chip.live { background: #fdf3d8; }
  .empty { color: #555; }
  .dp-card { border: 1px solid #d8d8d2; border-left: 4px solid #8a7a2a;
             padding: 0.8rem 1rem; margin-bottom: 1rem; background: #fff; }
  .dp-card .meta { margin: 0 0 0.4rem; overflow-wrap: anywhere; }
  .dp-question { font-size: 1.02rem; font-weight: 600; margin: 0 0 0.5rem; }
  .dp-detail { color: #333; font-size: 0.9rem; white-space: pre-wrap; margin: 0 0 0.7rem; }
  .dp-answer { display: flex; flex-direction: column; gap: 0.5rem; }
  .dp-choice { font: inherit; font-size: 0.95rem; text-align: left; width: 100%;
               padding: 0.7rem 0.9rem; border: 1px solid #bdbdb2; background: #fff;
               cursor: pointer; min-height: 2.8rem; }
  .dp-choice:hover { background: #f6f6f0; }
  .dp-choice.dp-suggested { border-color: #8a7a2a; background: #fdf3d8; }
  .dp-choice:disabled { cursor: wait; opacity: 0.6; }
  .dp-tag { font-size: 0.75rem; color: #6b5d1a; border: 1px solid #cbb96a;
            padding: 0 0.35rem; background: #fff8e2; white-space: nowrap; }
  .dp-options { margin: 0; padding-left: 1.2rem; }
  .dp-was { color: #555; font-size: 0.85rem; }
  nav a { color: #333; }
  .dp-hist { border-bottom: 1px solid #d8d8d2; padding: 0.8rem 0; }
  .dp-hist .meta { overflow-wrap: anywhere; }
  .dp-hist .dp-question { font-size: 0.98rem; margin: 0.3rem 0; }
  .dp-chosen { margin: 0.3rem 0; }
  .dp-options li.dp-was-chosen { background: #e4f0e2; }
  .dp-note { font-size: 0.88rem; }
  .dp-controls { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 0.7rem 0; }
  .dp-controls input, .dp-controls select { font: inherit; font-size: 0.92rem;
    padding: 0.55rem 0.6rem; border: 1px solid #bdbdb2; background: #fff; max-width: 100%; }
  .dp-controls input { flex: 1 1 14rem; }
  details.dp-history > summary { cursor: pointer; font-weight: 600; font-size: 1rem;
    padding: 0.6rem 0; }
  .dp-hist details summary { cursor: pointer; color: #555; font-size: 0.85rem; }
</style>
</head>
<body>
<h1>acta decisions</h1>
<nav class="meta"><a href="/">explore</a> · <a href="/agora">agora</a> · <a href="/epicos">epicos</a> · <a href="/caminhos">caminhos</a></nav>
<p class="meta">log: ${esc(logPath)}</p>
<p class="meta" id="entries-line"></p>
<p class="meta" id="live-line">live: connecting…</p>
<section><h2 id="dp-awaiting-title">Awaiting you</h2>
<p class="meta" id="dp-answer-line"></p>
<noscript><p class="meta">Answering needs scripting: with it off, this page renders every open decision and its options, read-only.</p></noscript>
<div id="dp-open"></div></section>
<section class="panel"><h2>Recently answered</h2><div id="dp-recent"></div></section>
<section class="panel"><details class="dp-history" id="dp-history">
<summary id="dp-history-title">Complete history</summary>
<div id="dp-history-summary"></div>
<div class="dp-controls">
<input id="dp-q" type="search" placeholder="Search question, context, options, choice, slug" aria-label="Search the decision history">
<select id="dp-area" aria-label="Area"><option value="">All areas</option></select>
<select id="dp-month" aria-label="Period"><option value="">All periods</option></select>
<select id="dp-prov" aria-label="Provenance"><option value="">All provenance</option><option value="panel">Imported from the old panel</option><option value="log">Born in the log</option><option value="archive-only">Only in the archive</option></select>
</div>
<p class="meta" id="dp-history-count"></p>
<noscript><p class="meta">Search needs scripting; the complete history stands below either way, newest first.</p></noscript>
<div id="dp-history-list"></div>
</details></section>
<script type="application/json" id="acta-data">${data}</script>
<script>
const DATA = JSON.parse(document.getElementById("acta-data").textContent);
${script}
</script>
</body>
</html>
`;
  const stamp = surfaceStampOfPage(raw, data, esc(logPath), records.length);
  const board = decisionBoard(records);
  const rows = historyRows(board.answered, archive);
  const facets = historyFacets(rows);
  // First paint on the server, read-only, so the page stands with
  // scripting off; the script re-renders it live on load. The
  // history paints whole inside its folded details, so no script
  // stands between the reader and a decision from last year.
  // Function replacers throughout: a decision's own text may
  // carry a dollar sign, and a string replacement would read it
  // as a pattern.
  return raw
    .replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta name="acta-surface" content="${stamp}">`)
    .replace(
      '<h2 id="dp-awaiting-title">Awaiting you</h2>',
      () => `<h2 id="dp-awaiting-title">${awaitingHeading(board.open)}</h2>`,
    )
    .replace('<div id="dp-open"></div>', () => `<div id="dp-open">${openBlockHtml(board.open, null, Date.now())}</div>`)
    .replace('<div id="dp-recent"></div>', () => `<div id="dp-recent">${recentBlockHtml(board.recent)}</div>`)
    .replace(">Complete history</summary>", `>Complete history (${rows.length} answered decisions)</summary>`)
    .replace('<div id="dp-history-summary"></div>', () => `<div id="dp-history-summary">${historySummaryHtml(rows, archive)}</div>`)
    .replace(
      '<select id="dp-area" aria-label="Area"><option value="">All areas</option></select>',
      `<select id="dp-area" aria-label="Area"><option value="">All areas</option>${optionsHtml(facets.areas, facets.hasNoArea ? '<option value="__none">(no area recorded)</option>' : "")}</select>`,
    )
    .replace(
      '<select id="dp-month" aria-label="Period"><option value="">All periods</option></select>',
      `<select id="dp-month" aria-label="Period"><option value="">All periods</option>${optionsHtml(facets.months, "")}</select>`,
    )
    .replace(
      '<p class="meta" id="dp-history-count"></p>',
      `<p class="meta" id="dp-history-count">${rows.length} of ${rows.length} answered decisions shown</p>`,
    )
    .replace('<div id="dp-history-list"></div>', () => `<div id="dp-history-list">${historyHtml(rows)}</div>`);
}
