import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LogRecord } from "./log.ts";

// The one-shot client: the hook point Acta offers to programs that
// are not conversations. A launcher, a wrapper, a cron job: anything
// that lives for one act and must leave its deposit in the state
// before it exits spawns the server for its seat, makes one call,
// and is done. The deposit is a transition through the same MCP
// surface every other client uses; there is no side door.
//
// The client also names how a one-shot caller waits for an effect's
// verdict without a clock: awaitTransition watches the log itself
// for the named transition. The log is the state, so waiting on it
// is waiting on the state; the timeout only bounds the caller's own
// patience, and a verdict that lands after the timeout is still in
// the log for whoever reads next (and a verdict that never landed
// because the server died is re-run at the next boot, S3 catch-up).

export interface ActaClientOptions {
  config: string;
  log: string;
  seat: string;
  // Presented to the server as ACTA_SEAT_TOKEN, for seats that
  // declare a token (S4).
  token?: string;
  // Override the server invocation (tests, embedding). Defaults to
  // this package's own CLI, resolved beside this module.
  serverCommand?: string[];
}

export interface CallOutcome {
  ok: boolean;
  version?: number;
  reason?: string;
}

interface RpcResponse {
  id?: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

function siblingCli(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const compiled = join(here, "cli.js");
  return existsSync(compiled) ? compiled : join(here, "cli.ts");
}

export class ActaClient {
  private child: ChildProcess;
  private pending = new Map<number, (response: RpcResponse) => void>();
  private nextId = 1;

  constructor(options: ActaClientOptions) {
    const command = options.serverCommand ?? [
      process.execPath,
      siblingCli(),
      "serve",
      "--config",
      options.config,
      "--log",
      options.log,
      "--seat",
      options.seat,
    ];
    const [bin, ...args] = command;
    this.child = spawn(bin, args, {
      stdio: ["pipe", "pipe", "inherit"],
      env: options.token
        ? { ...process.env, ACTA_SEAT_TOKEN: options.token }
        : process.env,
    });
    const rl = createInterface({ input: this.child.stdout!, terminal: false });
    rl.on("line", (line) => {
      let message: RpcResponse;
      try {
        message = JSON.parse(line) as RpcResponse;
      } catch {
        return;
      }
      if (message.id !== undefined) {
        const resolve = this.pending.get(message.id);
        if (resolve) {
          this.pending.delete(message.id);
          resolve(message);
        }
      }
    });
  }

  private request(method: string, params: Record<string, unknown> = {}): Promise<RpcResponse> {
    const id = this.nextId++;
    const promise = new Promise<RpcResponse>((resolve) => this.pending.set(id, resolve));
    this.child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    return promise;
  }

  private notify(method: string): void {
    this.child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method }) + "\n");
  }

  async initialize(): Promise<{ name: string; version: string }> {
    const response = await this.request("initialize", {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "acta-call", version: "1" },
    });
    this.notify("notifications/initialized");
    const info = (response.result?.serverInfo ?? {}) as { name?: string; version?: string };
    return { name: info.name ?? "", version: info.version ?? "" };
  }

  // One transition, proposed as this client's seat. A refusal comes
  // back as data ({ ok: false, reason }), never as a thrown error.
  async call(transition: string, payload: unknown): Promise<CallOutcome> {
    const response = await this.request("tools/call", {
      name: transition,
      arguments: payload,
    });
    if (response.error) return { ok: false, reason: response.error.message };
    const content = response.result?.content as { text?: string }[] | undefined;
    const text = content?.[0]?.text;
    if (!text) return { ok: false, reason: "empty tool response" };
    return JSON.parse(text) as CallOutcome;
  }

  async read(slice: string): Promise<{ value: unknown; version: number }> {
    const response = await this.request("resources/read", {
      uri: `acta://state/${slice}`,
    });
    if (response.error) throw new Error(response.error.message);
    const contents = response.result?.contents as { text?: string }[] | undefined;
    const text = contents?.[0]?.text;
    if (!text) throw new Error("empty resource response");
    return JSON.parse(text) as { value: unknown; version: number };
  }

  async close(): Promise<void> {
    this.child.stdin!.end();
    await new Promise((resolve) => this.child.once("exit", resolve));
  }
}

// Wait until the log carries one of the named transitions, optionally
// narrowed to the records whose payload carries the same `session`
// string as the deposit being awaited. Returns the record, or null
// when the caller's own timeout passes first. Polls the log file:
// the record's presence is the fact, not the elapsed time.
export async function awaitTransition(
  logPath: string,
  transitions: string[],
  opts: { session?: string; timeoutMs?: number; pollMs?: number } = {},
): Promise<LogRecord | null> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const pollMs = opts.pollMs ?? 100;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (existsSync(logPath)) {
      const lines = readFileSync(logPath, "utf8").split("\n");
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed === "") continue;
        let record: LogRecord;
        try {
          record = JSON.parse(trimmed) as LogRecord;
        } catch {
          continue;
        }
        if (!transitions.includes(record.transition)) continue;
        if (opts.session !== undefined) {
          const payload = record.payload as { session?: unknown } | null;
          if (!payload || payload.session !== opts.session) continue;
        }
        return record;
      }
    }
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}
