// The work slice the coordinator watch reads and writes, as an
// operation installs it: workDeclared with its optional dueAt,
// workDeposited, and the two watcher-seat transitions, workMissed
// (net one's miss) and workUndeclared (net two's finding). A minimal
// sessions slice carries sessionDeclared, the birth record net two
// also matches. This is the scratch config of the watch's proofs
// (test/coordinator-watch.test.ts) and the shape the Mandato
// operation config installs; seats and slices beyond these belong to
// the operation, not to the watch.

import { defineActa } from "../src/config.ts";
import { MissedState, missedApply } from "./missed.ts";

export { MissedState, missedApply };

export const WorkState = {
  type: "object",
  required: ["records"],
  additionalProperties: false,
  properties: {
    records: {
      type: "array",
      items: {
        type: "object",
        required: ["status"],
        properties: {
          task: { type: "string" },
          kind: { type: "string" },
          worker: { type: "string" },
          class: { type: "string", enum: ["agent", "coordinator"] },
          front: { type: "string" },
          artifact: { type: "string" },
          status: { type: "string", enum: ["declared", "deposited", "recorded", "missed", "discharged"] },
          detail: { type: "string" },
          checkpoint: { type: "string" },
          dueAt: { type: "string" },
          declaredSeq: { type: "number" },
          evidence: { type: "string" },
          ref: { type: "string" },
          at: { type: "string" },
          declaredAt: { type: "string" },
          outcome: { type: "string", enum: ["superseded", "abandoned"] },
          deathKind: { type: "string", enum: ["deposit-missed", "work-missed"] },
          deathRef: { type: "string" },
          completedBy: { type: "string" },
          reason: { type: "string" },
          dischargedSeq: { type: "number" },
          dischargedAt: { type: "string" },
        },
      },
    },
  },
};

export const WorkDeclaredInput = {
  type: "object",
  required: ["task", "worker", "class", "front"],
  additionalProperties: false,
  properties: {
    task: { type: "string", minLength: 1 },
    worker: { type: "string", minLength: 1 },
    class: { type: "string", enum: ["agent", "coordinator"] },
    front: { type: "string", minLength: 1 },
    detail: { type: "string" },
    dueAt: { type: "string", minLength: 1 },
  },
};

export const WorkDepositedInput = {
  type: "object",
  required: ["task", "artifact"],
  additionalProperties: false,
  properties: {
    task: { type: "string", minLength: 1 },
    artifact: { type: "string", minLength: 1 },
    front: { type: "string" },
    detail: { type: "string" },
  },
};

export const WorkMissedInput = {
  type: "object",
  required: ["task", "dueAt", "declaredSeq"],
  additionalProperties: false,
  properties: {
    task: { type: "string", minLength: 1 },
    dueAt: { type: "string", minLength: 1 },
    declaredSeq: { type: "number" },
    detail: { type: "string" },
  },
};

export const WorkUndeclaredInput = {
  type: "object",
  required: ["evidence", "ref", "front", "at"],
  additionalProperties: false,
  properties: {
    evidence: { type: "string", enum: ["commit", "branch", "pull-request", "artifact"] },
    ref: { type: "string", minLength: 1 },
    front: { type: "string", minLength: 1 },
    at: { type: "string", minLength: 1 },
    detail: { type: "string" },
  },
};

interface WorkRecord {
  declaredSeq?: number;
  task?: string;
  kind?: string;
  worker?: string;
  class?: string;
  front?: string;
  status: string;
  evidence?: string;
  ref?: string;
}

interface Work {
  records: WorkRecord[];
}

function findWork(slice: unknown, task: string): WorkRecord | undefined {
  return (slice as Work).records.find((r) => r.task === task);
}

// The declaration itself, never its miss: a miss record carries the
// task too, and stands beside the declaration as history.
function findDeclaration(slice: unknown, task: string): WorkRecord | undefined {
  return (slice as Work).records.find((r) => r.task === task && r.status !== "missed");
}

