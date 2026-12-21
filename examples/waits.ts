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
// A wait may also carry the fields the owner's page needs to
// tell the truth about it: a human title, the owner, ownerAction
// (the act only the owner can do), unlocks, ifItStands,
// readiness (ready, house-first or gated), and probeAt plus
// probe, when and with what the house reads the condition again.
// All of them stay optional in this generic schema. ownerAction
// is the one that matters most: the decisions page shows a wait
// in the owner's name exactly when the data carries ownerAction,
// never by learning a list of kind names, because the kind
// vocabulary belongs to whoever embeds Acta and the page is
// free of configuration by design. Whoever owns a kind that
// means "the owner's act" should make their own guard refuse
// that kind without these fields, since a wait in the owner's
// name that cannot name the act is the original defect being
// born again. No secret value ever belongs in any of these
// fields; they name acts and probes, never credentials.
//
// The fold is `waits: { open, resolved }`. Each open entry carries
// the declared facts plus declaredSeq and declaredAt, copied from
// the record's own stamp (the third argument of apply), so a wait
// declared without a `since` still has an age basis the log proves:
// the instant its declaration committed. Each resolved entry
// carries the resolution with resolvedSeq and resolvedAt.

export const WAIT_KINDS = ["portao-externo", "gargalo-george", "gargalo-deco", "ambiente"] as const;

export const WAIT_READINESS = ["ready", "house-first", "gated"] as const;

export interface OpenWait {
  wait: string;
  kind: string;
  unlock: string;
  since?: string;
  expiresAt?: string;
  detail?: string;
  title?: string;
  owner?: string;
  ownerAction?: string;
  unlocks?: string;
  ifItStands?: string;
  readiness?: string;
  probeAt?: string;
  probe?: string;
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
          title: { type: "string" },
          owner: { type: "string" },
          ownerAction: { type: "string" },
          unlocks: { type: "string" },
          ifItStands: { type: "string" },
          readiness: { type: "string", enum: [...WAIT_READINESS] },
          probeAt: { type: "string" },
          probe: { type: "string" },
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
    title: { type: "string" },
    owner: { type: "string" },
    ownerAction: { type: "string" },
    unlocks: { type: "string" },
    ifItStands: { type: "string" },
    readiness: { type: "string", enum: [...WAIT_READINESS] },
    probeAt: { type: "string", minLength: 1 },
    probe: { type: "string" },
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
    ...(p.title !== undefined ? { title: p.title } : {}),
    ...(p.owner !== undefined ? { owner: p.owner } : {}),
    ...(p.ownerAction !== undefined ? { ownerAction: p.ownerAction } : {}),
    ...(p.unlocks !== undefined ? { unlocks: p.unlocks } : {}),
    ...(p.ifItStands !== undefined ? { ifItStands: p.ifItStands } : {}),
    ...(p.readiness !== undefined ? { readiness: p.readiness } : {}),
    ...(p.probeAt !== undefined ? { probeAt: p.probeAt } : {}),
    ...(p.probe !== undefined ? { probe: p.probe } : {}),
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
