import { defineActa, type ApplyMeta, type EffectContext } from "../src/index.ts";
import { zonedInstant } from "./waits.ts";

// Capacity, readiness and the effect that pulls work (2026-12-22,
// the capacity and readiness front, brief of 2026-12-20, sequence
// of 2026-12-21). Shadow mode: the effect proposes dispatch as a
// transition and nothing here spawns anything. Acta does not
// become a scheduler or a runtime; the house adapter is who would
// execute a proposal, and in shadow week no adapter listens.
//
// The founding defect, in one line: idleness was not a transition,
// capacity was a negative gate read at spawn time from files, and
// readiness lived in schedule clocks and prose, so a free seat
// pulled nothing and only a human noticing moved work forward.
//
// Three pieces, one slice, on purpose. Capacity readings,
// readiness, open work and proposals share the slice because the
// judgement the effect makes is a function of all four at one
// version: a proposal written from a reading of one version and a
// readiness of another is the window this front exists to close.
//
// 1. Capacity is a slice, per engine, with age and source in
//    fields. Seats total is declared; seats occupied is derived
//    in the fold from open work records carrying that engine, never
//    written by hand. Quota is an outside reading, not a fact of
//    the log: every reading carries source, observedAt and
//    expiresAt, and a stale, expired, future or zoneless reading
//    lowers confidence in the open instead of faking a fresh
//    number. Engine is an opaque reference; no runtime name enters
//    the schema.
//
// 2. Readiness is state. A ready piece declares its cost in the
//    house unit (turns, and the share of each quota window it
//    expects to spend), the engines it fits, and what it cannot
//    touch at the same time as another piece (collidesWith, by
//    front and task). A blocked piece declares gates in the exact
//    shape the closures front landed: a log-fact condition with
//    front and task in fields, never prose a human interprets.
//    When the last gate's fact lands, the fold turns the piece
//    ready in the same record, and the effect chained on that
//    version proposes it. A clock time on a piece is the special
//    case: notBefore carries a reason in field, and the guard
//    refuses a notBefore without one.
//
// 3. The pull effect signs the transitions that free a seat
//    (workDeposited, workDischarged) and the ones that create
//    readiness (readyDeclared, landed opening the last gate,
//    capacityObserved, and the clock act below). It proposes
//    dispatch as the transition dispatchProposed, under the
//    puller seat, up to the free seats, respecting collision and
//    both quota windows, and it never proposes the same piece
//    twice while a proposal stands. Because a quota reset and an
//    arriving hour are not transitions, the embedder has a clock
//    act sibling to check-deadlines: pullTick, whose payload
//    carries the fresh readings and the tick instant, written by
//    whoever embeds on their own cadence. The clock proposes the
//    tick; the effect judges. On a tick that proposes nothing, the
//    effect writes pullAssessed with the dry reason in field, so
//    a dry queue is a named state and never silence.
//
// The claim lives in the proposal (decision of 2026-12-22, reading
// the replenisher report of 2026-12-21 in the act). The report
// proved the house lock in a job body cannot be built honestly:
// step zero reached 15 of 136 runonce jobs, VM work bypasses the
// Mac gate on purpose, and hand-written one-shots pass no
// generator that could force a declaration. A lock the original
// never reads is half a lock. So dispatchProposed carries a claim
// in fields: front, task, engine, the version it was judged on
// and an expiry. The house adapter, when shadow ends, claims by
// proposing dispatchClaimed against the proposal's seq before it
// spawns, and an original that fires on its own clock declares
// its work in the same log, which makes the standing proposal
// stale in the fold (readCapacity names it) instead of doubling
// the work. No job body grows a lock, and no detector has to fight
// every hand-written job from here on.
//
// The lifecycle fix (2026-12-23, found by the first live cycle
// within the hour of the promotion): the claim as first written
// consumed the proposal and opened the work but left the piece's
// status at "proposed", and the judge reads a proposed piece with
// no standing proposal as already proposed forever, so a claimed
// piece that was later discharged could never be judged again:
// the fold wedged it in silence, which is the failure this whole
// entry exists to kill. The status now carries the lifecycle the
// records already had: a piece whose work opens, by claim or by
// its original's own declaration, is "open"; a piece whose work
// deposits is "done" and is never proposed again; a discharged
// piece returns to "ready" and is judged again. The judge's
// candidate set does not change: ready pieces, and proposed
// pieces whose claim expired.
//
// Promotion to live (2026-12-23, the owner's direct order, which
// moved the shadow judgement of 2026-12-29 forward and revoked
// the waiting week as the coordinator's calendar, not his): the
// mode is state. The slice is born in shadow, and the
// coordinator declares the mode through pullModeDeclared, with
// the reason in a field, so the day the pull started executing
// is a fact of the log and not a line in a report. A proposal
// written while the mode stands live carries shadow: false, and
// only a live proposal can be claimed. The claim is the
// transition dispatchClaimed, written by the house adapter's own
// seat against the proposal's seq before it spawns, exactly as
// the claim paragraph above decided on 2026-12-22 and the first
// build left in prose: its apply takes the proposal down and
// puts the piece into open work in the same record, so the
// claim and the occupation are one fact, and a shadow proposal
// refuses the claim by name.

type Rec = Record<string, any>;

export interface QuotaWindow {
  name: string;
  remainingPct: number;
}

export interface CapacityReading {
  engine: string;
  seatsTotal: number;
  quota: QuotaWindow[];
  source: string;
  observedAt: string;
  expiresAt: string;
  seq: number;
}

export interface PieceCost {
  turns: number;
  quota?: { window: string; pct: number }[];
}

export interface PieceGate {
  id: string;
  condition: { transition: string; match: Record<string, string> };
  opened?: { seq: number; at: string };
}

