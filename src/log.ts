import type { ObligationDecl } from "./config.ts";
import { appendFileSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";

// Write a whole file so no reader ever sees it half written: the
// contents land in a sibling temp file and rename over the target,
// which is atomic on the filesystems Acta runs on. The store's
// sidecar books (effects, deadlines) and snapshots persist this way;
// a plain writeFileSync can leave a torn file behind a crash, and a
// second process rewriting from a stale snapshot can silently drop
// keys another process already recorded.
let tempCounter = 0;
export function atomicWriteFileSync(path: string, contents: string): void {
  const temp = `${path}.tmp-${process.pid}-${++tempCounter}`;
  writeFileSync(temp, contents, "utf8");
  renameSync(temp, path);
}

// One committed transition, as it stands in the append-only log.
// Mirrors SPEC.md: { seq, version, at, seat, transition, slice, payload, baseVersion }.
export interface LogRecord {
  seq: number;
  version: number;
  at: string;
  seat: string;
  transition: string;
  slice: string;
  payload: unknown;
  baseVersion: number;
  // The obligations this transition created, when it created any.
  // Absent on every record written before obligations existed, and
  // absent is the truth there: legacy records owe nothing the log
  // can prove, which is exactly what the shadow reader measures.
  obligations?: ObligationDecl[];
}

export interface Snapshot {
  version: number;
  state: Record<string, unknown>;
}

export class Log {
  private path: string;

  constructor(path: string) {
    this.path = path;
  }

  append(record: LogRecord): void {
    this.appendMany([record]);
  }

  // One write for the whole unit: a reader either meets every
  // record of the unit or, behind a crash mid-write, a torn tail
  // it can name. Record-by-record appends would let a crash leave
  // a clean-looking half unit in the log, which is worse, because
  // nothing would mark it as incomplete.
  appendMany(records: LogRecord[]): void {
    if (records.length === 0) return;
    appendFileSync(
      this.path,
      records.map((record) => JSON.stringify(record)).join("\n") + "\n",
      "utf8",
    );
  }

  // The log's size, or null when it does not exist yet. Appends
  // only grow it, so the store can prove by stat, under its lock,
  // that no other writer committed since it last looked.
  size(): number | null {
    try {
      return statSync(this.path).size;
    } catch {
      return null;
    }
  }

  readAll(): LogRecord[] {
    if (!existsSync(this.path)) return [];
    const text = readFileSync(this.path, "utf8").trim();
    if (text === "") return [];
    return text.split("\n").map((line, index) => {
      try {
        return JSON.parse(line) as LogRecord;
      } catch (caught) {
        // A crash or a full disk mid-append leaves a torn tail.
        // Naming the file and the line is the difference between a
        // repair and a SyntaxError every future boot dies on
        // without saying where.
        throw new Error(
          `the log at ${this.path} line ${index + 1} is not valid JSON, which is what a torn append leaves behind: ${(caught as Error).message}`,
        );
      }
    });
  }
}

export function writeSnapshot(path: string, snapshot: Snapshot): void {
  atomicWriteFileSync(path, JSON.stringify(snapshot, null, 2) + "\n");
}

export function readSnapshot(path: string): Snapshot | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as Snapshot;
}
