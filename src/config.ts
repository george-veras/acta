import type { Schema } from "./validate.ts";

// A transition's guard: true admits the commit; a string refuses it
// and the string is the reason, returned to the caller as data.
//
// The third argument is the commit's context: the whole folded
// state at the true tail, the seat proposing, the transition's
// name and the version the proposal is judged against. A guard
// that only ever sees its own slice cannot check a proof that
// lives in another one, and a proof the guard cannot check is a
// sentence, not a proof: discharging a dead task cites a missed
// deposit deadline, and that record stands in the missed slice
// while the task stands in the work slice. Guards written before
// the context existed ignore it and behave exactly as before.
// The state arrives as a copy, so a guard can read every slice
// and write none of them; apply stays the one way a slice changes,
// and it still receives only its own.
export interface GuardContext {
  state: Record<string, unknown>;
  seat: string;
  transition: string;
  version: number;
  // Where the store actually writes, when it writes to disk at
  // all. The store knows its own log and the deadline book beside
  // it, and a guard that must read that book has no other honest
  // source for the path: an environment variable left standing by
  // a shell that staged the same task in a draft log is exactly
  // the defect this closes, because the guard would then match
  // coverage borrowed from the draft while the store commits to
  // the real log, and the declaration is born with no book beside
  // its destination. Both stay optional because an in-memory
  // store has no path to name, and a guard written before them
  // keeps ignoring the context.
  logPath?: string;
  deadlinesPath?: string;
}

export type Guard = (
  sliceValue: unknown,
  payload: unknown,
  context: GuardContext,
) => true | string;

// A transition's apply: the only way a slice ever changes. Pure: it
// receives the current slice value and the payload, and returns the
// next slice value. The SPEC sketch declares name, slice, seats and
// input; S1 names the missing piece, the reducer, as `apply`.
//
// The third argument is the record's own stamp: the seq, version,
// instant and seat of the entry being folded. It is a fact of the
// record, identical at commit time and on every replay, so an apply
// that copies it into the slice (a wait's declaredSeq and
// declaredAt) stays pure over the log. An apply that ignores it is
// unchanged.
export interface ApplyMeta {
  seq: number;
  version: number;
  at: string;
  seat: string;
}

export type Apply = (sliceValue: unknown, payload: unknown, meta: ApplyMeta) => unknown;

export interface SliceDecl {
  schema: Schema;
  initial: unknown;
}

export interface TransitionDecl {
  slice: string;
  seats: string[];
  input: Schema;
  guard?: Guard;
  apply: Apply;
  // The obligations this transition creates, declared in the same
  // act that creates them (see ObligationDecl below). The function
  // reads the payload and the record's own stamp, so a due instant
  // can be relative to the commit, and it may return no obligation
  // for a payload that owes none (green checks owe no repair). What
  // it may not return is an obligation without a seat, a seat the
  // configuration does not declare, an unreadable due instant, or
  // a deposit transition nobody declared: the commit refuses the
  // whole transition, as data, so the state can never hold a red
  // check whose repair belongs to nobody.
  obligations?: (payload: unknown, meta: ApplyMeta) => ObligationDecl[];
}

// An obligation: work a transition creates for a named seat, due at
// a named instant, closed by a deposit. It stands on the log record
// of the transition that created it, not in a sidecar book and not
// in a registration somebody must remember to make after the act.
// That placement is the whole point. A deadline registered beside
// the act can be forgotten, can be registered for a session that
// never got born, and lives in a copy that ages on its own clock;
// an obligation on the record commits or refuses with its cause,
// and every reader of the log alone can derive it forever.
//
// The seat is mandatory and must be a declared seat. The seat owns
// the work; it does not have to be the seat allowed to write the
// deposit, because real operations record deposits through a
// coordinator seat for work an agent seat owed. The deposit is the
// awaiting transitions narrowed by matchPayload, the same subset
// rule deadlines already use: one front's deposit does not close
// another front's obligation. The optional successor names what a
// replacement looks like in the log (a new session for the same
// front, say), so the fold can tell work that died and was taken
// over from work that died and was simply dropped. A successor
// does not close the obligation. The work was still owed, and the
// successor carries an obligation of its own.
//
// Nothing here writes an expiry. An obligation past its due instant
// without its deposit is a finding in the fold (src/obligations.ts)
// by construction, at any instant anyone reads, with no cadence to
// run and no watcher to arm. The standing deadline machinery keeps
// its own job, writing expiry transitions for operations that want
// the absence as a record; obligations make the absence visible
// whether or not anyone wrote it down.
export interface ObligationDecl {
  name: string;
  seat: string;
  dueAt: string;
  kind?: string;
  subject?: string;
  awaiting: string[];
  matchPayload?: Record<string, unknown>;
  successor?: {
    transitions: string[];
    matchPayload?: Record<string, unknown>;
  };
  detail?: string;
  // The step fields (src/work-shape.ts). Work declared with steps
  // returns one obligation per step, and these are what keep a step
  // from reading as a loose deadline: the task it belongs to, its
  // own name inside that task, when the work starts, and what
  // should happen when the step does not come. startsAt is what
  // lets a reading before the work's hour say "not started, and
  // that was the plan" instead of accusing a silence the
  // declaration itself scheduled. A consequence of
  // "check-artifact-first" names its artifact, because asking a
  // seat why it produced nothing, while its finished artifact sits
  // on disk undeposited, is the accusation this field exists to
  // prevent. maxInitialSilenceMinutes is the embedder's short net
  // when it declares one, and the commit path holds the first step
  // to it, so a deadline three days out cannot quietly replace the
  // expectation of first evidence.
  task?: string;
  step?: string;
  startsAt?: string;
  consequence?: string;
  artifact?: string;
  maxInitialSilenceMinutes?: number;
}

