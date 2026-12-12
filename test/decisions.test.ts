import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Acta, Log, type ProposeResult } from "../src/index.ts";
import { agoraBoard } from "../src/agora.ts";
import { renderAgoraHtml } from "../src/agora-page.ts";
import { DECISIONS_SCRIPT } from "../src/decisions-view.ts";
import { applyRecord, emptyExploredState, renderExploreHtml, subjectOfPayload } from "../src/explore.ts";
import config, { type Decisions } from "../examples/decisions.ts";

// The operation's decisions as state (examples/decisions.ts): every
// guard refusal, the fold after a declare, answer and execute cycle
// and after a discharge, the re-declaration of a closed id, the
// recording stamp kept apart from the panel's answeredAt, and the
// Agora board and page carrying the open and answered decisions.

const PRICING = {
  decision: "pricing-tier",
  question: "Which tier ships first?",
  options: [
    { id: "basic", label: "Basic first (suggested)" },
    { id: "pro", label: "Pro first" },
  ],
  suggested: "basic",
  detail: "mounted after the vendor call",
};

const VENUE = {
  decision: "venue",
  question: "Where does the launch happen?",
  options: [
    { id: "online", label: "Online" },
    { id: "hall", label: "The hall" },
  ],
};

// The panel's own answer instant: earlier than any record the
// clocked store writes, because the coordinator records the answer
// only after the proven double read.
const PANEL_AT = "2026-12-11T11:30:00.000Z";

function clocked(logPath?: string): Acta {
  let tick = Date.parse("2026-12-11T12:00:00.000Z");
  return new Acta(config, { ...(logPath ? { logPath } : {}), now: () => new Date((tick += 60_000)) });
}

function reasonOf(result: ProposeResult): string {
  return "reason" in result && typeof result.reason === "string" ? result.reason : "";
}

function decisionsOf(acta: Acta): Decisions {
  return acta.read("decisions").value as Decisions;
}

const declare = (acta: Acta, payload: Record<string, unknown>) =>
  acta.propose("coordinator", "decisionDeclared", payload);
const answer = (acta: Acta, decision: string, option: string, answeredAt = PANEL_AT) =>
  acta.propose("coordinator", "decisionAnswered", { decision, option, answeredAt });
const execute = (acta: Acta, decision: string, artifact: string) =>
  acta.propose("coordinator", "decisionExecuted", { decision, artifact });
const discharge = (acta: Acta, decision: string, reason: string) =>
  acta.propose("coordinator", "decisionDischarged", { decision, reason });

function refused(result: ProposeResult, reason: RegExp): void {
  assert.equal(result.ok, false, "expected a refusal");
  assert.match(reasonOf(result), reason);
}

test("a declaration opens the decision with the record's own seq and instant", async () => {
  const acta = clocked();
  const result = await declare(acta, PRICING);
  assert.equal(result.ok, true, reasonOf(result));
  assert.deepEqual(decisionsOf(acta), {
    open: [{ ...PRICING, declaredSeq: 1, declaredAt: "2026-12-11T12:01:00.000Z" }],
    answered: [],
    closed: [],
  });
});

test("a second declaration while the decision is open or answered is refused", async () => {
  const acta = clocked();
  await declare(acta, PRICING);
  refused(await declare(acta, { ...PRICING, question: "Again?" }), /guard refused: decision "pricing-tier" is already open/);
  await answer(acta, "pricing-tier", "basic");
  refused(await declare(acta, PRICING), /guard refused: decision "pricing-tier" is already answered and awaits its execution/);
  assert.equal(decisionsOf(acta).open.length, 0);
  assert.equal(decisionsOf(acta).answered.length, 1);
});

