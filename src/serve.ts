import { createServer, type IncomingMessage, type IncomingHttpHeaders, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, readFileSync, statSync, watch, type FSWatcher } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { HEARTBEAT_MS } from "./live-clock.ts";

// The live reading surface: a small HTTP server over one log,
// node:http only, bound to localhost. It holds no state of its
// own: on every request to / it re-reads the log from disk,
// re-folds it and renders the page fresh, so a page a reader
// leaves open shows the log as it stands at that second, not
// as it stood when the server started. That is the whole live
// property, and it costs nothing because the folds are pure.
//
// The renderer is the caller's: the inspector's fold or the
// explorer's, each returning the page and the entry count it
// folded. The served page carries one line the static render
// does not: the instant it was served and the entries it read,
// so a reader can tell a live answer from a saved file.
//
// The state contract: when the caller also supplies a state
// folder, the server answers two more routes over the same
// fold. GET /state.json returns the folded state as JSON, in
// an envelope naming the log, the entry count and the serving
// instant; GET /events is a server-sent events stream that
// sends that envelope on connect and again whenever the log
// file changes and the fold's entry count moves, so a client
// is pushed the new state instead of polling for it. The fold
// has one home, here on the server; every client of the
// contract (a page, a dashboard, a tool) renders the same
// state and folds nothing itself. Without a state folder the
// two routes are 404, like any other path. The stream also has
// a signal shape, GET /events?shape=signal, for a client that
// only needs to know the log moved: the entry count and the
// serving instant on connect and on every change, none of the
// log itself, and no fold paid for it. The full envelope rides
// text/event-stream uncompressed, so a small page waking on it
// was pulling the whole history on every checkpoint; the
// signal lets that page answer a moved count with its own
// conditional refetch instead. The signal needs only the log,
// so it stands even without a state folder.
//
// The heartbeat: while any client holds the events stream, the
// server sends every client a ping on a fixed cadence
// (HEARTBEAT_MS, src/live-clock.ts), log changed or not, as a
// named event ("event: ping") carrying the serving instant and
// the log's current entry count. A change still pushes at once,
// as an unnamed message in the envelope above, untouched, so a
// client that ignores named events reads the stream it read
// before. The ping is what lets a page tell a still log from a
// dead stream.
//
// The write routes: a caller may hand the server write routes
// (options.writes, path to handler). They are the serve's only
// mutation surface and they answer POST alone, under one
// discipline the server applies before any handler runs: a
// non-POST method is refused by name (405, allow: POST); a request
// whose Origin, when present, or whose Referer, when present, is
// not this page's own origin (http://127.0.0.1:<port> or
// http://localhost:<port>, the loopback host the server binds,
// on the port it holds) is refused by name (403), so a page on
// another origin cannot drive a write through the owner's browser;
// a body that is not JSON, or larger than 64 KiB, is refused by
// name. Every refusal is a JSON body {ok: false, refusal, reason},
// never a silent no-op. What a write route may write is the
// handler's own, narrow authority (src/answer.ts). Without write
// routes the server is the read surface it always was.
//
// The weight of a live page: folding fresh on every request is
// cheap on this machine and expensive on the reader's, because
// the live clock refetches its page every heartbeat as the floor
// under the stream (src/live-clock.ts). Measured on 2026-12-18,
// /decisions answered 2,850,544 bytes, most of it closed history
// that does not change between heartbeats, and the owner's phone
// pulled the whole thing every five seconds. Two ordinary HTTP
// mechanisms answer that without touching the live property.
// Pages and /state.json carry an ETag naming the inputs they
// folded, so a poll over unchanged inputs answers 304 with no
// body at all; and a body that does travel travels gzipped when
// the client accepts it. The ETag is weak on purpose: the served
// line and the rendered ages move with the clock while the fold
// stands still, and it is the fold, not the clock, that the poll
// asks about. A renderer names its inputs in RenderedPage.version
// (fileVersion below, over the files it read); without one the
// log itself is the version, which is the truth for every page
// that folds the log alone. The tag also carries this process's
// boot, so a restart, which is how new page code arrives, makes
// every held tag stale and the next poll fetches in full.
//
// The queue behind one thread: a synchronous fold holds the whole
// process while it runs, so folding again for every request, every
// ping and every change push makes readers wait behind each other,
// and under load a reader can wait past its own deadline for a
// first byte. Three cuts keep the live property and drop the
// repeated work. The state fold is held by the log's version, so
// /state.json, the events stream and a change push over an unmoved
// log reuse the fold already paid for, while the serving instant
// stays fresh on every answer. A conditional request is answered
// before any fold: /state.json versions the log alone, and a page
// remembers the version its last render named, so a held tag over
// inputs still current is a 304 that cost a stat, not a render.
// An unconditional page request still renders fresh, because the
// ages on it belong to the clock. And the ping counts the log's
// lines instead of folding a state it would throw away.
//
// A log missing at request time is a 500 with a plain message,
// never a crash: the server stays up, and the next request
// after the log returns answers normally. Any other path is
// a 404.