// The third exit from declared (installed 2026-12-17, George's
// decision that day). A work slice that can only say declared or
// deposited forces the house to lie or to live with noise: the
// standing case is seq 976 of the Mandato operation's log, a build
// session that lost its deposit (depositMissed at seq 977) while a
// second session did the same front's work and landed it. Closing
// the first declaration with the second session's pull request
// would have traded incompleteness for a log that lies, and
// leaving it open forever makes every reading of open work carry a
// corpse. workDischarged is the exit that tells the truth, and it
// carries its own proof, because a transition that closes anything
// with a sentence is worse than a declaration open forever.
//
// The abuse the guard is built against, named before the code:
//   - The coordinator closes an uncomfortable declaration, work
//     that is merely late or merely embarrassing, by calling it
//     dead. Refused by seats: the death must already stand in the
//     log as the watcher's record (a missed deposit deadline in
//     the missed slice, or a workMissed beside the declaration),
//     and the coordinator seat cannot write either one. Nobody
//     discharges a task on their own word that it died.
//   - The discharge cites some other task's missed deadline.
//     Refused by field, since 2026-12-21: the miss stamp carries
//     the task or session it charges, and a deposit-missed proof
//     must charge this declaration. The name is only how the
//     citation finds the stamp, and a
//     work-missed proof must be the miss of this very task.
//   - "Superseded" becomes the polite word for unfinished, citing
//     a successor that never deposited, another front's work, or
//     work declared before the dead task even existed. Refused in
//     the fold: the successor must stand deposited, on the same
//     front, declared after the dead task, and it cannot be the
//     dead task itself.
//   - Work nobody finished quietly reads as done. The outcome is
//     data: "abandoned" forbids a successor and stays in the fold
//     under its own name, so a reader counting discharges sees how
//     many fronts nobody ever completed.
//   - A discharge erases history, or a late deposit resurrects the
//     task. The declaration keeps its worker, front and declared
//     seq and gains the outcome, the death proof, the successor
//     and the reason; the miss record stands beside it untouched,
//     and workDeposited refuses a task that does not stand declared.
//
// What the guard still cannot prove: that the successor's deposit
// really covers the dead task's scope. Same front, later
// declaration and a real deposit are mechanical; scope is
// judgment, and the reason is where the coordinator signs that
// judgment in the open, falsifiable by anyone reading the fold.

export const WorkDischargedInput = {
  type: "object",
  required: ["task", "outcome", "death", "reason"],
  additionalProperties: false,
  properties: {
    task: { type: "string", minLength: 1 },
    outcome: { type: "string", enum: ["superseded", "abandoned"] },
    death: {
      type: "object",
      required: ["kind", "ref"],
      additionalProperties: false,
      properties: {
        kind: { type: "string", enum: ["deposit-missed", "work-missed"] },
        ref: { type: "string", minLength: 1 },
      },
    },
    completedBy: { type: "string", minLength: 1 },
    reason: { type: "string", minLength: 1 },
  },
};

interface Discharge {
  task: string;
  outcome: string;
  death: { kind: string; ref: string };
  completedBy?: string;
  reason: string;
}

// ---- Closures and gates region (2026-12-21, front B) ----
// This region is the closures front's own ground in a file the
// steps front also amends: the deadline-name fix below, and the
// spread that keeps every apply from dropping slice fields it
// does not know about. The transitions themselves live in
// examples/closures.ts, which builds on workTransitions here.
//
// Who a missed deadline charges, read from the field the miss
// carries, never from its name. A stamp with a task charges that
// task; a stamp with a session charges that worker's work. A
// stamp from before the field existed charges nobody the public
// code can name, so whoever embeds Acta may inject a resolver
// that knows its own old names. The limit is stated in SPEC.md:
// without a field and without a resolver, an old miss closes
// nothing, because guessing identity from a name shape is the
// defect being retired.
export type LegacyDeadlineResolver = (
  deadline: string,
  declaration: { task?: string; worker?: string },
) => boolean;

