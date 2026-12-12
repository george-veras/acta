import { defineActa, type ApplyMeta } from "../src/index.ts";

// The operation's decisions as state: each question the owner
// answers, from the moment the coordinator mounts it to the moment
// its execution lands, folded in the same log as everything else.
// The panel stays the answering surface; this slice is where the
// decision's STATE lives.
//
// The decision cycle is the attention queue pattern completed: a
// decision is an item declared to the owner seat, the owner's
// answer is that seat's deposit, and the execution is the
// coordinator's closing transition. All four transitions are
// written by the `coordinator` seat, because the owner answers in
// the panel and the coordinator records the answer only from the
// proven panel read (two agreeing reads at least 60 seconds apart).
//
// `decisionDeclared` {decision, question, options, suggested?,
// detail?}: the decision as mounted. `options` is a list of {id,
// label}. The guard refuses a second declaration while the same id
// is open or answered, a missing or empty question, fewer than two
// options, duplicate option ids, and a `suggested` id not among the
// options. An id standing only in the closed list may be declared
// again: a new decision under an old slug is a new fact.
//
// `decisionAnswered` {decision, option, answeredAt}: the option the
// owner chose and the panel's own stamp for the answer, both copied
// exactly from the panel. The guard refuses a decision never
// declared, one already answered, one already closed, and an option
// not among the declared options.
//
// `decisionExecuted` {decision, artifact}: the execution act landed,
// and `artifact` names the record that proves it (a Decision Log
// entry, a team-status dated line, a file path). The guard refuses a
// decision never declared, one not yet answered, one already closed.
//
// `decisionDischarged` {decision, reason}: a decision that dies
// unexecuted (mooted, superseded, withdrawn), with the reason
// standing. The guard refuses a decision never declared and one
// already closed.
//
// The fold is `decisions: { open, answered, closed }`. Every
// instant the log stamps comes from the record's own stamp (the
// third argument of apply). An answered entry carries two instants
// and keeps them apart: `answeredAt` is the panel's, the instant the
// owner answered; `answeredRecordedAt` is the stamp of the record
// that wrote it, the instant the coordinator recorded the proven
// read, which is always later.

export interface DecisionOption {
  id: string;
  label: string;
}

export interface OpenDecision {
  decision: string;
  question: string;
  options: DecisionOption[];
  suggested?: string;
  detail?: string;
  declaredSeq: number;
  declaredAt: string;
}

export interface AnsweredDecision extends OpenDecision {
  option: string;
  answeredAt: string;
  answeredSeq: number;
  answeredRecordedAt: string;
}

export interface ClosedDecision {
  decision: string;
  outcome: "executed" | "discharged";
  artifact?: string;
  reason?: string;
  closedSeq: number;
  closedAt: string;
}

export interface Decisions {
  open: OpenDecision[];
  answered: AnsweredDecision[];
  closed: ClosedDecision[];
}

const OptionSchema = {
  type: "object",
  required: ["id", "label"],
  additionalProperties: false,
  properties: {
    id: { type: "string", minLength: 1 },
    label: { type: "string" },
  },
};

const OPEN_FIELDS = {
  decision: { type: "string" },
  question: { type: "string" },
  options: { type: "array", items: OptionSchema },
  suggested: { type: "string" },
  detail: { type: "string" },
  declaredSeq: { type: "integer" },
  declaredAt: { type: "string" },
};

const DecisionsState = {
  type: "object",
  required: ["open", "answered", "closed"],
  additionalProperties: false,
  properties: {
    open: {
      type: "array",
      items: {
        type: "object",
        required: ["decision", "question", "options"],
        additionalProperties: false,
        properties: OPEN_FIELDS,
      },
    },
    answered: {
      type: "array",
      items: {
        type: "object",
        required: ["decision", "question", "options", "option", "answeredAt"],
        additionalProperties: false,
        properties: {
          ...OPEN_FIELDS,
          option: { type: "string" },
          answeredAt: { type: "string" },
          answeredSeq: { type: "integer" },
          answeredRecordedAt: { type: "string" },
        },
      },
    },
    closed: {
      type: "array",
      items: {
        type: "object",
        required: ["decision", "outcome"],
        additionalProperties: false,
        properties: {
          decision: { type: "string" },
          outcome: { type: "string", enum: ["executed", "discharged"] },
          artifact: { type: "string" },
          reason: { type: "string" },
          closedSeq: { type: "integer" },
          closedAt: { type: "string" },
        },
      },
    },
  },
};

