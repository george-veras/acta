import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileVersion, type RenderedPage } from "./serve.ts";
import { surfaceStampOfPage } from "./explore.ts";
import { CAMINHOS_CSS, CAMINHOS_SCRIPT } from "./caminhos-view.ts";

// The /caminhos page: the three Mandato trails on the explorer site.
// Version one serves them from a composed records file, caminhos.json
// beside the served log, NOT from the Acta log fold: the trails are
// Mandato program paths, not log subjects. The page names its source
// file and the file's composedAt in its header, so a stale file reads
// stale on its face; the serving instant is never offered as the
// data's age.
//
// The server reads the file fresh on every request, as serveLog
// re-renders per request. A missing file renders a named empty
// state, an unreadable or malformed one its named refusal; neither
// throws, so neither is a 500 and neither touches the other routes.
//
// The page is one self-contained document in the agora-page shape:
// the source embedded as JSON, derived and rendered through
// CAMINHOS_SCRIPT. The server runs the same script once to inline a
// first paint, and the browser re-renders on load with its own date.
//
// Refresh: acta-explorador-relogio-vivo has not landed at this
// front's base (no src/live-clock.ts), so the page carries the
// pattern in force: the /events stream, here as the trigger to
// re-read the page, and a poll of the page itself, which also
// carries recompositions of the file that move no log entry. The
// surface stamp is the explorer's own (surfaceStampOfPage): a page
// whose code moved reloads itself, keeping the reader's view choices.
// When relogio-vivo lands, its shared clock reaches this page by the
// same swap it performs on Explore and Agora; its swap list names
// /caminhos.

export interface CaminhosSource {
  recordsPath: string;
  status: "ok" | "missing" | "refused";
  reason: string | null;
  composedAt: string | null;
  trails: unknown[];
}

export const CAMINHOS_FILE = "caminhos.json";

export function caminhosPathOf(logPath: string): string {
  return join(dirname(logPath), CAMINHOS_FILE);
}

function messageOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

