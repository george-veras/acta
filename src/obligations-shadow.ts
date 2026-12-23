import { Log, type LogRecord } from "./log.ts";
import { foldObligations, type ObligationFinding, type ObligationState } from "./obligations.ts";
import { formatDuration } from "./backlog.ts";

// The shadow reader: what the obligations fold would have accused
// in a log written before obligations existed, without writing a
// byte anywhere. It maps the legacy records it can honestly map,
// in memory only, runs the same fold the real thing runs, and puts
// the result beside what the watcher actually wrote, so adopting
// obligations can be argued from a comparison instead of from a
// promise.
//
// Shadow is a measurement, not a migration. It does not append to
// the log, does not block anything, and does not retire a single
// clause, watch or sweep. The clauses stay until the comparison
// says they can go, and that decision belongs to the operator.
//
// The mapping, and where it stops:
//
//   sessionDeclared becomes a deposit obligation. The real due
//   instant lived in the deadlines sidecar beside the log, never in
//   the log itself, so the shadow takes a window from its caller
//   and says so in every reading. That absence is itself one of
//   the findings: a reader of the log alone cannot know when a
//   session was due, which is why the obligation belongs on the
//   record.
//
//   workDeclared that no session backs becomes an obligation with
//   its own dueAt when it carries one, and a malformed one when it
//   does not. Session-backed work is left out because the session's
//   deposit obligation already covers it, and counting both would
//   make the shadow louder than the truth.
//
//   verificationFailed becomes a repair obligation with no seat
//   and no due instant, because that is what the record holds.
//   There is no red-checks transition in the legacy log at all;
//   a failed verification is the nearest fact that creates repair
//   work, and it names nobody to do it.
//
//   Preparation and stock are not in the legacy log as data. No
//   record declares a front ready, no target stands anywhere, and
//   no declaration says it is preparation, so the shadow will not
//   pretend to fold them. What it can measure is a floor proxy:
//   intervals where fewer sessions stood live than the caller's
//   target, with typed preparation at zero throughout because the
//   type did not exist. A repeating checkpoint act is not a
//   preparation declaration, and the intervals count those acts
//   precisely so nobody mistakes motion for preparation.

export interface ShadowOptions {
  asOf?: string;
  since?: string;
  depositWindowMinutes?: number;
  targetDepth?: number;
  minIntervalMinutes?: number;
}

export interface ShadowWatcherRecord {
  seq: number;
  at: string;
  transition: string;
  subject: string;
}

export interface ShadowComparison {
  obligation: string;
  dueAt: string | null;
  watcher: ShadowWatcherRecord | null;
  // How long after the due instant the watcher wrote its record.
  // The fold needed no cadence to accuse at the due instant, so
  // this lag is the price of the cadence, measured.
  lagMs: number | null;
}

export interface ShadowInterval {
  from: string;
  to: string;
  durationMs: number;
  liveSessions: number;
  checkpointActs: number;
}

export interface ObligationsShadow {
  logPath: string;
  entries: number;
  asOf: string;
  since: string | null;
  depositWindowMinutes: number;
  targetDepth: number;
  mapped: { sessions: number; work: number; failedVerifications: number; sessionBackedWorkSkipped: number };
  obligations: ObligationState[];
  findings: ObligationFinding[];
  comparisons: ShadowComparison[];
  watcherWrote: ShadowWatcherRecord[];
  landedWithoutDeposit: { obligation: string; front: string; landedSeq: number; landedAt: string }[];
  // Duties the deposit eventually closed, after the due instant.
  // The fold would have accused these between the two instants and
  // keeps no grudge now, which is worth printing beside a watcher
  // record that may still be standing for work that did arrive.
  lateDeposits: { obligation: string; dueAt: string | null; depositSeq: number; depositAt: string; watcher: ShadowWatcherRecord | null }[];
  preparation: {
    typedPreparationDeclarations: number;
    stockRecords: number;
    intervalsBelowTarget: ShadowInterval[];
  };
  limits: string[];
}

