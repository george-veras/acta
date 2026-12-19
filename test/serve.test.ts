import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { get } from "node:http";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { copyFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { serveLog } from "../src/serve.ts";
import { inspectLog, renderInspectHtml } from "../src/inspect.ts";
import { exploreLogLive, renderExploreHtml } from "../src/explore.ts";
import { Log, type LogRecord } from "../src/log.ts";

// The live reading surface: the server holds no state, so a
// fetch after the log grows must show the new entry. That
// second fetch is the live proof the front stands on.

function record(
  seq: number,
  transition: string,
  seat: string,
  payload: unknown,
  slice = "sessions",
): LogRecord {
  return {
    seq,
    version: seq,
    at: `2026-12-08T10:0${seq}:00.000Z`,
    seat,
    transition,
    slice,
    payload,
    baseVersion: seq - 1,
  };
}

function lineOf(rec: LogRecord): string {
  return JSON.stringify(rec) + "\n";
}

async function baseUrl(server: ReturnType<typeof serveLog>): Promise<string> {
  if (!server.listening) {
    await new Promise<void>((resolve) => server.once("listening", resolve));
  }
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

test("the served inspector page folds the log fresh on every request", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-serve-"));
  const logPath = join(dir, "operation.jsonl");
  writeFileSync(
    logPath,
    lineOf(record(1, "deposit", "launcher", { session: "alpha", head: "aaa" })) +
      lineOf(record(2, "verified", "verifier", { session: "alpha" })),
    "utf8",
  );
  const server = serveLog(
    logPath,
    (path) => {
      const folded = inspectLog(path);
      return { html: renderInspectHtml(folded), entries: folded.entries };
    },
    0,
  );
  try {
    const base = await baseUrl(server);
    const first = await fetch(`${base}/`);
    assert.equal(first.status, 200);
    const firstBody = await first.text();
    assert.ok(firstBody.includes("alpha"));
    assert.ok(firstBody.includes("served at"));
    assert.ok(firstBody.includes("2 entries, folded fresh"));

    appendFileSync(
      logPath,
      lineOf(record(3, "deposit", "launcher", { session: "beta", head: "bbb" })),
      "utf8",
    );
    const second = await fetch(`${base}/`);
    assert.equal(second.status, 200);
    const secondBody = await second.text();
    assert.ok(secondBody.includes("beta"));
    assert.ok(secondBody.includes("3 entries, folded fresh"));
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the served explorer page is live too, and other paths are 404", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-serve-"));
  const logPath = join(dir, "operation.jsonl");
  writeFileSync(
    logPath,
    lineOf(record(1, "deposit", "launcher", { session: "alpha", head: "aaa" })),
    "utf8",
  );
  const server = serveLog(
    logPath,
    (path) => {
      const records = new Log(path).readAll();
      return { html: renderExploreHtml(path, records), entries: records.length };
    },
    0,
  );
  try {
    const base = await baseUrl(server);
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    const body = await page.text();
    assert.ok(body.includes("acta explore"));
    assert.ok(body.includes("served at"));
    const missing = await fetch(`${base}/elsewhere`);
    assert.equal(missing.status, 404);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the served explorer in live form carries the poller and the fresh fold", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-serve-"));
  const logPath = join(dir, "operation.jsonl");
  writeFileSync(
    logPath,
    lineOf(record(1, "deposit", "launcher", { session: "alpha", head: "aaa" })) +
      lineOf(record(2, "verified", "verifier", { session: "alpha" })),
    "utf8",
  );
  const server = serveLog(
    logPath,
    (path) => {
      const records = new Log(path).readAll();
      return { html: exploreLogLive(path), entries: records.length };
    },
    0,
  );
  try {
    const base = await baseUrl(server);
    const first = await fetch(`${base}/`);
    assert.equal(first.status, 200);
    const firstBody = await first.text();
    // The live machinery rides the served page: the pollable
    // data element, the poll cadence and the live line.
    assert.ok(firstBody.includes('id="acta-data"'));
    assert.ok(firstBody.includes("const LIVE_HEARTBEAT_MS = 5000"));
    assert.ok(firstBody.includes("live: connecting, page served"));
    assert.ok(firstBody.includes("2 entries, folded fresh"));

    appendFileSync(
      logPath,
      lineOf(record(3, "deposit", "launcher", { session: "beta", head: "bbb" })),
      "utf8",
    );
    const second = await fetch(`${base}/`);
    assert.equal(second.status, 200);
    const secondBody = await second.text();
    // The page a poll fetches is the fresh fold: the new
    // entry is in the pollable data, newest in the log, and
    // the served line counts it.
    assert.ok(secondBody.includes("beta"));
    assert.ok(secondBody.includes("3 entries, folded fresh"));
    const dataAt = secondBody.indexOf('id="acta-data"');
    assert.ok(secondBody.indexOf('"seq":3', dataAt) > dataAt);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the CLI serve form stays up and answers (the wiring, end to end)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-serve-"));
  const logPath = join(dir, "operation.jsonl");
  writeFileSync(
    logPath,
    lineOf(record(1, "deposit", "launcher", { session: "alpha", head: "aaa" })),
    "utf8",
  );
  const port = 8945;
  const child: ChildProcess = spawn(
    process.execPath,
    ["src/cli.ts", "explore", logPath, "--serve", "--port", String(port)],
    { cwd: new URL("..", import.meta.url).pathname },
  );
  try {
    const base = `http://127.0.0.1:${port}`;
    let body = "";
    for (let attempt = 0; attempt < 50 && !body; attempt += 1) {
      try {
        const response = await fetch(`${base}/`);
        if (response.status === 200) body = await response.text();
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    assert.ok(body.includes("acta explore"), "the CLI server never answered");
    assert.ok(body.includes("served at"));
    assert.ok(body.includes("1 entries, folded fresh"));
    // The CLI's explore serve form is the live form.
    assert.ok(body.includes('id="acta-data"'));
    assert.ok(body.includes("const LIVE_HEARTBEAT_MS = 5000"));
  } finally {
    child.kill("SIGTERM");
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a log missing at request time answers 500 and the server stays up", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-serve-"));
  const logPath = join(dir, "absent.jsonl");
  const server = serveLog(
    logPath,
    (path) => {
      const folded = inspectLog(path);
      return { html: renderInspectHtml(folded), entries: folded.entries };
    },
    0,
  );
  try {
    const base = await baseUrl(server);
    const gone = await fetch(`${base}/`);
    assert.equal(gone.status, 500);
    const goneBody = await gone.text();
    assert.ok(goneBody.includes("no log at"));

    writeFileSync(
      logPath,
      lineOf(record(1, "deposit", "launcher", { session: "alpha", head: "aaa" })),
      "utf8",
    );
    const back = await fetch(`${base}/`);
    assert.equal(back.status, 200);
    assert.ok((await back.text()).includes("alpha"));
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the state contract: /state.json serves the fold in an envelope, fresh on every request", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-serve-"));
  const logPath = join(dir, "operation.jsonl");
  writeFileSync(
    logPath,
    lineOf(record(1, "deposit", "launcher", { session: "alpha", head: "aaa" })),
    "utf8",
  );
  const server = serveLog(
    logPath,
    (path) => {
      const folded = inspectLog(path);
      return { html: renderInspectHtml(folded), entries: folded.entries };
    },
    0,
    (path) => {
      const folded = inspectLog(path);
      const { records: _records, ...state } = folded;
      return { entries: folded.entries, state };
    },
  );
  try {
    const base = await baseUrl(server);
    const first = await (await fetch(`${base}/state.json`)).json();
    assert.equal(first.logPath, logPath);
    assert.equal(first.entries, 1);
    assert.equal(typeof first.servedAt, "string");
    assert.equal(first.state.sessions[0].session, "alpha");
    appendFileSync(logPath, lineOf(record(2, "verified", "verifier", { session: "alpha" })), "utf8");
    const second = await (await fetch(`${base}/state.json`)).json();
    assert.equal(second.entries, 2);
    assert.equal(second.state.sessions[0].verdict, "verified");
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("without a state folder the contract routes are 404, like any other path", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-serve-"));
  const logPath = join(dir, "operation.jsonl");
  writeFileSync(logPath, lineOf(record(1, "deposit", "launcher", { session: "alpha" })), "utf8");
  const server = serveLog(
    logPath,
    (path) => {
      const folded = inspectLog(path);
      return { html: renderInspectHtml(folded), entries: folded.entries };
    },
    0,
  );
  try {
    const base = await baseUrl(server);
    assert.equal((await fetch(`${base}/state.json`)).status, 404);
    assert.equal((await fetch(`${base}/events`)).status, 404);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the events stream sends the state on connect and pushes the new fold when the log grows", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-serve-"));
  const logPath = join(dir, "operation.jsonl");
  writeFileSync(
    logPath,
    lineOf(record(1, "deposit", "launcher", { session: "alpha", head: "aaa" })),
    "utf8",
  );
  const server = serveLog(
    logPath,
    (path) => {
      const folded = inspectLog(path);
      return { html: renderInspectHtml(folded), entries: folded.entries };
    },
    0,
    (path) => {
      const folded = inspectLog(path);
      const { records: _records, ...state } = folded;
      return { entries: folded.entries, state };
    },
  );
  const controller = new AbortController();
  try {
    const base = await baseUrl(server);
    const response = await fetch(`${base}/events`, { signal: controller.signal });
    assert.equal(response.headers.get("content-type"), "text/event-stream");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const readUntil = async (needle: string): Promise<void> => {
      const deadline = Date.now() + 5000;
      while (!buffer.includes(needle)) {
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${needle}; got: ${buffer}`);
        const { value, done } = await reader.read();
        if (done) throw new Error("the events stream closed early");
        buffer += decoder.decode(value, { stream: true });
      }
    };
    await readUntil('"entries":1');
    appendFileSync(logPath, lineOf(record(2, "verified", "verifier", { session: "alpha" })), "utf8");
    await readUntil('"entries":2');
    assert.ok(buffer.includes('"verdict":"verified"'));
  } finally {
    controller.abort();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the events envelope carries the caller's extra fields, records and surface for the explorer", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-serve-"));
  const logPath = join(dir, "operation.jsonl");
  writeFileSync(
    logPath,
    lineOf(record(1, "deposit", "launcher", { session: "alpha", head: "aaa" })),
    "utf8",
  );
  const server = serveLog(
    logPath,
    (path) => {
      const folded = inspectLog(path);
      return { html: renderInspectHtml(folded), entries: folded.entries };
    },
    0,
    (path) => {
      const folded = inspectLog(path);
      const { records: _records, ...state } = folded;
      return { entries: folded.entries, state };
    },
    () => ({ records: [{ seq: 1 }], surface: "abc123" }),
  );
  try {
    const base = await baseUrl(server);
    const state = (await (await fetch(`${base}/state.json`)).json()) as {
      records?: unknown;
      surface?: string;
    };
    assert.equal(state.surface, "abc123");
    assert.deepEqual(state.records, [{ seq: 1 }]);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the /caminhos route: the trails from the records file beside the log, its empty state, its refusal, the other routes as before", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-caminhos-"));
  const logPath = join(dir, "operation.jsonl");
  const recordsPath = join(dir, "caminhos.json");
  writeFileSync(logPath, lineOf(record(1, "deposit", "launcher", { session: "alpha", head: "aaa" })), "utf8");
  copyFileSync(new URL("./fixtures/caminhos-seed.json", import.meta.url), recordsPath);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child: ChildProcess = spawn(
    process.execPath,
    ["src/cli.ts", "explore", logPath, "--serve", "--port", String(port)],
    { cwd: new URL("..", import.meta.url).pathname, stdio: "ignore" },
  );
  const base = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let i = 0; i < 100 && !ready; i++) {
      try {
        ready = (await fetch(`${base}/agora`)).ok;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    assert.ok(ready, "the serve form came up");
    const page = await fetch(`${base}/caminhos`);
    assert.equal(page.status, 200);
    const html = await page.text();
    for (const slug of ["caminho-critico", "caminho-maquina", "caminho-firma"]) {
      assert.match(html, new RegExp(`data-slug="${slug}"`));
    }
    assert.match(html, /composedAt <strong class="cm-composed">2026-12-12T19:04:18Z<\/strong>/);
    assert.ok(html.includes(recordsPath), "the source line names the file");
    assert.match(html, /data-retired="true"/);
    assert.match(html, /name="acta-surface" content="[0-9a-f]{16}"/);
    assert.match(html, /3 entries/);
    // The other routes answer as before.
    const root = await fetch(`${base}/`);
    assert.equal(root.status, 200);
    assert.match(await root.text(), /name="acta-surface"/);
    const agora = await fetch(`${base}/agora`);
    assert.equal(agora.status, 200);
    assert.match(await agora.text(), /<h1>acta agora<\/h1>/);
    const state = (await (await fetch(`${base}/state.json`)).json()) as Record<string, unknown>;
    assert.deepEqual(Object.keys(state).sort(), ["entries", "logPath", "records", "servedAt", "state", "surface"]);
    assert.equal(state.entries, 1);
    const controller = new AbortController();
    const events = await fetch(`${base}/events`, { signal: controller.signal });
    assert.equal(events.status, 200);
    const first = await events.body!.getReader().read();
    assert.ok(new TextDecoder().decode(first.value).startsWith("data: {"));
    controller.abort();
    // A missing file: the named empty state, still 200.
    unlinkSync(recordsPath);
    const missing = await fetch(`${base}/caminhos`);
    assert.equal(missing.status, 200);
    const missingHtml = await missing.text();
    assert.match(missingHtml, /data-state="missing"/);
    assert.ok(missingHtml.includes(`No records file at <code>${recordsPath}</code>: no trails are claimed.`));
    assert.doesNotMatch(missingHtml, /data-slug="caminho-/);
    // A malformed file: the named refusal, still 200, other routes untouched.
    writeFileSync(recordsPath, "{ not json", "utf8");
    const refused = await fetch(`${base}/caminhos`);
    assert.equal(refused.status, 200);
    const refusedHtml = await refused.text();
    assert.match(refusedHtml, /data-state="refused"/);
    assert.match(refusedHtml, /does not read: the file is not valid JSON/);
    assert.equal((await fetch(`${base}/agora`)).status, 200);
  } finally {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the /epicos route: the board from the records file beside the log, bars on first paint, its empty state, its refusals, the other routes as before", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-epicos-"));
  const logPath = join(dir, "operation.jsonl");
  const recordsPath = join(dir, "epicos.json");
  writeFileSync(logPath, lineOf(record(1, "deposit", "launcher", { session: "alpha", head: "aaa" })), "utf8");
  copyFileSync(new URL("./fixtures/epicos-fixture.json", import.meta.url), recordsPath);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child: ChildProcess = spawn(
    process.execPath,
    ["src/cli.ts", "explore", logPath, "--serve", "--port", String(port)],
    { cwd: new URL("..", import.meta.url).pathname, stdio: "ignore" },
  );
  const base = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let i = 0; i < 100 && !ready; i++) {
      try {
        ready = (await fetch(`${base}/agora`)).ok;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
    assert.ok(ready, "the serve form came up");
    const page = await fetch(`${base}/epicos`);
    assert.equal(page.status, 200);
    const html = await page.text();
    const firstPaint = html.slice(0, html.indexOf("<script"));
    assert.deepEqual(
      [...firstPaint.matchAll(/data-slug="([^"]+)"/g)].map((m) => m[1]),
      ["sofia-intake", "receita-checkout", "lancamento", "guia-conexao"],
    );
    assert.match(firstPaint, /class="ep-fill" style="width:60%"><\/span><\/span> <span class="ep-frac">12\/20 pousadas · 60%/);
    assert.match(firstPaint, /class="ep-fill" style="width:50%"><\/span><\/span> <span class="ep-frac">7\/14 pousadas · 50%/);
    assert.ok(firstPaint.includes('<p class="ep-verdict">40 frentes em 4 epicos, 25 pousadas; esta ordem é a prioridade de disparo.</p>'));
    assert.match(firstPaint, /composedAt <strong class="ep-composed">2026-12-12T20:00:00Z<\/strong>/);
    assert.ok(firstPaint.includes(recordsPath), "the source line names the file");
    assert.equal(firstPaint.split('data-motivo="true"').length - 1, 2);
    assert.match(html, /name="acta-surface" content="[0-9a-f]{16}"/);
    // The other routes answer as before.
    const root = await fetch(`${base}/`);
    assert.equal(root.status, 200);
    assert.match(await root.text(), /name="acta-surface"/);
    const agora = await fetch(`${base}/agora`);
    assert.equal(agora.status, 200);
    assert.match(await agora.text(), /<h1>acta agora<\/h1>/);
    const caminhos = await fetch(`${base}/caminhos`);
    assert.equal(caminhos.status, 200);
    assert.match(await caminhos.text(), /data-state="missing"/);
    const state = (await (await fetch(`${base}/state.json`)).json()) as Record<string, unknown>;
    assert.deepEqual(Object.keys(state).sort(), ["entries", "logPath", "records", "servedAt", "state", "surface"]);
    assert.equal(state.entries, 1);
    const controller = new AbortController();
    const events = await fetch(`${base}/events`, { signal: controller.signal });
    assert.equal(events.status, 200);
    const first = await events.body!.getReader().read();
    assert.ok(new TextDecoder().decode(first.value).startsWith("data: {"));
    controller.abort();
    // A row that does not sum: the named refusal naming the row, still 200.
    const bad = JSON.parse(readFileSync(recordsPath, "utf8"));
    bad.rows[1].fila = 3;
    writeFileSync(recordsPath, JSON.stringify(bad), "utf8");
    const rowRefused = await fetch(`${base}/epicos`);
    assert.equal(rowRefused.status, 200);
    const rowRefusedHtml = await rowRefused.text();
    assert.ok(rowRefusedHtml.includes('data-state="refused" data-row="row 2 (receita-checkout)"'));
    assert.ok(rowRefusedHtml.includes("row 2 (receita-checkout): the states sum to 9 but total reads 6"));
    assert.doesNotMatch(rowRefusedHtml.slice(0, rowRefusedHtml.indexOf("<script")), /class="ep-row"/);
    // A missing file: the named empty state, still 200.
    unlinkSync(recordsPath);
    const missing = await fetch(`${base}/epicos`);
    assert.equal(missing.status, 200);
    const missingHtml = await missing.text();
    assert.ok(missingHtml.includes(`No records file at <code>${recordsPath}</code>: no board is claimed.`));
    assert.doesNotMatch(missingHtml.slice(0, missingHtml.indexOf("<script")), /data-slug=/);
    // A malformed file: the named refusal, still 200, other routes untouched.
    writeFileSync(recordsPath, "{ not json", "utf8");
    const refused = await fetch(`${base}/epicos`);
    assert.equal(refused.status, 200);
    assert.match(await refused.text(), /data-state="refused">The records file at <code>[^<]+<\/code> does not read: the file is not valid JSON/);
    assert.equal((await fetch(`${base}/agora`)).status, 200);
    assert.equal((await fetch(`${base}/caminhos`)).status, 200);
  } finally {
    child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

// The heartbeat: while a client holds the events stream the server
// pings it on a fixed cadence, log changed or not, as a named event
// carrying the serving instant and the entry count; a change still
// pushes at once as the unnamed envelope, its shape untouched.
function heartbeatServe(logPath: string, heartbeatMs: number) {
  return serveLog(
    logPath,
    (path) => {
      const folded = inspectLog(path);
      return { html: renderInspectHtml(folded), entries: folded.entries };
    },
    0,
    (path) => {
      const folded = inspectLog(path);
      const { records: _records, ...state } = folded;
      return { entries: folded.entries, state };
    },
    undefined,
    undefined,
    { heartbeatMs },
  );
}

interface StreamEvent {
  name: string;
  data: Record<string, unknown>;
}

async function readEvents(base: string, signal: AbortSignal) {
  const response = await fetch(`${base}/events`, { signal });
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const complete = (): StreamEvent[] =>
    buffer.split("\n\n").slice(0, -1).map((block) => {
      const lines = block.split("\n");
      const name = lines.find((line) => line.startsWith("event: "))?.slice(7) ?? "message";
      const data = JSON.parse(lines.find((line) => line.startsWith("data: "))?.slice(6) ?? "{}");
      return { name, data };
    });
  return async (until: (events: StreamEvent[]) => boolean, ms = 5000): Promise<StreamEvent[]> => {
    const deadline = Date.now() + ms;
    while (!until(complete())) {
      if (Date.now() > deadline) throw new Error(`timed out; got: ${buffer}`);
      const { value, done } = await reader.read();
      if (done) throw new Error("the events stream closed early");
      buffer += decoder.decode(value, { stream: true });
    }
    return complete();
  };
}

test("the events stream pings on the cadence over a still log, each ping named and distinct from a change", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-serve-"));
  const logPath = join(dir, "operation.jsonl");
  writeFileSync(logPath, lineOf(record(1, "deposit", "launcher", { session: "alpha", head: "aaa" })), "utf8");
  const server = heartbeatServe(logPath, 150);
  const controller = new AbortController();
  try {
    const base = await baseUrl(server);
    const started = Date.now();
    const read = await readEvents(base, controller.signal);
    const events = await read((all) => all.filter((event) => event.name === "ping").length >= 3);
    const elapsed = Date.now() - started;
    assert.equal(events[0].name, "message", "the connect envelope is not the first event");
    assert.equal(events.filter((event) => event.name === "message").length, 1, "a still log pushed a change");
    const pings = events.filter((event) => event.name === "ping");
    for (const ping of pings) {
      assert.equal(ping.data.ping, true);
      assert.equal(ping.data.entries, 1, "the ping does not carry the log's entry count");
      assert.ok(!Number.isNaN(Date.parse(String(ping.data.servedAt))), "the ping carries no serving instant");
      assert.ok(!("state" in ping.data), "the ping carries the fold");
    }
    assert.ok(elapsed >= 400, `three pings at 150ms arrived in ${elapsed}ms`);
  } finally {
    controller.abort();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an append still pushes its change envelope at once, not at the next ping, in the envelope's own shape", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-serve-"));
  const logPath = join(dir, "operation.jsonl");
  writeFileSync(logPath, lineOf(record(1, "deposit", "launcher", { session: "alpha", head: "aaa" })), "utf8");
  const server = heartbeatServe(logPath, 60_000);
  const controller = new AbortController();
  try {
    const base = await baseUrl(server);
    const read = await readEvents(base, controller.signal);
    await read((all) => all.length >= 1);
    const appendedAt = Date.now();
    appendFileSync(logPath, lineOf(record(2, "verified", "verifier", { session: "alpha" })), "utf8");
    const events = await read((all) => all.some((event) => event.data.entries === 2));
    assert.ok(Date.now() - appendedAt < 2000, "the change waited for a ping");
    assert.ok(events.every((event) => event.name === "message"), "a ping arrived before the minute cadence");
    const change = events.find((event) => event.data.entries === 2)!;
    assert.deepEqual(Object.keys(change.data), ["logPath", "entries", "servedAt", "state"]);
  } finally {
    controller.abort();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the answer endpoint on the explore serve form: mounted only with --config, its happy path and refusals over HTTP, every other route answering exactly as the serve without it", async () => {
  const { Acta } = await import("../src/store.ts");
  const { default: decisionsConfig } = await import("../examples/decisions.ts");
  const { answerPost, send } = await import("./answer-http.ts");
  const dir = mkdtempSync(join(tmpdir(), "acta-answer-serve-"));
  const logPath = join(dir, "operation.jsonl");
  const acta = new Acta(decisionsConfig, { logPath });
  const options = [{ id: "online", label: "Online" }, { id: "hall", label: "Town hall" }];
  for (const [transition, payload] of [
    ["decisionDeclared", { decision: "venue", question: "Where?", options, suggested: "online" }],
    ["decisionDeclared", { decision: "kept", question: "Kept?", options }],
    ["decisionAnswered", { decision: "kept", option: "hall", answeredAt: "2026-12-11T10:00:00.000Z" }],
  ] as const) {
    assert.ok((await acta.propose("coordinator", transition, payload)).ok);
  }
  const cwd = new URL("..", import.meta.url).pathname;
  const spawnServe = (port: number, extra: string[]): ChildProcess =>
    spawn(process.execPath, ["src/cli.ts", "explore", logPath, "--serve", "--port", String(port), ...extra], { cwd, stdio: "ignore" });
  const plainPort = 20000 + Math.floor(Math.random() * 10000);
  const answerPort = plainPort + 10000;
  const plain = spawnServe(plainPort, []);
  const answering = spawnServe(answerPort, ["--config", "examples/decisions.ts"]);
  const plainBase = `http://127.0.0.1:${plainPort}`;
  const base = `http://127.0.0.1:${answerPort}`;
  const unserved = (html: string) =>
    html
      .replace(/<p class="meta">served at [^<]*<\/p>/g, "")
      .replace(/page served [^<]*/g, "page served")
      // The embedded ETag carries the serving process's boot, so
      // it is the act of serving, not the page, like the line above.
      .replace(/<meta name="acta-etag" content='[^']*'>\n/g, "");
  try {
    for (const target of [plainBase, base]) {
      let ready = false;
      for (let i = 0; i < 100 && !ready; i++) {
        try {
          ready = (await fetch(`${target}/agora`)).ok;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      assert.ok(ready, `the serve at ${target} came up`);
    }
    // The route set answers exactly as the serve without the endpoint.
    for (const route of ["/", "/agora", "/caminhos", "/epicos", "/state.json"]) {
      const a = await send(plainBase, "GET", route);
      const b = await send(base, "GET", route);
      assert.equal(b.status, a.status, `${route} status`);
      assert.equal(b.headers["content-type"], a.headers["content-type"], `${route} type`);
      if (route === "/state.json") {
        const strip = (j: Record<string, unknown> | null) => ({ ...j, servedAt: null });
        assert.deepEqual(strip(b.json), strip(a.json), "/state.json carries the same envelope");
      } else if (route === "/agora") {
        assert.equal(unserved(b.text).replace('"answer":"/agora/answer"', '"answer":null'), unserved(a.text), "/agora differs only by the answer path");
      } else {
        assert.equal(unserved(b.text), unserved(a.text), `${route} body`);
      }
    }
    const firstEvent = (target: string) =>
      new Promise<string>((resolve, reject) => {
        const req = get(`${target}/events`, (res) => {
          res.once("data", (chunk: Buffer) => {
            resolve(chunk.toString("utf8"));
            req.destroy();
          });
        });
        req.on("error", reject);
      });
    const [plainEvent, answerEvent] = await Promise.all([firstEvent(plainBase), firstEvent(base)]);
    assert.ok(plainEvent.startsWith("data: ") && answerEvent.startsWith("data: "), "/events opens with the envelope on both");
    const keys = (event: string) => Object.keys(JSON.parse(event.slice(6))).sort();
    assert.deepEqual(keys(answerEvent), keys(plainEvent), "/events carries the same envelope");
    // The endpoint is absent without --config.
    assert.equal((await answerPost(plainBase, { decision: "venue", option: "hall" })).status, 404);
    // The page with the endpoint names it; the first paint is read-only.
    const agora = (await send(base, "GET", "/agora")).text;
    assert.ok(agora.includes('"answer":"/agora/answer"'));
    assert.ok(agora.includes('data-decision="venue" data-state="open"'));
    assert.ok(agora.includes('data-decision="kept" data-state="answered"'));
    // Refusals over HTTP on the real serve form.
    const getAnswer = await send(base, "GET", "/agora/answer");
    assert.equal(getAnswer.status, 405);
    assert.equal(getAnswer.json?.refusal, "method-not-allowed");
    const foreign = await answerPost(base, { decision: "venue", option: "hall" }, { origin: "https://evil.example" });
    assert.equal(foreign.status, 403);
    assert.equal(foreign.json?.refusal, "foreign-origin");
    const unknown = await answerPost(base, { decision: "nope", option: "hall" });
    assert.equal(unknown.json?.refusal, "unknown-decision");
    const again = await answerPost(base, { decision: "kept", option: "online" });
    assert.equal(again.json?.refusal, "already-answered");
    const outside = await answerPost(base, { decision: "venue", option: "moon" });
    assert.equal(outside.json?.refusal, "option-outside-set");
    // The happy path from the page's own origin: the fold reads it.
    const answered = await answerPost(base, { decision: "venue", option: "hall" }, { referer: `${base}/agora` });
    assert.equal(answered.status, 200, answered.text);
    assert.ok(String(answered.json?.html).includes('data-decision="venue" data-state="answered"'));
    const after = (await send(base, "GET", "/agora")).text;
    assert.ok(after.includes('data-decision="venue" data-state="answered"'), "the next /agora reads venue answered from the log");
    const last = new Log(logPath).readAll().at(-1)!;
    assert.equal(last.transition, "decisionAnswered");
    assert.equal(last.seat, "coordinator");
  } finally {
    plain.kill();
    answering.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

// The weight of a live page: the clock refetches every heartbeat,
// so unchanged inputs must answer 304 with no body, and a body
// that does travel must travel gzipped to a client that accepts
// it. Raw http here, because fetch would decompress quietly and
// hide exactly what this test measures.
test("conditional polls and gzip: unchanged inputs cost no body, changed ones travel packed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-serve-"));
  const logPath = join(dir, "operation.jsonl");
  const bulk = "history that does not change between heartbeats ".repeat(400);
  writeFileSync(
    logPath,
    lineOf(record(1, "deposit", "launcher", { session: "alpha", head: "aaa" })),
    "utf8",
  );
  const server = serveLog(
    logPath,
    (path) => {
      const records = new Log(path).readAll();
      const sessions = records
        .map((r) => String((r.payload as Record<string, unknown>).session))
        .join(" ");
      return {
        html: `<html><head><title>t</title></head><body>${sessions} ${bulk}</body></html>`,
        entries: records.length,
      };
    },
    0,
    (path) => {
      const folded = inspectLog(path);
      return { entries: folded.entries, state: { entries: folded.entries } };
    },
  );
  const raw = (base: string, route: string, headers: Record<string, string> = {}) =>
    new Promise<{ status: number; headers: Record<string, unknown>; body: Buffer }>((resolve, reject) => {
      get(`${base}${route}`, { headers }, (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }),
        );
      }).on("error", reject);
    });
  try {
    const base = await baseUrl(server);
    const first = await raw(base, "/");
    assert.equal(first.status, 200);
    const tag = String(first.headers.etag ?? "");
    assert.ok(tag.startsWith('W/"'), "the page carries a weak ETag over its inputs");
    assert.ok(
      first.body.toString("utf8").includes(`<meta name="acta-etag" content='${tag}'>`),
      "the tag rides in the page, so the first poll is already conditional",
    );
    assert.equal(first.headers["content-encoding"], undefined, "no gzip to a client that did not ask");

    const still = await raw(base, "/", { "if-none-match": tag });
    assert.equal(still.status, 304, "unchanged inputs answer 304");
    assert.equal(still.body.length, 0, "and the 304 carries no body at all");

    const packed = await raw(base, "/", { "accept-encoding": "gzip, deflate" });
    assert.equal(packed.headers["content-encoding"], "gzip");
    assert.ok(packed.body.length < first.body.length / 2, "the packed page is far smaller on the wire");
    assert.equal(String(packed.headers["content-length"]), String(packed.body.length));

    const state = await raw(base, "/state.json");
    const stateTag = String(state.headers.etag ?? "");
    assert.ok(stateTag, "/state.json carries its own tag");
    assert.equal((await raw(base, "/state.json", { "if-none-match": stateTag })).status, 304);

    // The log moves, and every held tag goes stale with it.
    appendFileSync(logPath, lineOf(record(2, "deposit", "launcher", { session: "beta", head: "bbb" })), "utf8");
    const moved = await raw(base, "/", { "if-none-match": tag });
    assert.equal(moved.status, 200, "a moved log fetches in full");
    assert.notEqual(String(moved.headers.etag), tag);
    assert.ok(moved.body.toString("utf8").includes("beta"));
    assert.equal((await raw(base, "/state.json", { "if-none-match": stateTag })).status, 200);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
