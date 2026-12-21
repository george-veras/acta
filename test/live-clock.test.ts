import { test } from "node:test";
import assert from "node:assert/strict";
import type { LogRecord } from "../src/log.ts";
import {
  HEARTBEAT_MS,
  LIVE_CLOCK_SCRIPT,
  PENDING_NOTE,
  STALE_AFTER_MS,
  liveReading,
  type LiveClockInput,
  type LiveReading,
} from "../src/live-clock.ts";
import { renderExploreHtml } from "../src/explore.ts";
import { renderAgoraHtml } from "../src/agora-page.ts";

// The live clock in the checkpoints-view discipline: the typed
// staleness arithmetic on fixtures, the script's mirror pinned
// against it on the same fixtures, and the script's machinery (the
// stream, the ping, the watchdog, the poll floor, the foreground
// refetch, the surface reload, the seal) driven under a DOM harness:
// the real script text, never a reimplementation of it.

const T = Date.parse("2026-12-12T12:00:00.000Z");
const BASE = { surfacePending: false, heartbeatMs: HEARTBEAT_MS, staleAfterMs: STALE_AFTER_MS };

const FIXTURES: Record<string, LiveClockInput> = {
  freshTraffic: { ...BASE, now: T, lastStreamAt: T - 1200, streamOpenedAt: T - 60_000, lastPollAt: T - 3000 },
  pingOnly: { ...BASE, now: T, lastStreamAt: T - 4900, streamOpenedAt: T - 600_000, lastPollAt: null },
  pollOnly: { ...BASE, now: T, lastStreamAt: T - 40_000, streamOpenedAt: T - 20_000, lastPollAt: T - 2000 },
  justUnder: { ...BASE, now: T, lastStreamAt: T - 14_999, streamOpenedAt: T - 30_000, lastPollAt: null },
  atThreshold: { ...BASE, now: T, lastStreamAt: T - 15_000, streamOpenedAt: T - 15_000, lastPollAt: T - 15_000 },
  pastThreshold: { ...BASE, now: T, lastStreamAt: T - 22_500, streamOpenedAt: T - 16_000, lastPollAt: T - 22_500 },
  pendingSurface: { ...BASE, now: T, lastStreamAt: T - 1000, streamOpenedAt: T - 9000, lastPollAt: T - 1000, surfacePending: true },
  nothingYet: { ...BASE, now: T, lastStreamAt: null, streamOpenedAt: null, lastPollAt: null },
};

const EXPECTED: Record<string, Partial<LiveReading>> = {
  freshTraffic: { state: "live", mode: "streaming", silenceMs: 1200, reopenStream: false, seal: "live: streaming, last update 1s ago (2026-12-12T11:59:58.800Z)" },
  pingOnly: { state: "live", mode: "streaming", silenceMs: 4900, reopenStream: false, seal: "live: streaming, last update 4s ago (2026-12-12T11:59:55.100Z)" },
  pollOnly: { state: "live", mode: "polling", silenceMs: 2000, reopenStream: true, seal: "live: polling, last update 2s ago (2026-12-12T11:59:58.000Z)" },
  justUnder: { state: "live", mode: "streaming", silenceMs: 14_999, reopenStream: false },
  atThreshold: { state: "stale", mode: null, silenceMs: 15_000, reopenStream: true, seal: "stale: no word from the server for 15s, last update 2026-12-12T11:59:45.000Z; refetching and reconnecting" },
  pastThreshold: { state: "stale", mode: null, silenceMs: 22_500, reopenStream: true, seal: "stale: no word from the server for 22s, last update 2026-12-12T11:59:37.500Z; refetching and reconnecting" },
  pendingSurface: { state: "live", mode: "streaming", reopenStream: false, seal: "live: streaming, last update 1s ago (2026-12-12T11:59:59.000Z)" + PENDING_NOTE },
  nothingYet: { state: "stale", mode: null, silenceMs: null, lastUpdateAt: null, reopenStream: true, seal: "stale: no word from the server yet; refetching and reconnecting" },
};

test("one cadence of five seconds, and a threshold of three missed heartbeats", () => {
  assert.equal(HEARTBEAT_MS, 5000);
  assert.equal(STALE_AFTER_MS, 15_000);
});

test("the typed core reads fresh traffic, ping-only traffic, silence at the threshold and past it", () => {
  for (const [name, expected] of Object.entries(EXPECTED)) {
    const reading = liveReading(FIXTURES[name]);
    for (const [key, value] of Object.entries(expected)) {
      assert.deepEqual(reading[key as keyof LiveReading], value, `${name}.${key}`);
    }
  }
});

