import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Acta, Log, type ProposeResult } from "../src/index.ts";
import { agoraBoard } from "../src/agora.ts";
import { renderAgoraHtml } from "../src/agora-page.ts";
import { applyRecord, emptyExploredState, subjectOfPayload } from "../src/explore.ts";
import config, { type Waits } from "../examples/waits.ts";

// The operation's waits as state (examples/waits.ts): the guard
// refusals, the fold after a declare and resolve cycle, the
// re-declaration of a resolved id, and the Agora board carrying
// the open waits with their age basis.

const GATE = {
  wait: "app-review",
  kind: "portao-externo",
  unlock: "the store approves the review",
  expiresAt: "2026-12-15T21:58:00Z",
  detail: "submitted 2026-11-30",
};

const CALL = {
  wait: "vendor-call",
  kind: "gargalo-george",
  unlock: "George calls the vendor",
  since: "2026-12-02T07:58:00Z",
  expiresAt: "2026-12-31T19:00:00Z",
};

function clocked(logPath?: string): Acta {
  let tick = Date.parse("2026-12-11T12:00:00.000Z");
  return new Acta(config, { ...(logPath ? { logPath } : {}), now: () => new Date((tick += 60_000)) });
}

function reasonOf(result: ProposeResult): string {
  return "reason" in result && typeof result.reason === "string" ? result.reason : "";
}

function waitsOf(acta: Acta): Waits {
  return acta.read("waits").value as Waits;
}

function declare(acta: Acta, payload: Record<string, unknown>): Promise<ProposeResult> {
  return acta.propose("coordinator", "waitDeclared", payload);
}

function resolve(acta: Acta, wait: string, resolution: string): Promise<ProposeResult> {
  return acta.propose("coordinator", "waitResolved", { wait, resolution });
}

test("a declaration opens the wait with the record's own seq and instant", async () => {
  const acta = clocked();
  const result = await declare(acta, GATE);
  assert.equal(result.ok, true, reasonOf(result));
  assert.deepEqual(waitsOf(acta), {
    open: [{ ...GATE, declaredSeq: 1, declaredAt: "2026-12-11T12:01:00.000Z" }],
    resolved: [],
  });
  assert.ok(result.ok && result.record?.at === "2026-12-11T12:01:00.000Z");
});

test("a second declaration while the wait is open is refused", async () => {
  const acta = clocked();
  await declare(acta, GATE);
  const twice = await declare(acta, { ...GATE, unlock: "something else" });
  assert.equal(twice.ok, false);
  assert.match(reasonOf(twice), /guard refused: wait "app-review" is already open/);
  assert.equal(waitsOf(acta).open.length, 1);
  assert.equal(waitsOf(acta).open[0].unlock, GATE.unlock);
});

test("an unknown kind and a missing or empty unlock are refused by the guard", async () => {
  const acta = clocked();
  const kind = await declare(acta, { ...GATE, kind: "gargalo-alguem" });
  assert.equal(kind.ok, false);
  assert.match(
    reasonOf(kind),
    /guard refused: unknown wait kind "gargalo-alguem" \(kinds: portao-externo, gargalo-george, gargalo-deco, ambiente, estacionada-por-decisao-do-george\)/,
  );
  const { unlock: _unlock, ...noUnlock } = GATE;
  const missing = await declare(acta, noUnlock);
  assert.equal(missing.ok, false);
  assert.match(reasonOf(missing), /guard refused: wait "app-review" names no unlock/);
  const empty = await declare(acta, { ...GATE, unlock: "   " });
  assert.equal(empty.ok, false);
  assert.match(reasonOf(empty), /guard refused: wait "app-review" names no unlock/);
  assert.deepEqual(waitsOf(acta), { open: [], resolved: [] });
});

test("resolving a wait never declared, or one already resolved, is refused", async () => {
  const acta = clocked();
  const ghost = await resolve(acta, "ghost", "nothing to clear");
  assert.equal(ghost.ok, false);
  assert.match(reasonOf(ghost), /guard refused: wait "ghost" was never declared/);

  await declare(acta, GATE);
  const first = await resolve(acta, "app-review", "approved");
  assert.equal(first.ok, true, reasonOf(first));
  const again = await resolve(acta, "app-review", "approved twice");
  assert.equal(again.ok, false);
  assert.match(reasonOf(again), /guard refused: wait "app-review" is already resolved/);
  assert.equal(waitsOf(acta).resolved.length, 1);
});

