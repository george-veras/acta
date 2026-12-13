# Acta MCP Server: Build Specification

Status: build specification, December 2026. Companion to [PROPOSAL.md](PROPOSAL.md), which carries the design and its reasons. This document carries the construction: what the server is, piece by piece, and the order it is built in.

## Purpose

Acta's installable form is an MCP server. Any agent that speaks MCP (Claude Code, Claude, other vendors' agents) connects to it and coordinates with the rest of its team through one store, changed only by named transitions, with effects subscribed to slices of state. The server enforces the discipline, so the discipline no longer depends on the virtue of the operators.

Thesis, unchanged: coordination is a function of the state, when the components interpret.

## Architecture

One server process owns the store. State is divided into named slices. Every write is a transition: a named, validated operation applied through a single commit queue, appended to an append-only log, and assigned the next state version. After each commit, the effects subscribed to the changed slices run, once per version. There is no other write path.

### The store

- Slices are declared in configuration: a name, a JSON schema for its content, and its initial value.
- The store is a single file (JSONL log plus snapshot) in v0; SQLite is the named successor when a real workload asks for it. One writer: the server process. The single commit point is literal, not a metaphor.

### Transitions

- A transition is declared with: a name, the slice it writes, an input schema, the seats allowed to call it, and an optional guard (a precondition over the current slice value).
- Through MCP, each transition is exposed as a tool. Calling the tool proposes the transition: the server validates the seat, the schema and the guard, then serializes it through the commit queue. A rejected call returns the reason as data, never a silent failure.
- Every committed transition is a log record: `{ seq, version, at, seat, transition, slice, payload, baseVersion }`.

### Reads

- Slices are exposed as MCP resources (`acta://state/<slice>`), each read stamped with the state version it reflects. An agent never asks another agent how things are; it reads the slice.

### Effects

- An effect is declared server-side, in the server's configuration code, not over MCP: the slice it reads, the work it depends on (named beside the work, per the proposal), and its handler.
- Execution semantics: after commit, once per state version, over at-least-once delivery, with the idempotency key `(effect, version)`. An effect's output is itself a transition, called through the same commit path. An effect's failure is a transition too: the failure enters the state, where other effects and seats can see it.
- Effects run in the server process in v0 (handlers are local modules). Remote effects are an open question in PROPOSAL.md, not a v0 feature.

### Deadlines

- A transition may carry a deadline registration: at commit time, the server records a deadline (an instant and the transition to write if it passes unfulfilled). When the instant passes, the server itself commits the expiry transition. An absence becomes a fact in the state, with its own transition, never a silence that a poller must interpret.

### Seats

- A seat is a named caller identity with a manifest: the transitions it may emit and the slices it may read. Each seat authenticates with its own token; the server refuses calls outside the manifest.
- A human is a seat like any other, with one declared difference: a human seat's work has no bounded execution time, so work waiting on a human is a state with its own deadline, never an invisible wait.

### The log and replay

- The log is append-only. A CLI (`acta replay`) folds the log from any snapshot and prints the state at any version, for audit and for debugging a team after the fact.
- `acta inspect` prints the current version, the slices, the registered transitions, effects and seats, and the last N log records.

## Configuration shape (code-first, TypeScript)

```ts
import { defineActa } from "@acta/server";

export default defineActa({
  slices: {
    queue: { schema: QueueState, initial: { fronts: [] } },
    pulse: { schema: PulseState, initial: {} },
  },
  transitions: {
    deposit: { slice: "queue", seats: ["builder"], input: DepositInput },
    land:    { slice: "queue", seats: ["coordinator"], input: LandInput },
    stop:    { slice: "pulse", seats: ["watcher", "coordinator"], input: StopInput },
  },
  effects: [
    { reads: "queue", after: ["deposit"], run: verifyDeposit },
  ],
  seats: {
    builder:     { token: env("ACTA_SEAT_BUILDER") },
    coordinator: { token: env("ACTA_SEAT_COORDINATOR") },
    watcher:     { token: env("ACTA_SEAT_WATCHER") },
  },
});
```

The names in this sketch are the reference operation's own vocabulary, as an example. A team's domain names its own transitions; Acta supplies the mechanics.

## Transports

- v0: stdio, the transport every MCP client already speaks.
- Second: streamable HTTP, for teams whose agents run in different processes and machines. The commit point stays one server either way.

## Build order