test("the script's mirror reads every fixture exactly as the typed core", () => {
  const mirror = new Function(
    `${LIVE_CLOCK_SCRIPT}\nreturn { liveReading, LIVE_HEARTBEAT_MS, LIVE_STALE_AFTER_MS, LIVE_PENDING_NOTE };`,
  )();
  assert.equal(mirror.LIVE_HEARTBEAT_MS, HEARTBEAT_MS);
  assert.equal(mirror.LIVE_STALE_AFTER_MS, STALE_AFTER_MS);
  assert.equal(mirror.LIVE_PENDING_NOTE, PENDING_NOTE);
  for (const [name, input] of Object.entries(FIXTURES)) {
    assert.deepEqual(mirror.liveReading(input), liveReading(input), name);
  }
});

interface Rec {
  version: number;
}
const recs = (n: number): Rec[] => Array.from({ length: n }, (_, i) => ({ version: i + 1 }));

type Listener = (event: { data: string }) => void;

class Harness {
  now = T;
  sources: Array<{ url: string; closed: boolean; emit(type: string, data: unknown): void }> = [];
  fetches = 0;
  serverUp = true;
  served = { records: recs(3), surface: "own" };
  // The tag the page was served with, and the tag the server
  // holds now: equal, a conditional poll answers 304.
  pageTag: string | null = null;
  serverTag: string | null = null;
  sentTags: Array<string | undefined> = [];
  current: Rec[] = recs(3);
  accepted: number[] = [];
  // The data-page shape: no records held, a count and the
  // embedded data of a refetch.
  dataPage = false;
  entries = 3;
  acceptedData: number[] = [];
  reloads = 0;
  top = true;
  seal = { textContent: "" };
  intervals: Array<{ fn: () => void; ms: number }> = [];
  onVisible: (() => void) | null = null;

  constructor(pageTag: string | null = null, dataPage = false) {
    const h = this;
    h.dataPage = dataPage;
    h.pageTag = pageTag;
    h.serverTag = pageTag;
    const RealDate = Date;
    class FakeDate extends RealDate {
      constructor(value?: number) {
        super(value ?? h.now);
      }
      static now(): number {
        return h.now;
      }
    }
    class FakeEventSource {
      url: string;
      closed = false;
      onmessage: Listener | null = null;
      listeners: Record<string, Listener[]> = {};
      constructor(url: string) {
        this.url = url;
        h.sources.push(this);
      }
      addEventListener(type: string, fn: Listener): void {
        (this.listeners[type] ??= []).push(fn);
      }
      close(): void {
        this.closed = true;
      }
      emit(type: string, data: unknown): void {
        const event = { data: JSON.stringify(data) };
        if (type === "message") this.onmessage?.(event);
        else for (const fn of this.listeners[type] ?? []) fn(event);
      }
    }
    class FakeDOMParser {
      parseFromString() {
        return {
          getElementById: (id: string) =>
            id === "acta-data"
              ? { textContent: JSON.stringify(h.dataPage ? { entries: h.served.records.length, board: { open: [] } } : { records: h.served.records }) }
              : null,
          querySelector: () => ({ content: h.served.surface }),
        };
      }
    }
    const sandbox: Record<string, unknown> = {
      document: {
        visibilityState: "visible",
        getElementById: (id: string) => (id === "live-line" ? h.seal : null),
        querySelector: (selector: string) =>
          selector === 'meta[name="acta-surface"]'
            ? { content: "own" }
            : selector === 'meta[name="acta-etag"]' && h.pageTag
              ? { content: h.pageTag }
              : null,
        addEventListener: (type: string, fn: () => void) => {
          if (type === "visibilitychange") h.onVisible = fn;
        },
      },
      location: { href: "http://127.0.0.1:8932/", reload: () => { h.reloads += 1; } },
      fetch: async (_url: string, init?: { headers?: Record<string, string> }) => {
        h.fetches += 1;
        h.sentTags.push(init?.headers?.["if-none-match"]);
        if (!h.serverUp) throw new TypeError("Failed to fetch");
        if (h.serverTag && init?.headers?.["if-none-match"] === h.serverTag) {
          return { ok: false, status: 304, headers: { get: () => h.serverTag }, text: async () => "" };
        }
        return {
          ok: true,
          status: 200,
          headers: { get: (name: string) => (name === "etag" ? h.serverTag : null) },
          text: async () => "<html></html>",
        };
      },
      DOMParser: FakeDOMParser,
      EventSource: FakeEventSource,
      Date: FakeDate,
      setInterval: (fn: () => void, ms: number) => {
        h.intervals.push({ fn, ms });
        return h.intervals.length;
      },
      setTimeout: () => 0,
      clearTimeout: () => {},
      AbortController,
    };
    const script = new Function(...Object.keys(sandbox), `${LIVE_CLOCK_SCRIPT}\nreturn { startLiveClock };`)(
      ...Object.values(sandbox),
    );
    script.startLiveClock(
      h.dataPage
        ? {
            eventsPath: "/events?shape=signal",
            currentEntries: () => h.entries,
            acceptData: (fresh: { entries: number }) => {
              h.entries = fresh.entries;
              h.acceptedData.push(fresh.entries);
            },
            atTop: () => h.top,
            beforeReload: () => {},
          }
        : {
            currentRecords: () => h.current,
            accept: (fresh: Rec[]) => {
              h.current = fresh;
              h.accepted.push(fresh.length);
            },
            atTop: () => h.top,
            beforeReload: () => {},
          },
    );
  }