export interface Piece {
  front: string;
  task: string;
  status: "blocked" | "ready" | "proposed" | "open" | "done";
  cost: PieceCost;
  engines: string[];
  collidesWith: { front: string; task: string }[];
  gates?: PieceGate[];
  notBefore?: string;
  notBeforeReason?: string;
  declaredSeq: number;
}

export interface OpenWork {
  front: string;
  task: string;
  engine: string;
  session?: string;
}

export interface Proposal {
  front: string;
  task: string;
  engine: string;
  seq: number;
  judgedAtVersion: number;
  claim: { front: string; task: string; engine: string; expiresAt: string };
  shadow: boolean;
}

export interface Assessment {
  seq: number;
  at: string;
  outcome: "dry";
  reasons: { code: string; front?: string; task?: string; engine?: string; detail: string }[];
}

export interface CapacityStateShape {
  readings: CapacityReading[];
  pieces: Piece[];
  openWork: OpenWork[];
  proposals: Proposal[];
  assessments: Assessment[];
  mode: "shadow" | "live";
  lastTickAt?: string;
  lastActAt?: string;
}

const QuotaWindowSchema = {
  type: "object",
  required: ["name", "remainingPct"],
  additionalProperties: false,
  properties: {
    name: { type: "string" },
    remainingPct: { type: "number" },
  },
};

export const CapacityState = {
  type: "object",
  required: ["readings", "pieces", "openWork", "proposals", "assessments", "mode"],
  additionalProperties: false,
  properties: {
    readings: {
      type: "array",
      items: {
        type: "object",
        required: ["engine", "seatsTotal", "quota", "source", "observedAt", "expiresAt", "seq"],
        additionalProperties: false,
        properties: {
          engine: { type: "string" },
          seatsTotal: { type: "number" },
          quota: { type: "array", items: QuotaWindowSchema },
          source: { type: "string" },
          observedAt: { type: "string" },
          expiresAt: { type: "string" },
          seq: { type: "number" },
        },
      },
    },
    pieces: {
      type: "array",
      items: {
        type: "object",
        required: ["front", "task", "status", "cost", "engines", "collidesWith", "declaredSeq"],
        additionalProperties: false,
        properties: {
          front: { type: "string" },
          task: { type: "string" },
          status: { enum: ["blocked", "ready", "proposed", "open", "done"] },
          cost: {
            type: "object",
            required: ["turns"],
            additionalProperties: false,
            properties: {
              turns: { type: "number" },
              quota: {
                type: "array",
                items: {
                  type: "object",
                  required: ["window", "pct"],
                  additionalProperties: false,
                  properties: { window: { type: "string" }, pct: { type: "number" } },
                },
              },
            },
          },
          engines: { type: "array", items: { type: "string" } },
          collidesWith: {
            type: "array",
            items: {
              type: "object",
              required: ["front", "task"],
              additionalProperties: false,
              properties: { front: { type: "string" }, task: { type: "string" } },
            },
          },
          gates: {
            type: "array",
            items: {
              type: "object",
              required: ["id", "condition"],
              additionalProperties: false,
              properties: {
                id: { type: "string" },
                condition: {
                  type: "object",
                  required: ["transition", "match"],
                  additionalProperties: false,
                  properties: {
                    transition: { type: "string" },
                    match: { type: "object" },
                  },
                },
                opened: {
                  type: "object",
                  required: ["seq", "at"],
                  additionalProperties: false,
                  properties: { seq: { type: "number" }, at: { type: "string" } },
                },
              },
            },
          },
          notBefore: { type: "string" },
          notBeforeReason: { type: "string" },
          declaredSeq: { type: "number" },
        },
      },
    },
    openWork: {
      type: "array",
      items: {
        type: "object",
        required: ["front", "task", "engine"],
        additionalProperties: false,
        properties: {
          front: { type: "string" },
          task: { type: "string" },
          engine: { type: "string" },
          session: { type: "string" },
        },
      },
    },
    proposals: {
      type: "array",
      items: {
        type: "object",
        required: ["front", "task", "engine", "seq", "judgedAtVersion", "claim", "shadow"],
        additionalProperties: false,
        properties: {
          front: { type: "string" },
          task: { type: "string" },
          engine: { type: "string" },
          seq: { type: "number" },
          judgedAtVersion: { type: "number" },
          claim: {
            type: "object",
            required: ["front", "task", "engine", "expiresAt"],
            additionalProperties: false,
            properties: {
              front: { type: "string" },
              task: { type: "string" },
              engine: { type: "string" },
              expiresAt: { type: "string" },
            },
          },
          shadow: { type: "boolean" },
        },
      },
    },
    assessments: {
      type: "array",
      items: {
        type: "object",
        required: ["seq", "at", "outcome", "reasons"],
        additionalProperties: false,
        properties: {
          seq: { type: "number" },
          at: { type: "string" },
          outcome: { enum: ["dry"] },
          reasons: {
            type: "array",
            items: {
              type: "object",
              required: ["code", "detail"],
              additionalProperties: false,
              properties: {
                code: { type: "string" },
                front: { type: "string" },
                task: { type: "string" },
                engine: { type: "string" },
                detail: { type: "string" },
              },
            },
          },
        },
      },
    },
    mode: { enum: ["shadow", "live"] },
    lastTickAt: { type: "string" },
    lastActAt: { type: "string" },
  },
};

export const CapacityObservedInput = {
  type: "object",
  required: ["engine", "seatsTotal", "quota", "source", "observedAt", "expiresAt"],
  additionalProperties: false,
  properties: {
    engine: { type: "string" },
    seatsTotal: { type: "number" },
    quota: { type: "array", items: QuotaWindowSchema },
    source: { type: "string" },
    observedAt: { type: "string" },
    expiresAt: { type: "string" },
  },
};

