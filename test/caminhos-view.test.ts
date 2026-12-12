import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CAMINHOS_SCRIPT,
  caminhoActiveView,
  caminhoGeometry,
  caminhosGeometry,
  type TrailGeometry,
  type ViewName,
} from "../src/caminhos-view.ts";

// The trails reading. The seed fixture is the coordinator's
// caminhos.json as composed on 2026-12-12 (the three panel payloads);
// the synthetic trails pin each rule of the approved geometry. The
// reading date is 2026-12-12 throughout unless a test says otherwise.

const SEED = JSON.parse(readFileSync(new URL("./fixtures/caminhos-seed.json", import.meta.url), "utf8"));
const TODAY = "2026-12-12";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const S: Loose = new Function(
  `${CAMINHOS_SCRIPT}\nreturn { caminhosGeometry, caminhoGeometry, caminhoActiveView, caminhoTrailHtml, caminhosBodyHtml };`,
)();

function trail(slug: string, janelaInicio: string, janelaFim: string, nodes: unknown[]): Record<string, unknown> {
  return { slug, janelaInicio, janelaFim, verdict: "veredito de " + slug, nodes };
}
function node(id: string, fields: Record<string, unknown>): Record<string, unknown> {
  return { id, ticket: id, title: "Nó " + id, status: "na_fila", owner: "Time", janelaFonte: "decidida", ...fields };
}
function dayNum(date: string): number {
  return Math.round(Date.parse(date + "T00:00:00Z") / 86400000);
}
function pos(g: TrailGeometry, view: ViewName, date: string, offset: number): number {
  const v = g.views![view];
  return Math.round(((dayNum(date) + offset) - dayNum(v.from)) / v.span * 10000) / 10000;
}
function itemOf(g: TrailGeometry, view: ViewName, id: string) {
  return g.views![view].items[g.chart!.findIndex((c) => c.id === id)];
}
function chartOf(g: TrailGeometry, id: string) {
  return g.chart!.find((c) => c.id === id)!;
}

const FILLS = trail("fills", "2026-12-01", "2026-12-20", [
  node("a", { inicio: "2026-12-02", fim: "2026-12-04", status: "pousado" }),
  node("p50", { inicio: "2026-12-05", fim: "2026-12-14", status: "em_curso", progresso: 0.5 }),
  node("pnow", { inicio: "2026-12-10", fim: "2026-12-16", status: "em_curso" }),
  node("plate", { inicio: "2026-12-03", fim: "2026-12-06", status: "em_curso" }),
  node("q", { inicio: "2026-12-14", fim: "2026-12-18" }),
  node("p40", { inicio: "2026-12-05", fim: "2026-12-14", status: "em_curso", progresso: 40 }),
]);
const MARKS = trail("marks", "2026-12-01", "2026-12-20", [
  node("est", { tipo: "barra", inicio: "2026-12-13", fim: "2026-12-15", janelaFonte: "estimada" }),
  node("hor", { tipo: "marco", fim: "2026-12-18", janelaFonte: "horizonte" }),
  node("late", { tipo: "marco", fim: "2026-12-05" }),
  node("done", { tipo: "marco", fim: "2026-12-03", status: "pousado" }),
  node("cont", { tipo: "barra", inicio: "2026-12-08", status: "em_curso" }),
  node("closed", { inicio: "2026-12-02", fim: "2026-12-04", status: "pousado", pousadoEm: "2026-12-06" }),
]);
const FORMS = trail("forms", "2026-12-01", "2026-12-20", [
  node("a", { inicio: "2026-12-02", fim: "2026-12-04" }),
  node("b", { fim: "2026-12-06" }),
  node("c", { tipo: "marco", inicio: "2026-12-07", fim: "2026-12-08" }),
  node("d", { tipo: "barra", fim: "2026-12-09" }),
]);
const TRAY = trail("tray", "2026-12-01", "2026-12-20", [
  node("a", { inicio: "2026-12-11", fim: "2026-12-13", status: "em_curso" }),
  node("b", { janelaFonte: undefined }),
  node("c", { janelaFonte: undefined, isCurrent: true, status: "bloqueado" }),
]);
const OLD = trail("old", "2026-11-01", "2026-11-20", [
  node("x", { inicio: "2026-11-03", fim: "2026-11-05", status: "pousado" }),
  node("y", { inicio: "2026-11-10", fim: "2026-11-12" }),
]);
const FRESH = trail("fresh", "2026-12-01", "2026-12-31", [
  node("a", { inicio: "2026-12-11", fim: "2026-12-13", status: "em_curso" }),
]);
const SHORT = trail("short", "2026-12-11", "2026-12-15", [
  node("a", { inicio: "2026-12-11", fim: "2026-12-12", status: "em_curso" }),
]);
const COUNTERS = trail("counters", "2026-11-20", "2026-12-31", [
  node("m1", { tipo: "marco", fim: "2026-11-25", status: "pousado" }),
  node("m2", { tipo: "marco", fim: "2026-11-28", status: "pousado" }),
  node("bar", { inicio: "2026-12-11", fim: "2026-12-13", status: "em_curso" }),
  node("m3", { tipo: "marco", fim: "2026-12-12" }),
  node("m4", { tipo: "marco", fim: "2026-12-25" }),
]);
const BLOCKED = trail("blocked", "2026-12-01", "2026-12-31", [
  node("b", { inicio: "2026-12-11", fim: "2026-12-14", status: "bloqueado" }),
]);
const REFUSALS = {
  trails: [
    trail("bad-window", "2026-12-10", "2026-12-01", [node("a", { inicio: "2026-12-02", fim: "2026-12-03" })]),
    trail("bad-bar", "2026-12-01", "2026-12-20", [node("r", { inicio: "2026-12-10", fim: "2026-12-05" })]),
    trail("no-fonte", "2026-12-01", "2026-12-20", [node("s", { inicio: "2026-12-03", fim: "2026-12-05", janelaFonte: undefined })]),
    FRESH,
  ],
};
const GARBAGE = {
  trails: [null, { slug: "z" }, { slug: "w", janelaInicio: "2026-12-01", janelaFim: "2026-12-05", nodes: "nope" }],
};
const SYNTHETIC = { trails: [FILLS, MARKS, FORMS, TRAY, OLD, FRESH, SHORT, COUNTERS, BLOCKED] };

