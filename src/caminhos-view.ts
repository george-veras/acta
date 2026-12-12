// The trails reading: the three Mandato caminhos with the Gantt
// geometry George approved on 2026-11-27, as the explorer site's
// /caminhos page draws them. The trails are Mandato program paths,
// composed by the supervisor passes from the house records; they
// are not subjects of the Acta log and no fold derives them. This
// view reads them from a composed records payload of the shape
// { composedAt, trails: [ { slug, janelaInicio, janelaFim, verdict,
// gargalo?, nodes } ] }, and a future derivation producing the same
// payload replaces the file reader without touching this module.
//
// One derivation, two forms, in the checkpoints-view discipline:
// caminhoGeometry below is the typed form, and CAMINHOS_SCRIPT
// carries its mirror together with the renderer, as the one script
// text the page embeds verbatim. The test suite pins the mirror
// against the typed form on the same payloads.
//
// What the core computes, per trail: its own window and its own
// labeled ruler, its own today line (no shared column across
// trails: parallelism reads from the rulers' dates), each node's
// form (a tipo in the payload wins; otherwise two dates make a bar
// and one date a milestone), the fills by state, the estimated and
// horizon marks, the overdue extensions, the continuous bars, the
// realized-against-planned close of a landed bar, the dependency
// arrows in declared order, the tray of dateless nodes, the current
// node anchored at today when it carries no date, the retired band,
// the near and whole views with their edge counters, and the
// default view. A trail whose records fail validation carries its
// refusal instead of a chart; the others render normally.
//
// The whole view draws the stored window, widened to take in today
// and any node date standing outside it, so the today line, the
// overdue extensions and the anchored current node keep their true
// positions; the stored window itself is drawn as the lit band.

export type StateClass = "landed" | "progress" | "blocked" | "queued";
export type ViewName = "perto" | "inteira";
export type NodeForm = "barra" | "marco" | "ancorado";

// The view's structural labels: the approved design's own words,
// carried as data, exactly as the panel renders them.
export const CAMINHOS_LABELS = {
  tray: "Sem data nos registros",
  today: "hoje",
  blocked: "bloqueado",
  estimated: "estimativa",
  horizon: "horizonte",
  continuous: "contínuo",
  dateless: "sem data nos registros",
  near: "perto",
  whole: "inteira",
} as const;

// The near view: a rolling 10-day window, today minus 2 days to
// today plus 7 days, computed at render.
export const NEAR_DAYS_BEFORE = 2;
export const NEAR_DAYS_AFTER = 7;

export interface Refusal {
  message: string;
  node: string | null;
}

export interface ListItem {
  id: string;
  name: string;
  ticket: string | null;
  statusLabel: string;
  stateClass: StateClass;
  detail: string | null;
}

export interface CurrentView {
  name: string;
  statusLabel: string;
  stateClass: StateClass;
  owner: string | null;
  gate: string | null;
  clock: string | null;
  anchored: boolean;
}

export interface GargaloView {
  nome: string | null;
  estado: string | null;
  desde: string | null;
  ate: string | null;
  dono: string | null;
  segura: string | null;
  custo: string | null;
  aparicoes: string | null;
  administrar: string[];
  eliminar: string[];
  active: boolean;
}

export interface RetiredBand {
  from: string;
  culmination: string;
  fraction: string;
}

export interface ChartNode {
  id: string;
  name: string;
  ticket: string | null;
  statusLabel: string;
  stateClass: StateClass;
  form: NodeForm;
  inicio: string | null;
  fim: string | null;
  pousadoEm: string | null;
  continuous: boolean;
  estimated: boolean;
  horizon: boolean;
  overdue: boolean;
  blocked: boolean;
  landed: boolean;
  progress: number | null;
  isCurrent: boolean;
  gargaloHeld: boolean;
  detail: string | null;
}

export interface ViewItem {
  row: number;
  kind: "bar" | "marco" | "ancorado" | "fora";
  side: "before" | "after" | null;
  x: number | null;
  x1: number | null;
  x2: number | null;
  capStart: boolean;
  capEnd: boolean;
  fillX2: number | null;
  ghostX1: number | null;
  ghostX2: number | null;
  extX1: number | null;
  extX2: number | null;
}

export interface ViewGeometry {
  name: ViewName;
  from: string;
  to: string;
  span: number;
  ticks: Array<{ x: number; label: string }>;
  todayX: number | null;
  windowX1: number | null;
  windowX2: number | null;
  items: ViewItem[];
  counters: { before: number; after: number };
  datedBars: number;
  arrows: Array<{ fromRow: number; toRow: number; x1: number; x2: number }>;
}

export interface TrailGeometry {
  slug: string;
  goalLabel: string | null;
  causeLine: string | null;
  verdict: string | null;
  janelaInicio: string | null;
  janelaFim: string | null;
  today: string;
  gargalo: GargaloView | null;
  refusal: Refusal | null;
  landedCount: number;
  total: number;
  nodeList: ListItem[];
  tray: ListItem[];
  dateless: { count: number; anchored: string | null };
  current: CurrentView | null;
  retired: RetiredBand | null;
  chart: ChartNode[] | null;
  views: { perto: ViewGeometry; inteira: ViewGeometry } | null;
  coincide: boolean;
  defaultView: ViewName | null;
}

interface Norm {
  id: string;
  name: string;
  ticket: string | null;
  statusLabel: string;
  stateClass: StateClass;
  owner: string | null;
  gate: string | null;
  clock: string | null;
  detail: string | null;
  isCurrent: boolean;
  isCulmination: boolean;
  tipo: string | null;
  inicio: string | null;
  fim: string | null;
  pousadoEm: string | null;
  deadlineAt: string | null;
  janelaFonte: string | null;
  progresso: number | null;
}

interface Span {
  form: NodeForm;
  start: number;
  end: number;
  ghostStart: number | null;
  ghostEnd: number | null;
  continuous: boolean;
  landed: boolean;
  overdue: boolean;
  progress: number | null;
  stateClass: StateClass;
}

type Bag = Record<string, unknown>;

const DAY_MS = 86400000;
const CM_MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

function cmBag(value: unknown): Bag {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Bag) : {};
}
function cmStr(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}
function cmDay(value: string | null): number | null {
  if (value === null) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.slice(0, 10));
  if (!match) return null;
  const month = Number(match[2]);
  const date = Number(match[3]);
  if (month < 1 || month > 12 || date < 1 || date > 31) return null;
  return Math.round(Date.UTC(Number(match[1]), month - 1, date) / DAY_MS);
}
function cmDate(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}
function cmShortDay(day: number): string {
  const date = new Date(day * DAY_MS);
  return date.getUTCDate() + " " + CM_MONTHS[date.getUTCMonth()];
}
function cmRound(x: number): number {
  return Math.round(x * 10000) / 10000;
}

