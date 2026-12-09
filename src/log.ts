import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";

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
    appendFileSync(this.path, JSON.stringify(record) + "\n", "utf8");
  }

  readAll(): LogRecord[] {
    if (!existsSync(this.path)) return [];
    const text = readFileSync(this.path, "utf8").trim();
    if (text === "") return [];
    return text.split("\n").map((line) => JSON.parse(line) as LogRecord);
  }
}

export function writeSnapshot(path: string, snapshot: Snapshot): void {
  atomicWriteFileSync(path, JSON.stringify(snapshot, null, 2) + "\n");
}

export function readSnapshot(path: string): Snapshot | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as Snapshot;
}