  async settle(): Promise<void> {
    for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
  }

  async tick(): Promise<void> {
    this.intervals[0].fn();
    await this.settle();
  }
}

test("the machinery: a change is accepted, an equal set and a ping do no work, a ping naming a newer log refetches", async () => {
  const h = new Harness();
  assert.equal(h.sources.length, 1);
  assert.equal(h.sources[0].url, "/events");
  assert.deepEqual(h.intervals.map((interval) => interval.ms), [HEARTBEAT_MS], "one tick, on the one cadence");
  assert.equal(h.seal.textContent, "live: polling, last update 0s ago (2026-12-12T12:00:00.000Z)");
  h.now = T + 1000;
  h.sources[0].emit("message", { entries: 4, records: recs(4) });
  assert.deepEqual(h.accepted, [4]);
  assert.equal(h.seal.textContent, "live: streaming, last update 0s ago (2026-12-12T12:00:01.000Z)");
  h.sources[0].emit("message", { entries: 4, records: recs(4) });
  assert.deepEqual(h.accepted, [4], "an equal set was rendered again");
  h.now = T + 5000;
  h.sources[0].emit("ping", { ping: true, entries: 4 });
  await h.settle();
  assert.equal(h.fetches, 0, "a ping matching the page refetched");
  assert.equal(h.seal.textContent, "live: streaming, last update 0s ago (2026-12-12T12:00:05.000Z)");
  h.served.records = recs(5);
  h.sources[0].emit("ping", { ping: true, entries: 5 });
  await h.settle();
  assert.equal(h.fetches, 1, "a ping naming a newer log did not refetch");
  assert.deepEqual(h.accepted, [4, 5]);
});

test("the poll floor runs every tick under a healthy stream, and the tab's return refetches at once", async () => {
  const h = new Harness();
  h.sources[0].emit("message", { records: recs(3) });
  h.now = T + 5000;
  await h.tick();
  assert.equal(h.fetches, 1);
  assert.equal(h.sources.length, 1, "a healthy stream was reopened");
  h.onVisible!();
  await h.settle();
  assert.equal(h.fetches, 2);
});

test("silence past the threshold: the seal reads stale and ages, the tick refetches and reopens, recovery clears it", async () => {
  const h = new Harness();
  h.sources[0].emit("message", { records: recs(3) });
  h.serverUp = false;
  h.now = T + 5000;
  await h.tick();
  assert.equal(h.seal.textContent, "live: streaming, last update 5s ago (2026-12-12T12:00:00.000Z)");
  h.now = T + 16_000;
  await h.tick();
  const expected = liveReading({ ...BASE, now: T + 16_000, lastStreamAt: T, streamOpenedAt: T, lastPollAt: T });
  assert.equal(expected.state, "stale");
  assert.equal(h.seal.textContent, expected.seal, "the seal is not the typed core's reading");
  assert.equal(h.sources.length, 2, "the silent stream was not reopened");
  assert.ok(h.sources[0].closed, "the silent stream was left open");
  assert.equal(h.fetches, 2);
  h.now = T + 21_000;
  await h.tick();
  assert.match(h.seal.textContent, /^stale: no word from the server for 21s, last update 2026-12-12T12:00:00.000Z/);
  assert.equal(h.sources.length, 2, "the stream was reopened again inside the threshold");
  h.serverUp = true;
  h.served.records = recs(4);
  h.now = T + 22_000;
  h.sources[1].emit("ping", { ping: true, entries: 4 });
  await h.settle();
  assert.deepEqual(h.accepted, [4]);
  assert.equal(h.seal.textContent, "live: streaming, last update 0s ago (2026-12-12T12:00:22.000Z)");
});

