import { defineActa, type ApplyMeta } from "../src/index.ts";
import {
  MissedState,
  missedApply,
  WorkDeclaredInput,
  WorkDepositedInput,
  WorkState,
  missCharges,
  workTransitions,
  type MissStampLike,
} from "./coordinator-watch.ts";
import {
  WaitDeclaredInput,
  WaitGateOpenedInput,
  WaitsState,
  applyWaitDeclared,
  applyWaitGateOpened,
  applyWaitResolved,
  evaluateWaits,
  guardWaitDeclared,
  guardWaitGateOpened,
  guardWaitResolved,
  readWaits,
  zonedInstant,
  type LogFact,
  type ObservedMechanism,
  type Waits,
} from "./waits.ts";

// Adjudicated and partial closures, gates in the state, and the
// verification that delivered a verdict and cannot close
// (2026-12-21, the closures and gates front, George's decisions of
// 2026-12-19). The cases came from the reference operation's own
// log, and they are worth stating because every guard below is
// shaped by one of them.
//
// Three declarations stood red for days although their work had
// landed. The sessions died between the work and the deposit, the
// watcher wrote its misses, the coordinator adjudicated all three
// in prose, and the fold still had no exit that told the truth:
// workDeposited would have faked an act the session never did, and
// workDischarged only admits superseded or abandoned, which is not
// what happened either. Two of the three landings stand under a
// different front name than the declaration, so a guard demanding
// the names match would make the honest exit unreachable in two
// thirds of the founding cases. A fourth declaration had no
// deadline, no miss and no session report at all, and still
// finished, which is why adjudication demands terminal evidence
// instead of demanding a book the case never had.
//
// The work slice here carries three things together on purpose:
// the records, the waits, and the facts (landings, deposits,
// closures, resolutions, each with the record's own seq). One
// slice is what lets a partial closure create the closure and the
// remainder's wait in one apply, and what lets a landing clear
// the wait that was waiting on it in the same record that lands
// it. Splitting them would turn both acts into two commits with a
// window between them, and the window is the defect. The waits
// fold itself is the one from examples/waits.ts, unchanged; this
// configuration only feeds it facts.
//
// What this front deliberately does not build: open pull requests
// and landing turns in the state, a scheduler's jobs, a general
// condition engine over the outside world, capacity and
// readiness, and dispatch with session identity. The gate
// condition carries front and task in fields so the readiness
// front can consume it later without redesigning the wait.

type Rec = Record<string, any>;

export interface Fact extends LogFact {}

export interface ClosuresWork {
  records: Rec[];
  waits: Waits;
  facts: Fact[];
}

const recordsSchema = structuredClone(WorkState.properties.records) as Rec;
recordsSchema.items.properties.status.enum = [
  ...recordsSchema.items.properties.status.enum,
  "adjudicated",
  "partially-closed",
];
recordsSchema.items.properties.outcome.enum = [
  ...recordsSchema.items.properties.outcome.enum,
  "completed-without-deposit",
  "partial",
];

export const ClosuresWorkState = {
  type: "object",
  required: ["records", "waits", "facts"],
  additionalProperties: false,
  properties: {
    records: recordsSchema,
    waits: WaitsState,
    facts: {
      type: "array",
      items: {
        type: "object",
        required: ["transition", "seq", "at", "fields"],
        additionalProperties: false,
        properties: {
          transition: { type: "string" },
          seq: { type: "number" },
          at: { type: "string" },
          fields: { type: "object" },
        },
      },
    },
  },
};

function declarationOf(work: ClosuresWork, task: string): Rec | undefined {
  return work.records.find((r) => r.task === task && r.status !== "missed");
}

function stringFields(payload: Rec): Record<string, string> {
  const fields: Record<string, string> = {};
  for (const [k, v] of Object.entries(payload)) if (typeof v === "string") fields[k] = v;
  return fields;
}