- **S1, core:** store, commit queue, transition registry, log, replay and inspect CLI. Acceptance: the configuration sketch above runs; two scripted callers commit transitions concurrently and the log shows them serialized, each with its version; replay reproduces the state at any version.
- **S2, MCP surface:** transitions as tools, slices as resources, over stdio. Acceptance: Claude Code connects, reads a slice with its version stamp, calls a transition, and a second client sees the new version on its next read.
- **S3, effects:** subscriptions by slice, once per version with idempotency keys, effect output and effect failure as transitions. Acceptance: the deposit example: a deposit transition fires the verification effect exactly once per version, and a forced effect failure appears in the state as a failure transition.
- **S4, seats and deadlines:** manifests enforced, deadline registration and expiry transitions. Acceptance: a call outside a seat's manifest is refused with the reason; a deadline passing without its deposit writes the expiry transition by itself.
- **S5, first real user:** the Mandato reference operation's launcher hook writes its deposit through the server, and the verification effect replaces the clock-scheduled watchdog for that deposit. Acceptance: a live build session's deposit is verified in minutes from the event, with the deadline transition standing as the only clock in the path.
- **S6, public demo and v0.1:** a five-minute demo, two agents and one shared bug, the scenario the field keeps describing without a mechanism; npm publication as v0.1 with the demo in the README.

## Non-goals for v0

- No multi-writer distribution. One commit point is the thesis, not a limitation to apologize for.
- No user interface. The state is the interface; clients already render resources.
- No exactly-once guarantee across a server crash mid-effect beyond the idempotency key discipline: at-least-once delivery, once-per-version effect bookkeeping, and failures written back as state.
- No remote effect handlers, no plugin marketplace, no hosted service.

## Carried open questions

From PROPOSAL.md, unchanged: effect ordering when several effects read the same slice; slice granularity guidance; exactly-once across mid-effect crashes; how a human seat's silence deadline is set without becoming a nagging machine. The build answers them in the order real use raises them, and each answer lands here as an amendment with its case.

