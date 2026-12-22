import { existsSync, readFileSync, statSync } from "node:fs";
import type { ActaConfig, ApplyMeta, DeadlineDecl, EffectDecl, ObligationDecl } from "./config.ts";
import { payloadMatches, validate } from "./validate.ts";
import { Log, atomicWriteFileSync, type LogRecord, type Snapshot } from "./log.ts";
import { FileLock, LockTimeoutError } from "./lock.ts";
import { initialSilenceRefusal, instantProblem, parseInstant } from "./work-shape.ts";

// The stamp a folded record hands its apply: the same four facts
// the commit path fixed when the record was written.
function metaOf(record: LogRecord): ApplyMeta {
  return { seq: record.seq, version: record.version, at: record.at, seat: record.seat };
}

// A corrupt sidecar fails closed, and it fails with its class
// and its path named: a raw SyntaxError out of the store tells
// the operator neither which book broke nor where it stands.
function readBook<T>(path: string, kind: string): Record<string, T> {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, T>;
  } catch (caught) {
    throw new Error(`the ${kind} book at ${path} is unreadable: ${(caught as Error).message}`);
  }
}

export type ProposeResult =
  | { ok: true; version: number; record: LogRecord }
  | { ok: false; reason: string };

// One transition inside a batch unit: the same facts propose()
// takes, as data, so a whole cadence of acts can travel in one
// document instead of one process per act.
export interface BatchTransition {
  seat: string;
  transition: string;
  payload: unknown;
  // Judged against the staged version at this item's turn, which
  // includes the items before it in the same unit. Most batch
  // callers should omit it: the unit is already serialized against
  // the true tail under the store lock.
  baseVersion?: number;
  token?: string;
}

// The unit is the atomicity boundary of a batch, and the caller
// draws it: transitions that must land together or not at all (a
// declaration and its deposit, say) go in one unit, independent
// work goes in separate units so one refusal cannot take the rest
// of the cadence down with it.
export interface BatchUnit {
  // The caller's name for this unit, echoed in the result so a
  // refusal points at work, not at an index. Optional; the index
  // stands in when it is absent.
  id?: string;
  // Deadlines register first and persist before any transition of
  // the unit is judged, because a guard may legitimately read the
  // deadline book from disk. A deadline whose unit later refuses
  // stays in the book as a named orphan a retry can reuse; the
  // reverse order would put a declaration in the log with no
  // deadline guarding it, which is the defect deadlines exist to
  // prevent.
  deadlines?: DeadlineDecl[];
  transitions: BatchTransition[];
}

export type BatchUnitResult =
  | {
      id: string;
      ok: true;
      deadlines: string[];
      records: LogRecord[];
    }
  | {
      id: string;
      ok: false;
      // Which half refused, and where. "deadline" and "transition"
      // mean nothing of the unit's transitions reached the log.
      // "append" is the one uncertain case: the write itself
      // failed, so the log may or may not hold the unit, and the
      // batch stops there because later versions would be guesses.
      // "not-attempted" units never ran, for the same reason.
      stage: "deadline" | "transition" | "append" | "persist" | "lock" | "not-attempted";
      index?: number;
      name?: string;
      reason: string;
      // Deadlines this unit registered before it refused. They are
      // in the book, open, and a retry that knows about them can
      // omit them instead of meeting a duplicate-name refusal.
      deadlinesRegistered: string[];
      // Present only when the unit's records reached the log and a
      // sidecar persist failed behind them: the work landed, the
      // bookkeeping did not, and the caller must not retry the unit
      // as if nothing had happened.
      records?: LogRecord[];
    };

