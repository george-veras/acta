import type { ObligationDecl } from "./config.ts";
import { Log, type LogRecord } from "./log.ts";
import { payloadMatches } from "./validate.ts";
import { formatDuration } from "./backlog.ts";
import { instantProblem, parseInstant, type FinishedAtProvenance } from "./work-shape.ts";

// The obligations fold: a pure read of the log alone, in the family
// of the verification backlog (src/backlog.ts). A transition that
// creates work declares the obligation on its own record, with the
// seat that owes it and the instant it is due (src/config.ts), and
// this fold derives where every obligation stands at any instant
// anyone asks. Nobody sweeps, nobody runs a cadence, and nobody
// has to write an expiry record for the absence to exist: an
// obligation past its due instant without its deposit is a finding
// here by construction, whether or not a watcher ever noticed.
//
// Three findings, each one a real night before it was a type:
//
//   obligation-overdue. The due instant passed and no deposit
//   closed the obligation. A deposit that lands late still closes
//   it, marked late, because the fold reports what happened rather
//   than keeping a grudge; the finding exists only while the work
//   is actually missing.
//
//   overdue-without-successor. The obligation declared what a
//   replacement would look like, it went overdue, and no
//   replacement ever stood in the log. This is the session that
//   dies at 03:04 and whose front simply stops existing, told apart
//   from the session that dies and gets taken over by morning. A
//   successor does not close the original obligation, since the
//   successor carries its own, so both findings can stand and only
//   this one says the front was dropped.
//
//   preparation-stopped. Stock below its target while no
//   preparation obligation is live. Empty hands were never only
//   nobody producing; they were also nobody preparing, and the
//   second half is the one a sweep in prose keeps missing because
//   it looks like nothing happening. Here the conjunction is a
//   derivation: depth from the transitions that enter and leave
//   stock, preparation from obligations of the declared kind that
//   stand open and not yet due. An overdue preparation obligation
//   is not live preparation. It is a preparation that died too.
//
// The fold also refuses to trust the log blindly. The commit path
// will not write an obligation without a seat, but a log can be
// written by hand, by an older build, or by a shadow mapping of
// records that predate obligations, so a seatless or undated
// obligation found in a log is a finding of its own instead of a
// duty the fold quietly skips.
//
// Work declared with steps (src/work-shape.ts) gets a second
// reading from the same fold, task by task. The steps are
// obligations like any other, so they accuse the same way, and
// the work reading answers the questions a loose deadline never
// could: has it started, which pieces stand, when does the next
// window open, when did it actually finish. Silence comes back
// with its cause when the declaration gave it one. A job declared
// in the morning for 19:15 is not started before its hour, never
// a signal that failed to arrive. A batch whose last piece act
// named tomorrow's window is between windows, never a deposit
// that is simply missing. And progress is born only from an act
// that carries the task, the piece and what became of it, because
// a rescheduled deadline borrowing production's stamp is exactly
// how a front that produced nothing reads as freshly touched.
//
// A step whose consequence says to check the artifact first is
// probed before anyone is accused, when the caller injects a
// probe. The fold stays pure over the log by default; the CLI
// passes the real disk. An artifact that stands turns the finding
// into finished-without-deposit, which is a different morning
// from work that stopped, and the two do not share a status.
// Without a probe the finding says in its own text that the
// artifact is to be checked before the seat is asked, so a reader
// with no disk still cannot mistake the accusation for a verdict.
//
// What the fold cannot do is invent the inputs. Stock, its target
// and preparation are the operation's data, passed in the
// replenishment spec, exactly as the coordinator watch takes its
// windows from a context file. A log that never declared stock
// cannot be accused of shallow stock, and the reading says so
// rather than printing a clean bill nobody earned.

export interface ReplenishmentSpec {
  targetDepth: number;
  // The payload field that names one unit of stock. Defaults to
  // "front", the reference operation's word.
  stockKey?: string;
  enters: string[];
  leaves: string[];
  // The obligation kind that counts as preparation in progress.
  preparationKind?: string;
}

// What a probe found where a step said its artifact would be.
// at is the artifact's own stamp when the probe can read one, a
// file's modification instant on disk, and it stays evidence
// beside the finding rather than becoming a finishedAt nobody
// deposited.
export interface ArtifactReading {
  artifact: string;
  exists: boolean;
  at: string | null;
  detail?: string;
}

export type ArtifactProbe = (artifact: string) => ArtifactReading | boolean;

export interface ObligationsOptions {
  toVersion?: number;
  asOf?: string;
  replenishment?: ReplenishmentSpec;
  // Injected, never assumed. Without it the fold is pure over the
  // log and says so where a step wanted its artifact checked.
  artifactProbe?: ArtifactProbe;
}

export interface ObligationPosition {
  seq: number;
  version: number;
  at: string;
  transition: string;
}