const PieceGateInput = {
  type: "object",
  required: ["id", "condition"],
  additionalProperties: false,
  properties: {
    id: { type: "string" },
    condition: {
      type: "object",
      required: ["transition", "match"],
      additionalProperties: false,
      properties: {
        transition: { type: "string" },
        match: {
          type: "object",
          required: ["front", "task"],
          additionalProperties: false,
          properties: { front: { type: "string" }, task: { type: "string" } },
        },
      },
    },
  },
};

const pieceFields = {
  front: { type: "string" },
  task: { type: "string" },
  cost: {
    type: "object",
    required: ["turns"],
    additionalProperties: false,
    properties: {
      turns: { type: "number" },
      quota: {
        type: "array",
        items: {
          type: "object",
          required: ["window", "pct"],
          additionalProperties: false,
          properties: { window: { type: "string" }, pct: { type: "number" } },
        },
      },
    },
  },
  engines: { type: "array", items: { type: "string" } },
  collidesWith: {
    type: "array",
    items: {
      type: "object",
      required: ["front", "task"],
      additionalProperties: false,
      properties: { front: { type: "string" }, task: { type: "string" } },
    },
  },
  gates: { type: "array", items: PieceGateInput },
  notBefore: { type: "string" },
  notBeforeReason: { type: "string" },
};

export const ReadyDeclaredInput = {
  type: "object",
  required: ["front", "task", "cost", "engines"],
  additionalProperties: false,
  properties: pieceFields,
};

export const BlockedDeclaredInput = {
  type: "object",
  required: ["front", "task", "cost", "engines", "gates"],
  additionalProperties: false,
  properties: pieceFields,
};

export const WorkOnEngineInput = {
  type: "object",
  required: ["front", "task", "engine"],
  additionalProperties: false,
  properties: {
    front: { type: "string" },
    task: { type: "string" },
    engine: { type: "string" },
    session: { type: "string" },
  },
};

export const LandedInput = {
  type: "object",
  required: ["front", "task", "pr", "merge"],
  additionalProperties: false,
  properties: {
    front: { type: "string" },
    task: { type: "string" },
    pr: { type: "number" },
    merge: { type: "string" },
  },
};

export const PullTickInput = {
  type: "object",
  required: ["at", "readings"],
  additionalProperties: false,
  properties: {
    at: { type: "string" },
    readings: { type: "array", items: CapacityObservedInput },
  },
};

export const DispatchProposedInput = {
  type: "object",
  required: ["front", "task", "engine", "judgedAtVersion", "claimExpiresAt"],
  additionalProperties: false,
  properties: {
    front: { type: "string" },
    task: { type: "string" },
    engine: { type: "string" },
    judgedAtVersion: { type: "number" },
    claimExpiresAt: { type: "string" },
  },
};

export const PullAssessedInput = {
  type: "object",
  required: ["at", "reasons"],
  additionalProperties: false,
  properties: {
    at: { type: "string" },
    reasons: {
      type: "array",
      items: {
        type: "object",
        required: ["code", "detail"],
        additionalProperties: false,
        properties: {
          code: { type: "string" },
          front: { type: "string" },
          task: { type: "string" },
          engine: { type: "string" },
          detail: { type: "string" },
        },
      },
    },
  },
};

export const EffectFailedInput = {
  type: "object",
  required: ["effect", "version", "error"],
  additionalProperties: false,
  properties: {
    effect: { type: "string" },
    version: { type: "number" },
    error: { type: "string" },
  },
};

export const PullModeDeclaredInput = {
  type: "object",
  required: ["mode", "reason"],
  additionalProperties: false,
  properties: {
    mode: { enum: ["shadow", "live"] },
    reason: { type: "string" },
  },
};

export const DispatchClaimedInput = {
  type: "object",
  required: ["front", "task", "engine", "proposalSeq"],
  additionalProperties: false,
  properties: {
    front: { type: "string" },
    task: { type: "string" },
    engine: { type: "string" },
    proposalSeq: { type: "number" },
    session: { type: "string" },
  },
};

function stateOf(slice: unknown): CapacityStateShape {
  return slice as CapacityStateShape;
}

function readingProblem(p: Rec, where: string): string | null {
  if (!zonedInstant(p.observedAt)) return `${where}: observedAt "${p.observedAt}" is not an instant with a zone`;
  if (!zonedInstant(p.expiresAt)) return `${where}: expiresAt "${p.expiresAt}" is not an instant with a zone`;
  if (Date.parse(p.expiresAt) <= Date.parse(p.observedAt)) return `${where}: expiresAt is not after observedAt; a reading born expired carries no fresh number`;
  if (!Number.isInteger(p.seatsTotal) || p.seatsTotal < 0) return `${where}: seatsTotal must be a non-negative integer`;
  if (!Array.isArray(p.quota) || p.quota.length === 0) return `${where}: quota is an empty list; a reading with no window omits nothing, it must name the windows it read`;
  const seen = new Set<string>();
  for (const w of p.quota as QuotaWindow[]) {
    if (seen.has(w.name)) return `${where}: quota window "${w.name}" read twice; one fact must not count as two windows`;
    seen.add(w.name);
    if (typeof w.remainingPct !== "number" || w.remainingPct < 0 || w.remainingPct > 100)
      return `${where}: quota window "${w.name}" has remainingPct outside 0 to 100`;
  }
  if (typeof p.source !== "string" || p.source.trim() === "") return `${where}: source is empty; a reading without a source is a number without provenance`;
  return null;
}