export function stateClassOf(status: string): StateClass {
  const s = status.toLowerCase();
  if (/pousad|landed|constru|built|merged|conclu|feito|done/.test(s)) return "landed";
  if (/bloque|blocked/.test(s)) return "blocked";
  if (/curso|andamento|progress|executando|ativo|running/.test(s)) return "progress";
  return "queued";
}

function cmNode(raw: unknown, index: number): Norm {
  const n = cmBag(raw);
  const status = cmStr(n.status) ?? cmStr(n.estado) ?? "";
  const rawProgress = n.progresso;
  const progresso =
    typeof rawProgress === "number" && Number.isFinite(rawProgress)
      ? Math.min(1, Math.max(0, rawProgress > 1 ? rawProgress / 100 : rawProgress))
      : null;
  return {
    id: cmStr(n.id) ?? cmStr(n.ticket) ?? "node-" + (index + 1),
    name: cmStr(n.title) ?? cmStr(n.titulo) ?? cmStr(n.ticket) ?? cmStr(n.id) ?? "node " + (index + 1),
    ticket: cmStr(n.ticket),
    statusLabel: status.replaceAll("_", " "),
    stateClass: stateClassOf(status),
    owner: cmStr(n.owner) ?? cmStr(n.dono),
    gate: cmStr(n.gateLabel) ?? cmStr(n.portao),
    clock: cmStr(n.relogio) ?? cmStr(n.deadlineLabel),
    detail: cmStr(n.detail),
    isCurrent: n.isCurrent === true,
    isCulmination: n.isCulmination === true,
    tipo: cmStr(n.tipo),
    inicio: cmStr(n.inicio),
    fim: cmStr(n.fim),
    pousadoEm: cmStr(n.pousadoEm),
    deadlineAt: cmStr(n.deadlineAt),
    janelaFonte: cmStr(n.janelaFonte),
    progresso,
  };
}

function cmListItem(n: Norm): ListItem {
  return {
    id: n.id,
    name: n.name,
    ticket: n.ticket,
    statusLabel: n.statusLabel,
    stateClass: n.stateClass,
    detail: n.detail,
  };
}

function cmGargalo(raw: unknown): GargaloView | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const g = raw as Bag;
  const list = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
  return {
    nome: cmStr(g.nome),
    estado: cmStr(g.estado),
    desde: cmStr(g.desde),
    ate: cmStr(g.ate),
    dono: cmStr(g.dono),
    segura: cmStr(g.segura),
    custo: cmStr(g.custo),
    aparicoes: cmStr(g.aparicoes),
    administrar: list(g.administrar),
    eliminar: list(g.eliminar),
    active: cmStr(g.estado) !== "resolvido",
  };
}

function cmValidate(janelaInicio: string | null, janelaFim: string | null, nodes: Norm[]): Refusal | null {
  const ws = cmDay(janelaInicio);
  const we = cmDay(janelaFim);
  if (ws === null || we === null) {
    return {
      message: "the window does not parse: janelaInicio " + JSON.stringify(janelaInicio)
        + ", janelaFim " + JSON.stringify(janelaFim),
      node: null,
    };
  }
  if (we < ws) {
    return {
      message: "the window ends before it starts: janelaFim " + janelaFim + " is before janelaInicio " + janelaInicio,
      node: null,
    };
  }
  for (const n of nodes) {
    const fields: Array<[string, string | null]> = [["inicio", n.inicio], ["fim", n.fim], ["pousadoEm", n.pousadoEm]];
    for (const [field, value] of fields) {
      if (value !== null && cmDay(value) === null) {
        return { message: "a date does not parse: " + field + " " + JSON.stringify(value), node: n.name };
      }
    }
    const s = cmDay(n.inicio);
    const e = cmDay(n.fim);
    if (s !== null && e !== null && e < s) {
      return { message: "a bar ends before it starts: fim " + n.fim + " is before inicio " + n.inicio, node: n.name };
    }
    if ((s !== null || e !== null) && n.janelaFonte === null) {
      return { message: "a dated node carries no janelaFonte", node: n.name };
    }
  }
  return null;
}

function cmSpan(n: Norm, we: number, todayDay: number): Span {
  const s = cmDay(n.inicio);
  const e = cmDay(n.fim);
  const p = cmDay(n.pousadoEm);
  const landed = n.stateClass === "landed";
  const base = {
    ghostStart: null,
    ghostEnd: null,
    continuous: false,
    landed,
    overdue: false,
    progress: n.progresso,
    stateClass: n.stateClass,
  };
  if (s === null && e === null) return { ...base, form: "ancorado", start: todayDay, end: todayDay };
  const form: NodeForm =
    n.tipo === "marco" || n.tipo === "barra" ? n.tipo : s !== null && e !== null ? "barra" : "marco";
  if (form === "marco") {
    const day = (e ?? s) as number;
    return { ...base, form, start: day, end: day, overdue: !landed && day < todayDay };
  }
  const start = (s ?? e) as number;
  if (e === null) return { ...base, form, start, end: Math.max(we, start), continuous: true };
  const end = landed && p !== null ? Math.max(start, p) : e;
  const ghost = landed && p !== null && p !== e;
  return {
    ...base,
    form,
    start,
    end,
    ghostStart: ghost ? start : null,
    ghostEnd: ghost ? e : null,
    overdue: !landed && e < todayDay,
  };
}

function cmChartNode(n: Norm, span: Span, gargalo: GargaloView | null): ChartNode {
  return {
    id: n.id,
    name: n.name,
    ticket: n.ticket,
    statusLabel: n.statusLabel,
    stateClass: n.stateClass,
    form: span.form,
    inicio: n.inicio,
    fim: n.fim,
    pousadoEm: n.pousadoEm,
    continuous: span.continuous,
    estimated: n.janelaFonte === "estimada",
    horizon: n.janelaFonte === "horizonte",
    overdue: span.overdue,
    blocked: n.stateClass === "blocked",
    landed: span.landed,
    progress: n.progresso,
    isCurrent: n.isCurrent,
    gargaloHeld: gargalo !== null && gargalo.active && n.isCurrent,
    detail: n.detail,
  };
}

