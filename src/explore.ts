import { CHECKPOINTS_CSS, CHECKPOINTS_SCRIPT } from "./checkpoints-view.ts";
import { createHash } from "node:crypto";
import { Log, type LogRecord } from "./log.ts";

// The Corpus store explorer: the Redux DevTools reading of an
// Acta log. Where the inspector folds the whole log into the
// sessions it proves, the explorer folds it prefix by prefix:
// the state after entry N is the fold of the first N entries,
// so every point of the log is visitable, the tree at that
// point is readable as JSON, and the diff between point N-1
// and point N is exactly what entry N changed.
//
// The fold is config-free, like the inspector's: it derives
// what the log proves without the embedder's configuration.
// A record names its slice; a payload that names a subject
// (its "session", "deadline", "task", "front", "wait" or "decision" field) accumulates
// under that subject, later fields overwriting earlier ones, and every
// subject and slice carries the stamp of its last write (the
// seat, the transition, the version), because in Acta the
// state carries authorship. A payload without a subject
// accumulates at the slice level, under "loose". The faithful
// state of an embedder who holds the configuration remains
// `acta replay`; the explorer is the reading surface for a
// log carried on its own.
//
// The rendered page carries the records and folds them in the
// browser, keeping a snapshot of the fold every 32 entries so
// a long log stays explorable: reaching point N folds forward
// from the nearest snapshot at or before it, never from zero.

export interface ExploredSubject {
  fields: Record<string, unknown>;
  seat: string;
  transition: string;
  version: number;
  writes: number;
  actor: string | null;
}

export interface ExploredSlice {
  lastSeat: string | null;
  lastTransition: string | null;
  lastVersion: number;
  entries: number;
  subjects: Record<string, ExploredSubject>;
  loose: Record<string, unknown>;
}

export interface ExploredState {
  version: number;
  slices: Record<string, ExploredSlice>;
}

export function emptyExploredState(): ExploredState {
  return { version: 0, slices: {} };
}

function asRecord(payload: unknown): Record<string, unknown> | null {
  return typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>)
    : null;
}

export function subjectOfPayload(payload: unknown): string | null {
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

// One fold step: the state after a record, from the state
// before it. The input is not mutated; the touched slice is
// rebuilt and the rest is shared, which is what makes keeping
// every point cheap enough for the fold below.
export function applyRecord(state: ExploredState, record: LogRecord): ExploredState {
  const previous = state.slices[record.slice];
  const slice: ExploredSlice = previous
    ? {
        ...previous,
        subjects: { ...previous.subjects },
        loose: { ...previous.loose },
      }
    : {
        lastSeat: null,
        lastTransition: null,
        lastVersion: 0,
        entries: 0,
        subjects: {},
        loose: {},
      };
  slice.lastSeat = record.seat;
  slice.lastTransition = record.transition;
  slice.lastVersion = record.version;
  slice.entries += 1;
  const payload = asRecord(record.payload);
  const subject = subjectOfPayload(record.payload);
  if (subject !== null && payload) {
    const prior = slice.subjects[subject];
    slice.subjects[subject] = {
      fields: { ...(prior?.fields ?? {}), ...payload },
      seat: record.seat,
      transition: record.transition,
      version: record.version,
      writes: (prior?.writes ?? 0) + 1,
      actor:
        (typeof payload.worker === "string" && payload.worker) ||
        (typeof payload.actor === "string" && payload.actor) ||
        prior?.actor ||
        null,
    };
  } else if (payload) {
    slice.loose = { ...slice.loose, ...payload };
  }
  return {
    version: record.version,
    slices: { ...state.slices, [record.slice]: slice },
  };
}

// The explorer's fold as the serve mode's state contract
// supplies it: the public tree of the state after the whole
// log, with the entry count it folded.
export function exploreFoldedState(logPath: string): { entries: number; state: unknown } {
  const records = new Log(logPath).readAll();
  const points = foldExplorer(records);
  return {
    entries: records.length,
    state: publicTree(points[points.length - 1]),
  };
}

// Every point of the log: index 0 is the empty state, index N
// is the state after the first N records.
export function foldExplorer(records: LogRecord[]): ExploredState[] {
  const points: ExploredState[] = [emptyExploredState()];
  for (const record of records) {
    points.push(applyRecord(points[points.length - 1], record));
  }
  return points;
}

// The tree as the page shows it: plain JSON, the derived state
// with the authorship stamps riding as underscore fields beside
// the accumulated payload fields.
export function publicTree(state: ExploredState): Record<string, unknown> {
  const slices: Record<string, unknown> = {};
  for (const [name, slice] of Object.entries(state.slices)) {
    const subjects: Record<string, unknown> = {};
    for (const [subject, entry] of Object.entries(slice.subjects)) {
      subjects[subject] = {
        ...entry.fields,
        _seat: entry.seat,
        _transition: entry.transition,
        _version: entry.version,
        _writes: entry.writes,
        ...(entry.actor ? { _actor: entry.actor } : {}),
      };
    }
    slices[name] = {
      _lastSeat: slice.lastSeat,
      _lastTransition: slice.lastTransition,
      _lastVersion: slice.lastVersion,
      _entries: slice.entries,
      ...(Object.keys(slice.loose).length > 0 ? { loose: slice.loose } : {}),
      subjects,
    };
  }
  return { version: state.version, slices };
}

export interface DiffLeaf {
  path: string;
  kind: "added" | "changed" | "removed";
  before?: unknown;
  after?: unknown;
}

function leavesOf(value: unknown, path: string, out: Map<string, unknown>): void {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) {
      out.set(path, value);
      return;
    }
    for (const [key, child] of entries) leavesOf(child, `${path}.${key}`, out);
    return;
  }
  out.set(path, value);
}

