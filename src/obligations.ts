import type { ObligationDecl } from "./config.ts";
import { Log, type LogRecord } from "./log.ts";
import { payloadMatches } from "./validate.ts";
import { formatDuration } from "./backlog.ts";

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

export interface ObligationsOptions {
  toVersion?: number;
  asOf?: string;
  replenishment?: ReplenishmentSpec;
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
  status: "open" | "overdue" | "deposited" | "malformed";
  deposit: ObligationPosition | null;
  late: boolean;
  overdueMs: number | null;
  successorExpected: boolean;
  successor: ObligationPosition | null;
}

export type ObligationFindingCode =
  | "obligation-overdue"
  | "overdue-without-successor"
  | "preparation-stopped"
  | "obligation-without-seat"
  | "obligation-without-due-instant";

export interface ObligationFinding {
  code: ObligationFindingCode;
  obligation: string | null;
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

export interface Obligations {
  logPath: string;
  entries: number;
  version: number;
  asOf: string;
  obligations: ObligationState[];
  open: number;
  overdue: number;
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
): LogRecord | null {
  for (const record of records) {
    if (record.seq <= afterSeq) continue;
    if (!transitions.includes(record.transition)) continue;
    if (payloadMatches(record.payload, subset)) return record;
  }
  return null;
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
  const asOfMs = Date.parse(asOf);

  const obligations: ObligationState[] = [];
  const findings: ObligationFinding[] = [];

  for (const record of read) {
    for (const raw of record.obligations ?? []) {
      const o = raw as Partial<ObligationDecl>;
      const name = typeof o.name === "string" && o.name !== "" ? o.name : `(unnamed at #${record.seq})`;
      const seat = typeof o.seat === "string" && o.seat.trim() !== "" ? o.seat : null;
      const dueAt =
        typeof o.dueAt === "string" && !Number.isNaN(Date.parse(o.dueAt)) ? o.dueAt : null;
      const awaiting = Array.isArray(o.awaiting) ? o.awaiting : [];
      const depositRecord = firstMatch(read, record.seq, awaiting, o.matchPayload);
      const successorRecord = o.successor
        ? firstMatch(read, record.seq, o.successor.transitions ?? [], o.successor.matchPayload)
        : null;
      const malformed = seat === null || dueAt === null;
      const overdue =
        !malformed && !depositRecord && dueAt !== null && Date.parse(dueAt) <= asOfMs;
      const state: ObligationState = {
        name,
        seat,
        kind: typeof o.kind === "string" ? o.kind : null,
        subject: typeof o.subject === "string" ? o.subject : null,
        dueAt,
        awaiting,
        ...(typeof o.detail === "string" ? { detail: o.detail } : {}),
        created: { ...position(record), seat: record.seat },
        status: malformed ? "malformed" : depositRecord ? "deposited" : overdue ? "overdue" : "open",
        deposit: depositRecord ? position(depositRecord) : null,
        late: Boolean(depositRecord && dueAt && Date.parse(depositRecord.at) > Date.parse(dueAt)),
        overdueMs: overdue && dueAt ? asOfMs - Date.parse(dueAt) : null,
        successorExpected: Boolean(o.successor),
        successor: successorRecord ? position(successorRecord) : null,
      };
      obligations.push(state);

      if (seat === null) {
        findings.push({
          code: "obligation-without-seat",
          obligation: name,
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
          seat,
          subject: state.subject,
          dueAt: null,
          overdueMs: null,
          detail: `created by ${record.transition} #${record.seq} with no readable due instant, so no reading can ever call it late`,
        });
      }
      if (overdue) {
        findings.push({
          code: "obligation-overdue",
          obligation: name,
          seat,
          subject: state.subject,
          dueAt,
          overdueMs: state.overdueMs,
          detail: `${seat} owed ${awaiting.join(" or ") || "a deposit"} by ${dueAt} and the log holds no such deposit after #${record.seq}`,
        });
        if (state.successorExpected && !successorRecord) {
          findings.push({
            code: "overdue-without-successor",
            obligation: name,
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
    open: obligations.filter((o) => o.status === "open").length,
    overdue: obligations.filter((o) => o.status === "overdue").length,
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
    `obligations: ${reading.obligations.length}, open ${reading.open}, overdue ${reading.overdue}, deposited ${reading.deposited}`,
  );
  const r = reading.replenishment;
  if (r) {
    lines.push(
      `stock: depth ${r.depth} of target ${r.targetDepth} [${r.stock.join(", ")}], live preparation ${r.livePreparation.length} [${r.livePreparation.join(", ")}]`,
    );
  }
  lines.push(`findings: ${reading.findings.length}`);
  for (const finding of reading.findings) {
    lines.push(
      `  ${finding.code}: ${finding.obligation ?? "replenishment"}` +
        (finding.seat ? `, seat ${finding.seat}` : "") +
        (finding.overdueMs !== null ? `, overdue by ${formatDuration(finding.overdueMs)}` : "") +
        `\n    ${finding.detail}`,
    );
  }
  return lines.join("\n");
}
