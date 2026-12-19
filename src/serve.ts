import { createServer, type IncomingMessage, type IncomingHttpHeaders, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, statSync, watch, type FSWatcher } from "node:fs";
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
// two routes are 404, like any other path.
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
// A log missing at request time is a 500 with a plain message,
// never a crash: the server stays up, and the next request
// after the log returns answers normally. Any other path is
// a 404.

export interface RenderedPage {
  html: string;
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
  return paths
    .map((path) => {
      try {
        const stat = statSync(path);
        return `${path}:${stat.size}:${stat.mtimeMs}`;
      } catch {
        return `${path}:absent`;
      }
    })
    .join("|");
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
  const foldEnvelope = (): { entries: number; body: string } => {
    const folded = foldState!(logPath);
    return {
      entries: folded.entries,
      body: JSON.stringify({
        logPath,
        entries: folded.entries,
        servedAt: new Date().toISOString(),
        state: folded.state,
        ...(eventsExtra ? eventsExtra(logPath) : {}),
      }),
    };
  };

  const eventClients = new Set<ServerResponse>();
  const lastSentEntries = new Map<ServerResponse, number>();
  let watcher: FSWatcher | null = null;
  let debounce: NodeJS.Timeout | null = null;
  let heartbeat: NodeJS.Timeout | null = null;

  const pushToClients = (): void => {
    let folded: { entries: number; body: string };
    try {
      folded = foldEnvelope();
    } catch {
      return;
    }
    for (const client of eventClients) {
      if (lastSentEntries.get(client) === folded.entries) continue;
      lastSentEntries.set(client, folded.entries);
      client.write(`data: ${folded.body}\n\n`);
    }
  };

  const pingClients = (): void => {
    let entries: number | null = null;
    try {
      entries = foldState!(logPath).entries;
    } catch {
      entries = null;
    }
    const body = JSON.stringify({ ping: true, servedAt: new Date().toISOString(), entries });
    for (const client of eventClients) client.write(`event: ping\ndata: ${body}\n\n`);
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
    if (request.url === "/state.json" || request.url === "/events") {
      if (!foldState) {
        plain(response, 404, "not found\n");
        return;
      }
      if (!existsSync(logPath)) {
        plain(response, 500, `acta serve: no log at ${logPath}\n`);
        return;
      }
      let folded: { entries: number; body: string };
      try {
        folded = foldEnvelope();
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught);
        plain(response, 500, `acta serve: the fold failed: ${message}\n`);
        return;
      }
      if (request.url === "/state.json") {
        // The envelope carries the serving instant, so the tag
        // names the log and the count, never the body: a reader
        // holding it asks whether the fold moved, and 304 is the
        // whole answer when it did not.
        const etag = etagOf("state", `${fileVersion(logPath)}|${folded.entries}`);
        if (holdsTag(request, etag)) {
          notModified(response, etag);
          return;
        }
        send(request, response, "application/json; charset=utf-8", folded.body + "\n", etag);
        return;
      }
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      response.write(`data: ${folded.body}\n\n`);
      eventClients.add(response);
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
    let page: RenderedPage;
    try {
      page = pageRenderer(logPath);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      plain(response, 500, `acta serve: the fold failed: ${message}\n`);
      return;
    }
    const etag = etagOf(
      (request.url ?? "/").replace(/[^a-z0-9]+/gi, "-") || "root",
      `${page.version ?? fileVersion(logPath)}|${page.entries}`,
    );
    if (holdsTag(request, etag)) {
      notModified(response, etag);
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
