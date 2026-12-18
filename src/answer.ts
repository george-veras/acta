import type { ActaConfig } from "./config.ts";
import { Acta } from "./store.ts";
import { Log } from "./log.ts";
import { decisionsBlockHtml, standingDecisions } from "./decisions-view.ts";
import type { WriteResult, WriteRoute } from "./serve.ts";

// The decision answering endpoint: POST /agora/answer on the
// loopback explore serve, mounted only when that serve is started
// with --config (src/cli.ts). It is the site's one write path, and
// its whole authority is one transition: decisionAnswered, written
// through the core (an in-process Acta over the served log, the
// same commit path the CLI's call form drives) under the
// coordinator seat. It writes nothing else and never appends to the
// log file by hand: the log is written by the core or not at all.
//
// The request body is JSON, {decision, option}, and nothing more;
// the answer instant is the server's, an ISO instant as the panel's
// answerdecision stamped it. The handler resolves the decision from
// the core's own fold of the served log and refuses by name before
// writing: an unknown slug (unknown-decision), a decision already
// answered (already-answered) or closed (already-executed,
// already-discharged), an option outside the declared set
// (option-outside-set). The decisions slice's guards (PR 21) stand
// behind it untouched: a refusal the core returns, a race between
// two answers say, comes back as core-refused with the core's own
// reason. On a commit the response carries the Decisions section
// rendered from the log re-read AFTER the write, so the page shows
// the answered state from the log, not a client-side claim. Once
// answered here, a decision is answered: the log's discipline, not
// the panel's re-answer.
//
// The label: the panel saved the chosen option's label beside its
// id. A config whose decisions slice requires answer evidence
// (where the owner answered, the instant, and the words) gets it
// from here, because this endpoint is the witness: the source is
// this page, the instant is the server's stamp, and the words are
// the declared label of the option the owner tapped. A config that
// does not declare an evidence property keeps the older shape,
// since its slice refuses any other property; there the label
// stands in the declaration's options, where the fold already
// carries it, and the response names it either way. The requirement
// names evidence, never a surface: the same transition accepts a
// chat message cited by the coordinator and a tap witnessed here.
//
// The local-only discipline, named plainly. The serve binds
// 127.0.0.1 and nothing here changes the bind. The serve's
// same-origin rule (src/serve.ts) refuses a request whose Origin or
// Referer names another origin, so a web page elsewhere cannot
// drive this endpoint through George's browser. The abuse case it
// does not close: any process running as George's user on this
// machine can POST an answer here, exactly as it could write the
// log through the CLI's call form under the same seat. That is the
// trust boundary the panel's owner actions already stand on (the
// panel store is writable by the local runtime; its owner actions
// are gated by the app session, not by a network boundary). This
// endpoint invents no token, no credential and no new exposure: it
// adds a write path inside a boundary that already trusts the local
// user completely, and nothing outside it.

export const ANSWER_PATH = "/agora/answer";
export const ANSWER_SEAT = "coordinator";
export const ANSWER_TRANSITION = "decisionAnswered";

interface FoldedOption {
  id: string;
  label: string;
}

interface FoldedDecisions {
  open: { decision: string; options: FoldedOption[] }[];
  answered: { decision: string; option: string; answeredAt: string }[];
  closed: { decision: string; outcome: string }[];
}

// Why a config cannot carry the endpoint, or null when it can: the
// decisions slice, its decisionAnswered transition open to the
// coordinator seat, and that seat standing without a token (the
// endpoint carries none, by design).
export function answerUnfitness(config: ActaConfig): string | null {
  if (!config.slices.decisions) return "the config carries no decisions slice";
  const decl = config.transitions[ANSWER_TRANSITION];
  if (!decl || decl.slice !== "decisions") {
    return `the config declares no ${ANSWER_TRANSITION} transition on the decisions slice`;
  }
  if (!decl.seats.includes(ANSWER_SEAT)) return `the ${ANSWER_SEAT} seat may not emit ${ANSWER_TRANSITION}`;
  const seat = config.seats[ANSWER_SEAT];
  if (!seat) return `the config has no ${ANSWER_SEAT} seat`;
  if (seat.manifest && !seat.manifest.transitions.includes(ANSWER_TRANSITION)) {
    return `the ${ANSWER_SEAT} seat's manifest does not include ${ANSWER_TRANSITION}`;
  }
  if (seat.token !== undefined) {
    return `the ${ANSWER_SEAT} seat requires a token, and this endpoint carries none by design`;
  }
  return null;
}

