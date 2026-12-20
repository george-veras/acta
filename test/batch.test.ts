import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Acta, Log, defineActa } from "../src/index.ts";

// The batch contract, tested where it can break: the fold is paid
// once however many acts travel, a unit lands whole or not at all
// (including behind a throw), deadlines persist before guards run,
// and the one uncertain failure stops the batch by name instead of
// guessing at later versions. The tests count applies and read the
// log; they never assert on time, because time only proves the
// machine that ran them.

let applies = 0;
let deadlineBookPath = "";

interface Work {
  tasks: Record<string, string>;
}

const config = defineActa({
  slices: {
    work: {
      schema: {
        type: "object",
        required: ["tasks"],
        additionalProperties: false,
        properties: { tasks: { type: "object" } },
      },
      initial: { tasks: {} },
    },
  },
  transitions: {
    declare: {
      slice: "work",
      seats: ["coordinator"],
      input: {
        type: "object",
        required: ["task"],
        additionalProperties: false,
        properties: { task: { type: "string", minLength: 1 } },
      },
      guard: (slice, payload) => {
        const work = slice as Work;
        const task = (payload as { task: string }).task;
        if (task in work.tasks) return `task "${task}" is already declared`;
        // A guard may legitimately read the deadline book from
        // disk; the batch must have persisted the unit's deadlines
        // before this runs, or every guarded declaration refuses.
        if (task.startsWith("guarded-")) {
          const book = existsSync(deadlineBookPath)
            ? (JSON.parse(readFileSync(deadlineBookPath, "utf8")) as Record<string, unknown>)
            : {};
          if (!(`dl-${task}` in book)) return `no deadline in the book for "${task}"`;
        }
        return true;
      },
      apply: (slice, payload) => {
        applies += 1;
        const work = slice as Work;
        return { tasks: { ...work.tasks, [(payload as { task: string }).task]: "declared" } };
      },
    },
    deposit: {
      slice: "work",
      seats: ["coordinator"],
      input: {
        type: "object",
        required: ["task"],
        additionalProperties: false,
        properties: { task: { type: "string", minLength: 1 } },
      },
      guard: (slice, payload) => {
        const work = slice as Work;
        const task = (payload as { task: string }).task;
        return work.tasks[task] === "declared" ? true : `task "${task}" is not open`;
      },
      apply: (slice, payload) => {
        applies += 1;
        const work = slice as Work;
        const task = (payload as { task: string }).task;
        if (task === "boom") throw new Error("the apply exploded");
        return { tasks: { ...work.tasks, [task]: "deposited" } };
      },
    },
    missed: {
      slice: "work",
      seats: ["coordinator"],
      input: { type: "object" },
      apply: (slice) => slice,
    },
  },
  seats: { coordinator: {} },
});

function tempLog(): { dir: string; logPath: string } {
  const dir = mkdtempSync(join(tmpdir(), "acta-batch-"));
  return { dir, logPath: join(dir, "log.jsonl") };
}

function deadline(task: string) {
  return {
    name: `dl-${task}`,
    dueAt: "2027-01-01T00:00:00.000Z",
    awaiting: "deposit",
    matchPayload: { task },
    expiryTransition: "missed",
    seat: "coordinator",
  };
}

