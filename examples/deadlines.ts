import { defineActa, type ActaConfig } from "../src/index.ts";

// The S4 sketch made runnable: seats with manifests and tokens, and a
// deposit deadline. The builder seat is narrowed by its manifest to
// the deposit alone and must present its token; the coordinator seat
// is unrestricted. A deadline registered for a front's deposit writes
// the depositMissed transition by itself when the due time passes
// without the deposit, which is the house watchdog doctrine with the
// clock replaced by a state transition.
const config: ActaConfig = defineActa({
  slices: {
    queue: {
      schema: {
        type: "object",
        properties: { fronts: { type: "array", items: { type: "string" } } },
        required: ["fronts"],
      },
      initial: { fronts: [] },
    },
    alerts: {
      schema: {
        type: "object",
        properties: { missed: { type: "array", items: { type: "string" } } },
        required: ["missed"],
      },
      initial: { missed: [] },
    },
  },
  transitions: {
    deposit: {
      slice: "queue",
      seats: ["builder", "coordinator"],
      input: {
        type: "object",
        properties: { front: { type: "string" } },
        required: ["front"],
      },
      apply: (slice, payload) => {
        const queue = slice as { fronts: string[] };
        const { front } = payload as { front: string };
        return { fronts: [...queue.fronts, front] };
      },
    },
    land: {
      slice: "queue",
      // The transition itself allows both seats; what keeps the
      // builder from landing a front is its own manifest, which is
      // the point of a manifest: the seat's declared scope narrows
      // what the transition would otherwise permit.
      seats: ["builder", "coordinator"],
      input: {
        type: "object",
        properties: { front: { type: "string" } },
        required: ["front"],
      },
      apply: (slice, payload) => {
        const queue = slice as { fronts: string[] };
        const { front } = payload as { front: string };
        return { fronts: queue.fronts.filter((f) => f !== front) };
      },
    },
    depositMissed: {
      slice: "alerts",
      seats: ["coordinator"],
      input: {
        type: "object",
        properties: { deadline: { type: "string" } },
        required: ["deadline"],
      },
      apply: (slice, payload) => {
        const alerts = slice as { missed: string[] };
        const { deadline } = payload as { deadline: string };
        return { missed: [...alerts.missed, deadline] };
      },
    },
  },
  seats: {
    builder: { token: "builder-token", manifest: { transitions: ["deposit"] } },
    coordinator: {},
  },
});

export default config;
