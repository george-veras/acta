# Contributing to Acta

Acta is a design before it is code, and the contributions it needs first are intellectual: corrections, counterexamples, prior art the proposal missed, and failure cases from other people's running systems.

## Ground rules

1. **Every law carries its incident.** A proposed principle must name the real failure that pays for it, the way the essay's laws do. Principles without receipts are welcome in Discussions as hypotheses, labeled as such.
2. **Prior art is a gift, not an attack.** If a piece of Acta exists somewhere under another name, say where. The proposal already credits blackboard architectures, event sourcing, the 12-factor reducer and functional reactive programming; extending that list strengthens it.
3. **Counterexamples beat opinions.** A running system that violates a law and survives is worth more than agreement.
4. **One claim per issue.** Name the section of PROPOSAL.md you are answering, quote the sentence, and give the evidence.

## Channels

- **Discussions** for open design debate, hypotheses and questions.
- **Issues** for named defects in the proposal: a contradiction, a missing case, a claim the receipts do not support.
- **Pull requests** for amendments to the documents, new cases, and, when the build starts, code. Keep each PR to one idea, with the reason in the body.

## When code starts

The build order is in PROPOSAL.md: the launcher hook first, then the subscription registry, then the commit path as code. Code contributions will follow the same rule as the documents: a change lands with the case that justifies it.
