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
          status: { type: "string", enum: ["declared", "deposited", "recorded", "missed"] },
          detail: { type: "string" },
          checkpoint: { type: "string" },
          dueAt: { type: "string" },
          declaredSeq: { type: "number" },
          evidence: { type: "string" },
          ref: { type: "string" },
          at: { type: "string" },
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

export const workTransitions = {
  workDeclared: {
    slice: "work",
    seats: ["coordinator", "launcher"],
    input: WorkDeclaredInput,
    guard: (slice: unknown, payload: unknown) => {
      const task = (payload as { task: string }).task;
      return findWork(slice, task) ? `task "${task}" is already declared` : true;
    },
    apply: (slice: unknown, payload: unknown) => {
      const p = payload as { task: string; worker: string; class: string; front: string; detail?: string; dueAt?: string };
      return {
        records: [
          ...(slice as Work).records,
          {
            task: p.task,
            worker: p.worker,
            class: p.class,
            front: p.front,
            status: "declared",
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
      if (found.status !== "declared") return `task "${task}" already has its deposit`;
      return true;
    },
    apply: (slice: unknown, payload: unknown) => {
      const { task, artifact, detail } = payload as { task: string; artifact: string; detail?: string };
      return {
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
  },
  transitions: {
    ...workTransitions,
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
    coordinator: { manifest: { transitions: ["workDeclared", "workDeposited"] } },
    launcher: { manifest: { transitions: ["sessionDeclared", "workDeclared"] } },
    watcher: { manifest: { transitions: ["workMissed", "workUndeclared"] } },
  },
});

export default watchConfig;
