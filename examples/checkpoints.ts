import { existsSync, readFileSync } from "node:fs";
import { defineActa, type EffectContext } from "../src/index.ts";

// A build session's declared life: the S5 reference configuration
// (examples/launcher.ts) with the session's birth and its progress
// written into the sessions slice, so the log is no longer blind
// between the launch and the deposit.
//
// The birth entry is `sessionDeclared` (seat `launcher`): it names
// the session, its front, and the checkpoints its brief declared at
// pricing time, three to six kebab-case names, plus the price band
// and ceiling when the brief carries them. That entry is the one
// source of the declared set: the launcher reads it back from the
// state to tell the session what it owes, so the obligation is a
// datum the session can re-read at any moment, never a memory of
// a prompt. A second declaration for the same session is refused.
//
// A hit is `checkpointHit` (seat `launcher`, the seat the session
// writes through): a claim of progress, unchecked by design like
// the deposit, falsifiable at harvest against the transcript and
// the report. The guard refuses a hit for a session with no
// declaration, a name outside the declared set, and a second hit
// of the same name; the refusal is the reason, returned to the
// session as data at write time.
//
// The verification effect gains a completeness check: when the
// depositing session carries a declaration, the clean `verified`
// verdict needs every declared checkpoint hit. A deposit with
// checkpoints unhit earns `verificationFailed`, with an error that
// names the missing ones. A session with no declaration verifies
// exactly as it did before declarations existed.
//
// The landing successor obligation (front acta-pouso-sucessora,
// mirrored from the operation config). A landing (`landed`, seat `coordinator`)
// declares what follows it, as data on the record: the successor
// form, `successor` with `successorConvertBy` (the instant by
// which the successor front must be converted into a declared
// session), or the discharge form, `noSuccessor`, the reason no
// front follows. A landing that carries neither form, or both,
// cannot be written; nor can a successor without its instant, an
// instant Date.parse cannot read, or a front naming itself as its
// own successor. The landings written before the rule carry none
// of the three fields and still replay: legacy is the absence of
// the field, never an invented obligation.
//
// The successor's conversion deadline is registered on the
// standing deadline machinery in the same landing act: name
// `<successor>-conversion`, awaiting `sessionDeclared` with match
// session=<successor>, expiry `successorMissed` (seat `watcher`,
// missed slice, beside `depositMissed`), payload {deadline,
// successor}. Satisfaction counts only records written after the
// registration, which is why the registration belongs to the
// landing act and not to a later cleanup. An obligation the
// coordinator closes by decision instead of by conversion is
// `successorDischarged` (seat `coordinator`), {successor, reason}.
// The derivation the Agora page renders from the records is
// src/successors-view.ts.

const SessionsState = {
  type: "object",
  required: ["deposits"],
  additionalProperties: false,
  properties: {
    deposits: {
      type: "array",
      items: {
        type: "object",
        required: ["session", "report", "head", "verdict"],
        properties: {
          session: { type: "string" },
          report: { type: "string" },
          head: { type: "string" },
          verdict: { type: "string", enum: ["pending", "verified", "failed"] },
          detail: { type: "string" },
        },
      },
    },
    declared: {
      type: "array",
      items: {
        type: "object",
        required: ["session", "front", "checkpoints", "hits"],
        properties: {
          session: { type: "string" },
          front: { type: "string" },
          checkpoints: { type: "array", items: { type: "string" } },
          band: { type: "string" },
          ceiling: { type: "integer" },
          hits: { type: "array", items: { type: "string" } },
        },
      },
    },
  },
};

const AlertsState = {
  type: "object",
  required: ["failures"],
  additionalProperties: false,
  properties: {
    failures: {
      type: "array",
      items: {
        type: "object",
        required: ["effect", "version", "error"],
        properties: {
          effect: { type: "string" },
          version: { type: "integer" },
          error: { type: "string" },
        },
      },
    },
  },
};

const MissedState = {
  type: "object",
  required: ["missed"],
  additionalProperties: false,
  properties: { missed: { type: "array", items: { type: "string" } } },
};