export interface ObligationState {
  name: string;
  seat: string | null;
  kind: string | null;
  subject: string | null;
  dueAt: string | null;
  awaiting: string[];
  detail?: string;
  created: ObligationPosition & { seat: string };
  // not-started and finished-without-deposit are statuses of their
  // own on purpose. Folding either one into open or overdue is how
  // a screen paints a job red before its hour, or calls finished
  // work stopped.
  status: "open" | "not-started" | "overdue" | "finished-without-deposit" | "deposited" | "malformed";
  deposit: ObligationPosition | null;
  // Lateness is judged by finishedAt when the deposit carries a
  // trusted one. A deposit written down two days after the work
  // finished does not make the work two days late.
  late: boolean;
  overdueMs: number | null;
  successorExpected: boolean;
  successor: ObligationPosition | null;
  task: string | null;
  step: string | null;
  startsAt: string | null;
  consequence: string | null;
  artifact: string | null;
  artifactReading: ArtifactReading | null;
  finishedAt: string | null;
  finishedAtProvenance: FinishedAtProvenance | null;
  recordingLagMs: number | null;
}

export type ObligationFindingCode =
  | "obligation-overdue"
  | "overdue-without-successor"
  | "preparation-stopped"
  | "obligation-without-seat"
  | "obligation-without-due-instant"
  | "finished-without-deposit"
  | "unreadable-instant"
  | "finished-at-in-the-future"
  | "finished-at-before-start"
  | "pieces-exceed-declared-total"
  | "deposit-without-provenance";

export interface ObligationFinding {
  code: ObligationFindingCode;
  obligation: string | null;
  task: string | null;
  seat: string | null;
  subject: string | null;
  dueAt: string | null;
  overdueMs: number | null;
  detail: string;
}

export interface ReplenishmentReading {
  targetDepth: number;
  depth: number;
  stock: string[];
  livePreparation: string[];
  stopped: boolean;
  // The last record that moved the stock, when one did. A stopped
  // reading with no stock record at all is a different accusation
  // from one where stock drained last night, and the reader should
  // not have to guess which one it is holding.
  lastStockChange: ObligationPosition | null;
}

// One declared piece of work, read back whole. The steps stand in
// the obligations list as themselves; this reading is the task
// they belong to, with the pieces, the windows and the deposit
// beside them.
export interface WorkPieceState {
  piece: string;
  pieceOutcome: string;
  // The latest act on this piece. A piece that failed on Tuesday
  // and landed on Wednesday stands deposited, with Wednesday's act
  // as its evidence.
  lastAct: ObligationPosition;
  acts: number;
}

export interface WorkSilence {
  cause:
    | "not-started-yet"
    | "between-windows"
    | "within-expectation"
    | "step-overdue"
    | "finished-without-deposit"
    | "finished";
  // The instant the cause runs to, when it has one: the start, the
  // next window, the next step's due instant.
  until: string | null;
  detail: string;
}

export interface WorkState {
  task: string;
  seat: string | null;
  subject: string | null;
  declared: ObligationPosition & { seat: string };
  startsAt: string | null;
  status:
    | "not-started"
    | "awaiting-first-signal"
    | "in-progress"
    | "between-windows"
    | "overdue"
    | "finished-without-deposit"
    | "finished";
  silence: WorkSilence;
  steps: string[];
  nextStep: string | null;
  piecesTotal: number | null;
  pieces: WorkPieceState[];
  piecesDeposited: string[];
  // The names still missing when the declaration named its pieces,
  // and null when it only ever gave a count. The count stands
  // either way; the names are never invented to fill the field.
  piecesMissing: string[] | null;
  piecesMissingCount: number | null;
  // Pieces an act deposited that the declaration never named.
  piecesUndeclared: string[];
  // Progress is only ever a piece act. lastAct is the newest record
  // that mentions the task at all, bureaucracy included, and the
  // two stand side by side so a rescheduled deadline can be seen
  // for what it is instead of freshening the work.
  lastProgress: (ObligationPosition & { piece: string; pieceOutcome: string }) | null;
  lastAct: ObligationPosition | null;
  nextRunAt: string | null;
  deposit: ObligationPosition | null;
  // Deposits after the first. The first deposit closes the work
  // and keeps its instants; a repeat neither duplicates the
  // finish nor reopens anything, and it stands here rather than
  // disappearing.
  duplicateDeposits: ObligationPosition[];
  finishedAt: string | null;
  finishedAtProvenance: FinishedAtProvenance | null;
  // Judged by finishedAt, from startsAt when the work declared one
  // and from the declaration otherwise. Null when no finishedAt
  // can be trusted, because a duration computed from the record's
  // stamp is the retroactive-deposit lie with a field name.
  durationMs: number | null;
  recordingLagMs: number | null;
  late: boolean;
}

export interface Obligations {
  logPath: string;
  entries: number;
  version: number;
  asOf: string;
  obligations: ObligationState[];
  work: WorkState[];
  open: number;
  notStarted: number;
  overdue: number;
  finishedWithoutDeposit: number;
  deposited: number;
  findings: ObligationFinding[];
  replenishment: ReplenishmentReading | null;
}

function position(record: LogRecord): ObligationPosition {
  return { seq: record.seq, version: record.version, at: record.at, transition: record.transition };
}

function firstMatch(
  records: LogRecord[],
  afterSeq: number,
  transitions: string[],
  subset?: Record<string, unknown>,
  predicate?: (record: LogRecord) => boolean,
): LogRecord | null {
  for (const record of records) {
    if (record.seq <= afterSeq) continue;
    if (!transitions.includes(record.transition)) continue;
    if (predicate && !predicate(record)) continue;
    if (payloadMatches(record.payload, subset)) return record;
  }
  return null;
}

