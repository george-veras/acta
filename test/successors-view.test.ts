import { test } from "node:test";
import assert from "node:assert/strict";
import type { LogRecord } from "../src/log.ts";
import {
  SUCCESSORS_SCRIPT,
  standingSuccessors,
  successorObligations,
} from "../src/successors-view.ts";
import { agoraBoard } from "../src/agora.ts";
import { renderAgoraHtml } from "../src/agora-page.ts";

// The successor obligations on the surface. Six landings: one owes
// an open successor (whose session was declared before the landing,
// which does not count), one a satisfied successor (discharged after
// the conversion, which is moot), one a missed successor (named by
// the deadline only, the fallback), one a discharged successor, one
// in noSuccessor form, and one pre-rule legacy landing.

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

const at = (seq: number) => `2026-12-12T10:00:${String(seq).padStart(2, "0")}.000Z`;
const CP = ["brief-read", "build-ready", "pr-open"];
const landing = (front: string, extra: Record<string, unknown>) => ({ front, pr: `https://github.com/acme/acta/pull/${front.length}`, merge: `m-${front}`, ...extra });

const LOG = logOf([
  ["launcher", "sessionDeclared", "sessions", { session: "succ-open", front: "succ-open", checkpoints: CP }],
  ["coordinator", "landed", "landings", landing("front-legacy", {})],
  ["coordinator", "landed", "landings", landing("front-open", { successor: "succ-open", successorConvertBy: "2026-12-14T00:00:00.000Z" })],
  ["coordinator", "landed", "landings", landing("front-sat", { successor: "succ-sat", successorConvertBy: "2026-12-13T00:00:00.000Z" })],
  ["coordinator", "landed", "landings", landing("front-miss", { successor: "succ-miss", successorConvertBy: "2026-12-12T10:00:30.000Z" })],
  ["coordinator", "landed", "landings", landing("front-dis", { successor: "succ-dis", successorConvertBy: "2026-12-13T00:00:00.000Z" })],
  ["coordinator", "landed", "landings", landing("front-none", { noSuccessor: "the registry phasing ends here" })],
  ["launcher", "sessionDeclared", "sessions", { session: "succ-sat", front: "succ-sat", checkpoints: CP }],
  ["coordinator", "successorDischarged", "landings", { successor: "succ-sat", reason: "written after the conversion" }],
  ["watcher", "depositMissed", "missed", { deadline: "succ-open-deposit" }],
  ["watcher", "successorMissed", "missed", { deadline: "succ-miss-conversion" }],
  ["coordinator", "successorDischarged", "landings", { successor: "succ-dis", reason: "folded into another front" }],
]);

const EXPECTED = [
  { front: "front-open", successor: "succ-open", convertBy: "2026-12-14T00:00:00.000Z", landedSeq: 3, landedAt: at(3), state: "open" },
  { front: "front-sat", successor: "succ-sat", convertBy: "2026-12-13T00:00:00.000Z", landedSeq: 4, landedAt: at(4), state: "satisfied" },
  { front: "front-miss", successor: "succ-miss", convertBy: "2026-12-12T10:00:30.000Z", landedSeq: 5, landedAt: at(5), state: "missed" },
  { front: "front-dis", successor: "succ-dis", convertBy: "2026-12-13T00:00:00.000Z", landedSeq: 6, landedAt: at(6), state: "discharged" },
];

const STANDING = [
  { ...EXPECTED[0], since: at(3), sinceBasis: "landedAt" },
  { ...EXPECTED[2], since: at(5), sinceBasis: "landedAt" },
];

function scriptForm() {
  return new Function(`${SUCCESSORS_SCRIPT}\nreturn { successorObligations, standingSuccessors, successorsBlockHtml };`)();
}

test("successorObligations pins the four states; noSuccessor and legacy produce nothing", () => {
  assert.deepEqual(successorObligations(LOG), EXPECTED);
  assert.deepEqual(standingSuccessors(LOG), STANDING);
});

test("the script mirror derives exactly the typed form on the same records", () => {
  const mirror = scriptForm();
  assert.deepEqual(mirror.successorObligations(LOG), successorObligations(LOG));
  assert.deepEqual(mirror.standingSuccessors(LOG), standingSuccessors(LOG));
  assert.deepEqual(mirror.successorObligations([]), []);
});

test("agoraBoard carries exactly the standing two, open and missed, oldest first", () => {
  const board = agoraBoard(LOG);
  assert.deepEqual(board.successors, STANDING);
  assert.deepEqual(board.successors.map((s) => s.state), ["open", "missed"]);
});

test("the block names successor, owing front, conversion deadline, age and state", () => {
  const html: string = scriptForm().successorsBlockHtml(STANDING, Date.parse("2026-12-12T13:00:03.000Z"));
  assert.ok(html.includes('data-successor="succ-open" data-state="open"'));
  assert.ok(html.includes('data-successor="succ-miss" data-state="missed"'));
  assert.ok(html.includes("owed by the landing of front-open (#3)"));
  assert.ok(html.includes("convert by 2026-12-14T00:00:00.000Z"));
  assert.ok(html.includes('age <span class="sc-age">3h 0m</span> since landed 2026-12-12T10:00:03.000Z'));
  assert.ok(html.indexOf("succ-open") < html.indexOf("succ-miss"), "oldest first");
  const late: string = scriptForm().successorsBlockHtml([{ ...STANDING[0], convertBy: "2026-12-12T11:00:00.000Z" }], Date.parse("2026-12-12T13:00:00.000Z"));
  assert.ok(late.includes("past due, not yet checked"));
  assert.ok(scriptForm().successorsBlockHtml([], 0).includes("no successor obligation stands open"));
});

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

test("Agora page: the Successors section carries the standing obligations from the embedded script", () => {
  const page = renderAgoraHtml("/tmp/operation.jsonl", LOG);
  assert.ok(page.includes(SUCCESSORS_SCRIPT), "the page does not embed the shared script");
  assert.ok(page.includes('<h2>Successors</h2><div id="agora-successors">'));
  assert.ok(page.indexOf('id="agora-waits"') < page.indexOf('id="agora-successors"'), "Successors stands beside Waits");
  const block = String(runPage(page).get("agora-successors")?.innerHTML);
  assert.ok(block.includes('data-successor="succ-open" data-state="open"'));
  assert.ok(block.includes('data-successor="succ-miss" data-state="missed"'));
  for (const gone of ["succ-sat", "succ-dis", "front-none", "front-legacy"]) assert.ok(!block.includes(gone), `${gone} stands on the surface`);
  const empty = String(runPage(renderAgoraHtml("/tmp/operation.jsonl", LOG.slice(0, 2))).get("agora-successors")?.innerHTML);
  assert.ok(empty.includes("no successor obligation stands open in the fold."));
});
