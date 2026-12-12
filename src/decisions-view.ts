import type { LogRecord } from "./log.ts";

// The decisions the Agora page shows: every decision the
// coordinator declared to the owner seat and has not closed,
// derived from the records alone (config-free, like the
// explorer's fold). An open decision awaits the owner's answer in
// the panel; its age basis is the instant its declaration
// committed. An answered decision awaits its execution; it carries
// the option the owner chose and the panel's own answeredAt, the
// answer instant, never the instant the coordinator recorded it.
// A decision executed or discharged leaves the board.
//
// The typed derivation below and DECISIONS_SCRIPT, its mirror as
// the script text the Agora page embeds, must stay in step.

export interface AgoraOption {
  id: string;
  label: string;
}

export interface AgoraOpenDecision {
  decision: string;
  question: string;
  options: AgoraOption[];
  suggested: string | null;
  declaredAt: string;
  declaredSeq: number;
}

export interface AgoraAnsweredDecision {
  decision: string;
  option: string;
  answeredAt: string;
  answeredSeq: number;
}

export interface StandingDecisions {
  open: AgoraOpenDecision[];
  answered: AgoraAnsweredDecision[];
}

function asRecord(payload: unknown): Record<string, unknown> | null {
  return typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>)
    : null;
}

// The declared options, as the declaration carries them: an id and
// its label, the label falling back to the id.
function optionsOf(raw: unknown): AgoraOption[] {
  if (!Array.isArray(raw)) return [];
  const options: AgoraOption[] = [];
  for (const item of raw) {
    const option = asRecord(item);
    if (!option || typeof option.id !== "string" || !option.id) continue;
    options.push({ id: option.id, label: typeof option.label === "string" && option.label ? option.label : option.id });
  }
  return options;
}

export function standingDecisions(records: LogRecord[]): StandingDecisions {
  const open = new Map<string, AgoraOpenDecision>();
  const answered = new Map<string, AgoraAnsweredDecision>();
  for (const record of records) {
    if (record.slice !== "decisions") continue;
    const payload = asRecord(record.payload);
    if (!payload || typeof payload.decision !== "string") continue;
    const id = payload.decision;
    if (record.transition === "decisionDeclared") {
      open.set(id, {
        decision: id,
        question: typeof payload.question === "string" ? payload.question : "",
        options: optionsOf(payload.options),
        suggested: typeof payload.suggested === "string" && payload.suggested ? payload.suggested : null,
        declaredAt: record.at,
        declaredSeq: record.seq,
      });
    } else if (record.transition === "decisionAnswered") {
      open.delete(id);
      answered.set(id, {
        decision: id,
        option: typeof payload.option === "string" ? payload.option : "",
        answeredAt: typeof payload.answeredAt === "string" ? payload.answeredAt : "",
        answeredSeq: record.seq,
      });
    } else if (record.transition === "decisionExecuted" || record.transition === "decisionDischarged") {
      open.delete(id);
      answered.delete(id);
    }
  }
  return {
    // Oldest first in each list.
    open: [...open.values()].sort(
      (a, b) => a.declaredAt.localeCompare(b.declaredAt) || a.declaredSeq - b.declaredSeq,
    ),
    answered: [...answered.values()].sort(
      (a, b) => a.answeredAt.localeCompare(b.answeredAt) || a.answeredSeq - b.answeredSeq,
    ),
  };
}