const payloadOf = (record: LogRecord): Record<string, unknown> =>
  typeof record.payload === "object" && record.payload !== null && !Array.isArray(record.payload)
    ? (record.payload as Record<string, unknown>)
    : {};

const namedString = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;

// A piece act is the only act that counts as progress, and the
// shape is the whole rule: the task, the piece, and what became of
// it. No transition name is consulted, because an embedder names
// its own transitions, and no front is consulted either, because
// mentioning a front is how bureaucracy used to borrow the stamp.
function isPieceAct(record: LogRecord): boolean {
  const p = payloadOf(record);
  return Boolean(namedString(p.task) && namedString(p.piece) && namedString(p.pieceOutcome));
}

// A work deposit act: a record on the task that carries a
// finishedAt. Together with a piece act this is the only shape
// that can satisfy a work step, so bureaucracy on the task, a
// rescheduled deadline above all, cannot close a step by naming
// the task in a transition the step happens to await.
function isDepositAct(record: LogRecord): boolean {
  return "finishedAt" in payloadOf(record);
}

function satisfiesWorkStep(record: LogRecord): boolean {
  return isPieceAct(record) || isDepositAct(record);
}

// One task's records, gathered before the obligations are judged,
// because the deposit that closes a task also closes its steps.
// Work that finished does not keep an overdue signal step standing
// beside it forever just because the signal act never came; the
// finish is the evidence, marked late where it was late.
interface WorkGroup {
  task: string;
  record: LogRecord;
  declaredSteps: Partial<ObligationDecl>[];
  seat: string | null;
  subject: string | null;
  startsAt: string | null;
  acts: LogRecord[];
  pieceActs: LogRecord[];
  depositRecord: LogRecord | null;
  duplicateDeposits: LogRecord[];
  finishedAt: string | null;
  // The finishedAt the fold will judge duration and lateness by.
  // An instant without a timezone, without provenance, before the
  // work started or after the record that carries it is accused in
  // a finding and trusted for nothing.
  trustedFinishedMs: number | null;
  provenance: FinishedAtProvenance | null;
  findings: ObligationFinding[];
}

function workFinding(
  group: Pick<WorkGroup, "task" | "seat" | "subject">,
  code: ObligationFindingCode,
  detail: string,
): ObligationFinding {
  return {
    code,
    obligation: null,
    task: group.task,
    seat: group.seat,
    subject: group.subject,
    dueAt: null,
    overdueMs: null,
    detail,
  };
}

