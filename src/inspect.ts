import { existsSync, readFileSync } from "node:fs";
import { Log, type LogRecord } from "./log.ts";

// The Corpus inspector: a read over an operation log, nothing
// more. It folds the log (and the deadline registry that persists
// beside it, "<log>.deadlines.json") into the state of the
// sessions the log names: who deposited, whose deposit was
// verified, whose verification failed, and what became of each
// registered deadline. It never writes to the log and never
// proposes a transition; it is the reading surface the SPEC's
// replay already promises, shaped for the launcher operation of
// S5: one card per session, one line per deadline.
//
// The fold trusts the log over the registry's stored status, the
// same rule the store itself keeps: satisfaction is derived from
// the log, so a registry whose status went stale beside a moving
// log cannot mislead the reader. A deadline the log proves
// satisfied or expired is reported so; the registry contributes
// the registrations (name, due time, awaited transition), which
// are the embedder's act and never enter the log as records.
//
// A landing record (the `landed` transition, seat `coordinator`)
// is a second kind of fact the fold keeps: the coordinator landed
// the front by hand, so no session deposited and no verdict will
// ever come. The landing stands on the front's card beside the
// deposit state, never in place of it: a front that landed by
// hand still reads not-deposited in the deposit column, which is
// the truth, and carries the landing, with its merge commit,
// next to it.
//
// Work records (the `workDeclared`, `workDeposited` and
// `actRecorded` transitions, seat `coordinator`) are the third
// kind of fact: the work the fleet's sessions never see, done by
// agents the coordinator spawned on her own engine and by the
// coordinator herself. A declaration names the worker, its class
// and the front it serves, and stands open until its deposit
// names the artifact delivered; an instantaneous desk act (a
// delivery, a plan landing, a correction's discharge) is a
// single `actRecorded` record instead of a pair. The fold keeps
// every work record on the card of the front it serves and in
// the work list, so a declaration whose deposit never came is
// as visible as a session that never deposited.
//
// Declarations and checkpoint hits (the `sessionDeclared` and
// `checkpointHit` transitions, seat `launcher`) are the session's
// declared life between its launch and its deposit. The birth
// entry names the checkpoints its brief declared at pricing time;
// each hit claims one of them. The fold keeps the first
// declaration of a session on its card, with every hit inside the
// declared set and its instant, the declared names still missing,
// and the instant of the last record that names the session, so a
// stall reads as state before the deadline expires. A name outside
// the declared set, or a second hit of the same name, never enters
// the card: the guard refuses it at write time, and the fold keeps
// the same rule for a log written without that guard.

export interface InspectedDeposit {
  seq: number;
  at: string;
  seat: string;
  report?: string;
  head?: string;
}

export interface InspectedLanding {
  seq: number;
  at: string;
  seat: string;
  pr: string;
  merge: string;
  detail?: string;
}

export type InspectedVerdict = "verified" | "failed" | "pending" | "not-deposited";

export type InspectedWorkStatus = "declared" | "deposited" | "recorded" | "discharged";

export interface InspectedWork {
  task: string | null;
  kind: string | null;
  worker?: string;
  workerClass?: string;
  front?: string;
  status: InspectedWorkStatus;
  artifact?: string;
  detail?: string;
  seat: string;
  declaredSeq?: number;
  declaredAt?: string;
  closedSeq?: number;
  closedAt?: string;
  outcome?: string;
  completedBy?: string;
  reason?: string;
}

export interface InspectedCheckpointHit {
  checkpoint: string;
  seq: number;
  at: string;
  seat: string;
}

export interface InspectedCheckpoints {
  front?: string;
  declared: string[];
  band?: string;
  ceiling?: number;
  declaredSeq: number;
  declaredAt: string;
  hits: InspectedCheckpointHit[];
  missing: string[];
  lastActivityAt: string;
}

export interface InspectedSession {
  session: string;
  deposit: InspectedDeposit | null;
  verdict: InspectedVerdict;
  verdictAt?: string;
  verdictSeat?: string;
  verificationError?: string;
  landing: InspectedLanding | null;
  deadlines: InspectedDeadline[];
  work: InspectedWork[];
  checkpoints: InspectedCheckpoints | null;
}

export type InspectedDeadlineStatus = "satisfied" | "missed" | "open";