export interface RenderedPage {
  // A page, or a data body with its own content type. Exactly
  // one of the two: html gets the served line and the tag meta,
  // a data body travels as the renderer wrote it, because a
  // JSON reader should never have to pick its document out of
  // markup the serve stapled around it. Both earn the same
  // ETag, conditional answer and gzip.
  html?: string;
  body?: string;
  contentType?: string;
  entries: number;
  // The identity of the inputs this render folded, for the ETag.
  // Absent, the serve versions the page by the log alone.
  version?: string;
}

// A version string over the files a render read: size and
// modification instant each, absent named as absent. The log is
// append-only and the complements beside it are rewritten whole,
// so the pair moves exactly when a reader's copy goes stale.
export function fileVersion(...paths: string[]): string {
  return JSON.stringify(
    paths.map((path) => {
      try {
        const stat = statSync(path);
        return [path, stat.size, stat.mtimeMs];
      } catch {
        return [path, null, null];
      }
    }),
  );
}

// Whether a version fileVersion named still describes the files
// it named. The version carries its paths, so the serve can ask
// this about a page whose inputs it does not know, which is what
// lets a conditional poll skip the render entirely. A version in
// any other shape (a renderer's own string) is not revalidatable
// here, and the page simply renders, as it always did.
function versionStillCurrent(version: string): boolean {
  let named: unknown = null;
  try {
    named = JSON.parse(version);
  } catch {
    // not the JSON shape; the plain shape below may still fit
  }
  if (Array.isArray(named)) {
    if (named.length === 0) return false;
    const paths: string[] = [];
    for (const entry of named) {
      if (!Array.isArray(entry) || entry.length !== 3 || typeof entry[0] !== "string") return false;
      paths.push(entry[0]);
    }
    return fileVersion(...paths) === version;
  }
  // The plain shape fileVersion produced before it carried its
  // paths in JSON, path:size:mtimeMs joined by bars, with absent
  // named as absent. Host pages copied that helper while it read
  // this way, and their polls deserve the same cheap 304, so the
  // serve still revalidates it. The path is everything before the
  // last two fields, which keeps a colon in a path harmless.
  const parts = version.split("|");
  const paths: string[] = [];
  for (const part of parts) {
    const match = /^(.+):(?:\d+:[\d.]+|absent)$/.exec(part);
    if (!match) return false;
    paths.push(match[1]);
  }
  const current = paths
    .map((path) => {
      try {
        const stat = statSync(path);
        return `${path}:${stat.size}:${stat.mtimeMs}`;
      } catch {
        return `${path}:absent`;
      }
    })
    .join("|");
  return current === version;
}

// This process's boot, in every ETag: new code arrives by
// restart, and a tag held across one must not match.
const BOOT = randomBytes(6).toString("hex");

function etagOf(route: string, version: string): string {
  const hash = createHash("sha256").update(version).digest("hex").slice(0, 24);
  return `W/"${BOOT}-${route}-${hash}"`;
}