// A landing written before the successor rule carries none of the
// three declaration properties, and a fold from before the rule
// carries no discharges list: all of them are optional, so the
// landings already in a log still validate and replay.
const LandingsState = {
  type: "object",
  required: ["landings"],
  additionalProperties: false,
  properties: {
    landings: {
      type: "array",
      items: {
        type: "object",
        required: ["front", "pr", "merge"],
        properties: {
          front: { type: "string" },
          pr: { type: "string" },
          merge: { type: "string" },
          detail: { type: "string" },
          successor: { type: "string" },
          successorConvertBy: { type: "string" },
          noSuccessor: { type: "string" },
        },
      },
    },
    discharges: {
      type: "array",
      items: {
        type: "object",
        required: ["successor", "reason"],
        properties: {
          successor: { type: "string" },
          reason: { type: "string" },
        },
      },
    },
  },
};

const DepositInput = {
  type: "object",
  required: ["session", "report", "head"],
  additionalProperties: false,
  properties: {
    session: { type: "string", minLength: 1 },
    report: { type: "string", minLength: 1 },
    head: { type: "string", minLength: 1 },
  },
};

const SessionInput = {
  type: "object",
  required: ["session"],
  additionalProperties: false,
  properties: { session: { type: "string", minLength: 1 } },
};

const SessionDeclaredInput = {
  type: "object",
  required: ["session", "front", "checkpoints"],
  additionalProperties: false,
  properties: {
    session: { type: "string", minLength: 1 },
    front: { type: "string", minLength: 1 },
    checkpoints: { type: "array", items: { type: "string", minLength: 1 } },
    band: { type: "string", minLength: 1 },
    ceiling: { type: "integer" },
  },
};

const CheckpointHitInput = {
  type: "object",
  required: ["session", "checkpoint"],
  additionalProperties: false,
  properties: {
    session: { type: "string", minLength: 1 },
    checkpoint: { type: "string", minLength: 1 },
  },
};

const FailureVerdictInput = {
  type: "object",
  required: ["session", "error"],
  additionalProperties: false,
  properties: {
    session: { type: "string", minLength: 1 },
    error: { type: "string", minLength: 1 },
  },
};

const EffectFailureInput = {
  type: "object",
  required: ["effect", "version", "error"],
  additionalProperties: false,
  properties: {
    effect: { type: "string" },
    version: { type: "integer" },
    error: { type: "string" },
  },
};

const DeadlineInput = {
  type: "object",
  required: ["deadline"],
  additionalProperties: false,
  properties: {
    deadline: { type: "string", minLength: 1 },
    successor: { type: "string", minLength: 1 },
  },
};

const LandingInput = {
  type: "object",
  required: ["front", "pr", "merge"],
  additionalProperties: false,
  properties: {
    front: { type: "string", minLength: 1 },
    pr: { type: "string", minLength: 1 },
    merge: { type: "string", minLength: 1 },
    detail: { type: "string" },
    successor: { type: "string", minLength: 1 },
    successorConvertBy: { type: "string", minLength: 1 },
    noSuccessor: { type: "string", minLength: 1 },
  },
};

const SuccessorDischargedInput = {
  type: "object",
  required: ["successor", "reason"],
  additionalProperties: false,
  properties: {
    successor: { type: "string", minLength: 1 },
    reason: { type: "string", minLength: 1 },
  },
};

// The declared set's shape: three to six names per front, drawn
// from the front's class at pricing time, kebab-case so a name
// reads the same in the brief, the prompt, the log and the report.
export const MIN_CHECKPOINTS = 3;
export const MAX_CHECKPOINTS = 6;
const CHECKPOINT_NAME = /^[a-z0-9][a-z0-9-]*$/;

interface Deposit {
  session: string;
  report: string;
  head: string;
  verdict: string;
  detail?: string;
}

export interface Declaration {
  session: string;
  front: string;
  checkpoints: string[];
  band?: string;
  ceiling?: number;
  hits: string[];
}

interface Sessions {
  deposits: Deposit[];
  declared?: Declaration[];
}

function findDeposit(slice: unknown, session: string): Deposit | undefined {
  return (slice as Sessions).deposits.find((d) => d.session === session);
}

function findDeclaration(slice: unknown, session: string): Declaration | undefined {
  return ((slice as Sessions).declared ?? []).find((d) => d.session === session);
}

