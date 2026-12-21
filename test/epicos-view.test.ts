import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EPICOS_LEGEND, EPICOS_SCRIPT, epicosBoard, type EpicoRow } from "../src/epicos-view.ts";
import { renderEpicosHtml, type EpicosSource } from "../src/epicos-page.ts";

// The epics board. The fixture follows the brief's stated shape
// (slug, name, descricaoBreve, total and the five states, motivo,
// opcoes with dono); one more row is written in the stored panel
// vocabulary the seeded epicos.json carries (epico, nome, descricao,
// no total), so the mapping is pinned too.

const FIXTURE = JSON.parse(readFileSync(new URL("./fixtures/epicos-fixture.json", import.meta.url), "utf8"));
const PATH = "/state/epicos.json";

function source(file: Record<string, unknown>): EpicosSource {
  return {
    recordsPath: PATH,
    status: "ok",
    reason: null,
    composedAt: file.composedAt as string,
    verdict: file.verdict as string,
    rows: file.rows as unknown[],
  };
}
function withRows(rows: unknown[]): EpicosSource {
  return source({ composedAt: "2026-12-12T20:00:00Z", verdict: "v", rows });
}
function row(slug: string, fields: Record<string, unknown>): Record<string, unknown> {
  return { slug, name: "Epico " + slug, ...fields };
}