function holdsTag(request: IncomingMessage, etag: string): boolean {
  const held = request.headers["if-none-match"];
  if (!held) return false;
  return held.split(",").some((tag) => tag.trim() === etag || tag.trim() === "*");
}

// Below this a body is not worth the gzip header dance; every
// real page here is far above it.
const GZIP_FLOOR = 1024;

// One body out the door: the ETag when the route has one, gzip
// when the client accepts it and the body earns it, and the
// length either way, so a reader can tell what a poll cost.
function send(
  request: IncomingMessage,
  response: ServerResponse,
  contentType: string,
  body: string,
  etag?: string,
): void {
  const headers: Record<string, string> = {
    "content-type": contentType,
    // Revalidate every time: the tag makes that nearly free, and
    // a cache answering from its shelf would break the live page.
    "cache-control": "no-cache",
    vary: "accept-encoding",
  };
  if (etag) headers.etag = etag;
  const acceptsGzip = /\bgzip\b/.test(String(request.headers["accept-encoding"] ?? ""));
  const raw = Buffer.from(body, "utf8");
  if (acceptsGzip && raw.length >= GZIP_FLOOR) {
    const packed = gzipSync(raw);
    headers["content-encoding"] = "gzip";
    headers["content-length"] = String(packed.length);
    response.writeHead(200, headers);
    response.end(packed);
    return;
  }
  headers["content-length"] = String(raw.length);
  response.writeHead(200, headers);
  response.end(raw);
}

function notModified(response: ServerResponse, etag: string): void {
  response.writeHead(304, { etag, "cache-control": "no-cache", vary: "accept-encoding" });
  response.end();
}

export type LogRenderer = (logPath: string) => RenderedPage;

export interface FoldedState {
  entries: number;
  state: unknown;
}

export type LogStateFolder = (logPath: string) => FoldedState;

function plain(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  response.end(body);
}

export type EventsExtra = (logPath: string) => Record<string, unknown>;

export interface WriteResult {
  status: number;
  body: Record<string, unknown>;
}

export type WriteRoute = (logPath: string, body: unknown) => Promise<WriteResult>;

export interface ServeOptions {
  // The ping cadence on the events stream; the tests shorten it.
  heartbeatMs?: number;
  // The POST routes, path to handler; absent, the serve only reads.
  writes?: Record<string, WriteRoute>;
}

const WRITE_BODY_CAP = 64 * 1024;

function json(
  response: ServerResponse,
  status: number,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): void {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers,
  });
  response.end(JSON.stringify(body) + "\n");
}

function refuse(
  response: ServerResponse,
  status: number,
  refusal: string,
  reason: string,
  headers: Record<string, string> = {},
): void {
  json(response, status, { ok: false, refusal, reason }, headers);
}

