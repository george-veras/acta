// The live clock of the two reading surfaces, the explorer and the
// Agora page, in their serve form. It exists because a live page
// went quiet without saying so: on 2026-12-12 both pages sat on a
// stale fold while their live line still read "live: streaming".
// The reproduction found why. The page knew no notion of silence:
// the stream announced nothing on a still log, the poll fallback
// started only when the stream reached CLOSED (a state a browser's
// EventSource never reaches on a network failure, it retries in
// CONNECTING forever), and the live line was written only when a
// message arrived. A stream that stayed open but stopped carrying
// pushes (the server's file watcher lost to a log replaced at its
// path, or a stalled process) froze the page for good, and the
// line kept claiming the present.
//
// The clock makes silence measurable. The server sends a ping on
// the events stream every HEARTBEAT_MS (src/serve.ts), the page
// records the instant of every envelope it receives (a change, a
// ping, or a refetch of its own page), and a watchdog ticking on
// the same cadence reads the silence against STALE_AFTER_MS, three
// missed heartbeats. Past it the page reads stale on its face; the
// stream, silent past the same threshold, is closed and reopened;
// and every tick refetches the page as the floor under the stream,
// so a deaf stream can delay an update by one tick at most.
//
// The refetch is conditional. The serve tags each page with the
// inputs it folded and embeds the tag in the page (src/serve.ts),
// the clock sends it back as If-None-Match, and unchanged inputs
// answer 304 with no body. A 304 still proves the server answered
// this tick, which is all the floor owes the seal, so the clock
// counts it as a successful poll and does no DOM work. The page in
// full travels only when the fold actually moved, or when the
// serve restarted and every held tag went stale with it.
//
// A page that only needs to know the log moved does not need the
// log. The full events stream carries the fold and every record
// on connect and again on every change, uncompressed, which is
// the right shape for the explorer and a heavy one for a page
// whose own body is small: on 2026-12-20 that envelope was
// 5,040,333 bytes while the decisions it woke were two cards.
// Such a page names eventsPath "/events?shape=signal", gets the
// entry count and nothing else, and answers a moved count with
// the conditional refetch it already owes the poll floor. It
// also names currentEntries and acceptData, because a page that
// renders a derivation the server folded holds no records to
// count or replace.
//
// One derivation, two forms, in the checkpoints-view discipline:
// liveReading below is the typed form, and LIVE_CLOCK_SCRIPT
// carries its mirror together with the machinery (the stream, the
// ping, the watchdog, the poll floor, the foreground refetch, the
// surface stamp reload and the seal) as the one script text both
// pages embed verbatim. test/live-clock.test.ts pins the mirror
// against the typed form on fixtures and drives the machinery
// under a DOM harness.

// The one cadence: the server's ping, the page's watchdog tick and
// its poll floor. George's stated expectation is five seconds.
export const HEARTBEAT_MS = 5000;

// Three missed heartbeats.
export const STALE_AFTER_MS = 3 * HEARTBEAT_MS;

export interface LiveClockInput {
  // The current instant, epoch milliseconds.
  now: number;
  // The last envelope off the stream, a change or a ping.
  lastStreamAt: number | null;
  // When the current stream was opened or last reopened.
  streamOpenedAt: number | null;
  // The last successful refetch of the page (the page load counts:
  // a served page is a fresh read of the log).
  lastPollAt: number | null;
  // A newer page code is waiting for the reader to return to the top.
  surfacePending: boolean;
  heartbeatMs: number;
  staleAfterMs: number;
}

export interface LiveReading {
  state: "live" | "stale";
  // Which channel is carrying the page while it is live.
  mode: "streaming" | "polling" | null;
  lastUpdateAt: number | null;
  silenceMs: number | null;
  // The stream has been silent past the threshold since it last
  // spoke or was last opened: close it and open a fresh one.
  reopenStream: boolean;
  seal: string;
}

export const PENDING_NOTE =
  " · a newer page is available and refreshes when you return to the top";