function gatherWork(records: LogRecord[]): WorkGroup[] {
  const declarations: { task: string; record: LogRecord; steps: Partial<ObligationDecl>[] }[] = [];
  for (const record of records) {
    const byTask = new Map<string, Partial<ObligationDecl>[]>();
    for (const raw of record.obligations ?? []) {
      const o = raw as Partial<ObligationDecl>;
      const task = namedString(o.task);
      if (task) byTask.set(task, [...(byTask.get(task) ?? []), o]);
    }
    for (const [task, steps] of byTask) declarations.push({ task, record, steps });
  }

  return declarations.map(({ task, record, steps }, index) => {
    const payload = payloadOf(record);
    // A task declared again later owns the acts after its own
    // declaration. The earlier work keeps the acts it actually
    // received instead of inheriting its namesake's progress.
    const next = declarations.slice(index + 1).find((d) => d.task === task);
    const acts = records.filter(
      (r) =>
        r.seq > record.seq &&
        (next === undefined || r.seq < next.record.seq) &&
        payloadOf(r).task === task,
    );
    const group: WorkGroup = {
      task,
      record,
      declaredSteps: steps,
      seat: namedString(steps[0]?.seat) ?? namedString(payload.seat),
      subject: namedString(steps[0]?.subject) ?? namedString(payload.subject) ?? namedString(payload.front),
      startsAt: null,
      acts,
      pieceActs: acts.filter(isPieceAct),
      depositRecord: null,
      duplicateDeposits: [],
      finishedAt: null,
      trustedFinishedMs: null,
      provenance: null,
      findings: [],
    };

    const startsRaw = steps.find((s) => s.startsAt !== undefined)?.startsAt ?? payload.startsAt;
    if (startsRaw !== undefined) {
      if (parseInstant(startsRaw) !== null) group.startsAt = startsRaw as string;
      else {
        group.findings.push(
          workFinding(
            group,
            "unreadable-instant",
            `${instantProblem(`work "${task}" startsAt`, startsRaw)}; the commit path refuses this shape, so the reading treats the work as starting at its declaration and says why`,
          ),
        );
      }
    }

    for (const act of group.pieceActs) {
      const nextRunAt = payloadOf(act).nextRunAt;
      if (nextRunAt !== undefined && parseInstant(nextRunAt) === null) {
        group.findings.push(
          workFinding(
            group,
            "unreadable-instant",
            `${instantProblem(`work "${task}" nextRunAt at #${act.seq}`, nextRunAt)}; a window nobody can place on a clock cannot explain a silence`,
          ),
        );
      }
    }

    // The deposit is an act on the task that carries a finishedAt
    // and is not a piece act. The first one closes the work. A
    // repeat, which real logs hold because a coordinator and a
    // wrapper can both write the same finish, neither duplicates
    // it nor reopens it.
    const deposits = acts.filter((r) => !isPieceAct(r) && "finishedAt" in payloadOf(r));
    group.depositRecord = deposits[0] ?? null;
    group.duplicateDeposits = deposits.slice(1);
    if (group.depositRecord) {
      const p = payloadOf(group.depositRecord);
      const rawProvenance =
        typeof p.finishedAtProvenance === "object" && p.finishedAtProvenance !== null
          ? (p.finishedAtProvenance as Record<string, unknown>)
          : null;
      const source = namedString(rawProvenance?.source);
      const ref = namedString(rawProvenance?.ref);
      group.provenance = source ? { source, ...(ref ? { ref } : {}) } : null;
      const finishedMs = parseInstant(p.finishedAt);
      if (finishedMs === null) {
        group.findings.push(
          workFinding(
            group,
            "unreadable-instant",
            `${instantProblem(`work "${task}" finishedAt at #${group.depositRecord.seq}`, p.finishedAt)}; the deposit still closes the work, and no duration is computed from an instant nobody can place`,
          ),
        );
      } else {
        group.finishedAt = p.finishedAt as string;
        const startMs = group.startsAt ? parseInstant(group.startsAt)! : Date.parse(record.at);
        if (!group.provenance) {
          group.findings.push(
            workFinding(
              group,
              "deposit-without-provenance",
              `the deposit at #${group.depositRecord.seq} claims the work finished at ${group.finishedAt} and names no evidence for it, so the reading keeps the claim and judges nothing by it`,
            ),
          );
        } else if (finishedMs > Date.parse(group.depositRecord.at)) {
          group.findings.push(
            workFinding(
              group,
              "finished-at-in-the-future",
              `the deposit at #${group.depositRecord.seq} was written at ${group.depositRecord.at} and claims the work finished later, at ${group.finishedAt}; a source from the future is a wrong clock or a wrong field, and no duration comes out of it`,
            ),
          );
        } else if (finishedMs < startMs) {
          group.findings.push(
            workFinding(
              group,
              "finished-at-before-start",
              `the deposit at #${group.depositRecord.seq} claims the work finished at ${group.finishedAt}, before ${group.startsAt ? `its declared start ${group.startsAt}` : `its declaration ${record.at}`}; the evidence is older than the work, so it is not this work's finish`,
            ),
          );
        } else {
          group.trustedFinishedMs = finishedMs;
        }
      }
    }

    // Settled pieces past the declared total are an excess the
    // fold accuses, with names declared or not. The count is
    // judged on the latest act per piece, the same reading
    // readWork gives the pieces themselves.
    const declaredNamesForTotal =
      Array.isArray(payload.pieces) && payload.pieces.every((x) => namedString(x))
        ? [...new Set(payload.pieces as string[])]
        : null;
    const piecesTotalForExcess =
      Number.isInteger(payload.piecesTotal) && (payload.piecesTotal as number) >= 1
        ? (payload.piecesTotal as number)
        : (declaredNamesForTotal?.length ?? null);
    if (piecesTotalForExcess !== null) {
      const latestOutcome = new Map<string, string>();
      for (const act of group.pieceActs) {
        const p = payloadOf(act);
        latestOutcome.set(p.piece as string, p.pieceOutcome as string);
      }
      const settledCount = [...latestOutcome.values()].filter(
        (outcome) => outcome === "deposited" || outcome === "skipped",
      ).length;
      if (settledCount > piecesTotalForExcess) {
        group.findings.push(
          workFinding(
            group,
            "pieces-exceed-declared-total",
            `${settledCount} pieces stand settled (deposited or skipped) against a declared piecesTotal of ${piecesTotalForExcess} for work "${task}"; the fold keeps the pieces it found and accuses the excess rather than presenting ${settledCount} of ${piecesTotalForExcess} as if the count agreed`,
          ),
        );
      }
    }
    return group;
  });
}