// The leaf diff between two points of the public tree: every
// leaf that was added, changed or removed, with both values.
export function diffTrees(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): DiffLeaf[] {
  const beforeLeaves = new Map<string, unknown>();
  const afterLeaves = new Map<string, unknown>();
  leavesOf(before, "", beforeLeaves);
  leavesOf(after, "", afterLeaves);
  const diff: DiffLeaf[] = [];
  for (const [path, value] of afterLeaves) {
    if (!beforeLeaves.has(path)) {
      diff.push({ path, kind: "added", after: value });
    } else if (JSON.stringify(beforeLeaves.get(path)) !== JSON.stringify(value)) {
      diff.push({ path, kind: "changed", before: beforeLeaves.get(path), after: value });
    }
  }
  for (const [path, value] of beforeLeaves) {
    if (!afterLeaves.has(path)) diff.push({ path, kind: "removed", before: value });
  }
  return diff;
}

function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

// The page renders in two forms from one renderer. The
// static form is the faithful snapshot: entries in log order,
// no machinery beyond the fold, the page a reader can save.
// The live form is the one the serve mode answers with: the
// same fold, but the entry list runs as a feed, newest entry
// at the top and the older ones rolling down as new entries
// land, and the page polls the server (which re-folds the log
// on every request) so an open tab never goes stale. The two
// forms differ only in the fragments below; everything else
// in the page, the fold above all, is shared text, so the two
// folds cannot part.
interface ExploreFragments {
  liveLine: string;
  actaData: string;
  recordsDecl: string;
  entriesBuild: string;
  toggleSelected: string;
  poller: string;
}

// The static form's fragments: the page exactly as it has
// always rendered.
function staticFragments(): ExploreFragments {
  return {
    liveLine: "",
    actaData: "",
    recordsDecl: "const",
    entriesBuild: `records.forEach((record, index) => {
  const button = document.createElement("button");
  button.type = "button";
  const subject = subjectOf(record.payload);
  const actor = actorFor(record);
  button.innerHTML = "#" + record.seq + " " + escapeHtml(record.transition)
    + ' <span class="seat">' + escapeHtml(record.seat) + "</span>"
    + (subject ? " " + escapeHtml(subject) : "")
    + (actor ? ' <span class="actor">' + escapeHtml(actor) + "</span>" : "");
  button.addEventListener("click", () => select(index + 1));
  entriesEl.appendChild(button);
});`,
    toggleSelected: `  [...entriesEl.children].forEach((button, index) => {
    button.classList.toggle("selected", index + 1 === selected);
  });`,
    poller: "",
  };
}

