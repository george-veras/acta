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
// ambiente (the environment, a machine or a network), and
// estacionada-por-decisao-do-george (parked by the owner's own
// decision, since 2026-12-20). The parked kind exists because the
// live operation held exactly that wait for weeks, a device proof
// the owner postponed indefinitely with no card and no nudge
// allowed by its own source, and the closed set forced a choice
// between leaving it out of the log and declaring it as a
// bottleneck. The second option would have erased the one fact
// that protects the owner from being poked, so the vocabulary
// learned the truth instead. A parked wait carries no ownerAction,
// which is why the owner's page shows no card for it, and its
// expiresAt is an internal rereading date, never a due date. The guard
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

export const WAIT_KINDS = [
  "portao-externo",
  "gargalo-george",
  "gargalo-deco",
  "ambiente",
  "estacionada-por-decisao-do-george",
] as const;

export const WAIT_READINESS = ["ready", "house-first", "gated"] as const;


// Gates, owners and evaluable conditions (2026-12-21, the closures
// and gates front). A wait used to carry one kind and one unlock
// sentence, and the sentence was where the truth went to hide: a
// wait whose landing had already entered the log stood escalated
// for hours because no effect could read prose, and four waits
// wore the owner's seal while only two of them were his to clear.
// A gate is the unit that tells the truth instead. Every gate has
// an id, an owner, and a condition, and the condition comes in
// exactly two shapes:
//
//   - log-fact: a transition name plus a match, a flat record of
//     fields (front, task, wait, and whatever else the fact
//     carries) that a committed record must carry with equal
//     values. This is data a fold can evaluate the instant the
//     fact enters the log, and it carries front and task in
//     fields, so a later readiness front can consume it without
//     redesigning the wait. A condition only a human can
//     interpret is the old prose with a type on it, and the guard
//     refuses it by refusing an empty match.
//   - external: a named fact outside the log (a store review, a
//     partner's answer). The log cannot see it, so the gate
//     carries its owner, its name, and the expected mechanism
//     that re-reads it, and opening it stays the act of whoever
//     read the proof (waitGateOpened), never a guess by the fold.
//
// The fold, not an effect, opens log-fact gates. evaluateWaits is
// pure over (waits, fact), and the closures configuration calls
// it inside the apply of every transition that writes a fact, so
// the landing and the wait it clears commit in the same record
// and replay reproduces both forever. An effect would write a
// second record that a crash could lose and a replay could not
// invent, and the wait would stand open in exactly the window
// this design exists to close. When the last gate opens the wait
// resolves in that same apply; when only some open, gateStanding
// demotes it in fields: how many opened, of how many, which gates
// remain, and whose they are. The same fact never counts twice,
// because an opened gate is no longer a candidate.
//
// An expected mechanism is a reference, never a schedule. Acta
// does not become a scheduler: the wait names the mechanism, the
// next run it expects, and the instant that expectation was read
// from its source, and the reading confronts the reference with
// an observed list the embedder injects. Rescheduled, disabled,
// missing, a stale reading and a reading from the future all
// come back as named mismatches in fields. An expected hour with
// no fresh confrontation behind it never wears the face of proof.

export interface ExpectedMechanism {
  name: string;
  nextRunAt: string;
  readAt: string;
  source?: string;
}

export interface GateCondition {
  kind: "log-fact" | "external";
  // log-fact only: the transition, and the fields its record must
  // carry. front and task live here, in fields, on purpose.
  transition?: string;
  match?: Record<string, string>;
  // external only: the name of the fact outside the log.
  name?: string;
}

export interface GateOpening {
  seq: number;
  at: string;
  transition: string;
  // External openings name who read the proof, and the proof.
  openedBy?: string;
  proof?: string;
}

export interface WaitGate {
  id: string;
  owner: string;
  condition: GateCondition;
  expectedMechanism?: ExpectedMechanism;
  opened?: GateOpening;
}

export interface GateStanding {
  opened: number;
  total: number;
  remaining: string[];
  remainingOwners: string[];
}

// One committed fact, as the fold hands it to evaluateWaits: the
// transition, the record's own stamp, and the flat string fields
// a match can name.
export interface LogFact {
  transition: string;
  seq: number;
  at: string;
  fields: Record<string, string>;
}

// An instant without a zone is not an instant. "2026-12-20T08:15:30"
// reads differently in every timezone a reader stands in, so the
// guard refuses it at write time instead of letting two readings
// disagree later.
export function zonedInstant(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
}