export interface InspectedDeadline {
  name: string;
  status: InspectedDeadlineStatus;
  dueAt?: string;
  awaiting?: string;
  expiryTransition?: string;
  seat?: string;
  session?: string;
  resolvedAt?: string;
}

// One registration as the store persists it beside the log
// (src/store.ts, DeadlineRecord): the declaration plus the
// version it was registered against and the store's own status.
// The fold re-derives the status from the log; the stored one is
// read only as the fallback for a deadline no log record resolves.
interface DeadlineRegistration {
  name: string;
  dueAt: string;
  awaiting: string;
  matchPayload?: Record<string, unknown>;
  expiryTransition: string;
  seat: string;
  payload?: unknown;
  registeredAtVersion: number;
  status: "open" | "satisfied" | "expired";
  resolvedAtVersion?: number;
}

export interface Inspection {
  logPath: string;
  entries: number;
  records: LogRecord[];
  sessions: InspectedSession[];
  deadlines: InspectedDeadline[];
  work: InspectedWork[];
}

function asRecord(payload: unknown): Record<string, unknown> | null {
  return typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>)
    : null;
}

function stringField(payload: unknown, key: string): string | undefined {
  const record = asRecord(payload);
  const value = record?.[key];
  return typeof value === "string" ? value : undefined;
}

function stringArrayField(payload: unknown, key: string): string[] | undefined {
  const value = asRecord(payload)?.[key];
  return Array.isArray(value) && value.every((item) => typeof item === "string")
    ? [...(value as string[])]
    : undefined;
}

// Shallow payload matching, the store's own rule for deadline
// satisfaction (src/store.ts): every key of the declared subset
// must be present in the record's payload with a deeply equal
// value; no subset means any commit of the awaited transition
// satisfies.
function payloadMatches(payload: unknown, subset?: Record<string, unknown>): boolean {
  if (!subset) return true;
  const record = asRecord(payload);
  if (!record) return false;
  return Object.entries(subset).every(
    ([key, value]) => JSON.stringify(record[key]) === JSON.stringify(value),
  );
}

export function readDeadlineRegistry(logPath: string): DeadlineRegistration[] {
  const path = logPath + ".deadlines.json";
  if (!existsSync(path)) return [];
  const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<
    string,
    DeadlineRegistration
  >;
  return Object.values(parsed);
}