test("a missing or empty question, fewer than two options, duplicate ids and a stray suggestion are refused", async () => {
  const acta = clocked();
  const { question: _q, ...noQuestion } = PRICING;
  refused(await declare(acta, noQuestion), /guard refused: decision "pricing-tier" names no question/);
  refused(await declare(acta, { ...PRICING, question: "  " }), /guard refused: decision "pricing-tier" names no question/);
  refused(
    await declare(acta, { ...PRICING, options: [PRICING.options[0]] }),
    /guard refused: decision "pricing-tier" offers fewer than two options/,
  );
  refused(await declare(acta, { ...PRICING, options: [] }), /offers fewer than two options/);
  refused(
    await declare(acta, { ...PRICING, options: [...PRICING.options, { id: "basic", label: "Basic again" }] }),
    /guard refused: decision "pricing-tier" repeats option id "basic"/,
  );
  refused(
    await declare(acta, { ...PRICING, suggested: "enterprise" }),
    /guard refused: decision "pricing-tier" suggests "enterprise", which is not among its options \(basic, pro\)/,
  );
  assert.deepEqual(decisionsOf(acta), { open: [], answered: [], closed: [] });
});

test("answering a decision never declared, already answered, already closed, or with an unknown option is refused", async () => {
  const acta = clocked();
  refused(await answer(acta, "ghost", "basic"), /guard refused: decision "ghost" was never declared/);
  await declare(acta, PRICING);
  refused(
    await answer(acta, "pricing-tier", "enterprise"),
    /guard refused: decision "pricing-tier" has no option "enterprise" \(options: basic, pro\)/,
  );
  assert.equal((await answer(acta, "pricing-tier", "pro")).ok, true);
  refused(await answer(acta, "pricing-tier", "basic"), /guard refused: decision "pricing-tier" is already answered/);
  await execute(acta, "pricing-tier", "Decision Log 2026-12-11");
  refused(await answer(acta, "pricing-tier", "basic"), /guard refused: decision "pricing-tier" is already closed/);
});

test("executing a decision never declared, not yet answered, or already closed is refused", async () => {
  const acta = clocked();
  refused(await execute(acta, "ghost", "nothing"), /guard refused: decision "ghost" was never declared/);
  await declare(acta, PRICING);
  refused(await execute(acta, "pricing-tier", "too early"), /guard refused: decision "pricing-tier" is not yet answered/);
  await answer(acta, "pricing-tier", "basic");
  assert.equal((await execute(acta, "pricing-tier", "Decision Log 2026-12-11")).ok, true);
  refused(await execute(acta, "pricing-tier", "twice"), /guard refused: decision "pricing-tier" is already closed/);
});

test("discharging a decision never declared or already closed is refused", async () => {
  const acta = clocked();
  refused(await discharge(acta, "ghost", "nothing"), /guard refused: decision "ghost" was never declared/);
  await declare(acta, VENUE);
  assert.equal((await discharge(acta, "venue", "mooted")).ok, true);
  refused(await discharge(acta, "venue", "twice"), /guard refused: decision "venue" is already closed/);
});

test("a declare, answer and execute cycle moves the decision through the three lists with its own stamps", async () => {
  const acta = clocked();
  await declare(acta, PRICING);
  await declare(acta, VENUE);
  await answer(acta, "pricing-tier", "basic");
  const answered = decisionsOf(acta);
  assert.deepEqual(answered.open, [{ ...VENUE, declaredSeq: 2, declaredAt: "2026-12-11T12:02:00.000Z" }]);
  assert.deepEqual(answered.answered, [
    {
      ...PRICING,
      declaredSeq: 1,
      declaredAt: "2026-12-11T12:01:00.000Z",
      option: "basic",
      answeredAt: PANEL_AT,
      answeredSeq: 3,
      answeredRecordedAt: "2026-12-11T12:03:00.000Z",
    },
  ]);
  const done = await execute(acta, "pricing-tier", "Decision Log 2026-12-11 pricing-tier");
  assert.equal(done.ok, true, reasonOf(done));
  assert.deepEqual(decisionsOf(acta), {
    open: [{ ...VENUE, declaredSeq: 2, declaredAt: "2026-12-11T12:02:00.000Z" }],
    answered: [],
    closed: [
      {
        decision: "pricing-tier",
        outcome: "executed",
        artifact: "Decision Log 2026-12-11 pricing-tier",
        closedSeq: 4,
        closedAt: "2026-12-11T12:04:00.000Z",
      },
    ],
  });
});

