import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { ActaConfig, DeadlineDecl, EffectDecl } from "./config.ts";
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
  // Where the effect bookkeeping (idempotency keys) persists.
  // Defaults to "<logPath>.effects.json"; in-memory when no log.
  effectsPath?: string;
  // Where the deadline registry persists. Defaults to
  // "<logPath>.deadlines.json"; in-memory when no log.
  deadlinesPath?: string;
  now?: () => Date;
}

export type DeadlineStatus = "open" | "satisfied" | "expired";

interface DeadlineRecord extends DeadlineDecl {
  registeredAtVersion: number;
  status: DeadlineStatus;
  resolvedAtVersion?: number;
}

// Shallow payload matching for deadline satisfaction: every key of
// the declared subset must be present in the record's payload with a
// deeply equal value. No subset declared means any commit of the
// awaited transition satisfies.
function payloadMatches(payload: unknown, subset?: Record<string, unknown>): boolean {
  if (!subset) return true;
  if (typeof payload !== "object" || payload === null) return false;
  const record = payload as Record<string, unknown>;
  return Object.entries(subset).every(
    ([key, value]) => JSON.stringify(record[key]) === JSON.stringify(value),
  );
}

interface EffectRunRecord {
  status: "done" | "failed";
  at: string;
  error?: string;
}

// A pathological configuration can cascade effects without bound (each
// effect emitting a transition that retriggers itself at a new
// version, each version a fresh idempotency key). The engine caps the
// runs in one unbroken cascade; anything past the cap is recorded as
// failed with the cap as its reason, never silently dropped.
const MAX_CASCADE_RUNS = 64;

