import type { LogRecord } from "./log.ts";
import { subjectOfPayload } from "./explore.ts";
import { sessionCheckpoints, type SessionCheckpointsView } from "./checkpoints-view.ts";
import { standingSuccessors, type StandingSuccessor } from "./successors-view.ts";
import { standingDecisions, type StandingDecisions } from "./decisions-view.ts";

// The Agora page: the reference client of the state contract.
// Where the explorer visits the log point by point, the Agora
// reads the fold as a board: what work stands declared, what
// landed, which sessions verified, and the acts each front
// accumulated, checkpoints and actors included, the decisions
// standing open or answered awaiting execution (each open one with
// its question, its suggested option and its age basis, each
// answered one with the chosen option and the panel's instant),
// and the waits standing open (external gates and human bottlenecks, each with
// its kind, its age basis and its unlock), and the successor
// obligations standing open (each landing's successor not yet
// converted or discharged, with its age). It shows only
// what the fold proves; a class the log does not prove does
// not appear, it becomes a transition first.
//
// The board derivation is pure over the records, config-free
// like the explorer's fold. The page embeds the records, the
// script derives the same board in the browser, and the
// serve mode's events stream pushes fresh records as the log
// moves, so the board is live without polling; the poll of
// the page itself survives as the stream's fallback.

export interface AgoraSession {
  name: string;
  status: "declared" | "verified" | "deposited" | "failed" | "missed";
  version: number;
}

export interface AgoraTask {
  name: string;
  worker: string | null;
  front: string | null;
  status: "open" | "deposited" | "discharged";
  declaredVersion: number;
  depositedVersion: number | null;
}

export interface AgoraAct {
  seq: number;
  kind: string;
  actor: string | null;
  at: string;
}

export interface AgoraFront {
  name: string;
  landedPr: number | null;
  checkpoints: string[];
  acts: AgoraAct[];
  lastVersion: number;
}

// An open wait as the board shows it. `since` is the age basis:
// the declared since when the wait carries one, otherwise the
// instant its declaration committed; `sinceBasis` says which.
export interface AgoraWait {
  wait: string;
  kind: string;
  since: string;
  sinceBasis: "since" | "declaredAt";
  expiresAt: string | null;
  unlock: string | null;
  declaredSeq: number;
}

export interface AgoraBoard {
  entries: number;
  // The decisions standing open and answered awaiting execution,
  // oldest first, from the shared derivation in decisions-view.ts.
  decisions: StandingDecisions;
  waits: AgoraWait[];
  sessions: AgoraSession[];
  tasks: AgoraTask[];
  fronts: AgoraFront[];
  // Every declared session's checkpoints, declared against hit,
  // from the shared derivation in checkpoints-view.ts.
  declared: SessionCheckpointsView[];
  // The standing successor obligations (open and missed), oldest
  // first, from the shared derivation in successors-view.ts.
  successors: StandingSuccessor[];
}

function asRecord(payload: unknown): Record<string, unknown> | null {
  return typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>)
    : null;
}

function actorOf(payload: Record<string, unknown> | null): string | null {
  if (!payload) return null;
  if (typeof payload.worker === "string" && payload.worker) return payload.worker;
  if (typeof payload.actor === "string" && payload.actor) return payload.actor;
  return null;
}