function sections(html: string): string[] {
  return html.split("<section ").slice(1);
}

test("the seeded records: critico retired, maquina whole with its current node anchored, firma near with its tray", () => {
  const [critico, maquina, firma] = caminhosGeometry(SEED, TODAY);
  assert.equal(critico.slug, "caminho-critico");
  assert.deepEqual(critico.retired, { from: "2026-11-24", culmination: "2026-11-27", fraction: "10 de 10" });
  assert.equal(critico.views, null);
  assert.equal(maquina.slug, "caminho-maquina");
  assert.equal(maquina.refusal, null);
  assert.equal(maquina.retired, null);
  assert.equal(maquina.views!.perto.datedBars, 0);
  assert.equal(maquina.defaultView, "inteira");
  assert.equal(maquina.views!.inteira.datedBars, 3);
  assert.deepEqual(maquina.views!.inteira.counters, { before: 0, after: 0 });
  assert.equal(maquina.views!.inteira.from, "2026-11-25");
  assert.equal(maquina.views!.inteira.to, "2026-12-12");
  const anchored = itemOf(maquina, "inteira", "segundo-ensaio-guia");
  assert.equal(anchored.kind, "ancorado");
  assert.equal(anchored.x, maquina.views!.inteira.todayX);
  assert.deepEqual(maquina.tray, []);
  assert.deepEqual(maquina.dateless, { count: 1, anchored: "Segundo ensaio do guia verde" });
  assert.equal(maquina.verdict, "5 de 7 pousados; hoje fora da janela, 1 nó sem data.");
  assert.equal(chartOf(maquina, "segundo-ensaio-guia").gargaloHeld, true);
  assert.equal(firma.slug, "caminho-firma");
  assert.equal(firma.defaultView, "perto");
  assert.equal(firma.views!.perto.datedBars, 2);
  assert.deepEqual(firma.views!.perto.counters, { before: 3, after: 1 });
  assert.deepEqual(firma.tray.map((n) => n.id), ["primeira-firma-trial"]);
  assert.equal(firma.verdict, "3 de 7 pousados; hoje a 23% da janela, 1 nó sem data.");
});

test("the seeded records rendered: the band, the anchored marker, the tray, the counters, the gargalo", () => {
  const html = S.caminhosBodyHtml({ status: "ok", recordsPath: "/x/caminhos.json", composedAt: SEED.composedAt, trails: SEED.trails }, TODAY, {});
  const [critico, maquina, firma] = sections(html);
  assert.match(critico, /data-retired="true"/);
  assert.match(critico, /10 de 10 pousados/);
  assert.match(critico, /culminação 27 nov/);
  assert.match(critico, /cm-gargalo cm-resolved/);
  assert.equal(critico.split("<li>").length - 1, 10);
  assert.doesNotMatch(critico, /<svg/);
  assert.match(maquina, /data-view="inteira"/);
  assert.match(maquina, /Segundo ensaio do guia verde · na fila · sem data nos registros/);
  assert.doesNotMatch(maquina, /class="cm-tray"/);
  assert.doesNotMatch(maquina, /data-counter/);
  assert.match(maquina, /cm-gargalo-mark/);
  assert.match(maquina, /sem data: 1, entre eles Segundo ensaio do guia verde, ancorado na linha de hoje/);
  assert.match(firma, /data-view="perto"/);
  assert.match(firma, /class="cm-tray"><div class="cm-tray-title">Sem data nos registros<\/div><ul><li data-node="primeira-firma-trial">/);
  assert.match(firma, /◂ 3 antes/);
  assert.match(firma, /1 depois ▸/);
  assert.match(firma, />hoje</);
});

