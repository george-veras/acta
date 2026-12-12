import { existsSync, readFileSync } from "node:fs";
import { defineActa, type EffectContext } from "../src/index.ts";
import checkpointsConfig from "./checkpoints.ts";

// The S5 reference configuration: the first real user of Acta,
// modeled end to end. A launcher wraps a build session; when the
// session ends, the wrapper's exit path makes one deposit through
// the server (the `deposit` transition, seat `launcher`), naming
// the session, the report file the session left and the head it
// claims. Verification is not a clock and not a poll: it is the
// effect `verify-deposit`, subscribed to the sessions slice, which
// reads the named report, checks that its head line matches the
// deposit, and writes its verdict as a transition (`verified` or
// `verificationFailed`, seat `verifier`). The deposit a session
// never makes is the deadline half of the same flow: a deadline
// registered at launch (an embedder's act, S4) writes
// `depositMissed` (seat `watcher`) when its due time passes without
// the deposit; the transitions for that half are declared here so
// the whole flow is one configuration.
//
// A deposit is refused when the session is already deposited: two
// wrappers ending the same session cannot both be believed, and the
// refusal is the reason, returned as data.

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
  properties: { deadline: { type: "string", minLength: 1 } },
};

interface Deposit {
  session: string;
  report: string;
  head: string;
  verdict: string;
  detail?: string;
}

interface Sessions {
  deposits: Deposit[];
}

function findPending(slice: unknown, session: string): Deposit | undefined {
  return (slice as Sessions).deposits.find((d) => d.session === session);
}

function settleVerdict(slice: unknown, session: string, verdict: string, detail?: string): Sessions {
  const sessions = slice as Sessions;
  return {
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
    const headLine = text.split("\n").find((line) => line.startsWith("head:"));
    const found = headLine ? headLine.slice("head:".length).trim() : undefined;
    if (found === head) {
      outcome = await ctx.emit("verified", { session });
    } else {
      outcome = await ctx.emit("verificationFailed", {
        session,
        error: `report head "${found ?? "none"}" does not match the deposit head "${head}"`,
      });
    }
  }
  if (!outcome.ok) {
    throw new Error(`verdict for session "${session}" refused: ${outcome.reason ?? "unknown"}`);
  }
}

