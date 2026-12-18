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
  option: string;
  label: string;
  answeredAt: string;
  answeredSeq: number;
  source: string;
  outcome: string; // awaiting execution, executed, or discharged
}

export interface DecisionBoard {
  open: BoardOpen[];
  recent: BoardAnswered[];
}

// How many answers the page keeps in sight. The log holds the
// whole history; the page holds enough of it that a choice made
// this week is still findable without the explorer.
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
        option,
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
  return {
    open: [...open.values()].sort(
      (a, b) => a.declaredAt.localeCompare(b.declaredAt) || a.declaredSeq - b.declaredSeq,
    ),
    recent: [...answered.values()]
      .sort((a, b) => b.answeredSeq - a.answeredSeq)
      .slice(0, RECENT_ANSWERS),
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
        option,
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
  return {
    open: [...open.values()].sort((a, b) => a.declaredAt.localeCompare(b.declaredAt) || a.declaredSeq - b.declaredSeq),
    recent: [...answered.values()].sort((a, b) => b.answeredSeq - a.answeredSeq).slice(0, RECENT_ANSWERS),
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

export interface DecisionsPageOptions {
  answerPath?: string | null;
}

export function renderDecisionsHtml(
  logPath: string,
  records: LogRecord[],
  options: DecisionsPageOptions = {},
): string {
  const answer = options.answerPath ?? null;
  const data = JSON.stringify({ logPath, records, answer }).replaceAll("<", "\\u003c");
  const script = `${BOARD_SCRIPT}
function render(records) {
  const board = decisionBoard(records);
  document.getElementById("entries-line").textContent =
    records.length + " entries \\u00b7 version " + (records.length ? records[records.length - 1].version : 0)
    + " \\u00b7 " + board.open.length + (board.open.length === 1 ? " decision awaits you" : " decisions await you");
  document.getElementById("dp-open").innerHTML = openBlockHtml(board.open, DATA.answer || null, Date.now());
  document.getElementById("dp-recent").innerHTML = recentBlockHtml(board.recent);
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
</style>
</head>
<body>
<h1>acta decisions</h1>
<nav class="meta"><a href="/">explore</a> · <a href="/agora">agora</a> · <a href="/epicos">epicos</a> · <a href="/caminhos">caminhos</a></nav>
<p class="meta">log: ${esc(logPath)}</p>
<p class="meta" id="entries-line"></p>
<p class="meta" id="live-line">live: connecting…</p>
<section><h2>Awaiting you</h2>
<p class="meta" id="dp-answer-line"></p>
<noscript><p class="meta">Answering needs scripting: with it off, this page renders every open decision and its options, read-only.</p></noscript>
<div id="dp-open"></div></section>
<section class="panel"><h2>Recently answered</h2><div id="dp-recent"></div></section>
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
  // First paint on the server, read-only, so the page stands with
  // scripting off; the script re-renders it live on load.
  return raw
    .replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta name="acta-surface" content="${stamp}">`)
    .replace('<div id="dp-open"></div>', `<div id="dp-open">${openBlockHtml(board.open, null, Date.now())}</div>`)
    .replace('<div id="dp-recent"></div>', `<div id="dp-recent">${recentBlockHtml(board.recent)}</div>`);
}