test("a batch folds the log once, however many acts it carries", async () => {
  const { dir, logPath } = tempLog();
  try {
    const seed = new Acta(config, { logPath });
    for (let i = 0; i < 30; i++) {
      await seed.propose("coordinator", "declare", { task: `seed-${i}` });
    }
    applies = 0;
    const acta = new Acta(config, { logPath });
    assert.equal(applies, 30, "the boot folds the thirty existing records");
    const outcome = await acta.proposeBatch(
      Array.from({ length: 20 }, (_, i) => ({
        id: `task-${i}`,
        transitions: [
          { seat: "coordinator", transition: "declare", payload: { task: `task-${i}` } },
          { seat: "coordinator", transition: "deposit", payload: { task: `task-${i}` } },
        ],
      })),
    );
    assert.ok(outcome.units.every((unit) => unit.ok));
    // Thirty for the boot, forty for the acts themselves, and not
    // one apply more: no unit re-folded anything. One process per
    // act would have paid the growing fold forty times.
    assert.equal(applies, 70);
    assert.equal(outcome.version, 70);
    const records = new Log(logPath).readAll();
    assert.equal(records.length, 70);
    records.forEach((record, index) => {
      assert.equal(record.seq, index + 1);
      assert.equal(record.version, index + 1);
      assert.equal(record.baseVersion, index);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a refused unit leaves nothing in the log and does not stop the batch", async () => {
  const { dir, logPath } = tempLog();
  try {
    const acta = new Acta(config, { logPath });
    const outcome = await acta.proposeBatch([
      {
        id: "half",
        transitions: [
          { seat: "coordinator", transition: "declare", payload: { task: "half" } },
          // The deposit names a task nobody declared, so item two
          // refuses. Item one must not survive it.
          { seat: "coordinator", transition: "deposit", payload: { task: "ghost" } },
        ],
      },
      {
        id: "whole",
        transitions: [
          { seat: "coordinator", transition: "declare", payload: { task: "whole" } },
          { seat: "coordinator", transition: "deposit", payload: { task: "whole" } },
        ],
      },
    ]);
    const [half, whole] = outcome.units;
    assert.equal(half.ok, false);
    if (!half.ok) {
      assert.equal(half.stage, "transition");
      assert.equal(half.index, 1);
      assert.equal(half.name, "deposit");
      assert.match(half.reason, /ghost/);
    }
    assert.equal(whole.ok, true);
    const records = new Log(logPath).readAll();
    assert.deepEqual(
      records.map((record) => (record.payload as { task: string }).task),
      ["whole", "whole"],
      "the refused declaration never reached the log, and versions stayed contiguous",
    );
    assert.equal(outcome.version, 2);
    // The state the instance holds agrees with the log, not with
    // the discarded staging.
    assert.deepEqual((acta.read("work").value as Work).tasks, { whole: "deposited" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an apply that throws refuses its unit whole, as data", async () => {
  const { dir, logPath } = tempLog();
  try {
    const acta = new Acta(config, { logPath });
    const outcome = await acta.proposeBatch([
      {
        id: "boom",
        transitions: [
          { seat: "coordinator", transition: "declare", payload: { task: "boom" } },
          { seat: "coordinator", transition: "deposit", payload: { task: "boom" } },
        ],
      },
      {
        id: "after",
        transitions: [{ seat: "coordinator", transition: "declare", payload: { task: "after" } }],
      },
    ]);
    assert.equal(outcome.units[0].ok, false);
    if (!outcome.units[0].ok) assert.match(outcome.units[0].reason, /threw: the apply exploded/);
    assert.equal(outcome.units[1].ok, true);
    assert.equal(new Log(logPath).readAll().length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("deadlines persist before the guard runs, and a refused unit names its orphans", async () => {
  const { dir, logPath } = tempLog();
  deadlineBookPath = logPath + ".deadlines.json";
  try {
    const acta = new Acta(config, { logPath });
    const outcome = await acta.proposeBatch([
      {
        id: "guarded-ok",
        deadlines: [deadline("guarded-ok")],
        transitions: [
          { seat: "coordinator", transition: "declare", payload: { task: "guarded-ok" } },
          { seat: "coordinator", transition: "deposit", payload: { task: "guarded-ok" } },
        ],
      },
      {
        id: "guarded-orphan",
        deadlines: [deadline("guarded-orphan")],
        transitions: [
          { seat: "coordinator", transition: "declare", payload: { task: "guarded-orphan" } },
          { seat: "coordinator", transition: "deposit", payload: { task: "ghost" } },
        ],
      },
    ]);
    assert.equal(outcome.units[0].ok, true, "the guard found the deadline in the book on disk");
    assert.equal(acta.deadlineStatus("dl-guarded-ok"), "satisfied");
    const orphan = outcome.units[1];
    assert.equal(orphan.ok, false);
    if (!orphan.ok) assert.deepEqual(orphan.deadlinesRegistered, ["dl-guarded-orphan"]);
    assert.equal(acta.deadlineStatus("dl-guarded-orphan"), "open");
    // The retry the result was written for: omit the named orphan,
    // fix the cause, and the unit lands against the deadline that
    // was already guarding it.
    const retry = await acta.proposeBatch([
      {
        id: "guarded-orphan",
        transitions: [
          { seat: "coordinator", transition: "declare", payload: { task: "guarded-orphan" } },
          { seat: "coordinator", transition: "deposit", payload: { task: "guarded-orphan" } },
        ],
      },
    ]);
    assert.equal(retry.units[0].ok, true);
    assert.equal(acta.deadlineStatus("dl-guarded-orphan"), "satisfied");
  } finally {
    deadlineBookPath = "";
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a deadline refusal refuses its unit before any transition is judged", async () => {
  const { dir, logPath } = tempLog();
  try {
    const acta = new Acta(config, { logPath });
    assert.ok(acta.registerDeadline(deadline("taken")).ok);
    const outcome = await acta.proposeBatch([
      {
        id: "taken",
        deadlines: [deadline("taken")],
        transitions: [{ seat: "coordinator", transition: "declare", payload: { task: "taken" } }],
      },
    ]);
    const unit = outcome.units[0];
    assert.equal(unit.ok, false);
    if (!unit.ok) {
      assert.equal(unit.stage, "deadline");
      assert.equal(unit.name, "dl-taken");
    }
    assert.equal(new Log(logPath).readAll().length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed append stops the batch and names what never ran", async () => {
  const { dir, logPath } = tempLog();
  try {
    const acta = new Acta(config, { logPath });
    await acta.propose("coordinator", "declare", { task: "seed" });
    // The write itself fails, injected at the log: a read-only
    // file would not prove this on a machine running as root.
    (acta as unknown as { log: Log }).log.appendMany = () => {
      throw new Error("ENOSPC: no space left on device");
    };
    const outcome = await acta.proposeBatch([
      { id: "first", transitions: [{ seat: "coordinator", transition: "declare", payload: { task: "first" } }] },
      { id: "second", transitions: [{ seat: "coordinator", transition: "declare", payload: { task: "second" } }] },
    ]);
    const [first, second] = outcome.units;
    assert.equal(first.ok, false);
    if (!first.ok) assert.equal(first.stage, "append");
    assert.equal(second.ok, false);
    if (!second.ok) {
      assert.equal(second.stage, "not-attempted");
      assert.match(second.reason, /first/);
    }
    assert.equal(outcome.version, 1, "no version was guessed past the uncertain tail");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a batch sees another writer's commits and takes the true next version", async () => {
  const { dir, logPath } = tempLog();
  try {
    const acta = new Acta(config, { logPath });
    const other = new Acta(config, { logPath });
    await other.propose("coordinator", "declare", { task: "theirs" });
    const outcome = await acta.proposeBatch([
      {
        id: "mine",
        transitions: [
          // Judged against the true tail: this declaration exists,
          // so the unit refuses instead of duplicating it.
          { seat: "coordinator", transition: "declare", payload: { task: "theirs" } },
        ],
      },
      { id: "fresh", transitions: [{ seat: "coordinator", transition: "declare", payload: { task: "fresh" } }] },
    ]);
    assert.equal(outcome.units[0].ok, false);
    assert.equal(outcome.units[1].ok, true);
    if (outcome.units[1].ok) assert.equal(outcome.units[1].records[0].version, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the CLI applies a document from stdin and exits by what landed", async () => {
  const { dir, logPath } = tempLog();
  try {
    const configPath = join(dir, "config.ts");
    writeFileSync(
      configPath,
      `export default {
        slices: { work: { schema: { type: "object" }, initial: { tasks: {} } } },
        transitions: {
          declare: {
            slice: "work", seats: ["coordinator"],
            input: { type: "object", required: ["task"], properties: { task: { type: "string" } } },
            guard: (slice, payload) => payload.task in slice.tasks ? "duplicate" : true,
            apply: (slice, payload) => ({ tasks: { ...slice.tasks, [payload.task]: "declared" } }),
          },
        },
        seats: { coordinator: {} },
      };\n`,
    );
    const cli = new URL("../src/cli.ts", import.meta.url).pathname;
    const run = (document: unknown) => {
      try {
        const stdout = execFileSync(
          process.execPath,
          [cli, "batch", "--config", configPath, "--log", logPath, "--file", "-"],
          { input: JSON.stringify(document), encoding: "utf8" },
        );
        return { code: 0, stdout };
      } catch (caught) {
        const error = caught as { status: number; stdout: string; stderr: string };
        return { code: error.status, stdout: error.stdout, stderr: error.stderr };
      }
    };
    const good = run({
      units: [
        { id: "a", transitions: [{ seat: "coordinator", transition: "declare", payload: { task: "a" } }] },
        { id: "b", transitions: [{ seat: "coordinator", transition: "declare", payload: { task: "b" } }] },
      ],
    });
    assert.equal(good.code, 0);
    assert.equal(JSON.parse(good.stdout).version, 2);
    const partial = run({
      units: [
        { id: "a-again", transitions: [{ seat: "coordinator", transition: "declare", payload: { task: "a" } }] },
        { id: "c", transitions: [{ seat: "coordinator", transition: "declare", payload: { task: "c" } }] },
      ],
    });
    assert.equal(partial.code, 1, "a refused unit is a nonzero exit, with the document still whole");
    const parsed = JSON.parse(partial.stdout);
    assert.equal(parsed.units[0].ok, false);
    assert.equal(parsed.units[1].ok, true);
    const malformed = run({ units: [{ id: "x", transitions: [{ seat: "coordinator" }] }] });
    assert.equal(malformed.code, 2);
    assert.equal(new Log(logPath).readAll().length, 3, "the malformed document committed nothing");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an unchanged log is not parsed again per unit, and an external deadline is still seen", async () => {
  const { dir, logPath } = tempLog();
  try {
    const seed = new Acta(config, { logPath });
    for (let i = 0; i < 10; i++) await seed.propose("coordinator", "declare", { task: `s-${i}` });
    const acta = new Acta(config, { logPath });
    let reads = 0;
    const log = (acta as unknown as { log: Log }).log;
    const original = log.readAll.bind(log);
    log.readAll = () => {
      reads += 1;
      return original();
    };
    // Another process registers a deadline, which appends nothing.
    // The batch deposits that work, and the book must say satisfied,
    // or the next clock act expires finished work as missed.
    const other = new Acta(config, { logPath });
    assert.ok(other.registerDeadline(deadline("external")).ok);
    const outcome = await acta.proposeBatch([
      {
        id: "external",
        transitions: [
          { seat: "coordinator", transition: "declare", payload: { task: "external" } },
          { seat: "coordinator", transition: "deposit", payload: { task: "external" } },
        ],
      },
      ...Array.from({ length: 9 }, (_, i) => ({
        id: `u-${i}`,
        transitions: [{ seat: "coordinator", transition: "declare", payload: { task: `u-${i}` } }],
      })),
    ]);
    assert.ok(outcome.units.every((unit) => unit.ok));
    assert.equal(reads, 0, "ten units over an unchanged log parse it zero times");
    assert.equal(acta.deadlineStatus("dl-external"), "satisfied");
    assert.deepEqual(await acta.checkDeadlines(), []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("effects land after the batch, and the contract says units do not see them", async () => {
  const { dir, logPath } = tempLog();
  try {
    const withEffect = defineActa({
      ...config,
      effects: [
        {
          name: "audit",
          reads: "work",
          after: ["declare"],
          seat: "coordinator",
          run: async (context) => {
            const task = (context.record.payload as { task: string }).task;
            await context.emit("deposit", { task });
          },
        },
      ],
    });
    const acta = new Acta(withEffect, { logPath });
    const outcome = await acta.proposeBatch([
      { id: "a", transitions: [{ seat: "coordinator", transition: "declare", payload: { task: "a" } }] },
      { id: "b", transitions: [{ seat: "coordinator", transition: "declare", payload: { task: "b" } }] },
    ]);
    assert.equal(outcome.version, 2, "the batch's own tail, before effects");
    await acta.settle();
    assert.equal(acta.currentVersion, 4, "both effects landed after, together");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a seat token is judged inside the unit, and a torn tail names its line", async () => {
  const { dir, logPath } = tempLog();
  try {
    const guarded = defineActa({
      ...config,
      seats: { coordinator: { token: "the-token" } },
    });
    const acta = new Acta(guarded, { logPath });
    const outcome = await acta.proposeBatch([
      {
        id: "wrong",
        transitions: [
          { seat: "coordinator", transition: "declare", payload: { task: "wrong" }, token: "the-token" },
          { seat: "coordinator", transition: "deposit", payload: { task: "wrong" }, token: "nope" },
        ],
      },
    ]);
    assert.equal(outcome.units[0].ok, false);
    assert.equal(new Log(logPath).readAll().length, 0, "the whole unit stayed out");
    writeFileSync(logPath, '{"seq":1}\n{"seq":2,"payl');
    assert.throws(() => new Log(logPath).readAll(), /line 2 is not valid JSON/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a sidecar that will not persist stops the batch with the landed records attached", async () => {
  const { dir, logPath } = tempLog();
  try {
    const acta = new Acta(config, { logPath });
    assert.ok(acta.registerDeadline(deadline("done")).ok);
    const internals = acta as unknown as { persistDeadlines: () => void };
    internals.persistDeadlines = () => {
      throw new Error("ENOSPC: no space left on device");
    };
    const outcome = await acta.proposeBatch([
      {
        id: "done",
        transitions: [
          { seat: "coordinator", transition: "declare", payload: { task: "done" } },
          { seat: "coordinator", transition: "deposit", payload: { task: "done" } },
        ],
      },
      { id: "later", transitions: [{ seat: "coordinator", transition: "declare", payload: { task: "later" } }] },
    ]);
    const [done, later] = outcome.units;
    assert.equal(done.ok, false);
    if (!done.ok) {
      assert.equal(done.stage, "persist");
      assert.equal(done.records?.length, 2, "the caller can see the work landed");
    }
    if (!later.ok) assert.equal(later.stage, "not-attempted");
    assert.equal(new Log(logPath).readAll().length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the CLI delivers a large result whole through a pipe", async () => {
  const { dir, logPath } = tempLog();
  try {
    const configPath = join(dir, "config.ts");
    writeFileSync(
      configPath,
      `export default {
        slices: { work: { schema: { type: "object" }, initial: { tasks: {} } } },
        transitions: {
          declare: {
            slice: "work", seats: ["coordinator"],
            input: { type: "object", required: ["task"], properties: { task: { type: "string" }, note: { type: "string" } } },
            apply: (slice, payload) => ({ tasks: { ...slice.tasks, [payload.task]: "declared" } }),
          },
        },
        seats: { coordinator: {} },
      };\n`,
    );
    const cli = new URL("../src/cli.ts", import.meta.url).pathname;
    const document = {
      units: Array.from({ length: 60 }, (_, i) => ({
        id: `task-${i}`,
        transitions: [
          {
            seat: "coordinator",
            transition: "declare",
            payload: { task: `task-${i}`, note: "x".repeat(8000) },
          },
        ],
      })),
    };
    const stdout = execFileSync(
      process.execPath,
      [cli, "batch", "--config", configPath, "--log", logPath, "--file", "-"],
      { input: JSON.stringify(document), encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
    );
    assert.ok(stdout.length > 300_000, "the result is larger than a pipe buffer");
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.units.length, 60);
    assert.ok(parsed.units.every((unit: { ok: boolean }) => unit.ok));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
