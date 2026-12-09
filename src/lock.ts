import {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";

// A cross-process exclusive lock for one store, taken with the
// create-exclusive flag on a sibling lock file. The store's critical
// sections are short and synchronous (boot reads, one commit, one
// sidecar persist), so the lock is only ever held for milliseconds;
// it is never held across an await, which is what lets long-lived
// embedders (the MCP server) share a log with short-lived ones (the
// CLI) without either blocking the other between acts.
//
// A lock whose holder is gone is not a wall: the file names its
// holder's pid, and a lock whose pid no longer exists, or which has
// stood far longer than any critical section can, is stale and is
// taken over. A contender that cannot get the lock inside the
// timeout fails loudly with LockTimeoutError instead of writing
// over another writer's work.

export class LockTimeoutError extends Error {
  constructor(path: string, timeoutMs: number) {
    super(`could not acquire the store lock at ${path} within ${timeoutMs}ms`);
    this.name = "LockTimeoutError";
  }
}

const STALE_MS = 30_000;
const TIMEOUT_MS = 15_000;
const RETRY_MS = 5;

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function holderPid(path: string): number | null {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { pid?: unknown };
    return typeof parsed.pid === "number" ? parsed.pid : null;
  } catch {
    return null;
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (caught) {
    // ESRCH: no such process. EPERM: it exists but is not ours to
    // signal, which still means alive.
    return (caught as NodeJS.ErrnoException).code === "EPERM";
  }
}

function isStale(path: string): boolean {
  if (!existsSync(path)) return false;
  const pid = holderPid(path);
  if (pid !== null && !pidAlive(pid)) return true;
  try {
    return Date.now() - statSync(path).mtimeMs > STALE_MS;
  } catch {
    return false;
  }
}

export class FileLock {
  private path: string;
  private fd: number | null = null;

  constructor(path: string) {
    this.path = path;
  }

  acquire(): void {
    const deadline = Date.now() + TIMEOUT_MS;
    for (;;) {
      try {
        this.fd = openSync(this.path, "wx");
        writeFileSync(
          this.fd,
          JSON.stringify({ pid: process.pid, at: new Date().toISOString() }) + "\n",
          "utf8",
        );
        return;
      } catch (caught) {
        if ((caught as NodeJS.ErrnoException).code !== "EEXIST") throw caught;
      }
      if (isStale(this.path)) {
        try {
          unlinkSync(this.path);
        } catch {
          // Another contender took it first; fall through and retry.
        }
        continue;
      }
      if (Date.now() > deadline) throw new LockTimeoutError(this.path, TIMEOUT_MS);
      sleepSync(RETRY_MS);
    }
  }

  release(): void {
    if (this.fd === null) return;
    const fd = this.fd;
    this.fd = null;
    try {
      // Unlink only a lock that is still ours: if ours was taken
      // over as stale (a critical section somehow outliving the
      // stale bound), the file now names another writer's lock.
      if (holderPid(this.path) === process.pid) unlinkSync(this.path);
    } catch {
      // The file is already gone; nothing to clean up.
    }
    closeSync(fd);
  }
}