function readWork(group: WorkGroup, states: ObligationState[], asOfMs: number): WorkState {
  const payload = payloadOf(group.record);
  const declaredPieces =
    Array.isArray(payload.pieces) && payload.pieces.every((x) => namedString(x))
      ? [...new Set(payload.pieces as string[])]
      : null;
  const piecesTotal =
    Number.isInteger(payload.piecesTotal) && (payload.piecesTotal as number) >= 1
      ? (payload.piecesTotal as number)
      : (declaredPieces?.length ?? null);

  // Pieces by name, latest act winning. The same piece deposited
  // twice, even under the same stamp, is one piece standing, which
  // sounds too obvious to state until a batch reads four of six
  // because one window wrote its piece twice.
  const byPiece = new Map<string, WorkPieceState>();
  for (const act of group.pieceActs) {
    const p = payloadOf(act);
    const piece = p.piece as string;
    byPiece.set(piece, {
      piece,
      pieceOutcome: p.pieceOutcome as string,
      lastAct: position(act),
      acts: (byPiece.get(piece)?.acts ?? 0) + 1,
    });
  }
  const pieces = [...byPiece.values()];
  const deposited = pieces.filter((x) => x.pieceOutcome === "deposited").map((x) => x.piece);
  // A failed piece is still owed. A skipped one was decided, in an
  // act with its name on it, and counting it missing forever would
  // punish the batch that wrote the decision down.
  const settled = pieces
    .filter((x) => x.pieceOutcome === "deposited" || x.pieceOutcome === "skipped")
    .map((x) => x.piece);
  const missing = declaredPieces ? declaredPieces.filter((x) => !settled.includes(x)) : null;
  const missingCount =
    missing !== null
      ? missing.length
      : piecesTotal !== null
        ? Math.max(0, piecesTotal - settled.length)
        : null;

  const lastPieceAct = group.pieceActs[group.pieceActs.length - 1] ?? null;
  // The next window is the last piece act's own word. An earlier
  // act's nextRunAt does not survive a later act that named none,
  // because the work has spoken since.
  const nextRunRaw = lastPieceAct ? payloadOf(lastPieceAct).nextRunAt : undefined;
  const nextRunAt = parseInstant(nextRunRaw) !== null ? (nextRunRaw as string) : null;

  const overdueStep = states.find((s) => s.status === "overdue") ?? null;
  const undepositedStep = states.find((s) => s.status === "finished-without-deposit") ?? null;
  const nextStep =
    states.find((s) => s.status !== "deposited" && s.status !== "malformed") ?? null;
  const startsMs = group.startsAt ? parseInstant(group.startsAt)! : null;

  let status: WorkState["status"];
  let silence: WorkSilence;
  if (group.depositRecord) {
    status = "finished";
    silence = {
      cause: "finished",
      until: null,
      detail: group.finishedAt
        ? `the work finished at ${group.finishedAt} and the deposit was written at ${group.depositRecord.at}`
        : `the deposit stands at #${group.depositRecord.seq}, with no finishedAt the reading can trust`,
    };
  } else if (startsMs !== null && asOfMs < startsMs) {
    status = "not-started";
    silence = {
      cause: "not-started-yet",
      until: group.startsAt,
      detail: `declared at ${group.record.at} to start at ${group.startsAt}, so the silence before its hour is the plan, not a signal that failed to arrive`,
    };
  } else if (overdueStep) {
    // An overdue step outranks a declared next window. A window
    // explains silence the declaration allowed; it does not excuse
    // an expectation that already passed.
    status = "overdue";
    silence = {
      cause: "step-overdue",
      until: overdueStep.dueAt,
      detail: `step "${overdueStep.step ?? overdueStep.name}" fell due at ${overdueStep.dueAt} with nothing in the log to satisfy it`,
    };
  } else if (undepositedStep) {
    status = "finished-without-deposit";
    silence = {
      cause: "finished-without-deposit",
      until: null,
      detail: `the artifact for step "${undepositedStep.step ?? undepositedStep.name}" stands at ${undepositedStep.artifact}, so the work finished and the deposit is what is missing`,
    };
  } else if (nextRunAt && parseInstant(nextRunAt)! > asOfMs && (missingCount ?? 0) > 0) {
    status = "between-windows";
    silence = {
      cause: "between-windows",
      until: nextRunAt,
      detail:
        `${deposited.length} of ${piecesTotal ?? "?"} pieces stand deposited` +
        (missing ? `, with ${missing.join(", ")} still missing` : "") +
        `, and the last piece act named the next window at ${nextRunAt}, so this is a batch between windows and not a missing deposit`,
    };
  } else if (group.pieceActs.length > 0) {
    status = "in-progress";
    silence = {
      cause: "within-expectation",
      until: nextStep?.dueAt ?? null,
      detail: `progress stands in the log and no step has fallen due${nextStep?.dueAt ? `; the next expectation is step "${nextStep.step ?? nextStep.name}" at ${nextStep.dueAt}` : ""}`,
    };
  } else {
    status = "awaiting-first-signal";
    silence = {
      cause: "within-expectation",
      until: nextStep?.dueAt ?? null,
      detail: `the work has started and no piece act stands yet${nextStep?.dueAt ? `, and the first step "${nextStep.step ?? nextStep.name}" is not due until ${nextStep.dueAt}` : ""}`,
    };
  }

  const finalDue = [...states].reverse().find((s) => s.dueAt)?.dueAt ?? null;
  const judgedMs =
    group.trustedFinishedMs ?? (group.depositRecord ? Date.parse(group.depositRecord.at) : null);
  return {
    task: group.task,
    seat: group.seat,
    subject: group.subject,
    declared: { ...position(group.record), seat: group.record.seat },
    startsAt: group.startsAt,
    status,
    silence,
    steps: states.map((s) => s.name),
    nextStep: nextStep?.name ?? null,
    piecesTotal,
    pieces,
    piecesDeposited: deposited,
    piecesMissing: missing,
    piecesMissingCount: missingCount,
    piecesUndeclared: declaredPieces ? deposited.filter((x) => !declaredPieces.includes(x)) : [],
    lastProgress: lastPieceAct
      ? {
          ...position(lastPieceAct),
          piece: payloadOf(lastPieceAct).piece as string,
          pieceOutcome: payloadOf(lastPieceAct).pieceOutcome as string,
        }
      : null,
    lastAct: group.acts.length > 0 ? position(group.acts[group.acts.length - 1]) : null,
    nextRunAt,
    deposit: group.depositRecord ? position(group.depositRecord) : null,
    duplicateDeposits: group.duplicateDeposits.map(position),
    finishedAt: group.finishedAt,
    finishedAtProvenance: group.provenance,
    durationMs:
      group.trustedFinishedMs !== null
        ? group.trustedFinishedMs - (startsMs ?? Date.parse(group.record.at))
        : null,
    recordingLagMs:
      group.trustedFinishedMs !== null && group.depositRecord
        ? Date.parse(group.depositRecord.at) - group.trustedFinishedMs
        : null,
    late: Boolean(judgedMs !== null && finalDue && judgedMs > parseInstant(finalDue)!),
  };
}