function pieceProblem(state: CapacityStateShape, p: Rec, needsGates: boolean): string | null {
  if (state.pieces.some((x) => x.task === p.task))
    return `piece "${p.task}" is already declared; readiness is declared once, and a second declaration would double the piece`;
  if (state.openWork.some((x) => x.task === p.task))
    return `piece "${p.task}" is already open work; work that started is not ready work`;
  if (!Array.isArray(p.engines) || p.engines.length === 0)
    return `piece "${p.task}" fits no engine; an empty engines list would read as fitting everywhere`;
  if (!p.cost || !Number.isInteger(p.cost.turns) || p.cost.turns <= 0)
    return `piece "${p.task}" carries no positive turn cost; a piece without a cost cannot be judged against a window`;
  if (p.notBefore !== undefined) {
    if (!zonedInstant(p.notBefore)) return `piece "${p.task}": notBefore "${p.notBefore}" is not an instant with a zone`;
    if (typeof p.notBeforeReason !== "string" || p.notBeforeReason.trim() === "")
      return `piece "${p.task}" carries a notBefore with no reason in field; a clock time on a piece is the special case and must say why it truly depends on the hour`;
  }
  if (needsGates) {
    if (!Array.isArray(p.gates) || p.gates.length === 0)
      return `blocked piece "${p.task}" carries an empty gates list; a blocked piece with no gates is a ready piece declared in the wrong shape`;
    const ids = new Set<string>();
    const conditions = new Map<string, string>();
    for (const g of p.gates as PieceGate[]) {
      if (ids.has(g.id)) return `blocked piece "${p.task}" declares gate "${g.id}" twice`;
      ids.add(g.id);
      const key = `${g.condition.transition}|${JSON.stringify(g.condition.match)}`;
      if (conditions.has(key))
        return `blocked piece "${p.task}" declares gates "${conditions.get(key)}" and "${g.id}" on the same condition; one fact must not open two gates`;
      conditions.set(key, g.id);
      if (g.condition.transition !== "landed")
        return `blocked piece "${p.task}" gate "${g.id}" waits on transition "${g.condition.transition}"; in this configuration only a landed fact opens a gate, and a gate no fact can open is a dead gate declared in the open`;
      if (!g.condition.match.front || !g.condition.match.task)
        return `blocked piece "${p.task}" gate "${g.id}" has a condition whose match does not carry front and task in fields; a condition only a human can interpret is prose with a type`;
    }
  }
  return null;
}

// Every apply stamps the record's own commit instant into the
// slice. That stamp is the effect's clock: a pure fold cannot read
// a wall clock, and a judgement that derives its now from the
// freshest reading lets a future reading validate itself against
// itself (staging defect D1, 2026-12-22).
function touch(state: CapacityStateShape, meta: ApplyMeta): void {
  state.lastActAt = meta.at;
}

function applyReading(state: CapacityStateShape, p: Rec, seq: number): void {
  const reading: CapacityReading = {
    engine: p.engine,
    seatsTotal: p.seatsTotal,
    quota: structuredClone(p.quota),
    source: p.source,
    observedAt: p.observedAt,
    expiresAt: p.expiresAt,
    seq,
  };
  state.readings = [...state.readings.filter((r) => r.engine !== p.engine), reading];
}

function applyPiece(state: CapacityStateShape, p: Rec, seq: number, blocked: boolean, meta?: ApplyMeta): CapacityStateShape {
  if (meta) touch(state, meta);
  const piece: Piece = {
    front: p.front,
    task: p.task,
    status: blocked ? "blocked" : "ready",
    cost: structuredClone(p.cost),
    engines: [...p.engines],
    collidesWith: structuredClone(p.collidesWith ?? []),
    declaredSeq: seq,
    ...(blocked ? { gates: structuredClone(p.gates) } : {}),
    ...(p.notBefore !== undefined ? { notBefore: p.notBefore, notBeforeReason: p.notBeforeReason } : {}),
  };
  return { ...state, pieces: [...state.pieces, piece] };
}

// A landed fact opens every blocked gate whose condition it
// matches, by field, and a piece whose last gate opened turns
// ready in this same apply. This is the seam the closures front
// fixed: the condition carries front and task, so readiness
// consumes it without redesigning the wait and without a human
// interpreting anything.
function applyLanded(state: CapacityStateShape, p: Rec, meta: ApplyMeta): CapacityStateShape {
  const pieces = state.pieces.map((piece) => {
    if (piece.status !== "blocked" || !piece.gates) return piece;
    let touched = false;
    const gates = piece.gates.map((g) => {
      if (g.opened) return g;
      if (g.condition.transition !== "landed") return g;
      if (g.condition.match.front !== p.front || g.condition.match.task !== p.task) return g;
      touched = true;
      return { ...g, opened: { seq: meta.seq, at: meta.at } };
    });
    if (!touched) return piece;
    const allOpen = gates.every((g) => g.opened);
    return { ...piece, gates, status: allOpen ? ("ready" as const) : ("blocked" as const) };
  });
  return { ...state, pieces };
}

export interface EngineStanding {
  engine: string;
  seatsTotal?: number;
  seatsOccupied: number;
  seatsFree?: number;
  quota: QuotaWindow[];
  source?: string;
  observedAt?: string;
  ageMs?: number;
  fresh: boolean;
  staleReason?: string;
}

export interface PullJudgement {
  proposals: { front: string; task: string; engine: string }[];
  reasons: Assessment["reasons"];
}

const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
export const CLAIM_WINDOW_MS = 2 * 60 * 60 * 1000;

