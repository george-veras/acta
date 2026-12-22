#!/usr/bin/env node
// acta inspect: two readings of a log. With --config and --log,
// the state summary: current version, slices, registered
// transitions and seats, and the last N log records. With one
// positional log path and no config (the Corpus inspector), a
// fold of the log alone into the sessions and deadlines it
// proves, rendered as one self-contained HTML page (or, with
// --json, as JSON), to stdout or to the --out file.
// With --serve, either reading surface becomes a live page: a
// localhost HTTP server that re-reads and re-folds the log on
// every request, so the page always shows the log as it stands
// at that second (src/serve.ts). With --pages <module>, a host
// mounts its own read-only routes beside the built-in readings
// and never over them: the module default-exports a map of path
// to renderer, and the framework ships only the door.
// acta replay: fold the log and print the state at any version.
// acta backlog: the verification backlog, a fold of the log alone
// (src/backlog.ts): the deposits with no verification entry yet,
// the current depth, the peak depth across the history, and the
// age of the oldest unverified deposit, at the current version or
// at any version with --to. Read only; it never writes.
// acta obligations: the duties transitions created in the same act
// that created them, folded from the log alone (src/obligations.ts):
// overdue obligations, overdue work nothing took over, declared
// work read task by task and piece by piece, and, when a
// replenishment spec is passed, stock below target with nobody
// preparing. The command is where the fold meets the real disk: a
// step whose consequence says to check its artifact first gets the
// artifact probed here, relative paths resolved against the log's
// own directory, and --no-artifact-probe keeps the reading pure
// over the log for a caller whose disk is not the work's disk. Read
// only either way. With --shadow it maps a log written before
// obligations existed, in memory only, and puts what the fold would
// have accused beside what the watcher actually wrote
// (src/obligations-shadow.ts). Shadow writes nothing and retires no
// clause.
// acta serve: run the MCP server over stdio, serving one seat.
// acta call: the one-shot client. Spawn the server for one seat,
// propose one transition, print the outcome as JSON, and exit:
// exit 0 on a commit, 1 on a refusal (the reason is in the output),
// 2 when an awaited verdict did not land within --timeout.
// acta batch: apply a whole cadence of acts in one process, so
// the boot fold is paid once instead of once per act. The input
// document names units; a unit's transitions land together or
// not at all, its deadlines register first, and a refused unit
// comes back named without stopping the rest (the full contract
// lives on proposeBatch in src/store.ts). Exit 0 when every unit
// landed, 1 when any unit refused or was not attempted, 2 on
// usage. The output is one JSON document: every unit by id, its
// records or its refusal, and the version the batch left behind.
// acta deadline: register a deadline against the log (the
// embedder's registration act, S4) and print the outcome.
// acta check-deadlines: the embedder's one clock act: write the
// expiry transition of every open, due, unsatisfied deadline.
// acta spawn: one complete firing of a front from its declared
// record (src/spawn.ts): the named decision, the record's
// validation, the executor-de-disparo gates read fresh, then the
// firing acts (deposit deadline, worktree, sidecar, launcher birth,
// production proof) and the watchdog spec as data. Exit 0 on a
// completed firing, 1 on a refusal (the refusal is the output), 2
// on usage. It fires once, when run; it never watches or schedules.
// acta coordinator-watch: one reading of the watch over the
// coordinator (src/coordinator-watch.ts): net one writes workMissed
// for a coordinator declaration past its due instant without its
// deposit; net two writes workUndeclared for evidence of work
// (commits, branches or pull requests, artifacts) that no
// declaration names. Both under the watcher seat, through the core.
// The context file is the operation's data (windows, sources); the
// cadence is the operation's, never this command's. Exit 0 on a
// completed reading, 1 on a refusal or an unreadable source (named
// in the output), 2 on usage.
//
// Usage:
//   acta inspect <log.jsonl> [--json] [--out <page.html>]
//   acta inspect <log.jsonl> --serve [--port N]
//   acta explore <log.jsonl> [--out <page.html>]
//   acta explore <log.jsonl> --serve [--port N] [--config <config.ts>] [--pages <module.ts>]
//     (with --pages, a host mounts its own read-only routes beside
//     the built-ins; with --config, the serve mounts POST /agora/answer: the
//     owner answers an open decision from the Agora page, written
//     as decisionAnswered through the core, src/answer.ts)
//   acta inspect --config <config.ts> --log <log.jsonl> [--tail 10]
//   acta replay  --config <config.ts> --log <log.jsonl> [--to <version>]
//   acta backlog <log.jsonl> [--to <version>] [--now <iso>] [--json]
//   acta obligations <log.jsonl> [--to <version>] [--now <iso>] [--json] [--no-artifact-probe]
//                [--target N --stock-enters T1,T2 --stock-leaves T3,T4
//                 [--stock-key front] [--preparation-kind preparation]]
//                [--shadow [--since <iso>] [--deposit-window-minutes N]
//                 [--target N] [--min-interval-minutes N]]
//   acta serve   --config <config.ts> --log <log.jsonl> --seat <seat>
//   acta call    --config <config.ts> --log <log.jsonl> --seat <seat>
//                --transition <name> --payload '<json>'
//                [--token <token>] [--await <t1,t2>] [--timeout <ms>]
//   acta batch  --config <config.ts> --log <log.jsonl> --file <batch.json | ->
//                (the document is {"units": [{"id": "...",
//                "deadlines": [...], "transitions": [{"seat": "...",
//                "transition": "...", "payload": ...}]}]}; --file -
//                reads it from stdin, which is how a cadence that
//                already holds the acts in memory should send them)
//   acta deadline --config <config.ts> --log <log.jsonl> --name <name>
//                --due <iso> --awaiting <transition> --expiry <transition>
//                --seat <seat> [--match <k=v,k=v>] [--payload '<json>']
//   acta check-deadlines --config <config.ts> --log <log.jsonl>
//   acta spawn   --config <config.ts> --log <log.jsonl> --record <record.json>
//   acta coordinator-watch --config <config.ts> --log <log.jsonl> --context <context.json>