let legacyDeadlineResolver: LegacyDeadlineResolver | undefined;

export function setLegacyDeadlineResolver(resolver?: LegacyDeadlineResolver): void {
  legacyDeadlineResolver = resolver;
}

export interface MissStampLike {
  deadline: string;
  seq: number;
  at: string;
  task?: string;
  session?: string;
}

export function missCharges(
  stamp: MissStampLike,
  declaration: { task?: string; worker?: string },
  resolver: LegacyDeadlineResolver | undefined = legacyDeadlineResolver,
): boolean {
  if (stamp.task || stamp.session) {
    if (stamp.task && stamp.task !== declaration.task) return false;
    if (stamp.session && stamp.session !== declaration.worker) return false;
    return true;
  }
  return resolver ? resolver(stamp.deadline, declaration) : false;
}

function workDischargedGuard(
  slice: unknown,
  payload: unknown,
  context?: { state: Record<string, unknown> },
): true | string {
  const p = payload as Discharge;
  const found = findDeclaration(slice, p.task);
  if (!found) return `task "${p.task}" was never declared`;
  if (found.status !== "declared") {
    return `task "${p.task}" does not stand declared (it stands ${found.status}); a discharge is only for work that died without its deposit`;
  }
  if (!p.reason?.trim()) return `task "${p.task}" carries no reason for its discharge`;
  // The death, attested by the watcher before this act, never by
  // the seat asking for the discharge.
  if (p.death.kind === "deposit-missed") {
    const missed = context?.state?.["missed"] as
      | { missed?: string[]; stamped?: MissStampLike[] }
      | undefined;
    const named = (missed?.stamped ?? []).filter((m) => m.deadline === p.death.ref);
    if (named.length === 0) {
      return `task "${p.task}" cites the missed deadline "${p.death.ref}", and the missed slice carries no stamped record of it; the watcher attests a death before the coordinator may discharge it`;
    }
    // The field decides whose death this is, not the name. A
    // deadline called anything at all closes the task its stamp
    // charges, and a deadline wearing this worker's name closes
    // nothing if its stamp charges somebody else.
    const deaths = named.filter((m) => missCharges(m, found));
    if (deaths.length === 0) {
      const charged = named.map((m) => m.task ?? m.session ?? "nobody the stamp names").join(", ");
      return `task "${p.task}" cites the missed deadline "${p.death.ref}", which is not its own (the stamp charges ${charged}); another session's death proves nothing about this task`;
    }
    // A name is not a death. The store frees a resolved deadline's
    // name on purpose, so the same worker can die, come back under
    // the same name and hold an open deadline while the old miss
    // still stands in the list. Only a death recorded after this
    // declaration is this task's death, and a declaration whose
    // seq the fold cannot read fails closed.
    if (typeof found.declaredSeq !== "number") {
      return `task "${p.task}" carries no declared seq, so no death can be proven to follow it`;
    }
    if (!deaths.some((m) => m.seq > found.declaredSeq!)) {
      return `task "${p.task}" cites the missed deadline "${p.death.ref}", whose newest record is seq ${Math.max(...deaths.map((m) => m.seq))}, before this task was declared at seq ${found.declaredSeq}; an earlier session's death under a reused name does not close this task`;
    }
  } else if (p.death.kind === "work-missed") {
    if (p.death.ref !== p.task) {
      return `task "${p.task}" cites the miss of "${p.death.ref}"; a work-missed proof must be the miss of this very task`;
    }
    if (!(slice as Work).records.some((r) => r.task === p.task && r.status === "missed")) {
      return `task "${p.task}" carries no workMissed record; the watcher attests a death before the coordinator may discharge it`;
    }
  } else {
    return `task "${p.task}" cites a death of unknown kind "${p.death.kind}"`;
  }
  if (p.outcome === "superseded") {
    if (!p.completedBy?.trim()) {
      return `task "${p.task}" claims to be superseded and names nobody who did the work; work nobody finished is abandoned, under its own name`;
    }
    if (p.completedBy === p.task) return `task "${p.task}" cannot be its own successor`;
    const successor = findDeclaration(slice, p.completedBy);
    if (!successor) return `the successor "${p.completedBy}" was never declared`;
    if (successor.status !== "deposited") {
      return `the successor "${p.completedBy}" stands ${successor.status}, not deposited; a plan to redo the work is not the work done`;
    }
    if (successor.front !== found.front) {
      return `the successor "${p.completedBy}" belongs to front "${successor.front}", not "${found.front}"`;
    }
    if (typeof found.declaredSeq !== "number" || typeof successor.declaredSeq !== "number") {
      return `task "${p.task}" or its successor "${p.completedBy}" carries no declared seq, so the order between them cannot be proven`;
    }
    if (successor.declaredSeq <= found.declaredSeq) {
      return `the successor "${p.completedBy}" was declared at seq ${successor.declaredSeq}, before task "${p.task}" at seq ${found.declaredSeq}; work that already stood cannot have replaced it`;
    }
  } else if (p.completedBy) {
    return `task "${p.task}" is abandoned and still names "${p.completedBy}" as who did the work; the two outcomes do not mix`;
  }
  return true;
}