// question, the option count, the option ids and suggested are
// checked by the guard, not the input schema, so their refusals
// carry the domain reason rather than a schema path.
const DecisionDeclaredInput = {
  type: "object",
  required: ["decision", "options"],
  additionalProperties: false,
  properties: {
    decision: { type: "string", minLength: 1 },
    question: { type: "string" },
    options: { type: "array", items: OptionSchema },
    suggested: { type: "string", minLength: 1 },
    detail: { type: "string" },
  },
};

const DecisionAnsweredInput = {
  type: "object",
  required: ["decision", "option", "answeredAt"],
  additionalProperties: false,
  properties: {
    decision: { type: "string", minLength: 1 },
    option: { type: "string", minLength: 1 },
    answeredAt: { type: "string", minLength: 1 },
  },
};

const DecisionExecutedInput = {
  type: "object",
  required: ["decision", "artifact"],
  additionalProperties: false,
  properties: {
    decision: { type: "string", minLength: 1 },
    artifact: { type: "string", minLength: 1 },
  },
};

const DecisionDischargedInput = {
  type: "object",
  required: ["decision", "reason"],
  additionalProperties: false,
  properties: {
    decision: { type: "string", minLength: 1 },
    reason: { type: "string", minLength: 1 },
  },
};

// Where a decision id stands now: open, answered, closed (only in
// the closed list), or never declared.
export function decisionStanding(slice: unknown, decision: string): "open" | "answered" | "closed" | "never" {
  const decisions = slice as Decisions;
  if (decisions.open.some((d) => d.decision === decision)) return "open";
  if (decisions.answered.some((d) => d.decision === decision)) return "answered";
  if (decisions.closed.some((d) => d.decision === decision)) return "closed";
  return "never";
}

export function guardDecisionDeclared(slice: unknown, payload: unknown): true | string {
  const p = payload as { decision: string; question?: string; options: DecisionOption[]; suggested?: string };
  const standing = decisionStanding(slice, p.decision);
  if (standing === "open") return `decision "${p.decision}" is already open`;
  if (standing === "answered") return `decision "${p.decision}" is already answered and awaits its execution`;
  if (typeof p.question !== "string" || p.question.trim() === "") {
    return `decision "${p.decision}" names no question`;
  }
  if (p.options.length < 2) return `decision "${p.decision}" offers fewer than two options`;
  const seen = new Set<string>();
  for (const option of p.options) {
    if (seen.has(option.id)) return `decision "${p.decision}" repeats option id "${option.id}"`;
    seen.add(option.id);
  }
  if (p.suggested !== undefined && !seen.has(p.suggested)) {
    return `decision "${p.decision}" suggests "${p.suggested}", which is not among its options (${[...seen].join(", ")})`;
  }
  return true;
}

export function applyDecisionDeclared(slice: unknown, payload: unknown, meta: ApplyMeta): Decisions {
  const decisions = slice as Decisions;
  const p = payload as Omit<OpenDecision, "declaredSeq" | "declaredAt">;
  const entry: OpenDecision = {
    decision: p.decision,
    question: p.question,
    options: p.options.map((o) => ({ id: o.id, label: o.label })),
    ...(p.suggested !== undefined ? { suggested: p.suggested } : {}),
    ...(p.detail !== undefined ? { detail: p.detail } : {}),
    declaredSeq: meta.seq,
    declaredAt: meta.at,
  };
  return { ...decisions, open: [...decisions.open, entry] };
}