// Names are compared normalized, never as typed (fix G-B,
// staging of 2026-12-22). The guard against a session certifying
// its own silence compared adjudicator and worker with exact
// string equality, so "S1" and " s1" both adjudicated worker
// "s1". Trim and case are presentation, not identity: two names
// that differ only by them are the same name to every guard here.
export function normalizedName(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function sameName(a: unknown, b: unknown): boolean {
  const na = normalizedName(a);
  return na !== "" && na === normalizedName(b);
}

// The newest instant this slice itself knows, read from the
// facts and the records (declaredAt, missedAt, depositedAt,
// dischargedAt, verdict and adjudication instants, wait stamps).
// A guard is pure over the log: the commit context it receives
// (src/config.ts GuardContext) carries seat, transition, version
// and state, but no commit instant, so the slice is the newest
// clock a guard can honestly read. An instant read from an
// outside source (a launcher exit record, a verdict on disk) is
// legitimately later than everything already in the slice,
// because the act that read it is the act proposing now; the
// founding cases prove the gap is real (the 2954 session ended
// three days after the last instant its slice knew, the 192
// verdict fifteen minutes after). So the future refusal below
// fires only past a named tolerance: an instant further ahead
// than this cannot be a late reading of a real event, it is a
// date nobody has lived yet. The exact check belongs to the day
// GuardContext carries the commit instant; until then the
// tolerance is the honest form of the rule, stated here instead
// of hidden in a comparison.
export const FUTURE_INSTANT_TOLERANCE_MS = 7 * 24 * 60 * 60 * 1000;

export function latestKnownMs(work: ClosuresWork): number {
  let max = Number.NEGATIVE_INFINITY;
  const consider = (v: unknown) => {
    if (typeof v !== "string") return;
    const ms = Date.parse(v);
    if (!Number.isNaN(ms) && ms > max) max = ms;
  };
  for (const f of work.facts ?? []) consider(f.at);
  for (const r of work.records ?? []) {
    consider(r.declaredAt);
    consider(r.missedAt);
    consider(r.depositedAt);
    consider(r.dischargedAt);
    if (r.verification) {
      consider(r.verification.verdictAt);
      consider(r.verification.recordedAt);
    }
    if (r.adjudication) consider(r.adjudication.at);
    if (r.partial) consider(r.partial.at);
  }
  for (const w of [...(work.waits?.open ?? []), ...(work.waits?.resolved ?? [])]) {
    consider((w as Rec).declaredAt);
    consider((w as Rec).resolvedAt);
  }
  return max;
}

// Refuses an instant that stands further into the future than
// the tolerance past the newest instant the slice knows. Returns
// the reason, or null when the instant is admissible.
export function futureInstantProblem(work: ClosuresWork, label: string, value: string): string | null {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return null; // the zoned-instant check names this case
  const latest = latestKnownMs(work);
  if (!Number.isFinite(latest)) return null;
  if (ms - latest > FUTURE_INSTANT_TOLERANCE_MS) {
    return `${label} at "${value}", which stands more than ${FUTURE_INSTANT_TOLERANCE_MS / (24 * 60 * 60 * 1000)} days past the newest instant this log knows (${new Date(latest).toISOString()}); an event that has not happened yet proves nothing about work that already stood`;
  }
  return null;
}

// Every fact-writing apply ends here: the fact joins the list the
// guards cite by seq, and the waits fold reads it in the same act,
// so no hand has to remember a wait whose landing already came.
function withFact(work: ClosuresWork, fact: Fact): ClosuresWork {
  if (work.facts.some((f) => f.seq === fact.seq)) return work;
  return { ...work, facts: [...work.facts, fact], waits: evaluateWaits(work.waits, fact) };
}

function factOf(transition: string, payload: Rec, meta: ApplyMeta, extra: Rec = {}): Fact {
  return { transition, seq: meta.seq, at: meta.at, fields: stringFields({ ...payload, ...extra }) };
}

function missedStamps(context?: { state: Record<string, unknown> }): MissStampLike[] {
  return ((context?.state?.["missed"] as Rec | undefined)?.stamped ?? []) as MissStampLike[];
}

// The miss that charges this declaration and followed it, whether
// the watcher wrote it beside the task or in the missed slice.
// Sequence matters as much as identity: a miss from before the
// declaration is an earlier session's death, and a continuation
// never inherits its mother's miss, because the mother's miss
// charges the mother and stands before the continuation existed.
function ownMiss(work: ClosuresWork, found: Rec, stamps: MissStampLike[]): Rec | undefined {
  const beside = work.records.find(
    (r) => r.task === found.task && r.status === "missed" && (r.missedSeq ?? 0) > (found.declaredSeq ?? 0),
  );
  if (beside) return { kind: "work-missed", seq: beside.missedSeq, at: beside.missedAt, dueAt: beside.dueAt };
  const stamp = stamps.find((m) => m.seq > (found.declaredSeq ?? 0) && missCharges(m, found as any));
  return stamp ? { kind: "deposit-missed", seq: stamp.seq, at: stamp.at, deadline: stamp.deadline } : undefined;
}

export const ClosuresDeclaredInput = {
  ...WorkDeclaredInput,
  properties: {
    ...WorkDeclaredInput.properties,
    dueKind: { type: "string", minLength: 1 },
    dueReason: { type: "string", minLength: 1 },
    continues: { type: "string", minLength: 1 },
  },
};

export const ClosuresDepositedInput = {
  ...WorkDepositedInput,
  properties: {
    ...WorkDepositedInput.properties,
    depositKind: { type: "string", enum: ["session", "coordinator-late"] },
    sessionReport: { type: "string", minLength: 1 },
  },
};

const LandedInput = {
  type: "object",
  required: ["front"],
  additionalProperties: false,
  properties: {
    front: { type: "string", minLength: 1 },
    task: { type: "string", minLength: 1 },
    pr: { type: "string", minLength: 1 },
    merge: { type: "string", minLength: 1 },
    ref: { type: "string", minLength: 1 },
    detail: { type: "string" },
  },
};

const VerifiedInput = {
  type: "object",
  required: ["front", "verifier", "verdict"],
  additionalProperties: false,
  properties: {
    front: { type: "string", minLength: 1 },
    task: { type: "string", minLength: 1 },
    verifier: { type: "string", minLength: 1 },
    verdict: { type: "string", minLength: 1 },
    detail: { type: "string" },
  },
};

// The verification that delivered its verdict and cannot close.
// The standing case: another hand's verdict stood on disk at
// 2026-12-20T08:15:30Z, and the watcher wrote a workMissed at
// 10:46:05Z saying the verification never came, because a
// verification blocked on CI for the exact head had no state to
// stand in. It has one now, with the verdict cited, the reason it
// cannot close, and who owns the unblock, all in fields. A miss
// over work in this state is refused by name instead of written
// as a false absence.
export const VerificationVerdictDeliveredInput = {
  type: "object",
  required: ["task", "verifier", "verdict", "verdictAt", "reason", "unblockOwner"],
  additionalProperties: false,
  properties: {
    task: { type: "string", minLength: 1 },
    verifier: { type: "string", minLength: 1 },
    verdict: { type: "string", minLength: 1 },
    verdictAt: { type: "string", minLength: 1 },
    reason: { type: "string", minLength: 1 },
    unblockOwner: { type: "string", minLength: 1 },
    evidence: { type: "string", minLength: 1 },
  },
};

function verificationBlocked(found: Rec): Rec | undefined {
  return found.verification?.state === "verdict-delivered-cannot-close" ? found.verification : undefined;
}

// ---- The adjudicated closure ----
//
// One outcome, completed-without-deposit, with the strength of
// the proof in the anchor rather than in the outcome's name. A
// landing in the log, an independent verification, and an
// external head with its immutable part are kinds of evidence;
// splitting the outcome would teach every reader three ways to
// say the same thing.
//
// The abuse the guard is built against, named before the code:
//   - Adjudication becomes the shortcut that closes whatever
//     nobody checked. The anchor must exist in the log, be the
//     fact it claims to be, and follow the declaration; an
//     external head must carry a commit, never a number alone,
//     because a number points at something that can move.
//   - Slow work that is still alive gets closed with a good
//     story. Terminal evidence is mandatory, a watcher miss by
//     seq or the session's end read from its source, and living
//     work has neither. This refusal is the one that matters.
//   - The session adjudicates itself. The adjudicator must
//     differ from the worker.
//   - One landing closes two tasks as if both had produced it.
//     An anchor that already closed another declaration, as its
//     deposit or as its adjudication, is refused.
// What the guard does not demand matters as much. It does not
// demand that the landing's front match the declared front,
// because real work lands under other names and the adjudicator
// signs, in a field, that this landing is this work, falsifiable
// by anyone who opens the diff. It does not demand a deadline or
// a miss, because a session can finish and die without the book
// ever having held it. And an open successor does not block: the
// house that opened a front for the remainder did the right
// thing, so the closure names the open successors beside it
// instead of punishing them. Scope stays the honest hole. A
// landing proves something landed, not that it was everything
// the declaration promised.
export const WorkAdjudicatedInput = {
  type: "object",
  required: ["task", "adjudicator", "evidence", "terminal"],
  additionalProperties: false,
  properties: {
    task: { type: "string", minLength: 1 },
    adjudicator: { type: "string", minLength: 1 },
    evidence: {
      type: "object",
      required: ["kind"],
      additionalProperties: false,
      properties: {
        kind: { type: "string", enum: ["landed-in-log", "verification", "external-head"] },
        seq: { type: "number" },
        reference: { type: "string", minLength: 1 },
        headCommit: { type: "string", minLength: 1 },
      },
    },
    terminal: {
      type: "object",
      required: ["kind"],
      additionalProperties: false,
      properties: {
        kind: { type: "string", enum: ["watcher-miss", "session-ended"] },
        seq: { type: "number" },
        at: { type: "string", minLength: 1 },
        exitCode: { type: "number" },
        source: { type: "string", minLength: 1 },
      },
    },
    openSuccessors: { type: "array", items: { type: "string", minLength: 1 } },
    reason: { type: "string" },
  },
};

export function guardWorkAdjudicated(slice: unknown, payload: unknown, context?: { state: Record<string, unknown> }): true | string {
  const work = slice as ClosuresWork;
  const p = payload as Rec;
  const found = declarationOf(work, p.task);
  if (!found) return `task "${p.task}" was never declared`;
  if (found.status !== "declared") {
    return `task "${p.task}" does not stand declared (it stands ${found.status}); an adjudication closes open work, it never rewrites a closure that already stands`;
  }
  if (!p.adjudicator?.trim()) return `task "${p.task}" names no adjudicator`;
  if (sameName(p.adjudicator, found.worker)) {
    return `task "${p.task}" is adjudicated by "${p.adjudicator}", the very session that owed the deposit; a session cannot certify its own silence, and case or spaces around the name do not make it another hand`;
  }
  // Terminal evidence first, because it is the refusal that
  // keeps living work open.
  const t = p.terminal ?? {};
  if (t.kind === "watcher-miss") {
    if (typeof t.seq !== "number") return `task "${p.task}" cites a watcher miss with no seq`;
    const beside = work.records.find((r) => r.status === "missed" && r.missedSeq === t.seq);
    const stamp = missedStamps(context).find((m) => m.seq === t.seq);
    if (!beside && !stamp) {
      return `task "${p.task}" cites a watcher miss at seq ${t.seq}, and no miss stands there; work that may still be alive does not close on a story`;
    }
    if (beside && beside.task !== p.task) return `task "${p.task}" cites the miss of "${beside.task}" at seq ${t.seq}; another task's death proves nothing about this one`;
    if (stamp && !beside && !missCharges(stamp, found as any)) {
      return `task "${p.task}" cites the missed deadline "${stamp.deadline}" at seq ${t.seq}, whose stamp charges ${stamp.task ?? stamp.session ?? "nobody the stamp names"}, not this task`;
    }
    if (typeof found.declaredSeq === "number" && t.seq <= found.declaredSeq) {
      return `task "${p.task}" cites a miss at seq ${t.seq}, before it was declared at seq ${found.declaredSeq}; an earlier death does not close this work`;
    }
  } else if (t.kind === "session-ended") {
    if (!zonedInstant(t.at)) return `task "${p.task}" says its session ended at "${String(t.at)}", which is not an instant with a zone`;
    if (!t.source?.trim()) {
      return `task "${p.task}" says its session ended and names no source the end was read from; the coordinator's sentence alone is not terminal evidence`;
    }
    // The end of a session is a record with a shape, not a story
    // (fix G-A, staging of 2026-12-22). The exit record carries a
    // numeric exit code; a claim without one names no record that
    // could be opened and checked. And the end stands in time:
    // never before the work was declared, and never further into
    // the future than the tolerance past what this log knows.
    if (typeof t.exitCode !== "number" || !Number.isFinite(t.exitCode)) {
      return `task "${p.task}" says its session ended and cites no numeric exit code; an end with no exit code names no exit record, and a story is not terminal evidence`;
    }
    if (typeof found.declaredAt === "string" && Date.parse(t.at) < Date.parse(found.declaredAt)) {
      return `task "${p.task}" says its session ended at "${t.at}", before the work was declared at ${found.declaredAt}; a session cannot end before its work exists`;
    }
    const future = futureInstantProblem(work, `task "${p.task}" says its session ended`, t.at);
    if (future) return future;
  } else {
    return `task "${p.task}" carries no terminal evidence; slow work that is still alive must not close, however good the story is`;
  }
  // The anchor.
  const e = p.evidence ?? {};
  if (e.kind === "landed-in-log" || e.kind === "verification") {
    const wanted = e.kind === "landed-in-log" ? "landed" : "workVerified";
    if (typeof e.seq !== "number") return `task "${p.task}" cites ${e.kind} evidence with no seq; an anchor nobody can follow is not proof`;
    const fact = work.facts.find((f) => f.seq === e.seq);
    if (!fact) return `task "${p.task}" cites ${e.kind} evidence at seq ${e.seq}, and no fact stands there in the log`;
    const used = work.records.find(
      (r) => r.task !== p.task && r.status !== "missed" && (r.depositedSeq === e.seq || r.adjudication?.evidence?.seq === e.seq),
    );
    if (used) {
      return `task "${p.task}" cites seq ${e.seq}, which already closed "${used.task}"; the same landing does not close two tasks as if both had produced it`;
    }
    if (fact.transition !== wanted) {
      return `task "${p.task}" cites seq ${e.seq} as ${e.kind}, and that record is a ${fact.transition}; the anchor must be the fact it claims to be`;
    }
    // A landing that names its own task in fields speaks for that
    // task (fix D-C, staging of 2026-12-22). The guard does not
    // demand the field: the founding landings carry no task in
    // fields, or carry their own, and both stay admissible. But a
    // fact that names another task is that task's landing, and
    // the first hand to cite it must not take it away from its
    // owner.
    if (e.kind === "landed-in-log" && fact.fields?.task && fact.fields.task !== p.task) {
      return `task "${p.task}" cites the landing at seq ${e.seq}, and that landing names task "${fact.fields.task}" in its own fields; a landing that names its task belongs to the task it names`;
    }
    if (typeof found.declaredSeq === "number" && e.seq <= found.declaredSeq) {
      return `task "${p.task}" cites evidence at seq ${e.seq}, before it was declared at seq ${found.declaredSeq}; work that already stood cannot be this task's ending`;
    }
  } else if (e.kind === "external-head") {
    if (!e.reference?.trim()) return `task "${p.task}" cites an external head and names no reference`;
    if (!/^[0-9a-f]{7,40}$/i.test(e.headCommit ?? "")) {
      return `task "${p.task}" cites "${e.reference}" with no immutable head commit; a pull request number alone points at something that can still move`;
    }
  } else {
    return `task "${p.task}" carries evidence of unknown kind "${String(e.kind)}"`;
  }
  for (const name of p.openSuccessors ?? []) {
    if (!declarationOf(work, name)) return `task "${p.task}" names open successor "${name}", which was never declared`;
  }
  return true;
}

function applyWorkAdjudicated(slice: unknown, payload: unknown, meta: ApplyMeta): ClosuresWork {
  const work = slice as ClosuresWork;
  const p = payload as Rec;
  const found = declarationOf(work, p.task)!;
  // Open successors come from the fold as well as from the
  // payload, so the closure cannot forget the remainder the
  // house already opened on the same front.
  const openSuccessors = [
    ...new Set([
      ...(p.openSuccessors ?? []),
      ...work.records
        .filter((r) => r.task !== p.task && r.status === "declared" && r.front === found.front)
        .map((r) => r.task as string),
    ]),
  ];
  const miss = work.records.find((r) => r.task === p.task && r.status === "missed");
  const next: ClosuresWork = {
    ...work,
    records: work.records.map((r) =>
      r === found
        ? {
            ...r,
            status: "adjudicated",
            outcome: "completed-without-deposit",
            adjudication: {
              adjudicator: p.adjudicator,
              evidence: p.evidence,
              terminal: p.terminal,
              ...(openSuccessors.length ? { openSuccessors } : {}),
              ...(p.reason ? { reason: p.reason } : {}),
              // The miss stays visible beside the closure, with
              // both instants: how many sessions die between the
              // work and the record is a number the house needs.
              ...(miss ? { miss: { seq: miss.missedSeq, at: miss.missedAt, dueAt: miss.dueAt } } : {}),
              seq: meta.seq,
              at: meta.at,
            },
          }
        : r,
    ),
  };
  return withFact(next, factOf("workAdjudicated", { task: p.task, front: found.front, adjudicator: p.adjudicator }, meta));
}

// ---- The partial closure ----
//
// What finished closes, and the remainder is born as a wait in
// the same act, linked in fields both ways. A deposit plus a
// loose wait is exactly the refused shape: the standing case is
// a sitting whose deposit and whose remainder wait stand one
// record apart with nothing saying they belong to each other, so
// every later reader had to reconstruct the link from prose. If
// the wait cannot be born, the guard refuses the whole closure
// and names why; half a partial closure is worse than none.
export const WorkPartiallyClosedInput = {
  type: "object",
  required: ["task", "completed", "wait"],
  additionalProperties: false,
  properties: {
    task: { type: "string", minLength: 1 },
    completed: { type: "string", minLength: 1 },
    wait: WaitDeclaredInput,
  },
};

export function guardWorkPartiallyClosed(slice: unknown, payload: unknown): true | string {
  const work = slice as ClosuresWork;
  const p = payload as Rec;
  const found = declarationOf(work, p.task);
  if (!found) return `task "${p.task}" was never declared`;
  if (found.status !== "declared") return `task "${p.task}" does not stand declared (it stands ${found.status})`;
  if (!p.completed?.trim()) return `task "${p.task}" closes partially and says nothing about what finished`;
  if (p.wait?.remainderOf && p.wait.remainderOf !== p.task) {
    return `task "${p.task}" would leave a wait that claims to be the remainder of "${p.wait.remainderOf}"; the link is written by this act, not borrowed`;
  }
  const waitVerdict = guardWaitDeclared(work.waits, p.wait);
  if (waitVerdict !== true) return `task "${p.task}" cannot close partially, because its remainder wait cannot be born: ${waitVerdict}`;
  return true;
}

function applyWorkPartiallyClosed(slice: unknown, payload: unknown, meta: ApplyMeta): ClosuresWork {
  const work = slice as ClosuresWork;
  const p = payload as Rec;
  const found = declarationOf(work, p.task)!;
  const closed: ClosuresWork = {
    ...work,
    records: work.records.map((r) =>
      r === found
        ? {
            ...r,
            status: "partially-closed",
            outcome: "partial",
            partial: { completed: p.completed, wait: p.wait.wait, seq: meta.seq, at: meta.at },
          }
        : r,
    ),
  };
  // Other waits read the closure fact first; then the remainder
  // wait is born, so it never clears itself with its own birth.
  const withClosure = withFact(closed, factOf("workPartiallyClosed", { task: p.task, front: found.front, wait: p.wait.wait }, meta));
  const waitPayload = {
    ...p.wait,
    remainderOf: p.task,
    task: p.wait.task ?? p.task,
    front: p.wait.front ?? found.front,
  };
  return { ...withClosure, waits: applyWaitDeclared(withClosure.waits, waitPayload, meta) };
}

export const closuresConfig = defineActa({
  slices: {
    work: { schema: ClosuresWorkState, initial: { records: [], waits: { open: [], resolved: [] }, facts: [] } },
    missed: { schema: MissedState, initial: { missed: [] } },
  },
  transitions: {
    workDeclared: {
      ...workTransitions.workDeclared,
      input: ClosuresDeclaredInput,
      guard: (slice: unknown, payload: unknown) => {
        const base = workTransitions.workDeclared.guard(slice, payload);
        if (base !== true) return base;
        const p = payload as Rec;
        if (p.dueAt !== undefined && !zonedInstant(p.dueAt)) return `task "${p.task}" is due at "${p.dueAt}", which is not an instant with a zone`;
        if ((p.dueKind || p.dueReason) && !p.dueAt) return `task "${p.task}" explains a deadline it does not carry; dueKind and dueReason belong to a dueAt`;
        if (p.continues) {
          if (p.continues === p.task) return `task "${p.task}" cannot continue itself`;
          if (!declarationOf(slice as ClosuresWork, p.continues)) return `task "${p.task}" continues "${p.continues}", which was never declared`;
        }
        return true;
      },
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => {
        const p = payload as Rec;
        const next = workTransitions.workDeclared.apply(slice, payload, meta) as unknown as ClosuresWork;
        return {
          ...next,
          records: next.records.map((r) =>
            r.task === p.task && r.status === "declared"
              ? {
                  ...r,
                  ...(p.dueKind ? { dueKind: p.dueKind } : {}),
                  ...(p.dueReason ? { dueReason: p.dueReason } : {}),
                  ...(p.continues ? { continues: p.continues } : {}),
                }
              : r,
          ),
        };
      },
    },
    workDeposited: {
      ...workTransitions.workDeposited,
      input: ClosuresDepositedInput,
      // The late deposit keeps its three facts. A coordinator may
      // record a deposit after the miss only when a deadline stood
      // in the book, the watcher wrote the miss, and the session's
      // own report names the deposit. With all three standing, the
      // late deposit records a proven fact; without them it is a
      // reconstruction from memory of an act the session never
      // did, and the honest exit is the adjudication. What the
      // guard cannot see is a session that died with no record
      // anywhere, so a plain session deposit stays the caller's
      // signed claim, exactly as it was before.
      guard: (slice: unknown, payload: unknown, context?: { state: Record<string, unknown> }) => {
        const base = workTransitions.workDeposited.guard(slice, payload);
        if (base !== true) return base;
        const work = slice as ClosuresWork;
        const p = payload as Rec;
        const found = declarationOf(work, p.task)!;
        const miss = ownMiss(work, found, missedStamps(context));
        if (miss && p.depositKind !== "coordinator-late") {
          return `task "${p.task}" already has its miss at seq ${miss.seq}, so a deposit now is a coordinator's late deposit and must say so, with the session's report cited`;
        }
        if (p.depositKind === "coordinator-late") {
          const missing = [
            ...(!found.dueAt ? ["a deadline in the book"] : []),
            ...(!miss ? ["the watcher's miss"] : []),
            ...(!p.sessionReport?.trim() ? ["the session's own report naming the deposit"] : []),
          ];
          if (missing.length) {
            return `task "${p.task}" cannot take a coordinator's late deposit, because ${missing.join(" and ")} do${missing.length === 1 ? "es" : ""} not stand; without the three facts the exit is an adjudication with cited proof, never a deposit reconstructed from memory`;
          }
        }
        return true;
      },
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => {
        const p = payload as Rec;
        const found = declarationOf(slice as ClosuresWork, p.task)!;
        const next = workTransitions.workDeposited.apply(slice, payload) as unknown as ClosuresWork;
        const stamped: ClosuresWork = {
          ...next,
          records: next.records.map((r) =>
            r.task === p.task && r.status === "deposited" && r.depositedSeq === undefined
              ? {
                  ...r,
                  depositedSeq: meta.seq,
                  depositedAt: meta.at,
                  ...(p.depositKind ? { depositKind: p.depositKind } : {}),
                  ...(p.sessionReport ? { sessionReport: p.sessionReport } : {}),
                }
              : r,
          ),
        };
        return withFact(stamped, factOf("workDeposited", { task: p.task, front: p.front ?? found.front, artifact: p.artifact }, meta));
      },
    },
    workMissed: {
      ...workTransitions.workMissed,
      guard: (slice: unknown, payload: unknown) => {
        const p = payload as Rec;
        const found = declarationOf(slice as ClosuresWork, p.task);
        const blocked = found && verificationBlocked(found);
        if (blocked) {
          return `task "${p.task}" carries a verdict delivered at ${blocked.verdictAt} by ${blocked.verifier} and cannot close because ${blocked.reason} (unblock: ${blocked.unblockOwner}); a miss here would say the verification never came, and it came`;
        }
        return workTransitions.workMissed.guard(slice, payload);
      },
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => {
        const next = workTransitions.workMissed.apply(slice, payload) as unknown as ClosuresWork;
        return {
          ...next,
          records: next.records.map((r, i) =>
            i === next.records.length - 1 && r.status === "missed" ? { ...r, missedSeq: meta.seq, missedAt: meta.at } : r,
          ),
        };
      },
    },
    workUndeclared: workTransitions.workUndeclared,
    workDischarged: {
      ...workTransitions.workDischarged,
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => {
        const p = payload as Rec;
        const found = declarationOf(slice as ClosuresWork, p.task);
        const next = workTransitions.workDischarged.apply(slice, payload, meta) as unknown as ClosuresWork;
        return withFact(next, factOf("workDischarged", { task: p.task, front: found?.front, outcome: p.outcome }, meta));
      },
    },
    workAdjudicated: {
      slice: "work",
      seats: ["coordinator"],
      input: WorkAdjudicatedInput,
      guard: guardWorkAdjudicated,
      apply: applyWorkAdjudicated,
    },
    workPartiallyClosed: {
      slice: "work",
      seats: ["coordinator"],
      input: WorkPartiallyClosedInput,
      guard: guardWorkPartiallyClosed,
      apply: applyWorkPartiallyClosed,
    },
    landed: {
      slice: "work",
      seats: ["coordinator"],
      input: LandedInput,
      guard: (slice: unknown, payload: unknown) => {
        const p = payload as Rec;
        const twice = (slice as ClosuresWork).facts.find(
          (f) => f.transition === "landed" && f.fields.front === p.front && p.merge && f.fields.merge === p.merge,
        );
        return twice ? `front "${p.front}" already landed merge "${p.merge}" at seq ${twice.seq}; the same fact never counts twice` : true;
      },
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) =>
        withFact(slice as ClosuresWork, factOf("landed", payload as Rec, meta)),
    },
    workVerified: {
      slice: "work",
      seats: ["verifier"],
      input: VerifiedInput,
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) =>
        withFact(slice as ClosuresWork, factOf("workVerified", payload as Rec, meta)),
    },
    verificationVerdictDelivered: {
      slice: "work",
      seats: ["verifier"],
      input: VerificationVerdictDeliveredInput,
      guard: (slice: unknown, payload: unknown) => {
        const p = payload as Rec;
        const found = declarationOf(slice as ClosuresWork, p.task);
        if (!found) return `task "${p.task}" was never declared`;
        if (found.status !== "declared") return `task "${p.task}" does not stand declared (it stands ${found.status})`;
        if (!zonedInstant(p.verdictAt)) return `the verdict on "${p.task}" was delivered at "${p.verdictAt}", which is not an instant with a zone`;
        if (sameName(p.verifier, found.worker)) return `task "${p.task}" was verified by its own worker; a verdict needs another hand, and case or spaces around the name do not make it one`;
        // The verdict stands in time like any other proof (fix of
        // the future verdictAt the house staging proved, same
        // family as G-A): never before the work was declared, and
        // never further into the future than the tolerance past
        // what this log knows. A verdict dated 2999 would hold the
        // task against every miss citing an event that has not
        // happened.
        if (typeof found.declaredAt === "string" && Date.parse(p.verdictAt) < Date.parse(found.declaredAt)) {
          return `the verdict on "${p.task}" was delivered at "${p.verdictAt}", before the work was declared at ${found.declaredAt}; a verdict cannot precede the work it judges`;
        }
        const future = futureInstantProblem(slice as ClosuresWork, `the verdict on "${p.task}" was delivered`, p.verdictAt);
        if (future) return future;
        return true;
      },
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => {
        const work = slice as ClosuresWork;
        const p = payload as Rec;
        return {
          ...work,
          records: work.records.map((r) =>
            r.task === p.task && r.status === "declared"
              ? {
                  ...r,
                  verification: {
                    state: "verdict-delivered-cannot-close",
                    verifier: p.verifier,
                    verdict: p.verdict,
                    verdictAt: p.verdictAt,
                    reason: p.reason,
                    unblockOwner: p.unblockOwner,
                    ...(p.evidence ? { evidence: p.evidence } : {}),
                    seq: meta.seq,
                    recordedAt: meta.at,
                  },
                }
              : r,
          ),
        };
      },
    },
    waitDeclared: {
      slice: "work",
      seats: ["coordinator"],
      input: WaitDeclaredInput,
      guard: (slice: unknown, payload: unknown) => guardWaitDeclared((slice as ClosuresWork).waits, payload),
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => {
        const work = slice as ClosuresWork;
        return { ...work, waits: applyWaitDeclared(work.waits, payload, meta) };
      },
    },
    waitResolved: {
      slice: "work",
      seats: ["coordinator"],
      input: {
        type: "object",
        required: ["wait", "resolution"],
        additionalProperties: false,
        properties: { wait: { type: "string", minLength: 1 }, resolution: { type: "string", minLength: 1 } },
      },
      guard: (slice: unknown, payload: unknown) => guardWaitResolved((slice as ClosuresWork).waits, payload),
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => {
        const work = slice as ClosuresWork;
        const p = payload as Rec;
        const found = work.waits.open.find((w) => w.wait === p.wait);
        const next = { ...work, waits: applyWaitResolved(work.waits, payload, meta) };
        return withFact(next, factOf("waitResolved", { wait: p.wait, front: found?.front, task: found?.task }, meta));
      },
    },
    waitGateOpened: {
      slice: "work",
      seats: ["coordinator"],
      input: WaitGateOpenedInput,
      guard: (slice: unknown, payload: unknown) => guardWaitGateOpened((slice as ClosuresWork).waits, payload),
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => {
        const work = slice as ClosuresWork;
        return { ...work, waits: applyWaitGateOpened(work.waits, payload, meta) };
      },
    },
    depositMissed: {
      slice: "missed",
      seats: ["watcher"],
      input: {
        type: "object",
        required: ["deadline"],
        additionalProperties: false,
        properties: {
          deadline: { type: "string", minLength: 1 },
          task: { type: "string", minLength: 1 },
          session: { type: "string", minLength: 1 },
        },
      },
      guard: (_slice: unknown, payload: unknown, context?: { state: Record<string, unknown> }) => {
        const p = payload as Rec;
        const work = context?.state?.["work"] as ClosuresWork | undefined;
        if (!work) return true;
        const found = work.records.find(
          (r) => r.status === "declared" && ((p.task && r.task === p.task) || (p.session && r.worker === p.session)),
        );
        const blocked = found && verificationBlocked(found);
        return blocked
          ? `deadline "${p.deadline}" charges "${found!.task}", whose verdict was delivered at ${blocked.verdictAt} and cannot close because ${blocked.reason} (unblock: ${blocked.unblockOwner}); a miss here would be false`
          : true;
      },
      apply: missedApply,
    },
    successorMissed: {
      slice: "missed",
      seats: ["watcher"],
      input: {
        type: "object",
        required: ["deadline"],
        additionalProperties: false,
        properties: { deadline: { type: "string", minLength: 1 }, successor: { type: "string", minLength: 1 } },
      },
      apply: missedApply,
    },
  },
  seats: {
    coordinator: {
      manifest: {
        transitions: ["workDeclared", "workDeposited", "workDischarged", "workAdjudicated", "workPartiallyClosed", "landed", "waitDeclared", "waitResolved", "waitGateOpened"],
      },
    },
    launcher: { manifest: { transitions: ["workDeclared"] } },
    verifier: { manifest: { transitions: ["workVerified", "verificationVerdictDelivered"] } },
    watcher: { manifest: { transitions: ["workMissed", "workUndeclared", "depositMissed", "successorMissed"] } },
  },
});