// The live form's fragments: the entry list built newest
// first, each button carrying its fold point as data (the
// list order is no longer the record order, so the point
// cannot be read off the DOM index), the records embedded a
// second time in a form the poller can re-read out of a
// fetched page, and the poller itself.
function liveFragments(stamp: string, data: string): ExploreFragments {
  return {
    liveLine:
      `<p class="meta" id="live-line">live: polling every 3s, ` +
      `last refreshed ${stamp}</p>\n`,
    actaData: `<script type="application/json" id="acta-data">${data}</script>\n`,
    recordsDecl: "let",
    entriesBuild: `function buildEntries() {
  entriesEl.replaceChildren();
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const record = records[index];
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.point = String(index + 1);
    const subject = subjectOf(record.payload);
    const actor = actorFor(record);
    button.innerHTML = "#" + record.seq + " " + escapeHtml(record.transition)
      + ' <span class="seat">' + escapeHtml(record.seat) + "</span>"
      + (subject ? " " + escapeHtml(subject) : "")
      + (actor ? ' <span class="actor">' + escapeHtml(actor) + "</span>" : "");
    button.addEventListener("click", () => select(index + 1));
    entriesEl.appendChild(button);
  }
}
buildEntries();`,
    toggleSelected: `  [...entriesEl.children].forEach((button) => {
    button.classList.toggle("selected", Number(button.dataset.point) === selected);
  });`,
    poller: `
// The live form keeps itself current by streaming: it opens
// the server's /events stream, whose envelopes carry the
// records themselves, and re-renders when an envelope moves
// the fold. The 3-second poll of the page's own URL survives
// only as the fallback for a stream that closes for good.
// An accepted fold re-renders only when it actually changed
// (the record count or the last version moved), so an idle
// page does no DOM work. While the reader is at the top of the
// entries list the view follows the log: the selection moves
// to the new latest point and the list stays pinned to the
// top. A reader who scrolled down to study an entry is not
// yanked: the selection point is preserved and the list is
// re-anchored on the selected entry's button, its place on
// screen restored after the rebuild. Returning the list to
// the top resumes the follow on the next poll. The fold
// snapshots are keyed to the records they folded, so an
// accepted new fold clears and re-seeds them.
const POLL_MS = 3000;
const FOLLOW_TOP_PX = 4;
let surfacePending = false;
const liveLineEl = document.getElementById("live-line");
function selectedButton() {
  return [...entriesEl.children].find(
    (button) => Number(button.dataset.point) === selected,
  );
}
function noteSurface(freshSurface) {
  const ownSurface = document.querySelector('meta[name="acta-surface"]')?.content;
  if (freshSurface && ownSurface && freshSurface !== ownSurface) {
    surfacePending = true;
  }
  if (surfacePending && entriesEl.scrollTop <= FOLLOW_TOP_PX) {
    location.hash = "point-" + selected;
    location.reload();
    return true;
  }
  return false;
}
function pendingNote() {
  return surfacePending
    ? " · a newer page is available and refreshes when you return to the top"
    : "";
}
function acceptFresh(fresh) {
  const lastVersion = records.length ? records[records.length - 1].version : 0;
  const freshVersion = fresh.length ? fresh[fresh.length - 1].version : 0;
  if (fresh.length === records.length && freshVersion === lastVersion) return;
  const following = entriesEl.scrollTop <= FOLLOW_TOP_PX;
  const anchor = following ? undefined : selectedButton();
  const anchorTop = anchor ? anchor.getBoundingClientRect().top : 0;
  records = fresh;
  snapshots.clear();
  snapshots.set(0, emptyState());
  buildEntries();
  if (following) {
    select(records.length);
    entriesEl.scrollTop = 0;
  } else {
    select(selected);
    const settled = selectedButton();
    if (settled) {
      entriesEl.scrollTop += settled.getBoundingClientRect().top - anchorTop;
    }
  }
}
async function pollLive() {
  let fresh;
  let doc;
  try {
    const response = await fetch(window.location.href, { cache: "no-store" });
    if (!response.ok) return;
    doc = new DOMParser().parseFromString(await response.text(), "text/html");
    const el = doc.getElementById("acta-data");
    if (!el) return;
    fresh = JSON.parse(el.textContent).records;
  } catch {
    return;
  }
  if (liveLineEl) {
    liveLineEl.textContent =
      "live: polling every 3s, last refreshed " + new Date().toISOString()
      + pendingNote();
  }
  if (noteSurface(doc.querySelector('meta[name="acta-surface"]')?.content)) return;
  acceptFresh(fresh);
}
let pollingStarted = false;
function startPolling() {
  if (pollingStarted) return;
  pollingStarted = true;
  setInterval(pollLive, POLL_MS);
}
try {
  const source = new EventSource("/events");
  source.onmessage = (event) => {
    let envelope;
    try {
      envelope = JSON.parse(event.data);
    } catch {
      return;
    }
    if (liveLineEl) {
      liveLineEl.textContent =
        "live: streaming, last event " + new Date().toISOString() + pendingNote();
    }
    if (noteSurface(envelope.surface)) return;
    if (Array.isArray(envelope.records)) acceptFresh(envelope.records);
  };
  source.onerror = () => {
    if (source.readyState === EventSource.CLOSED) startPolling();
  };
} catch {
  startPolling();
}
`,
  };
}

