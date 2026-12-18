import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { Acta, Log, type ProposeResult } from "../src/index.ts";
import { serveLog } from "../src/serve.ts";
import { ANSWER_PATH, answerRoute, answerUnfitness } from "../src/answer.ts";
import { DECISIONS_SCRIPT, decisionsBlockHtml, standingDecisions } from "../src/decisions-view.ts";
import { renderAgoraHtml } from "../src/agora-page.ts";
import config, { type Decisions } from "../examples/decisions.ts";
import { answerPost, send } from "./answer-http.ts";

// The scratch-log proofs of the decision answering endpoint
// (front acta-decisoes-responder-no-site): a declared decision
// answered through the POST and folded answered with the stamp the
// write carried; each refusal by name; the decisions slice's own
// guards untouched and still refusing at the core. Never the real
// log: every log here is a fresh temp file.

const ANSWER_AT = "2026-12-12T21:30:00.000Z";
const VENUE = {
  decision: "venue",
  question: "Where does the meetup run?",
  options: [{ id: "online", label: "Online" }, { id: "hall", label: "Town hall" }],
  suggested: "online",
};
const PRICING = {
  decision: "pricing-tier",
  question: "Which tier launches first?",
  options: [{ id: "free", label: "Free" }, { id: "pro", label: "Pro" }],
};

async function scratchLog(): Promise<{ dir: string; logPath: string }> {
  const dir = mkdtempSync(join(tmpdir(), "acta-answer-"));
  const logPath = join(dir, "operation.jsonl");
  const acta = new Acta(config, { logPath });
  const c = (transition: string, payload: unknown) => acta.propose("coordinator", transition, payload);
  const steps: ProposeResult[] = [
    await c("decisionDeclared", VENUE),
    await c("decisionDeclared", PRICING),
    await c("decisionDeclared", { ...VENUE, decision: "answered-one" }),
    await c("decisionAnswered", { decision: "answered-one", option: "hall", answeredAt: "2026-12-11T10:00:00.000Z" }),
    await c("decisionDeclared", { ...VENUE, decision: "discharged-one" }),
    await c("decisionDischarged", { decision: "discharged-one", reason: "moot after the venue closed" }),
    await c("decisionDeclared", { ...VENUE, decision: "executed-one" }),
    await c("decisionAnswered", { decision: "executed-one", option: "online", answeredAt: "2026-12-11T10:05:00.000Z" }),
    await c("decisionExecuted", { decision: "executed-one", artifact: "Decision Log executed-one" }),
  ];
  for (const step of steps) assert.ok(step.ok, JSON.stringify(step));
  return { dir, logPath };
}

