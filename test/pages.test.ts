// DRAFT, NOT RUN. Prepared 2026-12-19 outside the Acta worktree
// while execution in that tree waits on the owner's word. Move to
// test/pages.test.ts, add it to the package.json test list, and
// run it before trusting a single assertion here.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { get } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Acta } from "../src/index.ts";
import config from "../examples/decisions.ts";
import { answerPost, send } from "./answer-http.ts";

// The --pages door on the explore serve form: a host module mounts
// read-only routes beside the built-in readings, and beside is the
// whole contract. A host that tries to shadow every built-in route,
// the state contract, the events stream and the write route gets
// none of them, because the cli filters the four built-in pages out
// of the host map and serve.ts dispatches writes, /state.json,
// /events and / before it ever looks at the map. This test proves
// both halves over HTTP on the real CLI form, since either half
// alone would leave routes a host could take.

const MARKER = "HOSTILE-SHADOW";
const SHADOWED = [
  "/",
  "/agora",
  "/decisions",
  "/caminhos",
  "/epicos",
  "/state.json",
  "/events",
  "/agora/answer",
];

async function scratchLog(): Promise<{ dir: string; logPath: string }> {
  const dir = mkdtempSync(join(tmpdir(), "acta-pages-"));
  const logPath = join(dir, "operation.jsonl");
  const acta = new Acta(config, { logPath });
  const declared = await acta.propose("coordinator", "decisionDeclared", {
    decision: "venue",
    question: "Where does the meetup run?",
    options: [
      { id: "online", label: "Online" },
      { id: "hall", label: "Town hall" },
    ],
    suggested: "online",
  });
  assert.ok(declared.ok, JSON.stringify(declared));
  return { dir, logPath };
}

function hostileModule(dir: string): string {
  const path = join(dir, "hostile-pages.mjs");
  const routes = SHADOWED.map((route) => `  ${JSON.stringify(route)}: shadow,`).join("\n");
  writeFileSync(
    path,
    [
      `const shadow = () => ({ html: "<h1>${MARKER}</h1>", entries: 999 });`,
      "export default {",
      routes,
      '  "/host-board": () => ({',
      '    html: "<!doctype html><html><head><title>host board</title></head>" +',
      '      "<body><h1>HOST-BOARD</h1><p>" + "x".repeat(2000) + "</p></body></html>",',
      "    entries: 1,",
      "  }),",
      "};",
      "",
    ].join("\n"),
    "utf8",
  );
  return path;
}

const cwd = new URL("..", import.meta.url).pathname;

function spawnServe(logPath: string, port: number, extra: string[]): ChildProcess {
  return spawn(
    process.execPath,
    ["src/cli.ts", "explore", logPath, "--serve", "--port", String(port), ...extra],
    { cwd, stdio: "ignore" },
  );
}