test("a discharge closes an open or an answered decision with the reason standing", async () => {
  const acta = clocked();
  await declare(acta, PRICING);
  await declare(acta, VENUE);
  await answer(acta, "venue", "hall");
  await discharge(acta, "pricing-tier", "superseded by the new plan");
  await discharge(acta, "venue", "withdrawn before execution");
  assert.deepEqual(decisionsOf(acta), {
    open: [],
    answered: [],
    closed: [
      { decision: "pricing-tier", outcome: "discharged", reason: "superseded by the new plan", closedSeq: 4, closedAt: "2026-12-11T12:04:00.000Z" },
      { decision: "venue", outcome: "discharged", reason: "withdrawn before execution", closedSeq: 5, closedAt: "2026-12-11T12:05:00.000Z" },
    ],
  });
});

test("a closed id may be declared again as a new decision", async () => {
  const acta = clocked();
  await declare(acta, VENUE);
  await discharge(acta, "venue", "mooted");
  const reborn = await declare(acta, { ...VENUE, detail: "asked again" });
  assert.equal(reborn.ok, true, reasonOf(reborn));
  const decisions = decisionsOf(acta);
  assert.equal(decisions.open.length, 1);
  assert.equal(decisions.open[0].detail, "asked again");
  assert.equal(decisions.open[0].declaredSeq, 3);
  assert.equal(decisions.closed.length, 1);
  refused(await declare(acta, VENUE), /decision "venue" is already open/);
});

test("an answer recorded later than its panel instant folds both instants, each in its own field", async () => {
  const acta = clocked();
  await declare(acta, PRICING);
  const panelAt = "2026-12-11T12:01:30.000Z";
  const recorded = await answer(acta, "pricing-tier", "pro", panelAt);
  assert.equal(recorded.ok, true, reasonOf(recorded));
  const entry = decisionsOf(acta).answered[0];
  assert.equal(entry.answeredAt, panelAt, "answeredAt is the panel's instant, copied exactly");
  assert.equal(entry.answeredRecordedAt, "2026-12-11T12:02:00.000Z", "answeredRecordedAt is the record's stamp");
  assert.ok(recorded.ok && recorded.record?.at === entry.answeredRecordedAt);
  assert.ok(Date.parse(entry.answeredRecordedAt) > Date.parse(entry.answeredAt));
  assert.equal(entry.answeredSeq, 2);
});