test("a declare and resolve cycle moves the wait from open to resolved with its own stamps", async () => {
  const acta = clocked();
  await declare(acta, GATE);
  await declare(acta, CALL);
  const done = await resolve(acta, "app-review", "approved by the store");
  assert.equal(done.ok, true, reasonOf(done));
  assert.deepEqual(waitsOf(acta), {
    open: [{ ...CALL, declaredSeq: 2, declaredAt: "2026-12-11T12:02:00.000Z" }],
    resolved: [
      {
        wait: "app-review",
        resolution: "approved by the store",
        resolvedSeq: 3,
        resolvedAt: "2026-12-11T12:03:00.000Z",
      },
    ],
  });
});

test("a resolved id may be declared again as a new wait", async () => {
  const acta = clocked();
  await declare(acta, GATE);
  await resolve(acta, "app-review", "approved");
  const reborn = await declare(acta, { ...GATE, detail: "a second submission" });
  assert.equal(reborn.ok, true, reasonOf(reborn));
  const waits = waitsOf(acta);
  assert.equal(waits.open.length, 1);
  assert.equal(waits.open[0].detail, "a second submission");
  assert.equal(waits.open[0].declaredSeq, 3);
  assert.equal(waits.resolved.length, 1);
  const twice = await declare(acta, GATE);
  assert.match(reasonOf(twice), /wait "app-review" is already open/);
});

test("replay folds the same stamps the commit path folded", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-waits-"));
  try {
    const logPath = join(dir, "operation.jsonl");
    const acta = clocked(logPath);
    await declare(acta, GATE);
    await declare(acta, CALL);
    await resolve(acta, "app-review", "approved");
    const replayed = Acta.replay(config, new Log(logPath).readAll());
    assert.deepEqual(replayed.state.waits, waitsOf(acta));
    const reopened = new Acta(config, { logPath });
    assert.deepEqual(reopened.read("waits").value, waitsOf(acta));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the Agora board carries the open waits with their age basis, and the page lists them above the work", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-waits-"));
  try {
    const logPath = join(dir, "operation.jsonl");
    const acta = clocked(logPath);
    await declare(acta, GATE);
    await declare(acta, CALL);
    await declare(acta, { wait: "cleared", kind: "ambiente", unlock: "the network returns" });
    await resolve(acta, "cleared", "the network returned");
    const records = new Log(logPath).readAll();

    const board = agoraBoard(records);
    assert.deepEqual(board.waits, [
      {
        wait: "vendor-call",
        kind: "gargalo-george",
        since: "2026-12-02T07:58:00Z",
        sinceBasis: "since",
        expiresAt: "2026-12-31T19:00:00Z",
        unlock: "George calls the vendor",
        declaredSeq: 2,
      },
      {
        wait: "app-review",
        kind: "portao-externo",
        since: "2026-12-11T12:01:00.000Z",
        sinceBasis: "declaredAt",
        expiresAt: "2026-12-15T21:58:00Z",
        unlock: "the store approves the review",
        declaredSeq: 1,
      },
    ]);

    const page = renderAgoraHtml(logPath, records);
    assert.ok(page.includes('id="agora-waits"'), "the Waits section is missing");
    assert.ok(
      page.indexOf('id="agora-waits"') < page.indexOf('id="agora-tasks"'),
      "the Waits section must stand above the Work section",
    );
    assert.ok(page.includes('record.slice === "waits"'), "the page script derives no waits");

    // The explorer's generic fold keys each wait as its own subject.
    assert.equal(subjectOfPayload({ wait: "vendor-call" }), "vendor-call");
    const explored = records.reduce(applyRecord, emptyExploredState());
    assert.deepEqual(Object.keys(explored.slices.waits.subjects).sort(), [
      "app-review",
      "cleared",
      "vendor-call",
    ]);
    assert.equal(explored.slices.waits.subjects.cleared.transition, "waitResolved");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
