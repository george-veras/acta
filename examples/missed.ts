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
        },
      },
    },
  },
};

export interface Missed {
  missed: string[];
  stamped?: { deadline: string; seq: number; at: string }[];
}

export function missedApply(
  slice: unknown,
  payload: unknown,
  meta?: { seq: number; at: string },
): Missed {
  const missed = slice as Missed;
  const { deadline } = payload as { deadline: string };
  return {
    ...missed,
    missed: [...missed.missed, deadline],
    stamped: [
      ...(missed.stamped ?? []),
      ...(meta ? [{ deadline, seq: meta.seq, at: meta.at }] : []),
    ],
  };
}
