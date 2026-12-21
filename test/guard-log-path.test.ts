import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Acta, defineActa, type GuardContext } from "../src/index.ts";

// The store names where it writes, so a guard that reads the
// deadline book cannot borrow coverage from another log. The
// standing case: a shell staged a task in a draft log, kept the
// environment pointing at the draft, and then declared the same
// task into the real log. The guard here prefers the context and
// falls back to the environment, which is the operation guard's
// own shape, so the test fails the day the context stops carrying
// the destination paths.

type Rec = Record<string, unknown>;

function configWithBookGuard(seen: { context?: GuardContext } = {}) {
  return defineActa({
    slices: { work: { schema: { type: "object" }, initial: { tasks: [] } } },
    transitions: {
      declare: {
        slice: "work",
        seats: ["coordinator"],
        input: { type: "object" },
        guard: (_slice: unknown, payload: unknown, context: GuardContext) => {
          seen.context = context;
          const book =
            context.deadlinesPath ??
            (process.env.ACTA_HOOK_LOG ? process.env.ACTA_HOOK_LOG + ".deadlines.json" : undefined);
          if (!book) return true;
          const entries = existsSync(book)
            ? (JSON.parse(readFileSync(book, "utf8")) as Record<string, Rec>)
            : {};
          const task = (payload as Rec).task as string;
          return entries[task]?.status === "open"
            ? true
            : `no open deadline for ${task} in the book beside the destination log`;
        },
        apply: (slice: unknown, payload: unknown) => ({
          tasks: [...(slice as { tasks: string[] }).tasks, (payload as Rec).task],
        }),
      },
      missed: {
        slice: "work",
        seats: ["watcher"],
        input: { type: "object" },
        apply: (slice: unknown) => slice,
      },
      old: {
        slice: "work",
        seats: ["coordinator"],
        input: { type: "object" },
        guard: (slice: unknown) => (Array.isArray((slice as Rec).tasks) ? true : "no"),
        apply: (slice: unknown) => slice,
      },
    },
    seats: {
      coordinator: { manifest: { transitions: ["declare", "old"] } },
      watcher: { manifest: { transitions: ["missed"] } },
    },
  });
}

function register(acta: Acta, task: string) {
  const r = acta.registerDeadline({
    name: task,
    dueAt: "2027-01-01T00:00:00.000Z",
    awaiting: "declare",
    expiryTransition: "missed",
    seat: "watcher",
  });
  assert.ok(r.ok, JSON.stringify(r));
}

test("coverage borrowed from a draft log does not admit a declaration into the real one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-guard-path-"));
  const draft = join(dir, "draft.jsonl");
  const real = join(dir, "real.jsonl");
  register(new Acta(configWithBookGuard(), { logPath: draft }), "task-a");

  const seen: { context?: GuardContext } = {};
  const acta = new Acta(configWithBookGuard(seen), { logPath: real });
  const before = process.env.ACTA_HOOK_LOG;
  process.env.ACTA_HOOK_LOG = draft;
  try {
    const refused = await acta.propose("coordinator", "declare", { task: "task-a" });
    assert.equal(refused.ok, false, JSON.stringify(refused));
    if (!refused.ok) assert.match(refused.reason, /no open deadline for task-a/);
    assert.equal(seen.context?.logPath, real);
    assert.equal(seen.context?.deadlinesPath, real + ".deadlines.json");

    // The destination's own book is what admits it, environment
    // still pointing at the draft the whole time.
    register(acta, "task-a");
    assert.ok((await acta.propose("coordinator", "declare", { task: "task-a" })).ok);
  } finally {
    if (before === undefined) delete process.env.ACTA_HOOK_LOG;
    else process.env.ACTA_HOOK_LOG = before;
  }
});

test("a custom deadlinesPath travels as itself, and memory names no path", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-guard-path-"));
  const book = join(dir, "elsewhere.json");
  const seen: { context?: GuardContext } = {};
  const acta = new Acta(configWithBookGuard(seen), {
    logPath: join(dir, "real.jsonl"),
    deadlinesPath: book,
  });
  register(acta, "task-b");
  assert.ok((await acta.propose("coordinator", "declare", { task: "task-b" })).ok);
  assert.equal(seen.context?.deadlinesPath, book);

  const memorySeen: { context?: GuardContext } = {};
  const memory = new Acta(configWithBookGuard(memorySeen));
  assert.ok((await memory.propose("coordinator", "declare", { task: "task-c" })).ok);
  assert.equal("logPath" in memorySeen.context!, false);
  assert.equal("deadlinesPath" in memorySeen.context!, false);
  // A guard written before the context keeps ignoring it.
  assert.ok((await memory.propose("coordinator", "old", {})).ok);
});

test("a corrupt deadline book fails with its class and path named", () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-guard-path-"));
  const logPath = join(dir, "real.jsonl");
  writeFileSync(logPath + ".deadlines.json", "{ not json");
  assert.throws(
    () => new Acta(configWithBookGuard(), { logPath }),
    (e: Error) =>
      e.message.includes("the deadlines book at") && e.message.includes(logPath + ".deadlines.json"),
  );
});

test("a batch guard reads the destination book, at the staged version", async () => {
  // The batch moved the one guard call into stageTransition, so
  // this pins both halves of that context together: the paths name
  // the destination store, never the draft the environment still
  // points at, and the version is the staged one, which includes
  // the items before it in the same unit.
  const dir = mkdtempSync(join(tmpdir(), "acta-guard-path-"));
  const draft = join(dir, "draft.jsonl");
  const real = join(dir, "real.jsonl");
  register(new Acta(configWithBookGuard(), { logPath: draft }), "task-d");
  register(new Acta(configWithBookGuard(), { logPath: draft }), "task-e");

  const seen: { context?: GuardContext } = {};
  const acta = new Acta(configWithBookGuard(seen), { logPath: real });
  const before = process.env.ACTA_HOOK_LOG;
  process.env.ACTA_HOOK_LOG = draft;
  const unit = {
    id: "pair",
    transitions: [
      { seat: "coordinator", transition: "declare", payload: { task: "task-d" } },
      { seat: "coordinator", transition: "declare", payload: { task: "task-e" } },
    ],
  };
  try {
    const borrowed = await acta.proposeBatch([unit]);
    assert.equal(borrowed.units[0].ok, false, JSON.stringify(borrowed));
    assert.equal(seen.context?.logPath, real);
    assert.equal(seen.context?.deadlinesPath, real + ".deadlines.json");

    register(acta, "task-d");
    register(acta, "task-e");
    const landed = await acta.proposeBatch([unit]);
    assert.equal(landed.units[0].ok, true, JSON.stringify(landed));
    // The second item's guard saw the version the first item
    // staged, not the instance version the batch started from.
    assert.equal(seen.context?.version, 1);
    assert.equal(landed.version, 2);
  } finally {
    if (before === undefined) delete process.env.ACTA_HOOK_LOG;
    else process.env.ACTA_HOOK_LOG = before;
  }
});
