import { defineActa } from "../src/index.ts";

// The SPEC.md configuration sketch, made runnable: the reference
// operation's own vocabulary as the example. Two scripted callers
// commit concurrently; the log shows them serialized, each with its
// version; replay reproduces the state.

const QueueState = {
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

const PulseState = {
  type: "object",
  additionalProperties: false,
  properties: {
    stopped: { type: "boolean" },
    cause: { type: "string" },
  },
};

const DepositInput = {
  type: "object",
  required: ["front"],
  additionalProperties: false,
  properties: { front: { type: "string", minLength: 1 } },
};

const LandInput = DepositInput;

const StopInput = {
  type: "object",
  required: ["cause"],
  additionalProperties: false,
  properties: { cause: { type: "string", minLength: 1 } },
};

interface Front {
  id: string;
  state: string;
}
interface Queue {
  fronts: Front[];
}

export default defineActa({
  slices: {
    queue: { schema: QueueState, initial: { fronts: [] } },
    pulse: { schema: PulseState, initial: {} },
  },
  transitions: {
    deposit: {
      slice: "queue",
      seats: ["builder"],
      input: DepositInput,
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
    land: {
      slice: "queue",
      seats: ["coordinator"],
      input: LandInput,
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
    stop: {
      slice: "pulse",
      seats: ["watcher", "coordinator"],
      input: StopInput,
      apply: (_slice, payload) => ({ stopped: true, cause: (payload as { cause: string }).cause }),
    },
  },
  seats: {
    builder: {},
    coordinator: {},
    watcher: {},
  },
});
