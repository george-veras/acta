import { createServer, type Server } from "node:http";
import { existsSync } from "node:fs";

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
// A log missing at request time is a 500 with a plain message,
// never a crash: the server stays up, and the next request
// after the log returns answers normally. Any other path is
// a 404.

export interface RenderedPage {
  html: string;
  entries: number;
}

export type LogRenderer = (logPath: string) => RenderedPage;

export function serveLog(logPath: string, render: LogRenderer, port: number): Server {
  const server = createServer((request, response) => {
    if (request.url !== "/") {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("not found\n");
      return;
    }
    if (!existsSync(logPath)) {
      response.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      response.end(`acta serve: no log at ${logPath}\n`);
      return;
    }
    let page: RenderedPage;
    try {
      page = render(logPath);
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught);
      response.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      response.end(`acta serve: the fold failed: ${message}\n`);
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