// The reading a shell consumes. dueKind and dueReason ride on the
// row itself, because a deadline the shell can only show as an
// hour teaches nobody why the hour exists. A continuation carries
// its own deadline and its own miss or none: the mother's miss
// charges the mother, so the continuation's row never inherits
// red it did not earn. Closed work owes no deposit and does not
// stand stalled, and the history still says the deposit never
// came, in the adjudication beside the miss.
export function readClosures(
  state: Record<string, unknown>,
  options: { now: string; owner?: string; observedMechanisms?: ObservedMechanism[]; staleAfterMs?: number },
) {
  const work = state["work"] as ClosuresWork;
  const stamps = ((state["missed"] as Rec | undefined)?.stamped ?? []) as MissStampLike[];
  const rows = work.records
    .filter((r) => r.task && r.status !== "missed")
    .map((r) => {
      const miss = ownMiss(work, r, stamps);
      const blocked = verificationBlocked(r);
      return {
        task: r.task as string,
        front: r.front as string,
        worker: r.worker as string,
        status: r.status as string,
        declaredSeq: r.declaredSeq as number,
        declaredAt: r.declaredAt as string,
        ...(r.dueAt ? { dueAt: r.dueAt as string } : {}),
        ...(r.dueKind ? { dueKind: r.dueKind as string } : {}),
        ...(r.dueReason ? { dueReason: r.dueReason as string } : {}),
        ...(r.continues ? { continues: r.continues as string } : {}),
        ...(miss ? { miss } : {}),
        depositOwed: r.status === "declared" && !blocked,
        stalled: r.status === "declared" && Boolean(miss) && !blocked,
        ...(blocked ? { verification: blocked } : {}),
        ...(r.adjudication ? { adjudication: r.adjudication } : {}),
        ...(r.partial ? { partial: r.partial } : {}),
        ...(r.artifact ? { artifact: r.artifact as string } : {}),
        ...(r.depositedSeq ? { depositedSeq: r.depositedSeq as number } : {}),
      };
    });
  return {
    work: rows,
    openWork: rows.filter((r) => r.status === "declared"),
    waits: readWaits(work.waits, options),
    resolvedWaits: work.waits.resolved,
  };
}

export default closuresConfig;
