import { defineActa, type EffectContext } from "../src/index.ts";

// The SPEC S3 acceptance example, as a runnable config: a deposit on
// the queue fires the verification effect exactly once per version;
// the effect's output is a transition (verify, on the checks slice);
// a forced effect failure appears in the state as a failure
// transition (effectFailed, on the alerts slice).

const FrontList = {
  type: "object",
  required: ["fronts"],
  additionalProperties: false,
  properties: {
    fronts: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "state"],
        properties: {
          id: { type: "string" },
          state: { type: "string", enum: ["deposited", "landed"] },
        },
      },
    },
  },
};

const ChecksState = {
  type: "object",
  required: ["verified"],
  additionalProperties: false,
  properties: { verified: { type: "array", items: { type: "string" } } },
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

const FrontInput = {
  type: "object",
  required: ["front"],
  additionalProperties: false,
  properties: { front: { type: "string", minLength: 1 } },
};

const FailureInput = {
  type: "object",
  required: ["effect", "version", "error"],
  additionalProperties: false,
  properties: {
    effect: { type: "string" },
    version: { type: "integer" },
    error: { type: "string" },
  },
};

interface Queue {
  fronts: { id: string; state: string }[];
}

async function verifyDeposit(ctx: EffectContext): Promise<void> {
  const front = (ctx.record.payload as { front: string }).front;
  if (front === "boom") throw new Error("verification exploded, on purpose");
  const outcome = await ctx.emit("verify", { front });
  if (!outcome.ok) throw new Error(`verify refused: ${outcome.reason ?? "unknown"}`);
}

export default defineActa({
  slices: {
    queue: { schema: FrontList, initial: { fronts: [] } },
    checks: { schema: ChecksState, initial: { verified: [] } },
    alerts: { schema: AlertsState, initial: { failures: [] } },
  },
  transitions: {
    deposit: {
      slice: "queue",
      seats: ["builder"],
      input: FrontInput,
      guard: (slice, payload) => {
        const queue = slice as Queue;
        const front = (payload as { front: string }).front;
        return queue.fronts.some((f) => f.id === front)
          ? `front "${front}" is already deposited`
          : true;
      },
      apply: (slice, payload) => {
        const queue = slice as Queue;
        const front = (payload as { front: string }).front;
        return { fronts: [...queue.fronts, { id: front, state: "deposited" }] };
      },
    },
    verify: {
      slice: "checks",
      seats: ["verifier"],
      input: FrontInput,
      apply: (slice, payload) => {
        const checks = slice as { verified: string[] };
        const front = (payload as { front: string }).front;
        return { verified: [...checks.verified, front] };
      },
    },
    land: {
      slice: "queue",
      seats: ["coordinator"],
      input: FrontInput,
      guard: (slice, payload) => {
        const queue = slice as Queue;
        const front = (payload as { front: string }).front;
        const found = queue.fronts.find((f) => f.id === front);
        if (!found) return `front "${front}" was never deposited`;
        if (found.state === "landed") return `front "${front}" is already landed`;
        return true;
      },
      apply: (slice, payload) => {
        const queue = slice as Queue;
        const front = (payload as { front: string }).front;
        return {
          fronts: queue.fronts.map((f) => (f.id === front ? { ...f, state: "landed" } : f)),
        };
      },
    },
    effectFailed: {
      slice: "alerts",
      seats: ["verifier"],
      input: FailureInput,
      apply: (slice, payload) => {
        const alerts = slice as { failures: unknown[] };
        return { failures: [...alerts.failures, payload] };
      },
    },
  },
  effects: [
    {
      name: "verify-deposit",
      reads: "queue",
      after: ["deposit"],
      seat: "verifier",
      failureTransition: "effectFailed",
      run: verifyDeposit,
    },
  ],
  seats: {
    builder: {},
    verifier: {},
    coordinator: {},
  },
});