// Fold a log (and, when given, its deadline registrations) into
// the sessions and deadlines it proves. Sessions appear in the
// order the log first names them; a session known only from a
// deadline's match (the deposit that never came) still earns its
// card, with no deposit and the deadline standing on it.
export function foldLog(
  logPath: string,
  records: LogRecord[],
  registrations: DeadlineRegistration[] = [],
): Inspection {
  const sessions = new Map<string, InspectedSession>();
  const sessionOf = (name: string): InspectedSession => {
    let found = sessions.get(name);
    if (!found) {
      found = {
        session: name,
        deposit: null,
        verdict: "not-deposited",
        landing: null,
        deadlines: [],
        work: [],
        checkpoints: null,
      };
      sessions.set(name, found);
    }
    return found;
  };

  const work: InspectedWork[] = [];
  const workByTask = new Map<string, InspectedWork>();

  for (const record of records) {
    const session = stringField(record.payload, "session");
    if (record.transition === "sessionDeclared" && session) {
      const card = sessionOf(session);
      const declared = stringArrayField(record.payload, "checkpoints");
      if (!card.checkpoints && declared) {
        const ceiling = asRecord(record.payload)?.ceiling;
        const front = stringField(record.payload, "front");
        const band = stringField(record.payload, "band");
        card.checkpoints = {
          ...(front ? { front } : {}),
          declared,
          ...(band ? { band } : {}),
          ...(typeof ceiling === "number" ? { ceiling } : {}),
          declaredSeq: record.seq,
          declaredAt: record.at,
          hits: [],
          missing: [...declared],
          lastActivityAt: record.at,
        };
      }
    } else if (record.transition === "checkpointHit" && session) {
      const declaration = sessions.get(session)?.checkpoints;
      const checkpoint = stringField(record.payload, "checkpoint");
      if (
        declaration &&
        checkpoint &&
        declaration.declared.includes(checkpoint) &&
        !declaration.hits.some((h) => h.checkpoint === checkpoint)
      ) {
        declaration.hits.push({ checkpoint, seq: record.seq, at: record.at, seat: record.seat });
        declaration.missing = declaration.missing.filter((name) => name !== checkpoint);
      }
    } else if (record.transition === "deposit" && session) {
      const card = sessionOf(session);
      if (!card.deposit) {
        card.deposit = {
          seq: record.seq,
          at: record.at,
          seat: record.seat,
          report: stringField(record.payload, "report"),
          head: stringField(record.payload, "head"),
        };
        if (card.verdict === "not-deposited") card.verdict = "pending";
      }
    } else if (record.transition === "verified" && session) {
      const card = sessionOf(session);
      if (card.verdict === "pending" || card.verdict === "not-deposited") {
        card.verdict = "verified";
        card.verdictAt = record.at;
        card.verdictSeat = record.seat;
      }
    } else if (record.transition === "verificationFailed" && session) {
      const card = sessionOf(session);
      if (card.verdict === "pending" || card.verdict === "not-deposited") {
        card.verdict = "failed";
        card.verdictAt = record.at;
        card.verdictSeat = record.seat;
        card.verificationError = stringField(record.payload, "error");
      }
    } else if (
      record.transition === "workDeclared" ||
      record.transition === "workDeposited" ||
      record.transition === "workDischarged" ||
      record.transition === "actRecorded"
    ) {
      // Work records: a declaration opens a task, a deposit
      // closes it with the artifact delivered, a discharge closes
      // it as dead (superseded by a named successor, or abandoned
      // under its own name, never as done), and an act is a
      // single closed record. The fold keeps the first
      // declaration of a task and the first deposit that closes
      // it, as it does for deposits and landings; a deposit
      // whose declaration the log does not carry still stands,
      // as its own entry, never silently dropped. Every record
      // also stands on the card of the front it serves.
      if (record.transition === "workDeclared") {
        const task = stringField(record.payload, "task");
        if (task && !workByTask.has(task)) {
          const entry: InspectedWork = {
            task,
            kind: null,
            worker: stringField(record.payload, "worker"),
            workerClass: stringField(record.payload, "class"),
            front: stringField(record.payload, "front"),
            status: "declared",
            detail: stringField(record.payload, "detail"),
            seat: record.seat,
            declaredSeq: record.seq,
            declaredAt: record.at,
          };
          workByTask.set(task, entry);
          work.push(entry);
          if (entry.front) sessionOf(entry.front).work.push(entry);
        }
      } else if (record.transition === "workDeposited") {
        const task = stringField(record.payload, "task");
        if (task) {
          let entry = workByTask.get(task);
          if (!entry) {
            entry = {
              task,
              kind: null,
              front: stringField(record.payload, "front"),
              status: "deposited",
              seat: record.seat,
            };
            workByTask.set(task, entry);
            work.push(entry);
            if (entry.front) sessionOf(entry.front).work.push(entry);
          }
          if (entry.status === "declared" || entry.declaredSeq === undefined) {
            entry.status = "deposited";
            entry.artifact = stringField(record.payload, "artifact");
            entry.detail ??= stringField(record.payload, "detail");
            entry.closedSeq = record.seq;
            entry.closedAt = record.at;
          }
        }
      } else if (record.transition === "workDischarged") {
        const task = stringField(record.payload, "task");
        const entry = task ? workByTask.get(task) : undefined;
        if (entry && entry.status === "declared") {
          entry.status = "discharged";
          entry.outcome = stringField(record.payload, "outcome");
          entry.completedBy = stringField(record.payload, "completedBy");
          entry.reason = stringField(record.payload, "reason");
          entry.closedSeq = record.seq;
          entry.closedAt = record.at;
        }
      } else {
        const entry: InspectedWork = {
          task: null,
          kind: stringField(record.payload, "kind") ?? null,
          front: stringField(record.payload, "front"),
          status: "recorded",
          artifact: stringField(record.payload, "artifact"),
          detail: stringField(record.payload, "detail"),
          seat: record.seat,
          closedSeq: record.seq,
          closedAt: record.at,
        };
        work.push(entry);
        if (entry.front) sessionOf(entry.front).work.push(entry);
      }
    } else if (record.transition === "landed") {
      // A landing names its front, not a session: the front may
      // have no deposit and no deadline, and still earns its
      // card, with the landing standing beside the empty deposit
      // state. The config's guard refuses a second landing for
      // the same front; the fold keeps the first it reads, as it
      // does for deposits.
      const front = stringField(record.payload, "front");
      if (front) {
        const card = sessionOf(front);
        if (!card.landing) {
          card.landing = {
            seq: record.seq,
            at: record.at,
            seat: record.seat,
            pr: stringField(record.payload, "pr") ?? "",
            merge: stringField(record.payload, "merge") ?? "",
            detail: stringField(record.payload, "detail"),
          };
        }
      }
    }
    // Last activity: any record that names a declared session
    // (its hits, its deposit, its verdict) moves the card's clock.
    const active = session ? sessions.get(session)?.checkpoints : undefined;
    if (active) active.lastActivityAt = record.at;
  }

  const deadlines: InspectedDeadline[] = [];
  const byName = new Map<string, InspectedDeadline>();
  const expiryRecordOf = (registration: DeadlineRegistration): LogRecord | undefined =>
    records.find(
      (record) =>
        record.transition === registration.expiryTransition &&
        stringField(record.payload, "deadline") === registration.name,
    );

  for (const registration of registrations) {
    const deadline: InspectedDeadline = {
      name: registration.name,
      status: "open",
      dueAt: registration.dueAt,
      awaiting: registration.awaiting,
      expiryTransition: registration.expiryTransition,
      seat: registration.seat,
    };
    const matchSession = registration.matchPayload
      ? stringField(registration.matchPayload, "session")
      : undefined;
    if (matchSession) deadline.session = matchSession;
    const expiry = expiryRecordOf(registration);
    if (expiry) {
      deadline.status = "missed";
      deadline.resolvedAt = expiry.at;
      deadline.session ??= stringField(expiry.payload, "session");
    } else {
      const satisfying = records.find(
        (record) =>
          record.transition === registration.awaiting &&
          record.version > registration.registeredAtVersion &&
          payloadMatches(record.payload, registration.matchPayload),
      );
      if (satisfying) {
        deadline.status = "satisfied";
        deadline.resolvedAt = satisfying.at;
      } else if (registration.status === "satisfied") {
        deadline.status = "satisfied";
      } else if (registration.status === "expired") {
        deadline.status = "missed";
      }
    }
    deadlines.push(deadline);
    byName.set(deadline.name, deadline);
  }

  // An expiry the registry does not know (a log carried without
  // its sidecar, or a registry lost): the record alone still
  // proves the deadline was missed, under its own name.
  for (const record of records) {
    const name = stringField(record.payload, "deadline");
    if (!name || byName.has(name)) continue;
    if (record.transition === "deposit" || record.transition === "verified") continue;
    if (record.transition === "verificationFailed") continue;
    const deadline: InspectedDeadline = {
      name,
      status: "missed",
      expiryTransition: record.transition,
      seat: record.seat,
      resolvedAt: record.at,
      session: stringField(record.payload, "session"),
    };
    deadlines.push(deadline);
    byName.set(name, deadline);
  }

  for (const deadline of deadlines) {
    if (deadline.session) sessionOf(deadline.session).deadlines.push(deadline);
  }

  return {
    logPath,
    entries: records.length,
    records,
    sessions: [...sessions.values()],
    deadlines,
    work,
  };
}

