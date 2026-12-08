import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { Acta, Log, defineActa, type EffectContext } from "../src/index.ts";

// The public demo: two agents, one shared bug.
//
// Two builder agents work from the same bug list. Both reach for
// bug-1 at the same moment. In a chat-coordinated operation this is
// where the duplicate work happens: each agent believes the bug is
// theirs, and the collision surfaces hours later, if ever. Here the
// claim is a transition against one store: the commit queue
// serializes the two claims, one wins, and the other comes back as
// a refusal with the reason, as data, in the same instant. The
// loser takes the next bug instead. Fixes are deposits too, and a
// verification effect, subscribed to the fix deposit, checks the
// patch the deposit names and writes its verdict as a transition:
// when agent B's first fix names the wrong head, the effect rejects
// it in the open, and B deposits a corrected fix.
//
// Run it:  node examples/two-agents.ts
// The log printed at the end is the whole receipt: every claim,
// refusal, deposit and verdict, in commit order, seat-stamped.

const BugsState = {
  type: "object",
  required: ["bugs"],
  additionalProperties: false,
  properties: {
    bugs: {
      type: "array",
      items: {
        type: "object",
        required: ["id", "title", "status"],
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          status: { type: "string", enum: ["open", "claimed", "fixed"] },
          claimedBy: { type: "string" },
          fixHead: { type: "string" },
        },
      },
    },
  },
};

const AlertsState = {
  type: "object",
  required: ["failures"],
  additionalProperties: false,
  properties: {
    failures: {
      type: "array",
      items: {
        type: "object",
        required: ["effect", "version", "error"],
        properties: {
          effect: { type: "string" },
          version: { type: "integer" },
          error: { type: "string" },
        },
      },
    },
  },
};

interface Bug {
  id: string;
  title: string;
  status: string;
  claimedBy?: string;
  fixHead?: string;
}

interface Bugs {
  bugs: Bug[];
}

function findBug(slice: unknown, id: string): Bug | undefined {
  return (slice as Bugs).bugs.find((b) => b.id === id);
}

function mapBug(slice: unknown, id: string, patch: Partial<Bug>): Bugs {
  const bugs = slice as Bugs;
  return { bugs: bugs.bugs.map((b) => (b.id === id ? { ...b, ...patch } : b)) };
}

async function verifyFix(ctx: EffectContext): Promise<void> {
  const payload = ctx.record.payload as { bug: string; patch: string; head: string };
  let outcome: { ok: boolean; reason?: string };
  if (!existsSync(payload.patch)) {
    outcome = await ctx.emit("fixRejected", {
      bug: payload.bug,
      error: `patch not found: ${payload.patch}`,
    });
  } else {
    const text = readFileSync(payload.patch, "utf8");
    const headLine = text.split("\n").find((line) => line.startsWith("head:"));
    const found = headLine ? headLine.slice("head:".length).trim() : undefined;
    if (found === payload.head) {
      outcome = await ctx.emit("verified", { bug: payload.bug });
    } else {
      outcome = await ctx.emit("fixRejected", {
        bug: payload.bug,
        error: `patch head "${found ?? "none"}" does not match the deposit head "${payload.head}"`,
      });
    }
  }
  if (!outcome.ok) {
    throw new Error(`verdict for bug "${payload.bug}" refused: ${outcome.reason ?? "unknown"}`);
  }
}

const config = defineActa({
  slices: {
    bugs: {
      schema: BugsState,
      initial: {
        bugs: [
          { id: "bug-1", title: "Checkout totals drift by one cent", status: "open" },
          { id: "bug-2", title: "Session cookie not set on redirect", status: "open" },
        ],
      },
    },
    alerts: { schema: AlertsState, initial: { failures: [] } },
  },
  transitions: {
    claim: {
      slice: "bugs",
      seats: ["agent-a", "agent-b"],
      input: {
        type: "object",
        required: ["bug", "by"],
        additionalProperties: false,
        properties: { bug: { type: "string", minLength: 1 }, by: { type: "string", minLength: 1 } },
      },
      guard: (slice, payload) => {
        const { bug } = payload as { bug: string };
        const found = findBug(slice, bug);
        if (!found) return `bug "${bug}" does not exist`;
        if (found.status !== "open") return `bug "${bug}" is already ${found.status}`;
        return true;
      },
      apply: (slice, payload) => {
        const { bug, by } = payload as { bug: string; by: string };
        return mapBug(slice, bug, { status: "claimed", claimedBy: by });
      },
    },
    depositFix: {
      slice: "bugs",
      seats: ["agent-a", "agent-b"],
      input: {
        type: "object",
        required: ["bug", "patch", "head"],
        additionalProperties: false,
        properties: {
          bug: { type: "string", minLength: 1 },
          patch: { type: "string", minLength: 1 },
          head: { type: "string", minLength: 1 },
        },
      },
      guard: (slice, payload) => {
        const { bug } = payload as { bug: string };
        const found = findBug(slice, bug);
        if (!found) return `bug "${bug}" does not exist`;
        if (found.status === "open") return `bug "${bug}" was never claimed`;
        if (found.status === "fixed") return `bug "${bug}" is already fixed`;
        return true;
      },
      apply: (slice, payload) => {
        const { bug, head } = payload as { bug: string; head: string };
        return mapBug(slice, bug, { fixHead: head });
      },
    },
    verified: {
      slice: "bugs",
      seats: ["reviewer"],
      input: {
        type: "object",
        required: ["bug"],
        additionalProperties: false,
        properties: { bug: { type: "string", minLength: 1 } },
      },
      guard: (slice, payload) => {
        const found = findBug(slice, (payload as { bug: string }).bug);
        if (!found) return "unknown bug";
        if (found.status !== "claimed") return `bug "${found.id}" is not awaiting a verdict`;
        return true;
      },
      apply: (slice, payload) => mapBug(slice, (payload as { bug: string }).bug, { status: "fixed" }),
    },
    fixRejected: {
      slice: "bugs",
      seats: ["reviewer"],
      input: {
        type: "object",
        required: ["bug", "error"],
        additionalProperties: false,
        properties: { bug: { type: "string", minLength: 1 }, error: { type: "string", minLength: 1 } },
      },
      guard: (slice, payload) => {
        const found = findBug(slice, (payload as { bug: string }).bug);
        if (!found) return "unknown bug";
        if (found.status !== "claimed") return `bug "${found.id}" is not awaiting a verdict`;
        return true;
      },
      // A rejected fix leaves the bug claimed by the same agent,
      // who deposits a corrected fix; the claim is not lost.
      apply: (slice) => slice,
    },
    effectFailed: {
      slice: "alerts",
      seats: ["reviewer"],
      input: {
        type: "object",
        required: ["effect", "version", "error"],
        additionalProperties: false,
        properties: {
          effect: { type: "string" },
          version: { type: "integer" },
          error: { type: "string" },
        },
      },
      apply: (slice, payload) => {
        const alerts = slice as { failures: unknown[] };
        return { failures: [...alerts.failures, payload] };
      },
    },
  },
  effects: [
    {
      name: "verify-fix",
      reads: "bugs",
      after: ["depositFix"],
      seat: "reviewer",
      failureTransition: "effectFailed",
      run: verifyFix,
    },
  ],
  seats: {
    "agent-a": { manifest: { transitions: ["claim", "depositFix"] } },
    "agent-b": { manifest: { transitions: ["claim", "depositFix"] } },
    reviewer: { manifest: { transitions: ["verified", "fixRejected", "effectFailed"] } },
  },
});

