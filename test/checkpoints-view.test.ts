import { test } from "node:test";
import assert from "node:assert/strict";
import type { LogRecord } from "../src/log.ts";
import { CHECKPOINTS_SCRIPT, sessionCheckpoints } from "../src/checkpoints-view.ts";
import { agoraBoard } from "../src/agora.ts";
import { renderAgoraHtml } from "../src/agora-page.ts";
import { renderExploreHtml } from "../src/explore.ts";

// The declared-versus-hit block. Three sessions: full-hit declared
// three checkpoints and hit all three, partial-hit declared four and
// hit two of them out of declaration order, and undeclared deposited
// and verified with no declaration at all.

function logOf(entries: Array<[string, string, string, Record<string, unknown>]>): LogRecord[] {
  return entries.map(([seat, transition, slice, payload], i) => ({
    seq: i + 1,
    version: i + 1,
    at: `2026-12-12T10:00:${String(i + 1).padStart(2, "0")}.000Z`,
    seat,
    transition,
    slice,
    payload,
    baseVersion: i,
  })) as unknown as LogRecord[];
}

const LOG = logOf([
  ["launcher", "sessionDeclared", "sessions", { session: "full-hit", front: "front-a", checkpoints: ["brief-read", "build-ready", "pr-open"] }],
  ["launcher", "checkpointHit", "sessions", { session: "full-hit", checkpoint: "brief-read" }],
  ["launcher", "sessionDeclared", "sessions", { session: "partial-hit", front: "front-b", checkpoints: ["brief-read", "derivation", "surfaces", "suite-green"] }],
  ["launcher", "checkpointHit", "sessions", { session: "full-hit", checkpoint: "build-ready" }],
  ["launcher", "checkpointHit", "sessions", { session: "partial-hit", checkpoint: "surfaces" }],
  ["coordinator", "actRecorded", "work", { front: "front-a", kind: "note", detail: "noise between hits" }],
  ["launcher", "checkpointHit", "sessions", { session: "partial-hit", checkpoint: "brief-read" }],
  ["launcher", "checkpointHit", "sessions", { session: "full-hit", checkpoint: "pr-open" }],
  ["launcher", "deposit", "sessions", { session: "full-hit", report: "/tmp/r.md", head: "abc" }],
  ["verifier", "verified", "sessions", { session: "full-hit" }],
  ["launcher", "deposit", "sessions", { session: "undeclared", report: "/tmp/u.md", head: "def" }],
  ["verifier", "verified", "sessions", { session: "undeclared" }],
]);

const at = (seq: number) => `2026-12-12T10:00:${String(seq).padStart(2, "0")}.000Z`;

const EXPECTED = [
  {
    session: "full-hit",
    front: "front-a",
    declaredSeq: 1,
    checkpoints: [
      { name: "brief-read", hit: true, seq: 2, at: at(2) },
      { name: "build-ready", hit: true, seq: 4, at: at(4) },
      { name: "pr-open", hit: true, seq: 8, at: at(8) },
    ],
    hitCount: 3,
    declaredCount: 3,
  },
  {
    session: "partial-hit",
    front: "front-b",
    declaredSeq: 3,
    checkpoints: [
      { name: "brief-read", hit: true, seq: 7, at: at(7) },
      { name: "derivation", hit: false, seq: null, at: null },
      { name: "surfaces", hit: true, seq: 5, at: at(5) },
      { name: "suite-green", hit: false, seq: null, at: null },
    ],
    hitCount: 2,
    declaredCount: 4,
  },
];

function scriptForm(): {
  sessionCheckpoints: (records: LogRecord[]) => unknown;
  checkpointsBlockHtml: (view: unknown) => string;
} {
  return new Function(`${CHECKPOINTS_SCRIPT}\nreturn { sessionCheckpoints, checkpointsBlockHtml };`)();
}

test("derivation: declaration order, hit seqs and instants, missing names, counts", () => {
  assert.deepEqual(sessionCheckpoints(LOG), EXPECTED);
});

test("derivation: an undeclared session carries no view", () => {
  assert.ok(!sessionCheckpoints(LOG).some((view) => view.session === "undeclared"));
});

test("derivation: the slice's guards hold on a log written outside the config", () => {
  const odd = logOf([
    ["launcher", "checkpointHit", "sessions", { session: "s", checkpoint: "a" }],
    ["launcher", "sessionDeclared", "sessions", { session: "s", front: "f", checkpoints: ["a", "b", "c"] }],
    ["launcher", "sessionDeclared", "sessions", { session: "s", front: "g", checkpoints: ["x", "y", "z"] }],
    ["launcher", "checkpointHit", "sessions", { session: "s", checkpoint: "zzz" }],
    ["launcher", "checkpointHit", "sessions", { session: "s", checkpoint: "b" }],
    ["launcher", "checkpointHit", "sessions", { session: "s", checkpoint: "b" }],
  ]);
  const [view] = sessionCheckpoints(odd);
  assert.equal(view.front, "f");
  assert.deepEqual(view.checkpoints.map((c) => [c.name, c.seq]), [["a", null], ["b", 5], ["c", null]]);
  assert.equal(view.hitCount, 1);
  assert.deepEqual(scriptForm().sessionCheckpoints(odd), sessionCheckpoints(odd));
});