export default defineActa({
  slices: {
    sessions: { schema: SessionsState, initial: { deposits: [] } },
    alerts: { schema: AlertsState, initial: { failures: [] } },
    missed: { schema: MissedState, initial: { missed: [] } },
  },
  transitions: {
    deposit: {
      slice: "sessions",
      seats: ["launcher"],
      input: DepositInput,
      guard: (slice, payload) => {
        const session = (payload as { session: string }).session;
        return findPending(slice, session)
          ? `session "${session}" is already deposited`
          : true;
      },
      apply: (slice, payload) => {
        const sessions = slice as Sessions;
        const { session, report, head } = payload as {
          session: string;
          report: string;
          head: string;
        };
        return {
          deposits: [...sessions.deposits, { session, report, head, verdict: "pending" }],
        };
      },
    },
    verified: {
      slice: "sessions",
      seats: ["verifier"],
      input: SessionInput,
      guard: (slice, payload) => {
        const session = (payload as { session: string }).session;
        const found = findPending(slice, session);
        if (!found) return `session "${session}" was never deposited`;
        if (found.verdict !== "pending") return `session "${session}" already has a verdict`;
        return true;
      },
      apply: (slice, payload) =>
        settleVerdict(slice, (payload as { session: string }).session, "verified"),
    },
    verificationFailed: {
      slice: "sessions",
      seats: ["verifier"],
      input: FailureVerdictInput,
      guard: (slice, payload) => {
        const session = (payload as { session: string }).session;
        const found = findPending(slice, session);
        if (!found) return `session "${session}" was never deposited`;
        if (found.verdict !== "pending") return `session "${session}" already has a verdict`;
        return true;
      },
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
    depositMissed: {
      slice: "missed",
      seats: ["watcher"],
      input: DeadlineInput,
      apply: (slice, payload) => {
        const missed = slice as { missed: string[] };
        const { deadline } = payload as { deadline: string };
        return { missed: [...missed.missed, deadline] };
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
    launcher: { manifest: { transitions: ["deposit"] } },
    verifier: {
      manifest: { transitions: ["verified", "verificationFailed", "effectFailed"] },
    },
    watcher: { manifest: { transitions: ["depositMissed"] } },
  },
});

// The birth step (front acta-sessiondeclared-lancamento, 2026-12-12).
// The launcher writes a session's birth before the session runs. The
// declared data, priced with the brief and copied into a sidecar file,
// is the birth's single source: the launcher reads it, writes
// `sessionDeclared` (the checkpoints reference transition, reused from
// examples/checkpoints.ts) and then `workDeclared` (the work
// declaration, added to that configuration with the launcher among its
// seats, as the operation config carries it), both under the launcher
// seat, and only then spawns the session. A refusal of either write
// aborts the birth: nothing is spawned, and the refusal is the
// outcome's reason. A sessionDeclared that landed before a refused
// workDeclared stands in the log; the outcome names the split birth.
// A launch without declared data spawns the session with nothing
// written, exactly as this flow ran before the launcher wrote births.

const WorkState = {
  type: "object",
  required: ["records"],
  additionalProperties: false,
  properties: {
    records: {
      type: "array",
      items: {
        type: "object",
        required: ["task", "worker", "class", "front", "status"],
        properties: {
          task: { type: "string" },
          worker: { type: "string" },
          class: { type: "string", enum: ["agent", "coordinator"] },
          front: { type: "string" },
          status: { type: "string", enum: ["declared"] },
        },
      },
    },
  },
};

const WorkDeclaredInput = {
  type: "object",
  required: ["task", "worker", "class", "front"],
  additionalProperties: false,
  properties: {
    task: { type: "string", minLength: 1 },
    worker: { type: "string", minLength: 1 },
    class: { type: "string", enum: ["agent", "coordinator"] },
    front: { type: "string", minLength: 1 },
  },
};

interface WorkRecord {
  task: string;
  worker: string;
  class: string;
  front: string;
  status: string;
}

export const birthConfig = defineActa({
  slices: {
    ...checkpointsConfig.slices,
    work: { schema: WorkState, initial: { records: [] } },
  },
  transitions: {
    ...checkpointsConfig.transitions,
    workDeclared: {
      slice: "work",
      seats: ["coordinator", "launcher"],
      input: WorkDeclaredInput,
      guard: (slice, payload) => {
        const task = (payload as { task: string }).task;
        return (slice as { records: WorkRecord[] }).records.some((r) => r.task === task)
          ? `task "${task}" is already declared`
          : true;
      },
      apply: (slice, payload) => {
        const { task, worker, class: workClass, front } = payload as Omit<WorkRecord, "status">;
        const records = (slice as { records: WorkRecord[] }).records;
        return { records: [...records, { task, worker, class: workClass, front, status: "declared" }] };
      },
    },
  },
  effects: checkpointsConfig.effects,
  seats: {
    ...checkpointsConfig.seats,
    launcher: {
      manifest: {
        transitions: [...(checkpointsConfig.seats.launcher?.manifest?.transitions ?? []), "workDeclared"],
      },
    },
    coordinator: { manifest: { transitions: ["workDeclared"] } },
  },
});

// The sidecar's shape: the brief's birth block, byte for byte.
export interface DeclaredData {
  session: string;
  front: string;
  band: string;
  ceiling: number;
  checkpoints: string[];
  work: { task: string; worker: string; class: string; front: string };
}

export interface BirthOutcome {
  spawned: boolean;
  written: string[];
  reason?: string;
}

// The launcher seat's write path: an Acta bound to the launcher seat,
// or an ActaClient's call, either returns the outcome as data.
export type LauncherPropose = (
  transition: string,
  payload: unknown,
) => Promise<{ ok: boolean; reason?: unknown }>;

export async function launch(options: {
  session: string;
  declaredPath?: string;
  propose: LauncherPropose;
  spawn: () => unknown;
}): Promise<BirthOutcome> {
  const { session, declaredPath, propose, spawn } = options;
  if (declaredPath === undefined) {
    await spawn();
    return { spawned: true, written: [] };
  }
  const declared = JSON.parse(readFileSync(declaredPath, "utf8")) as DeclaredData;
  if (declared.session !== session) {
    return {
      spawned: false,
      written: [],
      reason: `declared session "${declared.session}" is not the launched session "${session}"`,
    };
  }
  const written: string[] = [];
  const { front, checkpoints, band, ceiling } = declared;
  const birth = await propose("sessionDeclared", { session, front, checkpoints, band, ceiling });
  if (!birth.ok) {
    return { spawned: false, written, reason: `sessionDeclared refused: ${String(birth.reason)}` };
  }
  written.push("sessionDeclared");
  const { task, worker, class: workClass, front: workFront } = declared.work;
  const work = await propose("workDeclared", { task, worker, class: workClass, front: workFront });
  if (!work.ok) {
    return {
      spawned: false,
      written,
      reason: `workDeclared refused: ${String(work.reason)}; split birth, the sessionDeclared stands in the log`,
    };
  }
  written.push("workDeclared");
  await spawn();
  return { spawned: true, written };
}
