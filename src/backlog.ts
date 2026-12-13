import { Log, type LogRecord } from "./log.ts";

// The verification backlog: a read over an operation log, nothing
// more. A deposit does not move the state until a different agent
// verifies it, and the verdict is an effect of the deposit, never a
// timer (SPEC.md, Effects). Between the two the deposit waits, and
// nothing so far read the waiting itself: how many deposits stand
// with no verification entry yet, how deep that queue has grown,
// and how old its oldest member is. This fold reads exactly that,
// at the version it is read to and across the history up to it.
// It never writes to the log and never proposes a transition;
// acting on what it shows (throttling producers, adding verifiers)
// stays the operator's transition, as with every other reading.
//
// The fold keeps the launcher flow's names, the ones the Corpus
// inspector keeps (src/inspect.ts): `deposit` enters a session's
// work into the queue; `verified` or `verificationFailed` for the
// same session is its verification entry and drains it. A failed
// verdict drains the queue as surely as a passing one: the queue
// measures work no verifier has read yet, not work that passed. A
// second deposit of a session that is already waiting adds nothing
// (the deposit guard's own rule, kept for a log written without
// it); a deposit after its session's verdict enters the queue
// again. A verdict with no waiting deposit drains nothing.
//
// Age is measured against one instant, `asOf`. The fold's default
// is the instant of the last record it read, so a reading at a past
// version ages that version's queue to that version's moment and
// the same log always folds to the same numbers. The CLI passes the
// wall clock when it reads the whole log, because an operator asking
// how old the oldest unverified deposit is asks about now.

export interface BacklogPosition {
  seq: number;
  version: number;
  at: string;
}

export interface UnverifiedDeposit extends BacklogPosition {
  session: string;
  seat: string;
  ageMs: number;
}

export interface BacklogWait {
  session: string;
  depositSeq: number;
  depositAt: string;
  verdict: "verified" | "failed" | "unverified";
  verdictSeq?: number;
  verdictAt?: string;
  waitMs: number;
}

export interface BacklogPoint extends BacklogPosition {
  transition: string;
  session: string;
  depth: number;
}

export interface Backlog {
  logPath: string;
  // The records folded and the version they reach.
  entries: number;
  version: number;
  asOf: string;
  // At the version read to: the deposits with no verification
  // entry yet (oldest first), their count, and the oldest one's age.
  unverified: UnverifiedDeposit[];
  depth: number;
  oldestAgeMs: number | null;
  // Across the history up to that version: deposits entered,
  // verdicts that drained one, the greatest depth the queue reached
  // (and the record that first reached it), the longest any deposit
  // waited for its verdict (or has waited so far, if it still
  // waits), and one point per record that moved the depth.
  deposits: number;
  drained: number;
  peakDepth: number;
  peakAt: BacklogPosition | null;
  longestWait: BacklogWait | null;
  series: BacklogPoint[];
}

export interface BacklogOptions {
  toVersion?: number;
  asOf?: string;
}

function sessionOf(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const value = (payload as Record<string, unknown>).session;
  return typeof value === "string" && value !== "" ? value : undefined;
}

function elapsed(from: string, to: string): number {
  return Math.max(0, Date.parse(to) - Date.parse(from));
}