export interface BatchResult {
  units: BatchUnitResult[];
  version: number;
}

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
  private lockPath: string | null;
  private logPath: string | null;
  private lockDepth: number;
  private logSize: number | null;
  private dlStamp: string | null;
  private obligationNames: Set<string>;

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
    this.logPath = options.logPath ?? null;
    this.now = options.now ?? (() => new Date());
    this.queue = Promise.resolve();
    this.fxQueue = Promise.resolve();
    this.fxCascade = 0;
    this.fxPending = 0;
    this.fxPath =
      options.effectsPath ?? (options.logPath ? options.logPath + ".effects.json" : null);
    this.fxBook = new Map();
    this.dlPath =
      options.deadlinesPath ?? (options.logPath ? options.logPath + ".deadlines.json" : null);
    this.dlBook = new Map();
    this.lockPath = options.logPath ? options.logPath + ".lock" : null;
    this.lockDepth = 0;
    this.logSize = null;
    this.dlStamp = null;
    this.obligationNames = new Set();
    // Boot is a critical section: the log and both sidecar books are
    // read under the store lock, so the snapshot this instance folds
    // is one no other writer is halfway through replacing. The lock
    // is released when the boot completes; nothing holds it between
    // acts, so a long-lived instance never walls the others out.
    this.withLock(() => {
      if (this.fxPath && existsSync(this.fxPath)) {
        const parsed = readBook<EffectRunRecord>(this.fxPath, "effects");
        for (const [key, value] of Object.entries(parsed)) this.fxBook.set(key, value);
      }
      if (this.dlPath && existsSync(this.dlPath)) {
        const parsed = readBook<DeadlineRecord>(this.dlPath, "deadlines");
        for (const [key, value] of Object.entries(parsed)) this.dlBook.set(key, value);
      }
      if (this.log) {
        const existing = this.log.readAll();
        this.logSize = this.log.size();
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
          for (const record of existing) this.noteObligations(record);
        }
      }
    });
  }

  // Run fn inside this store's cross-process critical section. The
  // sections are short and synchronous (a boot read, one commit, one
  // sidecar persist), so the lock is held for milliseconds and never
  // across an await. Nested calls (a commit whose deadline marking
  // persists the deadline book) re-enter by depth instead of taking
  // the lock twice. An in-memory store has no file to guard and runs
  // fn directly: its commit queue already serializes its writers.
  private withLock<T>(fn: () => T): T {
    if (!this.lockPath) return fn();
    if (this.lockDepth > 0) {
      this.lockDepth += 1;
      try {
        return fn();
      } finally {
        this.lockDepth -= 1;
      }
    }
    const lock = new FileLock(this.lockPath);
    lock.acquire();
    this.lockDepth = 1;
    try {
      return fn();
    } finally {
      this.lockDepth = 0;
      lock.release();
    }
  }

  // The append-time tail check, run inside the commit lock before a
  // commit validates anything: if another process committed since
  // this instance last looked, fold those records into this
  // instance's state first, exactly as replay would, so the incoming
  // proposal is judged against the true tail and takes the true next
  // version and seq. The sidecar books are refreshed from disk in
  // the same pass, so effects another process already recorded are
  // not scheduled again and deadlines it registered or resolved are
  // visible here. Without this, two instances booted from the same
  // snapshot assigned the same versions, and replay, which skips
  // records whose version does not advance, silently dropped the
  // losing commits from the folded state.
  private refreshFromDisk(): void {
    if (!this.log) return;
    // The log only grows by appends, and every writer appends
    // under this same lock, so an unchanged size under the lock
    // proves no other writer committed since this instance last
    // looked. Without the check, a batch of N units would parse
    // the whole log N times to learn that nothing changed; the
    // serve cache keys its folded state on the same fact from the
    // read side. A same-size rewrite (a restored backup, say) is
    // the named blind spot, and restarting the instance resolves
    // it, exactly as it does for the serve.
    // The deadline book gets its own stat, because registering a
    // deadline appends nothing: an unchanged log does not prove an
    // unchanged book, and a deadline this instance cannot see is a
    // deposit it will not mark satisfied, which the next clock act
    // then expires falsely. That hole predates the batch; a long
    // batch only widened it from bad luck to design.
    this.refreshDeadlinesIfChanged();
    const size = this.log.size();
    if (size !== null && size === this.logSize) return;
    const records = this.log.readAll();
    this.logSize = size;
    if (records.length <= this.seq) return;
    this.refreshEffectsFromDisk();
    for (const record of records) {
      if (record.version <= this.version) continue;
      const decl = this.config.transitions[record.transition];
      if (!decl) throw new Error(`log names unknown transition "${record.transition}"`);
      this.state[record.slice] = decl.apply(
        structuredClone(this.state[record.slice]),
        structuredClone(record.payload),
        metaOf(record),
      );
      this.version = record.version;
      this.seq = record.seq;
      this.markSatisfied(record);
      this.noteObligations(record);
      this.scheduleEffects(record);
    }
  }

  // Merge the on-disk effects book into memory: keys this instance
  // has not seen are adopted; keys it holds are kept, because its
  // own newest record for a key is at least as fresh as the disk's.
  private refreshEffectsFromDisk(): void {
    if (!this.fxPath || !existsSync(this.fxPath)) return;
    const parsed = readBook<EffectRunRecord>(this.fxPath, "effects");
    for (const [key, value] of Object.entries(parsed)) {
      if (!this.fxBook.has(key)) this.fxBook.set(key, value);
    }
  }

  private refreshDeadlinesIfChanged(): void {
    if (!this.dlPath) return;
    let stamp: string | null;
    try {
      const stat = statSync(this.dlPath);
      stamp = `${stat.size}:${stat.mtimeMs}`;
    } catch {
      stamp = null;
    }
    if (stamp === this.dlStamp) return;
    this.dlStamp = stamp;
    if (stamp !== null) this.refreshDeadlinesFromDisk();
  }

  // Merge the on-disk deadline book into memory. A name this
  // instance has not seen is adopted. For a name both hold, the
  // further-advanced record wins: the higher resolution version,
  // with a resolved status beating an open one at the same version.
  // Deadline satisfaction is derived from the log, so the merged
  // book can always be re-derived; the merge only keeps two live
  // writers from clobbering each other's registrations.
  private refreshDeadlinesFromDisk(): void {
    if (!this.dlPath || !existsSync(this.dlPath)) return;
    const parsed = readBook<DeadlineRecord>(this.dlPath, "deadlines");
    for (const [name, disk] of Object.entries(parsed)) {
      const mine = this.dlBook.get(name);
      if (!mine) {
        this.dlBook.set(name, disk);
        continue;
      }
      const diskMark = disk.resolvedAtVersion ?? disk.registeredAtVersion;
      const mineMark = mine.resolvedAtVersion ?? mine.registeredAtVersion;
      if (
        diskMark > mineMark ||
        (diskMark === mineMark && mine.status === "open" && disk.status !== "open")
      ) {
        this.dlBook.set(name, disk);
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
    try {
      return this.withLock(() =>
        this.commitLocked(seat, transitionName, payload, baseVersion, token),
      );
    } catch (caught) {
      // A store another writer holds past the lock timeout refuses
      // the proposal as data, like every other refusal in Acta; it
      // never writes over the other writer's tail.
      if (caught instanceof LockTimeoutError) return { ok: false, reason: caught.message };
      throw caught;
    }
  }

  private commitLocked(
    seat: string,
    transitionName: string,
    payload: unknown,
    baseVersion?: number,
    token?: string,
  ): ProposeResult {
    // Inside the lock, first catch up with every other writer: the
    // baseVersion check below, the guard, and the version and seq
    // this commit assigns are all read from the folded true tail.
    this.refreshFromDisk();
    const staged = { ...this.state };
    const outcome = this.stageTransition(
      staged,
      this.version,
      this.seq,
      seat,
      transitionName,
      payload,
      baseVersion,
      token,
    );
    if (!outcome.ok) return outcome;
    this.appendRecords([outcome.record]);
    this.state = staged;
    this.version = outcome.record.version;
    this.seq = outcome.record.seq;
    this.noteObligations(outcome.record);
    this.markSatisfied(outcome.record);
    this.scheduleEffects(outcome.record);
    return { ok: true, version: this.version, record: outcome.record };
  }

  // Judge one transition against a staged state and, when it
  // passes, fold it into that staging and return its record.
  // Nothing here touches the disk or this instance's own state:
  // the single-commit path stages one transition and appends it,
  // a batch unit stages all of its transitions first, so a refusal
  // at item three cannot leave items one and two in the log.
  private stageTransition(
    staged: Record<string, unknown>,
    version: number,
    seq: number,
    seat: string,
    transitionName: string,
    payload: unknown,
    baseVersion?: number,
    token?: string,
    stagedObligationNames: Set<string> = new Set(),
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
    if (baseVersion !== undefined && baseVersion !== version) {
      return {
        ok: false,
        reason: `baseVersion ${baseVersion} does not match current version ${version}`,
      };
    }
    const inputCheck = validate(payload, decl.input, "payload");
    if (!inputCheck.ok) {
      return { ok: false, reason: `invalid payload: ${inputCheck.errors.join("; ")}` };
    }
    const current = staged[decl.slice];
    if (decl.guard) {
      const verdict = decl.guard(structuredClone(current), structuredClone(payload), {
        state: structuredClone(staged),
        seat,
        transition: transitionName,
        version,
        ...(this.logPath ? { logPath: this.logPath } : {}),
        ...(this.dlPath ? { deadlinesPath: this.dlPath } : {}),
      });
      if (verdict !== true) return { ok: false, reason: `guard refused: ${verdict}` };
    }
    // The stamp is fixed before apply sees it, so the record that
    // commits carries exactly the seq, version and instant the
    // apply folded into the slice.
    const meta: ApplyMeta = {
      seq: seq + 1,
      version: version + 1,
      at: this.now().toISOString(),
      seat,
    };
    // The obligations this transition creates are judged before
    // apply runs, and a bad one refuses the whole transition. The
    // state never holds the cause without the duty: red checks with
    // nobody named to repair them cannot be written at all, which
    // is a different thing from writing them and hoping a watcher
    // notices the empty chair later.
    let obligations: ObligationDecl[] | undefined;
    if (decl.obligations) {
      const declared = decl.obligations(structuredClone(payload), meta);
      const problem = this.obligationProblem(transitionName, declared, stagedObligationNames, meta.at);
      if (problem) return { ok: false, reason: problem };
      if (declared.length > 0) obligations = structuredClone(declared);
    }
    const next = decl.apply(structuredClone(current), structuredClone(payload), meta);
    const sliceCheck = validate(next, this.config.slices[decl.slice].schema, `slice "${decl.slice}"`);
    if (!sliceCheck.ok) {
      return {
        ok: false,
        reason: `transition "${transitionName}" produced an invalid slice: ${sliceCheck.errors.join("; ")}`,
      };
    }
    // Names staged earlier in this unit count as taken, even
    // though nothing has appended yet: a batch that declared the
    // same obligation twice would otherwise write two records
    // claiming one identity, and the fold would have to guess
    // which duty the name means. A refused unit discards the set
    // with its staging, so no name is burned by work that never
    // landed.
    for (const obligation of obligations ?? []) stagedObligationNames.add(obligation.name);
    const record: LogRecord = {
      seq: meta.seq,
      version: meta.version,
      at: meta.at,
      seat,
      transition: transitionName,
      slice: decl.slice,
      payload: structuredClone(payload),
      baseVersion: version,
      ...(obligations ? { obligations } : {}),
    };
    staged[decl.slice] = next;
    return { ok: true, version: record.version, record };
  }

  // Append records as one write and remember the log's new size,
  // so the next refresh can prove by stat that nothing else moved.
  private appendRecords(records: LogRecord[]): void {
    if (!this.log || records.length === 0) return;
    this.log.appendMany(records);
    this.logSize = this.log.size();
  }

  // Apply many units in this one process: the boot fold is paid
  // once, however many acts the batch carries. That is the whole
  // reason the method exists. A short-lived caller that proposes
  // one transition per process re-folds the entire log per act,
  // and the fold grows with the log forever; measured on a live
  // log of 3,963 events it cost 6.7 seconds of CPU per act, so a
  // cadence producing acts faster than one fold each could never
  // catch up.
  //
  // The failure semantics are per unit, and they are the contract:
  //
  //   - A unit's transitions land together or not at all. They are
  //     staged against a copy of the state and appended as one
  //     write only when every item passed, so a half-declaration
  //     cannot exist, not even when an apply throws.
  //   - A refused unit does not stop the batch. The result names
  //     the unit, the stage, the item and the reason, and later
  //     units run against the state the refusal left untouched.
  //   - Deadlines go first and persist, so a guard that reads the
  //     deadline book sees them. A deadline refusal refuses its
  //     unit before any transition is judged; deadlines registered
  //     by a unit that later refuses stay open and are named in
  //     the result for the retry.
  //   - The batch stops only when continuing would be guessing: a
  //     failed append (the log may or may not hold the unit) or a
  //     lock another writer held past the timeout. Units after
  //     that point come back "not-attempted", by name.
  //
  // Effects do not run between units. The batch holds the commit
  // queue, effects write through that same queue, so settling
  // mid-batch would deadlock; every unit is therefore judged
  // without the effects of the units before it, and the effects
  // land after the batch, together. Work that depends on an
  // effect of earlier work belongs in a later batch, and the
  // version this returns is the batch's own tail, before effects.
  //
  // The lock is taken per unit, never for the whole batch. A batch
  // can run for seconds, the lock's stale bound is thirty, and a
  // long batch holding the store would wall every other writer out
  // and then get its own lock taken over as stale. Releasing
  // between units is not enough on its own, because the gap is
  // far shorter than a contender's retry and the batch would
  // almost always win its own lock back, so a batch that has run
  // a while pauses briefly with the lock free. Each unit still
  // refreshes from the true tail inside its lock before it is
  // judged, whoever wrote in between.
  proposeBatch(units: BatchUnit[]): Promise<BatchResult> {
    const run = () => this.commitBatch(units);
    const result = this.queue.then(run, run);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async commitBatch(units: BatchUnit[]): Promise<BatchResult> {
    const results: BatchUnitResult[] = [];
    let stopped: string | null = null;
    let lastPause = Date.now();
    for (const [unitIndex, unit] of units.entries()) {
      const id = unit.id ?? String(unitIndex);
      if (stopped !== null) {
        results.push({
          id,
          ok: false,
          stage: "not-attempted",
          reason: stopped,
          deadlinesRegistered: [],
        });
        continue;
      }
      if (Date.now() - lastPause > 200) {
        // The lock is free here. Ten milliseconds is two of a
        // contender's retries, which is what makes the release
        // between units a real chance to write instead of a
        // formality the batch wins back.
        await new Promise((resolve) => setTimeout(resolve, 10));
        lastPause = Date.now();
      }
      let outcome: BatchUnitResult;
      try {
        outcome = this.withLock(() => this.commitUnitLocked(id, unit));
      } catch (caught) {
        if (caught instanceof LockTimeoutError) {
          outcome = {
            id,
            ok: false,
            stage: "lock",
            reason: caught.message,
            deadlinesRegistered: [],
          };
        } else {
          throw caught;
        }
      }
      results.push(outcome);
      if (
        !outcome.ok &&
        (outcome.stage === "append" || outcome.stage === "persist" || outcome.stage === "lock")
      ) {
        stopped =
          outcome.stage === "append"
            ? `the batch stopped at unit "${id}" because its append failed and the log's tail is uncertain`
            : outcome.stage === "persist"
              ? `the batch stopped at unit "${id}" because a sidecar book would not persist`
              : `the batch stopped at unit "${id}" because another writer held the store lock past the timeout`;
      }
    }
    return { units: results, version: this.version };
  }

  private commitUnitLocked(id: string, unit: BatchUnit): BatchUnitResult {
    this.refreshFromDisk();
    const registered: string[] = [];
    for (const [index, decl] of (unit.deadlines ?? []).entries()) {
      let outcome: { ok: boolean; reason?: string };
      try {
        outcome = this.registerDeadlineLocked(decl);
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught);
        return {
          id,
          ok: false,
          stage: "persist",
          index,
          name: decl.name,
          reason: `the deadline book would not persist, and no transition of this unit was judged: ${message}`,
          deadlinesRegistered: registered,
        };
      }
      if (!outcome.ok) {
        return {
          id,
          ok: false,
          stage: "deadline",
          index,
          name: decl.name,
          reason: outcome.reason ?? `deadline "${decl.name}" was refused`,
          deadlinesRegistered: registered,
        };
      }
      registered.push(decl.name);
    }
    const staged = { ...this.state };
    let version = this.version;
    let seq = this.seq;
    const records: LogRecord[] = [];
    const stagedObligationNames = new Set<string>();
    for (const [index, item] of unit.transitions.entries()) {
      let outcome: ProposeResult;
      try {
        outcome = this.stageTransition(
          staged,
          version,
          seq,
          item.seat,
          item.transition,
          item.payload,
          item.baseVersion,
          item.token,
          stagedObligationNames,
        );
      } catch (caught) {
        // A guard or apply that throws refuses its unit as data,
        // with the error named. The staging is discarded whole,
        // so the throw cannot leave half the unit anywhere.
        const message = caught instanceof Error ? caught.message : String(caught);
        return {
          id,
          ok: false,
          stage: "transition",
          index,
          name: item.transition,
          reason: `transition "${item.transition}" threw: ${message}`,
          deadlinesRegistered: registered,
        };
      }
      if (!outcome.ok) {
        return {
          id,
          ok: false,
          stage: "transition",
          index,
          name: item.transition,
          reason: outcome.reason,
          deadlinesRegistered: registered,
        };
      }
      records.push(outcome.record);
      version = outcome.record.version;
      seq = outcome.record.seq;
    }
    try {
      this.appendRecords(records);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      return {
        id,
        ok: false,
        stage: "append",
        reason: `the append failed and the log may or may not hold this unit: ${message}`,
        deadlinesRegistered: registered,
      };
    }
    this.state = staged;
    this.version = version;
    this.seq = seq;
    for (const record of records) this.noteObligations(record);
    try {
      for (const record of records) this.markSatisfied(record);
    } catch (caught) {
      // The records are in the log; only the bookkeeping failed.
      // Saying so, with the records attached, is what keeps the
      // caller from retrying landed work or reading a stack trace
      // as "nothing ran". Effects still schedule: they are due for
      // versions that exist, whatever the deadline book did.
      for (const record of records) this.scheduleEffects(record);
      const message = caught instanceof Error ? caught.message : String(caught);
      return {
        id,
        ok: false,
        stage: "persist",
        reason: `the unit landed and the deadline book would not persist behind it: ${message}`,
        deadlinesRegistered: registered,
        records,
      };
    }
    for (const record of records) this.scheduleEffects(record);
    return { id, ok: true, deadlines: registered, records };
  }

  private noteObligations(record: LogRecord): void {
    for (const obligation of record.obligations ?? []) {
      if (typeof obligation?.name === "string") this.obligationNames.add(obligation.name);
    }
  }

  // Why a transition's obligations cannot stand, or null when they
  // can. Every check here is a state the fold would otherwise have
  // to report forever: a duty with no seat, a seat nobody declared,
  // a due instant no clock can read, a deposit transition that does
  // not exist, and a name already used. Names stay unique across
  // the whole log on purpose. Deadline names get freed on
  // resolution and the discharge guard then needs stamps to tell
  // one session's death from another's under a reused name; an
  // obligation's name is its identity in every later reading, so
  // the log keeps it for good.
  private obligationProblem(transitionName: string, declared: unknown, stagedObligationNames: Set<string> = new Set(), declaredAt?: string): string | null {
    if (!Array.isArray(declared)) {
      return `transition "${transitionName}" obligations must be a list`;
    }
    const inThisRecord = new Set<string>();
    for (const raw of declared) {
      const o = raw as Partial<ObligationDecl> | null;
      if (typeof o !== "object" || o === null) {
        return `transition "${transitionName}" declares an obligation that is not an object`;
      }
      if (typeof o.name !== "string" || o.name.trim() === "") {
        return `transition "${transitionName}" declares an obligation with no name`;
      }
      if (this.obligationNames.has(o.name) || stagedObligationNames.has(o.name) || inThisRecord.has(o.name)) {
        return `obligation "${o.name}" already stands in the log; a name is an obligation's identity and the log does not reuse it`;
      }
      inThisRecord.add(o.name);
      if (typeof o.seat !== "string" || o.seat.trim() === "") {
        return `obligation "${o.name}" has no seat; work that belongs to nobody cannot be written, so name the seat that owes it`;
      }
      if (!(o.seat in this.config.seats)) {
        return `obligation "${o.name}" names seat "${o.seat}", which the configuration does not declare`;
      }
      if (typeof o.dueAt !== "string" || Number.isNaN(Date.parse(o.dueAt))) {
        return `obligation "${o.name}" has an unparseable dueAt`;
      }
      const dueProblem = instantProblem(`obligation "${o.name}" dueAt`, o.dueAt);
      if (dueProblem) return dueProblem;
      // The step fields, when an obligation carries them. A step
      // without its task, a consequence that says to check an
      // artifact nobody named, a start the due instant already
      // precedes: each one is an expectation the fold would have to
      // report as broken forever, so the commit refuses it here,
      // where the writer can still fix the declaration.
      if (o.task !== undefined && (typeof o.task !== "string" || o.task.trim() === "")) {
        return `obligation "${o.name}" carries an empty task`;
      }
      if (o.step !== undefined && (typeof o.step !== "string" || o.step.trim() === "")) {
        return `obligation "${o.name}" carries an empty step`;
      }
      if (o.step !== undefined && o.task === undefined) {
        return `obligation "${o.name}" declares step "${o.step}" with no task; a step belongs to declared work or it is a loose deadline`;
      }
      if (o.startsAt !== undefined) {
        const problem = instantProblem(`obligation "${o.name}" startsAt`, o.startsAt);
        if (problem) return problem;
        if (parseInstant(o.dueAt)! <= parseInstant(o.startsAt)!) {
          return `obligation "${o.name}" falls due at or before startsAt; work cannot owe evidence before it starts`;
        }
      }
      if (o.consequence !== undefined && (typeof o.consequence !== "string" || o.consequence.trim() === "")) {
        return `obligation "${o.name}" carries an empty consequence`;
      }
      if (o.artifact !== undefined && (typeof o.artifact !== "string" || o.artifact.trim() === "")) {
        return `obligation "${o.name}" carries an empty artifact`;
      }
      if (o.consequence === "check-artifact-first" && o.artifact === undefined) {
        return `obligation "${o.name}" says to check the artifact first and names no artifact to check`;
      }
      if (
        o.maxInitialSilenceMinutes !== undefined &&
        (typeof o.maxInitialSilenceMinutes !== "number" ||
          !Number.isFinite(o.maxInitialSilenceMinutes) ||
          o.maxInitialSilenceMinutes <= 0)
      ) {
        return `obligation "${o.name}" declares a ceiling on initial silence that is not a positive number of minutes`;
      }
      if (!Array.isArray(o.awaiting) || o.awaiting.length === 0) {
        return `obligation "${o.name}" awaits no deposit transition; a duty nothing can close is not an obligation`;
      }
      for (const transition of o.awaiting) {
        if (!(transition in this.config.transitions)) {
          return `obligation "${o.name}" awaits undeclared transition "${transition}"`;
        }
      }
      for (const transition of o.successor?.transitions ?? []) {
        if (!(transition in this.config.transitions)) {
          return `obligation "${o.name}" names undeclared successor transition "${transition}"`;
        }
      }
      if (o.successor && (!Array.isArray(o.successor.transitions) || o.successor.transitions.length === 0)) {
        return `obligation "${o.name}" declares a successor with no transitions`;
      }
    }
    // Steps are judged as the work they belong to, not one by one.
    // Rising instants, one start, one ceiling, and the short net:
    // when the embedder declared a ceiling on initial silence, the
    // first step has to fall inside it, counted from startsAt when
    // the work carries one and from this very declaration
    // otherwise. The guard cannot judge that second basis, because
    // a guard never sees the record's stamp, and the declaration
    // with no startsAt is exactly the one that used to write three
    // days and replace the watcher's net with an alibi. Without a
    // declared ceiling nothing here changes.
    const byTask = new Map<string, ObligationDecl[]>();
    for (const raw of declared as ObligationDecl[]) {
      if (raw.task === undefined) continue;
      if (raw.step === undefined) {
        return `obligation "${raw.name}" names task "${raw.task}" with no step; work obligations are steps, and a loose duty beside them would read as one more expectation nobody placed`;
      }
      byTask.set(raw.task, [...(byTask.get(raw.task) ?? []), raw]);
    }
    for (const [task, steps] of byTask) {
      const stepNames = new Set<string>();
      for (let i = 0; i < steps.length; i += 1) {
        const step = steps[i];
        if (stepNames.has(step.step!)) return `work "${task}" declares step "${step.step}" twice`;
        stepNames.add(step.step!);
        if (i > 0 && parseInstant(step.dueAt)! <= parseInstant(steps[i - 1].dueAt)!) {
          return `work "${task}" steps do not rise: step "${step.step}" is due at or before step "${steps[i - 1].step}", so the later expectation would swallow the earlier one`;
        }
        if (step.startsAt !== steps[0].startsAt) {
          return `work "${task}" steps disagree about startsAt; one piece of work starts once`;
        }
        if (step.maxInitialSilenceMinutes !== steps[0].maxInitialSilenceMinutes) {
          return `work "${task}" steps disagree about the ceiling on initial silence`;
        }
      }
      const ceiling = steps[0].maxInitialSilenceMinutes;
      if (ceiling !== undefined) {
        const basis = steps[0].startsAt ?? declaredAt;
        if (basis !== undefined) {
          const silenceMs = parseInstant(steps[0].dueAt)! - parseInstant(basis)!;
          if (silenceMs <= 0) {
            return `work "${task}" first step "${steps[0].step}" falls due at or before ${steps[0].startsAt ? "startsAt" : "its own declaration"}; work cannot owe evidence before it starts, and work that already started declares its startsAt`;
          }
          if (silenceMs > ceiling * 60000) {
            return initialSilenceRefusal(task, steps[0].step!, silenceMs, ceiling, steps[0].startsAt ? "startsAt" : "its declaration");
          }
        }
      }
    }
    return null;
  }

  // Register a deadline against the current version. Refusals come
  // back as data, like proposal refusals: a name still held by an
  // open deadline, an undeclared transition, a seat the expiry
  // transition does not allow, or a due time that does not parse.
  // A name whose previous deadline already resolved (satisfied or
  // expired) is free again: re-registering it replaces the resolved
  // record with the new declaration, so a relaunched front gets a
  // live deadline of its own instead of running unguarded behind a
  // name the book refuses forever.
  registerDeadline(decl: DeadlineDecl): { ok: boolean; reason?: string } {
    try {
      return this.withLock(() => this.registerDeadlineLocked(decl));
    } catch (caught) {
      if (caught instanceof LockTimeoutError) return { ok: false, reason: caught.message };
      throw caught;
    }
  }

  private registerDeadlineLocked(decl: DeadlineDecl): { ok: boolean; reason?: string } {
    // The duplicate-name check reads the merged book, so a name
    // another process registered is refused here too, not silently
    // overwritten by this instance's stale snapshot at persist time.
    // Only an OPEN entry holds its name: a resolved entry
    // (satisfied or expired) releases it, and the set below
    // replaces that record with the new declaration.
    this.refreshDeadlinesFromDisk();
    const existing = this.dlBook.get(decl.name);
    if (existing && existing.status === "open") {
      return { ok: false, reason: `deadline "${decl.name}" is already registered and still open` };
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
    // Deadlines registered by other processes are this check's
    // business too: adopt them from the disk book before scanning.
    this.withLock(() => this.refreshDeadlinesFromDisk());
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
    // Merge before writing, under the lock: the file this replaces
    // may carry registrations and resolutions this instance has not
    // seen, and a whole-file rewrite from memory alone would drop
    // them. The write itself is atomic (temp file plus rename), so
    // no reader ever meets the book half written.
    this.withLock(() => {
      this.refreshDeadlinesFromDisk();
      const all: Record<string, DeadlineRecord> = {};
      for (const [k, v] of this.dlBook) all[k] = v;
      atomicWriteFileSync(this.dlPath as string, JSON.stringify(all, null, 2) + "\n");
      const stat = statSync(this.dlPath as string);
      this.dlStamp = `${stat.size}:${stat.mtimeMs}`;
    });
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
    // Another process may have recorded this key since it was
    // scheduled here; look at the disk book before running, so the
    // idempotency the book promises holds across processes too.
    this.withLock(() => this.refreshEffectsFromDisk());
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
      // Merge before writing, under the lock, for the same reason
      // persistDeadlines does: before this fix, six processes
      // recording effects against one log left only the last
      // writer's keys in the book, and the lost keys made the next
      // boot re-run effects that had in fact already run.
      this.withLock(() => {
        this.refreshEffectsFromDisk();
        this.fxBook.set(key, entry);
        const all: Record<string, EffectRunRecord> = {};
        for (const [k, v] of this.fxBook) all[k] = v;
        atomicWriteFileSync(this.fxPath as string, JSON.stringify(all, null, 2) + "\n");
      });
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
        metaOf(record),
      );
      version = record.version;
    }
    return { state, version };
  }
}