// Read a log and its registry from disk and fold them.
export function inspectLog(logPath: string): Inspection {
  const records = new Log(logPath).readAll();
  return foldLog(logPath, records, readDeadlineRegistry(logPath));
}

// The inspector's fold as the serve mode's state contract
// supplies it: the folded state without the raw records, which
// the log itself already carries for any client that wants
// them.
export function inspectFoldedState(logPath: string): { entries: number; state: unknown } {
  const { records: _records, ...folded } = inspectLog(logPath);
  return { entries: folded.entries, state: folded };
}

function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function subjectOf(record: LogRecord): string {
  const session = stringField(record.payload, "session");
  if (session) return session;
  const task = stringField(record.payload, "task");
  if (task) return task;
  const front = stringField(record.payload, "front");
  if (front) return front;
  const deadline = stringField(record.payload, "deadline");
  if (deadline) return `deadline: ${deadline}`;
  return "";
}

function dischargedLine(entry: InspectedWork): string {
  return (
    `<p>discharged: ${esc(entry.outcome ?? "")}` +
    (entry.completedBy ? `, the work was done by ${esc(entry.completedBy)}` : ", nobody did the work") +
    `, recorded ${esc(entry.closedAt ?? "")}</p>` +
    (entry.reason ? `<p>reason: ${esc(entry.reason)}</p>` : "")
  );
}

