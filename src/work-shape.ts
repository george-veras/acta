import type { ObligationDecl } from "./config.ts";

// The shape of declared work, and the steps that make its silence
// readable. An obligation on its own (src/config.ts) says who owes
// what by when, and the first shadow reading over the reference
// operation showed how much that still leaves unsaid. A job
// declared in the morning for 19:15 read as work without a signal
// before its hour had even come. A batch of six pieces with three
// deposited read the same as a deposit that was simply missing. A
// deadline three days out replaced the watcher's short net
// entirely, so the house bought itself 77.6 hours with no
// expectation against which silence meant anything. And a third
// of the deposits in the log's history were retroactive, which
// meant the age on the screen was the age of the record, never
// the age of the work.
//
// None of that asks for a new mechanism. The transition that
// declares work already returns a list of obligations, so a step
// is an item of that list: a signal within the hour, a named
// piece by the end of the afternoon, the deposit in three days,
// each step with the transition that satisfies it and its own
// consequence when it does not come. This module carries the
// vocabulary an embedder declares in, the problems a guard can
// refuse with, and the mapping from one declaration to its step
// obligations. The fold that reads the result back, task by task
// and piece by piece, lives in src/obligations.ts beside the
// obligations themselves, because there is only one reading.
//
// What stays out, on purpose, is a periodic heartbeat from the
// work. A heartbeat proves a process is alive, and the questions
// here are about work: whether it started, which pieces stand,
// when the next window opens, when it actually finished. A
// session can beat faithfully while producing nothing, and a
// session that finished its artifact and never deposited stops
// beating for the best possible reason. Steps are expectations
// the declaration itself sets, at instants the declaration can
// defend, and the acts that answer them carry the piece and its
// outcome. That is evidence about the work. A pulse is evidence
// about a timer.
//
// Instants carry their timezone, always. Every field here is read
// on a different machine from the one that wrote it, often in a
// different timezone, and an instant without Z or an offset is a
// wall clock reading pretending to be a moment. The commit path
// refuses one by name, and the fold accuses one it finds in a
// hand-written log instead of quietly interpreting it in whatever
// timezone the reader happens to sit in.

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