// The declared names a session has not hit yet, in declaration
// order; null when the session carries no declaration at all.
export function missingCheckpoints(slice: unknown, session: string): string[] | null {
  const declaration = findDeclaration(slice, session);
  if (!declaration) return null;
  return declaration.checkpoints.filter((name) => !declaration.hits.includes(name));
}

export interface Landing {
  front: string;
  pr: string;
  merge: string;
  detail?: string;
  successor?: string;
  successorConvertBy?: string;
  noSuccessor?: string;
}

export interface Discharge {
  successor: string;
  reason: string;
}

export interface Landings {
  landings: Landing[];
  discharges?: Discharge[];
}

function findLanding(slice: unknown, front: string): Landing | undefined {
  return (slice as Landings).landings.find((l) => l.front === front);
}

// The landed guard: the standing refusal (one landing per front)
// and the successor rule. Every refusal comes back as data, and
// the reason names what the landing is missing.
function landedGuard(slice: unknown, payload: unknown): true | string {
  const p = payload as Landing;
  if (findLanding(slice, p.front)) return `front "${p.front}" already has a recorded landing`;
  const successorForm = p.successor !== undefined || p.successorConvertBy !== undefined;
  if (successorForm && p.noSuccessor !== undefined) {
    return `front "${p.front}" carries a successor declaration and noSuccessor together: a landing carries one form, never both`;
  }
  if (!successorForm && p.noSuccessor === undefined) {
    return `front "${p.front}" lands without a successor declaration: missing successor with successorConvertBy, or noSuccessor with the reason no front follows`;
  }
  if (p.noSuccessor !== undefined) return true;
  if (p.successor === undefined) {
    return `front "${p.front}" carries successorConvertBy without successor: missing the successor front's name`;
  }
  if (p.successorConvertBy === undefined) {
    return `successor "${p.successor}" carries no successorConvertBy: missing the instant by which it must be converted`;
  }
  if (Number.isNaN(Date.parse(p.successorConvertBy))) {
    return `successorConvertBy "${p.successorConvertBy}" is not a readable instant`;
  }
  if (p.successor === p.front) {
    return `front "${p.front}" names itself as its successor: an obligation to convert oneself is satisfied by definition and would discharge the duty silently`;
  }
  return true;
}

function landedApply(slice: unknown, payload: unknown): Landings {
  const landings = slice as Landings;
  const { front, pr, merge, detail, successor, successorConvertBy, noSuccessor } =
    payload as Landing;
  const entry: Landing = {
    front,
    pr,
    merge,
    ...(detail ? { detail } : {}),
    ...(successor !== undefined ? { successor } : {}),
    ...(successorConvertBy !== undefined ? { successorConvertBy } : {}),
    ...(noSuccessor !== undefined ? { noSuccessor } : {}),
  };
  return { ...landings, landings: [...landings.landings, entry] };
}

// The discharge guard reads only the landings slice, so it cannot
// see a conversion: a discharge written after the successor's
// sessionDeclared stands in the log. The derivation
// (src/successors-view.ts in the Acta repository) reads such a
// discharge as moot, satisfaction standing ahead of discharge.
// That ordering lives in the derivation on purpose: a guard sees
// its own slice only, and no cross-slice guard is faked here.
function dischargeGuard(slice: unknown, payload: unknown): true | string {
  const { successor } = payload as Discharge;
  const landings = slice as Landings;
  if (!landings.landings.some((l) => l.successor === successor)) {
    return `no landing names successor "${successor}"`;
  }
  if ((landings.discharges ?? []).some((d) => d.successor === successor)) {
    return `successor "${successor}" is already discharged`;
  }
  return true;
}

function dischargeApply(slice: unknown, payload: unknown): Landings {
  const landings = slice as Landings;
  const { successor, reason } = payload as Discharge;
  return { ...landings, discharges: [...(landings.discharges ?? []), { successor, reason }] };
}

// depositMissed and successorMissed fold the same way: the
// deadline's name joins the missed list. successorMissed carries
// the successor as data in its payload, so the record names it
// without anyone parsing the deadline's name.
function missedApply(slice: unknown, payload: unknown): { missed: string[] } {
  const missed = slice as { missed: string[] };
  const { deadline } = payload as { deadline: string };
  return { missed: [...missed.missed, deadline] };
}

