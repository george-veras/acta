// The epics board on the explorer site: one row per Mandato epic,
// in the stored order (the firing priority), each with its landed
// bar, its counts by state as stored, and the sweep's motivo and
// opcoes on the rows that carry them, under the board's stored
// verdict line.
//
// One derivation, two forms, in the checkpoints-view discipline:
// epicosBoard below is the typed form, EPICOS_SCRIPT carries its
// mirror plus the renderer as the one script text src/epicos-page.ts
// embeds verbatim (and runs once server-side for the first paint),
// and test/epicos-view.test.ts pins the mirror against the typed
// form on the same payloads.
//
// The data is the composed records file (epicos.json beside the
// log), not the log fold: the epics are Mandato program state. The
// rows are read in two vocabularies, the brief's (slug, name,
// descricaoBreve, total, baixadas) and the stored panel row's
// (epico, nome, descricao, no total), because the seeded file
// carries the second. When a row carries no total, its bar reads
// pousadas over the sum of the states it does carry, and the board
// says so in a legend line; a state the row does not carry renders
// absent, never as an invented zero.
//
// Validation is a reading: a row without a slug, a count that is
// not a whole number, states that do not sum to a carried total, a
// motivo that is not text, an opcao that is neither text nor
// { texto, dono }, or a repeated slug makes the board render its
// named refusal naming the row. The renderer never throws.

export const EPICOS_STATES = ["pousadas", "fila", "ativas", "estacionadas", "baixadas"] as const;
export const EPICOS_EXTRAS = ["pousos", "turnos", "tokens"] as const;

export const EPICOS_LEGEND =
  "Each bar reads pousadas over the sum of the states its row carries: the rows carry no total, "
  + "so fronts in a state the file does not carry are not counted in the bar.";

export interface EpicoCount {
  key: string;
  value: number;
}

export interface EpicoOpcao {
  dono: string | null;
  texto: string;
}

export interface EpicoRow {
  position: number;
  slug: string;
  nome: string;
  descricao: string | null;
  // The carried states in the fixed vocabulary order, then total
  // when the row carries one; values exactly as stored.
  counts: EpicoCount[];
  // pousos, turnos, tokens as stored, when carried.
  extras: EpicoCount[];
  total: number | null;
  totalCarried: boolean;
  pousadas: number | null;
  // pousadas over total, four decimals; null when total is zero or
  // pousadas is not carried.
  fraction: number | null;
  // Whole percent, floored, so 100 means every front landed.
  percent: number | null;
  // The fill width in percent, two decimals.
  width: number;
  barText: string;
  motivo: string | null;
  opcoes: EpicoOpcao[];
}

export interface EpicosRefusal {
  row: string;
  reason: string;
}

export interface EpicosBoard {
  status: "ok" | "missing" | "refused";
  reason: string | null;
  refusal: EpicosRefusal | null;
  verdict: string | null;
  derivedTotals: boolean;
  rows: EpicoRow[];
}

type Bag = Record<string, unknown>;

