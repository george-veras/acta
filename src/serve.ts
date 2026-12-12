import { createServer, type Server, type ServerResponse } from "node:http";
import { existsSync, watch, type FSWatcher } from "node:fs";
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
// A log missing at request time is a 500 with a plain message,
// never a crash: the server stays up, and the next request
// after the log returns answers normally. Any other path is
// a 404.

export interface RenderedPage {
  html: string;
  entries: number;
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

export interface ServeOptions {
  // The ping cadence on the events stream; the tests shorten it.
  heartbeatMs?: number;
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

  const server = createServer((request, response) => {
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
        response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        response.end(folded.body + "\n");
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
    const servedLine =
      `<p class="meta">served at ${new Date().toISOString()}, ` +
      `${page.entries} entries, folded fresh from the log on this request</p>`;
    const html = page.html.includes("</body>")
      ? page.html.replace("</body>", `${servedLine}\n</body>`)
      : `${page.html}\n${servedLine}\n`;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(html);
  });
  server.listen(port, "127.0.0.1");
  return server;
}