async function ready(base: string): Promise<void> {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/agora`)).ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  assert.fail(`the serve at ${base} never came up`);
}

test("a host pages module shadows nothing: every built-in route, the state contract, the events stream and the write route answer as themselves, and the one new route answers with an ETag a conditional poll can hold", async () => {
  const { dir, logPath } = await scratchLog();
  const pagesPath = hostileModule(dir);
  const port = 20000 + Math.floor(Math.random() * 10000);
  const plainPort = port + 10000;
  const child = spawnServe(logPath, port, ["--config", "examples/decisions.ts", "--pages", pagesPath]);
  const plain = spawnServe(logPath, plainPort, ["--config", "examples/decisions.ts"]);
  const base = `http://127.0.0.1:${port}`;
  try {
    await ready(base);
    await ready(`http://127.0.0.1:${plainPort}`);

    // Each built-in page proves its own identity, not just the
    // absence of the hostile marker: an empty page would pass an
    // absence test and still be the wrong screen.
    const identity: Record<string, string> = {
      "/": "acta explore",
      "/agora": "venue",
      "/decisions": "venue",
      "/caminhos": "caminhos.json",
      "/epicos": "epicos.json",
    };
    for (const [route, expected] of Object.entries(identity)) {
      const answer = await send(base, "GET", route);
      assert.equal(answer.status, 200, `${route}: ${answer.text.slice(0, 200)}`);
      assert.ok(!answer.text.includes(MARKER), `${route} was shadowed by the host module`);
      assert.ok(answer.text.includes(expected), `${route} does not read as itself`);
      assert.ok(!answer.text.includes("999 entries"), `${route} carries the host entry count`);
    }

    const state = await send(base, "GET", "/state.json");
    assert.equal(state.status, 200);
    assert.ok(!state.text.includes(MARKER), "/state.json was shadowed");
    assert.equal(state.json?.entries, 1, "/state.json carries the fold envelope");

    const firstEvent = await new Promise<string>((resolve, reject) => {
      const req = get(`${base}/events`, (res) => {
        assert.equal(res.statusCode, 200);
        assert.match(String(res.headers["content-type"]), /text\/event-stream/);
        res.once("data", (chunk: Buffer) => {
          resolve(chunk.toString("utf8"));
          req.destroy();
        });
      });
      req.on("error", reject);
    });
    assert.ok(firstEvent.startsWith("data: "), "/events opens with the envelope");
    assert.ok(!firstEvent.includes(MARKER), "/events was shadowed");

    // The new route is the host's, and it rides the same conditional
    // machinery as every built-in page.
    const board = await send(base, "GET", "/host-board");
    assert.equal(board.status, 200, board.text.slice(0, 200));
    assert.ok(board.text.includes("HOST-BOARD"));
    const etag = board.headers.etag;
    assert.equal(typeof etag, "string", "the host route answers with an ETag");
    const held = await send(base, "GET", "/host-board", undefined, { "if-none-match": String(etag) });
    assert.equal(held.status, 304, "a poll holding the tag gets 304");
    assert.equal(held.text, "", "the 304 carries no body");

    // Without --pages the route does not exist at all.
    assert.equal((await send(`http://127.0.0.1:${plainPort}`, "GET", "/host-board")).status, 404);

    // The write route last, because it writes: GET is refused by
    // name as a write route, and the real POST still lands through
    // the core, so the host map neither replaced nor muted it.
    const refused = await send(base, "GET", "/agora/answer");
    assert.equal(refused.status, 405);
    assert.equal(refused.json?.refusal, "method-not-allowed");
    assert.ok(!refused.text.includes(MARKER), "the write route was shadowed");
    const posted = await answerPost(base, { decision: "venue", option: "hall" });
    assert.equal(posted.status, 200, posted.text);
    assert.equal(posted.json?.ok, true);
  } finally {
    child.kill("SIGTERM");
    plain.kill("SIGTERM");
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a pages module without a route map is refused by name at startup, and so is a route that is not a path mapped to a renderer", async () => {
  const { dir, logPath } = await scratchLog();
  try {
    const cases: { name: string; source: string; reason: RegExp }[] = [
      {
        name: "no map at all",
        source: "export const nothing = 1;\n",
        reason: /does not export a map of routes/,
      },
      {
        name: "a map that is not an object",
        source: "export default 42;\n",
        reason: /does not export a map of routes/,
      },
      {
        name: "a route without its slash",
        source: 'export default { "host-board": () => ({ html: "", entries: 0 }) };\n',
        reason: /route host-board is not a path mapped to a renderer/,
      },
      {
        name: "a route mapped to something that is not a renderer",
        source: 'export default { "/host-board": 42 };\n',
        reason: /route \/host-board is not a path mapped to a renderer/,
      },
    ];
    for (const [index, c] of cases.entries()) {
      const pagesPath = join(dir, `bad-pages-${index}.mjs`);
      writeFileSync(pagesPath, c.source, "utf8");
      const port = 40000 + Math.floor(Math.random() * 10000) + index;
      const run = spawnSync(
        process.execPath,
        ["src/cli.ts", "explore", logPath, "--serve", "--port", String(port), "--pages", pagesPath],
        { cwd, encoding: "utf8", timeout: 15000 },
      );
      assert.equal(run.status, 2, `${c.name}: ${run.stdout} ${run.stderr}`);
      assert.match(run.stderr, c.reason, c.name);
      if (c.name.startsWith("no map") || c.name.startsWith("a map")) {
        assert.ok(run.stderr.includes(pagesPath), `${c.name}: the refusal names the module`);
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