export function agoraBoard(records: LogRecord[]): AgoraBoard {
  const sessions = new Map<string, AgoraSession>();
  const tasks = new Map<string, AgoraTask>();
  const fronts = new Map<string, AgoraFront>();
  const workerByTask = new Map<string, string>();
  const waits = new Map<string, AgoraWait>();

  const frontOf = (name: string): AgoraFront => {
    let front = fronts.get(name);
    if (!front) {
      front = { name, landedPr: null, checkpoints: [], acts: [], lastVersion: 0 };
      fronts.set(name, front);
    }
    return front;
  };

  for (const record of records) {
    const payload = asRecord(record.payload);
    if (!payload) continue;
    const subject = subjectOfPayload(record.payload);

    if (record.slice === "sessions" && subject) {
      const prior = sessions.get(subject);
      // A session the log only declared (and hit checkpoints for)
      // has not deposited: it reads declared until a deposit.
      const lifeOnly =
        record.transition === "sessionDeclared" || record.transition === "checkpointHit";
      let status: AgoraSession["status"] = prior?.status ?? (lifeOnly ? "declared" : "deposited");
      if (record.transition === "deposit" && status === "declared") status = "deposited";
      if (record.transition === "verified") status = "verified";
      if (record.transition === "verificationFailed" || record.transition === "effectFailed") {
        status = "failed";
      }
      sessions.set(subject, { name: subject, status, version: record.version });
    }
    if (record.slice === "missed" && record.transition === "depositMissed" && subject) {
      sessions.set(subject, { name: subject, status: "missed", version: record.version });
    }
    if (record.slice === "landings" && typeof payload.front === "string") {
      const front = frontOf(payload.front);
      if (typeof payload.pr === "number") front.landedPr = payload.pr;
      front.lastVersion = record.version;
    }
    if (record.slice === "waits" && typeof payload.wait === "string") {
      if (record.transition === "waitDeclared") {
        const since = typeof payload.since === "string" && payload.since ? payload.since : null;
        waits.set(payload.wait, {
          wait: payload.wait,
          kind: typeof payload.kind === "string" ? payload.kind : "wait",
          since: since ?? record.at,
          sinceBasis: since ? "since" : "declaredAt",
          expiresAt: typeof payload.expiresAt === "string" ? payload.expiresAt : null,
          unlock: typeof payload.unlock === "string" ? payload.unlock : null,
          declaredSeq: record.seq,
        });
      }
      if (record.transition === "waitResolved") waits.delete(payload.wait);
    }
    if (record.slice === "work") {
      if (record.transition === "workDeclared" && typeof payload.task === "string") {
        const worker = actorOf(payload);
        if (worker) workerByTask.set(payload.task, worker);
        tasks.set(payload.task, {
          name: payload.task,
          worker,
          front: typeof payload.front === "string" ? payload.front : null,
          status: "open",
          declaredVersion: record.version,
          depositedVersion: null,
        });
      }
      if (record.transition === "workDeposited" && typeof payload.task === "string") {
        const prior = tasks.get(payload.task);
        if (prior) {
          prior.status = "deposited";
          prior.depositedVersion = record.version;
        }
      }
      if (record.transition === "workDischarged" && typeof payload.task === "string") {
        // Dead work, closed with its proof: it leaves the open
        // tasks without ever reading as deposited.
        const prior = tasks.get(payload.task);
        if (prior && prior.status === "open") prior.status = "discharged";
      }
      if (record.transition === "actRecorded" && typeof payload.front === "string") {
        const front = frontOf(payload.front);
        const kind = typeof payload.kind === "string" ? payload.kind : "act";
        const actor =
          actorOf(payload) ??
          (typeof payload.task === "string" ? workerByTask.get(payload.task) ?? null : null);
        front.acts.push({ seq: record.seq, kind, actor, at: record.at });
        // The named field first: an act carrying payload.checkpoint
        // names its checkpoint as data. Parsing the detail text
        // stays as the fallback for acts written before the field.
        const named =
          typeof payload.checkpoint === "string" && payload.checkpoint ? payload.checkpoint : null;
        if (named) {
          front.checkpoints.push(named);
        } else if (kind === "checkpoint") {
          const detail = typeof payload.detail === "string" ? payload.detail : "";
          const named = /Checkpoint ([a-z0-9-]+)/i.exec(detail);
          front.checkpoints.push(named ? named[1] : detail.slice(0, 40) || "checkpoint");
        }
        front.lastVersion = record.version;
      }
    }
  }

  return {
    entries: records.length,
    decisions: standingDecisions(records),
    // Oldest standing wait first.
    waits: [...waits.values()].sort(
      (a, b) => a.since.localeCompare(b.since) || a.declaredSeq - b.declaredSeq,
    ),
    sessions: [...sessions.values()].sort((a, b) => b.version - a.version),
    tasks: [...tasks.values()].sort((a, b) => b.declaredVersion - a.declaredVersion),
    fronts: [...fronts.values()].sort((a, b) => b.lastVersion - a.lastVersion),
    declared: sessionCheckpoints(records),
    successors: standingSuccessors(records),
  };
}