function refusal(status: number, name: string, reason: string): WriteResult {
  return { status, body: { ok: false, refusal: name, reason } };
}

function askedOf(body: unknown): { decision: string; option: string } | string {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return "the body must be a JSON object carrying decision and option";
  }
  const extra = Object.keys(body).filter((key) => key !== "decision" && key !== "option");
  if (extra.length) return `the body carries decision and option only, not ${extra.join(", ")}`;
  const { decision, option } = body as Record<string, unknown>;
  if (typeof decision !== "string" || !decision) return "the body names no decision";
  if (typeof option !== "string" || !option) return "the body names no option";
  return { decision, option };
}

export function answerRoute(config: ActaConfig, options: { now?: () => Date } = {}): WriteRoute {
  const now = options.now ?? (() => new Date());
  return async (logPath, body) => {
    const asked = askedOf(body);
    if (typeof asked === "string") return refusal(400, "bad-body", asked);
    const { decision, option } = asked;
    const acta = new Acta(config, { logPath });
    const before = acta.read("decisions").value as FoldedDecisions;
    const open = before.open.find((d) => d.decision === decision);
    if (!open) {
      const answered = before.answered.find((d) => d.decision === decision);
      if (answered) {
        return refusal(
          409,
          "already-answered",
          `decision "${decision}" is already answered: option "${answered.option}" at ${answered.answeredAt}`,
        );
      }
      const closed = [...before.closed].reverse().find((d) => d.decision === decision);
      if (closed) {
        const outcome = closed.outcome === "executed" || closed.outcome === "discharged" ? closed.outcome : "closed";
        return refusal(409, `already-${outcome}`, `decision "${decision}" is already closed: ${closed.outcome}`);
      }
      return refusal(404, "unknown-decision", `no such decision: "${decision}" was never declared in this log`);
    }
    const chosen = open.options.find((o) => o.id === option);
    if (!chosen) {
      return refusal(
        422,
        "option-outside-set",
        `decision "${decision}" has no option "${option}" (options: ${open.options.map((o) => o.id).join(", ")})`,
      );
    }
    const answeredAt = now().toISOString();
    const input = config.transitions[ANSWER_TRANSITION].input as {
      properties?: Record<string, unknown>;
    };
    const result = await acta.propose(ANSWER_SEAT, ANSWER_TRANSITION, {
      decision,
      option,
      answeredAt,
      ...(input.properties?.evidence
        ? { evidence: { source: "Agora page (POST /agora/answer)", at: answeredAt, words: chosen.label } }
        : {}),
    });
    await acta.settle();
    if (!result.ok) return refusal(409, "core-refused", result.reason);
    // The proof the write happened: the log re-read and re-folded.
    const after = new Acta(config, { logPath }).read("decisions").value as FoldedDecisions;
    const standing = after.answered.find((d) => d.decision === decision && d.answeredAt === answeredAt);
    if (!standing) {
      return refusal(500, "fold-disagrees", `the write committed at version ${result.version} but the fold does not read "${decision}" answered`);
    }
    const records = new Log(logPath).readAll();
    return {
      status: 200,
      body: {
        ok: true,
        decision,
        option: standing.option,
        label: chosen.label,
        answeredAt: standing.answeredAt,
        version: result.version,
        seq: result.record.seq,
        entries: records.length,
        html: decisionsBlockHtml(standingDecisions(records), ANSWER_PATH),
      },
    };
  };
}