import { dirname, isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { ActaConfig } from "./config.ts";
import { Acta, type BatchUnit } from "./store.ts";
import { Log } from "./log.ts";
import { startMcpServer } from "./mcp.ts";
import { ActaClient, awaitTransition } from "./client.ts";
import { inspectFoldedState, inspectLog, renderInspectHtml } from "./inspect.ts";
import {
  exploreFoldedState,
  exploreLog,
  exploreLogLive,
  exploreSurfaceStamp,
} from "./explore.ts";
import { renderAgoraHtml } from "./agora-page.ts";
import {
  DECISIONS_HISTORY_DATA_PATH,
  DECISIONS_HISTORY_PATH,
  decisionsArchivePathOf,
  decisionsHistoryData,
  readDecisionsArchive,
  renderDecisionsHistoryHtml,
  renderDecisionsHtml,
} from "./decisions-page.ts";
import { caminhosPage } from "./caminhos-page.ts";
import { epicosPage } from "./epicos-page.ts";
import { fileVersion, serveLog, type LogRenderer, type WriteRoute } from "./serve.ts";
import { ANSWER_PATH, answerRoute, answerUnfitness } from "./answer.ts";
import { spawnFront } from "./spawn.ts";
import { coordinatorWatch, readContext } from "./coordinator-watch.ts";
import { backlogLog, renderBacklogText } from "./backlog.ts";
import { obligationsLog, renderObligationsText } from "./obligations.ts";
import { renderShadowText, shadowLog } from "./obligations-shadow.ts";
import { parseInstant } from "./work-shape.ts";

function arg(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function loadConfig(path: string): Promise<ActaConfig> {
  const mod = await import(pathToFileURL(resolve(path)).href);
  const config = (mod.default ?? mod.config) as ActaConfig;
  if (!config || !config.slices || !config.transitions) {
    throw new Error(`config at ${path} does not export an Acta configuration`);
  }
  return config;
}

const command = process.argv[2];

// The Corpus inspector's form of inspect: one positional log
// path, no config. It is handled before the config gate below
// because the fold reads the log alone; the config form of
// inspect (and every other command) still requires --config and
// --log exactly as before.
if (command === "inspect" && process.argv[3] && !process.argv[3].startsWith("--")) {
  const target = process.argv[3];
  if (!existsSync(target)) {
    console.error(`acta inspect: no log at ${target}`);
    process.exit(2);
  }
  if (process.argv.includes("--serve")) {
    const port = Number(arg("--port") ?? "8931");
    serveLog(
      target,
      (logPath) => {
        const folded = inspectLog(logPath);
        return { html: renderInspectHtml(folded), entries: folded.entries };
      },
      port,
      inspectFoldedState,
    );
    console.log(`acta inspect serving ${target} at http://127.0.0.1:${port}/`);
    // The server holds the process open from here; park the
    // module so the config gate below never runs for this form.
    await new Promise<never>(() => {});
  } else {
  const inspection = inspectLog(target);
  if (process.argv.includes("--json")) {
    const { records: _records, ...folded } = inspection;
    console.log(JSON.stringify(folded, null, 2));
  } else {
    const page = renderInspectHtml(inspection);
    const out = arg("--out");
    if (out) {
      writeFileSync(out, page, "utf8");
      console.log(`wrote ${out}`);
    } else {
      console.log(page);
    }
  }
  process.exit(0);
  }
}

// The store explorer's form: one positional log path, no
// config, like the inspector's. The page it renders is an
// instrument, not a report: it folds the log prefix by prefix
// in the browser, so the state at any entry is visitable.
if (command === "explore" && process.argv[3] && !process.argv[3].startsWith("--")) {
  const target = process.argv[3];
  if (!existsSync(target)) {
    console.error(`acta explore: no log at ${target}`);
    process.exit(2);
  }
  if (process.argv.includes("--serve")) {
    const port = Number(arg("--port") ?? "8932");
    // The answer endpoint mounts only with --config, on this
    // loopback serve form; no other serve form gains it.
    const answerConfigPath = arg("--config");
    let writes: Record<string, WriteRoute> | undefined;
    let answerPath: string | null = null;
    if (answerConfigPath) {
      const answerConfig = await loadConfig(answerConfigPath);
      const unfit = answerUnfitness(answerConfig);
      if (unfit) {
        console.error(`acta explore: the answer endpoint cannot mount: ${unfit}`);
        process.exit(2);
      }
      writes = { [ANSWER_PATH]: answerRoute(answerConfig) };
      answerPath = ANSWER_PATH;
    }
    // Host pages: --pages <module> mounts read-only routes a host
    // owns, beside the built-in readings and never over them. The
    // framework ships the door; what a host draws through it, and
    // every word on that page, stays in the host's own repository.
    // The module default-exports a map of path to renderer, the
    // same (logPath) => { html, entries, version? } shape every
    // built-in page already speaks, so ETags and gzip come free.
    let hostPages: Record<string, LogRenderer> = {};
    const pagesPath = arg("--pages");
    if (process.argv.includes("--pages") && (!pagesPath || pagesPath.startsWith("--"))) {
      console.error("acta explore: --pages needs a module path");
      process.exit(2);
    }
    if (pagesPath) {
      const mod = await import(pathToFileURL(resolve(pagesPath)).href);
      const pages = mod.default ?? mod.pages;
      if (!pages || typeof pages !== "object") {
        console.error(`acta explore: pages module at ${pagesPath} does not export a map of routes`);
        process.exit(2);
      }
      for (const [route, renderer] of Object.entries(pages)) {
        if (!route.startsWith("/") || typeof renderer !== "function") {
          console.error(`acta explore: pages module route ${route} is not a path mapped to a renderer`);
          process.exit(2);
        }
      }
      hostPages = pages as Record<string, LogRenderer>;
    }
    let surfaceStamp = "";
    serveLog(
      target,
      (logPath) => {
        const records = new Log(logPath).readAll();
        return { html: exploreLogLive(logPath), entries: records.length };
      },
      port,
      exploreFoldedState,
      (logPath) => {
        if (!surfaceStamp) surfaceStamp = exploreSurfaceStamp(logPath);
        return { records: new Log(logPath).readAll(), surface: surfaceStamp };
      },
      {
        "/agora": (logPath) => {
          const records = new Log(logPath).readAll();
          return { html: renderAgoraHtml(logPath, records, { answerPath }), entries: records.length };
        },
        // The decisions page: what awaits the owner first, the
        // recent answers below, the complete history folded
        // under them, answering through the same endpoint the
        // Agora uses (src/decisions-page.ts). The frozen archive
        // beside the log, when one stands there, carries only
        // what an import did not take into the log.
        "/decisions": (logPath) => {
          const records = new Log(logPath).readAll();
          const archive = readDecisionsArchive(decisionsArchivePathOf(logPath));
          // Two inputs, both in the version: the live log and the
          // frozen archive beside it. The page carries the queue
          // and the history's name, never the history, so a poll
          // over a moved log brings the small page again and a
          // poll over a still one costs a stat and a 304.
          return {
            html: renderDecisionsHtml(logPath, records, { answerPath, archive }),
            entries: records.length,
            version: fileVersion(logPath, decisionsArchivePathOf(logPath)),
          };
        },
        // The history, at its own addresses, fetched only by a
        // reader who asked for it: the data the decisions page
        // loads when its section opens, and the standalone page
        // that needs no scripting. Same two inputs in the
        // version, so both revalidate cheaply and neither can
        // answer from behind a decision.
        [DECISIONS_HISTORY_DATA_PATH]: (logPath) => {
          const records = new Log(logPath).readAll();
          const archive = readDecisionsArchive(decisionsArchivePathOf(logPath));
          return {
            body: JSON.stringify(decisionsHistoryData(records, archive)) + "\n",
            contentType: "application/json; charset=utf-8",
            entries: records.length,
            version: fileVersion(logPath, decisionsArchivePathOf(logPath)),
          };
        },
        [DECISIONS_HISTORY_PATH]: (logPath) => {
          const records = new Log(logPath).readAll();
          const archive = readDecisionsArchive(decisionsArchivePathOf(logPath));
          return {
            html: renderDecisionsHistoryHtml(logPath, records, { archive }),
            entries: records.length,
            version: fileVersion(logPath, decisionsArchivePathOf(logPath)),
          };
        },
        // The trails reading: caminhos.json beside the log, read
        // fresh per request, not the fold (src/caminhos-page.ts).
        "/caminhos": caminhosPage,
        // The epics board: epicos.json beside the log, read fresh
        // per request, not the fold (src/epicos-page.ts).
        "/epicos": epicosPage,
        // Host routes only add new paths. Every reserved name is
        // filtered out of the host map here, including the write
        // route, which only mounts with --config: a reserved name
        // stays reserved even on a serve that is not using it.
        // serve.ts also dispatches write routes, /state.json,
        // /events and / before it ever looks at this map.
        ...Object.fromEntries(
          Object.entries(hostPages).filter(
            ([route]) =>
              !["/", "/agora", "/decisions", DECISIONS_HISTORY_PATH, DECISIONS_HISTORY_DATA_PATH, "/caminhos", "/epicos", "/state.json", "/events", ANSWER_PATH].includes(route),
          ),
        ),
      },
      { writes },
    );
    console.log(`acta explore serving ${target} at http://127.0.0.1:${port}/`);
    if (answerPath) console.log(`acta explore answering decisions at POST http://127.0.0.1:${port}${answerPath}`);
    // The server holds the process open from here; park the
    // module so the config gate below never runs for this form.
    await new Promise<never>(() => {});
  } else {
  const page = exploreLog(target);
  const out = arg("--out");
  if (out) {
    writeFileSync(out, page, "utf8");
    console.log(`wrote ${out}`);
  } else {
    console.log(page);
  }
  process.exit(0);
  }
}

// The verification backlog's form: a log path (positional, or
// --log as replay takes it), no config. Like the inspector's
// fold, it reads the log alone. Ages are measured to the wall
// clock when the whole log is read, to the last folded record's
// instant under --to, and to --now when given.
if (command === "backlog") {
  const positional = process.argv[3] && !process.argv[3].startsWith("--") ? process.argv[3] : undefined;
  const target = positional ?? arg("--log");
  if (!target) {
    console.error("usage: acta backlog <log.jsonl> [--to <version>] [--now <iso>] [--json]");
    process.exit(2);
  }
  if (!existsSync(target)) {
    console.error(`acta backlog: no log at ${target}`);
    process.exit(2);
  }
  const to = arg("--to");
  const toVersion = to === undefined ? undefined : Number(to);
  if (toVersion !== undefined && !Number.isInteger(toVersion)) {
    console.error(`acta backlog: --to must be a version number, got ${to}`);
    process.exit(2);
  }
  const now = arg("--now");
  if (now !== undefined && Number.isNaN(Date.parse(now))) {
    console.error(`acta backlog: --now must be an ISO instant, got ${now}`);
    process.exit(2);
  }
  const asOf = now ?? (toVersion === undefined ? new Date().toISOString() : undefined);
  const backlog = backlogLog(target, { toVersion, asOf });
  console.log(process.argv.includes("--json") ? JSON.stringify(backlog, null, 2) : renderBacklogText(backlog));
  process.exit(0);
}

// The obligations form: a log path and no config, like the
// backlog's, because obligations stand on the records themselves.
// The replenishment spec is the operation's data and arrives as
// flags; without it the reading covers the obligations alone and
// says nothing about stock it cannot see.
if (command === "obligations") {
  const positional = process.argv[3] && !process.argv[3].startsWith("--") ? process.argv[3] : undefined;
  const target = positional ?? arg("--log");
  if (!target) {
    console.error("usage: acta obligations <log.jsonl> [--now <iso>] [--json] [--shadow [--since <iso>]]");
    process.exit(2);
  }
  if (!existsSync(target)) {
    console.error(`acta obligations: no log at ${target}`);
    process.exit(2);
  }
  const now = arg("--now");
  if (now !== undefined && parseInstant(now) === null) {
    console.error(`acta obligations: --now must be an ISO instant with Z or an offset, got ${now}`);
    process.exit(2);
  }
  const number = (flag: string): number | undefined => {
    const raw = arg(flag);
    if (raw === undefined) return undefined;
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) {
      console.error(`acta obligations: ${flag} must be a number, got ${raw}`);
      process.exit(2);
    }
    return value;
  };
  if (process.argv.includes("--shadow")) {
    const since = arg("--since");
    if (since !== undefined && Number.isNaN(Date.parse(since))) {
      console.error(`acta obligations: --since must be an ISO instant, got ${since}`);
      process.exit(2);
    }
    const shadow = shadowLog(target, {
      asOf: now ?? new Date().toISOString(),
      since,
      depositWindowMinutes: number("--deposit-window-minutes"),
      targetDepth: number("--target"),
      minIntervalMinutes: number("--min-interval-minutes"),
    });
    console.log(process.argv.includes("--json") ? JSON.stringify(shadow, null, 2) : renderShadowText(shadow));
    process.exit(0);
  }
  const to = arg("--to");
  const toVersion = to === undefined ? undefined : Number(to);
  if (toVersion !== undefined && !Number.isInteger(toVersion)) {
    console.error(`acta obligations: --to must be a version number, got ${to}`);
    process.exit(2);
  }
  const targetDepth = number("--target");
  const enters = arg("--stock-enters")?.split(",").filter(Boolean);
  const leaves = arg("--stock-leaves")?.split(",").filter(Boolean);
  if (targetDepth !== undefined && (!enters?.length || !leaves?.length)) {
    console.error("acta obligations: --target needs --stock-enters and --stock-leaves, because a target without stock transitions measures nothing");
    process.exit(2);
  }
  const reading = obligationsLog(target, {
    // The disk probe the pure fold will not assume. An artifact that
    // stands turns an overdue step into finished work nobody
    // deposited, and its own stamp travels as evidence beside the
    // finding, never as a finishedAt nobody wrote.
    ...(process.argv.includes("--no-artifact-probe")
      ? {}
      : {
          artifactProbe: (artifact: string) => {
            const path = isAbsolute(artifact) ? artifact : resolve(dirname(resolve(target)), artifact);
            try {
              const stat = statSync(path);
              return { artifact, exists: true, at: stat.mtime.toISOString() };
            } catch (caught) {
              const code = (caught as { code?: string }).code;
              return {
                artifact,
                exists: false,
                at: null,
                ...(code && code !== "ENOENT" ? { detail: `the probe met ${code} at ${path}` } : {}),
              };
            }
          },
        }),
    toVersion,
    asOf: now ?? (toVersion === undefined ? new Date().toISOString() : undefined),
    ...(targetDepth !== undefined
      ? {
          replenishment: {
            targetDepth,
            enters: enters!,
            leaves: leaves!,
            stockKey: arg("--stock-key"),
            preparationKind: arg("--preparation-kind"),
          },
        }
      : {}),
  });
  console.log(process.argv.includes("--json") ? JSON.stringify(reading, null, 2) : renderObligationsText(reading));
  process.exit(0);
}

const configPath = arg("--config");
const logPath = arg("--log");
if (!command || !configPath || !logPath) {
  console.error(
    "usage: acta <inspect|replay|serve|call|batch|deadline|check-deadlines|spawn|coordinator-watch> --config <config.ts> --log <log.jsonl> [--to N] [--tail N] [--seat S] [--transition T] [--payload JSON] [--await T1,T2] [--timeout MS] [--name N] [--due ISO] [--awaiting T] [--expiry T] [--match k=v,...] [--record <record.json>] [--context <context.json>]; or acta inspect <log.jsonl> [--json] [--out <page.html>] [--serve [--port N]]; or acta explore <log.jsonl> [--out <page.html>] [--serve [--port N] [--config <config.ts>] [--pages <module.ts>]]; or acta backlog <log.jsonl> [--to <version>] [--now <iso>] [--json]",
  );
  process.exit(2);
}

const config = await loadConfig(configPath);

if (command === "serve") {
  const seat = arg("--seat") ?? process.env.ACTA_SEAT;
  if (!seat) {
    console.error("acta serve needs a seat: --seat <seat> or ACTA_SEAT");
    process.exit(2);
  }
  if (!(seat in config.seats)) {
    console.error(`unknown seat "${seat}"`);
    process.exit(2);
  }
  const acta = new Acta(config, { logPath });
  startMcpServer(acta, config, seat);
} else if (command === "call") {
  const seat = arg("--seat") ?? process.env.ACTA_SEAT;
  const transition = arg("--transition");
  const payloadRaw = arg("--payload");
  if (!seat || !transition || payloadRaw === undefined) {
    console.error(
      "acta call needs --seat <seat>, --transition <name> and --payload '<json>'",
    );
    process.exit(2);
  }
  if (!(seat in config.seats)) {
    console.error(`unknown seat "${seat}"`);
    process.exit(2);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(payloadRaw);
  } catch {
    console.error("--payload is not valid JSON");
    process.exit(2);
  }
  const client = new ActaClient({
    config: configPath,
    log: logPath,
    seat,
    token: arg("--token") ?? process.env.ACTA_SEAT_TOKEN,
  });
  try {
    await client.initialize();
    const outcome = await client.call(transition, payload);
    console.log(JSON.stringify(outcome));
    if (!outcome.ok) process.exit(1);
    const awaitArg = arg("--await");
    if (awaitArg) {
      const session =
        typeof payload === "object" && payload !== null
          ? (payload as { session?: string }).session
          : undefined;
      const record = await awaitTransition(logPath, awaitArg.split(","), {
        session,
        timeoutMs: Number(arg("--timeout") ?? "30000"),
      });
      console.log(JSON.stringify({ awaited: record }));
      if (!record) process.exit(2);
    }
  } finally {
    await client.close();
  }
} else if (command === "batch") {
  const file = arg("--file");
  if (!file) {
    console.error("acta batch needs --file <batch.json | ->, the units document");
    process.exit(2);
  }
  let document: unknown;
  try {
    document = JSON.parse(file === "-" ? readFileSync(0, "utf8") : readFileSync(file, "utf8"));
  } catch (caught) {
    console.error(`acta batch: the document is unreadable as JSON: ${(caught as Error).message}`);
    process.exit(2);
  }
  const units = (document as { units?: unknown })?.units;
  if (!Array.isArray(units)) {
    console.error('acta batch: the document must be {"units": [...]}, one entry per atomic unit');
    process.exit(2);
  }
  // Shape is usage, not a store refusal: a malformed unit stops
  // the command before anything boots, so a typo in unit nine
  // cannot leave units one to eight committed behind a usage
  // error the caller reads as "nothing ran".
  for (const [index, unit] of units.entries()) {
    const candidate = unit as BatchUnit;
    const transitionsOk =
      Array.isArray(candidate?.transitions) &&
      candidate.transitions.every(
        (item) =>
          item &&
          typeof item.seat === "string" &&
          typeof item.transition === "string" &&
          "payload" in item &&
          (item.baseVersion === undefined || Number.isInteger(item.baseVersion)) &&
          (item.token === undefined || typeof item.token === "string"),
      );
    const deadlinesOk =
      candidate?.deadlines === undefined ||
      (Array.isArray(candidate.deadlines) &&
        candidate.deadlines.every(
          (decl) =>
            decl &&
            typeof decl.name === "string" &&
            typeof decl.dueAt === "string" &&
            typeof decl.awaiting === "string" &&
            typeof decl.expiryTransition === "string" &&
            typeof decl.seat === "string" &&
            (decl.matchPayload === undefined ||
              (typeof decl.matchPayload === "object" &&
                decl.matchPayload !== null &&
                !Array.isArray(decl.matchPayload))),
        ));
    const idOk = candidate?.id === undefined || typeof candidate.id === "string";
    if (!transitionsOk || !deadlinesOk || !idOk) {
      console.error(
        `acta batch: unit ${index}${candidate?.id ? ` ("${candidate.id}")` : ""} is malformed: it needs transitions of {seat, transition, payload} and, when present, deadlines of {name, dueAt, awaiting, expiryTransition, seat}`,
      );
      process.exit(2);
    }
  }
  const ids = units.map((unit, index) => (unit as BatchUnit).id ?? String(index));
  const duplicate = ids.find((id, index) => ids.indexOf(id) !== index);
  if (duplicate !== undefined) {
    console.error(`acta batch: two units share the id "${duplicate}", and the result would be ambiguous to match back`);
    process.exit(2);
  }
  const acta = new Acta(config, { logPath });
  const outcome = await acta.proposeBatch(units as BatchUnit[]);
  await acta.settle();
  // The version is re-read after the effects settle, because the
  // batch's own tail is already old by then and a caller guarding
  // its next batch with a stale number earns a refusal nobody can
  // explain. No process.exit here either: a batch result echoes
  // every record, the output routinely passes what a pipe buffer
  // holds, and exiting on the next line would cut the document
  // mid-string behind a success code.
  console.log(JSON.stringify({ ...outcome, version: acta.currentVersion }));
  process.exitCode = outcome.units.every((unit) => unit.ok) ? 0 : 1;
} else if (command === "deadline") {
  const name = arg("--name");
  const dueAt = arg("--due");
  const awaiting = arg("--awaiting");
  const expiry = arg("--expiry");
  const seat = arg("--seat");
  if (!name || !dueAt || !awaiting || !expiry || !seat) {
    console.error(
      "acta deadline needs --name, --due <iso>, --awaiting <transition>, --expiry <transition> and --seat <seat>",
    );
    process.exit(2);
  }
  const matchRaw = arg("--match");
  const matchPayload = matchRaw
    ? Object.fromEntries(
        matchRaw.split(",").map((pair) => {
          const index = pair.indexOf("=");
          return [pair.slice(0, index), pair.slice(index + 1)];
        }),
      )
    : undefined;
  const payloadRaw = arg("--payload");
  const acta = new Acta(config, { logPath });
  const outcome = acta.registerDeadline({
    name,
    dueAt,
    awaiting,
    matchPayload,
    expiryTransition: expiry,
    seat,
    payload: payloadRaw === undefined ? undefined : JSON.parse(payloadRaw),
  });
  await acta.settle();
  console.log(JSON.stringify(outcome));
  if (!outcome.ok) process.exit(1);
} else if (command === "check-deadlines") {
  const acta = new Acta(config, { logPath });
  const outcomes = await acta.checkDeadlines();
  await acta.settle();
  console.log(
    JSON.stringify(
      outcomes.map((outcome) => ({
        name: outcome.name,
        ok: outcome.result.ok,
        ...(outcome.result.ok
          ? { version: outcome.result.version }
          : { reason: outcome.result.reason }),
      })),
    ),
  );
} else if (command === "spawn") {
  const recordPath = arg("--record");
  if (!recordPath) {
    console.error("acta spawn needs --record <record.json>, the front's declared record");
    process.exit(2);
  }
  let record: unknown;
  try {
    record = JSON.parse(readFileSync(recordPath, "utf8"));
  } catch (caught) {
    console.error(`acta spawn: the record at ${recordPath} is unreadable as JSON: ${(caught as Error).message}`);
    process.exit(2);
  }
  const outcome = await spawnFront({ config, configPath, logPath, record });
  console.log(JSON.stringify(outcome, null, 2));
  process.exit(outcome.ok ? 0 : 1);
} else if (command === "coordinator-watch") {
  const contextPath = arg("--context");
  if (!contextPath) {
    console.error("acta coordinator-watch needs --context <context.json>, the operation's watch context");
    process.exit(2);
  }
  let context: unknown;
  try {
    context = readContext(contextPath);
  } catch (caught) {
    console.log(JSON.stringify({ ok: false, command: "coordinator-watch", refusal: "context", reason: `the context at ${contextPath} is unreadable as JSON: ${(caught as Error).message}` }));
    process.exit(1);
  }
  const outcome = await coordinatorWatch({ config, logPath, context });
  console.log(JSON.stringify(outcome, null, 2));
  process.exit(outcome.ok ? 0 : 1);
} else if (command === "inspect") {
  const records = new Log(logPath).readAll();
  const { version } = Acta.replay(config, records);
  const tail = Number(arg("--tail") ?? "10");
  console.log(`version: ${version}`);
  console.log(`slices: ${Object.keys(config.slices).join(", ")}`);
  console.log(
    `transitions: ${Object.entries(config.transitions)
      .map(([name, decl]) => `${name} -> ${decl.slice} [${decl.seats.join(", ")}]`)
      .join("; ")}`,
  );
  console.log(`seats: ${Object.keys(config.seats).join(", ")}`);
  console.log(`log records: ${records.length}`);
  for (const record of records.slice(-tail)) {
    console.log(
      `#${record.seq} v${record.version} ${record.at} ${record.seat} ${record.transition} ${JSON.stringify(record.payload)}`,
    );
  }
} else if (command === "replay") {
  const records = new Log(logPath).readAll();
  const to = arg("--to");
  const { state, version } = Acta.replay(config, records, {
    toVersion: to ? Number(to) : undefined,
  });
  console.log(JSON.stringify({ version, state }, null, 2));
} else {
  console.error(`unknown command "${command}"`);
  process.exit(2);
}