export function gateStandingOf(gates: WaitGate[]): GateStanding {
  const remaining = gates.filter((g) => !g.opened);
  return {
    opened: gates.length - remaining.length,
    total: gates.length,
    remaining: remaining.map((g) => g.id),
    remainingOwners: [...new Set(remaining.map((g) => g.owner))],
  };
}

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
  front?: string;
  task?: string;
  // The task whose remainder this wait is, when a partial closure
  // created it in the same act. The link runs both ways: the task
  // names the wait, the wait names the task.
  remainderOf?: string;
  gates?: WaitGate[];
  gateStanding?: GateStanding;
  expectedMechanism?: ExpectedMechanism;
  declaredSeq: number;
  declaredAt: string;
}

export interface ResolvedWait {
  wait: string;
  resolution: string;
  resolvedSeq: number;
  resolvedAt: string;
  resolvedBy?: "act" | "gates";
  front?: string;
  task?: string;
  remainderOf?: string;
  gates?: WaitGate[];
}

export interface Waits {
  open: OpenWait[];
  resolved: ResolvedWait[];
}


const ExpectedMechanismSchema = {
  type: "object",
  required: ["name", "nextRunAt", "readAt"],
  additionalProperties: false,
  properties: {
    name: { type: "string", minLength: 1 },
    nextRunAt: { type: "string", minLength: 1 },
    readAt: { type: "string", minLength: 1 },
    source: { type: "string" },
  },
};

export const GateSchema = {
  type: "object",
  required: ["id", "owner", "condition"],
  additionalProperties: false,
  properties: {
    id: { type: "string", minLength: 1 },
    owner: { type: "string", minLength: 1 },
    condition: {
      type: "object",
      required: ["kind"],
      additionalProperties: false,
      properties: {
        kind: { type: "string", enum: ["log-fact", "external"] },
        transition: { type: "string", minLength: 1 },
        match: { type: "object" },
        name: { type: "string", minLength: 1 },
      },
    },
    expectedMechanism: ExpectedMechanismSchema,
    opened: {
      type: "object",
      required: ["seq", "at", "transition"],
      additionalProperties: false,
      properties: {
        seq: { type: "number" },
        at: { type: "string" },
        transition: { type: "string" },
        openedBy: { type: "string" },
        proof: { type: "string" },
      },
    },
  },
};

const GateStandingSchema = {
  type: "object",
  required: ["opened", "total", "remaining", "remainingOwners"],
  additionalProperties: false,
  properties: {
    opened: { type: "number" },
    total: { type: "number" },
    remaining: { type: "array", items: { type: "string" } },
    remainingOwners: { type: "array", items: { type: "string" } },
  },
};

export const WaitsState = {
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
          front: { type: "string" },
          task: { type: "string" },
          remainderOf: { type: "string" },
          gates: { type: "array", items: GateSchema },
          gateStanding: GateStandingSchema,
          expectedMechanism: ExpectedMechanismSchema,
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
          resolvedBy: { type: "string", enum: ["act", "gates"] },
          front: { type: "string" },
          task: { type: "string" },
          remainderOf: { type: "string" },
          gates: { type: "array", items: GateSchema },
        },
      },
    },
  },
};

