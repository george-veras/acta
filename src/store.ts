import type { ActaConfig } from "./config.ts";
import { validate } from "./validate.ts";
import { Log, type LogRecord, type Snapshot } from "./log.ts";

export type ProposeResult =
  | { ok: true; version: number; record: LogRecord }
  | { ok: false; reason: string };

export interface SliceRead {
  value: unknown;
  version: number;
}

interface ActaOptions {
  logPath?: string;
  now?: () => Date;
}

// The Acta core (SPEC S1): one store, divided into slices; every write
// a named transition, serialized through a single commit queue,
// appended to an append-only log, and assigned the next version.
// There is no other write path: state changes only inside commit().
export class Acta {
  private config: ActaConfig;
  private state: Record<string, unknown>;
  private version: number;
  private seq: number;
  private log: Log | null;
  private now: () => Date;
  private queue: Promise<unknown>;

  constructor(config: ActaConfig, options: ActaOptions = {}) {
    this.config = config;
    this.state = {};
    for (const [name, decl] of Object.entries(config.slices)) {
      const check = validate(decl.initial, decl.schema, `slice "${name}" initial`);
      if (!check.ok) {
        throw new Error(`invalid initial value: ${check.errors.join("; ")}`);
      }
      this.state[name] = structuredClone(decl.initial);
    }
    this.version = 0;
    this.seq = 0;
    this.log = options.logPath ? new Log(options.logPath) : null;
    this.now = options.now ?? (() => new Date());
    this.queue = Promise.resolve();
    if (this.log) {
      const existing = this.log.readAll();
      if (existing.length > 0) {
        const replayed = Acta.replay(config, existing);
        this.state = replayed.state;
        this.version = replayed.version;
        this.seq = existing.length;
      }
    }
  }

  get currentVersion(): number {
    return this.version;
  }

  // A read is stamped with the version it reflects. An agent never asks
  // another agent how things are; it reads the slice.
  read(slice: string): SliceRead {
    if (!(slice in this.state)) throw new Error(`unknown slice "${slice}"`);
    return { value: structuredClone(this.state[slice]), version: this.version };
  }

  // Proposing a transition enqueues it on the single commit queue.
  // Callers may propose concurrently; commits are serialized in the
  // order the proposals reached the queue, each with its own version.
  propose(
    seat: string,
    transition: string,
    payload: unknown,
    opts: { baseVersion?: number } = {},
  ): Promise<ProposeResult> {
    const run = () => this.commit(seat, transition, payload, opts.baseVersion);
    const result = this.queue.then(run, run);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private commit(
    seat: string,
    transitionName: string,
    payload: unknown,
    baseVersion?: number,
  ): ProposeResult {
    const decl = this.config.transitions[transitionName];
    if (!decl) return { ok: false, reason: `unknown transition "${transitionName}"` };
    if (!(seat in this.config.seats)) {
      return { ok: false, reason: `unknown seat "${seat}"` };
    }
    if (!decl.seats.includes(seat)) {
      return {
        ok: false,
        reason: `seat "${seat}" may not emit transition "${transitionName}"`,
      };
    }
    if (baseVersion !== undefined && baseVersion !== this.version) {
      return {
        ok: false,
        reason: `baseVersion ${baseVersion} does not match current version ${this.version}`,
      };
    }
    const inputCheck = validate(payload, decl.input, "payload");
    if (!inputCheck.ok) {
      return { ok: false, reason: `invalid payload: ${inputCheck.errors.join("; ")}` };
    }
    const current = this.state[decl.slice];
    if (decl.guard) {
      const verdict = decl.guard(structuredClone(current), structuredClone(payload));
      if (verdict !== true) return { ok: false, reason: `guard refused: ${verdict}` };
    }
    const next = decl.apply(structuredClone(current), structuredClone(payload));
    const sliceCheck = validate(next, this.config.slices[decl.slice].schema, `slice "${decl.slice}"`);
    if (!sliceCheck.ok) {
      return {
        ok: false,
        reason: `transition "${transitionName}" produced an invalid slice: ${sliceCheck.errors.join("; ")}`,
      };
    }
    const record: LogRecord = {
      seq: this.seq + 1,
      version: this.version + 1,
      at: this.now().toISOString(),
      seat,
      transition: transitionName,
      slice: decl.slice,
      payload: structuredClone(payload),
      baseVersion: this.version,
    };
    this.state[decl.slice] = next;
    this.version = record.version;
    this.seq = record.seq;
    if (this.log) this.log.append(record);
    return { ok: true, version: this.version, record };
  }

  snapshot(): Snapshot {
    return { version: this.version, state: structuredClone(this.state) };
  }

  // Replay folds the log through the transitions' apply functions and
  // reproduces the state at any version, from the initial values or
  // from a snapshot plus the tail of the log after it.
  static replay(
    config: ActaConfig,
    records: LogRecord[],
    opts: { toVersion?: number; fromSnapshot?: Snapshot } = {},
  ): { state: Record<string, unknown>; version: number } {
    let state: Record<string, unknown> = {};
    let version = 0;
    if (opts.fromSnapshot) {
      state = structuredClone(opts.fromSnapshot.state);
      version = opts.fromSnapshot.version;
    } else {
      for (const [name, decl] of Object.entries(config.slices)) {
        state[name] = structuredClone(decl.initial);
      }
    }
    const toVersion = opts.toVersion ?? Number.POSITIVE_INFINITY;
    for (const record of records) {
      if (record.version <= version) continue;
      if (record.version > toVersion) break;
      const decl = config.transitions[record.transition];
      if (!decl) throw new Error(`log names unknown transition "${record.transition}"`);
      state[record.slice] = decl.apply(
        structuredClone(state[record.slice]),
        structuredClone(record.payload),
      );
      version = record.version;
    }
    return { state, version };
  }
}