// The instant a value names, in milliseconds, or null when the
// value does not name one. A string Date.parse would happily read
// in local time is null here, because local to whom is exactly
// the question the field was supposed to answer.
export function parseInstant(value: unknown): number | null {
  if (typeof value !== "string" || !INSTANT.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

// Why an instant field cannot stand, or null when it can. The two
// failures stay apart in the wording, because they ask for
// different repairs: a value nobody can parse is a typo, while a
// value without a timezone is a writer who has not decided which
// clock they mean.
export function instantProblem(field: string, value: unknown): string | null {
  if (parseInstant(value) !== null) return null;
  if (typeof value === "string" && !Number.isNaN(Date.parse(value))) {
    return `${field} "${value}" carries no timezone; an instant needs Z or an offset, because the machine that reads it is rarely the machine that wrote it`;
  }
  return `${field} is unparseable as an instant`;
}

// When the work actually finished, and how the deposit knows. The
// provenance is not decoration. A retroactive finishedAt is a
// claim about the past, and the claim is only as good as its
// source: an artifact's own stamp, a merge commit, a transcript's
// last line. The source names the class of evidence and the
// optional ref points at the evidence itself, so anyone who
// doubts the instant knows where to look.
export interface FinishedAtProvenance {
  source: string;
  ref?: string;
}

// One step of declared work: an expectation with its own instant,
// the transitions that satisfy it, and what should happen when the
// instant passes without them. The consequence is data, because
// "ask the seat" is the wrong first move for a step whose artifact
// may already be sitting on disk. That case is real. A session
// finished its work, never deposited, and read for hours as live
// work without a signal, while the artifact that proved it done
// was one stat away the whole time.
//
//   check-artifact-first: the fold probes the named artifact
//   before it accuses anyone, and an artifact that stands turns
//   the finding into finished-without-deposit. Without a probe
//   the finding says, in its own text, that the artifact is to be
//   checked before the seat is asked.
//
//   ask-the-seat: the ordinary consequence, and the default when
//   a step names no artifact.
//
// An embedder may write its own consequence string. The fold
// carries it through and names it in the finding; it only knows
// how to act on the one above.
export interface WorkStep {
  step: string;
  dueAt: string;
  awaiting: string[];
  // Narrowed the way obligation deposits already are. The mapping
  // adds the task when the declaration leaves it out, so one
  // task's piece never closes another task's step, and a step that
  // wants a specific piece says so here ({ piece: "schema" }).
  matchPayload?: Record<string, unknown>;
  consequence?: string;
  artifact?: string;
  kind?: string;
  detail?: string;
  successor?: ObligationDecl["successor"];
}

// One declaration of work: when it starts, how many pieces it
// holds, and the steps between the start and the deposit.
// startsAt is what separates "not started yet, and that was the
// plan" from silence nobody can explain, so a job declared in the
// morning for the evening carries it and the reading before its
// hour says exactly that. pieces names the pieces when the
// declaration knows them, which is what lets a later reading say
// which pieces are missing instead of only how many; piecesTotal
// stands either way, because a batch whose pieces only get names
// as they land still owes a count.
export interface WorkDeclaration {
  task: string;
  seat: string;
  subject?: string;
  startsAt?: string;
  piecesTotal: number;
  pieces?: string[];
  steps: WorkStep[];
}

export interface WorkShapeOptions {
  // The short net, when the embedder declares one: the first step
  // must fall due within this many minutes of the work starting
  // (startsAt when the declaration carries it, the declaration
  // itself otherwise). Without a ceiling the old behaviour does
  // not change, and a single deadline three days out stands the
  // way it always did. With one, writing three days no longer
  // replaces the net; the declaration has to say what the first
  // evidence will be, and when.
  maxInitialSilenceMinutes?: number;
}

// An act of progress: one piece of one task, and what became of
// it. Progress is born only from this shape. A deadline
// rescheduled, a note recorded, a front mentioned in somebody
// else's act, none of them move the work's last progress, because
// bureaucracy borrowing production's stamp is how a front that
// produced nothing for a day reads as freshly touched. nextRunAt
// is the act's own word about the next window, and it is what
// tells a batch between windows apart from a deposit that is
// simply missing.
export interface WorkPieceAct {
  task: string;
  piece: string;
  pieceOutcome: string;
  nextRunAt?: string;
}

// The deposit that closes declared work. finishedAt is when the
// work finished; the record's own stamp is when somebody wrote it
// down. The fold keeps the two apart everywhere it can: duration
// and lateness are judged by finishedAt, and the lag between
// finishing and recording stands in its own field, where a house
// whose deposits run a third retroactive can see the habit
// instead of mistaking it for slow work.
export interface WorkDeposit {
  task: string;
  finishedAt: string;
  finishedAtProvenance: FinishedAtProvenance;
  artifact?: string;
}

const named = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

// Why a declaration cannot stand, for a guard to refuse with, or
// null when it can. The guard cannot see the record's stamp, so
// the short net is judged here only when startsAt gives it a
// basis; the commit path judges the ceiling again with the true
// declaration instant in hand (src/store.ts), and that second
// judgement is the one that catches a declaration with no
// startsAt at all. Both refusals come back as data with the
// reason, the way every Acta refusal does.
export function workDeclarationProblem(
  declaration: unknown,
  options: WorkShapeOptions = {},
): string | null {
  if (typeof declaration !== "object" || declaration === null) {
    return "a work declaration must be an object";
  }
  const d = declaration as Partial<WorkDeclaration>;
  if (!named(d.task)) return "a work declaration names no task";
  if (!named(d.seat)) {
    return `work "${d.task}" has no seat; work that belongs to nobody cannot be written, so name the seat that owes it`;
  }
  if (d.startsAt !== undefined) {
    const problem = instantProblem(`work "${d.task}" startsAt`, d.startsAt);
    if (problem) return problem;
  }
  if (!Number.isInteger(d.piecesTotal) || (d.piecesTotal ?? 0) < 1) {
    return `work "${d.task}" declares no piecesTotal; a declaration that will not say how much work it holds cannot be read piece by piece later`;
  }
  if (d.pieces !== undefined) {
    if (!Array.isArray(d.pieces) || !d.pieces.every(named)) {
      return `work "${d.task}" pieces must be a list of piece names`;
    }
    if (new Set(d.pieces).size !== d.pieces.length) {
      return `work "${d.task}" names the same piece twice; a piece name is a piece's identity in every later reading`;
    }
    if (d.pieces.length !== d.piecesTotal) {
      return `work "${d.task}" names ${d.pieces.length} pieces against a piecesTotal of ${d.piecesTotal}; the count and the names have to agree before anyone can say what is missing`;
    }
  }
  if (!Array.isArray(d.steps) || d.steps.length === 0) {
    return `work "${d.task}" declares no steps; a deadline with nothing before it is an alibi, not an expectation`;
  }
  const seen = new Set<string>();
  let previous: { step: string; dueMs: number } | null = null;
  for (const raw of d.steps) {
    const s = raw as Partial<WorkStep> | null;
    if (typeof s !== "object" || s === null) return `work "${d.task}" declares a step that is not an object`;
    if (!named(s.step)) return `work "${d.task}" declares a step with no name`;
    if (seen.has(s.step)) return `work "${d.task}" declares step "${s.step}" twice`;
    seen.add(s.step);
    const due = instantProblem(`work "${d.task}" step "${s.step}" dueAt`, s.dueAt);
    if (due) return due;
    const dueMs = parseInstant(s.dueAt)!;
    if (!Array.isArray(s.awaiting) || s.awaiting.length === 0) {
      return `work "${d.task}" step "${s.step}" awaits no transition; a step nothing can satisfy is a date, not an expectation`;
    }
    if (s.consequence !== undefined && !named(s.consequence)) {
      return `work "${d.task}" step "${s.step}" carries an empty consequence`;
    }
    if (s.artifact !== undefined && !named(s.artifact)) {
      return `work "${d.task}" step "${s.step}" carries an empty artifact`;
    }
    if (s.consequence === "check-artifact-first" && !named(s.artifact)) {
      return `work "${d.task}" step "${s.step}" says to check the artifact first and names no artifact to check`;
    }
    if (
      s.matchPayload !== undefined &&
      (typeof s.matchPayload !== "object" || s.matchPayload === null || Array.isArray(s.matchPayload))
    ) {
      return `work "${d.task}" step "${s.step}" matchPayload must be an object`;
    }
    if (s.matchPayload?.task !== undefined && s.matchPayload.task !== d.task) {
      return `work "${d.task}" step "${s.step}" waits on task "${String(s.matchPayload.task)}"; a step is satisfied by its own work or it is not a step of this work`;
    }
    if (previous && dueMs <= previous.dueMs) {
      return `work "${d.task}" steps do not rise: step "${s.step}" is due at or before step "${previous.step}", so the later expectation would swallow the earlier one`;
    }
    previous = { step: s.step, dueMs };
  }
  const startsMs = d.startsAt !== undefined ? parseInstant(d.startsAt) : null;
  if (startsMs !== null) {
    const first = d.steps[0];
    const firstMs = parseInstant(first.dueAt)!;
    if (firstMs <= startsMs) {
      return `work "${d.task}" step "${first.step}" falls due at or before startsAt; work cannot owe evidence before it starts`;
    }
    const ceiling = options.maxInitialSilenceMinutes;
    if (ceiling !== undefined && firstMs - startsMs > ceiling * 60000) {
      return initialSilenceRefusal(d.task, first.step, firstMs - startsMs, ceiling, "startsAt");
    }
  }
  return null;
}

export function initialSilenceRefusal(
  task: string,
  step: string,
  silenceMs: number,
  ceilingMinutes: number,
  basis: string,
): string {
  return (
    `work "${task}" leaves ${Math.round(silenceMs / 60000)} minutes between ${basis} and its first step "${step}", ` +
    `past the declared ceiling of ${ceilingMinutes} minutes of initial silence; a long deadline does not replace the short net, ` +
    `so declare the first evidence and when it comes`
  );
}

// One declaration, as the obligations its steps are. The mapping
// judges nothing: a guard refuses a bad declaration with the
// problem above, and the commit path refuses what only it can see,
// the ceiling against the true declaration instant included. What
// the mapping does is keep the step's identity, its consequence
// and the work's start on the obligation itself, so the fold reads
// the whole expectation from the record and never has to guess
// which deadline belonged to which task.
export function workObligations(
  declaration: WorkDeclaration,
  options: WorkShapeOptions = {},
): ObligationDecl[] {
  return declaration.steps.map((s) => ({
    name: `${declaration.task}-${s.step}`,
    seat: declaration.seat,
    dueAt: s.dueAt,
    kind: s.kind ?? "work-step",
    subject: declaration.subject ?? declaration.task,
    awaiting: [...s.awaiting],
    matchPayload: { task: declaration.task, ...(s.matchPayload ?? {}) },
    ...(s.successor ? { successor: s.successor } : {}),
    ...(s.detail ? { detail: s.detail } : {}),
    task: declaration.task,
    step: s.step,
    ...(declaration.startsAt ? { startsAt: declaration.startsAt } : {}),
    consequence: s.consequence ?? (s.artifact ? "check-artifact-first" : "ask-the-seat"),
    ...(s.artifact ? { artifact: s.artifact } : {}),
    ...(options.maxInitialSilenceMinutes !== undefined
      ? { maxInitialSilenceMinutes: options.maxInitialSilenceMinutes }
      : {}),
  }));
}

export function workPieceProblem(act: unknown): string | null {
  if (typeof act !== "object" || act === null) return "a piece act must be an object";
  const a = act as Partial<WorkPieceAct>;
  if (!named(a.task)) return "a piece act names no task; progress without a task is a stamp looking for work to borrow";
  if (!named(a.piece)) return `a piece act on "${a.task}" names no piece`;
  if (!named(a.pieceOutcome)) {
    return `a piece act on "${a.task}" piece "${a.piece}" says nothing about what became of it`;
  }
  if (a.nextRunAt !== undefined) {
    const problem = instantProblem(`work "${a.task}" nextRunAt`, a.nextRunAt);
    if (problem) return problem;
  }
  return null;
}

export function workDepositProblem(deposit: unknown): string | null {
  if (typeof deposit !== "object" || deposit === null) return "a work deposit must be an object";
  const d = deposit as Partial<WorkDeposit>;
  if (!named(d.task)) return "a work deposit names no task";
  const finished = instantProblem(`work "${d.task}" finishedAt`, d.finishedAt);
  if (finished) return finished;
  const provenance = d.finishedAtProvenance as Partial<FinishedAtProvenance> | undefined;
  if (!provenance || !named(provenance.source)) {
    return `work "${d.task}" deposits a finishedAt with no provenance; an instant in the past is a claim, and the deposit has to say what evidence carries it`;
  }
  if (provenance.ref !== undefined && !named(provenance.ref)) {
    return `work "${d.task}" finishedAtProvenance carries an empty ref`;
  }
  return null;
}