// kind and unlock are checked by the guard, not the input schema,
// so their refusals carry the domain reason rather than a schema
// path.
export const WaitDeclaredInput = {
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
    front: { type: "string", minLength: 1 },
    task: { type: "string", minLength: 1 },
    remainderOf: { type: "string", minLength: 1 },
    gates: { type: "array", items: GateSchema },
    expectedMechanism: ExpectedMechanismSchema,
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

function mechanismProblem(where: string, m?: ExpectedMechanism): string | null {
  if (!m) return null;
  if (!zonedInstant(m.nextRunAt)) return `${where} expects mechanism "${m.name}" at "${m.nextRunAt}", which is not an instant with a zone`;
  if (!zonedInstant(m.readAt)) return `${where} read mechanism "${m.name}" at "${m.readAt}", which is not an instant with a zone`;
  return null;
}

export function gatesProblem(wait: string, gates?: WaitGate[]): string | null {
  if (gates === undefined) return null;
  if (!Array.isArray(gates) || gates.length === 0) {
    return `wait "${wait}" carries an empty gates list; a wait with no gates omits the field, because an empty list would read as every gate already open`;
  }
  const seen = new Set<string>();
  const seenConditions = new Map<string, string>();
  for (const g of gates) {
    if (seen.has(g.id)) return `wait "${wait}" declares gate "${g.id}" twice; a repeated gate would count one fact as two openings`;
    seen.add(g.id);
    // The same condition under a second id is the same defect
    // with a new name (fix G-C, staging of 2026-12-22): two
    // log-fact gates with the same transition and the same match
    // open on the same single fact, so the gate count stops
    // corresponding to distinct facts and "last of five" can be
    // one fact counted twice. The condition is compared in
    // canonical form, match keys sorted, so field order in the
    // declaration does not hide a duplicate.
    if (g.condition?.kind === "log-fact") {
      const match = g.condition.match ?? {};
      const canonical = `${g.condition.transition ?? ""}|${JSON.stringify(Object.keys(match).sort().map((k) => [k, match[k]]))}`;
      const first = seenConditions.get(canonical);
      if (first) {
        return `wait "${wait}" declares gates "${first}" and "${g.id}" with the same log-fact condition (transition "${g.condition.transition}", match ${JSON.stringify(match)}); one fact would count as two openings, so the duplicate condition is refused under any id`;
      }
      seenConditions.set(canonical, g.id);
    }
    if (!g.owner?.trim()) return `gate "${g.id}" of wait "${wait}" names no owner`;
    if (g.opened) return `gate "${g.id}" of wait "${wait}" is declared already opened; an opening is a fact in the log, never a claim in the declaration`;
    const c = g.condition;
    if (c?.kind === "log-fact") {
      if (!c.transition?.trim()) return `gate "${g.id}" of wait "${wait}" waits on a log fact and names no transition`;
      const match = c.match ?? {};
      const keys = Object.keys(match);
      if (keys.length === 0) {
        return `gate "${g.id}" of wait "${wait}" carries an empty match; a condition only a human can interpret is prose with a type on it, so the match must name fields such as front or task`;
      }
      for (const k of keys) {
        if (typeof match[k] !== "string" || match[k].trim() === "") return `gate "${g.id}" of wait "${wait}" matches ${k} against ${JSON.stringify(match[k])}, which is not a nonempty string field`;
      }
      if (c.name) return `gate "${g.id}" of wait "${wait}" is a log-fact gate and still names an external fact; the two shapes do not mix`;
    } else if (c?.kind === "external") {
      if (!c.name?.trim()) return `gate "${g.id}" of wait "${wait}" waits on the outside world and names no fact`;
      if (!g.expectedMechanism) {
        return `gate "${g.id}" of wait "${wait}" is external and names no expected mechanism; nobody would ever re-read "${c.name}", so the wait would stand on somebody remembering`;
      }
      if (c.transition || c.match) return `gate "${g.id}" of wait "${wait}" is external and still carries a log match; the two shapes do not mix`;
    } else {
      return `gate "${g.id}" of wait "${wait}" carries a condition of unknown kind "${String(c?.kind)}"`;
    }
    const m = mechanismProblem(`gate "${g.id}" of wait "${wait}"`, g.expectedMechanism);
    if (m) return m;
  }
  return null;
}

export function guardWaitDeclared(slice: unknown, payload: unknown): true | string {
  const p = payload as { wait: string; kind: string; unlock?: string; since?: string; gates?: WaitGate[]; expectedMechanism?: ExpectedMechanism; ownerAction?: string };
  const { wait, kind, unlock } = p;
  if (openWait(slice, wait)) return `wait "${wait}" is already open`;
  if (!(WAIT_KINDS as readonly string[]).includes(kind)) {
    return `unknown wait kind "${kind}" (kinds: ${WAIT_KINDS.join(", ")})`;
  }
  if (typeof unlock !== "string" || unlock.trim() === "") {
    return `wait "${wait}" names no unlock`;
  }
  if (p.since !== undefined && !zonedInstant(p.since)) {
    return `wait "${wait}" has stood since "${p.since}", which is not an instant with a zone; the age of the fact cannot be read from it`;
  }
  if (kind === "estacionada-por-decisao-do-george" && p.ownerAction) {
    return `wait "${wait}" is parked by the owner's own decision and still carries an ownerAction; a parked wait must not poke the owner who parked it`;
  }
  const g = gatesProblem(wait, p.gates);
  if (g) return g;
  const m = mechanismProblem(`wait "${wait}"`, p.expectedMechanism);
  if (m) return m;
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
    ...(p.front !== undefined ? { front: p.front } : {}),
    ...(p.task !== undefined ? { task: p.task } : {}),
    ...(p.remainderOf !== undefined ? { remainderOf: p.remainderOf } : {}),
    ...(p.gates !== undefined ? { gates: p.gates, gateStanding: gateStandingOf(p.gates) } : {}),
    ...(p.expectedMechanism !== undefined ? { expectedMechanism: p.expectedMechanism } : {}),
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
  const found = waits.open.find((w) => w.wait === wait);
  return {
    open: waits.open.filter((w) => w.wait !== wait),
    resolved: [
      ...waits.resolved,
      {
        wait,
        resolution,
        resolvedSeq: meta.seq,
        resolvedAt: meta.at,
        ...(found?.front ? { front: found.front } : {}),
        ...(found?.task ? { task: found.task } : {}),
        ...(found?.remainderOf ? { remainderOf: found.remainderOf } : {}),
        ...(found?.gates ? { gates: found.gates } : {}),
      },
    ],
  };
}

// The fold opening gates. One fact in, the waits it clears out:
// every open wait whose unopened log-fact gate matches the fact
// gains the opening, a wait whose gates are now all open resolves
// in this same apply, and a wait with gates still standing is
// demoted in fields instead of standing escalated as if nothing
// had happened. Idempotent by construction: an opened gate is no
// longer a candidate, so the same fact folded twice opens nothing
// the second time.
export function evaluateWaits(waits: Waits, fact: LogFact): Waits {
  let open = waits.open;
  let resolved = waits.resolved;
  let changed = false;
  for (const w of waits.open) {
    if (!w.gates) continue;
    const gates = w.gates.map((g) => {
      if (g.opened || g.condition.kind !== "log-fact") return g;
      if (g.condition.transition !== fact.transition) return g;
      const match = g.condition.match ?? {};
      if (!Object.entries(match).every(([k, v]) => fact.fields[k] === v)) return g;
      return { ...g, opened: { seq: fact.seq, at: fact.at, transition: fact.transition } };
    });
    if (gates.every((g, i) => g === w.gates![i])) continue;
    changed = true;
    const standing = gateStandingOf(gates);
    if (standing.remaining.length === 0) {
      open = open.filter((x) => x.wait !== w.wait);
      resolved = [
        ...resolved,
        {
          wait: w.wait,
          resolution: `every gate opened; the last was ${fact.transition} at seq ${fact.seq}`,
          resolvedSeq: fact.seq,
          resolvedAt: fact.at,
          resolvedBy: "gates" as const,
          ...(w.front ? { front: w.front } : {}),
          ...(w.task ? { task: w.task } : {}),
          ...(w.remainderOf ? { remainderOf: w.remainderOf } : {}),
          gates,
        },
      ];
    } else {
      open = open.map((x) => (x.wait === w.wait ? { ...x, gates, gateStanding: standing } : x));
    }
  }
  return changed ? { open, resolved } : waits;
}

// An external gate opens by the act of whoever read the proof,
// and by nothing else. A log-fact gate refuses this transition:
// its fact either enters the log or it does not, and a sentence
// saying it happened is the prose this design retired.
export const WaitGateOpenedInput = {
  type: "object",
  required: ["wait", "gate", "openedBy", "proof"],
  additionalProperties: false,
  properties: {
    wait: { type: "string", minLength: 1 },
    gate: { type: "string", minLength: 1 },
    openedBy: { type: "string", minLength: 1 },
    proof: { type: "string", minLength: 1 },
  },
};

export function guardWaitGateOpened(slice: unknown, payload: unknown): true | string {
  const p = payload as { wait: string; gate: string; openedBy: string; proof: string };
  const w = openWait(slice, p.wait);
  if (!w) return `wait "${p.wait}" is not open`;
  const g = w.gates?.find((x) => x.id === p.gate);
  if (!g) return `wait "${p.wait}" carries no gate "${p.gate}"`;
  if (g.opened) return `gate "${p.gate}" of wait "${p.wait}" already opened at seq ${g.opened.seq}`;
  if (g.condition.kind !== "external") {
    return `gate "${p.gate}" of wait "${p.wait}" waits on ${g.condition.transition} in the log; that fact opens it or nothing does, and a sentence is not the fact`;
  }
  if (!p.proof?.trim()) return `gate "${p.gate}" of wait "${p.wait}" names no proof`;
  return true;
}

export function applyWaitGateOpened(slice: unknown, payload: unknown, meta: ApplyMeta): Waits {
  const waits = slice as Waits;
  const p = payload as { wait: string; gate: string; openedBy: string; proof: string };
  const w = waits.open.find((x) => x.wait === p.wait)!;
  const gates = w.gates!.map((g) =>
    g.id === p.gate
      ? { ...g, opened: { seq: meta.seq, at: meta.at, transition: "waitGateOpened", openedBy: p.openedBy, proof: p.proof } }
      : g,
  );
  const standing = gateStandingOf(gates);
  if (standing.remaining.length === 0) {
    return {
      open: waits.open.filter((x) => x.wait !== p.wait),
      resolved: [
        ...waits.resolved,
        {
          wait: w.wait,
          resolution: `every gate opened; the last was external gate "${p.gate}", read by ${p.openedBy}`,
          resolvedSeq: meta.seq,
          resolvedAt: meta.at,
          resolvedBy: "gates" as const,
          ...(w.front ? { front: w.front } : {}),
          ...(w.task ? { task: w.task } : {}),
          ...(w.remainderOf ? { remainderOf: w.remainderOf } : {}),
          gates,
        },
      ],
    };
  }
  return {
    ...waits,
    open: waits.open.map((x) => (x.wait === p.wait ? { ...x, gates, gateStanding: standing } : x)),
  };
}

// The expected mechanism, confronted. The embedder injects the
// observed list (its scheduler, read its own way) and the reading
// says, in fields, whether the expectation still holds. Acta
// never schedules anything and never treats the reference as a
// second source of truth: a mismatch names itself, and only a
// fresh reading that matches the observed list reads as expected.
export interface ObservedMechanism {
  name: string;
  nextRunAt?: string;
  enabled?: boolean;
}

export type MechanismStatus =
  | "as-expected"
  | "rescheduled"
  | "disabled"
  | "missing"
  | "stale-reading"
  | "future-reading"
  | "unreadable-instant";

export interface MechanismReading {
  name: string;
  status: MechanismStatus;
  expectedNextRunAt: string;
  readAt: string;
  observedNextRunAt?: string;
  detail: string;
}

export function readExpectedMechanism(
  expected: ExpectedMechanism,
  observed: ObservedMechanism[],
  options: { now: string; staleAfterMs?: number },
): MechanismReading {
  const base = { name: expected.name, expectedNextRunAt: expected.nextRunAt, readAt: expected.readAt };
  if (!zonedInstant(expected.nextRunAt) || !zonedInstant(expected.readAt) || !zonedInstant(options.now)) {
    return { ...base, status: "unreadable-instant", detail: `mechanism "${expected.name}" carries an instant without a zone, so no hour can be read from it` };
  }
  const now = Date.parse(options.now);
  const readAt = Date.parse(expected.readAt);
  if (readAt > now) {
    return { ...base, status: "future-reading", detail: `mechanism "${expected.name}" was read at ${expected.readAt}, after the reading instant ${options.now}; a source from the future proves nothing` };
  }
  const staleAfterMs = options.staleAfterMs ?? 24 * 60 * 60 * 1000;
  if (now - readAt > staleAfterMs) {
    return { ...base, status: "stale-reading", detail: `mechanism "${expected.name}" was last read at ${expected.readAt}, past the freshness the reader asked for; the expected hour ${expected.nextRunAt} is a memory, not a reading` };
  }
  const found = observed.find((o) => o.name === expected.name);
  if (!found) {
    return { ...base, status: "missing", detail: `mechanism "${expected.name}" is not in the observed list; the wait expects a run nobody has scheduled` };
  }
  // The observed hour is judged by the same zoned-instant rule
  // as the expected one (fix D-D, staging of 2026-12-22). It used
  // to enter a bare Date.parse, so an hour without a zone read in
  // the reader's own timezone and could come out "as-expected":
  // an unreadable hour wearing the face of proof, or named
  // "rescheduled" when it was never readable at all.
  if (found.nextRunAt !== undefined && !zonedInstant(found.nextRunAt)) {
    return { ...base, status: "unreadable-instant", observedNextRunAt: found.nextRunAt, detail: `mechanism "${expected.name}" was observed next running at "${found.nextRunAt}", which is not an instant with a zone, so no hour can be read from it` };
  }
  if (found.enabled === false) {
    return { ...base, status: "disabled", ...(found.nextRunAt ? { observedNextRunAt: found.nextRunAt } : {}), detail: `mechanism "${expected.name}" stands disabled; the expected run at ${expected.nextRunAt} will not happen` };
  }
  if (!found.nextRunAt || Date.parse(found.nextRunAt) !== Date.parse(expected.nextRunAt)) {
    return { ...base, status: "rescheduled", ...(found.nextRunAt ? { observedNextRunAt: found.nextRunAt } : {}), detail: `mechanism "${expected.name}" next runs at ${found.nextRunAt ?? "no named instant"}, not at the expected ${expected.nextRunAt}` };
  }
  return { ...base, status: "as-expected", observedNextRunAt: found.nextRunAt, detail: `mechanism "${expected.name}" next runs at ${found.nextRunAt}, as read at ${expected.readAt}` };
}

// The reading a shell consumes. It answers the two questions the
// old seal could not: am I the only one who can clear this, or am
// I the last of five? And it charges an owner only for gates that
// are still standing and still theirs, so a header count never
// bills the owner for somebody else's gate. Ages keep the fact
// and the record apart: a wait declared today about a fact from
// last week is a week old as a fact and a day old as a record, and
// a shell that merges the two lies in one direction or the other.
export interface WaitReading {
  wait: string;
  kind: string;
  front?: string;
  task?: string;
  remainderOf?: string;
  owner?: string;
  gateStanding?: GateStanding;
  remainingGates: { id: string; owner: string; condition: GateCondition }[];
  // Relative to the owner the reader asked about.
  ownerStanding: "sole-gate-owner" | "last-of-many" | "one-of-many" | "not-a-gate-owner" | "no-gates";
  chargedToOwner: boolean;
  factAgeMs: number;
  recordAgeMs: number;
  since?: string;
  declaredAt: string;
  mechanisms: MechanismReading[];
}

export function readWaits(
  waits: Waits,
  options: { now: string; owner?: string; observedMechanisms?: ObservedMechanism[]; staleAfterMs?: number },
): { rows: WaitReading[]; chargedToOwner: string[]; ownerCount: number } {
  const now = Date.parse(options.now);
  const rows = waits.open.map((w): WaitReading => {
    const remaining = (w.gates ?? []).filter((g) => !g.opened);
    const mine = options.owner ? remaining.filter((g) => g.owner === options.owner) : [];
    const ownerStanding: WaitReading["ownerStanding"] = !w.gates
      ? "no-gates"
      : mine.length === 0
        ? "not-a-gate-owner"
        : remaining.length === mine.length && w.gates.length === remaining.length
          ? "sole-gate-owner"
          : remaining.length === mine.length
            ? "last-of-many"
            : "one-of-many";
    const mechanisms: MechanismReading[] = [];
    if (options.observedMechanisms) {
      const expected = [
        ...(w.expectedMechanism ? [w.expectedMechanism] : []),
        ...remaining.flatMap((g) => (g.expectedMechanism ? [g.expectedMechanism] : [])),
      ];
      for (const m of expected) {
        mechanisms.push(readExpectedMechanism(m, options.observedMechanisms, { now: options.now, staleAfterMs: options.staleAfterMs }));
      }
    }
    return {
      wait: w.wait,
      kind: w.kind,
      ...(w.front ? { front: w.front } : {}),
      ...(w.task ? { task: w.task } : {}),
      ...(w.remainderOf ? { remainderOf: w.remainderOf } : {}),
      ...(w.owner ? { owner: w.owner } : {}),
      ...(w.gates ? { gateStanding: gateStandingOf(w.gates) } : {}),
      remainingGates: remaining.map((g) => ({ id: g.id, owner: g.owner, condition: g.condition })),
      ownerStanding,
      chargedToOwner: w.gates ? mine.length > 0 : options.owner !== undefined && w.owner === options.owner,
      factAgeMs: now - Date.parse(w.since ?? w.declaredAt),
      recordAgeMs: now - Date.parse(w.declaredAt),
      ...(w.since ? { since: w.since } : {}),
      declaredAt: w.declaredAt,
      mechanisms,
    };
  });
  const charged = rows.filter((r) => r.chargedToOwner).map((r) => r.wait);
  return { rows, chargedToOwner: charged, ownerCount: charged.length };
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
    waitGateOpened: {
      slice: "waits",
      seats: ["coordinator"],
      input: WaitGateOpenedInput,
      guard: guardWaitGateOpened,
      apply: applyWaitGateOpened,
    },
  },
  seats: {
    coordinator: { manifest: { transitions: ["waitDeclared", "waitResolved", "waitGateOpened"] } },
  },
});
