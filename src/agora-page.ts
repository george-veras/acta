import type { LogRecord } from "./log.ts";
import { CHECKPOINTS_CSS, CHECKPOINTS_SCRIPT } from "./checkpoints-view.ts";
import { SUCCESSORS_CSS, SUCCESSORS_SCRIPT } from "./successors-view.ts";
import { DECISIONS_CSS, DECISIONS_SCRIPT, decisionsBlockHtml, standingDecisions } from "./decisions-view.ts";
import { LIVE_CLOCK_SCRIPT } from "./live-clock.ts";
import { surfaceStampOfPage } from "./explore.ts";

// The Agora page markup: one self-contained page whose script
// derives the board from the records it embeds (the mirror of
// agoraBoard in agora.ts), renders it, and keeps it live over
// the serve mode's events stream. The stream, the poll floor, the
// watchdog, the liveness seal and the surface stamp reload are the
// shared live clock (src/live-clock.ts), the same text the
// explorer embeds, so the two pages cannot drift apart again.

function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

const AGORA_SCRIPT = `${CHECKPOINTS_SCRIPT}${SUCCESSORS_SCRIPT}${DECISIONS_SCRIPT}
function asRecord(payload) {
  return typeof payload === "object" && payload !== null ? payload : null;
}
function subjectOf(payload) {
  const record = asRecord(payload);
  if (!record) return null;
  if (typeof record.session === "string") return record.session;
  if (typeof record.deadline === "string") return record.deadline;
  if (typeof record.task === "string") return record.task;
  if (typeof record.front === "string") return record.front;
  if (typeof record.wait === "string") return record.wait;
  if (typeof record.decision === "string") return record.decision;
  return null;
}
function actorOf(payload) {
  if (!payload) return null;
  if (typeof payload.worker === "string" && payload.worker) return payload.worker;
  if (typeof payload.actor === "string" && payload.actor) return payload.actor;
  return null;
}
function board(records) {
  const sessions = new Map();
  const tasks = new Map();
  const fronts = new Map();
  const workerByTask = new Map();
  const waits = new Map();
  const frontOf = (name) => {
    let front = fronts.get(name);
    if (!front) {
      front = { name, landedPr: null, checkpoints: [], acts: [], lastVersion: 0 };
      fronts.set(name, front);
    }
    return front;
  };
  for (const record of records) {
    const payload = asRecord(record.payload);
    if (!payload) continue;
    const subject = subjectOf(record.payload);
    if (record.slice === "sessions" && subject) {
      const prior = sessions.get(subject);
      const lifeOnly = record.transition === "sessionDeclared" || record.transition === "checkpointHit";
      let status = prior ? prior.status : (lifeOnly ? "declared" : "deposited");
      if (record.transition === "deposit" && status === "declared") status = "deposited";
      if (record.transition === "verified") status = "verified";
      if (record.transition === "verificationFailed" || record.transition === "effectFailed") status = "failed";
      sessions.set(subject, { name: subject, status, version: record.version });
    }
    if (record.slice === "missed" && record.transition === "depositMissed" && subject) {
      sessions.set(subject, { name: subject, status: "missed", version: record.version });
    }
    if (record.slice === "landings" && typeof payload.front === "string") {
      const front = frontOf(payload.front);
      if (typeof payload.pr === "number") front.landedPr = payload.pr;
      front.lastVersion = record.version;
    }
    if (record.slice === "waits" && typeof payload.wait === "string") {
      if (record.transition === "waitDeclared") {
        const since = typeof payload.since === "string" && payload.since ? payload.since : null;
        waits.set(payload.wait, {
          wait: payload.wait,
          kind: typeof payload.kind === "string" ? payload.kind : "wait",
          since: since || record.at,
          sinceBasis: since ? "since" : "declaredAt",
          expiresAt: typeof payload.expiresAt === "string" ? payload.expiresAt : null,
          unlock: typeof payload.unlock === "string" ? payload.unlock : null,
          declaredSeq: record.seq,
        });
      }
      if (record.transition === "waitResolved") waits.delete(payload.wait);
    }
    if (record.slice === "work") {
      if (record.transition === "workDeclared" && typeof payload.task === "string") {
        const worker = actorOf(payload);
        if (worker) workerByTask.set(payload.task, worker);
        tasks.set(payload.task, {
          name: payload.task, worker,
          front: typeof payload.front === "string" ? payload.front : null,
          status: "open", declaredVersion: record.version, depositedVersion: null,
        });
      }
      if (record.transition === "workDeposited" && typeof payload.task === "string") {
        const prior = tasks.get(payload.task);
        if (prior) { prior.status = "deposited"; prior.depositedVersion = record.version; }
      }
      if (record.transition === "workDischarged" && typeof payload.task === "string") {
        const prior = tasks.get(payload.task);
        if (prior && prior.status === "open") prior.status = "discharged";
      }
      if (record.transition === "actRecorded" && typeof payload.front === "string") {
        const front = frontOf(payload.front);
        const kind = typeof payload.kind === "string" ? payload.kind : "act";
        const actor = actorOf(payload)
          || (typeof payload.task === "string" ? workerByTask.get(payload.task) || null : null);
        front.acts.push({ seq: record.seq, kind, actor, at: record.at });
        if (kind === "checkpoint") {
          const detail = typeof payload.detail === "string" ? payload.detail : "";
          const named = /Checkpoint ([a-z0-9-]+)/i.exec(detail);
          front.checkpoints.push(named ? named[1] : detail.slice(0, 40) || "checkpoint");
        }
        front.lastVersion = record.version;
      }
    }
  }
  return {
    entries: records.length,
    decisions: standingDecisions(records),
    waits: [...waits.values()].sort((a, b) => a.since.localeCompare(b.since) || a.declaredSeq - b.declaredSeq),
    sessions: [...sessions.values()].sort((a, b) => b.version - a.version),
    tasks: [...tasks.values()].sort((a, b) => b.declaredVersion - a.declaredVersion),
    fronts: [...fronts.values()].sort((a, b) => b.lastVersion - a.lastVersion),
    declared: sessionCheckpoints(records),
    successors: standingSuccessors(records),
  };
}
function escapeHtml(text) {
  return String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
function chip(text, tone) {
  return '<span class="chip ' + tone + '">' + escapeHtml(text) + "</span>";
}
function render(current) {
  document.getElementById("entries-line").textContent =
    current.entries + " entries · version " + (records.length ? records[records.length - 1].version : 0);
  const open = current.tasks.filter((task) => task.status === "open");
  document.getElementById("agora-now").innerHTML = open.length
    ? open.map((task) =>
        '<div class="row">' + chip("producing", "live") + " <strong>" + escapeHtml(task.name) + "</strong>"
        + (task.worker ? ' <span class="actor">' + escapeHtml(task.worker) + "</span>" : "")
        + (task.front ? ' <span class="meta">' + escapeHtml(task.front) + "</span>" : "")
        + ' <span class="meta">declared at version ' + task.declaredVersion + "</span></div>",
      ).join("")
    : '<p class="empty">no work stands open in the fold.</p>';
  document.getElementById("agora-decisions").innerHTML = decisionsBlockHtml(current.decisions, DATA.answer || null);
  document.getElementById("agora-waits").innerHTML = current.waits.length
    ? current.waits.map((wait) =>
        '<div class="row">' + chip(wait.kind, "live") + " <strong>" + escapeHtml(wait.wait) + "</strong>"
        + ' <span class="meta">' + (wait.sinceBasis === "since" ? "since " : "declared ") + escapeHtml(wait.since) + "</span>"
        + (wait.expiresAt ? ' <span class="meta">expires ' + escapeHtml(wait.expiresAt) + "</span>" : "")
        + (wait.unlock ? '<div class="meta">unlock: ' + escapeHtml(wait.unlock) + "</div>" : "")
        + "</div>",
      ).join("")
    : '<p class="empty">no waits stand open in the fold.</p>';
  document.getElementById("agora-successors").innerHTML = successorsBlockHtml(current.successors, Date.now());
  document.getElementById("agora-tasks").innerHTML = current.tasks.length
    ? current.tasks.map((task) =>
        '<div class="row">' + chip(task.status, task.status === "open" ? "live" : task.status === "discharged" ? "bad" : "ok") + " <strong>"
        + escapeHtml(task.name) + "</strong>"
        + (task.worker ? ' <span class="actor">' + escapeHtml(task.worker) + "</span>" : "")
        + (task.front ? ' <span class="meta">' + escapeHtml(task.front) + "</span>" : "")
        + "</div>",
      ).join("")
    : '<p class="empty">no work declared in the fold.</p>';
  document.getElementById("agora-fronts").innerHTML = current.fronts.length
    ? current.fronts.map((front) =>
        '<div class="row"><strong>' + escapeHtml(front.name) + "</strong>"
        + (front.landedPr ? " " + chip("landed · PR #" + front.landedPr, "ok") : "")
        + (front.checkpoints.length
          ? ' <span class="meta">checkpoints:</span> ' + front.checkpoints.map((name) => chip(name, "hit")).join(" ")
          : "")
        + (front.acts.length
          ? ' <span class="meta">last act: ' + escapeHtml(front.acts[front.acts.length - 1].kind)
            + (front.acts[front.acts.length - 1].actor ? " by " + escapeHtml(front.acts[front.acts.length - 1].actor) : "")
            + "</span>"
          : "")
        + "</div>",
      ).join("")
    : '<p class="empty">no fronts in the fold.</p>';
  document.getElementById("agora-sessions").innerHTML = current.sessions.length
    ? current.sessions.map((session) => {
        const view = current.declared.find((d) => d.session === session.name);
        return '<div class="row">' + chip(session.status, session.status === "verified" ? "ok" : session.status === "missed" || session.status === "failed" ? "bad" : "live")
          + " <strong>" + escapeHtml(session.name) + "</strong>"
          + (view ? checkpointsBlockHtml(view) : "") + "</div>";
      }).join("")
    : '<p class="empty">no sessions in the fold.</p>';
  const tail = records.slice(-15).reverse();
  document.getElementById("agora-feed").innerHTML = tail.map((record) => {
    const subject = subjectOf(record.payload);
    const actor = actorOf(asRecord(record.payload));
    return '<div class="row mono">#' + record.seq + " " + escapeHtml(record.transition)
      + ' <span class="seat">' + escapeHtml(record.seat) + "</span>"
      + (subject ? " " + escapeHtml(subject) : "")
      + (actor ? ' <span class="actor">' + escapeHtml(actor) + "</span>" : "")
      + "</div>";
  }).join("");
}
// The answering control: present only when the serve mounted the
// answer endpoint (DATA.answer, the loopback explore serve with
// --config). A click confirms, POSTs {decision, option} to the
// endpoint and sets the section to the server's own render, folded
// from the log after the write; a refusal stands in the row by
// name. Nothing here claims an answer the log does not hold.
document.getElementById("agora-answer-line").textContent = DATA.answer
  ? "answering is mounted: an open decision's option buttons write decisionAnswered to the log through the core, under the coordinator seat; once written, the answer stands and cannot be changed here."
  : "answering is not mounted on this page (it answers only on the loopback explore serve started with --config); the decisions here are read-only.";
function agoraAnswerClick(event) {
  const button = event.target && event.target.closest ? event.target.closest("button[data-dc-answer]") : null;
  if (!button || !DATA.answer) return;
  const decision = button.getAttribute("data-decision");
  const option = button.getAttribute("data-option");
  const label = button.getAttribute("data-label") || option;
  if (typeof confirm === "function"
    && !confirm("Answer " + decision + " with \u201c" + label + "\u201d? Once written to the log, the answer stands.")) return;
  const row = button.closest(".decision-row");
  const status = row ? row.querySelector(".dc-status") : null;
  const buttons = row ? Array.from(row.querySelectorAll("button[data-dc-answer]")) : [button];
  buttons.forEach((b) => { b.disabled = true; });
  if (status) status.textContent = "writing the answer to the log\u2026";
  fetch(DATA.answer, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ decision, option }),
  })
    .then((response) => response.json().catch(() => ({
      ok: false, refusal: "bad-response", reason: "the serve answered " + response.status + " with no JSON body",
    })))
    .then((result) => {
      if (result.ok) {
        document.getElementById("agora-decisions").innerHTML = result.html;
        return;
      }
      buttons.forEach((b) => { b.disabled = false; });
      if (status) status.textContent = "refused (" + result.refusal + "): " + result.reason;
    })
    .catch((error) => {
      buttons.forEach((b) => { b.disabled = false; });
      if (status) status.textContent = "the answer did not reach the serve: " + (error && error.message ? error.message : String(error));
    });
}
if (typeof document.addEventListener === "function") document.addEventListener("click", agoraAnswerClick);
let records = DATA.records;
render(board(records));
${LIVE_CLOCK_SCRIPT}startLiveClock({
  currentRecords: () => records,
  accept: (fresh) => { records = fresh; render(board(records)); },
  atTop: () => window.scrollY <= 4,
  beforeReload: () => {},
});
`;