// The conversion deadline kind, as the registration the landing
// act writes beside a landing in successor form.
export const CONVERSION_SUFFIX = "-conversion";

export function conversionDeadline(successor: string, dueAt: string) {
  const name = `${successor}${CONVERSION_SUFFIX}`;
  return {
    name,
    dueAt,
    awaiting: "sessionDeclared",
    matchPayload: { session: successor },
    expiryTransition: "successorMissed",
    seat: "watcher",
    payload: { deadline: name, successor },
  };
}

function settleVerdict(slice: unknown, session: string, verdict: string, detail?: string): Sessions {
  const sessions = slice as Sessions;
  return {
    ...sessions,
    deposits: sessions.deposits.map((d) =>
      d.session === session ? { ...d, verdict, ...(detail ? { detail } : {}) } : d,
    ),
  };
}

async function verifyDeposit(ctx: EffectContext): Promise<void> {
  const payload = ctx.record.payload as { session: string; report: string; head: string };
  const { session, report, head } = payload;
  let outcome: { ok: boolean; reason?: string };
  if (!existsSync(report)) {
    outcome = await ctx.emit("verificationFailed", {
      session,
      error: `report not found: ${report}`,
    });
  } else {
    const text = readFileSync(report, "utf8");
    const commitLine = text.split("\n").find((line) => line.startsWith("DEPOSIT commit:"));
    const found = commitLine?.match(/[0-9a-f]{40}/)?.[0];
    if (!found) {
      outcome = await ctx.emit("verificationFailed", {
        session,
        error: "report carries no DEPOSIT commit line",
      });
    } else if (found !== head) {
      outcome = await ctx.emit("verificationFailed", {
        session,
        error: `report head "${found}" does not match the deposit head "${head}"`,
      });
    } else if (!/^DEPOSIT PR:/m.test(text)) {
      outcome = await ctx.emit("verificationFailed", {
        session,
        error: "report carries no DEPOSIT PR line",
      });
    } else {
      const missing = missingCheckpoints(ctx.read("sessions").value, session);
      outcome =
        missing && missing.length > 0
          ? await ctx.emit("verificationFailed", {
              session,
              error: `deposit incomplete: missing checkpoints ${missing.join(", ")}`,
            })
          : await ctx.emit("verified", { session });
    }
  }
  if (!outcome.ok) {
    throw new Error(`verdict for session "${session}" refused: ${outcome.reason ?? "unknown"}`);
  }
}

function verdictGuard(slice: unknown, payload: unknown): true | string {
  const session = (payload as { session: string }).session;
  const found = findDeposit(slice, session);
  if (!found) return `session "${session}" was never deposited`;
  if (found.verdict !== "pending") return `session "${session}" already has a verdict`;
  return true;
}