async function started(logPath: string): Promise<{ server: ReturnType<typeof serveLog>; base: string }> {
  const server = serveLog(
    logPath,
    () => ({ html: "<p>root</p>", entries: 0 }),
    0,
    undefined,
    undefined,
    undefined,
    { writes: { [ANSWER_PATH]: answerRoute(config, { now: () => new Date(ANSWER_AT) }) } },
  );
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const foldOf = (logPath: string): Decisions => new Acta(config, { logPath }).read("decisions").value as Decisions;

test("a declared decision answered through the POST: written through the core under the coordinator seat, folded answered with the stamp the write carried", async () => {
  const { dir, logPath } = await scratchLog();
  const { server, base } = await started(logPath);
  try {
    const before = new Log(logPath).readAll().length;
    const sent = await answerPost(base, { decision: "venue", option: "hall" });
    assert.equal(sent.status, 200, sent.text);
    const body = sent.json!;
    assert.equal(body.ok, true);
    assert.equal(body.option, "hall");
    assert.equal(body.label, "Town hall", "the response names the label from the declaration");
    assert.equal(body.answeredAt, ANSWER_AT);
    const records = new Log(logPath).readAll();
    assert.equal(records.length, before + 1, "exactly one record written");
    const last = records[records.length - 1];
    assert.equal(last.transition, "decisionAnswered");
    assert.equal(last.seat, "coordinator");
    assert.deepEqual(last.payload, { decision: "venue", option: "hall", answeredAt: ANSWER_AT });
    assert.equal(body.version, last.version);
    const fold = foldOf(logPath);
    assert.ok(!fold.open.some((d) => d.decision === "venue"), "venue no longer open");
    const answered = fold.answered.find((d) => d.decision === "venue");
    assert.ok(answered, "the fold reads venue answered");
    assert.equal(answered!.option, "hall");
    assert.equal(answered!.answeredAt, ANSWER_AT, "the fold carries the stamp the write carried");
    const html = String(body.html);
    assert.ok(html.includes('data-decision="venue" data-state="answered"'), "the re-rendered section shows venue answered");
    assert.ok(html.includes("answered in the panel " + ANSWER_AT));
    assert.ok(html.includes('data-decision="pricing-tier" data-state="open"'), "the other open decision still stands open");
    assert.equal(html, decisionsBlockHtml(standingDecisions(records), ANSWER_PATH), "the section is the server's render of the log after the write");
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("each refusal by name, as data, never a 500 and never a write: unknown slug, already answered, executed, discharged, option outside the set, foreign Origin, foreign Referer, non-POST methods, a body that is not the asked shape", async () => {
  const { dir, logPath } = await scratchLog();
  const { server, base } = await started(logPath);
  try {
    const before = new Log(logPath).readAll().length;
    const cases: { name: string; sent: Promise<Awaited<ReturnType<typeof send>>>; status: number; refusal: string; reason: RegExp }[] = [
      { name: "unknown slug", sent: answerPost(base, { decision: "no-such", option: "online" }), status: 404, refusal: "unknown-decision", reason: /no such decision: "no-such"/ },
      { name: "already answered", sent: answerPost(base, { decision: "answered-one", option: "online" }), status: 409, refusal: "already-answered", reason: /already answered: option "hall" at 2026-12-11T10:00:00.000Z/ },
      { name: "executed", sent: answerPost(base, { decision: "executed-one", option: "online" }), status: 409, refusal: "already-executed", reason: /already closed: executed/ },
      { name: "discharged", sent: answerPost(base, { decision: "discharged-one", option: "online" }), status: 409, refusal: "already-discharged", reason: /already closed: discharged/ },
      { name: "option outside the set", sent: answerPost(base, { decision: "venue", option: "moon" }), status: 422, refusal: "option-outside-set", reason: /no option "moon" \(options: online, hall\)/ },
      { name: "foreign Origin", sent: answerPost(base, { decision: "venue", option: "hall" }, { origin: "https://evil.example" }), status: 403, refusal: "foreign-origin", reason: /foreign Origin: https:\/\/evil\.example/ },
      { name: "Origin null", sent: answerPost(base, { decision: "venue", option: "hall" }, { origin: "null" }), status: 403, refusal: "foreign-origin", reason: /foreign Origin: null/ },
      { name: "loopback on another port", sent: answerPost(base, { decision: "venue", option: "hall" }, { origin: "http://127.0.0.1:1" }), status: 403, refusal: "foreign-origin", reason: /foreign Origin/ },
      { name: "foreign Referer", sent: answerPost(base, { decision: "venue", option: "hall" }, { referer: "https://evil.example/page" }), status: 403, refusal: "foreign-referer", reason: /foreign Referer/ },
      { name: "GET", sent: send(base, "GET", ANSWER_PATH), status: 405, refusal: "method-not-allowed", reason: /answers POST only, not GET/ },
      { name: "PUT", sent: send(base, "PUT", ANSWER_PATH, JSON.stringify({ decision: "venue", option: "hall" }), { "content-type": "application/json", origin: base }), status: 405, refusal: "method-not-allowed", reason: /not PUT/ },
      { name: "DELETE", sent: send(base, "DELETE", ANSWER_PATH), status: 405, refusal: "method-not-allowed", reason: /not DELETE/ },
      { name: "not JSON typed", sent: send(base, "POST", ANSWER_PATH, "decision=venue&option=hall", { "content-type": "application/x-www-form-urlencoded", origin: base }), status: 415, refusal: "not-json", reason: /application\/json/ },
      { name: "unparseable JSON", sent: answerPost(base, "{not json"), status: 400, refusal: "bad-body", reason: /not valid JSON/ },
      { name: "a stamp smuggled in", sent: answerPost(base, { decision: "venue", option: "hall", answeredAt: "1999-01-01T00:00:00.000Z" }), status: 400, refusal: "bad-body", reason: /decision and option only, not answeredAt/ },
      { name: "no option", sent: answerPost(base, { decision: "venue" }), status: 400, refusal: "bad-body", reason: /names no option/ },
    ];
    for (const c of cases) {
      const sent = await c.sent;
      assert.equal(sent.status, c.status, `${c.name}: ${sent.text}`);
      assert.equal(sent.json?.ok, false, c.name);
      assert.equal(sent.json?.refusal, c.refusal, c.name);
      assert.match(String(sent.json?.reason), c.reason, c.name);
      if (c.status === 405) assert.equal(sent.headers.allow, "POST", `${c.name}: allow header`);
    }
    assert.equal(new Log(logPath).readAll().length, before, "no refusal wrote anything");
    assert.ok(foldOf(logPath).open.some((d) => d.decision === "venue"), "venue still stands open");
    // A request with no Origin and no Referer (a local process) passes
    // the same-origin rule: the local-user boundary, named in src/answer.ts.
    const local = await send(base, "POST", ANSWER_PATH, JSON.stringify({ decision: "venue", option: "online" }), { "content-type": "application/json" });
    assert.equal(local.status, 200, local.text);
    assert.equal(new Log(logPath).readAll().length, before + 1);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the decisions slice's own guards stand untouched at the core, and two racing answers write exactly one", async () => {
  const { dir, logPath } = await scratchLog();
  const { server, base } = await started(logPath);
  try {
    const acta = new Acta(config, { logPath });
    const core = (decision: string, option: string) =>
      acta.propose("coordinator", "decisionAnswered", { decision, option, answeredAt: ANSWER_AT });
    const reason = (r: ProposeResult) => (r.ok ? "" : r.reason);
    assert.match(reason(await core("answered-one", "online")), /already answered/);
    assert.match(reason(await core("never-declared", "online")), /was never declared/);
    assert.match(reason(await core("discharged-one", "online")), /already closed/);
    assert.match(reason(await core("venue", "moon")), /has no option "moon"/);
    const extra = await acta.propose("coordinator", "decisionAnswered", { decision: "venue", option: "hall", answeredAt: ANSWER_AT, label: "Town hall" });
    assert.equal(extra.ok, false, "the slice still refuses a label property: the endpoint does not write one");
    const race = await Promise.all([
      answerPost(base, { decision: "pricing-tier", option: "pro" }),
      answerPost(base, { decision: "pricing-tier", option: "free" }),
    ]);
    const oks = race.filter((r) => r.json?.ok === true);
    assert.equal(oks.length, 1, `exactly one answer commits: ${race.map((r) => r.text).join(" | ")}`);
    const refused = race.find((r) => r.json?.ok === false)!;
    assert.ok(["already-answered", "core-refused"].includes(String(refused.json?.refusal)), refused.text);
    const answers = new Log(logPath).readAll().filter(
      (r) => r.transition === "decisionAnswered" && (r.payload as { decision: string }).decision === "pricing-tier",
    );
    assert.equal(answers.length, 1, "the log holds exactly one answer for pricing-tier");
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the endpoint mounts only on a config that carries the decisions slice under a tokenless coordinator seat", () => {
  assert.equal(answerUnfitness(config), null);
  const { decisions: _slice, ...otherSlices } = config.slices;
  assert.match(String(answerUnfitness({ ...config, slices: otherSlices })), /no decisions slice/);
  const tokened = { ...config, seats: { ...config.seats, coordinator: { ...config.seats.coordinator, token: "secret" } } };
  assert.match(String(answerUnfitness(tokened)), /requires a token/);
  const { decisionAnswered: _answered, ...otherTransitions } = config.transitions;
  assert.match(String(answerUnfitness({ ...config, transitions: otherTransitions })), /no decisionAnswered transition/);
});

test("the answering control: one button per declared option with the suggested marked on an open decision, the answered rendered plain, the script mirror byte-identical, the page read-only on first paint", async () => {
  const { dir, logPath } = await scratchLog();
  try {
    const records = new Log(logPath).readAll();
    const standing = standingDecisions(records);
    const served = decisionsBlockHtml(standing, ANSWER_PATH);
    const venueRow = served.slice(served.indexOf('data-decision="venue"'), served.indexOf('data-decision="pricing-tier"'));
    assert.ok(venueRow.includes('class="dc-choice dc-suggested" data-dc-answer="1" data-decision="venue" data-option="online" data-label="Online">Online · suggested</button>'));
    assert.ok(venueRow.includes('class="dc-choice" data-dc-answer="1" data-decision="venue" data-option="hall" data-label="Town hall">Town hall</button>'));
    assert.equal((venueRow.match(/<button/g) ?? []).length, 2, "one button per declared option");
    const answeredRow = served.slice(served.indexOf('data-decision="answered-one"'));
    assert.ok(!answeredRow.includes("<button"), "an answered decision carries no control");
    assert.ok(answeredRow.includes('option <span class="dc-option">hall</span></span> <span class="meta">answered in the panel 2026-12-11T10:00:00.000Z</span>'));
    const readOnly = decisionsBlockHtml(standing);
    assert.ok(!readOnly.includes("<button"), "without an answer path, no button");
    assert.ok(readOnly.includes('options: <span class="dc-option">Online</span> (online) suggested, <span class="dc-option">Town hall</span> (hall)'));
    const mirror = new Function(`${DECISIONS_SCRIPT}\nreturn { standingDecisions, decisionsBlockHtml };`)();
    const parsed = JSON.parse(JSON.stringify(records));
    assert.equal(mirror.decisionsBlockHtml(mirror.standingDecisions(parsed), ANSWER_PATH), served, "the script renders the same control");
    assert.equal(mirror.decisionsBlockHtml(mirror.standingDecisions(parsed)), readOnly, "the script renders the same read-only block");
    const page = renderAgoraHtml(logPath, records, { answerPath: ANSWER_PATH });
    assert.ok(page.includes('"answer":"/agora/answer"'), "the page knows the endpoint");
    assert.ok(page.includes("decisionsBlockHtml(current.decisions, DATA.answer || null)"));
    const firstPaint = page.slice(page.indexOf('<div id="agora-decisions">'), page.indexOf("</section>", page.indexOf('<div id="agora-decisions">')));
    assert.ok(firstPaint.includes('data-decision="venue" data-state="open"'), "the first paint renders every decision with scripting off");
    assert.ok(!firstPaint.includes("<button"), "the first paint carries no dead button");
    assert.ok(page.includes("<noscript><p class=\"meta\">answering needs scripting"), "the absence of the answering path is visible without scripting");
    const unmounted = renderAgoraHtml(logPath, records);
    assert.ok(unmounted.includes('"answer":null'), "a page without the endpoint carries no answer path");
    const stamp = (html: string) => /name="acta-surface" content="([^"]+)"/.exec(html)?.[1];
    assert.equal(stamp(page), stamp(unmounted), "the surface stamp hashes code, not the answer path");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a config that requires answer evidence: the core refuses an answer without it, a cited chat message closes one decision, and the endpoint witnesses the tap on another", async () => {
  const answered = config.transitions.decisionAnswered;
  const input = answered.input as { required: string[]; properties: Record<string, unknown> };
  const evidenceConfig = {
    ...config,
    transitions: {
      ...config.transitions,
      decisionAnswered: {
        ...answered,
        input: {
          ...input,
          required: [...input.required, "evidence"],
          properties: {
            ...input.properties,
            evidence: {
              type: "object",
              required: ["source", "at", "words"],
              additionalProperties: false,
              properties: {
                source: { type: "string", minLength: 1 },
                at: { type: "string", minLength: 1 },
                words: { type: "string", minLength: 1 },
              },
            },
          },
        },
      },
    },
  };
  const dir = mkdtempSync(join(tmpdir(), "acta-answer-evidence-"));
  const logPath = join(dir, "operation.jsonl");
  const acta = new Acta(evidenceConfig, { logPath });
  for (const payload of [VENUE, PRICING]) {
    const step = await acta.propose("coordinator", "decisionDeclared", payload);
    assert.ok(step.ok, JSON.stringify(step));
  }
  const server = serveLog(
    logPath,
    () => ({ html: "<p>root</p>", entries: 0 }),
    0,
    undefined,
    undefined,
    undefined,
    { writes: { [ANSWER_PATH]: answerRoute(evidenceConfig, { now: () => new Date(ANSWER_AT) }) } },
  );
  if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    // The requirement bites at the core before the endpoint is involved.
    const bare = await acta.propose("coordinator", "decisionAnswered", {
      decision: "venue",
      option: "hall",
      answeredAt: ANSWER_AT,
    });
    assert.equal(bare.ok, false, "an answer without evidence is refused");
    // The same transition accepts a chat message cited by the coordinator.
    const cited = await acta.propose("coordinator", "decisionAnswered", {
      decision: "pricing-tier",
      option: "pro",
      answeredAt: ANSWER_AT,
      evidence: { source: "chat", at: ANSWER_AT, words: "Pro" },
    });
    assert.ok(cited.ok, JSON.stringify(cited));
    // A client cannot forge the witness: the body takes decision and option only.
    const forged = await answerPost(base, {
      decision: "venue",
      option: "hall",
      evidence: { source: "chat", at: ANSWER_AT, words: "Town hall" },
    });
    assert.equal(forged.status, 400, forged.text);
    // The tap itself is witnessed by the endpoint that saw it.
    const sent = await answerPost(base, { decision: "venue", option: "hall" });
    assert.equal(sent.status, 200, sent.text);
    const records = new Log(logPath).readAll();
    const last = records[records.length - 1];
    assert.equal(last.transition, "decisionAnswered");
    assert.deepEqual(last.payload, {
      decision: "venue",
      option: "hall",
      answeredAt: ANSWER_AT,
      evidence: { source: "Agora page (POST /agora/answer)", at: ANSWER_AT, words: "Town hall" },
    });
    const fold = new Acta(evidenceConfig, { logPath }).read("decisions").value as Decisions;
    assert.equal(fold.open.length, 0, "both decisions closed, one by citation and one by witness");
    assert.equal(fold.answered.length, 2);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