test("mirror: the page script's derivation equals the typed one on the same records", () => {
  assert.deepEqual(scriptForm().sessionCheckpoints(LOG), sessionCheckpoints(LOG));
});

test("board: agoraBoard carries the same view, and a declared session reads declared", () => {
  const board = agoraBoard(LOG);
  assert.deepEqual(board.declared, sessionCheckpoints(LOG));
  const status = Object.fromEntries(board.sessions.map((s) => [s.name, s.status]));
  assert.deepEqual(status, { "full-hit": "verified", "partial-hit": "declared", undeclared: "verified" });
});

// A page's inline script run against a minimal stand-in for the
// DOM: enough for the scripts to render, so the test reads what
// the page actually writes into its sections.
function fakeElement(): Record<string, unknown> {
  const el: Record<string, unknown> & { children: unknown[] } = {
    innerHTML: "",
    textContent: "",
    disabled: false,
    dataset: {},
    children: [],
    scrollTop: 0,
    classList: { toggle() {}, add() {}, remove() {} },
    appendChild(child: unknown) { el.children.push(child); return child; },
    replaceChildren() { el.children = []; },
    addEventListener() {},
    getBoundingClientRect() { return { top: 0 }; },
    scrollIntoView() {},
  };
  return el;
}

function runPage(html: string, hash = ""): Map<string, Record<string, unknown>> {
  const elements = new Map<string, Record<string, unknown>>();
  const json = /<script type="application\/json" id="acta-data">([\s\S]*?)<\/script>/.exec(html);
  const scripts = [...html.matchAll(/<script>\n([\s\S]*?)<\/script>/g)];
  const body = scripts[scripts.length - 1][1];
  const document = {
    getElementById(id: string) {
      if (!elements.has(id)) {
        const el = fakeElement();
        if (id === "acta-data" && json) el.textContent = json[1];
        elements.set(id, el);
      }
      return elements.get(id);
    },
    createElement: () => fakeElement(),
    addEventListener() {},
  };
  const sandbox: Record<string, unknown> = {
    document,
    window: { location: { href: "http://127.0.0.1/" } },
    location: { hash, pathname: "/", search: "" },
    history: { replaceState() {} },
    setInterval: () => 0,
    setTimeout: () => 0,
    fetch: async () => ({ ok: false }),
    EventSource: class { static CLOSED = 2; readyState = 0; addEventListener() {} close() {} },
    DOMParser: class {},
  };
  new Function(...Object.keys(sandbox), body)(...Object.values(sandbox));
  return elements;
}

function assertBlocks(html: string): void {
  assert.ok(html.includes('data-session="full-hit"'), "full-hit carries no block");
  assert.ok(html.includes('data-session="partial-hit"'), "partial-hit carries no block");
  assert.ok(!html.includes('data-session="undeclared"'), "undeclared carries a block");
  assert.ok(html.includes("3 of 3 hit"));
  assert.ok(html.includes("2 of 4 hit"));
  for (const seq of [2, 4, 8, 5, 7]) assert.ok(html.includes(`hit at #${seq} `), `hit #${seq} not shown`);
  assert.ok(html.includes('derivation <span class="meta">missing</span>'));
  assert.ok(html.includes('suite-green <span class="meta">missing</span>'));
  // Declaration order inside the partial block, not hit order.
  const partial = html.slice(html.indexOf('data-session="partial-hit"'));
  const order = ["brief-read", "derivation", "surfaces", "suite-green"].map((n) => partial.indexOf(`>${n} `));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
}

test("Agora page: Sessions carries the block for declared sessions, none for undeclared", () => {
  const page = renderAgoraHtml("/tmp/operation.jsonl", LOG);
  assert.ok(page.includes(CHECKPOINTS_SCRIPT), "the page does not embed the shared script");
  const sessions = String(runPage(page).get("agora-sessions")?.innerHTML);
  assertBlocks(sessions);
  assert.ok(sessions.includes("<strong>undeclared</strong>"), "the undeclared session row is gone");
  // The front checkpoints list from acts stands as it was.
  assert.ok(page.includes('id="agora-fronts"'));
});

test("explorer page: both forms carry the block at the latest point, none for undeclared", () => {
  for (const live of [false, true]) {
    const page = renderExploreHtml("/tmp/operation.jsonl", LOG, { live });
    assert.ok(page.includes(CHECKPOINTS_SCRIPT), "the page does not embed the shared script");
    const block = String(runPage(page).get("checkpoints")?.innerHTML);
    assertBlocks(block);
    assert.ok(block.includes("<strong>full-hit</strong>") && block.includes("<strong>partial-hit</strong>"));
  }
});

test("explorer page: the block reads the fold at the selected point", () => {
  const page = renderExploreHtml("/tmp/operation.jsonl", LOG);
  const block = String(runPage(page, "#point-4").get("checkpoints")?.innerHTML);
  assert.ok(block.includes("2 of 3 hit"));
  assert.ok(block.includes("0 of 4 hit"));
  assert.ok(block.includes('pr-open <span class="meta">missing</span>'));
  const empty = String(runPage(renderExploreHtml("/tmp/x.jsonl", LOG.slice(9, 12))).get("checkpoints")?.innerHTML);
  assert.ok(empty.includes("No session stands declared"));
});