test("a fetched page with a newer surface reloads only at the top, announced on the seal meanwhile", async () => {
  const h = new Harness();
  h.top = false;
  h.served.surface = "newer";
  await h.tick();
  assert.equal(h.reloads, 0, "the page reloaded away from the top");
  assert.ok(h.seal.textContent.endsWith(PENDING_NOTE), "the pending reload is not announced");
  h.top = true;
  h.now = T + 5000;
  await h.tick();
  assert.equal(h.reloads, 1);
});

test("both live pages embed the one script and no drifted copy; the Agora page gains the surface stamp", () => {
  const one = {
    seq: 1, version: 1, at: "2026-12-12T10:00:01.000Z", seat: "launcher", transition: "sessionDeclared",
    slice: "sessions", payload: { session: "alpha", checkpoints: ["a"] }, baseVersion: 0,
  } as unknown as LogRecord;
  const explore = renderExploreHtml("/tmp/operation.jsonl", [one], { live: true });
  const agora = renderAgoraHtml("/tmp/operation.jsonl", [one]);
  for (const page of [explore, agora]) {
    assert.ok(page.includes(LIVE_CLOCK_SCRIPT), "the page does not embed the shared script");
    assert.ok(page.includes("startLiveClock({"), "the page never starts the clock");
    assert.ok(!page.includes("startPolling"), "a drifted poll copy remains");
    assert.ok(!page.includes("EventSource.CLOSED"), "the CLOSED-only gate remains");
    assert.equal(page.split("new EventSource(").length, 2, "more than one stream opener");
  }
  const still = renderExploreHtml("/tmp/operation.jsonl", [one]);
  assert.ok(!still.includes("startLiveClock") && !still.includes("LIVE_HEARTBEAT_MS"), "the static form carries the clock");
  const stampOf = (page: string) => /name="acta-surface" content="([0-9a-f]+)"/.exec(page)?.[1];
  assert.ok(stampOf(agora), "the Agora page carries no surface stamp");
  assert.equal(stampOf(renderAgoraHtml("/tmp/other.jsonl", [])), stampOf(agora), "the Agora stamp moved with the data");
});

test("the poll is conditional: a 304 keeps the page live with no DOM work, a moved fold fetches in full", async () => {
  const h = new Harness('W/"boot-decisions-aaa"');
  // A deaf stream: only the poll floor can keep the seal honest,
  // and every tick over unchanged inputs answers 304.
  for (const at of [5000, 10_000, 15_000, 20_000]) {
    h.now = T + at;
    await h.tick();
  }
  assert.deepEqual(h.sentTags, Array(4).fill('W/"boot-decisions-aaa"'), "the clock did not send the tag the page was served with");
  assert.deepEqual(h.accepted, [], "a 304 rendered something");
  assert.match(h.seal.textContent, /^live: polling, last update 0s ago/, "304s alone did not keep the page live");
  // The fold moves: the server's tag moves with it, the next poll
  // fetches in full, accepts the records and holds the new tag.
  h.serverTag = 'W/"boot-decisions-bbb"';
  h.served.records = recs(4);
  h.now = T + 25_000;
  await h.tick();
  assert.deepEqual(h.accepted, [4], "the moved fold was not accepted");
  h.now = T + 30_000;
  await h.tick();
  assert.equal(h.sentTags.at(-1), 'W/"boot-decisions-bbb"', "the clock kept polling with the stale tag");
  assert.deepEqual(h.accepted, [4], "the still fold rendered again");
});

test("a data page wakes on the signal alone: a moved count refetches its own body, a still one costs nothing", async () => {
  const h = new Harness('W/"boot-decisions-aaa"', true);
  assert.equal(h.sources[0].url, "/events?shape=signal", "the data page opened the full envelope");
  // The connect signal names the count the page already holds.
  h.sources[0].emit("message", { signal: true, entries: 3 });
  await h.settle();
  assert.equal(h.fetches, 0, "a still signal refetched");
  // The log moves. The signal carries none of it, so the page
  // answers with its conditional refetch and renders the data
  // that body embeds.
  h.serverTag = 'W/"boot-decisions-bbb"';
  h.served.records = recs(4);
  h.sources[0].emit("message", { signal: true, entries: 4 });
  await h.settle();
  assert.equal(h.fetches, 1);
  assert.deepEqual(h.acceptedData, [4]);
  assert.deepEqual(h.accepted, [], "records were accepted by a page that holds none");
  // The poll floor over the still log is a 304 with no render,
  // and a ping naming the held count does not refetch either.
  h.now = T + 5000;
  await h.tick();
  assert.deepEqual(h.acceptedData, [4], "a 304 rendered something");
  const fetches = h.fetches;
  h.sources[0].emit("ping", { ping: true, entries: 4 });
  await h.settle();
  assert.equal(h.fetches, fetches, "a ping matching the page refetched");
});