export const workTransitions = {
  workDeclared: {
    slice: "work",
    seats: ["coordinator", "launcher"],
    input: WorkDeclaredInput,
    guard: (slice: unknown, payload: unknown) => {
      const task = (payload as { task: string }).task;
      return findWork(slice, task) ? `task "${task}" is already declared` : true;
    },
    apply: (slice: unknown, payload: unknown, meta?: { seq: number; at: string }) => {
      const p = payload as { task: string; worker: string; class: string; front: string; detail?: string; dueAt?: string };
      return {
        ...(slice as Work),
        records: [
          ...(slice as Work).records,
          {
            task: p.task,
            worker: p.worker,
            class: p.class,
            front: p.front,
            status: "declared",
            ...(meta ? { declaredSeq: meta.seq, declaredAt: meta.at } : {}),
            ...(p.detail ? { detail: p.detail } : {}),
            ...(p.dueAt ? { dueAt: p.dueAt } : {}),
          },
        ],
      };
    },
  },
  workDeposited: {
    slice: "work",
    seats: ["coordinator"],
    input: WorkDepositedInput,
    guard: (slice: unknown, payload: unknown) => {
      const task = (payload as { task: string }).task;
      const found = findDeclaration(slice, task);
      if (!found) return `task "${task}" was never declared`;
      if (found.status !== "declared") return `task "${task}" does not stand declared (it stands ${found.status})`;
      return true;
    },
    apply: (slice: unknown, payload: unknown) => {
      const { task, artifact, detail } = payload as { task: string; artifact: string; detail?: string };
      return {
        ...(slice as Work),
        records: (slice as Work).records.map((r) =>
          r.task === task && r.status === "declared"
            ? { ...r, status: "deposited", artifact, ...(detail ? { detail } : {}) }
            : r,
        ),
      };
    },
  },
  workMissed: {
    slice: "work",
    seats: ["watcher"],
    input: WorkMissedInput,
    guard: (slice: unknown, payload: unknown) => {
      const task = (payload as { task: string }).task;
      const found = findDeclaration(slice, task);
      if (!found) return `task "${task}" was never declared`;
      if (found.status !== "declared") return `task "${task}" does not stand declared (it stands ${found.status})`;
      if ((slice as Work).records.some((r) => r.task === task && r.status === "missed")) {
        return `task "${task}" already has its miss`;
      }
      return true;
    },
    apply: (slice: unknown, payload: unknown) => {
      const p = payload as { task: string; dueAt: string; declaredSeq: number; detail?: string };
      const d = findDeclaration(slice, p.task)!;
      return {
        ...(slice as Work),
        records: [
          ...(slice as Work).records,
          {
            task: p.task,
            ...(d.worker ? { worker: d.worker } : {}),
            ...(d.class ? { class: d.class } : {}),
            ...(d.front ? { front: d.front } : {}),
            status: "missed",
            dueAt: p.dueAt,
            declaredSeq: p.declaredSeq,
            ...(p.detail ? { detail: p.detail } : {}),
          },
        ],
      };
    },
  },
  workUndeclared: {
    slice: "work",
    seats: ["watcher"],
    input: WorkUndeclaredInput,
    guard: (slice: unknown, payload: unknown) => {
      const { evidence, ref } = payload as { evidence: string; ref: string };
      return (slice as Work).records.some((r) => r.kind === "undeclared" && r.evidence === evidence && r.ref === ref)
        ? `the ${evidence} "${ref}" already has its finding`
        : true;
    },
    apply: (slice: unknown, payload: unknown) => {
      const p = payload as { evidence: string; ref: string; front: string; at: string; detail?: string };
      return {
        ...(slice as Work),
        records: [
          ...(slice as Work).records,
          {
            kind: "undeclared",
            evidence: p.evidence,
            ref: p.ref,
            front: p.front,
            at: p.at,
            status: "recorded",
            ...(p.detail ? { detail: p.detail } : {}),
          },
        ],
      };
    },
  },
  workDischarged: {
    slice: "work",
    seats: ["coordinator"],
    input: WorkDischargedInput,
    guard: workDischargedGuard,
    apply: (slice: unknown, payload: unknown, meta?: { seq: number; at: string }) => {
      const p = payload as Discharge;
      return {
        ...(slice as Work),
        records: (slice as Work).records.map((r) =>
          r.task === p.task && r.status === "declared"
            ? {
                ...r,
                status: "discharged",
                outcome: p.outcome,
                deathKind: p.death.kind,
                deathRef: p.death.ref,
                ...(p.completedBy ? { completedBy: p.completedBy } : {}),
                reason: p.reason,
                ...(meta ? { dischargedSeq: meta.seq, dischargedAt: meta.at } : {}),
              }
            : r,
        ),
      };
    },
  },
};