test("node forms: a tipo in the payload wins, otherwise two dates make a bar and one a milestone", () => {
  const g = caminhoGeometry(FORMS, TODAY);
  assert.deepEqual(g.chart!.map((c) => c.form), ["barra", "marco", "marco", "barra"]);
});

test("fills: landed whole, in progress to the measured progresso or to today and never past it, queued outline", () => {
  const g = caminhoGeometry(FILLS, TODAY);
  const a = itemOf(g, "inteira", "a");
  assert.equal(a.fillX2, a.x2);
  assert.equal(itemOf(g, "inteira", "p50").fillX2, pos(g, "inteira", "2026-12-05", 5));
  assert.equal(chartOf(g, "p40").progress, 0.4);
  assert.equal(itemOf(g, "inteira", "pnow").fillX2, g.views!.inteira.todayX);
  const late = itemOf(g, "inteira", "plate");
  assert.equal(late.fillX2, late.x2);
  assert.equal(itemOf(g, "inteira", "q").fillX2, null);
});

test("the overdue bar extends a dashed segment from its fim to the today line", () => {
  const g = caminhoGeometry(FILLS, TODAY);
  const late = itemOf(g, "inteira", "plate");
  assert.equal(chartOf(g, "plate").overdue, true);
  assert.equal(late.extX1, pos(g, "inteira", "2026-12-06", 1));
  assert.equal(late.extX2, g.views!.inteira.todayX);
  assert.match(S.caminhoTrailHtml(g, "inteira"), /class="cm-ext cm-progress"/);
});

test("marks: estimated dashed, horizon open, overdue milestone red, landed full, continuous to the window's end, landed bar at pousadoEm", () => {
  const g = caminhoGeometry(MARKS, TODAY);
  assert.equal(chartOf(g, "est").estimated, true);
  assert.equal(chartOf(g, "hor").horizon, true);
  assert.equal(chartOf(g, "late").overdue, true);
  assert.equal(chartOf(g, "hor").overdue, false);
  assert.equal(chartOf(g, "cont").continuous, true);
  assert.equal(itemOf(g, "inteira", "cont").x2, pos(g, "inteira", "2026-12-20", 1));
  const closed = itemOf(g, "inteira", "closed");
  assert.equal(closed.x2, pos(g, "inteira", "2026-12-06", 1));
  assert.equal(closed.ghostX1, pos(g, "inteira", "2026-12-02", 0));
  assert.equal(closed.ghostX2, pos(g, "inteira", "2026-12-04", 1));
  const html = S.caminhoTrailHtml(g, "inteira");
  assert.match(html, /cm-bar cm-queued cm-estimated/);
  assert.match(html, /estimativa/);
  assert.match(html, /cm-marco cm-queued cm-open/);
  assert.match(html, /horizonte/);
  assert.match(html, /cm-marco cm-overdue/);
  assert.match(html, /cm-marco cm-landed/);
  assert.match(html, /contínuo/);
  assert.match(html, /cm-ghost/);
});

test("the tray holds exactly the dateless nodes; the dateless current node anchors at today and leaves the tray", () => {
  const g = caminhoGeometry(TRAY, TODAY);
  assert.deepEqual(g.tray.map((n) => n.id), ["b"]);
  assert.deepEqual(g.chart!.map((c) => [c.id, c.form]), [["a", "barra"], ["c", "ancorado"]]);
  assert.deepEqual(g.dateless, { count: 2, anchored: "Nó c" });
  for (const view of ["perto", "inteira"] as const) {
    assert.equal(itemOf(g, view, "c").x, g.views![view].todayX);
  }
  const html = S.caminhoTrailHtml(g, undefined);
  const tray = html.slice(html.indexOf('class="cm-tray"'), html.indexOf('class="cm-verdict"'));
  assert.match(tray, /Nó b/);
  assert.doesNotMatch(tray, /Nó c/);
  assert.match(html, /Nó c · bloqueado · sem data nos registros/);
  assert.match(html, /agora: <strong>Nó c<\/strong> · bloqueado/);
});

test("the near and whole views: today minus 2 to today plus 7, and the stored window taking in today", () => {
  const g = caminhoGeometry(OLD, TODAY);
  assert.equal(g.views!.perto.from, "2026-12-10");
  assert.equal(g.views!.perto.to, "2026-12-19");
  assert.equal(g.views!.perto.span, 10);
  assert.equal(g.views!.inteira.from, "2026-11-01");
  assert.equal(g.views!.inteira.to, "2026-12-12");
});

