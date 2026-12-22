import { defineActa } from "../src/config.ts";
import type { ReplenishmentSpec } from "../src/obligations.ts";
import {
  workDeclarationProblem,
  workDepositProblem,
  workObligations,
  workPieceProblem,
  type WorkDeclaration,
} from "../src/work-shape.ts";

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
// Declared work with steps is the fourth case, from the screen
// audit of 2026-12-19: a job declared in the morning for 19:15
// reading as work without a signal before its hour, a batch of six
// pieces between windows reading as a missing deposit, a deadline
// three days out replacing the watcher's short net, a rescheduled
// deadline standing as a front's freshest stamp, and a session
// that finished its artifact and never deposited. `workDeclared`
// carries the shape (startsAt, piecesTotal, the pieces when they
// have names, and steps with the transition that satisfies each one
// and its own consequence), `workPieceDeposited` is the only act
// that counts as progress, and `workDeposited` separates when the
// work finished from when somebody wrote it down. The mechanics
// live in src/work-shape.ts and the reading in src/obligations.ts;
// what the example adds is the transitions a real operation would
// name, and its own ceiling on initial silence.
//
// The windows and the target below are this example's data, not
// Acta constants. A real operation passes its own.

export const DEPOSIT_WINDOW_HOURS = 2;
export const REPAIR_WINDOW_HOURS = 4;
// The watcher's old fallback, kept as a ceiling instead of a
// substitute: work with no deadline used to get 180 minutes, while
// work that wrote three days got three days of nothing.
export const MAX_INITIAL_SILENCE_MINUTES = 180;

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

const WorkState = {
  type: "object",
  required: ["declarations"],
  additionalProperties: false,
  properties: { declarations: { type: "array", items: { type: "object" } } },
};

const declarationOf = (slice: unknown, task: string) =>
  (slice as { declarations: { task: string; piecesTotal: number; pieces: string[]; startsAt?: string }[] }).declarations.find(
    (d) => d.task === task,
  );