export function foldObligations(
  logPath: string,
  records: LogRecord[],
  options: ObligationsOptions = {},
): Obligations {
  const read =
    options.toVersion === undefined
      ? records
      : records.filter((record) => record.version <= options.toVersion!);
  const last = read.length > 0 ? read[read.length - 1] : undefined;
  const asOf = options.asOf ?? last?.at ?? new Date(0).toISOString();
  if (options.asOf !== undefined && parseInstant(options.asOf) === null) {
    throw new Error(`${instantProblem("asOf", options.asOf)}; a reading at an instant nobody can place would accuse by timezone`);
  }
  const asOfMs = Date.parse(asOf);

  const obligations: ObligationState[] = [];
  const findings: ObligationFinding[] = [];
  const groups = gatherWork(read);
  const groupOf = (record: LogRecord, task: string | null) =>
    task === null ? null : (groups.find((g) => g.record.seq === record.seq && g.task === task) ?? null);
  // One probe per artifact per reading. Steps of one task often
  // name the same file, and a reading that stats it three times
  // can still only honestly report the disk it met once.
  const probed = new Map<string, ArtifactReading>();
  const probe = (artifact: string): ArtifactReading | null => {
    if (!options.artifactProbe) return null;
    const held = probed.get(artifact);
    if (held) return held;
    let reading: ArtifactReading;
    try {
      const answer = options.artifactProbe(artifact);
      reading =
        typeof answer === "boolean" ? { artifact, exists: answer, at: null } : { ...answer, artifact };
    } catch (caught) {
      reading = {
        artifact,
        exists: false,
        at: null,
        detail: `the artifact probe failed: ${caught instanceof Error ? caught.message : String(caught)}`,
      };
    }
    probed.set(artifact, reading);
    return reading;
  };

  for (const record of read) {
    for (const raw of record.obligations ?? []) {
      const o = raw as Partial<ObligationDecl>;
      const name = typeof o.name === "string" && o.name !== "" ? o.name : `(unnamed at #${record.seq})`;
      const seat = typeof o.seat === "string" && o.seat.trim() !== "" ? o.seat : null;
      // A due instant without a timezone is no due instant. Reading
      // it in the reader's timezone would make the same log overdue
      // in one city and comfortable in another.
      const dueAt = parseInstant(o.dueAt) !== null ? (o.dueAt as string) : null;
      const awaiting = Array.isArray(o.awaiting) ? o.awaiting : [];
      const task = namedString(o.task);
      const group = groupOf(record, task);
      // A work step (an obligation carrying a task) is satisfied
      // only by a piece act or a work deposit act, whatever
      // transition its awaiting names. An ordinary obligation,
      // with no task, keeps the plain match it always had.
      const matched = firstMatch(
        read,
        record.seq,
        awaiting,
        o.matchPayload,
        task !== null ? satisfiesWorkStep : undefined,
      );
      // The task's deposit closes its steps too, whichever act came
      // first. The step's own act keeps the credit when it stands.
      const depositRecord =
        matched && group?.depositRecord
          ? matched.seq <= group.depositRecord.seq
            ? matched
            : group.depositRecord
          : (matched ?? group?.depositRecord ?? null);
      const successorRecord = o.successor
        ? firstMatch(read, record.seq, o.successor.transitions ?? [], o.successor.matchPayload)
        : null;
      const malformed = seat === null || dueAt === null;
      const startsAt =
        group?.startsAt ?? (parseInstant(o.startsAt) !== null ? (o.startsAt as string) : null);
      const notStarted =
        !malformed && !depositRecord && startsAt !== null && asOfMs < parseInstant(startsAt)!;
      const pastDue =
        !malformed && !depositRecord && !notStarted && dueAt !== null && parseInstant(dueAt)! <= asOfMs;
      const consequence = namedString(o.consequence);
      const artifact = namedString(o.artifact);
      const artifactReading =
        pastDue && consequence === "check-artifact-first" && artifact ? probe(artifact) : null;
      // An artifact stamped before the work began is not this
      // work's finish. It does not convert the step; the step
      // reads overdue and the finding names the pre-existing
      // artifact and its stamp. No stamp, or a stamp at or after
      // the start, converts the way it always did.
      const artifactStampMs = artifactReading?.at ? parseInstant(artifactReading.at) : null;
      const workStartMs = startsAt !== null ? parseInstant(startsAt) : Date.parse(record.at);
      const artifactPredatesWork = Boolean(
        artifactReading?.exists &&
          artifactStampMs !== null &&
          workStartMs !== null &&
          !Number.isNaN(workStartMs) &&
          artifactStampMs < workStartMs,
      );
      const undeposited = Boolean(pastDue && artifactReading?.exists && !artifactPredatesWork);
      const overdue = pastDue && !undeposited;
      const isWorkDeposit = Boolean(group && depositRecord && depositRecord.seq === group.depositRecord?.seq);
      const judgedMs = depositRecord
        ? isWorkDeposit && group!.trustedFinishedMs !== null
          ? group!.trustedFinishedMs
          : Date.parse(depositRecord.at)
        : null;
      const state: ObligationState = {
        name,
        seat,
        kind: typeof o.kind === "string" ? o.kind : null,
        subject: typeof o.subject === "string" ? o.subject : null,
        dueAt,
        awaiting,
        ...(typeof o.detail === "string" ? { detail: o.detail } : {}),
        created: { ...position(record), seat: record.seat },
        status: malformed
          ? "malformed"
          : depositRecord
            ? "deposited"
            : notStarted
              ? "not-started"
              : undeposited
                ? "finished-without-deposit"
                : overdue
                  ? "overdue"
                  : "open",
        deposit: depositRecord ? position(depositRecord) : null,
        late: Boolean(judgedMs !== null && dueAt && judgedMs > parseInstant(dueAt)!),
        overdueMs: pastDue && dueAt ? asOfMs - parseInstant(dueAt)! : null,
        successorExpected: Boolean(o.successor),
        successor: successorRecord ? position(successorRecord) : null,
        task,
        step: namedString(o.step),
        startsAt,
        consequence,
        artifact,
        artifactReading,
        finishedAt: isWorkDeposit ? group!.finishedAt : null,
        finishedAtProvenance: isWorkDeposit ? group!.provenance : null,
        recordingLagMs:
          isWorkDeposit && group!.trustedFinishedMs !== null
            ? Date.parse(depositRecord!.at) - group!.trustedFinishedMs
            : null,
      };
      obligations.push(state);

      if (seat === null) {
        findings.push({
          code: "obligation-without-seat",
          obligation: name,
          task,
          seat: null,
          subject: state.subject,
          dueAt,
          overdueMs: null,
          detail: `created by ${record.transition} #${record.seq} with nobody named to owe it; the commit path refuses this shape, so this record was written by hand, by an older build, or by a shadow mapping`,
        });
      }
      if (dueAt === null) {
        findings.push({
          code: "obligation-without-due-instant",
          obligation: name,
          task,
          seat,
          subject: state.subject,
          dueAt: null,
          overdueMs: null,
          detail:
            typeof o.dueAt === "string" && o.dueAt !== "" && !Number.isNaN(Date.parse(o.dueAt))
              ? `created by ${record.transition} #${record.seq} with a dueAt that carries no timezone (${o.dueAt}), so the same log would read overdue in one city and comfortable in another; the commit path refuses this shape`
              : `created by ${record.transition} #${record.seq} with no readable due instant, so no reading can ever call it late`,
        });
      }
      if (undeposited) {
        findings.push({
          code: "finished-without-deposit",
          obligation: name,
          task,
          seat,
          subject: state.subject,
          dueAt,
          overdueMs: state.overdueMs,
          detail:
            `step "${state.step ?? name}" fell due at ${dueAt} and its artifact already stands at ${artifact}` +
            (artifactReading?.at ? `, stamped ${artifactReading.at}` : "") +
            `, so the work finished and nobody deposited it; the deposit is what is owed, and ${seat} is not to be asked why the work stopped`,
        });
      }
      if (overdue) {
        // The consequence travels with the accusation. A reader who
        // only learns that a step is late will go and ask the seat,
        // which is the one move a check-artifact-first step told
        // them not to make first.
        const consequenceText =
          artifactPredatesWork && artifact
            ? `; the step said to check the artifact first and ${artifact} already existed before the work began, stamped ${artifactReading?.at}, before the work's start ${startsAt ?? record.at}, so it is not this work's finish and the seat is the next question`
            : consequence === "check-artifact-first" && artifact
            ? artifactReading
              ? `; the step said to check the artifact first and ${artifact} is not there${artifactReading.detail ? ` (${artifactReading.detail})` : ""}, so the seat is the next question`
              : `; the step said to check the artifact first, so check ${artifact} before asking ${seat}, because this reading had no disk to probe`
            : consequence && consequence !== "ask-the-seat"
              ? `; the step's declared consequence is ${consequence}`
              : "";
        findings.push({
          code: "obligation-overdue",
          obligation: name,
          task,
          seat,
          subject: state.subject,
          dueAt,
          overdueMs: state.overdueMs,
          detail: `${seat} owed ${awaiting.join(" or ") || "a deposit"} by ${dueAt} and the log holds no such deposit after #${record.seq}${consequenceText}`,
        });
        if (state.successorExpected && !successorRecord) {
          findings.push({
            code: "overdue-without-successor",
            obligation: name,
            task,
            seat,
            subject: state.subject,
            dueAt,
            overdueMs: state.overdueMs,
            detail: `nothing took this work over: no ${(o.successor?.transitions ?? []).join(" or ")} matching it stands after #${record.seq}, so the front was dropped, not handed on`,
          });
        }
      }
    }
  }

  const work = groups.map((group) => {
    findings.push(...group.findings);
    return readWork(
      group,
      obligations.filter((o) => o.created.seq === group.record.seq && o.task === group.task),
      asOfMs,
    );
  });

  let replenishment: ReplenishmentReading | null = null;
  const spec = options.replenishment;
  if (spec) {
    const key = spec.stockKey ?? "front";
    const kind = spec.preparationKind ?? "preparation";
    const stock = new Set<string>();
    let lastStockChange: ObligationPosition | null = null;
    for (const record of read) {
      const enters = spec.enters.includes(record.transition);
      const leaves = spec.leaves.includes(record.transition);
      if (!enters && !leaves) continue;
      const value =
        typeof record.payload === "object" && record.payload !== null
          ? (record.payload as Record<string, unknown>)[key]
          : undefined;
      if (typeof value !== "string" || value === "") continue;
      if (enters) stock.add(value);
      if (leaves) stock.delete(value);
      lastStockChange = position(record);
    }
    const livePreparation = obligations
      .filter((o) => o.kind === kind && o.status === "open")
      .map((o) => o.name);
    const stopped = stock.size < spec.targetDepth && livePreparation.length === 0;
    replenishment = {
      targetDepth: spec.targetDepth,
      depth: stock.size,
      stock: [...stock].sort(),
      livePreparation,
      stopped,
      lastStockChange,
    };
    if (stopped) {
      findings.push({
        code: "preparation-stopped",
        obligation: null,
        task: null,
        seat: null,
        subject: null,
        dueAt: null,
        overdueMs: null,
        detail:
          `stock depth ${stock.size} is below the target ${spec.targetDepth} and no ${kind} obligation stands live, ` +
          `so nobody is preparing the work that would refill it` +
          (lastStockChange
            ? `; stock last moved at #${lastStockChange.seq} ${lastStockChange.transition} ${lastStockChange.at}`
            : `; the log holds no stock record at all`),
      });
    }
  }

  return {
    logPath,
    entries: read.length,
    version: last?.version ?? 0,
    asOf,
    obligations,
    work,
    open: obligations.filter((o) => o.status === "open").length,
    notStarted: obligations.filter((o) => o.status === "not-started").length,
    overdue: obligations.filter((o) => o.status === "overdue").length,
    finishedWithoutDeposit: obligations.filter((o) => o.status === "finished-without-deposit").length,
    deposited: obligations.filter((o) => o.status === "deposited").length,
    findings,
    replenishment,
  };
}

