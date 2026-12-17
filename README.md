<p align="center">
  <img src="logo.png" alt="Acta logo: a seal ring enclosing the letter A, crossed by a pulse line" width="220">
</p>

# Acta

**React holds that the interface is a function of the state. Acta holds that coordination is a function of the state, when the components interpret.**

Acta is a framework proposal for multi-agent systems whose components are language models: one store, changed only by named transitions serialized through a single commit point; effects subscribed to the slice of state they read, declared beside the work that needs them, running after the commit, once per state version; timers and failures as transitions like any other; a transition log that replays the state at any point.

In Latin, acta are the things done and recorded. In Portuguese, an ata is the official record of what was decided. Both meanings are the design: nothing happens outside a recorded transition, and the agents act on acts.

## Status

Working framework and design proposal, December 2026. The reference operation coordinates through it daily; the API can still move, and the version says so. Acta claims no new science: it is a proposed interpretation of established results in coordination and state management, restated as a discipline for teams of language-model agents. The full design, its open questions and its build order live in [PROPOSAL.md](PROPOSAL.md). Acta is being developed in the open from a running reference operation: a one-person software company whose agent team coordinates through shared state files today, and whose field laws Acta generalizes.

Documentation lives at [acta.works](https://acta.works).

## Where it comes from

The essay that produced Acta: **The state is the body**, by George Véras Valentim.

- [English](https://georgeveras.com/the-state-is-the-body.html)
- [Português](https://georgeveras.com/the-state-is-the-body-pt.html)
- [Français](https://georgeveras.com/the-state-is-the-body-fr.html)
- The essay's living document, with its failure cases: [the-state-is-the-body](https://github.com/george-veras/the-state-is-the-body)

## Install

```
npm install @george-veras/acta
```

Acta's surface is an MCP server over stdio: transitions are its tools, slices are its
resources, and one server process serves one seat. Point an MCP client at it (Claude
Code shown; any MCP client works):

```
claude mcp add acta -- npx -y @george-veras/acta serve --config <your-config.js> --log <state.jsonl> --seat <seat>
```

A runnable starter configuration ships in the package at `dist/examples/sketch.js`
(the SPEC sketch: a queue, a pulse, three seats), so a first session needs no
configuration of your own. A configuration is a plain module exporting a `defineActa`
result; [SPEC.md](SPEC.md) is the contract.

Acta also ships the reading surfaces the reference operation runs on. `acta inspect <log.jsonl>` folds a log into sessions, deposits and deadlines; `acta explore <log.jsonl> --serve` serves the state over HTTP as a live page that updates itself, with the Agora board for decisions, waits and checkpoints; `acta backlog <log.jsonl>` reports the deposits still waiting for a verification entry. The log is the only input: every reading is a pure fold of the recorded transitions.

## Contributing

Corrections, counterexamples and design criticism are the contribution this project needs most at this stage. See [CONTRIBUTING.md](CONTRIBUTING.md). The Discussions tab is the common place for the design debate; Issues are for named defects in the proposal, each with its receipt.

## License

MIT for code and text alike, so the design can travel. See [LICENSE](LICENSE).