function workLine(entry: InspectedWork): string {
  if (entry.status === "recorded") {
    return (
      `<p>act: ${esc(entry.kind ?? "")}, recorded ${esc(entry.closedAt ?? "")}, seat ${esc(entry.seat)}` +
      (entry.artifact ? `, artifact: ${esc(entry.artifact)}` : "") +
      `</p>`
    );
  }
  const head =
    `<p>work: task ${esc(entry.task ?? "")}` +
    (entry.worker ? `, worker ${esc(entry.worker)}` : "") +
    (entry.workerClass ? ` (${esc(entry.workerClass)})` : "") +
    (entry.declaredAt ? `, declared ${esc(entry.declaredAt)}` : "") +
    `</p>`;
  if (entry.status === "deposited") {
    return (
      head +
      `<p>deposit: ${esc(entry.artifact ?? "")}, recorded ${esc(entry.closedAt ?? "")}</p>`
    );
  }
  if (entry.status === "discharged") return head + dischargedLine(entry);
  return head + `<p>deposit: none recorded, the declaration stands open</p>`;
}

// Render the folded state as one self-contained page: no external
// assets, no scripts, three views in order (timeline, waves,
// deadlines), the log path and the entry count at the head. The
// design is the state, stated plainly; a gap (a session that
// never deposited, a deadline missed) stands at the same size as
// a success, because the gap is what the page is for.
export function renderInspectHtml(inspection: Inspection): string {
  const timeline = [...inspection.records]
    .reverse()
    .map((record) => {
      const head = stringField(record.payload, "head");
      return [
        `<tr><td>${record.seq}</td><td>${esc(record.at)}</td><td>${esc(record.seat)}</td>`,
        `<td>${esc(record.transition)}</td><td>${esc(subjectOf(record))}</td>`,
        `<td>${head ? esc(head) : ""}</td></tr>`,
      ].join("");
    })
    .join("\n");

  const waves =
    inspection.sessions.length === 0
      ? `<p class="empty">The log names no sessions.</p>`
      : inspection.sessions
          .map((card) => {
            const lines: string[] = [`<h3>${esc(card.session)}</h3>`];
            if (card.deposit) {
              lines.push(
                `<p>deposit: seq ${card.deposit.seq}, ${esc(card.deposit.at)}, seat ${esc(card.deposit.seat)}</p>`,
              );
              if (card.deposit.head) lines.push(`<p>head: ${esc(card.deposit.head)}</p>`);
              if (card.deposit.report) lines.push(`<p>report: ${esc(card.deposit.report)}</p>`);
            } else {
              lines.push(`<p>deposit: none recorded</p>`);
            }
            if (card.verdict === "verified") {
              lines.push(`<p>verdict: verified, ${esc(card.verdictAt ?? "")}</p>`);
            } else if (card.verdict === "failed") {
              lines.push(`<p>verdict: verification failed, ${esc(card.verdictAt ?? "")}</p>`);
              if (card.verificationError) {
                lines.push(`<p>error: ${esc(card.verificationError)}</p>`);
              }
            } else if (card.verdict === "pending") {
              lines.push(`<p>verdict: pending, no verdict recorded</p>`);
            } else {
              lines.push(`<p>verdict: none, the deposit never came</p>`);
            }
            if (card.landing) {
              lines.push(
                `<p>landing: merged as PR ${esc(card.landing.pr)}, merge commit ${esc(card.landing.merge)}, recorded ${esc(card.landing.at)}, seat ${esc(card.landing.seat)}</p>`,
              );
            }
            for (const entry of card.work) {
              lines.push(workLine(entry));
            }
            for (const deadline of card.deadlines) {
              lines.push(`<p>deadline ${esc(deadline.name)}: ${deadline.status}</p>`);
            }
            return `<section class="card">\n${lines.join("\n")}\n</section>`;
          })
          .join("\n");

  const workView =
    inspection.work.length === 0
      ? `<p class="empty">The log names no coordinator work.</p>`
      : inspection.work
          .map((entry) => {
            const lines: string[] = [
              `<h3>${esc(entry.task ?? entry.kind ?? "")}</h3>`,
              `<p>status: ${entry.status}` +
                (entry.front ? `, front: ${esc(entry.front)}` : "") +
                (entry.worker ? `, worker: ${esc(entry.worker)}` : "") +
                (entry.workerClass ? ` (${esc(entry.workerClass)})` : "") +
                `, seat ${esc(entry.seat)}</p>`,
            ];
            if (entry.declaredAt) {
              lines.push(`<p>declared: seq ${entry.declaredSeq}, ${esc(entry.declaredAt)}</p>`);
            }
            if (entry.status === "deposited") {
              lines.push(
                `<p>deposit: ${esc(entry.artifact ?? "")}, recorded ${esc(entry.closedAt ?? "")}</p>`,
              );
            } else if (entry.status === "recorded") {
              lines.push(
                `<p>artifact: ${esc(entry.artifact ?? "")}, recorded ${esc(entry.closedAt ?? "")}</p>`,
              );
            } else if (entry.status === "discharged") {
              lines.push(dischargedLine(entry));
            } else {
              lines.push(`<p>deposit: none recorded, the declaration stands open</p>`);
            }
            if (entry.detail) lines.push(`<p>detail: ${esc(entry.detail)}</p>`);
            return `<section class="card">\n${lines.join("\n")}\n</section>`;
          })
          .join("\n");

  const deadlinesView =
    inspection.deadlines.length === 0
      ? `<p class="empty">This log records no deadlines: no registrations stand beside it and no expiry transition appears in it.</p>`
      : [
          `<table>`,
          `<tr><th>deadline</th><th>due</th><th>awaiting</th><th>status</th><th>resolved</th></tr>`,
          ...inspection.deadlines.map(
            (deadline) =>
              `<tr><td>${esc(deadline.name)}</td><td>${esc(deadline.dueAt ?? "")}</td>` +
              `<td>${esc(deadline.awaiting ?? "")}</td><td>${deadline.status}</td>` +
              `<td>${esc(deadline.resolvedAt ?? "")}</td></tr>`,
          ),
          `</table>`,
        ].join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>acta inspect: ${esc(inspection.logPath)}</title>
<style>
  body { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
         margin: 2rem auto; max-width: 64rem; padding: 0 1rem; color: #1a1a1a;
         background: #fdfdfc; line-height: 1.45; }
  h1 { font-size: 1.25rem; font-weight: 600; }
  h2 { font-size: 1.05rem; font-weight: 600; margin-top: 2.5rem;
       border-bottom: 1px solid #d8d8d2; padding-bottom: 0.3rem; }
  h3 { font-size: 0.95rem; font-weight: 600; margin: 0 0 0.4rem; }
  p { margin: 0.2rem 0; }
  .meta { color: #555; }
  table { border-collapse: collapse; width: 100%; font-size: 0.85rem; }
  th, td { text-align: left; padding: 0.3rem 0.5rem; border-bottom: 1px solid #e4e4de;
           vertical-align: top; word-break: break-all; }
  th { font-weight: 600; color: #444; }
  .card { border: 1px solid #d8d8d2; padding: 0.8rem 1rem; margin: 0.8rem 0;
          font-size: 0.9rem; }
  .empty { color: #555; }
</style>
</head>
<body>
<h1>acta inspect</h1>
<p class="meta">log: ${esc(inspection.logPath)}</p>
<p class="meta">entries: ${inspection.entries}</p>
<p class="meta">sessions: ${inspection.sessions.length}; deadlines: ${inspection.deadlines.length}; work: ${inspection.work.length}</p>

<h2>Timeline</h2>
<table>
<tr><th>seq</th><th>at</th><th>seat</th><th>transition</th><th>subject</th><th>head</th></tr>
${timeline}
</table>

<h2>Waves</h2>
${waves}

<h2>Work</h2>
${workView}

<h2>Deadlines</h2>
${deadlinesView}
</body>
</html>
`;
}
