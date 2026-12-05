# Acta: transitions and effects over one store

Acta is the name George Véras Valentim gave this framework on 2026-12-04. In Latin, acta are the things done and recorded; in Portuguese, an ata is the official record of what was decided. Both meanings are the design: nothing happens outside a recorded transition, and the agents act on acts.

Its thesis, stated against the one it descends from: React holds that the interface is a function of the state. Acta holds that coordination is a function of the state, when the components interpret.

Status: design proposal, 2026-12-04. Not built yet. This document records the framework shape that the essay's laws point to, so the design can be criticized before it is code. The first build piece is named at the end. Everything claimed as running today is listed under "What exists today"; everything else is proposal.

## The problem this solves

In the operation described in the essay, verification of a build session's deposit was scheduled by a clock estimate: expected duration plus margin. A session that finished early left its deposit unverified until the timer fired; a session that ran long was checked mid-flight. The coordinator ended up verifying one deposit by hand before the scheduled watchdog's verdict arrived. The cost was latency, not correctness, but the shape is wrong: the system was polling and guessing at an event it could have been told about. The deposit is an event. Obligations should arrive by construction, and a clock is not construction.

React solved the analogous problem long ago: an effect does not run because time passed; it runs because a dependency changed. This proposal takes that sentence literally as the architecture for an agent team's coordination runtime.

## The design

**One store, one commit point.** Shared state lives in one store. The only way anything changes it is a named transition, and transitions are serialized through a single commit path, so two transitions never interleave halfway. Every other actor reads; nobody keeps a private copy of a shared fact (Law 1).

**Effects subscribed by slice.** An effect is a unit of work registered against the slice of state it reads: its dependency declaration. When a committed transition changes that slice, the effect is scheduled. Effects are declared beside the work that needs them, not in a separate scheduler configuration: a launch is born with its verifier and its deadline declared, the way a component is born with its effects. Nothing exists without its reactions declared, because the format does not allow it.

**Execution semantics.** An effect runs after the commit, never during it. It runs once per state version: the idempotency key is the pair (effect, version), over an at-least-once delivery underneath, so a crash and retry cannot double-apply it. An effect's output is another transition, never a side channel, so effects chain through the store where everyone can see them. An effect's failure is also a transition: the failure becomes state that other effects, and humans, can read and react to. The safety stop in the reference operation already works exactly like this: an effect whose output is a stop state that every other actor honors.

**Timers are writers, not a channel.** A deadline is a component whose only job is to write a "deadline reached" transition when its time comes. A missing deposit at its deadline is therefore not an exception path; it is an ordinary transition that the verification effect reacts to, and the absence itself is the finding. Clocks travel the same road as everything else.

**Replay.** Because every change is a recorded transition, the log rebuilds the store at any point. A broken effect can be fixed and re-run against history for audit. A disputed present can be settled by replaying to the version in question.

**Rigidity at the boundary.** The store's schema is typed, with closed vocabularies for the fields effects key on. This is the essay's master law applied to the runtime: the subscribers interpret, so the state they subscribe to must be the least interpretable thing in the system. Judgment lives in the effects and in the human seats; the store carries facts in rigid form.

## What exists today

The reference operation (one human, an agent team, a real product) runs a file-based ancestor of this design: a single pulse file as the store, append-only records as the log, transitions written by hand under strict serializer discipline, one true effect with state output (the safety stop), and deadlines carried in prose. Verification triggers are the known gap: a polling stand-in (passes that read the evidence on a cadence) covers the role the hook should play, and its latency is charged to the stand-in, by name, in the operation's own doctrine.

## Build order

1. **The hook.** The launch wrapper for a build session writes the deposit transition in its own exit path, the moment the session process ends. It is the only actor that knows that instant exactly. Verification subscribes to that transition and runs in minutes.
2. **The subscription registry.** One table naming, per effect, the slice it reads and the work it runs, replacing the current state of affairs, where who reacts to what is scattered across job bodies.
3. **The commit path as code.** Writers stop editing the store by hand; transitions go through a commit function that validates the schema, serializes, and appends to the log.

Each step keeps the operation running; none of them is a rewrite.

## Open questions

- Ordering: when two effects subscribe to overlapping slices, is declaration order enough, or do effects need explicit priorities?
- Granularity: how fine should slices be before the subscription table becomes its own source of drift?
- Human seats: some effects are people. A coordinator who must rule is an effect whose execution time is unbounded; the runtime must treat a human's silence as a state too, with its own deadline transition, or the human becomes the invisible polling loop.
- Exactly-once across crashes mid-effect: the idempotency key covers re-runs, but an effect that wrote half its transition before dying needs the commit path to make transitions atomic, which is a real constraint on step 3.

## Relation to prior art

The store and its specialists descend from blackboard architectures (Hearsay-II and its modern LLM revivals). The transition log is event sourcing, which recent agent architectures are adopting under names like log-centric design. The single-agent loop as a stateless reducer is Factor 12 of the 12-factor agents collection. Reactive subscription itself is decades old in functional reactive programming. What this proposal adds, as far as its author can find, is the assembly as one discipline for multi-agent operations whose components interpret: subscriptions with declared dependencies, once-per-version effect semantics, timers and failures as transitions, and rigidity of the shared schema as a stated law rather than a habit.

Corrections and counterexamples are welcome in Issues and Discussions.