export interface AgoraPageOptions {
  // The answer endpoint's path, when the serve mounted it
  // (src/answer.ts); absent, the page renders no answer control.
  answerPath?: string | null;
}

export function renderAgoraHtml(
  logPath: string,
  records: LogRecord[],
  options: AgoraPageOptions = {},
): string {
  const answer = options.answerPath ?? null;
  const data = JSON.stringify({ logPath, records, answer }).replaceAll("<", "\\u003c");
  const raw = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>acta agora: ${esc(logPath)}</title>
<style>
  body { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
         margin: 1.5rem auto; max-width: 78rem; padding: 0 1rem; color: #1a1a1a;
         background: #fdfdfc; line-height: 1.45; }
  h1 { font-size: 1.25rem; font-weight: 600; }
  h2 { font-size: 1rem; font-weight: 600; margin: 0 0 0.5rem; }
  .meta { color: #555; }
  .actor { color: #777; font-style: italic; }
  .seat { color: #555; }
  .panel { border: 1px solid #d8d8d2; padding: 0.8rem 1rem; margin-bottom: 1rem; }
  .row { padding: 0.3rem 0; border-bottom: 1px solid #eeeee8; font-size: 0.88rem; }
  .row:last-child { border-bottom: none; }
  .row.mono { font-size: 0.82rem; }
  .chip { display: inline-block; border: 1px solid #bdbdb2; padding: 0 0.4rem;
          font-size: 0.75rem; background: #f6f6f0; }
  .chip.ok { background: #e4f0e2; }
  .chip.live { background: #fdf3d8; }
  .chip.bad { background: #f6e0e0; }
  .chip.hit { background: #e8e8da; }
  .empty { color: #555; }
${CHECKPOINTS_CSS}${SUCCESSORS_CSS}${DECISIONS_CSS}</style>
</head>
<body>
<h1>acta agora</h1>
<p class="meta">log: ${esc(logPath)}</p>
<p class="meta" id="entries-line"></p>
<p class="meta" id="live-line">live: connecting…</p>
<section class="panel"><h2>Agora: work standing open</h2><div id="agora-now"></div></section>
<section class="panel"><h2>Decisions</h2>
<p class="meta" id="agora-answer-line"></p>
<noscript><p class="meta">answering needs scripting: with it off, this page renders every decision and its state, read-only, and offers no answer control.</p></noscript>
<div id="agora-decisions"></div></section>
<section class="panel"><h2>Waits</h2><div id="agora-waits"></div></section>
<section class="panel"><h2>Successors</h2><div id="agora-successors"></div></section>
<section class="panel"><h2>Work</h2><div id="agora-tasks"></div></section>
<section class="panel"><h2>Fronts</h2><div id="agora-fronts"></div></section>
<section class="panel"><h2>Sessions</h2><div id="agora-sessions"></div></section>
<section class="panel"><h2>Latest entries</h2><div id="agora-feed"></div></section>
<script type="application/json" id="acta-data">${data}</script>
<script>
const DATA = JSON.parse(document.getElementById("acta-data").textContent);
${AGORA_SCRIPT}
</script>
</body>
</html>
`;
  // The surface stamp, as the explorer carries it: a hash of the
  // page's code with the data normalized out, so the live clock
  // reloads an open Agora tab when its code moves.
  const stamp = surfaceStampOfPage(raw, data, esc(logPath), records.length);
  // The Decisions block's first paint, rendered on the server and
  // read-only, so the section stands with scripting off. It goes in
  // after the stamp, which hashes the page's code, not its data.
  return raw
    .replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta name="acta-surface" content="${stamp}">`)
    .replace('<div id="agora-decisions"></div>', `<div id="agora-decisions">${decisionsBlockHtml(standingDecisions(records))}</div>`);
}
