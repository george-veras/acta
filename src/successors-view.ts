import type { LogRecord } from "./log.ts";

// The landing successor obligation as the Agora page shows it.
// Since front acta-pouso-sucessora a landing carries its successor
// as data: `successor` with `successorConvertBy`, or `noSuccessor`
// with the reason no front follows (examples/checkpoints.ts holds
// the reference config). This view reads the obligations from the
// log records alone, config-free like the explorer's fold, so the
// page can derive them in the browser from the records it embeds.
//
// Per landing in successor form, one obligation: the front whose
// landing owes it, the successor front, the conversion instant,
// the landing's seq and instant, and a state:
//   open       declared, not yet converted;
//   satisfied  a sessionDeclared naming the successor as its
//              session stands after the landing;
//   missed     a successorMissed names the obligation, by its
//              successor field, falling back to the
//              <successor>-conversion deadline name;
//   discharged a successorDischarged names the successor.
// Satisfaction stands ahead of discharge: the discharge guard sees
// only the landings slice and cannot refuse a discharge written
// after the conversion, so here such a discharge is moot. A late
// conversion after a miss reads satisfied, and a discharge after a
// miss reads discharged: the miss stays in the log as the record
// of the lapse, while the obligation stops standing.
//
// A landing in noSuccessor form opens no obligation: its reason
// stands on the landed record itself. A landing written before the
// rule carries no successor field and produces nothing: legacy is
// the absence of the field, never an invented obligation.
//
// One derivation, two forms, in the checkpoints-view discipline:
// the typed functions below, and SUCCESSORS_SCRIPT, their mirror
// together with the block renderer, the script text the Agora page
// embeds verbatim. The test suite pins the mirror against the
// typed form on the same records.

export type SuccessorState = "open" | "satisfied" | "missed" | "discharged";

export interface SuccessorObligation {
  front: string;
  successor: string;
  convertBy: string | null;
  landedSeq: number;
  landedAt: string;
  state: SuccessorState;
}

// A standing obligation (open or missed) as the board carries it.
// `since` is the age basis, the instant the landing that owes the
// successor committed; `sinceBasis` names it, the way AgoraWait
// names the basis of its own age.
export interface StandingSuccessor extends SuccessorObligation {
  since: string;
  sinceBasis: "landedAt";
}

export const CONVERSION_SUFFIX = "-conversion";

function asRecord(payload: unknown): Record<string, unknown> | null {
  return typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>)
    : null;
}

interface Tracked {
  obligation: SuccessorObligation;
  satisfied: boolean;
  missed: boolean;
  discharged: boolean;
}

export function successorObligations(records: LogRecord[]): SuccessorObligation[] {
  const tracked: Tracked[] = [];
  const landed = new Set<string>();
  for (const record of records) {
    const payload = asRecord(record.payload);
    if (!payload) continue;
    if (record.slice === "landings" && record.transition === "landed") {
      if (typeof payload.front !== "string" || landed.has(payload.front)) continue;
      landed.add(payload.front);
      if (typeof payload.successor !== "string" || !payload.successor) continue;
      tracked.push({
        obligation: {
          front: payload.front,
          successor: payload.successor,
          convertBy:
            typeof payload.successorConvertBy === "string" ? payload.successorConvertBy : null,
          landedSeq: record.seq,
          landedAt: record.at,
          state: "open",
        },
        satisfied: false,
        missed: false,
        discharged: false,
      });
      continue;
    }
    // Only the obligations already landed see this record: a
    // conversion counts only after the landing that owes it.
    for (const t of tracked) {
      const successor = t.obligation.successor;
      if (
        record.slice === "sessions" &&
        record.transition === "sessionDeclared" &&
        payload.session === successor
      ) {
        t.satisfied = true;
      }
      if (record.slice === "missed" && record.transition === "successorMissed") {
        const named =
          typeof payload.successor === "string"
            ? payload.successor === successor
            : payload.deadline === successor + CONVERSION_SUFFIX;
        if (named) t.missed = true;
      }
      if (
        record.slice === "landings" &&
        record.transition === "successorDischarged" &&
        payload.successor === successor
      ) {
        t.discharged = true;
      }
    }
  }
  return tracked.map((t) => ({
    ...t.obligation,
    state: t.satisfied ? "satisfied" : t.discharged ? "discharged" : t.missed ? "missed" : "open",
  }));
}