test("the default rule both ways, and the reader's toggle overriding it both ways", () => {
  const old = caminhoGeometry(OLD, TODAY);
  const fresh = caminhoGeometry(FRESH, TODAY);
  assert.equal(old.views!.perto.datedBars, 0);
  assert.equal(old.defaultView, "inteira");
  assert.equal(fresh.defaultView, "perto");
  assert.equal(caminhoActiveView(old, undefined), "inteira");
  assert.equal(caminhoActiveView(old, "perto"), "perto");
  assert.equal(caminhoActiveView(fresh, undefined), "perto");
  assert.equal(caminhoActiveView(fresh, "inteira"), "inteira");
  assert.match(S.caminhoTrailHtml(old, undefined), /data-view="inteira"[\s\S]*data-view-name="inteira"/);
  assert.match(S.caminhoTrailHtml(old, "perto"), /data-view="perto"[\s\S]*data-view-name="perto"/);
  assert.match(S.caminhoTrailHtml(fresh, "inteira"), /data-view="inteira"[\s\S]*data-view-name="inteira"/);
  assert.match(S.caminhoTrailHtml(fresh, undefined), /data-view-choice="perto" aria-pressed="true"/);
});

test("views that coincide carry no toggle", () => {
  const g = caminhoGeometry(SHORT, TODAY);
  assert.equal(g.coincide, true);
  assert.equal(caminhoActiveView(g, "perto"), "inteira");
  assert.doesNotMatch(S.caminhoTrailHtml(g, undefined), /data-view-choice/);
});

test("the near view counts the out-of-view steps on its edges, never a silent disappearance", () => {
  const g = caminhoGeometry(COUNTERS, TODAY);
  assert.deepEqual(g.views!.perto.counters, { before: 2, after: 1 });
  assert.deepEqual(g.views!.inteira.counters, { before: 0, after: 0 });
  const html = S.caminhoTrailHtml(g, "perto");
  assert.match(html, /data-counter="before"[^>]*>◂ 2 antes/);
  assert.match(html, /data-counter="after"[^>]*>1 depois ▸/);
});

test("a blocked node carries the label bloqueado on its own bar", () => {
  const g = caminhoGeometry(BLOCKED, TODAY);
  assert.equal(caminhoActiveView(g, undefined), "perto");
  assert.match(S.caminhoTrailHtml(g, undefined), /class="cm-tag cm-tag-blocked"[^>]*>bloqueado</);
});

test("validation refusals are readings: each refused trail named with its node, the others render", () => {
  const [badWindow, badBar, noFonte, fine] = caminhosGeometry(REFUSALS, TODAY);
  assert.match(badWindow.refusal!.message, /^the window ends before it starts/);
  assert.equal(badWindow.refusal!.node, null);
  assert.match(badBar.refusal!.message, /^a bar ends before it starts/);
  assert.equal(badBar.refusal!.node, "Nó r");
  assert.equal(noFonte.refusal!.message, "a dated node carries no janelaFonte");
  assert.equal(noFonte.refusal!.node, "Nó s");
  assert.equal(fine.refusal, null);
  const html = S.caminhosBodyHtml({ status: "ok", recordsPath: "/x", composedAt: "now", trails: REFUSALS.trails }, TODAY, {});
  assert.equal(html.split('class="cm-refusal"').length - 1, 3);
  assert.match(html, /node: <strong>Nó r<\/strong>/);
  assert.match(html, /data-slug="fresh" data-view="perto">[\s\S]*<svg/);
});

test("the renderer never throws: garbage trails render as refusals or empty charts", () => {
  const html = S.caminhosBodyHtml({ status: "ok", recordsPath: "/x", composedAt: "now", trails: GARBAGE.trails }, TODAY, {});
  assert.equal(sections(html).length, 3);
  assert.match(html, /the window does not parse/);
  assert.match(S.caminhosBodyHtml({ status: "missing", recordsPath: "/x/caminhos.json" }, TODAY, {}), /data-state="missing"/);
  assert.match(S.caminhosBodyHtml({ status: "refused", recordsPath: "/x", reason: "bad" }, TODAY, {}), /data-state="refused"/);
});

test("the pin: the script's mirror derives exactly what the typed core derives, on the same payloads", () => {
  for (const payload of [SEED, SYNTHETIC, REFUSALS, GARBAGE]) {
    for (const today of [TODAY, "2026-11-26", "2027-02-10", "not-a-date"]) {
      const typed = caminhosGeometry(payload, today);
      assert.deepEqual(S.caminhosGeometry(payload, today), typed);
      for (const g of typed) {
        for (const choice of [undefined, "perto", "inteira"]) {
          assert.equal(S.caminhoActiveView(g, choice), caminhoActiveView(g, choice));
        }
      }
    }
  }
});