export function liveReading(input: LiveClockInput): LiveReading {
  const arrivals = [input.lastStreamAt, input.lastPollAt].filter(
    (at): at is number => typeof at === "number",
  );
  const lastUpdateAt = arrivals.length ? Math.max(...arrivals) : null;
  const silenceMs = lastUpdateAt === null ? null : Math.max(0, input.now - lastUpdateAt);
  const live = silenceMs !== null && silenceMs < input.staleAfterMs;
  const streamFresh =
    input.lastStreamAt !== null && input.now - input.lastStreamAt < input.staleAfterMs;
  const streamClocks = [input.lastStreamAt, input.streamOpenedAt].filter(
    (at): at is number => typeof at === "number",
  );
  const streamSince = streamClocks.length ? Math.max(...streamClocks) : null;
  const reopenStream = streamSince === null || input.now - streamSince >= input.staleAfterMs;
  const mode = live ? (streamFresh ? "streaming" : "polling") : null;
  const note = input.surfacePending ? PENDING_NOTE : "";
  let seal: string;
  if (lastUpdateAt === null || silenceMs === null) {
    seal = "stale: no word from the server yet; refetching and reconnecting" + note;
  } else {
    const seconds = Math.floor(silenceMs / 1000);
    const instant = new Date(lastUpdateAt).toISOString();
    seal = live
      ? "live: " + mode + ", last update " + seconds + "s ago (" + instant + ")" + note
      : "stale: no word from the server for " + seconds + "s, last update " + instant +
        "; refetching and reconnecting" + note;
  }
  return { state: live ? "live" : "stale", mode, lastUpdateAt, silenceMs, reopenStream, seal };
}

