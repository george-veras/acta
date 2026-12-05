import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Acta, Log } from "../src/index.ts";
import config from "./sketch.ts";

// Two scripted callers, one builder and one coordinator, committing
// concurrently against one store. The log is the receipt: serialized,
// one version each, in commit order.
const dir = mkdtempSync(join(tmpdir(), "acta-demo-"));
const logPath = join(dir, "log.jsonl");
const acta = new Acta(config, { logPath });

const builder = (async () => {
  for (const front of ["alpha", "beta", "gamma"]) {
    const result = await acta.propose("builder", "deposit", { front });
    console.log("builder deposit", front, "->", JSON.stringify(result.ok ? `v${result.version}` : result.reason));
  }
})();

const coordinator = (async () => {
  const result = await acta.propose("coordinator", "land", { front: "alpha" });
  console.log("coordinator land alpha ->", JSON.stringify(result.ok ? `v${result.version}` : result.reason));
})();

await Promise.all([builder, coordinator]);

console.log("--- log ---");
for (const record of new Log(logPath).readAll()) {
  console.log(`#${record.seq} v${record.version} ${record.seat} ${record.transition} ${JSON.stringify(record.payload)}`);
}
console.log("--- state at current version ---");
console.log(JSON.stringify(acta.read("queue"), null, 2));
console.log(`log file: ${logPath}`);