test("replay folds the same decisions the commit path folded", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-decisions-"));
  try {
    const logPath = join(dir, "operation.jsonl");
    const acta = clocked(logPath);
    await declare(acta, PRICING);
    await declare(acta, VENUE);
    await answer(acta, "pricing-tier", "basic");
    await execute(acta, "pricing-tier", "team-status 2026-12-11");
    await answer(acta, "venue", "hall");
    const replayed = Acta.replay(config, new Log(logPath).readAll());
    assert.deepEqual(replayed.state.decisions, decisionsOf(acta));
    assert.deepEqual(new Acta(config, { logPath }).read("decisions").value, decisionsOf(acta));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// The page harness: runs the Agora page's script against a minimal
// document and returns the elements it wrote.
function fakeElement(): Record<string, unknown> {
  const el: Record<string, unknown> & { children: unknown[] } = {
    innerHTML: "", textContent: "", disabled: false, dataset: {}, children: [], scrollTop: 0,
    classList: { toggle() {}, add() {}, remove() {} },
    appendChild(child: unknown) { el.children.push(child); return child; },
    replaceChildren() { el.children = []; },
    addEventListener() {},
    getBoundingClientRect() { return { top: 0 }; },
    scrollIntoView() {},
  };
  return el;
}

function runPage(html: string): Map<string, Record<string, unknown>> {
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
    location: { hash: "", pathname: "/", search: "" },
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

test("the Agora board carries the open and the answered decisions, and the page renders them above the Waits", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-decisions-"));
  try {
    const logPath = join(dir, "operation.jsonl");
    const acta = clocked(logPath);
    await declare(acta, PRICING);
    await declare(acta, VENUE);
    await declare(acta, { ...VENUE, decision: "done", question: "Executed already?" });
    await answer(acta, "pricing-tier", "pro");
    await answer(acta, "done", "online", "2026-12-11T11:00:00.000Z");
    await execute(acta, "done", "Decision Log 2026-12-11 done");
    const records = new Log(logPath).readAll();

    const board = agoraBoard(records);
    assert.deepEqual(board.decisions, {
      open: [
        {
          decision: "venue",
          question: "Where does the launch happen?",
          options: [
            { id: "online", label: "Online" },
            { id: "hall", label: "The hall" },
          ],
          suggested: null,
          declaredAt: "2026-12-11T12:02:00.000Z",
          declaredSeq: 2,
        },
      ],
      answered: [{ decision: "pricing-tier", option: "pro", answeredAt: PANEL_AT, answeredSeq: 4 }],
    });

    // The script mirror derives the same board from the same records.
    const mirror = new Function(`${DECISIONS_SCRIPT}\nreturn { standingDecisions, decisionsBlockHtml };`)();
    assert.deepEqual(mirror.standingDecisions(records), board.decisions);

    const page = renderAgoraHtml(logPath, records);
    assert.ok(page.includes(DECISIONS_SCRIPT), "the page does not embed the shared script");
    assert.ok(page.includes('<h2>Decisions</h2>'), "the Decisions section is missing");
    assert.ok(page.includes('<div id="agora-decisions">'), "the Decisions section carries no decisions div");
    assert.ok(
      page.indexOf('id="agora-decisions"') < page.indexOf('id="agora-waits"'),
      "the Decisions section must stand above the Waits section",
    );
    const block = String(runPage(page).get("agora-decisions")?.innerHTML);
    assert.ok(block.includes('data-decision="venue" data-state="open"'), block);
    assert.ok(block.includes("declared 2026-12-11T12:02:00.000Z"), "the open decision shows no age basis");
    assert.ok(block.includes("Where does the launch happen?"));
    assert.ok(block.includes('data-decision="pricing-tier" data-state="answered"'), block);
    assert.ok(block.includes('option <span class="dc-option">pro</span>'), "the answered decision shows no option");
    assert.ok(block.includes("answered in the panel " + PANEL_AT), "the answered decision shows no panel instant");
    assert.ok(!block.includes('data-decision="done"'), "an executed decision stands on the surface");
    assert.ok(block.indexOf('data-state="open"') < block.indexOf('data-state="answered"'));

    const empty = String(runPage(renderAgoraHtml(logPath, records.slice(0, 0))).get("agora-decisions")?.innerHTML);
    assert.ok(empty.includes("no decision stands open or answered in the fold."));

    // The subject rule learns `decision` in all three mirrors, so
    // each decision accumulates under its own name in the explorer.
    assert.equal(subjectOfPayload({ decision: "venue" }), "venue");
    const explored = records.reduce(applyRecord, emptyExploredState());
    assert.deepEqual(Object.keys(explored.slices.decisions.subjects).sort(), ["done", "pricing-tier", "venue"]);
    assert.equal(explored.slices.decisions.subjects.done.transition, "decisionExecuted");
    const rule = 'if (typeof record.decision === "string") return record.decision;';
    assert.ok(renderExploreHtml(logPath, records).includes(rule), "the explorer page script does not key decisions");
    assert.ok(page.includes(rule), "the Agora page script does not key decisions");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