export function obligationsLog(logPath: string, options: ObligationsOptions = {}): Obligations {
  return foldObligations(logPath, new Log(logPath).readAll(), options);
}

export function renderObligationsText(reading: Obligations): string {
  const lines: string[] = [];
  lines.push(`log: ${reading.logPath}`);
  lines.push(`version: ${reading.version} (${reading.entries} records read)`);
  lines.push(`as of: ${reading.asOf}`);
  lines.push(
    `obligations: ${reading.obligations.length}, open ${reading.open}, not started ${reading.notStarted}, overdue ${reading.overdue}, finished without deposit ${reading.finishedWithoutDeposit}, deposited ${reading.deposited}`,
  );
  const r = reading.replenishment;
  if (r) {
    lines.push(
      `stock: depth ${r.depth} of target ${r.targetDepth} [${r.stock.join(", ")}], live preparation ${r.livePreparation.length} [${r.livePreparation.join(", ")}]`,
    );
  }
  if (reading.work.length > 0) {
    lines.push(`work: ${reading.work.length}`);
    for (const w of reading.work) {
      lines.push(
        `  ${w.task}: ${w.status}` +
          (w.seat ? `, seat ${w.seat}` : "") +
          (w.startsAt ? `, starts ${w.startsAt}` : "") +
          (w.piecesTotal !== null
            ? `, pieces ${w.piecesDeposited.length} of ${w.piecesTotal} deposited` +
              (w.piecesMissing && w.piecesMissing.length > 0 ? ` (missing ${w.piecesMissing.join(", ")})` : "")
            : "") +
          (w.nextRunAt ? `, next window ${w.nextRunAt}` : "") +
          (w.lastProgress ? `, last progress #${w.lastProgress.seq} ${w.lastProgress.piece} ${w.lastProgress.pieceOutcome} ${w.lastProgress.at}` : ", no progress in the log") +
          (w.finishedAt ? `, finished ${w.finishedAt}` : "") +
          (w.recordingLagMs !== null && w.recordingLagMs > 0
            ? `, recorded ${formatDuration(w.recordingLagMs)} later`
            : "") +
          `\n    ${w.silence.detail}`,
      );
    }
  }
  lines.push(`findings: ${reading.findings.length}`);
  for (const finding of reading.findings) {
    lines.push(
      `  ${finding.code}: ${finding.obligation ?? finding.task ?? "replenishment"}` +
        (finding.seat ? `, seat ${finding.seat}` : "") +
        (finding.overdueMs !== null ? `, overdue by ${formatDuration(finding.overdueMs)}` : "") +
        `\n    ${finding.detail}`,
    );
  }
  return lines.join("\n");
}