// The pure judgement, shared by the effect and the reader: given
// the state at one version and one instant, which ready pieces
// does the pull propose, and for every piece it does not, why not,
// in field. The effect writes what this returns; the reader shows
// it. Neither invents a second judgement.
export function judgePull(state: CapacityStateShape, nowIso: string): PullJudgement {
  const now = Date.parse(nowIso);
  const reasons: Assessment["reasons"] = [];
  const engines = new Map<string, EngineStanding>();
  const engineNames = new Set<string>([
    ...state.readings.map((r) => r.engine),
    ...state.pieces.flatMap((p) => p.engines),
    ...state.openWork.map((w) => w.engine),
  ]);
  for (const name of engineNames) {
    const reading = state.readings.find((r) => r.engine === name);
    const occupied = state.openWork.filter((w) => w.engine === name).length;
    if (!reading) {
      engines.set(name, { engine: name, seatsOccupied: occupied, quota: [], fresh: false, staleReason: "no capacity reading for this engine" });
      continue;
    }
    const observed = Date.parse(reading.observedAt);
    const expires = Date.parse(reading.expiresAt);
    let staleReason: string | undefined;
    if (observed > now + FUTURE_TOLERANCE_MS) staleReason = `reading observed at ${reading.observedAt} is in the future against ${nowIso}`;
    else if (expires <= now) staleReason = `reading expired at ${reading.expiresAt}`;
    engines.set(name, {
      engine: name,
      seatsTotal: reading.seatsTotal,
      seatsOccupied: occupied,
      seatsFree: Math.max(0, reading.seatsTotal - occupied),
      quota: reading.quota,
      source: reading.source,
      observedAt: reading.observedAt,
      ageMs: Math.max(0, now - observed),
      fresh: staleReason === undefined,
      staleReason,
    });
  }

  const proposals: PullJudgement["proposals"] = [];
  const taken = new Map<string, number>();
  const spent = new Map<string, Map<string, number>>();
  // A standing proposal holds its seat and its quota share between
  // judgements, until its claim expires: a proposal that occupied
  // nothing was a second dispatch waiting for a second version
  // (staging defect D3, 2026-12-22, the central one).
  const liveProposals = state.proposals.filter((p) => Date.parse(p.claim.expiresAt) > now && !state.openWork.some((w) => w.task === p.task));
  const proposedTasks = new Set(liveProposals.map((p) => p.task));
  for (const standing of liveProposals) {
    taken.set(standing.engine, (taken.get(standing.engine) ?? 0) + 1);
    const piece = state.pieces.find((x) => x.task === standing.task);
    if (piece) {
      const map = spent.get(standing.engine) ?? new Map<string, number>();
      for (const need of piece.cost.quota ?? []) map.set(need.window, (map.get(need.window) ?? 0) + need.pct);
      spent.set(standing.engine, map);
    }
  }
  for (const expired of state.proposals.filter((p) => Date.parse(p.claim.expiresAt) <= now)) {
    reasons.push({ code: "claim-expired", front: expired.front, task: expired.task, engine: expired.engine, detail: `the standing proposal's claim expired at ${expired.claim.expiresAt}; the piece is judged again instead of standing proposed forever in silence` });
  }
  const runningOrProposed = [
    ...state.openWork.map((w) => ({ front: w.front, task: w.task })),
    ...state.proposals.map((p) => ({ front: p.front, task: p.task })),
  ];

  const expiredTasks = new Set(state.proposals.filter((pr) => Date.parse(pr.claim.expiresAt) <= now).map((pr) => pr.task));
  const ready = state.pieces.filter((p) => p.status === "ready" || (p.status === "proposed" && expiredTasks.has(p.task)));
  for (const piece of state.pieces.filter((p) => p.status === "proposed" && !expiredTasks.has(p.task))) {
    reasons.push({ code: "already-proposed", front: piece.front, task: piece.task, detail: `piece "${piece.task}" already has a standing proposal; a proposed piece is not an empty queue, and the assessment names it instead of calling the queue dry of readiness` });
  }
  if (ready.length === 0 && state.pieces.some((p) => p.status === "blocked")) {
    reasons.push({ code: "nothing-ready", detail: "pieces exist and every one is still blocked; preparation is the missing work, and a dry queue with preparation stopped is the defect, named here instead of in silence" });
  }
  for (const piece of ready) {
    if (proposedTasks.has(piece.task)) continue;
    if (piece.notBefore && Date.parse(piece.notBefore) > now) {
      reasons.push({ code: "not-before", front: piece.front, task: piece.task, detail: `piece waits for its named hour ${piece.notBefore}: ${piece.notBeforeReason}` });
      continue;
    }
    const collider =
      piece.collidesWith.find((c) =>
        [...runningOrProposed, ...proposals].some((o) => o.front === c.front && o.task === c.task),
      ) ??
      // A collision declared from one side only still collides:
      // the judge reads both lists, not only the candidate's
      // (staging defect D6, 2026-12-22).
      [...state.pieces.filter((o) => o.task !== piece.task && (o.status === "proposed" || proposals.some((pr) => pr.task === o.task))), ...state.openWork.map((w) => state.pieces.find((o) => o.task === w.task)).filter(Boolean) as Piece[]]
        .find((o) => o.collidesWith.some((c) => c.front === piece.front && c.task === piece.task));
    if (collider) {
      reasons.push({ code: "collision", front: piece.front, task: piece.task, detail: `collides with ${collider.front}/${collider.task}, which is already running or proposed; the other piece waits with the collision named` });
      continue;
    }
    let placed = false;
    const engineReasons: string[] = [];
    for (const engineName of piece.engines) {
      const standing = engines.get(engineName)!;
      if (!standing.fresh) { engineReasons.push(`${engineName}: ${standing.staleReason}`); continue; }
      const free = (standing.seatsFree ?? 0) - (taken.get(engineName) ?? 0);
      if (free <= 0) { engineReasons.push(`${engineName}: no free seat`); continue; }
      let quotaBlock: string | undefined;
      for (const need of piece.cost.quota ?? []) {
        const window = standing.quota.find((w) => w.name === need.window);
        const already = spent.get(engineName)?.get(need.window) ?? 0;
        if (!window) { quotaBlock = `${engineName}: no reading for quota window "${need.window}"`; break; }
        if (window.remainingPct - already < need.pct) {
          quotaBlock = `${engineName}: window "${need.window}" has ${window.remainingPct - already}% left and the piece costs ${need.pct}%; the pull judges both windows and does not move the clock on a guess`;
          break;
        }
      }
      if (quotaBlock) { engineReasons.push(quotaBlock); continue; }
      proposals.push({ front: piece.front, task: piece.task, engine: engineName });
      taken.set(engineName, (taken.get(engineName) ?? 0) + 1);
      const map = spent.get(engineName) ?? new Map<string, number>();
      for (const need of piece.cost.quota ?? []) map.set(need.window, (map.get(need.window) ?? 0) + need.pct);
      spent.set(engineName, map);
      placed = true;
      break;
    }
    if (!placed) {
      const staleOnly = engineReasons.length > 0 && engineReasons.every((r) => r.includes("future") || r.includes("expired") || r.includes("no capacity reading"));
      reasons.push({
        code: staleOnly ? "stale-capacity" : "does-not-fit",
        front: piece.front,
        task: piece.task,
        detail: engineReasons.join("; ") || "no engine fits",
      });
    }
  }
  return { proposals, reasons };
}

