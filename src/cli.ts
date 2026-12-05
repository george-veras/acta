#!/usr/bin/env node
// acta inspect: current version, slices, registered transitions and
// seats, and the last N log records.
// acta replay: fold the log and print the state at any version.
// acta serve: run the MCP server over stdio, serving one seat.
//
// Usage:
//   acta inspect --config <config.ts> --log <log.jsonl> [--tail 10]
//   acta replay  --config <config.ts> --log <log.jsonl> [--to <version>]
//   acta serve   --config <config.ts> --log <log.jsonl> --seat <seat>

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ActaConfig } from "./config.ts";
import { Acta } from "./store.ts";
import { Log } from "./log.ts";
import { startMcpServer } from "./mcp.ts";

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
const configPath = arg("--config");
const logPath = arg("--log");
if (!command || !configPath || !logPath) {
  console.error(
    "usage: acta <inspect|replay|serve> --config <config.ts> --log <log.jsonl> [--to N] [--tail N] [--seat S]",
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