// The script the live pages embed. A page calls startLiveClock
// with its hooks: currentRecords() returns the records it
// renders and accept(fresh) renders a new set, or, for a page
// rendering a server-folded derivation, currentEntries() returns
// the log count its body names and acceptData(data) renders the
// fresh embedded data of a refetch. atTop() says whether the
// reader sits at the top (the only place a code reload may
// happen), beforeReload() lets the page keep its place across
// the reload, and eventsPath may name the signal shape of the
// stream. Record acceptance is change-only (a fresh set equal in
// length and last version is ignored), and a data page only
// renders when the conditional refetch actually brought a body,
// so an idle page does no DOM work either way.
export const LIVE_CLOCK_SCRIPT = `const LIVE_HEARTBEAT_MS = ${HEARTBEAT_MS};
const LIVE_STALE_AFTER_MS = ${STALE_AFTER_MS};
const LIVE_PENDING_NOTE = ${JSON.stringify(PENDING_NOTE)};
function liveReading(input) {
  const arrivals = [input.lastStreamAt, input.lastPollAt].filter((at) => typeof at === "number");
  const lastUpdateAt = arrivals.length ? Math.max(...arrivals) : null;
  const silenceMs = lastUpdateAt === null ? null : Math.max(0, input.now - lastUpdateAt);
  const live = silenceMs !== null && silenceMs < input.staleAfterMs;
  const streamFresh = input.lastStreamAt !== null && input.now - input.lastStreamAt < input.staleAfterMs;
  const streamClocks = [input.lastStreamAt, input.streamOpenedAt].filter((at) => typeof at === "number");
  const streamSince = streamClocks.length ? Math.max(...streamClocks) : null;
  const reopenStream = streamSince === null || input.now - streamSince >= input.staleAfterMs;
  const mode = live ? (streamFresh ? "streaming" : "polling") : null;
  const note = input.surfacePending ? LIVE_PENDING_NOTE : "";
  let seal;
  if (lastUpdateAt === null || silenceMs === null) {
    seal = "stale: no word from the server yet; refetching and reconnecting" + note;
  } else {
    const seconds = Math.floor(silenceMs / 1000);
    const instant = new Date(lastUpdateAt).toISOString();
    seal = live
      ? "live: " + mode + ", last update " + seconds + "s ago (" + instant + ")" + note
      : "stale: no word from the server for " + seconds + "s, last update " + instant
        + "; refetching and reconnecting" + note;
  }
  return { state: live ? "live" : "stale", mode, lastUpdateAt, silenceMs, reopenStream, seal };
}
function startLiveClock(hooks) {
  const sealEl = document.getElementById("live-line");
  const clock = { lastStreamAt: null, streamOpenedAt: null, lastPollAt: Date.now(), surfacePending: false };
  const tagMeta = document.querySelector ? document.querySelector('meta[name="acta-etag"]') : null;
  let heldTag = tagMeta ? tagMeta.content : null;
  let source = null;
  let fetching = false;
  function readClock() {
    return liveReading({
      now: Date.now(),
      lastStreamAt: clock.lastStreamAt,
      streamOpenedAt: clock.streamOpenedAt,
      lastPollAt: clock.lastPollAt,
      surfacePending: clock.surfacePending,
      heartbeatMs: LIVE_HEARTBEAT_MS,
      staleAfterMs: LIVE_STALE_AFTER_MS,
    });
  }
  function renderSeal() {
    const reading = readClock();
    if (sealEl) sealEl.textContent = reading.seal;
    return reading;
  }
  function noteSurface(freshSurface) {
    const meta = document.querySelector('meta[name="acta-surface"]');
    const ownSurface = meta ? meta.content : null;
    if (freshSurface && ownSurface && freshSurface !== ownSurface) clock.surfacePending = true;
    if (clock.surfacePending && hooks.atTop()) {
      hooks.beforeReload();
      location.reload();
      return true;
    }
    return false;
  }
  function entriesNow() {
    if (typeof hooks.currentEntries === "function") return hooks.currentEntries();
    return hooks.currentRecords().length;
  }
  function offer(fresh) {
    if (!Array.isArray(fresh) || typeof hooks.accept !== "function") return;
    const current = hooks.currentRecords();
    const lastVersion = current.length ? current[current.length - 1].version : 0;
    const freshVersion = fresh.length ? fresh[fresh.length - 1].version : 0;
    if (fresh.length === current.length && freshVersion === lastVersion) return;
    hooks.accept(fresh);
  }
  async function refetch() {
    if (fetching) return;
    fetching = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LIVE_HEARTBEAT_MS);
    try {
      const response = await fetch(location.href, {
        cache: "no-store",
        signal: controller.signal,
        headers: heldTag ? { "if-none-match": heldTag } : {},
      });
      if (response.status === 304) {
        // The server answered and the fold stands still: a good
        // poll with nothing to render.
        clock.lastPollAt = Date.now();
        return;
      }
      if (!response.ok) return;
      const freshTag = response.headers && response.headers.get ? response.headers.get("etag") : null;
      if (freshTag) heldTag = freshTag;
      const doc = new DOMParser().parseFromString(await response.text(), "text/html");
      const dataEl = doc.getElementById("acta-data");
      if (!dataEl) return;
      const freshData = JSON.parse(dataEl.textContent);
      clock.lastPollAt = Date.now();
      const meta = doc.querySelector('meta[name="acta-surface"]');
      if (noteSurface(meta ? meta.content : null)) return;
      if (typeof hooks.acceptData === "function") hooks.acceptData(freshData);
      else offer(freshData.records);
    } catch {
      return;
    } finally {
      clearTimeout(timer);
      fetching = false;
      renderSeal();
    }
  }
  function openStream() {
    if (source) source.close();
    source = null;
    clock.streamOpenedAt = Date.now();
    try {
      source = new EventSource(hooks.eventsPath || "/events");
    } catch {
      return;
    }
    source.onmessage = (event) => {
      let envelope;
      try { envelope = JSON.parse(event.data); } catch { return; }
      clock.lastStreamAt = Date.now();
      if (Array.isArray(envelope.records) && typeof hooks.accept === "function") {
        offer(envelope.records);
      } else if (typeof envelope.entries === "number" && envelope.entries !== entriesNow()) {
        // The signal shape: the stream said the log moved and
        // carried none of it, so the conditional refetch brings
        // this page's own small body, and only that.
        refetch();
      }
      renderSeal();
    };
    source.addEventListener("ping", (event) => {
      clock.lastStreamAt = Date.now();
      let ping = null;
      try { ping = JSON.parse(event.data); } catch { ping = null; }
      if (ping && typeof ping.entries === "number" && ping.entries !== entriesNow()) refetch();
      renderSeal();
    });
  }
  function tick() {
    const reading = renderSeal();
    if (reading.reopenStream) openStream();
    refetch();
  }
  openStream();
  renderSeal();
  setInterval(tick, LIVE_HEARTBEAT_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") tick();
  });
}
`;