async function pullEffect(ctx: EffectContext): Promise<void> {
  const { value } = ctx.read("capacity");
  const state = structuredClone(value) as CapacityStateShape;
  const record = ctx.record as Rec;
  // The instant the effect judges at: a tick carries its own
  // instant in field; any other trigger judges at the freshest
  // reading it has, and judgePull names a reading from the future
  // or past its expiry instead of trusting it.
  // The judgement's instant is the trigger record's own commit
  // stamp, carried in the slice by every apply, never the freshest
  // reading: a future reading judged against itself always looks
  // fresh, and a stale tick must not pin the clock behind a newer
  // reading (staging defects D1 and D2, 2026-12-22).
  const nowIso: string = state.lastActAt ?? state.lastTickAt ?? "1970-01-01T00:00:00.000Z";
  const { proposals, reasons } = judgePull(state, nowIso);
  for (const proposal of proposals) {
    await ctx.emit("dispatchProposed", {
      front: proposal.front,
      task: proposal.task,
      engine: proposal.engine,
      judgedAtVersion: ctx.version,
      claimExpiresAt: new Date(Date.parse(nowIso) + CLAIM_WINDOW_MS).toISOString(),
    });
  }
  if (record.transition === "pullTick" && proposals.length === 0) {
    await ctx.emit("pullAssessed", {
      at: nowIso,
      reasons: reasons.length > 0 ? reasons : [{ code: "nothing-ready", detail: "no ready piece exists in the state; the queue is dry because nothing was declared ready, and preparation is the missing work" }],
    });
  }
}