// The Acta core (SPEC S1) plus the effects engine (SPEC S3): one
// store, divided into slices; every write a named transition,
// serialized through a single commit queue, appended to an append-only
// log, and assigned the next version. After each commit, the effects
// subscribed to the changed slice run, once per version. There is no
// other write path: state changes only inside commit(), and effects
// write only by proposing transitions through that same path.
export class Acta {
  private config: ActaConfig;
  private state: Record<string, unknown>;
  private version: number;
  private seq: number;
  private log: Log | null;
  private now: () => Date;
  private queue: Promise<unknown>;
  private fxQueue: Promise<unknown>;
  private fxBook: Map<string, EffectRunRecord>;
  private fxPath: string | null;
  private fxCascade: number;
  private fxPending: number;
  private dlBook: Map<string, DeadlineRecord>;
  private dlPath: string | null;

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
    this.fxQueue = Promise.resolve();
    this.fxCascade = 0;
    this.fxPending = 0;
    this.fxPath =
      options.effectsPath ?? (options.logPath ? options.logPath + ".effects.json" : null);
    this.fxBook = new Map();
    if (this.fxPath && existsSync(this.fxPath)) {
      const parsed = JSON.parse(readFileSync(this.fxPath, "utf8")) as Record<
        string,
        EffectRunRecord
      >;
      for (const [key, value] of Object.entries(parsed)) this.fxBook.set(key, value);
    }
    this.dlPath =
      options.deadlinesPath ?? (options.logPath ? options.logPath + ".deadlines.json" : null);
    this.dlBook = new Map();
    if (this.dlPath && existsSync(this.dlPath)) {
      const parsed = JSON.parse(readFileSync(this.dlPath, "utf8")) as Record<
        string,
        DeadlineRecord
      >;
      for (const [key, value] of Object.entries(parsed)) this.dlBook.set(key, value);
    }
    if (this.log) {
      const existing = this.log.readAll();
      if (existing.length > 0) {
        const replayed = Acta.replay(config, existing);
        this.state = replayed.state;
        this.version = replayed.version;
        this.seq = existing.length;
        // At-least-once recovery: versions committed before a crash
        // whose effects never ran (or were never recorded) are due
        // again at boot. The bookkeeping is what makes "again" safe.
        for (const record of existing) this.scheduleEffects(record);
        // Deadline satisfaction is derived from the log, so a
        // deadline satisfied before a restart is still satisfied
        // after it, with no bookkeeping to trust.
        for (const record of existing) this.markSatisfied(record);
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
    opts: { baseVersion?: number; token?: string } = {},
  ): Promise<ProposeResult> {
    const run = () => this.commit(seat, transition, payload, opts.baseVersion, opts.token);
    const result = this.queue.then(run, run);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  // Resolves when every effect due for the versions committed so far
  // has run, including cascades those effects caused.
  async settle(): Promise<void> {
    let tail: Promise<unknown>;
    do {
      tail = this.fxQueue;
      await tail;
    } while (tail !== this.fxQueue);
  }

  private commit(
    seat: string,
    transitionName: string,
    payload: unknown,
    baseVersion?: number,
    token?: string,
  ): ProposeResult {
    const decl = this.config.transitions[transitionName];
    if (!decl) return { ok: false, reason: `unknown transition "${transitionName}"` };
    if (!(seat in this.config.seats)) {
      return { ok: false, reason: `unknown seat "${seat}"` };
    }
    const seatDecl = this.config.seats[seat];
    if (seatDecl.token !== undefined && token !== seatDecl.token) {
      return { ok: false, reason: `seat "${seat}" requires its token` };
    }
    if (!decl.seats.includes(seat)) {
      return {
        ok: false,
        reason: `seat "${seat}" may not emit transition "${transitionName}"`,
      };
    }
    if (
      seatDecl.manifest &&
      !seatDecl.manifest.transitions.includes(transitionName)
    ) {
      return {
        ok: false,
        reason: `seat "${seat}" manifest does not include transition "${transitionName}"`,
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
    this.markSatisfied(record);
    this.scheduleEffects(record);
    return { ok: true, version: this.version, record };
  }

  // Register a deadline against the current version. Refusals come
  // back as data, like proposal refusals: a duplicate name, an
  // undeclared transition, a seat the expiry transition does not
  // allow, or a due time that does not parse.
  registerDeadline(decl: DeadlineDecl): { ok: boolean; reason?: string } {
    if (this.dlBook.has(decl.name)) {
      return { ok: false, reason: `deadline "${decl.name}" is already registered` };
    }
    if (!(decl.awaiting in this.config.transitions)) {
      return { ok: false, reason: `unknown transition "${decl.awaiting}"` };
    }
    const expiry = this.config.transitions[decl.expiryTransition];
    if (!expiry) {
      return { ok: false, reason: `unknown transition "${decl.expiryTransition}"` };
    }
    if (!(decl.seat in this.config.seats)) {
      return { ok: false, reason: `unknown seat "${decl.seat}"` };
    }
    if (!expiry.seats.includes(decl.seat)) {
      return {
        ok: false,
        reason: `seat "${decl.seat}" may not emit transition "${decl.expiryTransition}"`,
      };
    }
    if (Number.isNaN(Date.parse(decl.dueAt))) {
      return { ok: false, reason: `deadline "${decl.name}" has an unparseable dueAt` };
    }
    this.dlBook.set(decl.name, {
      ...decl,
      registeredAtVersion: this.version,
      status: "open",
    });
    this.persistDeadlines();
    return { ok: true };
  }

  deadlineStatus(name: string): DeadlineStatus | undefined {
    return this.dlBook.get(name)?.status;
  }

  // The server's one clock act, and it is deliberately explicit:
  // embedders call this on their own cadence (the MCP server, a
  // timer, a test with an injected clock), and every commit path can
  // rely on satisfaction already being marked. Each open deadline
  // whose due time has passed writes its expiry transition by itself,
  // through the commit queue; a refused expiry stays open and the
  // refusal is returned, so the next check retries it in the open.
  async checkDeadlines(): Promise<{ name: string; result: ProposeResult }[]> {
    const nowMs = this.now().getTime();
    const outcomes: { name: string; result: ProposeResult }[] = [];
    for (const deadline of this.dlBook.values()) {
      if (deadline.status !== "open") continue;
      if (Date.parse(deadline.dueAt) > nowMs) continue;
      const result = await this.propose(
        deadline.seat,
        deadline.expiryTransition,
        deadline.payload ?? { deadline: deadline.name },
      );
      outcomes.push({ name: deadline.name, result });
      if (result.ok) {
        deadline.status = "expired";
        deadline.resolvedAtVersion = result.version;
        this.persistDeadlines();
      }
    }
    return outcomes;
  }

  private markSatisfied(record: LogRecord): void {
    let changed = false;
    for (const deadline of this.dlBook.values()) {
      if (
        deadline.status === "open" &&
        deadline.awaiting === record.transition &&
        record.version > deadline.registeredAtVersion &&
        payloadMatches(record.payload, deadline.matchPayload)
      ) {
        deadline.status = "satisfied";
        deadline.resolvedAtVersion = record.version;
        changed = true;
      }
    }
    if (changed) this.persistDeadlines();
  }

  private persistDeadlines(): void {
    if (!this.dlPath) return;
    const all: Record<string, DeadlineRecord> = {};
    for (const [k, v] of this.dlBook) all[k] = v;
    writeFileSync(this.dlPath, JSON.stringify(all, null, 2) + "\n", "utf8");
  }

  private dueEffects(record: LogRecord): EffectDecl[] {
    return (this.config.effects ?? []).filter((effect) => {
      if (effect.reads !== record.slice) return false;
      if (effect.after && !effect.after.includes(record.transition)) return false;
      return !this.fxBook.has(`${effect.name}@${record.version}`);
    });
  }

  private scheduleEffects(record: LogRecord): void {
    for (const effect of this.dueEffects(record)) {
      this.fxPending += 1;
      const run = () => this.runEffect(effect, record);
      this.fxQueue = this.fxQueue.then(run, run);
    }
  }

  private async runEffect(effect: EffectDecl, record: LogRecord): Promise<void> {
    try {
      await this.runEffectBody(effect, record);
    } finally {
      this.fxPending -= 1;
      if (this.fxPending === 0) this.fxCascade = 0;
    }
  }

  private async runEffectBody(effect: EffectDecl, record: LogRecord): Promise<void> {
    const key = `${effect.name}@${record.version}`;
    if (this.fxBook.has(key)) return;
    this.fxCascade += 1;
    if (this.fxCascade > MAX_CASCADE_RUNS) {
      this.recordEffect(key, {
        status: "failed",
        at: this.now().toISOString(),
        error: `cascade limit of ${MAX_CASCADE_RUNS} effect runs exceeded`,
      });
      return;
    }
    try {
      await effect.run({
        version: record.version,
        record: {
          seat: record.seat,
          transition: record.transition,
          slice: record.slice,
          payload: structuredClone(record.payload),
        },
        read: (slice) => this.read(slice),
        emit: async (transition, payload) => {
          const outcome = await this.propose(effect.seat, transition, payload);
          return outcome.ok
            ? { ok: true, version: outcome.version }
            : { ok: false, reason: outcome.reason };
        },
      });
      this.recordEffect(key, { status: "done", at: this.now().toISOString() });
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      this.recordEffect(key, { status: "failed", at: this.now().toISOString(), error: message });
      if (effect.failureTransition) {
        // The failure enters the state as a transition, through the
        // same commit path as everything else. If even that commit is
        // refused, the bookkeeping above is the record of the failure.
        await this.propose(effect.seat, effect.failureTransition, {
          effect: effect.name,
          version: record.version,
          error: message,
        });
      }
    }
  }

  private recordEffect(key: string, entry: EffectRunRecord): void {
    this.fxBook.set(key, entry);
    if (this.fxPath) {
      const all: Record<string, EffectRunRecord> = {};
      for (const [k, v] of this.fxBook) all[k] = v;
      writeFileSync(this.fxPath, JSON.stringify(all, null, 2) + "\n", "utf8");
    }
  }

  // The recorded outcome of one (effect, version) pair, if it ran.
  effectOutcome(effectName: string, version: number): EffectRunRecord | undefined {
    return this.fxBook.get(`${effectName}@${version}`);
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
