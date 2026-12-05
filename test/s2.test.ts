import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

interface RpcResponse {
  id?: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

class McpClient {
  private child: ChildProcess;
  private pending = new Map<number, (response: RpcResponse) => void>();
  private nextId = 1;

  constructor(logPath: string, seat: string) {
    this.child = spawn(
      process.execPath,
      ["src/cli.ts", "serve", "--config", "examples/sketch.ts", "--log", logPath, "--seat", seat],
      { cwd: new URL("..", import.meta.url).pathname, stdio: ["pipe", "pipe", "inherit"] },
    );
    const rl = createInterface({ input: this.child.stdout!, terminal: false });
    rl.on("line", (line) => {
      const message = JSON.parse(line) as RpcResponse;
      if (message.id !== undefined) {
        const resolve = this.pending.get(message.id);
        if (resolve) {
          this.pending.delete(message.id);
          resolve(message);
        }
      }
    });
  }

  call(method: string, params: Record<string, unknown> = {}): Promise<RpcResponse> {
    const id = this.nextId++;
    const promise = new Promise<RpcResponse>((resolve) => this.pending.set(id, resolve));
    this.child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    return promise;
  }

  notify(method: string): void {
    this.child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method }) + "\n");
  }

  async close(): Promise<void> {
    this.child.stdin!.end();
    await new Promise((resolve) => this.child.once("exit", resolve));
  }
}

test("MCP surface: a client reads a slice with its version stamp, calls a transition, and a second client sees the new version", async () => {
  const dir = mkdtempSync(join(tmpdir(), "acta-s2-"));
  const logPath = join(dir, "log.jsonl");
  try {
    const builder = new McpClient(logPath, "builder");
    const init = await builder.call("initialize", { protocolVersion: "2025-03-26" });
    assert.equal((init.result?.serverInfo as { name: string }).name, "acta");
    assert.equal(init.result?.protocolVersion, "2025-03-26");
    builder.notify("notifications/initialized");

    const tools = await builder.call("tools/list");
    const names = (tools.result?.tools as { name: string }[]).map((tool) => tool.name).sort();
    assert.deepEqual(names, ["deposit", "land", "stop"]);

    const before = await builder.call("resources/read", { uri: "acta://state/queue" });
    const beforeContents = (before.result?.contents as { text: string }[])[0];
    assert.deepEqual(JSON.parse(beforeContents.text), { value: { fronts: [] }, version: 0 });

    const deposit = await builder.call("tools/call", {
      name: "deposit",
      arguments: { front: "shared-bug" },
    });
    const depositContent = (deposit.result?.content as { text: string }[])[0];
    assert.deepEqual(JSON.parse(depositContent.text), { ok: true, version: 1 });
    assert.equal(deposit.result?.isError, false);

    const duplicate = await builder.call("tools/call", {
      name: "deposit",
      arguments: { front: "shared-bug" },
    });
    assert.equal(duplicate.result?.isError, true);
    const duplicateContent = (duplicate.result?.content as { text: string }[])[0];
    assert.match(JSON.parse(duplicateContent.text).reason, /already deposited/);

    const forbidden = await builder.call("tools/call", {
      name: "land",
      arguments: { front: "shared-bug" },
    });
    assert.equal(forbidden.result?.isError, true);
    await builder.close();

    const coordinator = new McpClient(logPath, "coordinator");
    await coordinator.call("initialize", { protocolVersion: "2025-03-26" });
    const seen = await coordinator.call("resources/read", { uri: "acta://state/queue" });
    const seenContents = (seen.result?.contents as { text: string }[])[0];
    const seenState = JSON.parse(seenContents.text) as {
      value: { fronts: { id: string; state: string }[] };
      version: number;
    };
    assert.equal(seenState.version, 1);
    assert.deepEqual(seenState.value.fronts, [{ id: "shared-bug", state: "deposited" }]);

    const land = await coordinator.call("tools/call", {
      name: "land",
      arguments: { front: "shared-bug" },
    });
    const landContent = (land.result?.content as { text: string }[])[0];
    assert.deepEqual(JSON.parse(landContent.text), { ok: true, version: 2 });
    await coordinator.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