export const capacityConfig = {
  slices: {
    capacity: { schema: CapacityState, initial: { readings: [], pieces: [], openWork: [], proposals: [], assessments: [], mode: "shadow" } },
  },
  seats: {
    coordinator: { manifest: { transitions: ["capacityObserved", "readyDeclared", "blockedDeclared", "workDeclaredOnEngine", "workDepositedOnEngine", "workDischargedOnEngine", "landed", "pullTick", "pullModeDeclared"] } },
    puller: { manifest: { transitions: ["dispatchProposed", "pullAssessed", "effectFailed"] } },
    dispatcher: { manifest: { transitions: ["dispatchClaimed"] } },
  },
  transitions: {
    capacityObserved: {
      slice: "capacity",
      seats: ["coordinator"],
      input: CapacityObservedInput,
      guard: (_slice: unknown, payload: unknown) => readingProblem(payload as Rec, "capacityObserved") ?? true,
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => {
        const state = structuredClone(stateOf(slice));
        applyReading(state, payload as Rec, meta.seq);
        touch(state, meta);
        return state;
      },
    },
    readyDeclared: {
      slice: "capacity",
      seats: ["coordinator"],
      input: ReadyDeclaredInput,
      guard: (slice: unknown, payload: unknown) => pieceProblem(stateOf(slice), payload as Rec, false) ?? true,
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => applyPiece(structuredClone(stateOf(slice)), payload as Rec, meta.seq, false, meta),
    },
    blockedDeclared: {
      slice: "capacity",
      seats: ["coordinator"],
      input: BlockedDeclaredInput,
      guard: (slice: unknown, payload: unknown) => pieceProblem(stateOf(slice), payload as Rec, true) ?? true,
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => applyPiece(structuredClone(stateOf(slice)), payload as Rec, meta.seq, true, meta),
    },
    landed: {
      slice: "capacity",
      seats: ["coordinator"],
      input: LandedInput,
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => { const st = applyLanded(structuredClone(stateOf(slice)), payload as Rec, meta); touch(st, meta); return st; },
    },
    workDeclaredOnEngine: {
      slice: "capacity",
      seats: ["coordinator"],
      input: WorkOnEngineInput,
      guard: (slice: unknown, payload: unknown) => {
        const state = stateOf(slice);
        const p = payload as Rec;
        if (state.openWork.some((w) => w.task === p.task)) return `work "${p.task}" is already open; one task occupies one seat`;
        return true;
      },
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => {
        const state = structuredClone(stateOf(slice));
        touch(state, meta);
        const p = payload as Rec;
        state.openWork.push({ front: p.front, task: p.task, engine: p.engine, ...(p.session !== undefined ? { session: p.session } : {}) });
        const piece = state.pieces.find((x) => x.task === p.task);
        if (piece) piece.status = "open";
        return state;
      },
    },
    workDepositedOnEngine: {
      slice: "capacity",
      seats: ["coordinator"],
      input: WorkOnEngineInput,
      guard: (slice: unknown, payload: unknown) => {
        const state = stateOf(slice);
        const p = payload as Rec;
        if (!state.openWork.some((w) => w.task === p.task && w.engine === p.engine)) return `no open work "${p.task}" on engine "${p.engine}" to deposit`;
        return true;
      },
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => {
        const state = structuredClone(stateOf(slice));
        touch(state, meta);
        const p = payload as Rec;
        state.openWork = state.openWork.filter((w) => !(w.task === p.task && w.engine === p.engine));
        state.proposals = state.proposals.filter((x) => x.task !== p.task);
        const piece = state.pieces.find((x) => x.task === p.task);
        if (piece) piece.status = "done";
        return state;
      },
    },
    workDischargedOnEngine: {
      slice: "capacity",
      seats: ["coordinator"],
      input: WorkOnEngineInput,
      guard: (slice: unknown, payload: unknown) => {
        const state = stateOf(slice);
        const p = payload as Rec;
        if (!state.openWork.some((w) => w.task === p.task && w.engine === p.engine)) return `no open work "${p.task}" on engine "${p.engine}" to discharge`;
        return true;
      },
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => {
        const state = structuredClone(stateOf(slice));
        touch(state, meta);
        const p = payload as Rec;
        state.openWork = state.openWork.filter((w) => !(w.task === p.task && w.engine === p.engine));
        state.proposals = state.proposals.filter((x) => x.task !== p.task);
        const piece = state.pieces.find((x) => x.task === p.task);
        if (piece) piece.status = "ready";
        return state;
      },
    },
    pullTick: {
      slice: "capacity",
      seats: ["coordinator"],
      input: PullTickInput,
      guard: (_slice: unknown, payload: unknown) => {
        const p = payload as Rec;
        if (!zonedInstant(p.at)) return `pullTick: at "${p.at}" is not an instant with a zone`;
        for (const r of p.readings as Rec[]) {
          const problem = readingProblem(r, "pullTick reading");
          if (problem) return problem;
          if (Date.parse(r.observedAt) > Date.parse(p.at) + FUTURE_TOLERANCE_MS)
            return `pullTick reading for engine "${r.engine}" was observed at ${r.observedAt}, in the future against the tick at ${p.at}; a reading from the future is not a fresh number`;
        }
        return true;
      },
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => {
        const state = structuredClone(stateOf(slice));
        const p = payload as Rec;
        for (const r of p.readings as Rec[]) applyReading(state, r, meta.seq);
        touch(state, meta);
        state.lastTickAt = p.at;
        return state;
      },
    },
    pullModeDeclared: {
      slice: "capacity",
      seats: ["coordinator"],
      input: PullModeDeclaredInput,
      guard: (slice: unknown, payload: unknown) => {
        const state = stateOf(slice);
        const p = payload as Rec;
        if (typeof p.reason !== "string" || p.reason.trim() === "")
          return `pullModeDeclared carries no reason in field; the mode the pull judges in is a fact of the operation, and a change of mode without its reason is a switch flipped in prose`;
        if (state.mode === p.mode) return `the pull already stands in mode "${p.mode}"; a second declaration of the standing mode would double the fact`;
        return true;
      },
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => {
        const state = structuredClone(stateOf(slice));
        touch(state, meta);
        state.mode = (payload as Rec).mode;
        return state;
      },
    },
    dispatchProposed: {
      slice: "capacity",
      seats: ["puller"],
      input: DispatchProposedInput,
      guard: (slice: unknown, payload: unknown) => {
        const state = stateOf(slice);
        const p = payload as Rec;
        const piece = state.pieces.find((x) => x.task === p.task);
        if (!piece) return `dispatch proposed for undeclared piece "${p.task}"; the pull never proposes what does not exist in the state`;
        if (piece.status !== "ready" && !(piece.status === "proposed" && state.proposals.some((x) => x.task === p.task && state.lastActAt && Date.parse(x.claim.expiresAt) <= Date.parse(state.lastActAt)))) return `dispatch proposed for piece "${p.task}" in status "${piece.status}"; only a ready piece is proposed`;
        const standing = state.proposals.find((x) => x.task === p.task);
        if (standing && !(state.lastActAt && Date.parse(standing.claim.expiresAt) <= Date.parse(state.lastActAt))) return `piece "${p.task}" already has a standing proposal; the same fact must not dispatch twice`;
        if (state.openWork.some((w) => w.task === p.task)) return `piece "${p.task}" is already open work; its standing proposal is stale, not a second dispatch`;
        if (!piece.engines.includes(p.engine)) return `piece "${p.task}" does not fit engine "${p.engine}"`;
        if (!zonedInstant(p.claimExpiresAt)) return `dispatchProposed: claimExpiresAt "${p.claimExpiresAt}" is not an instant with a zone`;
        return true;
      },
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => {
        const state = structuredClone(stateOf(slice));
        touch(state, meta);
        const p = payload as Rec;
        state.proposals = state.proposals.filter((x) => x.task !== p.task);
        state.proposals.push({
          front: p.front,
          task: p.task,
          engine: p.engine,
          seq: meta.seq,
          judgedAtVersion: p.judgedAtVersion,
          claim: { front: p.front, task: p.task, engine: p.engine, expiresAt: p.claimExpiresAt },
          shadow: state.mode !== "live",
        });
        const piece = state.pieces.find((x) => x.task === p.task);
        if (piece) piece.status = "proposed";
        return state;
      },
    },
    dispatchClaimed: {
      slice: "capacity",
      seats: ["dispatcher"],
      input: DispatchClaimedInput,
      guard: (slice: unknown, payload: unknown) => {
        const state = stateOf(slice);
        const p = payload as Rec;
        const proposal = state.proposals.find((x) => x.seq === p.proposalSeq);
        if (!proposal) return `no standing proposal with seq ${p.proposalSeq}; a claim names the proposal it claims, and a claim without one is a dispatch from memory`;
        if (proposal.front !== p.front || proposal.task !== p.task || proposal.engine !== p.engine)
          return `the claim names ${p.front}/${p.task} on engine "${p.engine}" but proposal seq ${p.proposalSeq} stands for ${proposal.front}/${proposal.task} on engine "${proposal.engine}"; a claim that does not match its proposal claims another piece's seat`;
        if (proposal.shadow) return `proposal seq ${p.proposalSeq} is a shadow proposal; shadow proposes and records, it never dispatches, and a claim on it would fire work the standing mode has not authorized`;
        if (state.lastActAt && Date.parse(proposal.claim.expiresAt) <= Date.parse(state.lastActAt))
          return `the claim on proposal seq ${p.proposalSeq} expired at ${proposal.claim.expiresAt}; an expired claim holds no seat, and the piece is judged again on the next trigger`;
        if (state.openWork.some((w) => w.task === p.task)) return `task "${p.task}" is already open work; its standing proposal is stale, not a second dispatch`;
        return true;
      },
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => {
        const state = structuredClone(stateOf(slice));
        touch(state, meta);
        const p = payload as Rec;
        state.proposals = state.proposals.filter((x) => x.seq !== p.proposalSeq);
        state.openWork.push({ front: p.front, task: p.task, engine: p.engine, ...(p.session !== undefined ? { session: p.session } : {}) });
        const piece = state.pieces.find((x) => x.task === p.task);
        if (piece) piece.status = "open";
        return state;
      },
    },
    pullAssessed: {
      slice: "capacity",
      seats: ["puller"],
      input: PullAssessedInput,
      guard: (_slice: unknown, payload: unknown) => {
        const p = payload as Rec;
        if (!zonedInstant(p.at)) return `pullAssessed: at "${p.at}" is not an instant with a zone`;
        if (!Array.isArray(p.reasons) || p.reasons.length === 0) return `pullAssessed carries no reasons; a dry assessment without a named reason is silence with a type`;
        return true;
      },
      apply: (slice: unknown, payload: unknown, meta: ApplyMeta) => {
        const state = structuredClone(stateOf(slice));
        touch(state, meta);
        const p = payload as Rec;
        state.assessments.push({ seq: meta.seq, at: p.at, outcome: "dry", reasons: structuredClone(p.reasons) });
        return state;
      },
    },
    effectFailed: {
      slice: "capacity",
      seats: ["puller"],
      input: EffectFailedInput,
      apply: (slice: unknown) => slice,
    },
  },
  effects: [
    {
      name: "pull-work",
      reads: "capacity",
      after: ["capacityObserved", "readyDeclared", "blockedDeclared", "landed", "workDepositedOnEngine", "workDischargedOnEngine", "pullTick"],
      seat: "puller",
      failureTransition: "effectFailed",
      run: pullEffect,
    },
  ],
};

