// Worker for test/concurrency.test.ts: one process, one Acta
// instance, one deposit. The parent seeds a shared log, starts six
// of these, and releases them through a barrier (the go file) only
// after every worker has booted, so all six hold the same boot
// snapshot when the deposits race. Usage:
//   node test/concurrency-worker.ts <logPath> <readyFile> <goFile> <front>
import { existsSync, writeFileSync } from "node:fs";
import { Acta } from "../src/index.ts";
import config from "../examples/effects.ts";

const [logPath, readyFile, goFile, front] = process.argv.slice(2);

const acta = new Acta(config, { logPath });
writeFileSync(readyFile, "ready\n", "utf8");

const deadline = Date.now() + 30_000;
while (!existsSync(goFile)) {
  if (Date.now() > deadline) {
    console.log(JSON.stringify({ ok: false, reason: "barrier timeout" }));
    process.exit(1);
  }
  await new Promise((resolve) => setTimeout(resolve, 2));
}

const result = await acta.propose("builder", "deposit", { front });
await acta.settle();
console.log(
  JSON.stringify(result.ok ? { ok: true, version: result.version } : { ok: false, reason: result.reason }),
);
