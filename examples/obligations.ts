import { defineActa } from "../src/config.ts";
import type { ReplenishmentSpec } from "../src/obligations.ts";

// The three nights obligations were built from, as one small
// operation. Each case is a transition that creates work and says
// so in the same act, because the defect in every case was never
// the work itself. It was the gap between the fact that created
// the work and somebody remembering to assign it.
//
// Red checks. `checksObserved` with a red status creates the repair
// obligation for the seat the payload names, due when the payload
// says. A red observation that names nobody cannot be written at
// all: the commit path refuses an obligation without a seat, and
// the refusal takes the observation with it. Green checks owe
// nothing and declare nothing.
//
// Preparation. `frontReady` puts a front in stock, `frontStarted`
// takes it out, and `preparationDeclared` is somebody preparing
// more stock, as an obligation of kind "preparation" with its own
// due instant. Acta does not invent the brief. It makes the
// absence derivable: stock below target with no live preparation
// is a finding in the fold, with no clause in a scheduled prompt
// asking a model to remember to check both lanes.
//
// The dead session. `sessionDeclared` creates its own deposit
// obligation, due a window after its birth, and names what a
// successor looks like: another session for the same front. When
// the window passes with no deposit the fold accuses the overdue
// obligation by itself, and when nothing took the front over it
// says that separately, because a front handed on and a front
// dropped are different mornings.
//
// The windows and the target below are this example's data, not
// Acta constants. A real operation passes its own.

export const DEPOSIT_WINDOW_HOURS = 2;
export const REPAIR_WINDOW_HOURS = 4;

export const replenishment: ReplenishmentSpec = {
  targetDepth: 2,
  stockKey: "front",
  enters: ["frontReady"],
  leaves: ["frontStarted"],
  preparationKind: "preparation",
};

const hoursAfter = (at: string, hours: number) =>
  new Date(Date.parse(at) + hours * 3600000).toISOString();

const OperationState = {
  type: "object",
  required: ["events"],
  additionalProperties: false,
  properties: { events: { type: "array", items: { type: "string" } } },
};

const note = (label: string, fields: string[]) => (slice: unknown, payload: unknown) => {
  const p = payload as Record<string, unknown>;
  return {
    events: [
      ...(slice as { events: string[] }).events,
      [label, ...fields.map((f) => String(p[f] ?? ""))].filter(Boolean).join(" "),
    ],
  };
};

const input = (required: string[], extra: Record<string, unknown> = {}) => ({
  type: "object",
  required,
  additionalProperties: false,
  properties: {
    ...Object.fromEntries(required.map((k) => [k, { type: "string", minLength: 1 }])),
    ...extra,
  },
});

export const obligationsConfig = defineActa({
  slices: { operation: { schema: OperationState, initial: { events: [] } } },
  transitions: {
    checksObserved: {
      slice: "operation",
      seats: ["watcher", "coordinator"],
      // repairSeat stays optional in the schema on purpose. Green
      // checks have no repair seat to name, and the rule that red
      // checks must name one belongs to the obligation, where the
      // refusal can say whose chair is empty.
      input: input(["front", "status"], {
        status: { type: "string", enum: ["green", "red"] },
        repairSeat: { type: "string" },
        repairDueAt: { type: "string" },
        detail: { type: "string" },
      }),
      apply: note("checks", ["front", "status"]),
      obligations: (payload, meta) => {
        const p = payload as {
          front: string;
          status: string;
          repairSeat?: string;
          repairDueAt?: string;
        };
        if (p.status !== "red") return [];
        return [
          {
            name: `${p.front}-repair-${meta.seq}`,
            seat: p.repairSeat ?? "",
            dueAt: p.repairDueAt ?? hoursAfter(meta.at, REPAIR_WINDOW_HOURS),
            kind: "repair",
            subject: p.front,
            awaiting: ["repairDeposited"],
            matchPayload: { front: p.front },
            detail: "red checks stop the queue until somebody repairs them",
          },
        ];
      },
    },
    repairDeposited: {
      slice: "operation",
      seats: ["builder", "coordinator"],
      input: input(["front", "artifact"]),
      apply: note("repair", ["front"]),
    },
    frontReady: {
      slice: "operation",
      seats: ["coordinator"],
      input: input(["front"]),
      apply: note("ready", ["front"]),
    },
    frontStarted: {
      slice: "operation",
      seats: ["coordinator", "launcher"],
      input: input(["front"]),
      apply: note("started", ["front"]),
    },
    preparationDeclared: {
      slice: "operation",
      seats: ["coordinator"],
      input: input(["task", "seat", "dueAt"], { detail: { type: "string" } }),
      apply: note("preparing", ["task"]),
      obligations: (payload) => {
        const p = payload as { task: string; seat: string; dueAt: string; detail?: string };
        return [
          {
            name: p.task,
            seat: p.seat,
            dueAt: p.dueAt,
            kind: "preparation",
            subject: p.task,
            awaiting: ["preparationDeposited"],
            matchPayload: { task: p.task },
            ...(p.detail ? { detail: p.detail } : {}),
          },
        ];
      },
    },
    preparationDeposited: {
      slice: "operation",
      seats: ["coordinator", "builder"],
      input: input(["task", "artifact"]),
      apply: note("prepared", ["task"]),
    },
    sessionDeclared: {
      slice: "operation",
      seats: ["launcher"],
      input: input(["session", "front"], { dueAt: { type: "string" } }),
      apply: note("session", ["session", "front"]),
      obligations: (payload, meta) => {
        const p = payload as { session: string; front: string; dueAt?: string };
        return [
          {
            name: `${p.session}-deposit`,
            seat: "launcher",
            dueAt: p.dueAt ?? hoursAfter(meta.at, DEPOSIT_WINDOW_HOURS),
            kind: "deposit",
            subject: p.front,
            awaiting: ["deposit"],
            matchPayload: { session: p.session },
            successor: {
              transitions: ["sessionDeclared"],
              matchPayload: { front: p.front },
            },
          },
        ];
      },
    },
    deposit: {
      slice: "operation",
      seats: ["launcher"],
      input: input(["session", "report"]),
      apply: note("deposit", ["session"]),
    },
  },
  seats: {
    coordinator: {},
    launcher: {},
    builder: {},
    watcher: {},
  },
});

export default obligationsConfig;
