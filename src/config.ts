import type { Schema } from "./validate.ts";

// A transition's guard: true admits the commit; a string refuses it
// and the string is the reason, returned to the caller as data.
export type Guard = (sliceValue: unknown, payload: unknown) => true | string;

// A transition's apply: the only way a slice ever changes. Pure: it
// receives the current slice value and the payload, and returns the
// next slice value. The SPEC sketch declares name, slice, seats and
// input; S1 names the missing piece, the reducer, as `apply`.
export type Apply = (sliceValue: unknown, payload: unknown) => unknown;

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
}

export interface SeatDecl {
  // Token authentication lands in S4. In S1 a seat is a declared name;
  // a transition refuses any seat outside its own list.
  token?: string;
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