export interface SeatDecl {
  // S4: a seat may carry a token and a manifest. When a token is
  // declared, a proposal as that seat must present it (propose's
  // opts.token, or ACTA_SEAT_TOKEN for the MCP server) or the commit
  // refuses with the reason. The manifest is the seat's own declared
  // scope: the transitions it may ever emit, enforced on top of each
  // transition's own seat list, so a seat narrowed by its manifest is
  // refused even where a transition would otherwise allow it.
  token?: string;
  manifest?: { transitions: string[] };
}

// A deadline (SPEC S4): registered against the state, naming the
// transition it awaits (the deposit) and the transition the server
// writes by itself when the due time passes without that deposit
// (the expiry). The expiry is proposed as the deadline's seat through
// the same commit path as everything else. Satisfaction is derived
// from the log: a commit of the awaited transition after the
// registration version satisfies the deadline forever. matchPayload
// narrows satisfaction to the deposits that are actually this
// deadline's: the awaited record's payload must carry every key of
// matchPayload with an equal value (a deadline for one front's
// deposit is not satisfied by another front's).
export interface DeadlineDecl {
  name: string;
  dueAt: string;
  awaiting: string;
  matchPayload?: Record<string, unknown>;
  expiryTransition: string;
  seat: string;
  payload?: unknown;
}

// An effect (SPEC S3): declared server-side, subscribed to a slice,
// optionally only after named transitions. It runs once per state
// version, under the idempotency key (effect, version). Its output is
// a transition proposed as the effect's seat through the same commit
// path (ctx.emit); its failure is a transition too, written through
// the declared failureTransition with { effect, version, error }.
export interface EffectContext {
  version: number;
  record: { seat: string; transition: string; slice: string; payload: unknown };
  read: (slice: string) => { value: unknown; version: number };
  emit: (
    transition: string,
    payload: unknown,
  ) => Promise<{ ok: boolean; version?: number; reason?: string }>;
}

export interface EffectDecl {
  name: string;
  reads: string;
  after?: string[];
  seat: string;
  failureTransition?: string;
  run: (ctx: EffectContext) => void | Promise<void>;
}

export interface ActaConfig {
  slices: Record<string, SliceDecl>;
  transitions: Record<string, TransitionDecl>;
  seats: Record<string, SeatDecl>;
  effects?: EffectDecl[];
}

export function defineActa(config: ActaConfig): ActaConfig {
  for (const [seatName, seat] of Object.entries(config.seats)) {
    for (const transition of seat.manifest?.transitions ?? []) {
      const decl = config.transitions[transition];
      if (!decl) {
        throw new Error(`seat "${seatName}" manifest names undeclared transition "${transition}"`);
      }
      if (!decl.seats.includes(seatName)) {
        throw new Error(
          `seat "${seatName}" manifest promises transition "${transition}", which does not allow that seat`,
        );
      }
    }
  }
  for (const [name, decl] of Object.entries(config.transitions)) {
    if (!(decl.slice in config.slices)) {
      throw new Error(`transition "${name}" writes undeclared slice "${decl.slice}"`);
    }
    for (const seat of decl.seats) {
      if (!(seat in config.seats)) {
        throw new Error(`transition "${name}" allows undeclared seat "${seat}"`);
      }
    }
    if (typeof decl.apply !== "function") {
      throw new Error(`transition "${name}" has no apply function`);
    }
  }
  const effectNames = new Set<string>();
  for (const effect of config.effects ?? []) {
    if (effectNames.has(effect.name)) {
      throw new Error(`duplicate effect name "${effect.name}"`);
    }
    effectNames.add(effect.name);
    if (!(effect.reads in config.slices)) {
      throw new Error(`effect "${effect.name}" reads undeclared slice "${effect.reads}"`);
    }
    if (!(effect.seat in config.seats)) {
      throw new Error(`effect "${effect.name}" acts as undeclared seat "${effect.seat}"`);
    }
    for (const transition of effect.after ?? []) {
      if (!(transition in config.transitions)) {
        throw new Error(`effect "${effect.name}" subscribes to undeclared transition "${transition}"`);
      }
    }
    if (effect.failureTransition !== undefined) {
      const failure = config.transitions[effect.failureTransition];
      if (!failure) {
        throw new Error(
          `effect "${effect.name}" names undeclared failure transition "${effect.failureTransition}"`,
        );
      }
      if (!failure.seats.includes(effect.seat)) {
        throw new Error(
          `failure transition "${effect.failureTransition}" does not allow effect seat "${effect.seat}"`,
        );
      }
    }
    if (typeof effect.run !== "function") {
      throw new Error(`effect "${effect.name}" has no run function`);
    }
  }
  return config;
}