function dcEscape(text: string): string {
  return String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

// An open decision's options. With an answer path (the loopback
// explore serve started with --config, src/answer.ts), one answer
// button per declared option, the suggested one marked; without
// it (no scripting, a serve without the endpoint), the options as
// plain text, so no dead button ever claims an answering path.
function dcOptionsHtml(d: AgoraOpenDecision, answerPath: string | null): string {
  if (!d.options.length) return "";
  if (!answerPath) {
    return '<div class="dc-options meta">options: '
      + d.options.map((o) => '<span class="dc-option">' + dcEscape(o.label) + "</span> (" + dcEscape(o.id) + ")"
        + (o.id === d.suggested ? " suggested" : "")).join(", ")
      + "</div>";
  }
  return '<div class="dc-answer">'
    + d.options.map((o) => '<button type="button" class="dc-choice' + (o.id === d.suggested ? " dc-suggested" : "")
      + '" data-dc-answer="1" data-decision="' + dcEscape(d.decision) + '" data-option="' + dcEscape(o.id)
      + '" data-label="' + dcEscape(o.label) + '">'
      + dcEscape(o.label) + (o.id === d.suggested ? " · suggested" : "") + "</button>").join(" ")
    + ' <span class="dc-status meta"></span></div>';
}

// The block, rendered on the server: the Agora page's first paint
// (read-only, so it stands with scripting off) and the answer
// endpoint's response (with the answer path, folded after the
// write). The script mirror below renders the same bytes.
export function decisionsBlockHtml(standing: StandingDecisions, answerPath: string | null = null): string {
  if (!standing.open.length && !standing.answered.length) {
    return '<p class="empty">no decision stands open or answered in the fold.</p>';
  }
  const open = standing.open.map((d) =>
    '<div class="row decision-row" data-decision="' + dcEscape(d.decision) + '" data-state="open">'
    + '<span class="chip live">open</span> <strong>' + dcEscape(d.decision) + "</strong>"
    + ' <span class="meta">declared ' + dcEscape(d.declaredAt) + "</span>"
    + (d.suggested ? ' <span class="meta">suggested ' + dcEscape(d.suggested) + "</span>" : "")
    + '<div class="dc-question">' + dcEscape(d.question) + "</div>"
    + dcOptionsHtml(d, answerPath) + "</div>");
  const answered = standing.answered.map((d) =>
    '<div class="row decision-row" data-decision="' + dcEscape(d.decision) + '" data-state="answered">'
    + '<span class="chip ok">answered</span> <strong>' + dcEscape(d.decision) + "</strong>"
    + ' <span class="meta">option <span class="dc-option">' + dcEscape(d.option) + "</span></span>"
    + ' <span class="meta">answered in the panel ' + dcEscape(d.answeredAt) + "</span>"
    + ' <span class="meta">awaiting execution</span></div>');
  return open.concat(answered).join("");
}

// The block's styles.
export const DECISIONS_CSS = `
  .decision-row .dc-option { font-weight: 600; }
  .decision-row .dc-question { color: #333; }
  .decision-row .dc-answer { margin-top: 0.25rem; }
  .decision-row .dc-choice { font: inherit; font-size: 0.8rem; margin: 0.15rem 0.3rem 0 0;
    padding: 0.1rem 0.5rem; border: 1px solid #bdbdb2; background: #fff; cursor: pointer; }
  .decision-row .dc-choice.dc-suggested { border-color: #8a7a2a; background: #fdf3d8; }
  .decision-row .dc-choice:disabled { cursor: wait; opacity: 0.6; }
`;

// The mirror of standingDecisions, and the block renderer, as the
// script text the Agora page embeds. Names carry a dc prefix where
// they could collide with the page's own helpers.
export const DECISIONS_SCRIPT = `
function dcAsRecord(payload) {
  return typeof payload === "object" && payload !== null ? payload : null;
}
function dcOptionsOf(raw) {
  if (!Array.isArray(raw)) return [];
  const options = [];
  for (const item of raw) {
    const option = dcAsRecord(item);
    if (!option || typeof option.id !== "string" || !option.id) continue;
    options.push({ id: option.id, label: typeof option.label === "string" && option.label ? option.label : option.id });
  }
  return options;
}
function standingDecisions(records) {
  const open = new Map();
  const answered = new Map();
  for (const record of records) {
    if (record.slice !== "decisions") continue;
    const payload = dcAsRecord(record.payload);
    if (!payload || typeof payload.decision !== "string") continue;
    const id = payload.decision;
    if (record.transition === "decisionDeclared") {
      open.set(id, {
        decision: id,
        question: typeof payload.question === "string" ? payload.question : "",
        options: dcOptionsOf(payload.options),
        suggested: typeof payload.suggested === "string" && payload.suggested ? payload.suggested : null,
        declaredAt: record.at,
        declaredSeq: record.seq,
      });
    } else if (record.transition === "decisionAnswered") {
      open.delete(id);
      answered.set(id, {
        decision: id,
        option: typeof payload.option === "string" ? payload.option : "",
        answeredAt: typeof payload.answeredAt === "string" ? payload.answeredAt : "",
        answeredSeq: record.seq,
      });
    } else if (record.transition === "decisionExecuted" || record.transition === "decisionDischarged") {
      open.delete(id);
      answered.delete(id);
    }
  }
  return {
    open: [...open.values()].sort((a, b) => a.declaredAt.localeCompare(b.declaredAt) || a.declaredSeq - b.declaredSeq),
    answered: [...answered.values()].sort((a, b) => a.answeredAt.localeCompare(b.answeredAt) || a.answeredSeq - b.answeredSeq),
  };
}
function dcEscape(text) {
  return String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
function dcOptionsHtml(d, answerPath) {
  if (!d.options.length) return "";
  if (!answerPath) {
    return '<div class="dc-options meta">options: '
      + d.options.map((o) => '<span class="dc-option">' + dcEscape(o.label) + "</span> (" + dcEscape(o.id) + ")"
        + (o.id === d.suggested ? " suggested" : "")).join(", ")
      + "</div>";
  }
  return '<div class="dc-answer">'
    + d.options.map((o) => '<button type="button" class="dc-choice' + (o.id === d.suggested ? " dc-suggested" : "")
      + '" data-dc-answer="1" data-decision="' + dcEscape(d.decision) + '" data-option="' + dcEscape(o.id)
      + '" data-label="' + dcEscape(o.label) + '">'
      + dcEscape(o.label) + (o.id === d.suggested ? " · suggested" : "") + "</button>").join(" ")
    + ' <span class="dc-status meta"></span></div>';
}
function decisionsBlockHtml(standing, answerPath) {
  if (!standing.open.length && !standing.answered.length) {
    return '<p class="empty">no decision stands open or answered in the fold.</p>';
  }
  const open = standing.open.map((d) =>
    '<div class="row decision-row" data-decision="' + dcEscape(d.decision) + '" data-state="open">'
    + '<span class="chip live">open</span> <strong>' + dcEscape(d.decision) + "</strong>"
    + ' <span class="meta">declared ' + dcEscape(d.declaredAt) + "</span>"
    + (d.suggested ? ' <span class="meta">suggested ' + dcEscape(d.suggested) + "</span>" : "")
    + '<div class="dc-question">' + dcEscape(d.question) + "</div>"
    + dcOptionsHtml(d, answerPath || null) + "</div>");
  const answered = standing.answered.map((d) =>
    '<div class="row decision-row" data-decision="' + dcEscape(d.decision) + '" data-state="answered">'
    + '<span class="chip ok">answered</span> <strong>' + dcEscape(d.decision) + "</strong>"
    + ' <span class="meta">option <span class="dc-option">' + dcEscape(d.option) + "</span></span>"
    + ' <span class="meta">answered in the panel ' + dcEscape(d.answeredAt) + "</span>"
    + ' <span class="meta">awaiting execution</span></div>');
  return open.concat(answered).join("");
}
`;