function cmView(
  name: ViewName,
  from: number,
  to: number,
  spans: Span[],
  ws: number,
  we: number,
  todayDay: number,
): ViewGeometry {
  const span = to - from + 1;
  const at = (pos: number): number => cmRound((Math.min(Math.max(pos, from), to + 1) - from) / span);
  const todayX = todayDay >= from && todayDay <= to ? at(todayDay + 0.5) : null;
  const step = span <= 12 ? 1 : span <= 24 ? 2 : span <= 60 ? 7 : 14;
  const ticks: Array<{ x: number; label: string }> = [];
  for (let day = from; day <= to; day += step) ticks.push({ x: at(day), label: cmShortDay(day) });
  const windowVisible = we >= from && ws <= to;
  const items = spans.map((s, row): ViewItem => {
    const item: ViewItem = {
      row,
      kind: "fora",
      side: null,
      x: null,
      x1: null,
      x2: null,
      capStart: false,
      capEnd: false,
      fillX2: null,
      ghostX1: null,
      ghostX2: null,
      extX1: null,
      extX2: null,
    };
    if (s.overdue && s.form === "barra") {
      const extStart = Math.max(s.end + 1, from);
      const extEnd = Math.min(todayDay + 0.5, to + 1);
      if (extEnd > extStart) {
        item.extX1 = at(extStart);
        item.extX2 = at(extEnd);
      }
    }
    if (s.form === "ancorado") {
      item.kind = "ancorado";
      item.x = todayX;
      return item;
    }
    if (s.end < from || s.start > to) {
      item.side = s.end < from ? "before" : "after";
      return item;
    }
    if (s.form === "marco") {
      item.kind = "marco";
      item.x = at(s.start + 0.5);
      return item;
    }
    item.kind = "bar";
    item.x1 = at(s.start);
    item.x2 = at(s.end + 1);
    item.capStart = s.start < from;
    item.capEnd = s.end > to;
    let fillEnd: number | null = null;
    if (s.landed) fillEnd = s.end + 1;
    else if (s.stateClass === "progress") {
      fillEnd = Math.min(
        s.progress !== null ? s.start + s.progress * (s.end - s.start + 1) : todayDay + 0.5,
        s.end + 1,
      );
    }
    if (fillEnd !== null && fillEnd > Math.max(s.start, from)) item.fillX2 = at(fillEnd);
    if (s.ghostStart !== null && s.ghostEnd !== null && s.ghostEnd >= from && s.ghostStart <= to) {
      item.ghostX1 = at(s.ghostStart);
      item.ghostX2 = at(s.ghostEnd + 1);
    }
    return item;
  });
  const arrows: Array<{ fromRow: number; toRow: number; x1: number; x2: number }> = [];
  for (let i = 0; i + 1 < items.length; i++) {
    const a = items[i];
    const b = items[i + 1];
    if (a.kind === "fora" || b.kind === "fora") continue;
    const x1 = a.kind === "bar" ? a.x2 : a.x;
    const x2 = b.kind === "bar" ? b.x1 : b.x;
    if (x1 === null || x2 === null) continue;
    arrows.push({ fromRow: i, toRow: i + 1, x1, x2 });
  }
  return {
    name,
    from: cmDate(from),
    to: cmDate(to),
    span,
    ticks,
    todayX,
    windowX1: windowVisible ? at(ws) : null,
    windowX2: windowVisible ? at(we + 1) : null,
    items,
    counters: {
      before: items.filter((item) => item.side === "before").length,
      after: items.filter((item) => item.side === "after").length,
    },
    datedBars: items.filter((item) => item.kind === "bar").length,
    arrows,
  };
}

export function caminhoGeometry(rawTrail: unknown, today: string): TrailGeometry {
  const trail = cmBag(rawTrail);
  const nodes = (Array.isArray(trail.nodes) ? trail.nodes : []).map((raw: unknown, index: number) => cmNode(raw, index));
  const gargalo = cmGargalo(trail.gargalo);
  const janelaInicio = cmStr(trail.janelaInicio);
  const janelaFim = cmStr(trail.janelaFim);
  const dated = (n: Norm): boolean => cmDay(n.inicio) !== null || cmDay(n.fim) !== null;
  const currentNode = nodes.find((n) => n.isCurrent) ?? null;
  const anchoredNode = currentNode && !dated(currentNode) ? currentNode : null;
  const landedCount = nodes.filter((n) => n.stateClass === "landed").length;
  const todayDay = cmDay(today);
  const geometry: TrailGeometry = {
    slug: cmStr(trail.slug) ?? "trail",
    goalLabel: cmStr(trail.goalLabel),
    causeLine: cmStr(trail.causeLine),
    verdict: cmStr(trail.verdict),
    janelaInicio,
    janelaFim,
    today,
    gargalo,
    refusal:
      todayDay === null
        ? { message: "the reading date does not parse: " + JSON.stringify(today), node: null }
        : cmValidate(janelaInicio, janelaFim, nodes),
    landedCount,
    total: nodes.length,
    nodeList: nodes.map(cmListItem),
    tray: nodes.filter((n) => !dated(n) && n !== anchoredNode).map(cmListItem),
    dateless: {
      count: nodes.filter((n) => !dated(n)).length,
      anchored: anchoredNode ? anchoredNode.name : null,
    },
    current: currentNode
      ? {
          name: currentNode.name,
          statusLabel: currentNode.statusLabel,
          stateClass: currentNode.stateClass,
          owner: currentNode.owner,
          gate: currentNode.gate,
          clock: currentNode.clock,
          anchored: currentNode === anchoredNode,
        }
      : null,
    retired: null,
    chart: null,
    views: null,
    coincide: false,
    defaultView: null,
  };
  if (geometry.refusal || todayDay === null) return geometry;
  const ws = cmDay(janelaInicio) as number;
  const we = cmDay(janelaFim) as number;
  if (nodes.length > 0 && landedCount === nodes.length) {
    const culminating = nodes.find((n) => n.isCulmination) ?? nodes[nodes.length - 1];
    const culminationDay =
      [culminating.pousadoEm, culminating.fim, culminating.inicio, culminating.deadlineAt]
        .map((value) => cmDay(value))
        .find((day) => day !== null) ?? we;
    geometry.retired = {
      from: cmDate(ws),
      culmination: cmDate(culminationDay),
      fraction: landedCount + " de " + nodes.length,
    };
    return geometry;
  }
  const chartNodes = nodes.filter((n) => dated(n) || n === anchoredNode);
  const spans = chartNodes.map((n) => cmSpan(n, we, todayDay));
  geometry.chart = chartNodes.map((n, i) => cmChartNode(n, spans[i], gargalo));
  let from = Math.min(ws, todayDay);
  let to = Math.max(we, todayDay);
  for (const s of spans) {
    if (s.form === "ancorado") continue;
    from = Math.min(from, s.start, s.ghostStart ?? s.start);
    to = Math.max(to, s.end, s.ghostEnd ?? s.end);
  }
  const nearFrom = todayDay - NEAR_DAYS_BEFORE;
  const nearTo = todayDay + NEAR_DAYS_AFTER;
  const near = cmView("perto", nearFrom, nearTo, spans, ws, we, todayDay);
  geometry.views = { perto: near, inteira: cmView("inteira", from, to, spans, ws, we, todayDay) };
  geometry.coincide = from >= nearFrom && to <= nearTo;
  geometry.defaultView = geometry.coincide || near.datedBars === 0 ? "inteira" : "perto";
  return geometry;
}

export function caminhosGeometry(payload: unknown, today: string): TrailGeometry[] {
  const bag = cmBag(payload);
  return (Array.isArray(bag.trails) ? bag.trails : []).map((trail: unknown) => caminhoGeometry(trail, today));
}

// The default rule (George, 2026-12-12): when the near view would
// draw zero dated bars, the trail opens in the whole view. The
// reader's toggle choice overrides it in both directions and stands
// for that trail. When the views coincide there is one view.
export function caminhoActiveView(geometry: TrailGeometry, choice: string | null | undefined): ViewName | null {
  if (geometry.views === null || geometry.defaultView === null) return null;
  if (geometry.coincide) return "inteira";
  return choice === "perto" || choice === "inteira" ? choice : geometry.defaultView;
}