const str = (payload: unknown, key: string): string | undefined => {
  if (typeof payload !== "object" || payload === null) return undefined;
  const value = (payload as Record<string, unknown>)[key];
  return typeof value === "string" && value !== "" ? value : undefined;
};

export function shadowObligations(
  logPath: string,
  records: LogRecord[],
  options: ShadowOptions = {},
): ObligationsShadow {
  const asOf = options.asOf ?? records[records.length - 1]?.at ?? new Date(0).toISOString();
  const since = options.since ?? null;
  const windowMinutes = options.depositWindowMinutes ?? 120;
  const targetDepth = options.targetDepth ?? 1;
  const minIntervalMs = (options.minIntervalMinutes ?? 30) * 60000;
  const inWindow = (at: string) => since === null || Date.parse(at) >= Date.parse(since);

  const sessions = new Set<string>();
  for (const record of records) {
    if (record.transition === "sessionDeclared") {
      const session = str(record.payload, "session");
      if (session) sessions.add(session);
    }
  }

  const mapped = { sessions: 0, work: 0, failedVerifications: 0, sessionBackedWorkSkipped: 0 };
  const augmented: LogRecord[] = records.map((record) => {
    if (record.transition === "sessionDeclared") {
      const session = str(record.payload, "session");
      const front = str(record.payload, "front") ?? session;
      if (!session || !front) return record;
      mapped.sessions += 1;
      return {
        ...record,
        obligations: [
          {
            name: `${session}-deposit`,
            seat: session,
            dueAt: new Date(Date.parse(record.at) + windowMinutes * 60000).toISOString(),
            kind: "deposit",
            subject: front,
            awaiting: ["deposit"],
            matchPayload: { session },
            // A hand landing for the same front also answers the
            // dropped-front question. The work was taken over and
            // finished by a hand the log names, even though the
            // deposit itself never came, and accusing that front
            // of being dropped would make the shadow louder than
            // the truth on its first day.
            successor: { transitions: ["sessionDeclared", "landed"], matchPayload: { front } },
            detail: `shadow: due instant is the caller's ${windowMinutes} minute window, because the real one lived in the deadlines sidecar, not in this log`,
          },
        ],
      };
    }
    if (record.transition === "workDeclared") {
      const task = str(record.payload, "task");
      const worker = str(record.payload, "worker");
      if (!task) return record;
      if (worker && sessions.has(worker)) {
        mapped.sessionBackedWorkSkipped += 1;
        return record;
      }
      mapped.work += 1;
      return {
        ...record,
        obligations: [
          {
            name: task,
            seat: worker ?? "",
            dueAt: str(record.payload, "dueAt") ?? "",
            kind: str(record.payload, "class") ?? "work",
            subject: str(record.payload, "front") ?? task,
            awaiting: ["workDeposited", "workDischarged"],
            matchPayload: { task },
          },
        ],
      };
    }
    if (record.transition === "verificationFailed") {
      const session = str(record.payload, "session") ?? "unknown";
      mapped.failedVerifications += 1;
      return {
        ...record,
        obligations: [
          {
            name: `${session}-repair-${record.seq}`,
            seat: "",
            dueAt: "",
            kind: "repair",
            subject: session,
            awaiting: ["deposit"],
            matchPayload: { session },
            detail: "shadow: the failed verification creates repair work and names nobody, with no due instant",
          },
        ],
      };
    }
    return record;
  });

  const fold = foldObligations(logPath, augmented, { asOf });
  const createdInWindow = new Map(
    fold.obligations.filter((o) => inWindow(o.created.at)).map((o) => [o.name, o]),
  );
  const obligations = [...createdInWindow.values()];
  const findings = fold.findings.filter(
    (f) => f.obligation !== null && createdInWindow.has(f.obligation),
  );

  const watcherWrote: ShadowWatcherRecord[] = records
    .filter((r) => r.seat === "watcher" && inWindow(r.at))
    .map((r) => ({
      seq: r.seq,
      at: r.at,
      transition: r.transition,
      subject:
        str(r.payload, "deadline") ?? str(r.payload, "task") ?? str(r.payload, "front") ?? "",
    }));

  const comparisons: ShadowComparison[] = obligations
    .filter((o) => o.status === "overdue")
    .map((o) => {
      const watcher =
        watcherWrote.find(
          (w) =>
            w.subject === o.name ||
            w.subject.startsWith(`${o.name}-`) ||
            (o.kind === "deposit" && w.subject.startsWith(o.name)),
        ) ?? null;
      return {
        obligation: o.name,
        dueAt: o.dueAt,
        watcher,
        lagMs: watcher && o.dueAt ? Date.parse(watcher.at) - Date.parse(o.dueAt) : null,
      };
    });

  const lateDeposits: ObligationsShadow["lateDeposits"] = obligations
    .filter((o) => o.late && o.deposit)
    .map((o) => ({
      obligation: o.name,
      dueAt: o.dueAt,
      depositSeq: o.deposit!.seq,
      depositAt: o.deposit!.at,
      watcher: watcherWrote.find((w) => w.subject === o.name || w.subject.startsWith(o.name)) ?? null,
    }));

  const landedWithoutDeposit: ObligationsShadow["landedWithoutDeposit"] = [];
  for (const o of obligations) {
    if (o.kind !== "deposit" || o.deposit || !o.subject) continue;
    const landed = records.find(
      (r) => r.seq > o.created.seq && r.transition === "landed" && str(r.payload, "front") === o.subject,
    );
    if (landed) {
      landedWithoutDeposit.push({
        obligation: o.name,
        front: o.subject,
        landedSeq: landed.seq,
        landedAt: landed.at,
      });
    }
  }

  // The floor proxy for preparation: live sessions over time. A
  // session stands live from its birth to its deposit or to its
  // shadow due instant, whichever comes first, because a session
  // past its window without a deposit is not production anybody
  // can count on.
  const rangeFrom = since ? Date.parse(since) : Date.parse(records[0]?.at ?? asOf);
  const rangeTo = Date.parse(asOf);
  const spans: { from: number; to: number }[] = [];
  for (const record of records) {
    if (record.transition !== "sessionDeclared") continue;
    const session = str(record.payload, "session");
    if (!session) continue;
    const deposit = records.find(
      (r) => r.seq > record.seq && r.transition === "deposit" && str(r.payload, "session") === session,
    );
    const due = Date.parse(record.at) + windowMinutes * 60000;
    spans.push({
      from: Date.parse(record.at),
      to: Math.min(deposit ? Date.parse(deposit.at) : due, due),
    });
  }
  const edges = [...new Set([rangeFrom, rangeTo, ...spans.flatMap((s) => [s.from, s.to])])]
    .filter((t) => t >= rangeFrom && t <= rangeTo)
    .sort((a, b) => a - b);
  const intervals: ShadowInterval[] = [];
  for (let i = 0; i + 1 < edges.length; i += 1) {
    const [from, to] = [edges[i], edges[i + 1]];
    if (to <= from) continue;
    const live = spans.filter((s) => s.from <= from && s.to >= to).length;
    if (live >= targetDepth) continue;
    const previous = intervals[intervals.length - 1];
    if (previous && Date.parse(previous.to) === from && previous.liveSessions === live) {
      previous.to = new Date(to).toISOString();
      previous.durationMs = to - Date.parse(previous.from);
      continue;
    }
    intervals.push({
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      durationMs: to - from,
      liveSessions: live,
      checkpointActs: 0,
    });
  }
  for (const interval of intervals) {
    interval.checkpointActs = records.filter(
      (r) =>
        r.transition === "actRecorded" &&
        Date.parse(r.at) >= Date.parse(interval.from) &&
        Date.parse(r.at) < Date.parse(interval.to),
    ).length;
  }

  return {
    logPath,
    entries: records.length,
    asOf,
    since,
    depositWindowMinutes: windowMinutes,
    targetDepth,
    mapped,
    obligations,
    findings,
    comparisons,
    watcherWrote,
    landedWithoutDeposit,
    lateDeposits,
    preparation: {
      typedPreparationDeclarations: records.filter((r) =>
        (r.obligations ?? []).some((o) => o.kind === "preparation"),
      ).length,
      stockRecords: records.filter((r) => ["frontReady", "frontStarted"].includes(r.transition)).length,
      intervalsBelowTarget: intervals.filter((i) => i.durationMs >= minIntervalMs),
    },
    limits: [
      "the deposit due instant is the caller's window, because the real one lived in the deadlines sidecar beside the log",
      "legacy workers and sessions are named as the hand that owed the work; they were never declared seats",
      "stock, its target and typed preparation do not exist in this log, so preparation is a floor proxy over live sessions, never a stock reading",
      "there is no red-checks transition in this log; a failed verification is the nearest record that creates repair work",
      "shadow writes nothing, blocks nothing and retires no clause",
    ],
  };
}