export function foldBacklog(
  logPath: string,
  records: LogRecord[],
  options: BacklogOptions = {},
): Backlog {
  const read =
    options.toVersion === undefined
      ? records
      : records.filter((record) => record.version <= options.toVersion!);
  const last = read.length > 0 ? read[read.length - 1] : undefined;
  const asOf = options.asOf ?? last?.at ?? new Date(0).toISOString();

  const waiting = new Map<string, LogRecord>();
  const series: BacklogPoint[] = [];
  const waits: BacklogWait[] = [];
  let deposits = 0;
  let drained = 0;
  let peakDepth = 0;
  let peakAt: BacklogPosition | null = null;

  const point = (record: LogRecord, session: string): void => {
    const depth = waiting.size;
    series.push({
      seq: record.seq,
      version: record.version,
      at: record.at,
      transition: record.transition,
      session,
      depth,
    });
    if (depth > peakDepth) {
      peakDepth = depth;
      peakAt = { seq: record.seq, version: record.version, at: record.at };
    }
  };

  for (const record of read) {
    const session = sessionOf(record.payload);
    if (!session) continue;
    if (record.transition === "deposit") {
      if (waiting.has(session)) continue;
      waiting.set(session, record);
      deposits += 1;
      point(record, session);
    } else if (record.transition === "verified" || record.transition === "verificationFailed") {
      const entered = waiting.get(session);
      if (!entered) continue;
      waiting.delete(session);
      drained += 1;
      waits.push({
        session,
        depositSeq: entered.seq,
        depositAt: entered.at,
        verdict: record.transition === "verified" ? "verified" : "failed",
        verdictSeq: record.seq,
        verdictAt: record.at,
        waitMs: elapsed(entered.at, record.at),
      });
      point(record, session);
    }
  }

  const unverified: UnverifiedDeposit[] = [...waiting.entries()]
    .map(([session, record]) => ({
      session,
      seq: record.seq,
      version: record.version,
      at: record.at,
      seat: record.seat,
      ageMs: elapsed(record.at, asOf),
    }))
    .sort((a, b) => a.seq - b.seq);
  for (const entry of unverified) {
    waits.push({
      session: entry.session,
      depositSeq: entry.seq,
      depositAt: entry.at,
      verdict: "unverified",
      waitMs: entry.ageMs,
    });
  }

  let longestWait: BacklogWait | null = null;
  for (const wait of waits) {
    if (!longestWait || wait.waitMs > longestWait.waitMs) longestWait = wait;
  }

  return {
    logPath,
    entries: read.length,
    version: last?.version ?? 0,
    asOf,
    unverified,
    depth: unverified.length,
    oldestAgeMs: unverified.length > 0 ? unverified[0].ageMs : null,
    deposits,
    drained,
    peakDepth,
    peakAt,
    longestWait,
    series,
  };
}

// Read a log from disk and fold its backlog.
export function backlogLog(logPath: string, options: BacklogOptions = {}): Backlog {
  return foldBacklog(logPath, new Log(logPath).readAll(), options);
}

export function formatDuration(ms: number): string {
  // A mechanical verifier drains in milliseconds; flooring that
  // to "0s" would print a wait that happened as one that did not.
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const total = Math.floor(ms / 1000);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const parts: string[] = [];
  if (days) parts.push(`${days}d`);
  if (days || hours) parts.push(`${hours}h`);
  if (days || hours || minutes) parts.push(`${minutes}m`);
  parts.push(`${seconds}s`);
  return parts.join(" ");
}

// The text reading, in the line style of `acta inspect --config`.
export function renderBacklogText(backlog: Backlog): string {
  const lines: string[] = [];
  lines.push(`log: ${backlog.logPath}`);
  lines.push(`version: ${backlog.version} (${backlog.entries} records read)`);
  lines.push(`as of: ${backlog.asOf}`);
  lines.push(`unverified now: ${backlog.depth}`);
  lines.push(
    `oldest unverified age: ${backlog.oldestAgeMs === null ? "none" : formatDuration(backlog.oldestAgeMs)}`,
  );
  lines.push(
    `peak depth: ${backlog.peakDepth}` +
      (backlog.peakAt
        ? ` (first reached at #${backlog.peakAt.seq} v${backlog.peakAt.version} ${backlog.peakAt.at})`
        : ""),
  );
  lines.push(`deposits: ${backlog.deposits}, drained by a verdict: ${backlog.drained}`);
  const wait = backlog.longestWait;
  lines.push(
    `longest wait: ` +
      (wait
        ? `${formatDuration(wait.waitMs)} (${wait.session}, deposit #${wait.depositSeq}, ` +
          (wait.verdict === "unverified"
            ? "still unverified)"
            : `${wait.verdict} at #${wait.verdictSeq})`)
        : "none"),
  );
  for (const entry of backlog.unverified) {
    lines.push(
      `  unverified: ${entry.session} #${entry.seq} v${entry.version} ${entry.at} ${entry.seat}, age ${formatDuration(entry.ageMs)}`,
    );
  }
  return lines.join("\n");
}