// Render the explorer as one self-contained page. Unlike the
// inspector's page (a static report, no scripts by design),
// the explorer is an instrument: it carries one inline script
// that folds the records it embeds, with a fold snapshot every
// 32 entries, and renders the entry list, the state tree at
// the selected point, the diff the selected entry caused, and
// the entry's own record. Nothing leaves the page.
// The surface stamp: a hash of the page's code with every
// data-bearing part normalized out (the records payload, the
// log path, the entry count, the served instant), so the stamp
// moves only when the page's own code moves, never when the
// log grows. The live form's poller compares the stamp of the
// page it fetched against its own and reloads itself once when
// they differ: code updates reach an open tab on their own,
// while data updates keep flowing without a reload.
export function surfaceStampOfPage(
  html: string,
  data: string,
  escapedLogPath: string,
  entries: number,
): string {
  let normalized = html.split(data).join("DATA");
  normalized = normalized.split(escapedLogPath).join("LOGPATH");
  normalized = normalized.replace(/entries: \d+\./, "entries: N.");
  normalized = normalized.replace(/last refreshed [^<"]+/, "last refreshed STAMP");
  return createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

// The live page's surface stamp, read off a canonical render:
// the stamp is normalized free of data, so any render of the
// same code carries the same one. The serve mode rides it in
// the /events envelope, letting a streaming page notice its
// own code went stale without fetching the page.
export function exploreSurfaceStamp(logPath: string): string {
  const page = renderExploreHtml(logPath, [], { live: true });
  const match = /name="acta-surface" content="([0-9a-f]+)"/.exec(page);
  return match ? match[1] : "";
}

export function renderExploreHtml(
  logPath: string,
  records: LogRecord[],
  opts?: { live?: boolean },
): string {
  const data = JSON.stringify({ logPath, records }).replaceAll("<", "\\u003c");
  const fragments =
    opts?.live === true
      ? liveFragments(new Date().toISOString(), data)
      : staticFragments();
  const raw = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>acta explore: ${esc(logPath)}</title>
<style>
  body { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
         margin: 1.5rem auto; max-width: 78rem; padding: 0 1rem; color: #1a1a1a;
         background: #fdfdfc; line-height: 1.45; }
  h1 { font-size: 1.25rem; font-weight: 600; }
  h2 { font-size: 1rem; font-weight: 600; margin: 0 0 0.5rem; }
  .meta { color: #555; }
  .layout { display: flex; gap: 1.5rem; align-items: flex-start; margin-top: 1rem; }
  #entries { flex: 0 0 24rem; max-height: 80vh; overflow-y: auto;
             border: 1px solid #d8d8d2; }
  #entries button { display: block; width: 100%; text-align: left; background: none;
                    border: none; border-bottom: 1px solid #e4e4de; padding: 0.45rem 0.6rem;
                    font: inherit; font-size: 0.82rem; cursor: pointer; color: inherit; }
  #entries button:hover { background: #f2f2ec; }
  #entries button.selected { background: #e8e8da; }
  #entries .seat { color: #555; }
  #entries .actor { color: #777; font-style: italic; }
  main { flex: 1 1 auto; min-width: 0; }
  .panel { border: 1px solid #d8d8d2; padding: 0.8rem 1rem; margin-bottom: 1rem; }
  .controls { display: flex; gap: 0.6rem; align-items: center; margin-bottom: 1rem; }
  .controls button { font: inherit; font-size: 0.85rem; padding: 0.3rem 0.8rem;
                     border: 1px solid #bdbdb2; background: #f6f6f0; cursor: pointer; }
  ul.tree { list-style: none; margin: 0; padding-left: 1.1rem; font-size: 0.85rem; }
  ul.tree.root { padding-left: 0; }
  .key { color: #444; font-weight: 600; }
  .leaf { word-break: break-all; }
  details > summary { cursor: pointer; }
  table { border-collapse: collapse; width: 100%; font-size: 0.82rem; }
  th, td { text-align: left; padding: 0.3rem 0.5rem; border-bottom: 1px solid #e4e4de;
           vertical-align: top; word-break: break-all; }
  .added { color: #14661e; }
  .removed { color: #a11; }
  .changed { color: #8a6d00; }
  pre { font-size: 0.82rem; white-space: pre-wrap; word-break: break-all; margin: 0; }
  .empty { color: #555; }
  .cp-session { padding: 0.3rem 0; border-bottom: 1px solid #eeeee8; font-size: 0.88rem; }
  .cp-session:last-child { border-bottom: none; }
${CHECKPOINTS_CSS}</style>
</head>
<body>
<h1>acta explore</h1>
<p class="meta">log: ${esc(logPath)}</p>
<p class="meta">entries: ${records.length}. The state at any point is the fold of the entries up to it; pick an entry and read the tree it left behind.</p>
${fragments.liveLine}<div class="layout">
  <nav id="entries" aria-label="entries"></nav>
  <main>
    <div class="controls">
      <button id="prev" type="button">previous</button>
      <button id="next" type="button">next</button>
      <span id="position"></span>
    </div>
    <section class="panel"><h2>Declared sessions: checkpoints</h2><div id="checkpoints"></div></section>
    <section class="panel"><h2>State tree</h2><div id="tree"></div></section>
    <section class="panel"><h2>What this entry changed</h2><div id="diff"></div></section>
    <section class="panel"><h2>The entry</h2><pre id="record"></pre></section>
  </main>
</div>
${fragments.actaData}<script>
const DATA = ${data};
${fragments.recordsDecl} records = DATA.records;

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
${CHECKPOINTS_SCRIPT}
let workerByTaskCache = null;
function workerByTask() {
  if (workerByTaskCache) return workerByTaskCache;
  const map = {};
  for (const r of records) {
    const p = asRecord(r.payload);
    if (p && typeof p.task === "string" && typeof p.worker === "string" && p.worker) {
      map[p.task] = p.worker;
    }
  }
  workerByTaskCache = map;
  return map;
}
function actorFor(record) {
  const payload = asRecord(record.payload);
  if (!payload) return null;
  if (typeof payload.worker === "string" && payload.worker) return payload.worker;
  if (typeof payload.actor === "string" && payload.actor) return payload.actor;
  if (typeof payload.task === "string" && workerByTask()[payload.task]) {
    return workerByTask()[payload.task];
  }
  return null;
}
function emptyState() { return { version: 0, slices: {} }; }
function applyRecord(state, record) {
  const next = structuredClone(state);
  let slice = next.slices[record.slice];
  if (!slice) {
    slice = { lastSeat: null, lastTransition: null, lastVersion: 0, entries: 0, subjects: {}, loose: {} };
    next.slices[record.slice] = slice;
  }
  slice.lastSeat = record.seat;
  slice.lastTransition = record.transition;
  slice.lastVersion = record.version;
  slice.entries += 1;
  const payload = asRecord(record.payload);
  const subject = subjectOf(record.payload);
  if (subject !== null && payload) {
    const prior = slice.subjects[subject];
    slice.subjects[subject] = {
      fields: Object.assign({}, prior ? prior.fields : {}, payload),
      seat: record.seat, transition: record.transition,
      version: record.version, writes: (prior ? prior.writes : 0) + 1
    };
  } else if (payload) {
    slice.loose = Object.assign({}, slice.loose, payload);
  }
  next.version = record.version;
  return next;
}
// Fold snapshots every 32 entries: foldAt(n) starts from the
// nearest snapshot at or before n, never from zero.
const SNAP_EVERY = 32;
const snapshots = new Map([[0, emptyState()]]);
function foldAt(n) {
  let base = Math.floor(n / SNAP_EVERY) * SNAP_EVERY;
  while (!snapshots.has(base)) base -= SNAP_EVERY;
  let state = snapshots.get(base);
  for (let i = base; i < n; i += 1) {
    state = applyRecord(state, records[i]);
    if ((i + 1) % SNAP_EVERY === 0) snapshots.set(i + 1, state);
  }
  return state;
}
function publicTree(state) {
  const slices = {};
  for (const [name, slice] of Object.entries(state.slices)) {
    const subjects = {};
    for (const [subject, entry] of Object.entries(slice.subjects)) {
      subjects[subject] = Object.assign({}, entry.fields, {
        _seat: entry.seat, _transition: entry.transition,
        _version: entry.version, _writes: entry.writes
      });
    }
    const node = {
      _lastSeat: slice.lastSeat, _lastTransition: slice.lastTransition,
      _lastVersion: slice.lastVersion, _entries: slice.entries
    };
    if (Object.keys(slice.loose).length > 0) node.loose = slice.loose;
    node.subjects = subjects;
    slices[name] = node;
  }
  return { version: state.version, slices };
}
function leavesOf(value, path, out) {
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) { out.set(path, value); return; }
    for (const [key, child] of entries) leavesOf(child, path + "." + key, out);
    return;
  }
  out.set(path, value);
}
function diffTrees(before, after) {
  const b = new Map(); const a = new Map();
  leavesOf(before, "", b); leavesOf(after, "", a);
  const diff = [];
  for (const [path, value] of a) {
    if (!b.has(path)) diff.push({ path, kind: "added", after: value });
    else if (JSON.stringify(b.get(path)) !== JSON.stringify(value)) {
      diff.push({ path, kind: "changed", before: b.get(path), after: value });
    }
  }
  for (const [path, value] of b) {
    if (!a.has(path)) diff.push({ path, kind: "removed", before: value });
  }
  return diff;
}
function show(value) {
  const text = JSON.stringify(value);
  return text === undefined ? "undefined" : text;
}
function treeHtml(value, isRoot) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return '<span class="leaf">' + escapeHtml(show(value)) + "</span>";
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return '<span class="leaf">{}</span>';
  const items = entries.map(([key, child]) => {
    if (typeof child === "object" && child !== null && !Array.isArray(child)
        && Object.keys(child).length > 0) {
      return "<li><details open><summary><span class=\\"key\\">" + escapeHtml(key)
        + "</span></summary>" + treeHtml(child, false) + "</details></li>";
    }
    return "<li><span class=\\"key\\">" + escapeHtml(key) + "</span>: "
      + treeHtml(child, false) + "</li>";
  }).join("");
  return '<ul class="tree' + (isRoot ? " root" : "") + '">' + items + "</ul>";
}
function escapeHtml(text) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

let selected = records.length;
const entriesEl = document.getElementById("entries");
${fragments.entriesBuild}
function select(n) {
  selected = Math.max(0, Math.min(records.length, n));
  const state = publicTree(foldAt(selected));
  document.getElementById("position").textContent = selected === 0
    ? "the empty state, before any entry"
    : "state after entry " + selected + " of " + records.length
      + " (version " + state.version + ")";
  document.getElementById("tree").innerHTML = treeHtml(state, true);
  // The declared sessions as of the selected point: the same
  // derivation the Agora page runs, over the entries up to it.
  const declaredViews = sessionCheckpoints(records.slice(0, selected));
  document.getElementById("checkpoints").innerHTML = declaredViews.length
    ? declaredViews.map((view) => '<div class="cp-session"><strong>' + escapeHtml(view.session)
        + "</strong>" + checkpointsBlockHtml(view) + "</div>").join("")
    : '<p class="empty">No session stands declared at this point.</p>';
  const diffEl = document.getElementById("diff");
  if (selected === 0) {
    diffEl.innerHTML = '<p class="empty">No entry selected.</p>';
    document.getElementById("record").textContent = "";
  } else {
    const before = publicTree(foldAt(selected - 1));
    const diff = diffTrees(before, state);
    diffEl.innerHTML = diff.length === 0
      ? '<p class="empty">This entry changed no leaf of the derived tree.</p>'
      : "<table><tr><th>path</th><th>change</th><th>before</th><th>after</th></tr>"
        + diff.map((leaf) => "<tr><td>" + escapeHtml(leaf.path.replace(/^\\./, "")) + "</td>"
          + '<td class="' + leaf.kind + '">' + leaf.kind + "</td><td>"
          + (leaf.before === undefined ? "" : escapeHtml(show(leaf.before))) + "</td><td>"
          + (leaf.after === undefined ? "" : escapeHtml(show(leaf.after))) + "</td></tr>").join("")
        + "</table>";
    document.getElementById("record").textContent =
      JSON.stringify(records[selected - 1], null, 2);
  }
${fragments.toggleSelected}
  document.getElementById("prev").disabled = selected === 0;
  document.getElementById("next").disabled = selected === records.length;
}
document.getElementById("prev").addEventListener("click", () => select(selected - 1));
document.getElementById("next").addEventListener("click", () => select(selected + 1));
document.addEventListener("keydown", (event) => {
  if (event.key === "ArrowDown" || event.key === "ArrowRight") select(selected + 1);
  if (event.key === "ArrowUp" || event.key === "ArrowLeft") select(selected - 1);
});
select(records.length);
const pointMatch = /^#point-(\\d+)$/.exec(location.hash);
if (pointMatch) {
  const point = Number(pointMatch[1]);
  if (point >= 1 && point <= records.length) select(point);
  history.replaceState(null, "", location.pathname + location.search);
}
${fragments.poller}</script>
</body>
</html>
`;
  const stamp = surfaceStampOfPage(raw, data, esc(logPath), records.length);
  return raw.replace(
    '<meta charset="utf-8">',
    `<meta charset="utf-8">\n<meta name="acta-surface" content="${stamp}">`,
  );
}

// Read a log from disk and render its explorer page.
export function exploreLog(logPath: string): string {
  const records = new Log(logPath).readAll();
  return renderExploreHtml(logPath, records);
}

// Read a log from disk and render its explorer page in the
// live form: the form the serve mode answers with, newest
// entry at the top and the page polling for the fresh fold.
export function exploreLogLive(logPath: string): string {
  const records = new Log(logPath).readAll();
  return renderExploreHtml(logPath, records, { live: true });
}