// The same-origin rule of the write routes: an Origin, when
// present, and a Referer, when present, must each name this page's
// own origin. A request carrying neither (a local process, curl)
// passes this rule: it stands inside the local-user trust boundary
// the answer handler names (src/answer.ts).
export function foreignOriginRefusal(
  headers: IncomingHttpHeaders,
  port: number,
): { refusal: string; reason: string } | null {
  const own = [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
  const origin = headers.origin;
  if (origin !== undefined && !own.includes(origin)) {
    return {
      refusal: "foreign-origin",
      reason: `foreign Origin: ${origin} is not this page's origin (${own.join(" or ")})`,
    };
  }
  const referer = headers.referer;
  if (referer !== undefined) {
    let refererOrigin = "an unreadable Referer";
    try {
      refererOrigin = new URL(referer).origin;
    } catch {
      // stays unreadable, and an unreadable Referer is foreign
    }
    if (!own.includes(refererOrigin)) {
      return {
        refusal: "foreign-referer",
        reason: `foreign Referer: ${referer} is not on this page's origin (${own.join(" or ")})`,
      };
    }
  }
  return null;
}

function readBody(request: IncomingMessage, cap: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > cap) over = true;
      else chunks.push(chunk);
    });
    request.on("end", () => resolve(over ? null : Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

export function serveLog(
  logPath: string,
  render: LogRenderer,
  port: number,
  foldState?: LogStateFolder,
  eventsExtra?: EventsExtra,
  pages?: Record<string, LogRenderer>,
  options?: ServeOptions,
): Server {
  const heartbeatMs = options?.heartbeatMs ?? HEARTBEAT_MS;

  // The state fold, held by the log's version. The serialized
  // state and extras are what the fold paid for, so those are what
  // the cache keeps; the envelope is composed around them per
  // answer, which keeps servedAt honest without re-serializing
  // megabytes to change one instant. A fold the log moved under
  // is served and not held, because its version would name inputs
  // it may not have read whole. The extras are held with the fold
  // and keyed by the log alone, so an extra must be a function of
  // the log; one reading a file beside it would serve that file
  // as it stood at the last fold.
  interface HeldFold { version: string; entries: number; stateJson: string; extraJson: string }
  let heldFold: HeldFold | null = null;
  const envelopeOf = (fold: HeldFold): { entries: number; body: string; version: string } => ({
    entries: fold.entries,
    version: fold.version,
    body:
      `{"logPath":${JSON.stringify(logPath)},"entries":${fold.entries},` +
      `"servedAt":${JSON.stringify(new Date().toISOString())},` +
      `"state":${fold.stateJson}${fold.extraJson}}`,
  });
  const foldEnvelope = (): { entries: number; body: string; version: string } => {
    const version = fileVersion(logPath);
    if (heldFold && heldFold.version === version) return envelopeOf(heldFold);
    const folded = foldState!(logPath);
    const extra = eventsExtra ? eventsExtra(logPath) : {};
    const fresh: HeldFold = {
      version,
      entries: folded.entries,
      stateJson: JSON.stringify(folded.state) ?? "null",
      extraJson: Object.entries(extra)
          .map(([key, value]) => [key, JSON.stringify(value)] as const)
        .filter(([, json]) => json !== undefined)
          .map(([key, json]) => `,${JSON.stringify(key)}:${json}`)
          .join(""),
    };
    if (fileVersion(logPath) === version) heldFold = fresh;
    return envelopeOf(fresh);
  };

  // The tag each page's last render earned, with the version it
  // named, so a conditional poll can be answered from a stat of
  // those inputs. Only the tag is held, never the page: an
  // unconditional request renders fresh, clock and all.
  const heldPageTags = new Map<string, { version: string; etag: string }>();

  const eventClients = new Map<ServerResponse, "full" | "signal">();
  const lastSentEntries = new Map<ServerResponse, number>();
  let watcher: FSWatcher | null = null;
  let debounce: NodeJS.Timeout | null = null;
  let heartbeat: NodeJS.Timeout | null = null;

  // A count, not a state. The held fold answers when the log has
  // not moved; otherwise the log is one entry per line, so
  // counting lines is the whole job, and a fold here would be
  // state computed to be thrown away.
  const countEntries = (): number | null => {
    try {
      if (heldFold && heldFold.version === fileVersion(logPath)) return heldFold.entries;
      const text = readFileSync(logPath, "utf8").trim();
      return text === "" ? 0 : text.split("\n").length;
    } catch {
      return null;
    }
  };

  const signalBody = (entries: number): string =>
    JSON.stringify({ signal: true, servedAt: new Date().toISOString(), entries });

  const pushToClients = (): void => {
    // The fold is paid for only when somebody is listening for
    // it. Signal clients wake on the count alone, so a serve
    // whose open pages all read the signal folds nothing here.
    let folded: { entries: number; body: string; version: string } | null = null;
    if ([...eventClients.values()].includes("full")) {
      try {
        folded = foldEnvelope();
      } catch {
        return;
      }
    }
    const entries = folded ? folded.entries : countEntries();
    if (entries === null) return;
    for (const [client, shape] of eventClients) {
      if (lastSentEntries.get(client) === entries) continue;
      lastSentEntries.set(client, entries);
      client.write(`data: ${shape === "signal" || !folded ? signalBody(entries) : folded.body}\n\n`);
    }
  };

  const pingClients = (): void => {
    const body = JSON.stringify({
      ping: true,
      servedAt: new Date().toISOString(),
      entries: countEntries(),
    });
    for (const client of eventClients.keys()) client.write(`event: ping\ndata: ${body}\n\n`);
  };

  const ensureHeartbeat = (): void => {
    if (heartbeat) return;
    heartbeat = setInterval(pingClients, heartbeatMs);
    heartbeat.unref();
  };

  const ensureWatcher = (): void => {
    if (watcher) return;
    watcher = watch(logPath, () => {
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(pushToClients, 100);
    });
    watcher.on("error", () => {});
  };

  const dropClient = (response: ServerResponse): void => {
    eventClients.delete(response);
    lastSentEntries.delete(response);
    if (eventClients.size === 0 && watcher) {
      watcher.close();
      watcher = null;
    }
    if (eventClients.size === 0 && heartbeat) {
      clearInterval(heartbeat);
      heartbeat = null;
    }
  };

  const handleWrite = async (
    request: IncomingMessage,
    response: ServerResponse,
    route: WriteRoute,
  ): Promise<void> => {
    if (request.method !== "POST") {
      refuse(
        response,
        405,
        "method-not-allowed",
        `${request.url} answers POST only, not ${request.method}`,
        { allow: "POST" },
      );
      return;
    }
    const port = (server.address() as AddressInfo).port;
    const foreign = foreignOriginRefusal(request.headers, port);
    if (foreign) {
      refuse(response, 403, foreign.refusal, foreign.reason);
      return;
    }
    const type = String(request.headers["content-type"] ?? "");
    if (!/^application\/json\b/i.test(type)) {
      refuse(response, 415, "not-json", `the body must be application/json, not ${type || "untyped"}`);
      return;
    }
    const raw = await readBody(request, WRITE_BODY_CAP);
    if (raw === null) {
      refuse(response, 413, "body-too-large", `the body exceeds ${WRITE_BODY_CAP} bytes`);
      return;
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      refuse(response, 400, "bad-body", "the body is not valid JSON");
      return;
    }
    if (!existsSync(logPath)) {
      refuse(response, 500, "no-log", `acta serve: no log at ${logPath}`);
      return;
    }
    const result = await route(logPath, body);
    json(response, result.status, result.body);
  };

  const server = createServer((request, response) => {
    const writeRoute = options?.writes?.[request.url ?? ""];
    if (writeRoute) {
      handleWrite(request, response, writeRoute).catch((caught: unknown) => {
        const message = caught instanceof Error ? caught.message : String(caught);
        if (!response.headersSent) refuse(response, 500, "write-failed", `acta serve: the write failed: ${message}`);
        else response.end();
      });
      return;
    }
    const asked = new URL(request.url ?? "/", "http://127.0.0.1");
    const signalStream =
      asked.pathname === "/events" && asked.searchParams.get("shape") === "signal";
    if (asked.pathname === "/events" && asked.searchParams.has("shape") && !signalStream) {
      refuse(
        response,
        400,
        "unknown-shape",
        `the events stream speaks the full envelope or shape=signal, not shape=${asked.searchParams.get("shape")}`,
      );
      return;
    }
    if (request.url === "/state.json" || request.url === "/events" || signalStream) {
      if (!foldState && !signalStream) {
        plain(response, 404, "not found\n");
        return;
      }
      if (!existsSync(logPath)) {
        plain(response, 500, `acta serve: no log at ${logPath}\n`);
        return;
      }
      if (signalStream) {
        const entries = countEntries();
        if (entries === null) {
          plain(response, 500, `acta serve: the log at ${logPath} cannot be counted\n`);
          return;
        }
        response.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        response.write(`data: ${signalBody(entries)}\n\n`);
        eventClients.set(response, "signal");
        lastSentEntries.set(response, entries);
        ensureWatcher();
        ensureHeartbeat();
        request.on("close", () => dropClient(response));
        return;
      }
      if (request.url === "/state.json") {
        // The tag names the log alone, which is known before any
        // fold, so a reader holding it over an unmoved log gets
        // its 304 for the price of a stat. The count rides in the
        // log's size already, and the serving instant is the
        // clock, which the weak tag never claimed.
        const etag = etagOf("state", fileVersion(logPath));
        if (holdsTag(request, etag)) {
          notModified(response, etag);
          return;
        }
      }
      let folded: { entries: number; body: string; version: string };
      try {
        folded = foldEnvelope();
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught);
        plain(response, 500, `acta serve: the fold failed: ${message}\n`);
        return;
      }
      if (request.url === "/state.json") {
        send(request, response, "application/json; charset=utf-8", folded.body + "\n", etagOf("state", folded.version));
        return;
      }
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      response.write(`data: ${folded.body}\n\n`);
      eventClients.set(response, "full");
      lastSentEntries.set(response, folded.entries);
      ensureWatcher();
      ensureHeartbeat();
      request.on("close", () => dropClient(response));
      return;
    }
    const pageRenderer =
      request.url === "/" ? render : pages?.[request.url ?? ""];
    if (!pageRenderer) {
      plain(response, 404, "not found\n");
      return;
    }
    if (!existsSync(logPath)) {
      plain(response, 500, `acta serve: no log at ${logPath}\n`);
      return;
    }
    // A conditional poll first: when the inputs the last render
    // named still stand as it named them, the held tag is the
    // whole answer and no render happens at all.
    const heldTag = heldPageTags.get(request.url ?? "/");
    if (heldTag && holdsTag(request, heldTag.etag) && versionStillCurrent(heldTag.version)) {
      notModified(response, heldTag.etag);
      return;
    }
    // The log's version before the render, so a write landing
    // during it can be seen for what it is. A renderer reads
    // first and names its version after, which means a write in
    // that window earns a fresh version for a body that does not
    // carry it, and holding that tag would answer 304 over the
    // new entry until the log moved again.
    const logBefore = fileVersion(logPath);
    let page: RenderedPage;
    try {
      page = pageRenderer(logPath);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      plain(response, 500, `acta serve: the fold failed: ${message}\n`);
      return;
    }
    const version = page.version ?? logBefore;
    // The count stays in the tag: it costs nothing, because the
    // held tag already carries the render that earned it, and it
    // is what keeps a body that missed a write from matching the
    // tag of the body that carries it.
    const etag = etagOf((request.url ?? "/").replace(/[^a-z0-9]+/gi, "-") || "root", `${version}|${page.entries}`);
    if (versionStillCurrent(version) && fileVersion(logPath) === logBefore) {
      heldPageTags.set(request.url ?? "/", { version, etag });
    } else {
      heldPageTags.delete(request.url ?? "/");
    }
    if (holdsTag(request, etag)) {
      notModified(response, etag);
      return;
    }
    if (page.body !== undefined) {
      send(request, response, page.contentType ?? "application/json; charset=utf-8", page.body, etag);
      return;
    }
    if (page.html === undefined) {
      plain(response, 500, "acta serve: the renderer returned neither a page nor a data body\n");
      return;
    }
    const servedLine =
      `<p class="meta">served at ${new Date().toISOString()}, ` +
      `${page.entries} entries, folded fresh from the log on this request</p>`;
    // The tag rides in the page too, so the live clock's first
    // poll is already conditional instead of fetching in full
    // once to learn what this response knew.
    const tagMeta = `<meta name="acta-etag" content='${etag}'>`;
    const withTag = page.html.includes("</head>")
      ? page.html.replace("</head>", `${tagMeta}\n</head>`)
      : `${tagMeta}\n${page.html}`;
    const html = withTag.includes("</body>")
      ? withTag.replace("</body>", `${servedLine}\n</body>`)
      : `${withTag}\n${servedLine}\n`;
    send(request, response, "text/html; charset=utf-8", html, etag);
  });
  server.listen(port, "127.0.0.1");
  return server;
}