// The standing obligations, open and missed, oldest first.
export function standingSuccessors(records: LogRecord[]): StandingSuccessor[] {
  return successorObligations(records)
    .filter((o) => o.state === "open" || o.state === "missed")
    .map((o) => ({ ...o, since: o.landedAt, sinceBasis: "landedAt" as const }))
    .sort((a, b) => a.since.localeCompare(b.since) || a.landedSeq - b.landedSeq);
}

// The block's styles.
export const SUCCESSORS_CSS = `
  .successor-row .sc-age { font-weight: 600; }
  .successor-row .sc-late { color: #a11; }
`;

// The mirror of successorObligations and standingSuccessors, and
// the block renderer, as the script text the Agora page embeds.
// Names carry an sc prefix where they could collide with the
// page's own helpers.
export const SUCCESSORS_SCRIPT = `
const SC_CONVERSION_SUFFIX = "-conversion";
function scAsRecord(payload) {
  return typeof payload === "object" && payload !== null ? payload : null;
}
function successorObligations(records) {
  const tracked = [];
  const landed = new Set();
  for (const record of records) {
    const payload = scAsRecord(record.payload);
    if (!payload) continue;
    if (record.slice === "landings" && record.transition === "landed") {
      if (typeof payload.front !== "string" || landed.has(payload.front)) continue;
      landed.add(payload.front);
      if (typeof payload.successor !== "string" || !payload.successor) continue;
      tracked.push({
        obligation: {
          front: payload.front,
          successor: payload.successor,
          convertBy: typeof payload.successorConvertBy === "string" ? payload.successorConvertBy : null,
          landedSeq: record.seq,
          landedAt: record.at,
          state: "open",
        },
        satisfied: false,
        missed: false,
        discharged: false,
      });
      continue;
    }
    for (const t of tracked) {
      const successor = t.obligation.successor;
      if (record.slice === "sessions" && record.transition === "sessionDeclared" && payload.session === successor) {
        t.satisfied = true;
      }
      if (record.slice === "missed" && record.transition === "successorMissed") {
        const named = typeof payload.successor === "string"
          ? payload.successor === successor
          : payload.deadline === successor + SC_CONVERSION_SUFFIX;
        if (named) t.missed = true;
      }
      if (record.slice === "landings" && record.transition === "successorDischarged" && payload.successor === successor) {
        t.discharged = true;
      }
    }
  }
  return tracked.map((t) => ({
    ...t.obligation,
    state: t.satisfied ? "satisfied" : t.discharged ? "discharged" : t.missed ? "missed" : "open",
  }));
}
function standingSuccessors(records) {
  return successorObligations(records)
    .filter((o) => o.state === "open" || o.state === "missed")
    .map((o) => ({ ...o, since: o.landedAt, sinceBasis: "landedAt" }))
    .sort((a, b) => a.since.localeCompare(b.since) || a.landedSeq - b.landedSeq);
}
function scEscape(text) {
  return String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
function successorAge(since, now) {
  const ms = now - Date.parse(since);
  if (!(ms > 0)) return "0m";
  const minutes = Math.floor(ms / 60000);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days) return days + "d " + hours + "h";
  if (hours) return hours + "h " + (minutes % 60) + "m";
  return minutes + "m";
}
function successorsBlockHtml(standing, now) {
  if (!standing.length) return '<p class="empty">no successor obligation stands open in the fold.</p>';
  return standing.map((o) => {
    const late = o.state === "open" && o.convertBy && Date.parse(o.convertBy) < now;
    return '<div class="row successor-row" data-successor="' + scEscape(o.successor) + '" data-state="' + o.state + '">'
      + '<span class="chip ' + (o.state === "missed" ? "bad" : "live") + '">' + o.state + "</span>"
      + " <strong>" + scEscape(o.successor) + "</strong>"
      + ' <span class="meta">owed by the landing of ' + scEscape(o.front) + " (#" + o.landedSeq + ")</span>"
      + ' <span class="meta">convert by ' + (o.convertBy ? scEscape(o.convertBy) : "no instant declared") + "</span>"
      + (late ? ' <span class="sc-late">past due, not yet checked</span>' : "")
      + ' <span class="meta">age <span class="sc-age">' + successorAge(o.since, now) + "</span> since landed "
      + scEscape(o.since) + "</span></div>";
  }).join("");
}
`;