const dir = mkdtempSync(join(tmpdir(), "acta-two-agents-"));
const logPath = join(dir, "log.jsonl");
const acta = new Acta(config, { logPath });

function say(line: string): void {
  console.log(line);
}

function writePatch(name: string, bug: string, head: string): string {
  const path = join(dir, name);
  writeFileSync(path, `patch for ${bug}\nfixes: ${bug}\nhead: ${head}\n`, "utf8");
  return path;
}

// Both agents reach for bug-1 in the same tick. The commit queue
// serializes them; exactly one claim commits.
say("Two agents start work at the same moment. Both reach for bug-1.");
const [claimA, claimB] = await Promise.all([
  acta.propose("agent-a", "claim", { bug: "bug-1", by: "agent-a" }),
  acta.propose("agent-b", "claim", { bug: "bug-1", by: "agent-b" }),
]);
const aWon = claimA.ok;
const winner = aWon ? "agent-a" : "agent-b";
const loser = aWon ? "agent-b" : "agent-a";
const loserClaim = aWon ? claimB : claimA;
const winnerClaim = aWon ? claimA : claimB;
say(`  ${winner} claim bug-1 -> committed (v${winnerClaim.ok ? winnerClaim.version : "?"})`);
say(`  ${loser} claim bug-1 -> refused: ${loserClaim.ok ? "" : loserClaim.reason}`);
say("No duplicate work: the refusal arrived in the same instant, as data.");
say("");

say(`${loser} takes bug-2 instead.`);
const claim2 = await acta.propose(loser, "claim", { bug: "bug-2", by: loser });
say(`  ${loser} claim bug-2 -> committed (v${claim2.ok ? claim2.version : "?"})`);
say("");

say("Fixes are deposits, and a subscribed effect verifies each one.");
const patchA = writePatch("fix-bug-1.patch", "bug-1", "aaa111");
const fixA = await acta.propose(winner, "depositFix", { bug: "bug-1", patch: patchA, head: "aaa111" });
say(`  ${winner} depositFix bug-1 -> committed (v${fixA.ok ? fixA.version : "?"})`);

const sloppyPatch = writePatch("fix-bug-2-sloppy.patch", "bug-2", "bbb999");
const fixB1 = await acta.propose(loser, "depositFix", { bug: "bug-2", patch: sloppyPatch, head: "bbb222" });
say(`  ${loser} depositFix bug-2 -> committed (v${fixB1.ok ? fixB1.version : "?"}) (the patch names a different head than the deposit)`);

await acta.settle();
const midway = acta.read("bugs").value as Bugs;
say(`  verdicts in the state: ${midway.bugs.map((b) => `${b.id}=${b.status}`).join(", ")}`);
say("  bug-2's fix was rejected by the effect, with the reason in the log.");
say("");

say(`${loser} deposits a corrected fix for bug-2.`);
const goodPatch = writePatch("fix-bug-2.patch", "bug-2", "bbb222");
const fixB2 = await acta.propose(loser, "depositFix", { bug: "bug-2", patch: goodPatch, head: "bbb222" });
say(`  ${loser} depositFix bug-2 -> committed (v${fixB2.ok ? fixB2.version : "?"})`);
await acta.settle();

console.log("--- log ---");
for (const record of new Log(logPath).readAll()) {
  console.log(`#${record.seq} v${record.version} ${record.seat} ${record.transition} ${JSON.stringify(record.payload)}`);
}
console.log("--- final state ---");
console.log(JSON.stringify(acta.read("bugs"), null, 2));

const finalBugs = (acta.read("bugs").value as Bugs).bugs;
if (!finalBugs.every((b) => b.status === "fixed")) {
  throw new Error("demo deviation: not every bug ended fixed");
}
console.log(`log file: ${logPath}`);