const STORED_ROW = {
  ativas: 1, descricao: "As telas do dono, na web e no iOS", epico: "app-dono", estacionadas: 0, fila: 0,
  motivo: null, nome: "App do dono", opcoes: [], pousadas: 64, pousos: 64, tokens: 0, turnos: 0,
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const S: Loose = new Function(`${EPICOS_SCRIPT}\nreturn { epicosBoard, epicosBodyHtml, epicoRowHtml, epicosSourceLineHtml };`)();

function rowOf(slug: string, rows: EpicoRow[]): EpicoRow {
  return rows.find((r) => r.slug === slug)!;
}
function rowHtml(html: string, slug: string): string {
  const start = html.indexOf(`data-slug="${slug}"`);
  const next = html.indexOf('<div class="ep-row"', start);
  return html.slice(start, next === -1 ? undefined : next);
}

test("the bar: pousadas over total, all-landed at 100, total zero as no fronts, the percent floored", () => {
  const board = epicosBoard(source(FIXTURE));
  assert.equal(board.status, "ok");
  const sofia = rowOf("sofia-intake", board.rows);
  assert.deepEqual([sofia.fraction, sofia.percent, sofia.width, sofia.barText], [0.6, 60, 60, "12/20 pousadas · 60%"]);
  const done = rowOf("receita-checkout", board.rows);
  assert.deepEqual([done.fraction, done.percent, done.width, done.barText], [1, 100, 100, "6/6 pousadas · 100%"]);
  const zero = rowOf("lancamento", board.rows);
  assert.deepEqual([zero.fraction, zero.percent, zero.width, zero.barText], [null, null, 0, "0/0 · no fronts"]);
  const near = epicosBoard(withRows([row("near", { total: 300, pousadas: 299 })])).rows[0];
  assert.deepEqual([near.fraction, near.percent, near.width, near.barText], [0.9967, 99, 99.67, "299/300 pousadas · 99%"]);
  const html = S.epicosBodyHtml(source(FIXTURE));
  assert.match(rowHtml(html, "sofia-intake"), /class="ep-fill" style="width:60%"/);
  assert.match(rowHtml(html, "receita-checkout"), /style="width:100%".*6\/6 pousadas · 100%/);
  assert.match(rowHtml(html, "lancamento"), /style="width:0%".*0\/0 · no fronts/);
});

test("the counts render as stored; a state the row does not carry renders absent, never as zero", () => {
  const board = epicosBoard(source(FIXTURE));
  assert.deepEqual(rowOf("sofia-intake", board.rows).counts, [
    { key: "pousadas", value: 12 }, { key: "fila", value: 4 }, { key: "ativas", value: 1 },
    { key: "estacionadas", value: 1 }, { key: "baixadas", value: 2 }, { key: "total", value: 20 },
  ]);
  const guia = rowOf("guia-conexao", board.rows);
  assert.deepEqual(guia.counts.map((c) => c.key), ["pousadas", "fila", "ativas", "total"]);
  const html = rowHtml(S.epicosBodyHtml(source(FIXTURE)), "guia-conexao");
  assert.match(html, /data-state="fila">fila 1</);
  assert.doesNotMatch(html, /data-state="estacionadas"|data-state="baixadas"/);
  assert.equal(epicosBoard(source(FIXTURE)).derivedTotals, false, "every fixture row carries its total");
});

test("the verdict line stands verbatim at the board's head", () => {
  const board = epicosBoard(source(FIXTURE));
  assert.equal(board.verdict, FIXTURE.verdict);
  const html = S.epicosBodyHtml(source(FIXTURE));
  assert.ok(html.startsWith(`<p class="ep-verdict">${FIXTURE.verdict}</p>`));
});

test("the motivo and the opcoes with their donos stand on the rows that carry them and nowhere else", () => {
  const html = S.epicosBodyHtml(source(FIXTURE));
  const sofia = rowHtml(html, "sofia-intake");
  assert.ok(sofia.includes(`<div class="ep-motivo" data-motivo="true">${FIXTURE.rows[0].motivo}</div>`));
  assert.ok(sofia.includes('<li><span class="ep-dono">coordenadora</span>: A coordenadora admite as frentes do topo do epico, com preco</li>'));
  assert.ok(sofia.includes('<li><span class="ep-dono">George</span>: George escolhe quais frentes do topo sobem primeiro</li>'));
  assert.ok(rowHtml(html, "guia-conexao").includes('<span class="ep-dono">Meta</span>: Aguardar a decisao da Meta sobre a submissao'));
  for (const slug of ["receita-checkout", "lancamento"]) {
    assert.doesNotMatch(rowHtml(html, slug), /ep-motivo|ep-opcoes/);
  }
  assert.equal(html.split('data-motivo="true"').length - 1, 2);
  const plain = epicosBoard(withRows([row("a", { pousadas: 1, motivo: "  ", opcoes: ["texto solto"] })])).rows[0];
  assert.equal(plain.motivo, null, "a blank motivo renders absent");
  assert.deepEqual(plain.opcoes, [{ dono: null, texto: "texto solto" }]);
});

test("the stored order is the rendered order; the view never sorts", () => {
  const slugs = FIXTURE.rows.map((r: { slug: string }) => r.slug);
  assert.deepEqual(epicosBoard(source(FIXTURE)).rows.map((r) => r.slug), slugs);
  const reversed = { ...FIXTURE, rows: [...FIXTURE.rows].reverse() };
  const html = S.epicosBodyHtml(source(reversed));
  assert.deepEqual([...html.matchAll(/data-slug="([^"]+)"/g)].map((m) => m[1]), [...slugs].reverse());
  assert.deepEqual([...html.matchAll(/data-position="(\d+)"/g)].map((m) => m[1]), ["1", "2", "3", "4"]);
});

test("the stored panel vocabulary maps: epico, nome, descricao, the bar over the carried states, the legend named", () => {
  const board = epicosBoard(withRows([STORED_ROW]));
  const r = board.rows[0];
  assert.deepEqual([r.slug, r.nome, r.descricao, r.total, r.totalCarried], ["app-dono", "App do dono", "As telas do dono, na web e no iOS", 65, false]);
  assert.deepEqual([r.percent, r.width, r.barText], [98, 98.46, "64/65 pousadas · 98%"]);
  assert.deepEqual(r.extras, [{ key: "pousos", value: 64 }, { key: "turnos", value: 0 }, { key: "tokens", value: 0 }]);
  assert.equal(r.motivo, null);
  assert.equal(board.derivedTotals, true);
  const html = S.epicosBodyHtml(withRows([STORED_ROW]));
  assert.ok(html.includes(`<p class="ep-legend">${EPICOS_LEGEND}</p>`));
  assert.match(html, /<div class="ep-extras">pousos 64 · turnos 0 · tokens 0<\/div>/);
  assert.doesNotMatch(html, /data-state="baixadas"|data-state="total"/);
});

const REFUSALS: Array<[string, unknown[], string, string]> = [
  ["no slug", [row("a", { pousadas: 1 }), { name: "Sem slug", pousadas: 2 }], "row 2 (Sem slug)", "row 2 (Sem slug): the row carries no slug"],
  ["short of total", [row("a", { total: 10, pousadas: 2, fila: 2, ativas: 2, estacionadas: 2, baixadas: 1 })], "row 1 (a)", "row 1 (a): the states sum to 9 but total reads 10"],
  ["exceeding total", [row("a", { total: 5, pousadas: 2, fila: 2, ativas: 2, estacionadas: 0, baixadas: 0 })], "row 1 (a)", "row 1 (a): the states sum to 6 but total reads 5"],
  ["partial over total", [row("a", { total: 3, pousadas: 2, fila: 2 })], "row 1 (a)", "row 1 (a): the carried states sum to 4, exceeding total 3"],
  ["not a whole count", [row("a", { pousadas: "7" })], "row 1 (a)", 'row 1 (a): pousadas is not a whole count ("7")'],
  ["motivo not text", [row("a", { motivo: 3 })], "row 1 (a)", "row 1 (a): motivo is not text"],
  ["opcao malformed", [row("a", { opcoes: [{ dono: "George" }] })], "row 1 (a)", "row 1 (a): opcao 1 is neither text nor { texto, dono }"],
  ["repeated slug", [row("a", {}), row("b", {}), row("a", {})], "row 3 (a)", "row 3 (a): the slug repeats row 1"],
  ["not an object", [row("a", {}), 7], "row 2", "row 2: the row is not an object"],
];

test("validation refusals are readings: each names the offending row, and no board is drawn", () => {
  for (const [name, rows, label, reason] of REFUSALS) {
    const board = epicosBoard(withRows(rows));
    assert.equal(board.status, "refused", name);
    assert.deepEqual(board.refusal, { row: label, reason }, name);
    assert.deepEqual(board.rows, [], name);
    const html = S.epicosBodyHtml(withRows(rows));
    assert.ok(html.includes(`data-state="refused" data-row="${label}"`), name);
    assert.ok(html.includes(reason.replaceAll('"', "&quot;")), name);
    assert.doesNotMatch(html, /class="ep-row"/, name);
  }
  const missing: EpicosSource = { recordsPath: PATH, status: "missing", reason: null, composedAt: null, verdict: null, rows: [] };
  assert.equal(epicosBoard(missing).status, "missing");
  assert.ok(S.epicosBodyHtml(missing).includes(`No records file at <code>${PATH}</code>: no board is claimed.`));
  assert.equal(S.epicosSourceLineHtml(missing), `source: <code>${PATH}</code> · no records file`);
  const refused: EpicosSource = { ...missing, status: "refused", reason: "the file is not valid JSON: x" };
  assert.ok(S.epicosBodyHtml(refused).includes("does not read: the file is not valid JSON: x"));
});

test("the renderer never throws: garbage sources render as refusals or empty boards", () => {
  const garbage: unknown[] = [null, 5, "x", [], {}, { status: "ok" }, { status: "ok", rows: "no" }, { status: "ok", rows: [null] }, { status: "ok", rows: [[1]] }];
  for (const item of garbage) {
    assert.equal(typeof S.epicosBodyHtml({ recordsPath: PATH, ...(typeof item === "object" && item ? item : {}) }), "string");
    assert.doesNotThrow(() => epicosBoard(item));
  }
});

test("the pin: the script's mirror derives exactly what the typed core derives, and renders its rows", () => {
  const payloads: unknown[] = [
    source(FIXTURE),
    withRows([STORED_ROW]),
    withRows([row("near", { total: 300, pousadas: 299 }), row("bare", {}), row("only", { pousadas: 3 })]),
    ...REFUSALS.map(([, rows]) => withRows(rows)),
    { recordsPath: PATH, status: "missing" },
    { recordsPath: PATH, status: "refused", reason: "r" },
    null,
  ];
  for (const payload of payloads) {
    assert.deepEqual(S.epicosBoard(payload), epicosBoard(payload));
  }
  const typed = epicosBoard(source(FIXTURE));
  const html = S.epicosBodyHtml(source(FIXTURE));
  let cursor = 0;
  for (const r of typed.rows) {
    const at = html.indexOf(`data-slug="${r.slug}"`, cursor);
    assert.ok(at >= cursor, r.slug + " in the typed order");
    const piece = rowHtml(html, r.slug);
    assert.ok(piece.includes(`style="width:${r.width}%"`) && piece.includes(r.barText), r.slug);
    cursor = at;
  }
});

test("the page's first paint carries the board drawn server-side, the data embedded for the live clock", () => {
  const html = renderEpicosHtml(source(FIXTURE));
  const firstPaint = html.slice(0, html.indexOf("<script"));
  assert.match(firstPaint, /class="ep-fill" style="width:60%"/);
  assert.ok(firstPaint.includes(`<p class="ep-verdict">${FIXTURE.verdict}</p>`));
  assert.ok(firstPaint.includes(`composedAt <strong class="ep-composed">2026-12-12T20:00:00Z</strong>`));
  assert.match(html, /<script type="application\/json" id="acta-data">\{"records":\[\{"version":"[0-9a-f]{16}","epicos":/);
  assert.match(html, /startLiveClock\(\{/);
  assert.match(html, /name="acta-surface" content="[0-9a-f]{16}"/);
  const moved = renderEpicosHtml(source({ ...FIXTURE, composedAt: "2026-12-12T21:00:00Z" }));
  const stampOf = (page: string) => page.match(/name="acta-surface" content="([0-9a-f]{16})"/)![1];
  const versionOf = (page: string) => page.match(/"version":"([0-9a-f]{16})"/)![1];
  assert.equal(stampOf(moved), stampOf(html), "a recomposition keeps the code stamp");
  assert.notEqual(versionOf(moved), versionOf(html), "a recomposition moves the version the clock compares");
});

const POUSOS = {
  status: "ok",
  titulo: "Pousos recentes",
  janela: "Os últimos 7 dias no fuso da casa: 3 pousos na janela.",
  nota: "Pouso é merge na main, não é deploy.",
  composedAt: "2026-12-21T14:30:00Z",
  dias: [
    {
      rotulo: "ontem, 20/12", aberto: true, quantos: 99,
      itens: [
        { hora: "23:35", horaFonte: "merge", nome: "As 38 colunas ganham fuso", frente: "colunas-com-fuso",
          epico: "Sofia e intake", repo: "Mandato", pr: "423",
          link: "https://github.com/george-veras/mandato/pull/423", notas: [] },
        { hora: "15:24", horaFonte: "merge", nome: "acta-batch-transitions", frente: "acta-batch-transitions",
          epico: null, repo: "Acta", pr: "36",
          link: "https://github.com/george-veras/acta/pull/36",
          notas: ["nasceu sem landed no log e a passada reparou pelo ato de pouso"] },
        { hora: "18:53", horaFonte: "landed", nome: "continuidade-156-aprovada", frente: "continuidade-156-aprovada",
          epico: null, repo: "Mandato", pr: "420", link: "javascript:alert(1)",
          notas: ["sem etiqueta com este PR"] },
      ],
    },
    { rotulo: "19/12", aberto: false, quantos: 0, itens: [] },
  ],
};

test("recent landings render above the rows, with window, link, epic or its named absence", () => {
  const comPousos = { ...source(FIXTURE), pousos: POUSOS };
  const board = epicosBoard(comPousos);
  assert.equal(board.pousos.status, "ok");
  assert.equal(board.pousos.dias[0].quantos, 3, "the count is the items drawn, never the stored claim");
  assert.equal(board.pousos.dias[0].itens[2].link, null, "a non-https link never becomes an anchor");
  const html = S.epicosBodyHtml(comPousos);
  assert.ok(html.indexOf('data-pousos="ok"') < html.indexOf('class="ep-row"'), "landings sit above the epic rows");
  assert.match(html, /Os últimos 7 dias no fuso da casa/);
  assert.match(html, /Pouso é merge na main, não é deploy/);
  assert.match(html, /<h3>ontem, 20\/12: 3 pousos de PR<\/h3>/);
  assert.match(html, /href="https:\/\/github\.com\/george-veras\/mandato\/pull\/423">PR 423<\/a>/);
  assert.match(html, /ep-epico-chip">Sofia e intake</);
  assert.match(html, /pull\/36">PR 36<\/a> · Acta/);
  assert.match(html, /sem épico no registro/);
  assert.match(html, /nasceu sem landed no log/);
  assert.match(html, /18:53 \(hora da declaração, o registro não tem a do merge\)/);
  assert.doesNotMatch(html, /javascript:/);
  assert.match(html, /<details><summary>19\/12: 0 pousos de PR<\/summary>/, "older days fold, empty days included");
});

test("a missing or refused landings file says so on the page instead of dropping the section", () => {
  assert.match(S.epicosBodyHtml(source(FIXTURE)), /data-pousos="missing"[\s\S]*ausência de arquivo não é ausência de pouso/);
  const recusado = { ...source(FIXTURE), pousos: { status: "refused", reason: "pousos.json não leu como JSON" } };
  assert.match(S.epicosBodyHtml(recusado), /data-pousos="refused"[\s\S]*não leu como JSON/);
  assert.equal(epicosBoard(source(FIXTURE)).status, "ok", "the board itself never refuses over landings");
});

test("the mirror and the typed form agree on landings", () => {
  const comPousos = { ...source(FIXTURE), pousos: POUSOS };
  assert.deepEqual(S.epicosBoard(comPousos), epicosBoard(comPousos));
});

test("a refused board does not take the landings down with it, and the landings carry their own age", () => {
  const quebrado = { ...withRows([row("x", { total: 1, pousadas: 5 })]), pousos: POUSOS };
  const html = S.epicosBodyHtml(quebrado);
  assert.match(html, /The board is refused/);
  assert.match(html, /data-pousos="ok"/, "each file falls alone");
  assert.match(html, /data-idade="pousos">Pousos compostos em/);
  const velho = { ...source(FIXTURE), pousos: { ...POUSOS, composedAt: "2026-12-15T14:30:00Z" } };
  assert.match(S.epicosBodyHtml(velho), /a lista está velha/);
});
