import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileVersion, type RenderedPage } from "./serve.ts";
import { surfaceStampOfPage } from "./explore.ts";
import { LIVE_CLOCK_SCRIPT } from "./live-clock.ts";
import { EPICOS_CSS, EPICOS_SCRIPT } from "./epicos-view.ts";

// The /epicos page: the Mandato epics board on the explorer site,
// read-only. Version one serves it from a composed records file,
// epicos.json beside the served log, NOT from the Acta log fold: the
// epics are Mandato program state, composed by the supervisor passes
// from etiquetas.json and the epic sweep, not log subjects. The page
// names its source file and the file's composedAt in its header, so
// a stale file reads stale on its face; the serving instant is never
// offered as the data's age.
//
// The server reads the file fresh on every request, as serveLog
// re-renders per request. A missing file renders a named empty
// state, an unreadable or malformed one its named refusal; neither
// throws, so neither is a 500 and neither touches the other routes.
//
// The page is one self-contained document in the caminhos-page
// shape: the source embedded as JSON, derived and rendered through
// EPICOS_SCRIPT, which the server also runs once to inline the
// first paint, so the bars stand before any script runs.
//
// Refresh is the shared live clock (src/live-clock.ts), embedded
// verbatim. The clock reads the page's acta-data element as a
// records list and accepts a fresh list only when its length or
// last version moved, so the page embeds its source as a single
// record whose version is a fingerprint of the source: the tick's
// refetch re-reads the file through the server, a recomposition
// changes the fingerprint and reaches the page on the next tick,
// and the log records the events stream carries are offered to the
// page and declined, since they carry no board.

export interface EpicosSource {
  recordsPath: string;
  status: "ok" | "missing" | "refused";
  reason: string | null;
  composedAt: string | null;
  verdict: string | null;
  rows: unknown[];
  // Recent landings from pousos.json beside the board, or the named
  // absence. Optional on purpose: an older host without the file
  // still serves its board, with the absence said on the page.
  pousos?: unknown;
  progresso?: unknown;
}

export const EPICOS_FILE = "epicos.json";
export const POUSOS_FILE = "pousos.json";
export const PROGRESSO_FILE = "progresso.json";

// The landings file, read fresh beside the board. Shape checking
// stops at the door the view needs (an object carrying dias); the
// view normalizes item by item, so one malformed landing drops
// itself instead of refusing the board the owner came to read.
export function readPousosSource(recordsPath: string): unknown {
  const path = join(dirname(recordsPath), POUSOS_FILE);
  if (!existsSync(path)) return { status: "missing" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (caught) {
    return { status: "refused", reason: "pousos.json não leu como JSON: " + messageOf(caught) };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)
      || !Array.isArray((parsed as Record<string, unknown>).dias)) {
    return { status: "refused", reason: "pousos.json não tem a forma { janela, nota, dias }" };
  }
  return { ...(parsed as Record<string, unknown>), status: "ok" };
}

export function epicosPathOf(logPath: string): string {
  return join(dirname(logPath), EPICOS_FILE);
}

export function readProgressoSource(recordsPath: string): unknown {
  const path = join(dirname(recordsPath), PROGRESSO_FILE);
  if (!existsSync(path)) return { status: "missing" };
  let parsed: unknown;
  try { parsed = JSON.parse(readFileSync(path, "utf8")); }
  catch (caught) { return { status: "refused", reason: "progresso.json não leu como JSON: " + messageOf(caught) }; }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { status: "refused", reason: "progresso.json não é um objeto" };
  }
  return { ...(parsed as Record<string, unknown>), status: "ok" };
}

function messageOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

export function readEpicosSource(recordsPath: string): EpicosSource {
  const refused = (reason: string): EpicosSource => ({
    recordsPath,
    status: "refused",
    reason,
    composedAt: null,
    verdict: null,
    rows: [],
  });
  if (!existsSync(recordsPath)) {
    return { recordsPath, status: "missing", reason: null, composedAt: null, verdict: null, rows: [] };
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
    return refused("the file is not an object of the shape { composedAt, verdict, rows }");
  }
  const bag = parsed as Record<string, unknown>;
  if (typeof bag.composedAt !== "string" || bag.composedAt === "") {
    return refused("the file names no composedAt, so the age of its data cannot be read");
  }
  if (typeof bag.verdict !== "string") return refused("the file carries no verdict line");
  if (!Array.isArray(bag.rows)) return refused("the file carries no rows list");
  return {
    recordsPath,
    status: "ok",
    reason: null,
    composedAt: bag.composedAt,
    verdict: bag.verdict,
    rows: bag.rows,
  };
}

function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