export function readCaminhosSource(recordsPath: string): CaminhosSource {
  const refused = (reason: string): CaminhosSource => ({
    recordsPath,
    status: "refused",
    reason,
    composedAt: null,
    trails: [],
  });
  if (!existsSync(recordsPath)) {
    return { recordsPath, status: "missing", reason: null, composedAt: null, trails: [] };
  }
  let text: string;
  try {
    text = readFileSync(recordsPath, "utf8");
  } catch (caught) {
    return refused("the file cannot be read: " + messageOf(caught));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (caught) {
    return refused("the file is not valid JSON: " + messageOf(caught));
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return refused("the file is not an object of the shape { composedAt, trails }");
  }
  const bag = parsed as Record<string, unknown>;
  if (typeof bag.composedAt !== "string" || bag.composedAt === "") {
    return refused("the file names no composedAt, so the age of its data cannot be read");
  }
  if (!Array.isArray(bag.trails)) return refused("the file carries no trails list");
  return { recordsPath, status: "ok", reason: null, composedAt: bag.composedAt, trails: bag.trails };
}

function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

interface ScriptForm {
  caminhosBodyHtml: (data: CaminhosSource, today: string, choices: Record<string, string>) => string;
  caminhosSourceLineHtml: (data: CaminhosSource) => string;
}

let compiled: ScriptForm | null = null;
function scriptForm(): ScriptForm {
  if (!compiled) {
    compiled = new Function(
      `${CAMINHOS_SCRIPT}\nreturn { caminhosBodyHtml, caminhosSourceLineHtml };`,
    )() as ScriptForm;
  }
  return compiled;
}

export function localToday(now: Date = new Date()): string {
  return now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0") + "-"
    + String(now.getDate()).padStart(2, "0");
}

const CAMINHOS_LIVE_SCRIPT = `
let current = DATA;
const CHOICE_KEY = "acta-caminhos-choices";
let choices = {};
try { choices = JSON.parse(sessionStorage.getItem(CHOICE_KEY) || "{}") || {}; } catch { choices = {}; }
function localToday() {
  const now = new Date();
  return now.getFullYear() + "-" + String(now.getMonth() + 1).padStart(2, "0") + "-"
    + String(now.getDate()).padStart(2, "0");
}
let renderedToday = "";
const mainEl = document.getElementById("caminhos");
function renderAll() {
  renderedToday = localToday();
  mainEl.innerHTML = caminhosBodyHtml(current, renderedToday, choices);
  document.getElementById("source-line").innerHTML = caminhosSourceLineHtml(current);
}
mainEl.addEventListener("click", (event) => {
  const button = event.target.closest("[data-view-choice]");
  if (!button) return;
  choices[button.dataset.trail] = button.dataset.viewChoice;
  try { sessionStorage.setItem(CHOICE_KEY, JSON.stringify(choices)); } catch {}
  renderAll();
});
renderAll();
const liveLineEl = document.getElementById("live-line");
const POLL_MS = 10000;
async function refresh(how) {
  let doc;
  try {
    const response = await fetch(window.location.href, { cache: "no-store" });
    if (!response.ok) return;
    doc = new DOMParser().parseFromString(await response.text(), "text/html");
  } catch { return; }
  const ownSurface = document.querySelector('meta[name="acta-surface"]')?.content;
  const freshSurface = doc.querySelector('meta[name="acta-surface"]')?.content;
  if (ownSurface && freshSurface && ownSurface !== freshSurface) {
    location.reload();
    return;
  }
  const el = doc.getElementById("caminhos-data");
  if (!el) return;
  let fresh;
  try { fresh = JSON.parse(el.textContent); } catch { return; }
  if (liveLineEl) liveLineEl.textContent = "live: " + how + ", records file re-read at " + new Date().toISOString();
  if (JSON.stringify(fresh) !== JSON.stringify(current) || localToday() !== renderedToday) {
    current = fresh;
    renderAll();
  }
}
setInterval(() => refresh("polling every 10s"), POLL_MS);
try {
  const source = new EventSource("/events");
  source.onmessage = () => refresh("the log moved");
} catch {}
`;

export function renderCaminhosHtml(source: CaminhosSource, today: string = localToday()): string {
  const data = JSON.stringify(source).replaceAll("<", "\\u003c");
  let body: string;
  let sourceLine: string;
  try {
    body = scriptForm().caminhosBodyHtml(source, today, {});
    sourceLine = scriptForm().caminhosSourceLineHtml(source);
  } catch (caught) {
    body = '<p class="cm-refused" data-state="render-failed">The trails did not render: '
      + esc(messageOf(caught)) + "</p>";
    sourceLine = "source: <code>" + esc(source.recordsPath) + "</code>";
  }
  const page = (stampMeta: string, line: string, main: string): string => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">${stampMeta}
<title>acta caminhos: ${esc(source.recordsPath)}</title>
<style>
  body { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
         margin: 1.5rem auto; max-width: 78rem; padding: 0 1rem; color: #1a1a1a;
         background: #fdfdfc; line-height: 1.45; }
  h1 { font-size: 1.25rem; font-weight: 600; }
  .meta { color: #555; }
  a { color: #1f5fbf; }
${CAMINHOS_CSS}</style>
</head>
<body>
<h1>acta caminhos</h1>
<p class="meta">the Mandato trails, read from the composed records file beside the log, not from the log fold · <a href="/">explore</a> · <a href="/agora">agora</a></p>
<p class="meta" id="source-line">${line}</p>
<p class="meta" id="live-line">live: connecting…</p>
<main id="caminhos">${main}</main>
<script type="application/json" id="caminhos-data">${data}</script>
<script>
const DATA = JSON.parse(document.getElementById("caminhos-data").textContent);
${CAMINHOS_SCRIPT}
${CAMINHOS_LIVE_SCRIPT}
</script>
</body>
</html>
`;
  const stamp = surfaceStampOfPage(page("", "SOURCE", "BODY"), data, esc(source.recordsPath), source.trails.length);
  return page(`\n<meta name="acta-surface" content="${stamp}">`, sourceLine, body);
}

// The renderer the serve form registers for /caminhos: the records
// file beside the log, read fresh, with its trail count as the
// entries figure.
export function caminhosPage(logPath: string): RenderedPage {
  const source = readCaminhosSource(caminhosPathOf(logPath));
  // The trails file beside the log is this page's input, so it
  // is the version a conditional poll revalidates against.
  return {
    html: renderCaminhosHtml(source),
    entries: source.trails.length,
    version: fileVersion(caminhosPathOf(logPath)),
  };
}