export function shadowLog(logPath: string, options: ShadowOptions = {}): ObligationsShadow {
  return shadowObligations(logPath, new Log(logPath).readAll(), options);
}

export function renderShadowText(shadow: ObligationsShadow): string {
  const lines: string[] = [];
  lines.push(`shadow over ${shadow.logPath} (read only, nothing written)`);
  lines.push(
    `records: ${shadow.entries}, as of ${shadow.asOf}` +
      (shadow.since ? `, obligations created since ${shadow.since}` : ""),
  );
  lines.push(
    `mapped: ${shadow.mapped.sessions} sessions, ${shadow.mapped.work} work declarations, ` +
      `${shadow.mapped.failedVerifications} failed verifications, ${shadow.mapped.sessionBackedWorkSkipped} session-backed work declarations skipped`,
  );
  lines.push(`\nwhat the fold accuses (${shadow.findings.length} findings):`);
  for (const f of shadow.findings) {
    lines.push(
      `  ${f.code}: ${f.obligation}` +
        (f.seat ? `, owed by ${f.seat}` : "") +
        (f.overdueMs !== null ? `, overdue by ${formatDuration(f.overdueMs)}` : "") +
        `\n    ${f.detail}`,
    );
  }
  lines.push(`\nwhat the watcher wrote in the same window (${shadow.watcherWrote.length} records):`);
  for (const w of shadow.watcherWrote) lines.push(`  #${w.seq} ${w.at} ${w.transition} ${w.subject}`);
  lines.push(`\nthe comparison, overdue obligation by overdue obligation:`);
  for (const c of shadow.comparisons) {
    lines.push(
      `  ${c.obligation}, due ${c.dueAt}: ` +
        (c.watcher
          ? `the fold accuses at the due instant, the watcher wrote #${c.watcher.seq} ${c.watcher.transition} ${formatDuration(Math.max(0, c.lagMs ?? 0))} later`
          : `the fold accuses at the due instant, the watcher wrote nothing for it`),
    );
  }
  for (const l of shadow.landedWithoutDeposit) {
    lines.push(
      `  ${l.obligation}: front ${l.front} landed at #${l.landedSeq} ${l.landedAt} with no deposit, a fact beside the duty, never a deposit in its place`,
    );
  }
  for (const l of shadow.lateDeposits) {
    lines.push(
      `  ${l.obligation}, due ${l.dueAt}, deposited late at #${l.depositSeq} ${l.depositAt}: ` +
        (l.watcher
          ? `the fold would have accused between the two instants, the watcher wrote #${l.watcher.seq} ${l.watcher.transition}`
          : `the fold would have accused between the two instants, the watcher wrote nothing`),
    );
  }
  const p = shadow.preparation;
  lines.push(
    `\npreparation: ${p.typedPreparationDeclarations} typed preparation declarations and ${p.stockRecords} stock records in this log, ` +
      `so the reading below is the floor proxy, live sessions against a target of ${shadow.targetDepth}:`,
  );
  for (const i of p.intervalsBelowTarget) {
    lines.push(
      `  preparation-stopped (proxy): ${i.from} to ${i.to}, ${formatDuration(i.durationMs)}, ` +
        `${i.liveSessions} live sessions, no typed preparation, ${i.checkpointActs} checkpoint acts in the interval`,
    );
  }
  lines.push(`\nlimits:`);
  for (const limit of shadow.limits) lines.push(`  ${limit}`);
  return lines.join("\n");
}
