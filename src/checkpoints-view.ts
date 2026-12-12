import type { LogRecord } from "./log.ts";

// A session's declared life as both reading surfaces show it: the
// checkpoints its brief declared, in declaration order, each one
// hit or missing, and the count of hit over declared. Since PR #15
// the sessions slice folds this (sessionDeclared, checkpointHit);
// this view reads it from the log records alone, config-free like
// the explorer's fold, so the explorer page and the Agora page can
// derive it in the browser from the records they embed.
//
// One derivation, two forms: sessionCheckpoints below is the typed
// form, and CHECKPOINTS_SCRIPT carries its mirror, together with
// the block renderer, as the one script text both page scripts
// embed verbatim. The pages therefore cannot part from each other,
// and the test suite pins the script's mirror against the typed
// form on the same records.
//
// The guards follow the slice's own: the first declaration of a
// session stands, a hit counts only for a declared session and a
// declared name, and a name hit twice keeps its first hit. The log
// only carries committed entries, so these guards only matter for
// a log that was written outside the operation config.

export interface CheckpointMark {
  name: string;
  hit: boolean;
  seq: number | null;
  at: string | null;
}

export interface SessionCheckpointsView {
  session: string;
  front: string | null;
  declaredSeq: number;
  checkpoints: CheckpointMark[];
  hitCount: number;
  declaredCount: number;
}

function asRecord(payload: unknown): Record<string, unknown> | null {
  return typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>)
    : null;
}

export function sessionCheckpoints(records: LogRecord[]): SessionCheckpointsView[] {
  const views = new Map<string, SessionCheckpointsView>();
  for (const record of records) {
    if (record.slice !== "sessions") continue;
    const payload = asRecord(record.payload);
    if (!payload || typeof payload.session !== "string") continue;
    if (record.transition === "sessionDeclared" && Array.isArray(payload.checkpoints)) {
      if (views.has(payload.session)) continue;
      const names = payload.checkpoints.filter(
        (name, i, all): name is string => typeof name === "string" && all.indexOf(name) === i,
      );
      views.set(payload.session, {
        session: payload.session,
        front: typeof payload.front === "string" ? payload.front : null,
        declaredSeq: record.seq,
        checkpoints: names.map((name) => ({ name, hit: false, seq: null, at: null })),
        hitCount: 0,
        declaredCount: names.length,
      });
    }
    if (record.transition === "checkpointHit" && typeof payload.checkpoint === "string") {
      const view = views.get(payload.session);
      const mark = view?.checkpoints.find((c) => c.name === payload.checkpoint);
      if (!view || !mark || mark.hit) continue;
      mark.hit = true;
      mark.seq = record.seq;
      mark.at = record.at;
      view.hitCount += 1;
    }
  }
  return [...views.values()];
}

// The block's styles, shared by both pages.
export const CHECKPOINTS_CSS = `
  .checkpoints-block { margin: 0.35rem 0 0.2rem 0.2rem; font-size: 0.84rem; }
  .checkpoints-block ol { margin: 0.2rem 0 0; padding-left: 1.6rem; }
  .checkpoints-block li { padding: 0.05rem 0; }
  .checkpoints-block .cp-hit { color: #14661e; }
  .checkpoints-block .cp-missing { color: #a11; }
  .checkpoints-block .cp-count { font-weight: 600; }
`;

// The mirror of sessionCheckpoints and the block renderer, as the
// script text both pages embed. Names carry a cp prefix so they
// cannot collide with either page's own helpers.
export const CHECKPOINTS_SCRIPT = `
function cpAsRecord(payload) {
  return typeof payload === "object" && payload !== null ? payload : null;
}
function sessionCheckpoints(records) {
  const views = new Map();
  for (const record of records) {
    if (record.slice !== "sessions") continue;
    const payload = cpAsRecord(record.payload);
    if (!payload || typeof payload.session !== "string") continue;
    if (record.transition === "sessionDeclared" && Array.isArray(payload.checkpoints)) {
      if (views.has(payload.session)) continue;
      const names = payload.checkpoints.filter(
        (name, i, all) => typeof name === "string" && all.indexOf(name) === i,
      );
      views.set(payload.session, {
        session: payload.session,
        front: typeof payload.front === "string" ? payload.front : null,
        declaredSeq: record.seq,
        checkpoints: names.map((name) => ({ name, hit: false, seq: null, at: null })),
        hitCount: 0,
        declaredCount: names.length,
      });
    }
    if (record.transition === "checkpointHit" && typeof payload.checkpoint === "string") {
      const view = views.get(payload.session);
      const mark = view ? view.checkpoints.find((c) => c.name === payload.checkpoint) : undefined;
      if (!view || !mark || mark.hit) continue;
      mark.hit = true;
      mark.seq = record.seq;
      mark.at = record.at;
      view.hitCount += 1;
    }
  }
  return [...views.values()];
}
function cpEscape(text) {
  return String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
function checkpointsBlockHtml(view) {
  const items = view.checkpoints.map((mark) => mark.hit
    ? '<li class="cp-hit">' + cpEscape(mark.name) + ' <span class="meta">hit at #' + mark.seq
      + (mark.at ? " · " + cpEscape(mark.at) : "") + "</span></li>"
    : '<li class="cp-missing">' + cpEscape(mark.name) + ' <span class="meta">missing</span></li>',
  ).join("");
  return '<div class="checkpoints-block" data-session="' + cpEscape(view.session) + '">'
    + '<div class="meta">checkpoints: <span class="cp-count">' + view.hitCount + " of "
    + view.declaredCount + " hit</span>"
    + (view.front ? " · front " + cpEscape(view.front) : "")
    + " · declared at #" + view.declaredSeq + "</div>"
    + "<ol>" + items + "</ol></div>";
}
`;
