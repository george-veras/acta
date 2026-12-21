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
// its options with the suggestion marked. Beside the decisions
// stand the waits in the owner's name, because a page that folds
// one slice alone lies by omission: this one read zero while a
// vendor verdict and a mailbox both waited on the owner's own
// act. A wait reaches this page through one generic field,
// ownerAction, never through a kind list Acta would have to
// learn, and showing a wait is not deciding one, so the waits
// section carries no control at all. Below, the recent answers,
// so a choice already made never reads as a choice still owed.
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
// The weight, measured before it was cut: on 2026-12-20 this
// page answered 5,190,363 bytes for two open decisions. The
// open cards and their declarations were 20,981 of those bytes.
// The rest was the whole log embedded as JSON (3,376,238, more
// than half of it slices that are not decisions at all), the
// frozen archive (605,616), and the complete history painted
// again as server HTML (1,148,576) that the page's own script
// threw away on its first render, while the live stream pushed
// another five megabytes, uncompressed, on every checkpoint.
// The queue is the job, so the queue is what travels now: the
// server folds the board and embeds the open decisions whole,
// the recent answers, and the history's count, summary and
// stamp. The history itself lives at its own routes, as data
// the page fetches when the reader opens the section and as a
// standalone page for a reader without scripting, and the live
// clock listens to the signal shape of the stream. A poll over
// a moved log brings the small page again, never the history,
// and a loaded history reloads only when a decision actually
// changed and the section stands open.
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

// A wait in the owner's name. The page knows it is the owner's
// from one generic field of the data, ownerAction, the act only
// the owner can do, and from nothing else: the vocabulary of
// wait kinds belongs to whoever embeds Acta, so this page never
// learns a kind list and never reads a second source. A wait
// without ownerAction is the house's own business and stays off
// this page entirely.
export interface BoardWait {
  wait: string;
  kind: string;
  title: string;
  owner: string;
  ownerAction: string;
  unlocks: string;
  ifItStands: string;
  readiness: string; // ready, house-first, or gated
  since: string;
  expiresAt: string;
  probeAt: string;
  probe: string;
  declaredSeq: number;
  declaredAt: string;
}

export interface BoardClearedWait {
  wait: string;
  title: string;
  resolution: string;
  resolvedAt: string;
  resolvedSeq: number;
}

export interface DecisionBoard {
  open: BoardOpen[];
  recent: BoardAnswered[];
  // Every answered decision in the log, newest answer first by
  // seq; the history re-sorts by the original answeredAt, since
  // an imported decision's seq is its import, not its day.
  answered: BoardAnswered[];
  // Open waits carrying ownerAction, ready first, then
  // house-first, then gated, oldest first inside each group.
  waits: BoardWait[];
  // Waits in the owner's name cleared in the last seven days,
  // newest clearing first, so a card never vanishes in silence.
  clearedWaits: BoardClearedWait[];
}

// The three readiness groups, in the order the page shows them.
// The cut is the difference between informing and nagging: only
// the first group is the owner's turn today, and a page that
// presented every wait as a charge would teach the owner to
// ignore the whole section.
export const WAIT_GROUPS: { readiness: string; label: string }[] = [
  { readiness: "ready", label: "Needs you now" },
  { readiness: "house-first", label: "The house goes first" },
  { readiness: "gated", label: "Gated, nothing for you to move" },
];

