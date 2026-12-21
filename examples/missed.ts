// The missed slice, shared by every configuration that writes it.
//
// One shape and one apply, on purpose. depositMissed and
// successorMissed stand in this slice together, so a writer that
// rebuilds the slice from the names alone erases what the other
// writer stamped: a conversion deadline expiring would wipe the
// seq off every deposit death in the log, and a discharge whose
// watcher record stands right there would become impossible.
// Copies of this apply are how that defect was born, so there is
// one of it now.
//
// The names stay for the readers that already use them. Stamped
// carries each miss with the record's own seq, because a name alone
// cannot say whether a death followed a declaration: the store
// frees a resolved deadline's name, and a reused name would let an
// old death close new work. Old records gain their stamp on replay,
// from the record itself.
//
// Since 2026-12-21 the stamp also carries who the miss charges,
// in fields: task and session, whichever the expiry knew. A
// deadline's name is not an identity. The operation that grew
// this slice names deposit deadlines with cycles and extension
// letters, while the public discharge guard demanded exactly
// "<worker>-deposit", so the honest exit existed in the schema
// and was unreachable for the very cases it was built for. The
// miss now says who it charges, the guards read the field, and
// the name goes back to being a name. Records written before the
// field replay without it, and a guard that meets one may ask an
// injected resolver from whoever embeds Acta; that fallback is
// the embedder's knowledge of its own old names, never a naming
// shape copied into the public code.

export const MissedState = {
  type: "object",
  required: ["missed"],
  additionalProperties: false,
  properties: {
    missed: { type: "array", items: { type: "string" } },
    stamped: {
      type: "array",
      items: {
        type: "object",
        required: ["deadline", "seq", "at"],
        additionalProperties: false,
        properties: {
          deadline: { type: "string" },
          seq: { type: "number" },
          at: { type: "string" },
          task: { type: "string" },
          session: { type: "string" },
        },
      },
    },
  },
};

export interface Missed {
  missed: string[];
  stamped?: MissStamp[];
}

export interface MissStamp {
  deadline: string;
  seq: number;
  at: string;
  task?: string;
  session?: string;
}

export function missedApply(
  slice: unknown,
  payload: unknown,
  meta?: { seq: number; at: string },
): Missed {
  const missed = slice as Missed;
  const { deadline, task, session } = payload as { deadline: string; task?: string; session?: string };
  return {
    ...missed,
    missed: [...missed.missed, deadline],
    stamped: [
      ...(missed.stamped ?? []),
      ...(meta
        ? [{ deadline, seq: meta.seq, at: meta.at, ...(task ? { task } : {}), ...(session ? { session } : {}) }]
        : []),
    ],
  };
}
