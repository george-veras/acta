import { createInterface } from "node:readline";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ActaConfig } from "./config.ts";
import type { Acta } from "./store.ts";

// The MCP surface (SPEC S2), hand-rolled JSON-RPC 2.0 over stdio,
// newline-delimited, zero dependencies. Transitions are tools; slices
// are resources (acta://state/<slice>), each read stamped with the
// state version it reflects.
//
// One server process serves one seat: the seat is fixed at startup
// (--seat), and every tool call proposes its transition as that seat.
// The core refuses anything outside the seat's manifest, and a refusal
// returns as a tool error carrying the reason as data.

const SUPPORTED_VERSIONS = ["2024-11-05", "2025-03-26", "2025-06-18"];

// The server reports the package's own version, read from the
// package.json that ships with it: ../package.json from the source
// tree, ../../package.json from the compiled dist layout. A version
// hardcoded here once drifted a full release behind the package.
function packageVersion(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const candidate of [join(here, "..", "package.json"), join(here, "..", "..", "package.json")]) {
    if (!existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(readFileSync(candidate, "utf8")) as { version?: string };
      if (parsed.version) return parsed.version;
    } catch {
      // keep looking
    }
  }
  return "0.0.0";
}

const SERVER_VERSION = packageVersion();

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function result(id: string | number, value: unknown): string {
  return JSON.stringify({ jsonrpc: "2.0", id, result: value }) + "\n";
}

function error(id: string | number | null, code: number, message: string): string {
  return JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) + "\n";
}

export function startMcpServer(acta: Acta, config: ActaConfig, seat: string): void {
  const rl = createInterface({ input: process.stdin, terminal: false });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (trimmed === "") return;
    let request: JsonRpcRequest;
    try {
      request = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      process.stdout.write(error(null, -32700, "parse error"));
      return;
    }
    const isNotification = request.id === undefined || request.id === null;
    const id = (request.id ?? null) as string | number | null;
    const params = request.params ?? {};

    switch (request.method) {
      case "initialize": {
        const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
        const protocolVersion = SUPPORTED_VERSIONS.includes(requested) ? requested : "2025-03-26";
        process.stdout.write(
          result(id as string | number, {
            protocolVersion,
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: "acta", version: SERVER_VERSION },
          }),
        );
        return;
      }
      case "ping": {
        if (!isNotification) process.stdout.write(result(id as string | number, {}));
        return;
      }
      case "tools/list": {
        const tools = Object.entries(config.transitions).map(([name, decl]) => ({
          name,
          description: `Acta transition on slice "${decl.slice}". Seats: ${decl.seats.join(", ")}.`,
          inputSchema: decl.input,
        }));
        process.stdout.write(result(id as string | number, { tools }));
        return;
      }
      case "tools/call": {
        const name = params.name as string;
        const args = (params.arguments ?? {}) as unknown;
        void acta.propose(seat, name, args, { token: process.env.ACTA_SEAT_TOKEN }).then((outcome) => {
          if (outcome.ok) {
            process.stdout.write(
              result(id as string | number, {
                content: [
                  { type: "text", text: JSON.stringify({ ok: true, version: outcome.version }) },
                ],
                isError: false,
              }),
            );
          } else {
            process.stdout.write(
              result(id as string | number, {
                content: [
                  { type: "text", text: JSON.stringify({ ok: false, reason: outcome.reason }) },
                ],
                isError: true,
              }),
            );
          }
        });
        return;
      }
      case "resources/list": {
        const resources = Object.keys(config.slices).map((slice) => ({
          uri: `acta://state/${slice}`,
          name: slice,
          mimeType: "application/json",
        }));
        process.stdout.write(result(id as string | number, { resources }));
        return;
      }
      case "resources/read": {
        const uri = params.uri as string;
        const prefix = "acta://state/";
        if (typeof uri !== "string" || !uri.startsWith(prefix)) {
          process.stdout.write(error(id, -32602, `unknown resource uri "${String(uri)}"`));
          return;
        }
        const slice = uri.slice(prefix.length);
        if (!(slice in config.slices)) {
          process.stdout.write(error(id, -32602, `unknown slice "${slice}"`));
          return;
        }
        const read = acta.read(slice);
        process.stdout.write(
          result(id as string | number, {
            contents: [
              {
                uri,
                mimeType: "application/json",
                text: JSON.stringify({ value: read.value, version: read.version }),
              },
            ],
          }),
        );
        return;
      }
      default: {
        if (!isNotification) {
          process.stdout.write(error(id, -32601, `method not found: ${String(request.method)}`));
        }
        return;
      }
    }
  });
}