- **Verification capacity (2026-12-13): the backlog becomes a reading, and the shared unit stays open.** This case came from outside the build, from a December 2026 exchange about what coordinating agents really costs (the participants are credited in the landing commit's Origin lines). One position measured selective routing by tokens transmitted and missed that total consumption rose. The fleet Acta comes from had learned that the binding constraint is verification capacity rather than token price: past a certain volume, each added agent grew the queue of unchecked work instead of the output. Someone running a three-agent workforce asked whether independent review is enough on its own, since her reviewer had once audited an outdated repository. A security audit in the same thread kept findings quarantined as unverified until a different agent verified them. Acta already had those mechanics. A deposit moves nothing until a verdict from another seat lands, and the verdict is an effect of the deposit, never a timer. What nothing read was the queue between the two. `acta backlog <log>` (src/backlog.ts) reads it as a pure fold of the log alone, the same kind of reading as the Corpus inspector: no write path, no transition, no core change. A `deposit` enters the queue under its session, and the first `verified` or `verificationFailed` for that session drains it, because the queue measures work no verifier has read yet, and a failed verdict was read. The fold reports the deposits still waiting, the current depth, the peak depth across the history with the record that first reached it, and the age of the oldest waiting deposit, at the current version or at any version with `--to`. Ages run to the wall clock when the whole log is read and to the last folded record's instant under `--to`, so a reading of the past is reproducible. The measure stops at showing the queue. Throttling producers, alerting, or adding verifiers when the depth climbs remain the operator's transitions, as with every other reading. Two limits are deliberate. Coordinator work records (`workDeposited`) have no verification entry in any configuration today, so the fold leaves them out instead of counting them as unverified forever; whether that work should be verified is a separate question. And the amendment does not settle the other problem the same exchange raised, which is that agent work has no shared unit. A turn is not the same object across models and harnesses, so the depth and the age here count deposits and elapsed time and say nothing about effort, and one fleet's backlog still cannot be compared with another's on a common denominator. No commit of ours settles that alone, and it stays open here.

## Construction notes (amendments from the build)

- **S1 (2026-12-05): the transition's reducer is named `apply`.** The configuration sketch above declares a transition's name, slice, seats and input schema, but does not say who computes the slice's next value. The build names that piece: every transition declaration carries `apply(current, payload)`, a pure function returning the next slice value. The commit path validates the result against the slice schema before committing; an invalid result is a refusal, returned as data. There is still no other write path.
- **S3 (2026-12-05): the effect declaration, completed.** An effect declares `name` (its idempotency identity), `reads` (the slice it subscribes to), optional `after` (only these transitions trigger it), `seat` (the seat its emitted transitions are proposed as), optional `failureTransition`, and `run`. Bookkeeping for the (effect, version) keys persists beside the log (`<log>.effects.json`), so a restart never re-runs a completed pair, and versions committed before a crash, or before the effect existed, are caught up at boot: at-least-once, made safe by the keys. A failure is committed through the declared `failureTransition` with payload `{ effect, version, error }`; if even that commit is refused, the bookkeeping entry is the failure's record. One guard the sketch did not anticipate: an unbroken cascade of effects retriggering each other is capped at 64 runs, and anything past the cap is recorded as failed with the cap as its reason, never silently dropped.
- **S4 (2026-12-05): seat manifests, tokens, and the deadline registry.** A seat declaration may now carry a `token` and a `manifest` (the transitions that seat may ever emit). A proposal as a tokened seat must present the token (the MCP server presents `ACTA_SEAT_TOKEN`), and a proposal outside the manifest is refused with the reason, even where the transition itself would allow the seat; `defineActa` rejects a manifest that promises a transition which does not allow the seat. A deadline is registered at runtime against the current version: it names the awaited transition, an optional `matchPayload` subset the awaited record's payload must carry (one front's deposit does not satisfy another front's deadline), the expiry transition and the seat that emits it. Satisfaction is derived from the log, so it survives restarts with no bookkeeping to trust; the registry itself persists beside the log (`<log>.deadlines.json`). The server's one clock act is explicit: `checkDeadlines()`, called by the embedder on its own cadence, writes each due, unsatisfied deadline's expiry through the commit queue, exactly once; a refused expiry stays open and is retried at the next check, in the open.
- **S5 preparation (2026-12-05): the hook point is a client, not a new write path.** The first real user is a program that is not a conversation: a launcher wrapper whose exit path must leave its deposit in the state and exit. The build gives it a one-shot client of the existing MCP surface (`acta call`, library form `ActaClient`): it spawns the server for its seat, proposes one transition, and exits with the outcome (0 committed, 1 refused with the reason as data, 2 when an awaited verdict did not land in the caller's own timeout). Waiting for the verification effect's verdict is shaped like the state, not like a clock: `awaitTransition` watches the log for the named transition, so the caller's timeout bounds only its patience; a verdict that lands late is still in the log, and a verdict lost to a crash is re-run at the next boot by S3 catch-up. The reference configuration (`examples/launcher.ts`) models the whole flow in one config: the deposit (seat `launcher`, narrowed by its manifest), the verification effect writing `verified` or `verificationFailed` (seat `verifier`), and the `depositMissed` expiry transition (seat `watcher`) for the deadline half, whose registration at launch remains the embedder's act. What S5 still owes is the wiring on the user's side: the real launcher calling `acta call` in its exit path. The embedder's deadline acts have CLI forms for the same reason (`acta deadline`, `acta check-deadlines`): a launcher script registers the deposit deadline in the launch act itself, and any existing cadence can call the check, so the absence of a deposit also becomes a transition without a new daemon.
- **Concurrent writers (2026-12-09): the single commit point is enforced at the file, not assumed of the deployment.** The v0 text above says one server process owns the store, but the S5 wiring put several short-lived processes on one log in real use (the launcher's `acta call`, the deadline check's cadence, an MCP server), and each booted its own instance from a file snapshot, kept its version and seq counters in memory, and compared baseVersion only against that memory. An installation audit proved the consequence by simulation: six concurrent deposits produced duplicate versions and seqs, every client exited with a verified verdict, and replay, which skips records whose version does not advance, silently dropped deposits from the folded state; the effects book, rewritten whole from each boot snapshot, kept only the last writer's keys. The build's answer keeps the log as the one source of truth and makes the commit point literal across processes: a lock file beside the log is held across each short synchronous critical section (the boot read, one commit, one sidecar persist, never across an await), and inside the commit lock the committing instance first folds any tail other writers appended since it last looked, so baseVersion, guards, and the assigned version and seq are all read from the true tail; a baseVersion another writer has moved past is refused as data, as Acta refusals already work. The sidecar books (effects, deadlines) merge with the on-disk book under the same lock before persisting, and every whole-file write is atomic (temp file plus rename), so no key one process recorded is dropped by another's rewrite and no reader meets a book half written. The regression test (`test/concurrency.test.ts`) races six processes depositing against one seeded log behind a barrier and requires unique monotonic seqs and versions, every deposit present in the fold, and one done effect key per deposit record.
- **Coordinator landings (2026-12-09): a landing is a fact beside the deposit, never a verdict in its place.** The Mandato installation audit found the gap in the operation's own log: the log records session deposits, not landings, so when the coordinator verifies and merges a pull request by hand, nothing can be written, and the front reads not-deposited forever although its work landed (item21, whose PR merged while the log showed no deposit, is the standing case). The answer is a second flow in the embedder's configuration, not a core change: a `landings` slice of its own (a hand landing has no report and no deposit head, so it cannot enter the sessions slice without corrupting the schema the verdict derivation reads), a `landed` transition whose payload is the front, the pull request and the merge commit, and a `coordinator` seat whose manifest holds only that transition. A guard refuses a second landing for the same front, returned as data; a correction is a new act in the open, never a silent overwrite. No effect subscribes to `landed`, by construction: the verification effect subscribes after `deposit` and reads the sessions slice, so a landing never draws a verdict; it is an attested fact, externally checkable on GitHub, not a claim awaiting verification. The reading surfaces reconcile the two facts instead of conflating them: the inspector's fold attaches the landing to the front's card, beside the deposit and verdict lines, so the card reads not-deposited in the deposit column (the truth) with the landing and its merge commit next to it, in the page and in the JSON form alike; the explorer's subject rule learns the `front` field, in the TypeScript fold and in the page's inline fold alike, so a landing accumulates under its front's name. The one-shot client writes a landing unchanged (`acta call --seat coordinator --transition landed`, no `--await`: no verdict follows a landing, and awaiting one would reintroduce the category error).
- **Waits (2026-12-11): apply receives the record's own stamp.** The operation's waits (external gates and human bottlenecks) moved from a side file into the log as `waitDeclared` and `waitResolved` (examples/waits.ts), and a wait's age basis, when the facts carry no `since`, is the instant its declaration committed. A pure `apply(current, payload)` cannot see that instant, so apply gains a third argument, `meta` = { seq, version, at, seat }: the stamp of the record being folded. The commit path fixes the stamp before apply runs and writes the record with exactly that stamp; replay and the refresh from disk hand apply the stamp read back from the record. Apply stays pure over the log: the same record folds to the same slice at commit time and on every replay. An apply that ignores the third argument is unchanged.
- **Decisions (2026-12-12): the decision cycle completes the attention queue pattern.** Decisions were the last class of the operation with two truth surfaces: the owner answers in the panel, and a decision's state (mounted, answered, executed) lived in the panel's store, in the coordinator's double reads and in prose. The state moves into the log as four transitions of the `coordinator` seat (examples/decisions.ts): `decisionDeclared` when the decision is mounted, `decisionAnswered` from the proven panel read, `decisionExecuted` when the execution act lands, and `decisionDischarged` when a decision dies unexecuted, with its reason standing. This is the pattern the attention queue names, where a human is a seat: a decision is an item declared to the owner seat, the owner's answer is that seat's deposit, and its execution is the closing transition, so the human's answer lives in the same state as every other component's work. The panel stays the answering surface and the log becomes the state surface; nothing about how the owner answers changes. One distinction is pinned by a test: an answered decision folds two instants and keeps them apart, the panel's `answeredAt` (when the owner answered, copied exactly from the panel) and `answeredRecordedAt` (the stamp of the record that wrote it, always later). No core change was needed, because the record stamp the waits introduced already carries every recorded instant. The reading surfaces learn the class the way the waits taught them: the explorer's subject rule learns the `decision` field in all three of its mirrors, and the Agora page gains a Decisions section above the Waits, with the open decisions and their age basis and the answered ones with the chosen option and its panel instant.
- **S6 (2026-12-05): the public demo is a story the log proves.** The npm half of S6 shipped first (v0.1.0 published by hand from the owner's terminal, then trusted publishing from CI, exercised by v0.1.1). The demo half is `examples/two-agents.ts`: two builder seats reach for the same bug in the same tick; the commit queue serializes the claims and the losing claim returns as a refusal with its reason; the loser takes the next bug; a subscribed effect verifies each fix deposit and rejects, in the open, the one whose patch names a different head than the deposit claimed, before a corrected deposit lands. It runs in about a second and prints the full log as its receipt; nothing in the narration is claimed that the log does not show. The same build fixed a drift the preparation exposed: the MCP server's `serverInfo` reported a hardcoded version a full release behind the package; it now reads the version from the shipped `package.json`.