export const CAMINHOS_CSS = `
  .cm-trail { border: 1px solid #d8d8d2; padding: 0.8rem 1rem; margin-bottom: 1rem; }
  .cm-trail h2 { font-size: 1rem; font-weight: 600; margin: 0 0 0.3rem; }
  .cm-cause { margin: 0 0 0.4rem; color: #444; font-size: 0.86rem; }
  .cm-chart { display: block; width: 100%; height: auto; font-family: inherit; }
  .cm-chart text { font-size: 11px; fill: #2a2a2a; }
  .cm-outside { fill: #f1f0ea; }
  .cm-window { fill: #ffffff; stroke: #cfcfc6; }
  .cm-tick { stroke: #e4e4dc; }
  .cm-chart .cm-tick-label { fill: #666; }
  .cm-today { stroke: #1f5fbf; stroke-width: 1.6; }
  .cm-chart .cm-today-label { fill: #1f5fbf; font-weight: 600; }
  .cm-bar { fill: #ffffff; stroke-width: 1.4; }
  .cm-bar.cm-landed { stroke: #2e7d32; }
  .cm-bar.cm-progress { stroke: #a87400; }
  .cm-bar.cm-blocked { stroke: #b3261e; }
  .cm-bar.cm-queued { stroke: #777; }
  .cm-fill.cm-landed { fill: #2e7d32; }
  .cm-fill.cm-progress { fill: #e0a800; }
  .cm-estimated { stroke-dasharray: 4 3; }
  .cm-ghost { fill: none; stroke: #8fb592; stroke-dasharray: 2 2; }
  .cm-ext { stroke-width: 2; stroke-dasharray: 4 3; }
  .cm-ext.cm-progress { stroke: #a87400; }
  .cm-ext.cm-blocked { stroke: #b3261e; }
  .cm-ext.cm-queued { stroke: #777; }
  .cm-cap { fill: none; stroke: #444; stroke-width: 1.4; }
  .cm-marco { fill: #ffffff; stroke: #777; stroke-width: 1.5; }
  .cm-marco.cm-landed { fill: #2e7d32; stroke: #2e7d32; }
  .cm-marco.cm-progress { stroke: #a87400; }
  .cm-marco.cm-blocked { stroke: #b3261e; }
  .cm-marco.cm-overdue { fill: #c62828; stroke: #c62828; }
  .cm-marco.cm-open { fill: #ffffff; }
  .cm-anchor { fill: #ffffff; stroke: #1f5fbf; stroke-width: 1.6; }
  .cm-anchor.cm-blocked { stroke: #b3261e; }
  .cm-chart .cm-anchor-label { fill: #1f3f7f; font-weight: 600; }
  .cm-chart .cm-label-current { font-weight: 700; }
  .cm-arrow { fill: none; stroke: #9a9a92; stroke-width: 1; }
  .cm-arrowhead { fill: #9a9a92; }
  .cm-chart .cm-counter { fill: #8a4b00; font-weight: 600; }
  .cm-chart .cm-tag { fill: #555; font-size: 10px; }
  .cm-chart .cm-tag-blocked { fill: #b3261e; font-weight: 700; }
  .cm-gargalo-mark { fill: #b3261e; }
  .cm-toggle { margin: 0.2rem 0 0.4rem; }
  .cm-toggle button { font: inherit; font-size: 0.8rem; border: 1px solid #bdbdb2; background: #f6f6f0;
                      padding: 0.05rem 0.6rem; cursor: pointer; }
  .cm-toggle button[aria-pressed="true"] { background: #1f5fbf; color: #ffffff; border-color: #1f5fbf; }
  .cm-gargalo { border-left: 4px solid #b3261e; background: #fbeeee; padding: 0.35rem 0.6rem;
                margin: 0.2rem 0 0.5rem; font-size: 0.84rem; }
  .cm-gargalo.cm-resolved { border-left-color: #2e7d32; background: #eef5ec; }
  .cm-current-line { margin: 0.4rem 0 0.2rem; font-size: 0.86rem; }
  .cm-tray { border-top: 1px dashed #c8c8c0; margin-top: 0.5rem; padding-top: 0.3rem; font-size: 0.85rem; }
  .cm-tray-title { font-weight: 600; }
  .cm-tray ul { margin: 0.2rem 0 0; padding-left: 1.4rem; }
  .cm-verdict { margin: 0.5rem 0 0; font-size: 0.88rem; }
  .cm-retired .cm-band { display: flex; justify-content: space-between; gap: 1rem; background: #2e7d32;
                         color: #ffffff; padding: 0.35rem 0.7rem; font-size: 0.86rem; }
  .cm-retired details { margin-top: 0.3rem; font-size: 0.85rem; }
  .cm-refusal { border: 1px solid #b3261e; background: #f6e0e0; padding: 0.4rem 0.6rem; font-size: 0.86rem; }
  .cm-empty, .cm-refused { border: 1px solid #d8d8d2; padding: 0.6rem 0.8rem; }
  .cm-refused { border-color: #b3261e; background: #f6e0e0; }
`;