function epBag(value: unknown): Bag | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Bag) : null;
}
function epText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}
function epCarried(value: unknown): boolean {
  return value !== undefined && value !== null;
}
function epWhole(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

interface RowResult {
  row: EpicoRow | null;
  refusal: EpicosRefusal | null;
}

function epRefuse(label: string, detail: string): RowResult {
  return { row: null, refusal: { row: label, reason: label + ": " + detail } };
}

function epRow(raw: unknown, index: number): RowResult {
  const position = index + 1;
  const bag = epBag(raw);
  if (!bag) return epRefuse("row " + position, "the row is not an object");
  const slug = epText(bag.slug) ?? epText(bag.epico);
  const nome = epText(bag.nome) ?? epText(bag.name);
  if (slug === null) {
    return epRefuse("row " + position + (nome !== null ? " (" + nome + ")" : ""), "the row carries no slug");
  }
  const label = "row " + position + " (" + slug + ")";
  const numeric: string[] = ["total", ...EPICOS_STATES, ...EPICOS_EXTRAS];
  for (const key of numeric) {
    if (epCarried(bag[key]) && !epWhole(bag[key])) {
      return epRefuse(label, key + " is not a whole count (" + JSON.stringify(bag[key]) + ")");
    }
  }
  const counts: EpicoCount[] = [];
  let carriedSum = 0;
  for (const key of EPICOS_STATES) {
    if (epCarried(bag[key])) {
      counts.push({ key, value: bag[key] as number });
      carriedSum += bag[key] as number;
    }
  }
  const stateCount = counts.length;
  const totalCarried = epCarried(bag.total);
  if (totalCarried) {
    const stored = bag.total as number;
    if (stateCount === EPICOS_STATES.length && carriedSum !== stored) {
      return epRefuse(label, "the states sum to " + carriedSum + " but total reads " + stored);
    }
    if (carriedSum > stored) {
      return epRefuse(label, "the carried states sum to " + carriedSum + ", exceeding total " + stored);
    }
    counts.push({ key: "total", value: stored });
  }
  let motivo: string | null = null;
  if (epCarried(bag.motivo)) {
    if (typeof bag.motivo !== "string") return epRefuse(label, "motivo is not text");
    motivo = bag.motivo.trim() === "" ? null : bag.motivo;
  }
  const opcoes: EpicoOpcao[] = [];
  if (epCarried(bag.opcoes)) {
    if (!Array.isArray(bag.opcoes)) return epRefuse(label, "opcoes is not a list");
    for (let k = 0; k < bag.opcoes.length; k++) {
      const item: unknown = bag.opcoes[k];
      if (typeof item === "string") {
        opcoes.push({ dono: null, texto: item });
        continue;
      }
      const itemBag = epBag(item);
      const texto = itemBag ? epText(itemBag.texto) : null;
      if (!itemBag || texto === null) {
        return epRefuse(label, "opcao " + (k + 1) + " is neither text nor { texto, dono }");
      }
      opcoes.push({ dono: epText(itemBag.dono), texto });
    }
  }
  const extras: EpicoCount[] = [];
  for (const key of EPICOS_EXTRAS) {
    if (epCarried(bag[key])) extras.push({ key, value: bag[key] as number });
  }
  const total = totalCarried ? (bag.total as number) : stateCount > 0 ? carriedSum : null;
  const pousadas = epCarried(bag.pousadas) ? (bag.pousadas as number) : null;
  const measured = pousadas !== null && total !== null && total > 0;
  const fraction = measured ? Math.round((pousadas * 10000) / total) / 10000 : null;
  const percent = measured ? Math.floor((pousadas * 100) / total) : null;
  const width = measured ? Math.round((pousadas * 10000) / total) / 100 : 0;
  let barText: string;
  if (pousadas === null) barText = "pousadas not carried";
  else if (total === 0) barText = "0/0 · no fronts";
  else barText = pousadas + "/" + total + " pousadas · " + percent + "%";
  const descricao = epText(bag.descricaoBreve) ?? epText(bag.descricao);
  return {
    row: {
      position,
      slug,
      nome: nome ?? slug,
      descricao,
      counts,
      extras,
      total,
      totalCarried,
      pousadas,
      fraction,
      percent,
      width,
      barText,
      motivo,
      opcoes,
    },
    refusal: null,
  };
}

function epBoardOf(
  status: EpicosBoard["status"],
  reason: string | null,
  refusal: EpicosRefusal | null,
  verdict: string | null,
): EpicosBoard {
  return { status, reason, refusal, verdict, derivedTotals: false, rows: [] };
}

// The board from the source the page embeds: { recordsPath, status,
// reason, composedAt, verdict, rows }. The rows keep the stored
// order; nothing here sorts.
export function epicosBoard(source: unknown): EpicosBoard {
  const data = epBag(source);
  if (!data) return epBoardOf("refused", "no source was handed to the board", null, null);
  if (data.status === "missing") return epBoardOf("missing", null, null, null);
  if (data.status !== "ok") {
    return epBoardOf("refused", typeof data.reason === "string" ? data.reason : "the source is refused", null, null);
  }
  const verdict = typeof data.verdict === "string" ? data.verdict : null;
  const rawRows: unknown[] = Array.isArray(data.rows) ? data.rows : [];
  const rows: EpicoRow[] = [];
  const seen = new Map<string, number>();
  for (let i = 0; i < rawRows.length; i++) {
    const result = epRow(rawRows[i], i);
    if (result.refusal || !result.row) {
      return epBoardOf("refused", result.refusal!.reason, result.refusal, verdict);
    }
    const row = result.row;
    const prior = seen.get(row.slug);
    if (prior !== undefined) {
      const refused = epRefuse("row " + row.position + " (" + row.slug + ")", "the slug repeats row " + prior);
      return epBoardOf("refused", refused.refusal!.reason, refused.refusal, verdict);
    }
    seen.set(row.slug, row.position);
    rows.push(row);
  }
  return {
    status: "ok",
    reason: null,
    refusal: null,
    verdict,
    derivedTotals: rows.some((row) => !row.totalCarried && row.total !== null),
    rows,
  };
}

export const EPICOS_CSS = `
  .ep-verdict { font-weight: 600; margin: 0.4rem 0 0.3rem; }
  .ep-legend { color: #666; font-size: 0.8rem; margin: 0 0 0.8rem; }
  .ep-row { border: 1px solid #d8d8d2; padding: 0.6rem 0.9rem; margin-bottom: 0.6rem; background: #fff; }
  .ep-head { font-size: 0.95rem; }
  .ep-pos { display: inline-block; min-width: 1.6rem; color: #777; }
  .ep-slug { color: #777; font-size: 0.78rem; }
  .ep-desc { color: #444; font-size: 0.85rem; margin: 0.15rem 0 0.35rem 1.6rem; }
  .ep-barline { display: flex; align-items: center; gap: 0.6rem; margin-left: 1.6rem; }
  .ep-bar { position: relative; display: inline-block; width: 22rem; max-width: 50vw; height: 0.7rem;
            background: #ecece6; border: 1px solid #c9c9c0; }
  .ep-fill { position: absolute; left: 0; top: 0; bottom: 0; background: #3f8f4f; }
  .ep-frac { font-size: 0.85rem; }
  .ep-counts { margin: 0.3rem 0 0 1.6rem; font-size: 0.8rem; color: #333; }
  .ep-count { display: inline-block; border: 1px solid #d0d0c6; background: #f6f6f0; padding: 0 0.35rem;
              margin: 0 0.3rem 0.2rem 0; }
  .ep-extras { margin: 0.15rem 0 0 1.6rem; font-size: 0.75rem; color: #777; }
  .ep-motivo { margin: 0.4rem 0 0 1.6rem; font-size: 0.85rem; border-left: 3px solid #d9a441; padding-left: 0.5rem; }
  .ep-opcoes { margin: 0.2rem 0 0 2.1rem; padding-left: 1rem; font-size: 0.82rem; }
  .ep-dono { font-weight: 600; }
  .ep-empty, .ep-refused { padding: 0.6rem 0.9rem; border: 1px solid #d8d8d2; }
  .ep-refused { background: #fbe9e7; border-color: #e0a59a; }
  .ep-composed { font-weight: 600; }
`;

// The mirror of the typed core above, then the renderer. Keep the
// two forms in step: the pin test deep-compares them.
export const EPICOS_SCRIPT = `
const EP_STATES = ${JSON.stringify(EPICOS_STATES)};
const EP_EXTRAS = ${JSON.stringify(EPICOS_EXTRAS)};
const EP_LEGEND = ${JSON.stringify(EPICOS_LEGEND)};
function epBag(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
}
function epText(value) {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}
function epCarried(value) {
  return value !== undefined && value !== null;
}
function epWhole(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}
function epRefuse(label, detail) {
  return { row: null, refusal: { row: label, reason: label + ": " + detail } };
}
function epRow(raw, index) {
  const position = index + 1;
  const bag = epBag(raw);
  if (!bag) return epRefuse("row " + position, "the row is not an object");
  const slug = epText(bag.slug) ?? epText(bag.epico);
  const nome = epText(bag.nome) ?? epText(bag.name);
  if (slug === null) {
    return epRefuse("row " + position + (nome !== null ? " (" + nome + ")" : ""), "the row carries no slug");
  }
  const label = "row " + position + " (" + slug + ")";
  const numeric = ["total"].concat(EP_STATES, EP_EXTRAS);
  for (const key of numeric) {
    if (epCarried(bag[key]) && !epWhole(bag[key])) {
      return epRefuse(label, key + " is not a whole count (" + JSON.stringify(bag[key]) + ")");
    }
  }
  const counts = [];
  let carriedSum = 0;
  for (const key of EP_STATES) {
    if (epCarried(bag[key])) {
      counts.push({ key, value: bag[key] });
      carriedSum += bag[key];
    }
  }
  const stateCount = counts.length;
  const totalCarried = epCarried(bag.total);
  if (totalCarried) {
    const stored = bag.total;
    if (stateCount === EP_STATES.length && carriedSum !== stored) {
      return epRefuse(label, "the states sum to " + carriedSum + " but total reads " + stored);
    }
    if (carriedSum > stored) {
      return epRefuse(label, "the carried states sum to " + carriedSum + ", exceeding total " + stored);
    }
    counts.push({ key: "total", value: stored });
  }
  let motivo = null;
  if (epCarried(bag.motivo)) {
    if (typeof bag.motivo !== "string") return epRefuse(label, "motivo is not text");
    motivo = bag.motivo.trim() === "" ? null : bag.motivo;
  }
  const opcoes = [];
  if (epCarried(bag.opcoes)) {
    if (!Array.isArray(bag.opcoes)) return epRefuse(label, "opcoes is not a list");
    for (let k = 0; k < bag.opcoes.length; k++) {
      const item = bag.opcoes[k];
      if (typeof item === "string") {
        opcoes.push({ dono: null, texto: item });
        continue;
      }
      const itemBag = epBag(item);
      const texto = itemBag ? epText(itemBag.texto) : null;
      if (!itemBag || texto === null) {
        return epRefuse(label, "opcao " + (k + 1) + " is neither text nor { texto, dono }");
      }
      opcoes.push({ dono: epText(itemBag.dono), texto });
    }
  }
  const extras = [];
  for (const key of EP_EXTRAS) {
    if (epCarried(bag[key])) extras.push({ key, value: bag[key] });
  }
  const total = totalCarried ? bag.total : stateCount > 0 ? carriedSum : null;
  const pousadas = epCarried(bag.pousadas) ? bag.pousadas : null;
  const measured = pousadas !== null && total !== null && total > 0;
  const fraction = measured ? Math.round((pousadas * 10000) / total) / 10000 : null;
  const percent = measured ? Math.floor((pousadas * 100) / total) : null;
  const width = measured ? Math.round((pousadas * 10000) / total) / 100 : 0;
  let barText;
  if (pousadas === null) barText = "pousadas not carried";
  else if (total === 0) barText = "0/0 · no fronts";
  else barText = pousadas + "/" + total + " pousadas · " + percent + "%";
  const descricao = epText(bag.descricaoBreve) ?? epText(bag.descricao);
  return {
    row: {
      position,
      slug,
      nome: nome ?? slug,
      descricao,
      counts,
      extras,
      total,
      totalCarried,
      pousadas,
      fraction,
      percent,
      width,
      barText,
      motivo,
      opcoes,
    },
    refusal: null,
  };
}
function epBoardOf(status, reason, refusal, verdict) {
  return { status, reason, refusal, verdict, derivedTotals: false, rows: [] };
}
function epicosBoard(source) {
  const data = epBag(source);
  if (!data) return epBoardOf("refused", "no source was handed to the board", null, null);
  if (data.status === "missing") return epBoardOf("missing", null, null, null);
  if (data.status !== "ok") {
    return epBoardOf("refused", typeof data.reason === "string" ? data.reason : "the source is refused", null, null);
  }
  const verdict = typeof data.verdict === "string" ? data.verdict : null;
  const rawRows = Array.isArray(data.rows) ? data.rows : [];
  const rows = [];
  const seen = new Map();
  for (let i = 0; i < rawRows.length; i++) {
    const result = epRow(rawRows[i], i);
    if (result.refusal || !result.row) {
      return epBoardOf("refused", result.refusal.reason, result.refusal, verdict);
    }
    const row = result.row;
    const prior = seen.get(row.slug);
    if (prior !== undefined) {
      const refused = epRefuse("row " + row.position + " (" + row.slug + ")", "the slug repeats row " + prior);
      return epBoardOf("refused", refused.refusal.reason, refused.refusal, verdict);
    }
    seen.set(row.slug, row.position);
    rows.push(row);
  }
  return {
    status: "ok",
    reason: null,
    refusal: null,
    verdict,
    derivedTotals: rows.some((row) => !row.totalCarried && row.total !== null),
    rows,
  };
}
function epEsc(text) {
  return String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
function epicoRowHtml(row) {
  const title = row.totalCarried ? "pousadas over the stored total" : "pousadas over the sum of the carried states";
  let html = '<div class="ep-row" data-slug="' + epEsc(row.slug) + '" data-position="' + row.position + '">'
    + '<div class="ep-head"><span class="ep-pos">' + row.position + '</span> <strong class="ep-name">'
    + epEsc(row.nome) + '</strong> <code class="ep-slug">' + epEsc(row.slug) + "</code></div>";
  if (row.descricao !== null) html += '<div class="ep-desc">' + epEsc(row.descricao) + "</div>";
  html += '<div class="ep-barline"><span class="ep-bar" title="' + title + '"><span class="ep-fill" style="width:'
    + row.width + '%"></span></span> <span class="ep-frac">' + epEsc(row.barText) + "</span></div>";
  if (row.counts.length) {
    html += '<div class="ep-counts">' + row.counts.map((c) =>
      '<span class="ep-count" data-state="' + c.key + '">' + c.key + " " + c.value + "</span>").join("") + "</div>";
  }
  if (row.extras.length) {
    html += '<div class="ep-extras">' + row.extras.map((c) => c.key + " " + c.value).join(" · ") + "</div>";
  }
  if (row.motivo !== null) html += '<div class="ep-motivo" data-motivo="true">' + epEsc(row.motivo) + "</div>";
  if (row.opcoes.length) {
    html += '<ul class="ep-opcoes">' + row.opcoes.map((o) =>
      "<li>" + (o.dono !== null ? '<span class="ep-dono">' + epEsc(o.dono) + "</span>: " : "")
      + epEsc(o.texto) + "</li>").join("") + "</ul>";
  }
  return html + "</div>";
}
function epicosSourceLineHtml(data) {
  const path = "<code>" + epEsc(data.recordsPath) + "</code>";
  if (data.status === "missing") return "source: " + path + " · no records file";
  if (data.status === "refused") return "source: " + path + " · refused";
  return "source: " + path + ' · composedAt <strong class="ep-composed">' + epEsc(data.composedAt) + "</strong>"
    + " (the age of the data, not the serving instant) · composed records, not the log fold";
}
function epicosBodyHtml(data) {
  const board = epicosBoard(data);
  if (board.status === "missing") {
    return '<p class="ep-empty" data-state="missing">No records file at <code>' + epEsc(data.recordsPath)
      + "</code>: no board is claimed.</p>";
  }
  if (board.status === "refused" && !board.refusal) {
    return '<p class="ep-refused" data-state="refused">The records file at <code>' + epEsc(data.recordsPath)
      + "</code> does not read: " + epEsc(board.reason) + "</p>";
  }
  if (board.status === "refused") {
    return '<p class="ep-refused" data-state="refused" data-row="' + epEsc(board.refusal.row)
      + '">The board is refused, no rows are drawn: ' + epEsc(board.reason) + "</p>";
  }
  let html = board.verdict !== null ? '<p class="ep-verdict">' + epEsc(board.verdict) + "</p>" : "";
  if (board.derivedTotals) html += '<p class="ep-legend">' + epEsc(EP_LEGEND) + "</p>";
  if (!board.rows.length) {
    return html + '<p class="ep-empty" data-state="no-rows">The records file at <code>' + epEsc(data.recordsPath)
      + "</code> carries no rows.</p>";
  }
  return html + board.rows.map(epicoRowHtml).join("");
}
`;
