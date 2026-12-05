import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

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
  writeFileSync(path, JSON.stringify(snapshot, null, 2) + "\n", "utf8");
}

export function readSnapshot(path: string): Snapshot | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as Snapshot;
}
