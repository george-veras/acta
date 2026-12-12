import { defineActa, type ApplyMeta } from "../src/index.ts";

// The operation's waits as state: external gates and human
// bottlenecks, born, standing and resolved in the same log as
// everything else, instead of living as records in a side file.
//
// A wait is born with `waitDeclared` (seat `coordinator`): its id,
// its kind, the act that unlocks it, and, when the facts carry
// them, the instant it has stood since and the instant it expires.
// The kinds are a closed set: portao-externo (a gate outside the
// operation, an app review or a vendor), gargalo-george and
// gargalo-deco (a human bottleneck, named by whose act clears it),
// and ambiente (the environment, a machine or a network). The guard
// refuses an unknown kind, a missing or empty unlock, and a second
// declaration while the same wait id is still open.
//
// A wait ends with `waitResolved` (seat `coordinator`): the wait id
// and the resolution, the fact that cleared it. The guard refuses a
// wait never declared and a wait already resolved. A resolved id
// may be declared again later: a new wait under an old name is a
// new fact, so only an OPEN duplicate is refused.
//
// The fold is `waits: { open, resolved }`. Each open entry carries
// the declared facts plus declaredSeq and declaredAt, copied from
// the record's own stamp (the third argument of apply), so a wait
// declared without a `since` still has an age basis the log proves:
// the instant its declaration committed. Each resolved entry
// carries the resolution with resolvedSeq and resolvedAt.

export const WAIT_KINDS = ["portao-externo", "gargalo-george", "gargalo-deco", "ambiente"] as const;

export interface OpenWait {
  wait: string;
  kind: string;
  unlock: string;
  since?: string;
  expiresAt?: string;
  detail?: string;
  declaredSeq: number;
  declaredAt: string;
}

export interface ResolvedWait {
  wait: string;
  resolution: string;
  resolvedSeq: number;
  resolvedAt: string;
}

export interface Waits {
  open: OpenWait[];
  resolved: ResolvedWait[];
}

const WaitsState = {
  type: "object",
  required: ["open", "resolved"],
  additionalProperties: false,
  properties: {
    open: {
      type: "array",
      items: {
        type: "object",
        required: ["wait", "kind", "unlock"],
        additionalProperties: false,
        properties: {
          wait: { type: "string" },
          kind: { type: "string", enum: [...WAIT_KINDS] },
          unlock: { type: "string" },
          since: { type: "string" },
          expiresAt: { type: "string" },
          detail: { type: "string" },
          declaredSeq: { type: "integer" },
          declaredAt: { type: "string" },
        },
      },
    },
    resolved: {
      type: "array",
      items: {
        type: "object",
        required: ["wait", "resolution"],
        additionalProperties: false,
        properties: {
          wait: { type: "string" },
          resolution: { type: "string" },
          resolvedSeq: { type: "integer" },
          resolvedAt: { type: "string" },
        },
      },
    },
  },
};

// kind and unlock are checked by the guard, not the input schema,
// so their refusals carry the domain reason rather than a schema
// path.
const WaitDeclaredInput = {
  type: "object",
  required: ["wait", "kind"],
  additionalProperties: false,
  properties: {
    wait: { type: "string", minLength: 1 },
    kind: { type: "string" },
    unlock: { type: "string" },
    since: { type: "string", minLength: 1 },
    expiresAt: { type: "string", minLength: 1 },
    detail: { type: "string" },
  },
};

const WaitResolvedInput = {
  type: "object",
  required: ["wait", "resolution"],
  additionalProperties: false,
  properties: {
    wait: { type: "string", minLength: 1 },
    resolution: { type: "string", minLength: 1 },
  },
};

export function openWait(slice: unknown, wait: string): OpenWait | undefined {
  return (slice as Waits).open.find((w) => w.wait === wait);
}

export function guardWaitDeclared(slice: unknown, payload: unknown): true | string {
  const { wait, kind, unlock } = payload as { wait: string; kind: string; unlock?: string };
  if (openWait(slice, wait)) return `wait "${wait}" is already open`;
  if (!(WAIT_KINDS as readonly string[]).includes(kind)) {
    return `unknown wait kind "${kind}" (kinds: ${WAIT_KINDS.join(", ")})`;
  }
  if (typeof unlock !== "string" || unlock.trim() === "") {
    return `wait "${wait}" names no unlock`;
  }
  return true;
}

export function applyWaitDeclared(slice: unknown, payload: unknown, meta: ApplyMeta): Waits {
  const waits = slice as Waits;
  const p = payload as Omit<OpenWait, "declaredSeq" | "declaredAt">;
  const entry: OpenWait = {
    wait: p.wait,
    kind: p.kind,
    unlock: p.unlock,
    ...(p.since !== undefined ? { since: p.since } : {}),
    ...(p.expiresAt !== undefined ? { expiresAt: p.expiresAt } : {}),
    ...(p.detail !== undefined ? { detail: p.detail } : {}),
    declaredSeq: meta.seq,
    declaredAt: meta.at,
  };
  return { ...waits, open: [...waits.open, entry] };
}

export function guardWaitResolved(slice: unknown, payload: unknown): true | string {
  const { wait } = payload as { wait: string };
  if (openWait(slice, wait)) return true;
  return (slice as Waits).resolved.some((w) => w.wait === wait)
    ? `wait "${wait}" is already resolved`
    : `wait "${wait}" was never declared`;
}

export function applyWaitResolved(slice: unknown, payload: unknown, meta: ApplyMeta): Waits {
  const waits = slice as Waits;
  const { wait, resolution } = payload as { wait: string; resolution: string };
  return {
    open: waits.open.filter((w) => w.wait !== wait),
    resolved: [
      ...waits.resolved,
      { wait, resolution, resolvedSeq: meta.seq, resolvedAt: meta.at },
    ],
  };
}

export default defineActa({
  slices: {
    waits: { schema: WaitsState, initial: { open: [], resolved: [] } },
  },
  transitions: {
    waitDeclared: {
      slice: "waits",
      seats: ["coordinator"],
      input: WaitDeclaredInput,
      guard: guardWaitDeclared,
      apply: applyWaitDeclared,
    },
    waitResolved: {
      slice: "waits",
      seats: ["coordinator"],
      input: WaitResolvedInput,
      guard: guardWaitResolved,
      apply: applyWaitResolved,
    },
  },
  seats: {
    coordinator: { manifest: { transitions: ["waitDeclared", "waitResolved"] } },
  },
});