export default defineActa(capacityConfig as any);

export interface CapacityReading_Out {
  engines: EngineStanding[];
  pieces: Piece[];
  proposals: (Proposal & { stale?: string })[];
  assessments: Assessment[];
  mode: "shadow" | "live";
  dry: { reason: string } | null;
}

// The reader: what a screen or a coordinator reads, with occupied
// derived, stale proposals named (the task already declared open
// by its own original, so the claim window closed on its own) and
// the dry state as a field, never as an absence.
export function readCapacity(state: Rec, options: { now: string }): CapacityReading_Out {
  const cap = state.capacity as CapacityStateShape;
  const now = options.now;
  const engineNames = new Set<string>([...cap.readings.map((r) => r.engine), ...cap.openWork.map((w) => w.engine), ...cap.pieces.flatMap((p) => p.engines)]);
  const engines: EngineStanding[] = [...engineNames].map((name) => {
    const reading = cap.readings.find((r) => r.engine === name);
    const occupied = cap.openWork.filter((w) => w.engine === name).length;
    if (!reading) return { engine: name, seatsOccupied: occupied, quota: [], fresh: false, staleReason: "no capacity reading for this engine" };
    const observed = Date.parse(reading.observedAt);
    const staleReason =
      observed > Date.parse(now) + FUTURE_TOLERANCE_MS
        ? `reading observed at ${reading.observedAt} is in the future against ${now}`
        : Date.parse(reading.expiresAt) <= Date.parse(now)
          ? `reading expired at ${reading.expiresAt}`
          : undefined;
    return {
      engine: name,
      seatsTotal: reading.seatsTotal,
      seatsOccupied: occupied,
      seatsFree: Math.max(0, reading.seatsTotal - occupied),
      quota: reading.quota,
      source: reading.source,
      observedAt: reading.observedAt,
      ageMs: Math.max(0, Date.parse(now) - observed),
      fresh: staleReason === undefined,
      staleReason,
    };
  });
  const proposals = cap.proposals.map((p) =>
    cap.openWork.some((w) => w.task === p.task)
      ? { ...p, stale: `task "${p.task}" is already open work; the original fired on its own and the claim closed without doubling` }
      : Date.parse(p.claim.expiresAt) <= Date.parse(now)
        ? { ...p, stale: `the claim on task "${p.task}" expired at ${p.claim.expiresAt}; the proposal no longer holds a seat and the piece is judged again on the next trigger` }
        : p,
  );
  const judgement = judgePull(cap, now);
  const lastAssessment = cap.assessments.at(-1);
  const dry =
    cap.pieces.every((p) => p.status !== "ready") || judgement.proposals.length === 0
      ? {
          reason:
            lastAssessment && cap.pieces.every((p) => p.status !== "ready")
              ? lastAssessment.reasons.map((r) => `${r.code}: ${r.detail}`).join("; ")
              : judgement.reasons.map((r) => `${r.code}: ${r.detail}`).join("; ") || "no ready piece fits a fresh free seat",
        }
      : null;
  return { engines, pieces: cap.pieces, proposals, assessments: cap.assessments, mode: cap.mode ?? "shadow", dry };
}