interface ScriptForm {
  epicosBodyHtml: (data: EpicosSource) => string;
  epicosSourceLineHtml: (data: EpicosSource) => string;
}

let compiled: ScriptForm | null = null;
function scriptForm(): ScriptForm {
  if (!compiled) {
    compiled = new Function(
      `${EPICOS_SCRIPT}\nreturn { epicosBodyHtml, epicosSourceLineHtml };`,
    )() as ScriptForm;
  }
  return compiled;
}

// The version the live clock compares: a fingerprint of the whole
// source, so any recomposition (a new composedAt, a moved count, a
// new motivo, a file gone or refused) reads as a change.
export function epicosFingerprint(source: EpicosSource): string {
  return createHash("sha256").update(JSON.stringify(source)).digest("hex").slice(0, 16);
}

const EPICOS_LIVE_SCRIPT = `
function epicosOf(records) {
  const last = Array.isArray(records) && records.length ? records[records.length - 1] : null;
  return last && typeof last.epicos === "object" && last.epicos !== null ? last.epicos : null;
}
let current = DATA.records;
const mainEl = document.getElementById("epicos");
function renderAll() {
  const source = epicosOf(current);
  if (!source) return;
  mainEl.innerHTML = epicosBodyHtml(source);
  document.getElementById("source-line").innerHTML = epicosSourceLineHtml(source);
}
renderAll();
${LIVE_CLOCK_SCRIPT}startLiveClock({
  currentRecords: () => current,
  accept: (fresh) => { if (!epicosOf(fresh)) return; current = fresh; renderAll(); },
  atTop: () => window.scrollY <= 4,
  beforeReload: () => {},
});
`;

export function renderEpicosHtml(source: EpicosSource): string {
  const data = JSON.stringify({ records: [{ version: epicosFingerprint(source), epicos: source }] })
    .replaceAll("<", "\\u003c");
  let body: string;
  let sourceLine: string;
  try {
    body = scriptForm().epicosBodyHtml(source);
    sourceLine = scriptForm().epicosSourceLineHtml(source);
  } catch (caught) {
    body = '<p class="ep-refused" data-state="render-failed">The board did not render: '
      + esc(messageOf(caught)) + "</p>";
    sourceLine = "source: <code>" + esc(source.recordsPath) + "</code>";
  }
  const page = (stampMeta: string, line: string, main: string): string => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">${stampMeta}
<title>acta epicos: ${esc(source.recordsPath)}</title>
<style>
  body { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
         margin: 1.5rem auto; max-width: 78rem; padding: 0 1rem; color: #1a1a1a;
         background: #fdfdfc; line-height: 1.45; }
  h1 { font-size: 1.25rem; font-weight: 600; }
  .meta { color: #555; }
  a { color: #1f5fbf; }
${EPICOS_CSS}</style>
</head>
<body>
<h1>acta epicos</h1>
<p class="meta">the Mandato epics board, read-only, read from the composed records file beside the log, not from the log fold · <a href="/">explore</a> · <a href="/agora">agora</a> · <a href="/caminhos">caminhos</a></p>
<p class="meta" id="source-line">${line}</p>
<p class="meta" id="live-line">live: connecting…</p>
<main id="epicos">${main}</main>
<script type="application/json" id="acta-data">${data}</script>
<script>
const DATA = JSON.parse(document.getElementById("acta-data").textContent);
${EPICOS_SCRIPT}
${EPICOS_LIVE_SCRIPT}
</script>
</body>
</html>
`;
  const stamp = surfaceStampOfPage(page("", "SOURCE", "BODY"), data, esc(source.recordsPath), source.rows.length);
  return page(`\n<meta name="acta-surface" content="${stamp}">`, sourceLine, body);
}

// The renderer the serve form registers for /epicos: the records
// file beside the log, read fresh, with its row count as the
// entries figure.
export function epicosPage(logPath: string): RenderedPage {
  const source = readEpicosSource(epicosPathOf(logPath));
  source.pousos = readPousosSource(epicosPathOf(logPath));
  source.progresso = readProgressoSource(epicosPathOf(logPath));
  // This page folds the file beside the log, not the log, so it
  // names that file as its version: a conditional poll must go
  // stale when the board is rewritten, log moved or not.
  return {
    html: renderEpicosHtml(source),
    entries: source.rows.length,
    // Both files name the version, so a conditional poll goes stale
    // when either the board or the landings are rewritten.
    version: fileVersion(epicosPathOf(logPath), join(dirname(epicosPathOf(logPath)), POUSOS_FILE), join(dirname(epicosPathOf(logPath)), PROGRESSO_FILE)),
  };
}