export default defineActa({
  slices: {
    sessions: { schema: SessionsState, initial: { deposits: [], declared: [] } },
    alerts: { schema: AlertsState, initial: { failures: [] } },
    missed: { schema: MissedState, initial: { missed: [] } },
    landings: { schema: LandingsState, initial: { landings: [] } },
  },
  transitions: {
    sessionDeclared: {
      slice: "sessions",
      seats: ["launcher"],
      input: SessionDeclaredInput,
      guard: (slice, payload) => {
        const { session, checkpoints } = payload as { session: string; checkpoints: string[] };
        if (findDeclaration(slice, session)) return `session "${session}" is already declared`;
        if (checkpoints.length < MIN_CHECKPOINTS || checkpoints.length > MAX_CHECKPOINTS) {
          return `a session declares ${MIN_CHECKPOINTS} to ${MAX_CHECKPOINTS} checkpoints, not ${checkpoints.length}`;
        }
        const malformed = checkpoints.find((name) => !CHECKPOINT_NAME.test(name));
        if (malformed !== undefined) return `checkpoint name "${malformed}" is not kebab-case`;
        const twice = checkpoints.find((name, i) => checkpoints.indexOf(name) !== i);
        if (twice !== undefined) return `checkpoint "${twice}" is declared twice`;
        return true;
      },
      apply: (slice, payload) => {
        const sessions = slice as Sessions;
        const p = payload as Omit<Declaration, "hits">;
        const declaration: Declaration = {
          session: p.session,
          front: p.front,
          checkpoints: [...p.checkpoints],
          ...(p.band !== undefined ? { band: p.band } : {}),
          ...(p.ceiling !== undefined ? { ceiling: p.ceiling } : {}),
          hits: [],
        };
        return { ...sessions, declared: [...(sessions.declared ?? []), declaration] };
      },
    },
    checkpointHit: {
      slice: "sessions",
      seats: ["launcher"],
      input: CheckpointHitInput,
      guard: (slice, payload) => {
        const { session, checkpoint } = payload as { session: string; checkpoint: string };
        const declaration = findDeclaration(slice, session);
        if (!declaration) return `session "${session}" has no declaration`;
        if (!declaration.checkpoints.includes(checkpoint)) {
          return `checkpoint "${checkpoint}" is not declared for session "${session}" (declared: ${declaration.checkpoints.join(", ")})`;
        }
        if (declaration.hits.includes(checkpoint)) {
          return `checkpoint "${checkpoint}" is already hit for session "${session}"`;
        }
        return true;
      },
      apply: (slice, payload) => {
        const sessions = slice as Sessions;
        const { session, checkpoint } = payload as { session: string; checkpoint: string };
        return {
          ...sessions,
          declared: (sessions.declared ?? []).map((d) =>
            d.session === session ? { ...d, hits: [...d.hits, checkpoint] } : d,
          ),
        };
      },
    },
    deposit: {
      slice: "sessions",
      seats: ["launcher"],
      input: DepositInput,
      guard: (slice, payload) => {
        const session = (payload as { session: string }).session;
        return findDeposit(slice, session) ? `session "${session}" is already deposited` : true;
      },
      apply: (slice, payload) => {
        const sessions = slice as Sessions;
        const { session, report, head } = payload as {
          session: string;
          report: string;
          head: string;
        };
        return {
          ...sessions,
          deposits: [...sessions.deposits, { session, report, head, verdict: "pending" }],
        };
      },
    },
    verified: {
      slice: "sessions",
      seats: ["verifier"],
      input: SessionInput,
      guard: verdictGuard,
      apply: (slice, payload) =>
        settleVerdict(slice, (payload as { session: string }).session, "verified"),
    },
    verificationFailed: {
      slice: "sessions",
      seats: ["verifier"],
      input: FailureVerdictInput,
      guard: verdictGuard,
      apply: (slice, payload) => {
        const { session, error } = payload as { session: string; error: string };
        return settleVerdict(slice, session, "failed", error);
      },
    },
    depositMissed: {
      slice: "missed",
      seats: ["watcher"],
      input: DeadlineInput,
      apply: missedApply,
    },
    successorMissed: {
      slice: "missed",
      seats: ["watcher"],
      input: DeadlineInput,
      apply: missedApply,
    },
    landed: {
      slice: "landings",
      seats: ["coordinator"],
      input: LandingInput,
      guard: landedGuard,
      apply: landedApply,
    },
    successorDischarged: {
      slice: "landings",
      seats: ["coordinator"],
      input: SuccessorDischargedInput,
      guard: dischargeGuard,
      apply: dischargeApply,
    },
    effectFailed: {
      slice: "alerts",
      seats: ["verifier"],
      input: EffectFailureInput,
      apply: (slice, payload) => {
        const alerts = slice as { failures: unknown[] };
        return { failures: [...alerts.failures, payload] };
      },
    },
  },
  effects: [
    {
      name: "verify-deposit",
      reads: "sessions",
      after: ["deposit"],
      seat: "verifier",
      failureTransition: "effectFailed",
      run: verifyDeposit,
    },
  ],
  seats: {
    launcher: { manifest: { transitions: ["sessionDeclared", "checkpointHit", "deposit"] } },
    verifier: {
      manifest: { transitions: ["verified", "verificationFailed", "effectFailed"] },
    },
    watcher: { manifest: { transitions: ["depositMissed", "successorMissed"] } },
    coordinator: { manifest: { transitions: ["landed", "successorDischarged"] } },
  },
});