export function guardDecisionAnswered(slice: unknown, payload: unknown): true | string {
  const { decision, option } = payload as { decision: string; option: string };
  const standing = decisionStanding(slice, decision);
  if (standing === "never") return `decision "${decision}" was never declared`;
  if (standing === "answered") return `decision "${decision}" is already answered`;
  if (standing === "closed") return `decision "${decision}" is already closed`;
  const open = (slice as Decisions).open.find((d) => d.decision === decision)!;
  if (!open.options.some((o) => o.id === option)) {
    return `decision "${decision}" has no option "${option}" (options: ${open.options.map((o) => o.id).join(", ")})`;
  }
  return true;
}

export function applyDecisionAnswered(slice: unknown, payload: unknown, meta: ApplyMeta): Decisions {
  const decisions = slice as Decisions;
  const { decision, option, answeredAt } = payload as { decision: string; option: string; answeredAt: string };
  const open = decisions.open.find((d) => d.decision === decision)!;
  return {
    ...decisions,
    open: decisions.open.filter((d) => d.decision !== decision),
    answered: [
      ...decisions.answered,
      { ...open, option, answeredAt, answeredSeq: meta.seq, answeredRecordedAt: meta.at },
    ],
  };
}

export function guardDecisionExecuted(slice: unknown, payload: unknown): true | string {
  const { decision } = payload as { decision: string };
  const standing = decisionStanding(slice, decision);
  if (standing === "never") return `decision "${decision}" was never declared`;
  if (standing === "open") return `decision "${decision}" is not yet answered`;
  if (standing === "closed") return `decision "${decision}" is already closed`;
  return true;
}

export function applyDecisionExecuted(slice: unknown, payload: unknown, meta: ApplyMeta): Decisions {
  const decisions = slice as Decisions;
  const { decision, artifact } = payload as { decision: string; artifact: string };
  return {
    ...decisions,
    answered: decisions.answered.filter((d) => d.decision !== decision),
    closed: [
      ...decisions.closed,
      { decision, outcome: "executed", artifact, closedSeq: meta.seq, closedAt: meta.at },
    ],
  };
}

export function guardDecisionDischarged(slice: unknown, payload: unknown): true | string {
  const { decision } = payload as { decision: string };
  const standing = decisionStanding(slice, decision);
  if (standing === "never") return `decision "${decision}" was never declared`;
  if (standing === "closed") return `decision "${decision}" is already closed`;
  return true;
}

export function applyDecisionDischarged(slice: unknown, payload: unknown, meta: ApplyMeta): Decisions {
  const decisions = slice as Decisions;
  const { decision, reason } = payload as { decision: string; reason: string };
  return {
    open: decisions.open.filter((d) => d.decision !== decision),
    answered: decisions.answered.filter((d) => d.decision !== decision),
    closed: [
      ...decisions.closed,
      { decision, outcome: "discharged", reason, closedSeq: meta.seq, closedAt: meta.at },
    ],
  };
}

export const DECISION_TRANSITIONS = [
  "decisionDeclared",
  "decisionAnswered",
  "decisionExecuted",
  "decisionDischarged",
] as const;

export default defineActa({
  slices: {
    decisions: { schema: DecisionsState, initial: { open: [], answered: [], closed: [] } },
  },
  transitions: {
    decisionDeclared: {
      slice: "decisions",
      seats: ["coordinator"],
      input: DecisionDeclaredInput,
      guard: guardDecisionDeclared,
      apply: applyDecisionDeclared,
    },
    decisionAnswered: {
      slice: "decisions",
      seats: ["coordinator"],
      input: DecisionAnsweredInput,
      guard: guardDecisionAnswered,
      apply: applyDecisionAnswered,
    },
    decisionExecuted: {
      slice: "decisions",
      seats: ["coordinator"],
      input: DecisionExecutedInput,
      guard: guardDecisionExecuted,
      apply: applyDecisionExecuted,
    },
    decisionDischarged: {
      slice: "decisions",
      seats: ["coordinator"],
      input: DecisionDischargedInput,
      guard: guardDecisionDischarged,
      apply: applyDecisionDischarged,
    },
  },
  seats: {
    coordinator: { manifest: { transitions: [...DECISION_TRANSITIONS] } },
  },
});