export const obligationsConfig = defineActa({
  slices: {
    operation: { schema: OperationState, initial: { events: [] } },
    work: { schema: WorkState, initial: { declarations: [] } },
  },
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
    // Declared work with steps. The declaration carries when the
    // work starts, how many pieces it holds and the steps between
    // the start and the deposit, and the guard refuses a shape the
    // fold would have to report as broken forever. The short net is
    // this example's ceiling: the first step falls within three
    // hours of the start, or of the declaration when the work names
    // no start, and the commit path judges that second basis with
    // the record's stamp in hand. A single deadline three days out
    // cannot be written here at all, which is the point. The same
    // work with a signal in an hour, a step by the afternoon and
    // the deposit in three days stands fine, because long work was
    // never the problem. Long silence with no expectation was.
    workDeclared: {
      slice: "work",
      seats: ["coordinator", "launcher"],
      input: {
        type: "object",
        required: ["task", "seat", "piecesTotal", "steps"],
        additionalProperties: false,
        properties: {
          task: { type: "string", minLength: 1 },
          seat: { type: "string", minLength: 1 },
          subject: { type: "string" },
          front: { type: "string" },
          startsAt: { type: "string" },
          piecesTotal: { type: "integer", minimum: 1 },
          pieces: { type: "array", items: { type: "string", minLength: 1 } },
          steps: {
            type: "array",
            minItems: 1,
            items: {
              type: "object",
              required: ["step", "dueAt", "awaiting"],
              additionalProperties: false,
              properties: {
                step: { type: "string", minLength: 1 },
                dueAt: { type: "string" },
                awaiting: { type: "array", minItems: 1, items: { type: "string" } },
                matchPayload: { type: "object" },
                consequence: { type: "string" },
                artifact: { type: "string" },
                kind: { type: "string" },
                detail: { type: "string" },
              },
            },
          },
        },
      },
      guard: (slice, payload) => {
        const problem = workDeclarationProblem(payload, {
          maxInitialSilenceMinutes: MAX_INITIAL_SILENCE_MINUTES,
        });
        if (problem) return problem;
        const p = payload as { task: string };
        if (declarationOf(slice, p.task)) {
          return `task "${p.task}" already stands declared; a task name is the work's identity in every later reading`;
        }
        return true;
      },
      apply: (slice, payload) => {
        const p = payload as WorkDeclaration & { front?: string };
        return {
          declarations: [
            ...(slice as { declarations: unknown[] }).declarations,
            {
              task: p.task,
              piecesTotal: p.piecesTotal,
              pieces: p.pieces ?? [],
              ...(p.startsAt ? { startsAt: p.startsAt } : {}),
            },
          ],
        };
      },
      obligations: (payload) => {
        const p = payload as WorkDeclaration & { front?: string };
        return workObligations(
          { ...p, subject: p.subject ?? p.front },
          { maxInitialSilenceMinutes: MAX_INITIAL_SILENCE_MINUTES },
        );
      },
    },
    // One piece, and what became of it. This is the only transition
    // in the example whose acts count as progress, and it counts
    // because of its shape, not its name: the task, the piece and
    // the outcome stand in the payload, with the next window when
    // the batch knows it.
    workPieceDeposited: {
      slice: "work",
      seats: ["builder", "launcher", "coordinator"],
      input: input(["task", "piece", "pieceOutcome"], {
        pieceOutcome: { type: "string", enum: ["deposited", "failed", "skipped"] },
        nextRunAt: { type: "string" },
        artifact: { type: "string" },
      }),
      guard: (slice, payload) => {
        const problem = workPieceProblem(payload);
        if (problem) return problem;
        const p = payload as { task: string; piece: string };
        const declared = declarationOf(slice, p.task);
        if (!declared) return `task "${p.task}" stands declared nowhere; a piece of undeclared work is a stamp looking for work to borrow`;
        if (declared.pieces.length > 0 && !declared.pieces.includes(p.piece)) {
          return `task "${p.task}" never named a piece "${p.piece}"; the declaration named ${declared.pieces.join(", ")}`;
        }
        return true;
      },
      apply: (slice) => slice,
    },
    // The deposit. finishedAt says when the work finished and the
    // provenance says what evidence carries that claim; the record's
    // own stamp says when somebody wrote it down. A repeat deposit
    // commits, because real logs hold them, and the fold keeps the
    // first finish and names the rest.
    workDeposited: {
      slice: "work",
      seats: ["builder", "launcher", "coordinator"],
      input: {
        type: "object",
        required: ["task", "finishedAt", "finishedAtProvenance"],
        additionalProperties: false,
        properties: {
          task: { type: "string", minLength: 1 },
          finishedAt: { type: "string" },
          finishedAtProvenance: {
            type: "object",
            required: ["source"],
            additionalProperties: false,
            properties: {
              source: { type: "string", minLength: 1 },
              ref: { type: "string" },
            },
          },
          artifact: { type: "string" },
        },
      },
      guard: (slice, payload) => {
        const problem = workDepositProblem(payload);
        if (problem) return problem;
        const p = payload as { task: string; finishedAt: string };
        const declared = declarationOf(slice, p.task);
        if (!declared) return `task "${p.task}" stands declared nowhere`;
        if (declared.startsAt && Date.parse(p.finishedAt) < Date.parse(declared.startsAt)) {
          return `work "${p.task}" finishedAt ${p.finishedAt} falls before its declared start ${declared.startsAt}; a deposit cannot finish work before the work began, so name the instant the work actually finished`;
        }
        return true;
      },
      apply: (slice) => slice,
    },
    // Bureaucracy, named as itself. A rescheduled deadline is a
    // real act and the log should hold it, and it carries no piece,
    // so it can never become the work's last progress. In the log
    // this came from, a front's freshest stamp was exactly this act,
    // and the screen read a day of no production as freshly touched.
    deadlineRescheduled: {
      slice: "operation",
      seats: ["coordinator", "watcher"],
      input: input(["task", "dueAt", "reason"], { front: { type: "string" } }),
      apply: note("rescheduled", ["task", "dueAt"]),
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
