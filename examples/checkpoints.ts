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
  },
});