const SessionsState = {
  type: "object",
  required: ["declared"],
  properties: { declared: { type: "array", items: { type: "string" } } },
};

export const watchConfig = defineActa({
  slices: {
    work: { schema: WorkState, initial: { records: [] } },
    sessions: { schema: SessionsState, initial: { declared: [] } },
    missed: { schema: MissedState, initial: { missed: [] } },
  },
  transitions: {
    ...workTransitions,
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
      apply: missedApply,
    },
    // The other writer of the missed slice, standing here as it
    // stands in the operation: a conversion deadline expiring must
    // not erase the stamps the discharge guard reads.
    successorMissed: {
      slice: "missed",
      seats: ["watcher"],
      input: {
        type: "object",
        required: ["deadline"],
        additionalProperties: false,
        properties: {
          deadline: { type: "string", minLength: 1 },
          successor: { type: "string", minLength: 1 },
        },
      },
      apply: missedApply,
    },
    sessionDeclared: {
      slice: "sessions",
      seats: ["launcher"],
      input: {
        type: "object",
        required: ["session", "front"],
        properties: { session: { type: "string", minLength: 1 }, front: { type: "string", minLength: 1 } },
      },
      apply: (slice: unknown, payload: unknown) => ({
        declared: [...(slice as { declared: string[] }).declared, (payload as { session: string }).session],
      }),
    },
  },
  seats: {
    coordinator: { manifest: { transitions: ["workDeclared", "workDeposited", "workDischarged"] } },
    launcher: { manifest: { transitions: ["sessionDeclared", "workDeclared"] } },
    watcher: { manifest: { transitions: ["workMissed", "workUndeclared", "depositMissed", "successorMissed"] } },
  },
});

export default watchConfig;