export const CLEARED_WAIT_DAYS = 7;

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

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function decisionBoard(records: LogRecord[], now: number = Date.now()): DecisionBoard {
  const open = new Map<string, BoardOpen>();
  const declared = new Map<string, BoardOpen>();
  const answered = new Map<string, BoardAnswered>();
  const openWaits = new Map<string, BoardWait>();
  const clearedWaits = new Map<string, BoardClearedWait>();
  for (const record of records) {
    if (record.slice === "waits") {
      // The same semantics the Agora fold already uses
      // (src/agora.ts): waitDeclared opens, waitResolved closes,
      // and the age runs from since when the record carries it.
      const payload = asRecord(record.payload);
      if (!payload || typeof payload.wait !== "string") continue;
      const id = payload.wait;
      if (record.transition === "waitDeclared") {
        const readiness = textOf(payload.readiness);
        openWaits.set(id, {
          wait: id,
          kind: textOf(payload.kind),
          title: textOf(payload.title),
          owner: textOf(payload.owner),
          ownerAction: textOf(payload.ownerAction),
          unlocks: textOf(payload.unlocks) || textOf(payload.unlock),
          ifItStands: textOf(payload.ifItStands),
          readiness: WAIT_GROUPS.some((g) => g.readiness === readiness) ? readiness : "ready",
          since: textOf(payload.since) || record.at,
          expiresAt: textOf(payload.expiresAt),
          probeAt: textOf(payload.probeAt),
          probe: textOf(payload.probe),
          declaredSeq: record.seq,
          declaredAt: record.at,
        });
        // A fresh declaration is the slug's final state, so an
        // earlier resolution of the same slug was a
        // redisposition, never a clearing to celebrate.
        clearedWaits.delete(id);
      } else if (record.transition === "waitResolved") {
        const prior = openWaits.get(id);
        openWaits.delete(id);
        if (prior && prior.ownerAction) {
          clearedWaits.set(id, {
            wait: id,
            title: prior.title,
            resolution: textOf(payload.resolution),
            resolvedAt: record.at,
            resolvedSeq: record.seq,
          });
        }
      }
      continue;
    }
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
    waits: WAIT_GROUPS.flatMap((group) =>
      [...openWaits.values()]
        .filter((w) => w.ownerAction && w.readiness === group.readiness)
        .sort((a, b) => a.since.localeCompare(b.since) || a.declaredSeq - b.declaredSeq),
    ),
    clearedWaits: [...clearedWaits.values()]
      .filter((w) => {
        const then = Date.parse(w.resolvedAt);
        return !Number.isNaN(then) && now - then <= CLEARED_WAIT_DAYS * 86400000;
      })
      .sort((a, b) => b.resolvedSeq - a.resolvedSeq),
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
export function awaitingHeading(open: BoardOpen[], waits: BoardWait[] = []): string {
  return "Awaiting you (" + open.length + (open.length === 1 ? " decision" : " decisions")
    + " · " + waits.length + (waits.length === 1 ? " wait" : " waits") + " in your name)";
}

// The line under the heading: how many of the waits are actually
// the owner's turn now. Without it the count alone would charge
// the owner for waits the house or a gate still holds.
export function awaitingSummary(waits: BoardWait[]): string {
  if (!waits.length) return "";
  const ready = waits.filter((w) => w.readiness === "ready").length;
  if (!ready) return "None of those waits needs you now: the house or a gate goes first, and each card says which.";
  return ready + " of those waits " + (ready === 1 ? "is" : "are")
    + " ready for you now. The rest are waiting on the house or on a gate, and they say so.";
}

function esc(text: string): string {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function openBlockHtml(
  open: BoardOpen[],
  answerPath: string | null,
  now: number,
  waits: BoardWait[] = [],
): string {
  if (!open.length) {
    if (waits.length) {
      const ready = waits.filter((w) => w.readiness === "ready").length;
      return '<p class="empty">No decision stands open in the fold. That is not the whole story: '
        + waits.length + (waits.length === 1 ? " wait below carries" : " waits below carry")
        + " your name, " + ready + " of them ready for you now.</p>";
    }
    return '<p class="empty">Nothing awaits you: no decision and no wait in your name stands open in the fold.</p>';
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


// The waits section informs; it never decides. No card here
// offers a control or a writing route of any kind, because
// showing a wait is not answering a decision, and a test pins
// that fence rather than trusting this comment. A wait that
// becomes a real choice gets declared as a decision, above, in
// the one place decisions live.
export function waitsBlockHtml(waits: BoardWait[], cleared: BoardClearedWait[], now: number): string {
  const groups = WAIT_GROUPS.map((group) => {
    const cards = waits.filter((w) => w.readiness === group.readiness);
    if (!cards.length) return "";
    return "<h3>" + esc(group.label) + " (" + cards.length + ")</h3>"
      + cards.map((w) => {
        const expires = Date.parse(w.expiresAt);
        const recordLine = !w.expiresAt ? ""
          : !Number.isNaN(expires) && expires < now
            ? "record expired " + esc(w.expiresAt)
              + ": the house owes a fresh reading. The wait still stands, and the debt is the house's, not yours."
            : "record expires " + esc(w.expiresAt)
              + " (the house renews it" + (w.probe ? " with the probe cited" : "")
              + "; it is not a deadline for you)";
        const probeLine = w.probe || w.probeAt
          ? "the house reads it again: " + esc(w.probe || w.probeAt)
            + (w.probe && w.probeAt ? " (" + esc(w.probeAt) + ")" : "")
          : "";
        const foot = [
          w.owner ? "owner: " + esc(w.owner) : "",
          probeLine,
          recordLine,
        ].filter(Boolean).join("<br>");
        return '<article class="dp-card dp-wait dp-wait-' + esc(w.readiness) + '" data-wait="'
          + esc(w.wait) + '" data-state="wait-open">'
          + '<p class="meta"><span class="chip' + (w.readiness === "ready" ? " live" : "") + '">wait</span> <strong>'
          + esc(ageOf(w.since, now)) + "</strong>"
          + " · " + esc(w.wait) + " · seq " + w.declaredSeq
          + " · since " + esc(w.since) + "</p>"
          + '<p class="dp-question">' + esc(w.title || w.wait) + "</p>"
          + '<p><span class="dp-label">Only you can</span><br>' + esc(w.ownerAction) + "</p>"
          + (w.unlocks ? '<p><span class="dp-label">What it unlocks</span><br>' + esc(w.unlocks) + "</p>" : "")
          + (w.ifItStands ? '<p><span class="dp-label">If it stands</span><br>' + esc(w.ifItStands) + "</p>" : "")
          + (foot ? '<p class="meta">' + foot + "</p>" : "")
          + "</article>";
      }).join("");
  }).join("");
  const clearedHtml = !cleared.length ? ""
    : "<h3>Recently cleared (" + cleared.length + ")</h3>"
      + cleared.map((w) =>
        '<div class="row" data-wait="' + esc(w.wait) + '" data-state="wait-cleared">'
        + '<span class="chip ok">cleared</span> <strong>' + esc(w.title || w.wait) + "</strong>"
        + '<div class="meta">' + esc(w.wait) + " · seq " + w.resolvedSeq
        + " · cleared " + esc(w.resolvedAt) + "</div>"
        + (w.resolution ? '<div class="dp-was">' + esc(w.resolution) + "</div>" : "")
        + "</div>").join("");
  return groups + clearedHtml;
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
const WAIT_GROUPS = [
  { readiness: "ready", label: "Needs you now" },
  { readiness: "house-first", label: "The house goes first" },
  { readiness: "gated", label: "Gated, nothing for you to move" },
];
const CLEARED_WAIT_DAYS = ${CLEARED_WAIT_DAYS};
function dpTextOf(value) { return typeof value === "string" ? value : ""; }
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
function decisionBoard(records, now = Date.now()) {
  const open = new Map();
  const declared = new Map();
  const answered = new Map();
  const openWaits = new Map();
  const clearedWaits = new Map();
  for (const record of records) {
    if (record.slice === "waits") {
      const payload = dpAsRecord(record.payload);
      if (!payload || typeof payload.wait !== "string") continue;
      const id = payload.wait;
      if (record.transition === "waitDeclared") {
        const readiness = dpTextOf(payload.readiness);
        openWaits.set(id, {
          wait: id,
          kind: dpTextOf(payload.kind),
          title: dpTextOf(payload.title),
          owner: dpTextOf(payload.owner),
          ownerAction: dpTextOf(payload.ownerAction),
          unlocks: dpTextOf(payload.unlocks) || dpTextOf(payload.unlock),
          ifItStands: dpTextOf(payload.ifItStands),
          readiness: WAIT_GROUPS.some((g) => g.readiness === readiness) ? readiness : "ready",
          since: dpTextOf(payload.since) || record.at,
          expiresAt: dpTextOf(payload.expiresAt),
          probeAt: dpTextOf(payload.probeAt),
          probe: dpTextOf(payload.probe),
          declaredSeq: record.seq,
          declaredAt: record.at,
        });
        clearedWaits.delete(id);
      } else if (record.transition === "waitResolved") {
        const prior = openWaits.get(id);
        openWaits.delete(id);
        if (prior && prior.ownerAction) {
          clearedWaits.set(id, {
            wait: id,
            title: prior.title,
            resolution: dpTextOf(payload.resolution),
            resolvedAt: record.at,
            resolvedSeq: record.seq,
          });
        }
      }
      continue;
    }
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
    waits: WAIT_GROUPS.flatMap((group) =>
      [...openWaits.values()]
        .filter((w) => w.ownerAction && w.readiness === group.readiness)
        .sort((a, b) => a.since.localeCompare(b.since) || a.declaredSeq - b.declaredSeq)),
    clearedWaits: [...clearedWaits.values()]
      .filter((w) => {
        const then = Date.parse(w.resolvedAt);
        return !Number.isNaN(then) && now - then <= CLEARED_WAIT_DAYS * 86400000;
      })
      .sort((a, b) => b.resolvedSeq - a.resolvedSeq),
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
function awaitingHeading(open, waits = []) {
  return "Awaiting you (" + open.length + (open.length === 1 ? " decision" : " decisions")
    + " \\u00b7 " + waits.length + (waits.length === 1 ? " wait" : " waits") + " in your name)";
}
function awaitingSummary(waits) {
  if (!waits.length) return "";
  const ready = waits.filter((w) => w.readiness === "ready").length;
  if (!ready) return "None of those waits needs you now: the house or a gate goes first, and each card says which.";
  return ready + " of those waits " + (ready === 1 ? "is" : "are")
    + " ready for you now. The rest are waiting on the house or on a gate, and they say so.";
}
function dpEsc(text) {
  return String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
function openBlockHtml(open, answerPath, now, waits = []) {
  if (!open.length) {
    if (waits.length) {
      const ready = waits.filter((w) => w.readiness === "ready").length;
      return '<p class="empty">No decision stands open in the fold. That is not the whole story: '
        + waits.length + (waits.length === 1 ? " wait below carries" : " waits below carry")
        + " your name, " + ready + " of them ready for you now.</p>";
    }
    return '<p class="empty">Nothing awaits you: no decision and no wait in your name stands open in the fold.</p>';
  }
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
function waitsBlockHtml(waits, cleared, now) {
  const groups = WAIT_GROUPS.map((group) => {
    const cards = waits.filter((w) => w.readiness === group.readiness);
    if (!cards.length) return "";
    return "<h3>" + dpEsc(group.label) + " (" + cards.length + ")</h3>"
      + cards.map((w) => {
        const expires = Date.parse(w.expiresAt);
        const recordLine = !w.expiresAt ? ""
          : !Number.isNaN(expires) && expires < now
            ? "record expired " + dpEsc(w.expiresAt)
              + ": the house owes a fresh reading. The wait still stands, and the debt is the house's, not yours."
            : "record expires " + dpEsc(w.expiresAt)
              + " (the house renews it" + (w.probe ? " with the probe cited" : "")
              + "; it is not a deadline for you)";
        const probeLine = w.probe || w.probeAt
          ? "the house reads it again: " + dpEsc(w.probe || w.probeAt)
            + (w.probe && w.probeAt ? " (" + dpEsc(w.probeAt) + ")" : "")
          : "";
        const foot = [
          w.owner ? "owner: " + dpEsc(w.owner) : "",
          probeLine,
          recordLine,
        ].filter(Boolean).join("<br>");
        return '<article class="dp-card dp-wait dp-wait-' + dpEsc(w.readiness) + '" data-wait="'
          + dpEsc(w.wait) + '" data-state="wait-open">'
          + '<p class="meta"><span class="chip' + (w.readiness === "ready" ? " live" : "") + '">wait</span> <strong>'
          + dpEsc(ageOf(w.since, now)) + "</strong>"
          + " \\u00b7 " + dpEsc(w.wait) + " \\u00b7 seq " + w.declaredSeq
          + " \\u00b7 since " + dpEsc(w.since) + "</p>"
          + '<p class="dp-question">' + dpEsc(w.title || w.wait) + "</p>"
          + '<p><span class="dp-label">Only you can</span><br>' + dpEsc(w.ownerAction) + "</p>"
          + (w.unlocks ? '<p><span class="dp-label">What it unlocks</span><br>' + dpEsc(w.unlocks) + "</p>" : "")
          + (w.ifItStands ? '<p><span class="dp-label">If it stands</span><br>' + dpEsc(w.ifItStands) + "</p>" : "")
          + (foot ? '<p class="meta">' + foot + "</p>" : "")
          + "</article>";
      }).join("");
  }).join("");
  const clearedHtml = !cleared.length ? ""
    : "<h3>Recently cleared (" + cleared.length + ")</h3>"
      + cleared.map((w) =>
        '<div class="row" data-wait="' + dpEsc(w.wait) + '" data-state="wait-cleared">'
        + '<span class="chip ok">cleared</span> <strong>' + dpEsc(w.title || w.wait) + "</strong>"
        + '<div class="meta">' + dpEsc(w.wait) + " \\u00b7 seq " + w.resolvedSeq
        + " \\u00b7 cleared " + dpEsc(w.resolvedAt) + "</div>"
        + (w.resolution ? '<div class="dp-was">' + dpEsc(w.resolution) + "</div>" : "")
        + "</div>").join("");
  return groups + clearedHtml;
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


const DECISIONS_CSS = `  body { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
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
  h3 { font-size: 0.92rem; font-weight: 600; margin: 1rem 0 0.4rem; }
  .dp-wait-house-first { border-left-color: #7a8a9a; }
  .dp-wait-gated { border-left-color: #c9c9c0; background: #fbfbfa; }
  .dp-wait p { margin: 0.35rem 0; font-size: 0.9rem; }
  .dp-label { color: #555; font-size: 0.78rem; text-transform: uppercase; letter-spacing: 0.04em; }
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
  .dp-hist details summary { cursor: pointer; color: #555; font-size: 0.85rem; }`;

export const DECISIONS_HISTORY_PATH = "/decisions/history";
export const DECISIONS_HISTORY_DATA_PATH = "/decisions/history-data";

// What the history is made of, named so a page can tell a stale
// copy from a current one without fetching it: the last record
// that could have changed a history row (an answer, an execution,
// a discharge; a declaration alone changes no row), and the
// frozen archive's own identity. The log moves on every
// checkpoint, and this stamp does not, which is the whole point.
export function decisionsHistoryStamp(
  records: LogRecord[],
  archive: DecisionsArchive | null,
): string {
  let last = 0;
  for (const record of records) {
    if (
      record.slice === "decisions" &&
      ["decisionAnswered", "decisionExecuted", "decisionDischarged"].includes(record.transition)
    ) {
      last = Math.max(last, record.seq);
    }
  }
  return JSON.stringify([
    last,
    archive ? archive.status : "none",
    archive ? archive.frozenAt : "",
    archive ? archive.decisions.length : 0,
  ]);
}

export interface DecisionsHistoryData {
  entries: number;
  stamp: string;
  answered: BoardAnswered[];
  archive: DecisionsArchive | null;
}

// The history as data, one form of it: every answered decision
// the fold holds, plus the frozen archive the import left
// behind. The page derives and searches the rows with the same
// HISTORY_SCRIPT the server compiles for the standalone page,
// so the two readings cannot drift.
export function decisionsHistoryData(
  records: LogRecord[],
  archive: DecisionsArchive | null = null,
): DecisionsHistoryData {
  return {
    entries: records.length,
    stamp: decisionsHistoryStamp(records, archive),
    answered: decisionBoard(records).answered,
    archive,
  };
}

export interface DecisionsPageOptions {
  answerPath?: string | null;
  archive?: DecisionsArchive | null;
  historyPath?: string;
  historyDataPath?: string;
}

export function renderDecisionsHtml(
  logPath: string,
  records: LogRecord[],
  options: DecisionsPageOptions = {},
): string {
  const answer = options.answerPath ?? null;
  const archive = options.archive ?? null;
  const historyPath = options.historyPath ?? DECISIONS_HISTORY_PATH;
  const historyDataPath = options.historyDataPath ?? DECISIONS_HISTORY_DATA_PATH;
  const board = decisionBoard(records);
  const rows = historyRows(board.answered, archive);
  const facets = historyFacets(rows);
  // The queue, and the history's name rather than the history.
  // An open decision travels whole here, question, detail,
  // options and suggestion, because nothing about the cut may
  // touch what awaits the owner.
  const data = JSON.stringify({
    logPath,
    entries: records.length,
    version: records.length ? records[records.length - 1].version : 0,
    answer,
    board: {
      open: board.open,
      // The waits in the owner's name are queue, not history:
      // they travel whole with the open decisions, and the
      // cleared ones the board still shows travel with them.
      waits: board.waits,
      clearedWaits: board.clearedWaits,
      // The recent block shows the choice and the question it
      // answered; the detail and the options belong to the
      // history, and they travel with it.
      recent: board.recent.map((d) => ({
        decision: d.decision,
        question: d.question,
        label: d.label,
        answeredAt: d.answeredAt,
        answeredSeq: d.answeredSeq,
        source: d.source,
        outcome: d.outcome,
      })),
    },
    history: {
      count: rows.length,
      stamp: decisionsHistoryStamp(records, archive),
      summaryHtml: historySummaryHtml(rows, archive),
      path: historyPath,
      dataPath: historyDataPath,
    },
  }).replaceAll("<", "\\u003c");
  const script = `${BOARD_SCRIPT}
${HISTORY_SCRIPT}
let dpRows = [];
let dpData = DATA;
// The history this page holds, by the stamp the server named for
// it. Null means the section has not been opened, which is the
// state the queue loads in.
let dpHistoryStamp = null;
let dpHistoryLoading = false;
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
  if (!dpHistoryStamp) return;
  const shown = dpRows.filter((row) => dpHistoryMatches(row, dpFilter()));
  document.getElementById("dp-history-list").innerHTML = dpHistoryHtml(shown);
  document.getElementById("dp-history-count").textContent =
    shown.length + " of " + dpRows.length + " answered decisions shown";
}
function dpHistoryPlaceholder(note) {
  document.getElementById("dp-history-count").textContent = "";
  document.getElementById("dp-history-list").innerHTML =
    '<p class="meta">' + dpEsc(note) + ' <button type="button" id="dp-history-load">Load the history</button>'
    + ' <a href="' + dpEsc(dpData.history.path) + '">Or read it as its own page</a>.</p>';
}
function dpLoadHistory() {
  if (dpHistoryLoading || dpHistoryStamp === dpData.history.stamp) return;
  dpHistoryLoading = true;
  const wanted = dpData.history.stamp;
  document.getElementById("dp-history-count").textContent =
    "loading " + dpData.history.count + " answered decisions\\u2026";
  // No no-store here: the serve tags this body by the log and the
  // archive, so a reader who opens the section again over the
  // same inputs revalidates instead of pulling it whole.
  fetch(dpData.history.dataPath)
    .then((response) => {
      if (!response.ok) throw new Error("the serve answered " + response.status);
      return response.json();
    })
    .then((fresh) => {
      const keep = dpFilter();
      dpRows = dpHistoryRows(fresh.answered, fresh.archive || null);
      dpHistoryStamp = fresh.stamp;
      const facets = dpHistoryFacets(dpRows);
      dpFillSelect("dp-area", facets.areas, keep.area);
      dpFillSelect("dp-month", facets.months, keep.month);
      document.getElementById("dp-history-summary").innerHTML =
        dpHistorySummaryHtml(dpRows, fresh.archive || null);
      document.getElementById("dp-history-title").textContent =
        "Complete history (" + dpRows.length + " answered decisions)";
      dpApplyFilter();
      // A decision changed while this was on the wire, and the
      // section stands open: the copy just painted is already
      // behind, so it is fetched once more rather than left to
      // claim it is complete.
      dpHistoryLoading = false;
      if (dpData.history.stamp !== dpHistoryStamp && wanted !== dpData.history.stamp
        && document.getElementById("dp-history").open) dpLoadHistory();
    })
    .catch((error) => {
      dpHistoryLoading = false;
      dpHistoryPlaceholder("The history did not reach this page: "
        + (error && error.message ? error.message : String(error)) + ".");
    });
}
for (const id of ["dp-q", "dp-area", "dp-month", "dp-prov"]) {
  const el = document.getElementById(id);
  if (el && typeof el.addEventListener === "function") {
    el.addEventListener("input", dpApplyFilter);
    el.addEventListener("change", dpApplyFilter);
  }
}
const dpHistorySection = document.getElementById("dp-history");
if (dpHistorySection && typeof dpHistorySection.addEventListener === "function") {
  dpHistorySection.addEventListener("toggle", () => { if (dpHistorySection.open) dpLoadHistory(); });
}
if (typeof document.addEventListener === "function") {
  document.addEventListener("click", (event) => {
    if (event.target && event.target.id === "dp-history-load") dpLoadHistory();
  });
}
function render(data) {
  const board = data.board;
  document.getElementById("entries-line").textContent =
    data.entries + " entries \\u00b7 version " + data.version
    + " \\u00b7 " + board.open.length + (board.open.length === 1 ? " decision awaits you" : " decisions await you");
  document.getElementById("dp-awaiting-title").textContent = awaitingHeading(board.open, board.waits);
  document.getElementById("dp-awaiting-summary").textContent = awaitingSummary(board.waits);
  document.getElementById("dp-open").innerHTML = openBlockHtml(board.open, data.answer || null, Date.now(), board.waits);
  document.getElementById("dp-waits").innerHTML = waitsBlockHtml(board.waits, board.clearedWaits, Date.now());
  document.getElementById("dp-recent").innerHTML = recentBlockHtml(board.recent);
  document.getElementById("dp-history-title").textContent =
    "Complete history (" + data.history.count + " answered decisions)";
  if (dpHistoryStamp === data.history.stamp) return;
  // The history is not here, or the copy here fell behind a
  // decision. Open, it reloads, because a reader looking at it
  // deserves the decision that just landed. Shut, it lets the
  // stale copy go and names the count, because a poll must never
  // pull the history to keep a closed section warm.
  if (dpHistorySection && dpHistorySection.open && dpHistoryStamp) { dpLoadHistory(); return; }
  dpHistoryStamp = null;
  dpRows = [];
  document.getElementById("dp-history-summary").innerHTML = data.history.summaryHtml;
  if (!dpHistoryLoading) {
    dpHistoryPlaceholder("The " + data.history.count + " answered decisions load when you open this section, so the queue above never waits for them.");
  }
}
document.getElementById("dp-answer-line").textContent = dpData.answer
  ? "Tap an option to answer: the serve writes decisionAnswered to the log through the core, under the coordinator seat, and witnesses the tap. Once written, the answer stands and cannot be changed here."
  : "Answering is not mounted on this serve (it needs --config), so this page reads only and offers no button.";
function dpAnswerClick(event) {
  const button = event.target && event.target.closest ? event.target.closest("button[data-dp-answer]") : null;
  if (!button || !dpData.answer) return;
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
  fetch(dpData.answer, {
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
render(dpData);
${LIVE_CLOCK_SCRIPT}startLiveClock({
  eventsPath: "/events?shape=signal",
  currentEntries: () => dpData.entries,
  acceptData: (fresh) => {
    if (!fresh || !fresh.board || !fresh.history) return;
    dpData = fresh;
    render(dpData);
  },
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
${DECISIONS_CSS}
</style>
</head>
<body>
<h1>acta decisions</h1>
<nav class="meta"><a href="/">explore</a> · <a href="/agora">agora</a> · <a href="/epicos">epicos</a> · <a href="/caminhos">caminhos</a></nav>
<p class="meta">log: ${esc(logPath)}</p>
<p class="meta" id="entries-line"></p>
<p class="meta" id="live-line">live: connecting…</p>
<section><h2 id="dp-awaiting-title">Awaiting you</h2>
<p class="meta" id="dp-awaiting-summary"></p>
<p class="meta" id="dp-answer-line"></p>
<noscript><p class="meta">Answering needs scripting: with it off, this page renders every open decision and its options, read-only.</p></noscript>
<div id="dp-open"></div>
<div id="dp-waits"></div></section>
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
<noscript><p class="meta">Search needs scripting, and so does loading the history into this section. The history itself does not: <a href="${esc(historyPath)}">read the complete history as its own page</a>, newest first.</p></noscript>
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
  // First paint on the server, read-only, so the page stands with
  // scripting off; the script re-renders it live on load. The
  // queue paints whole here, because the queue is the job. The
  // history paints its count, its summary and its controls, and
  // names where it lives: no script stands between the reader
  // and a decision from last year, since the standalone page
  // carries the whole of it without one.
  // Function replacers throughout: a decision's own text may
  // carry a dollar sign, and a string replacement would read it
  // as a pattern.
  return raw
    .replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta name="acta-surface" content="${stamp}">`)
    .replace(
      '<h2 id="dp-awaiting-title">Awaiting you</h2>',
      () => `<h2 id="dp-awaiting-title">${awaitingHeading(board.open, board.waits)}</h2>`,
    )
    .replace('<p class="meta" id="dp-awaiting-summary"></p>', () => `<p class="meta" id="dp-awaiting-summary">${esc(awaitingSummary(board.waits))}</p>`)
    .replace('<div id="dp-open"></div>', () => `<div id="dp-open">${openBlockHtml(board.open, null, Date.now(), board.waits)}</div>`)
    .replace('<div id="dp-waits"></div>', () => `<div id="dp-waits">${waitsBlockHtml(board.waits, board.clearedWaits, Date.now())}</div>`)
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
      '<div id="dp-history-list"></div>',
      () =>
        `<div id="dp-history-list"><p class="meta">The ${rows.length} answered decisions load when you open this section, so the queue above never waits for them. <a href="${esc(historyPath)}">Or read the history as its own page</a>.</p></div>`,
    );
}

// The complete history as its own page, server-rendered whole and
// carrying no script at all. It is the reading for a browser
// without scripting and for anybody who wants the history in one
// document, and it derives its rows with the same compiled form
// the decisions page fetches as data, so the two cannot disagree
// about a row. It is heavy, honestly and on purpose: it travels
// only when a reader asks for the history itself.
export function renderDecisionsHistoryHtml(
  logPath: string,
  records: LogRecord[],
  options: { archive?: DecisionsArchive | null; decisionsPath?: string } = {},
): string {
  const archive = options.archive ?? null;
  const decisionsPath = options.decisionsPath ?? "/decisions";
  const rows = historyRows(decisionBoard(records).answered, archive);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>acta decisions history: ${esc(logPath)}</title>
<style>
${DECISIONS_CSS}
</style>
</head>
<body>
<h1>acta decisions, complete history (${rows.length} answered decisions)</h1>
<nav class="meta"><a href="${esc(decisionsPath)}">what awaits you</a> · <a href="/">explore</a> · <a href="/agora">agora</a></nav>
<p class="meta">log: ${esc(logPath)}</p>
<div id="dp-history-summary">${historySummaryHtml(rows, archive)}</div>
<p class="meta" id="dp-history-count">${rows.length} of ${rows.length} answered decisions shown, newest first. Searching and filtering live on the decisions page, where this history loads when you open its section.</p>
<div id="dp-history-list">${historyHtml(rows)}</div>
</body>
</html>
`;
}