// The mirror of the typed core, then the renderer, as the one
// script text the page embeds verbatim. Names carry a cm prefix
// where they could collide with the page's own helpers.
export const CAMINHOS_SCRIPT = `
const CM_LABELS = ${JSON.stringify(CAMINHOS_LABELS)};
const CM_NEAR_BEFORE = ${NEAR_DAYS_BEFORE};
const CM_NEAR_AFTER = ${NEAR_DAYS_AFTER};
const CM_DAY_MS = 86400000;
const CM_MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
function cmBag(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}
function cmStr(value) {
  return typeof value === "string" && value !== "" ? value : null;
}
function cmDay(value) {
  if (value === null) return null;
  const match = /^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(value.slice(0, 10));
  if (!match) return null;
  const month = Number(match[2]);
  const date = Number(match[3]);
  if (month < 1 || month > 12 || date < 1 || date > 31) return null;
  return Math.round(Date.UTC(Number(match[1]), month - 1, date) / CM_DAY_MS);
}
function cmDate(day) {
  return new Date(day * CM_DAY_MS).toISOString().slice(0, 10);
}
function cmShortDay(day) {
  const date = new Date(day * CM_DAY_MS);
  return date.getUTCDate() + " " + CM_MONTHS[date.getUTCMonth()];
}
function cmRound(x) {
  return Math.round(x * 10000) / 10000;
}
function stateClassOf(status) {
  const s = status.toLowerCase();
  if (/pousad|landed|constru|built|merged|conclu|feito|done/.test(s)) return "landed";
  if (/bloque|blocked/.test(s)) return "blocked";
  if (/curso|andamento|progress|executando|ativo|running/.test(s)) return "progress";
  return "queued";
}
function cmNode(raw, index) {
  const n = cmBag(raw);
  const status = cmStr(n.status) ?? cmStr(n.estado) ?? "";
  const rawProgress = n.progresso;
  const progresso =
    typeof rawProgress === "number" && Number.isFinite(rawProgress)
      ? Math.min(1, Math.max(0, rawProgress > 1 ? rawProgress / 100 : rawProgress))
      : null;
  return {
    id: cmStr(n.id) ?? cmStr(n.ticket) ?? "node-" + (index + 1),
    name: cmStr(n.title) ?? cmStr(n.titulo) ?? cmStr(n.ticket) ?? cmStr(n.id) ?? "node " + (index + 1),
    ticket: cmStr(n.ticket),
    statusLabel: status.replaceAll("_", " "),
    stateClass: stateClassOf(status),
    owner: cmStr(n.owner) ?? cmStr(n.dono),
    gate: cmStr(n.gateLabel) ?? cmStr(n.portao),
    clock: cmStr(n.relogio) ?? cmStr(n.deadlineLabel),
    detail: cmStr(n.detail),
    isCurrent: n.isCurrent === true,
    isCulmination: n.isCulmination === true,
    tipo: cmStr(n.tipo),
    inicio: cmStr(n.inicio),
    fim: cmStr(n.fim),
    pousadoEm: cmStr(n.pousadoEm),
    deadlineAt: cmStr(n.deadlineAt),
    janelaFonte: cmStr(n.janelaFonte),
    progresso,
  };
}
function cmListItem(n) {
  return {
    id: n.id,
    name: n.name,
    ticket: n.ticket,
    statusLabel: n.statusLabel,
    stateClass: n.stateClass,
    detail: n.detail,
  };
}
function cmGargalo(raw) {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const g = raw;
  const list = (value) => Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];
  return {
    nome: cmStr(g.nome),
    estado: cmStr(g.estado),
    desde: cmStr(g.desde),
    ate: cmStr(g.ate),
    dono: cmStr(g.dono),
    segura: cmStr(g.segura),
    custo: cmStr(g.custo),
    aparicoes: cmStr(g.aparicoes),
    administrar: list(g.administrar),
    eliminar: list(g.eliminar),
    active: cmStr(g.estado) !== "resolvido",
  };
}
function cmValidate(janelaInicio, janelaFim, nodes) {
  const ws = cmDay(janelaInicio);
  const we = cmDay(janelaFim);
  if (ws === null || we === null) {
    return {
      message: "the window does not parse: janelaInicio " + JSON.stringify(janelaInicio)
        + ", janelaFim " + JSON.stringify(janelaFim),
      node: null,
    };
  }
  if (we < ws) {
    return {
      message: "the window ends before it starts: janelaFim " + janelaFim + " is before janelaInicio " + janelaInicio,
      node: null,
    };
  }
  for (const n of nodes) {
    const fields = [["inicio", n.inicio], ["fim", n.fim], ["pousadoEm", n.pousadoEm]];
    for (const [field, value] of fields) {
      if (value !== null && cmDay(value) === null) {
        return { message: "a date does not parse: " + field + " " + JSON.stringify(value), node: n.name };
      }
    }
    const s = cmDay(n.inicio);
    const e = cmDay(n.fim);
    if (s !== null && e !== null && e < s) {
      return { message: "a bar ends before it starts: fim " + n.fim + " is before inicio " + n.inicio, node: n.name };
    }
    if ((s !== null || e !== null) && n.janelaFonte === null) {
      return { message: "a dated node carries no janelaFonte", node: n.name };
    }
  }
  return null;
}
function cmSpan(n, we, todayDay) {
  const s = cmDay(n.inicio);
  const e = cmDay(n.fim);
  const p = cmDay(n.pousadoEm);
  const landed = n.stateClass === "landed";
  const base = {
    ghostStart: null,
    ghostEnd: null,
    continuous: false,
    landed,
    overdue: false,
    progress: n.progresso,
    stateClass: n.stateClass,
  };
  if (s === null && e === null) return { ...base, form: "ancorado", start: todayDay, end: todayDay };
  const form =
    n.tipo === "marco" || n.tipo === "barra" ? n.tipo : s !== null && e !== null ? "barra" : "marco";
  if (form === "marco") {
    const day = e ?? s;
    return { ...base, form, start: day, end: day, overdue: !landed && day < todayDay };
  }
  const start = s ?? e;
  if (e === null) return { ...base, form, start, end: Math.max(we, start), continuous: true };
  const end = landed && p !== null ? Math.max(start, p) : e;
  const ghost = landed && p !== null && p !== e;
  return {
    ...base,
    form,
    start,
    end,
    ghostStart: ghost ? start : null,
    ghostEnd: ghost ? e : null,
    overdue: !landed && e < todayDay,
  };
}
function cmChartNode(n, span, gargalo) {
  return {
    id: n.id,
    name: n.name,
    ticket: n.ticket,
    statusLabel: n.statusLabel,
    stateClass: n.stateClass,
    form: span.form,
    inicio: n.inicio,
    fim: n.fim,
    pousadoEm: n.pousadoEm,
    continuous: span.continuous,
    estimated: n.janelaFonte === "estimada",
    horizon: n.janelaFonte === "horizonte",
    overdue: span.overdue,
    blocked: n.stateClass === "blocked",
    landed: span.landed,
    progress: n.progresso,
    isCurrent: n.isCurrent,
    gargaloHeld: gargalo !== null && gargalo.active && n.isCurrent,
    detail: n.detail,
  };
}
function cmView(name, from, to, spans, ws, we, todayDay) {
  const span = to - from + 1;
  const at = (pos) => cmRound((Math.min(Math.max(pos, from), to + 1) - from) / span);
  const todayX = todayDay >= from && todayDay <= to ? at(todayDay + 0.5) : null;
  const step = span <= 12 ? 1 : span <= 24 ? 2 : span <= 60 ? 7 : 14;
  const ticks = [];
  for (let day = from; day <= to; day += step) ticks.push({ x: at(day), label: cmShortDay(day) });
  const windowVisible = we >= from && ws <= to;
  const items = spans.map((s, row) => {
    const item = {
      row,
      kind: "fora",
      side: null,
      x: null,
      x1: null,
      x2: null,
      capStart: false,
      capEnd: false,
      fillX2: null,
      ghostX1: null,
      ghostX2: null,
      extX1: null,
      extX2: null,
    };
    if (s.overdue && s.form === "barra") {
      const extStart = Math.max(s.end + 1, from);
      const extEnd = Math.min(todayDay + 0.5, to + 1);
      if (extEnd > extStart) {
        item.extX1 = at(extStart);
        item.extX2 = at(extEnd);
      }
    }
    if (s.form === "ancorado") {
      item.kind = "ancorado";
      item.x = todayX;
      return item;
    }
    if (s.end < from || s.start > to) {
      item.side = s.end < from ? "before" : "after";
      return item;
    }
    if (s.form === "marco") {
      item.kind = "marco";
      item.x = at(s.start + 0.5);
      return item;
    }
    item.kind = "bar";
    item.x1 = at(s.start);
    item.x2 = at(s.end + 1);
    item.capStart = s.start < from;
    item.capEnd = s.end > to;
    let fillEnd = null;
    if (s.landed) fillEnd = s.end + 1;
    else if (s.stateClass === "progress") {
      fillEnd = Math.min(
        s.progress !== null ? s.start + s.progress * (s.end - s.start + 1) : todayDay + 0.5,
        s.end + 1,
      );
    }
    if (fillEnd !== null && fillEnd > Math.max(s.start, from)) item.fillX2 = at(fillEnd);
    if (s.ghostStart !== null && s.ghostEnd !== null && s.ghostEnd >= from && s.ghostStart <= to) {
      item.ghostX1 = at(s.ghostStart);
      item.ghostX2 = at(s.ghostEnd + 1);
    }
    return item;
  });
  const arrows = [];
  for (let i = 0; i + 1 < items.length; i++) {
    const a = items[i];
    const b = items[i + 1];
    if (a.kind === "fora" || b.kind === "fora") continue;
    const x1 = a.kind === "bar" ? a.x2 : a.x;
    const x2 = b.kind === "bar" ? b.x1 : b.x;
    if (x1 === null || x2 === null) continue;
    arrows.push({ fromRow: i, toRow: i + 1, x1, x2 });
  }
  return {
    name,
    from: cmDate(from),
    to: cmDate(to),
    span,
    ticks,
    todayX,
    windowX1: windowVisible ? at(ws) : null,
    windowX2: windowVisible ? at(we + 1) : null,
    items,
    counters: {
      before: items.filter((item) => item.side === "before").length,
      after: items.filter((item) => item.side === "after").length,
    },
    datedBars: items.filter((item) => item.kind === "bar").length,
    arrows,
  };
}
function caminhoGeometry(rawTrail, today) {
  const trail = cmBag(rawTrail);
  const nodes = (Array.isArray(trail.nodes) ? trail.nodes : []).map((raw, index) => cmNode(raw, index));
  const gargalo = cmGargalo(trail.gargalo);
  const janelaInicio = cmStr(trail.janelaInicio);
  const janelaFim = cmStr(trail.janelaFim);
  const dated = (n) => cmDay(n.inicio) !== null || cmDay(n.fim) !== null;
  const currentNode = nodes.find((n) => n.isCurrent) ?? null;
  const anchoredNode = currentNode && !dated(currentNode) ? currentNode : null;
  const landedCount = nodes.filter((n) => n.stateClass === "landed").length;
  const todayDay = cmDay(today);
  const geometry = {
    slug: cmStr(trail.slug) ?? "trail",
    goalLabel: cmStr(trail.goalLabel),
    causeLine: cmStr(trail.causeLine),
    verdict: cmStr(trail.verdict),
    janelaInicio,
    janelaFim,
    today,
    gargalo,
    refusal:
      todayDay === null
        ? { message: "the reading date does not parse: " + JSON.stringify(today), node: null }
        : cmValidate(janelaInicio, janelaFim, nodes),
    landedCount,
    total: nodes.length,
    nodeList: nodes.map(cmListItem),
    tray: nodes.filter((n) => !dated(n) && n !== anchoredNode).map(cmListItem),
    dateless: {
      count: nodes.filter((n) => !dated(n)).length,
      anchored: anchoredNode ? anchoredNode.name : null,
    },
    current: currentNode
      ? {
          name: currentNode.name,
          statusLabel: currentNode.statusLabel,
          stateClass: currentNode.stateClass,
          owner: currentNode.owner,
          gate: currentNode.gate,
          clock: currentNode.clock,
          anchored: currentNode === anchoredNode,
        }
      : null,
    retired: null,
    chart: null,
    views: null,
    coincide: false,
    defaultView: null,
  };
  if (geometry.refusal || todayDay === null) return geometry;
  const ws = cmDay(janelaInicio);
  const we = cmDay(janelaFim);
  if (nodes.length > 0 && landedCount === nodes.length) {
    const culminating = nodes.find((n) => n.isCulmination) ?? nodes[nodes.length - 1];
    const culminationDay =
      [culminating.pousadoEm, culminating.fim, culminating.inicio, culminating.deadlineAt]
        .map((value) => cmDay(value))
        .find((day) => day !== null) ?? we;
    geometry.retired = {
      from: cmDate(ws),
      culmination: cmDate(culminationDay),
      fraction: landedCount + " de " + nodes.length,
    };
    return geometry;
  }
  const chartNodes = nodes.filter((n) => dated(n) || n === anchoredNode);
  const spans = chartNodes.map((n) => cmSpan(n, we, todayDay));
  geometry.chart = chartNodes.map((n, i) => cmChartNode(n, spans[i], gargalo));
  let from = Math.min(ws, todayDay);
  let to = Math.max(we, todayDay);
  for (const s of spans) {
    if (s.form === "ancorado") continue;
    from = Math.min(from, s.start, s.ghostStart ?? s.start);
    to = Math.max(to, s.end, s.ghostEnd ?? s.end);
  }
  const nearFrom = todayDay - CM_NEAR_BEFORE;
  const nearTo = todayDay + CM_NEAR_AFTER;
  const near = cmView("perto", nearFrom, nearTo, spans, ws, we, todayDay);
  geometry.views = { perto: near, inteira: cmView("inteira", from, to, spans, ws, we, todayDay) };
  geometry.coincide = from >= nearFrom && to <= nearTo;
  geometry.defaultView = geometry.coincide || near.datedBars === 0 ? "inteira" : "perto";
  return geometry;
}
function caminhosGeometry(payload, today) {
  const bag = cmBag(payload);
  return (Array.isArray(bag.trails) ? bag.trails : []).map((trail) => caminhoGeometry(trail, today));
}
function caminhoActiveView(geometry, choice) {
  if (geometry.views === null || geometry.defaultView === null) return null;
  if (geometry.coincide) return "inteira";
  return choice === "perto" || choice === "inteira" ? choice : geometry.defaultView;
}
// The renderer: geometry in, markup out. It invents nothing: an
// absent field renders absent.
const CM_X0 = 290;
const CM_X1 = 985;
const CM_RULER = 44;
const CM_ROW = 26;
function cmEsc(text) {
  return String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}
function cmX(fraction) {
  return Math.round((CM_X0 + fraction * (CM_X1 - CM_X0)) * 10) / 10;
}
function cmWidth(a, b, min) {
  return Math.max(min, Math.round((b - a) * 10) / 10);
}
function cmShortDate(date) {
  const day = cmDay(date);
  return day === null ? String(date) : cmShortDay(day);
}
function cmClip(text, max) {
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}
function cmTag(fraction, xLeft, xRight, y, text, cls) {
  const leftward = fraction > 0.72;
  return '<text class="cm-tag' + (cls ? " " + cls : "") + '" x="' + (leftward ? xLeft - 7 : xRight + 7)
    + '" y="' + (y + 4) + '"' + (leftward ? ' text-anchor="end"' : "") + ">" + cmEsc(text) + "</text>";
}
function caminhoSvg(g, viewName) {
  const v = g.views[viewName];
  const rows = g.chart.length;
  const height = CM_RULER + rows * CM_ROW + 8;
  const rowY = (row) => CM_RULER + row * CM_ROW + CM_ROW / 2;
  const arrowId = "cm-arrow-" + g.slug.replace(/[^a-z0-9-]/gi, "") + "-" + viewName;
  const top = CM_RULER - 6;
  const chartHeight = rows * CM_ROW + 8;
  const parts = [];
  parts.push('<svg class="cm-chart" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 ' + height
    + '" data-view-name="' + viewName + '" role="img" aria-label="' + cmEsc(g.slug + ", " + viewName) + '">');
  parts.push('<defs><marker id="' + arrowId + '" viewBox="0 0 6 6" refX="5" refY="3" markerWidth="6"'
    + ' markerHeight="6" orient="auto"><path d="M0 0 L6 3 L0 6 Z" class="cm-arrowhead"/></marker></defs>');
  parts.push('<rect class="cm-outside" x="' + CM_X0 + '" y="' + top + '" width="' + (CM_X1 - CM_X0)
    + '" height="' + chartHeight + '"/>');
  if (v.windowX1 !== null && v.windowX2 !== null) {
    parts.push('<rect class="cm-window" x="' + cmX(v.windowX1) + '" y="' + top + '" width="'
      + cmWidth(cmX(v.windowX1), cmX(v.windowX2), 0) + '" height="' + chartHeight + '"/>');
  }
  for (const tick of v.ticks) {
    const x = cmX(tick.x);
    parts.push('<line class="cm-tick" x1="' + x + '" x2="' + x + '" y1="' + (CM_RULER - 26) + '" y2="' + (height - 2) + '"/>');
    parts.push('<text class="cm-tick-label" x="' + (x + 2) + '" y="14">' + cmEsc(tick.label) + "</text>");
  }
  if (v.counters.before) {
    parts.push('<text class="cm-counter" data-counter="before" x="' + CM_X0 + '" y="' + (CM_RULER - 12) + '">◂ '
      + v.counters.before + " antes</text>");
  }
  if (v.counters.after) {
    parts.push('<text class="cm-counter" data-counter="after" x="' + CM_X1 + '" y="' + (CM_RULER - 12)
      + '" text-anchor="end">' + v.counters.after + " depois ▸</text>");
  }
  for (const arrow of v.arrows) {
    const x1 = cmX(arrow.x1);
    const x2 = cmX(arrow.x2);
    const y1 = rowY(arrow.fromRow) + 5;
    const y2 = rowY(arrow.toRow) - 5;
    parts.push('<path class="cm-arrow" marker-end="url(#' + arrowId + ')" d="M' + x1 + " " + y1 + " C"
      + (x1 + 12) + " " + y1 + " " + (x2 - 12) + " " + y2 + " " + x2 + " " + y2 + '"/>');
  }
  g.chart.forEach((node, row) => {
    const item = v.items[row];
    const y = rowY(row);
    const title = "<title>" + cmEsc(node.name + " · " + node.statusLabel + (node.detail ? ": " + node.detail : "")) + "</title>";
    parts.push('<text class="cm-label' + (node.isCurrent ? " cm-label-current" : "") + '" x="6" y="' + (y + 4) + '">'
      + title + cmEsc(cmClip(node.name, 42)) + "</text>");
    if (item.extX1 !== null && item.extX2 !== null) {
      parts.push('<line class="cm-ext cm-' + node.stateClass + '" x1="' + cmX(item.extX1) + '" x2="' + cmX(item.extX2)
        + '" y1="' + y + '" y2="' + y + '"/>');
    }
    if (item.kind === "bar") {
      const x1 = cmX(item.x1);
      const x2 = cmX(item.x2);
      if (item.ghostX1 !== null && item.ghostX2 !== null) {
        parts.push('<rect class="cm-ghost" x="' + cmX(item.ghostX1) + '" y="' + (y - 8) + '" width="'
          + cmWidth(cmX(item.ghostX1), cmX(item.ghostX2), 2) + '" height="16"/>');
      }
      parts.push('<rect class="cm-bar cm-' + node.stateClass + (node.estimated ? " cm-estimated" : "") + '" x="' + x1
        + '" y="' + (y - 6) + '" width="' + cmWidth(x1, x2, 2) + '" height="12">' + title + "</rect>");
      if (item.fillX2 !== null) {
        parts.push('<rect class="cm-fill cm-' + node.stateClass + '" x="' + x1 + '" y="' + (y - 6) + '" width="'
          + cmWidth(x1, cmX(item.fillX2), 1) + '" height="12"/>');
      }
      if (item.capStart) {
        parts.push('<path class="cm-cap" d="M' + (x1 + 6) + " " + (y - 8) + " L" + x1 + " " + y + " L" + (x1 + 6) + " " + (y + 8) + '"/>');
      }
      if (item.capEnd) {
        parts.push('<path class="cm-cap" d="M' + (x2 - 6) + " " + (y - 8) + " L" + x2 + " " + y + " L" + (x2 - 6) + " " + (y + 8) + '"/>');
      }
      if (node.blocked) parts.push(cmTag(item.x2, x1, x2, y, CM_LABELS.blocked, "cm-tag-blocked"));
      const tags = [];
      if (node.continuous) tags.push(CM_LABELS.continuous);
      if (node.estimated) tags.push(CM_LABELS.estimated);
      if (tags.length) parts.push(cmTag(item.x2, x1, x2 + (node.blocked ? 64 : 0), y, tags.join(" · "), ""));
    }
    if (item.kind === "marco") {
      const x = cmX(item.x);
      const tone = node.landed ? "landed" : node.overdue ? "overdue" : node.stateClass;
      parts.push('<path class="cm-marco cm-' + tone + (node.horizon && !node.landed ? " cm-open" : "") + '" d="M' + x + " "
        + (y - 7) + " L" + (x + 7) + " " + y + " L" + x + " " + (y + 7) + " L" + (x - 7) + " " + y + ' Z">' + title + "</path>");
      const tags = [];
      if (node.horizon) tags.push(CM_LABELS.horizon);
      if (node.estimated) tags.push(CM_LABELS.estimated);
      if (node.blocked) tags.push(CM_LABELS.blocked);
      if (tags.length) parts.push(cmTag(item.x, x - 4, x + 4, y, tags.join(" · "), node.blocked ? "cm-tag-blocked" : ""));
    }
    if (item.kind === "ancorado" && item.x !== null) {
      const x = cmX(item.x);
      parts.push('<path class="cm-anchor cm-' + node.stateClass + '" d="M' + (x - 6) + " " + (y - 7) + " L" + (x + 6) + " "
        + (y - 7) + " L" + x + " " + (y + 6) + ' Z">' + title + "</path>");
      parts.push(cmTag(item.x, x - 2, x + 2, y, node.name + " · " + node.statusLabel + " · " + CM_LABELS.dateless,
        "cm-anchor-label"));
    }
    if (node.gargaloHeld && v.todayX !== null) {
      parts.push('<rect class="cm-gargalo-mark" x="' + (cmX(v.todayX) - 2) + '" y="' + (y - 11) + '" width="4" height="22">'
        + "<title>gargalo" + (g.gargalo && g.gargalo.nome ? ": " + cmEsc(g.gargalo.nome) : "") + "</title></rect>");
    }
  });
  if (v.todayX !== null) {
    const x = cmX(v.todayX);
    parts.push('<line class="cm-today" x1="' + x + '" x2="' + x + '" y1="' + (CM_RULER - 26) + '" y2="' + (height - 2) + '"/>');
    parts.push('<text class="cm-today-label" x="' + (x + 3) + '" y="' + (CM_RULER - 12) + '">' + CM_LABELS.today + "</text>");
  }
  parts.push("</svg>");
  return parts.join("");
}
function cmGargaloHtml(g) {
  const fields = [["desde", g.desde], ["até", g.ate], ["dono", g.dono], ["segura", g.segura],
    ["custo", g.custo], ["aparições", g.aparicoes]].filter((field) => field[1]);
  return '<div class="cm-gargalo' + (g.active ? "" : " cm-resolved") + '">'
    + "<div><strong>gargalo" + (g.nome ? ": " + cmEsc(g.nome) : "") + "</strong>"
    + (g.estado ? ' <span class="meta">(' + cmEsc(g.estado) + ")</span>" : "") + "</div>"
    + (fields.length ? '<div class="meta">' + fields.map((field) => field[0] + " " + cmEsc(field[1])).join(" · ") + "</div>" : "")
    + (g.administrar.length ? '<div class="meta">administrar: ' + g.administrar.map(cmEsc).join("; ") + "</div>" : "")
    + (g.eliminar.length ? '<div class="meta">eliminar: ' + g.eliminar.map(cmEsc).join("; ") + "</div>" : "")
    + "</div>";
}
function caminhoTrailHtml(g, choice) {
  const view = caminhoActiveView(g, choice);
  let out = '<section class="cm-trail" data-slug="' + cmEsc(g.slug) + '"'
    + (view ? ' data-view="' + view + '"' : "")
    + (g.retired ? ' data-retired="true"' : "")
    + (g.refusal ? ' data-refused="true"' : "") + ">";
  out += "<h2>" + cmEsc(g.slug) + (g.goalLabel ? ' <span class="meta">· ' + cmEsc(g.goalLabel) + "</span>" : "") + "</h2>";
  if (g.causeLine) out += '<p class="cm-cause">' + cmEsc(g.causeLine) + "</p>";
  if (g.refusal) {
    out += '<div class="cm-refusal">This trail does not render: ' + cmEsc(g.refusal.message)
      + (g.refusal.node ? " (node: <strong>" + cmEsc(g.refusal.node) + "</strong>)" : "") + "</div>";
    if (g.verdict) out += '<p class="cm-verdict">' + cmEsc(g.verdict) + "</p>";
    return out + "</section>";
  }
  if (g.gargalo) out += cmGargaloHtml(g.gargalo);
  if (g.retired) {
    out += '<div class="cm-retired"><div class="cm-band"><span>' + cmShortDate(g.retired.from) + " → "
      + cmShortDate(g.retired.culmination) + "</span><span>" + cmEsc(g.retired.fraction) + " pousados</span>"
      + "<span>culminação " + cmShortDate(g.retired.culmination) + "</span></div>"
      + '<details class="cm-retired-nodes"><summary>' + g.total + " nós</summary><ol>"
      + g.nodeList.map((n) => "<li>" + cmEsc(n.name) + ' <span class="meta">' + cmEsc(n.statusLabel) + "</span></li>").join("")
      + "</ol></details></div>";
  } else if (view) {
    if (!g.coincide) {
      out += '<div class="cm-toggle" role="group">' + [CM_LABELS.near, CM_LABELS.whole].map((name) =>
        '<button type="button" data-trail="' + cmEsc(g.slug) + '" data-view-choice="' + name + '" aria-pressed="'
        + (name === view ? "true" : "false") + '">' + name + "</button>").join("") + "</div>";
    }
    out += '<div class="cm-view">' + caminhoSvg(g, view) + "</div>";
    if (g.current) {
      out += '<p class="cm-current-line">agora: <strong>' + cmEsc(g.current.name) + "</strong> · "
        + cmEsc(g.current.statusLabel)
        + (g.current.owner ? " · " + cmEsc(g.current.owner) : "")
        + (g.current.gate ? " · " + cmEsc(g.current.gate) : "")
        + (g.current.clock ? " · " + cmEsc(g.current.clock) : "") + "</p>";
    }
    if (g.tray.length) {
      out += '<div class="cm-tray"><div class="cm-tray-title">' + CM_LABELS.tray + "</div><ul>"
        + g.tray.map((n) => '<li data-node="' + cmEsc(n.id) + '">' + cmEsc(n.name) + ' <span class="meta">'
          + cmEsc(n.statusLabel) + "</span></li>").join("") + "</ul></div>";
    }
  }
  if (g.verdict) out += '<p class="cm-verdict">' + cmEsc(g.verdict) + "</p>";
  if (!g.retired && g.dateless.anchored) {
    out += '<p class="meta cm-dateless">sem data: ' + g.dateless.count + ", entre eles " + cmEsc(g.dateless.anchored)
      + ", ancorado na linha de " + CM_LABELS.today + "</p>";
  }
  return out + "</section>";
}
function caminhosSourceLineHtml(data) {
  const path = "<code>" + cmEsc(data.recordsPath) + "</code>";
  if (data.status === "missing") return "source: " + path + " · no records file";
  if (data.status === "refused") return "source: " + path + " · refused";
  return "source: " + path + ' · composedAt <strong class="cm-composed">' + cmEsc(data.composedAt) + "</strong>"
    + " (the age of the data, not the serving instant) · composed records, not the log fold";
}
function caminhosBodyHtml(data, today, choices) {
  if (data.status === "missing") {
    return '<p class="cm-empty" data-state="missing">No records file at <code>' + cmEsc(data.recordsPath)
      + "</code>: no trails are claimed.</p>";
  }
  if (data.status === "refused") {
    return '<p class="cm-refused" data-state="refused">The records file at <code>' + cmEsc(data.recordsPath)
      + "</code> does not read: " + cmEsc(data.reason) + "</p>";
  }
  const geometries = caminhosGeometry(data, today);
  if (!geometries.length) {
    return '<p class="cm-empty" data-state="no-trails">The records file at <code>' + cmEsc(data.recordsPath)
      + "</code> carries no trails.</p>";
  }
  return geometries.map((g) => caminhoTrailHtml(g, choices ? choices[g.slug] : undefined)).join("");
}
`;
