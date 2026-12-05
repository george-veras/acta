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

export interface ActaConfig {
  slices: Record<string, SliceDecl>;
  transitions: Record<string, TransitionDecl>;
  seats: Record<string, SeatDecl>;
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
  return config;
}
