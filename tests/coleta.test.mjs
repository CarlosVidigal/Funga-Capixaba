/* Testes da rotina de coleta (npm test). Não acessam a internet: a API é simulada. */
process.env.FUNGA_SEM_PAUSA = '1';
process.env.SPLINK_API_KEY = 'chave-de-teste';
import test from 'node:test';
import assert from 'node:assert/strict';
import { catKey, slimSplink, normPropsSplink, coletarSplink, coletarGbif, comTempo, aplicarCorrecoes, alinharComOutline, auditarTaxonomia, normInst } from '../scripts/atualizar-dados.mjs';

/* gerador pseudoaleatório com semente fixa: o teste dá sempre o mesmo resultado */
function rng(seed) { return () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296; }
const registro = i => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [-40.5, -20.1] },
  properties: { catalogNumber: `VIES ${100000 + i}`, institutionCode: '', collectionCode: 'VIES', genus: 'Agaricus', specificEpithet: `sp${i}`, county: 'Vitória', yearCollected: 2001 } });
const base = n => Array.from({ length: n }, (_, i) => registro(i));
const respostaOk = j => ({ ok: true, status: 200, json: async () => j });

test('catKey: o mesmo espécime tem a mesma chave em formatos diferentes', () => {
  assert.equal(catKey('VIES', 'VIES 9902240'), 'VIES:9902240');
  assert.equal(catKey('UFES', 'VIES-0009902240'), 'VIES:9902240');
  assert.equal(catKey('', 'SAMES 16620'), 'CEUNES:16620');
  assert.equal(catKey('VIES', 'VIESFUNGI 123'), 'VIES:123');
  assert.equal(catKey('RB', '00012345'), 'RB:12345');
  assert.equal(catKey('', '12345'), '');         // sem instituição não dá para montar a chave
  assert.equal(catKey('VIES', ''), '');
});

test('normInst unifica códigos antigos', () => {
  assert.equal(normInst('sames'), 'CEUNES');
  assert.equal(normInst('UFES'), 'VIES');
  assert.equal(normInst('SRVD'), 'CVRD');
});

test('speciesLink: a instituição sai do prefixo do número de catálogo', () => {
  const r = slimSplink(registro(1));
  assert.equal(r.inst, 'VIES');
  assert.equal(r.cat, 'VIES:100001');
  assert.equal(r.src, 'splink');
});

test('speciesLink: uma só página completa traz todos os registros', async () => {
  const todos = base(4292);
  globalThis.fetch = async () => respostaOk({ numberMatched: todos.length, features: todos });
  const r = await coletarSplink();
  assert.equal(r.length, 4292);
});

test('speciesLink: API que limita a página e repete registros não faz a base encolher', async () => {
  const todos = base(4292), sorteio = rng(7);
  /* pior caso observado em produção: ordem diferente a cada pedido, páginas de 1.000 e registros repetidos */
  globalThis.fetch = async url => {
    const off = +new URL(url).searchParams.get('offset');
    const emb = [...todos].sort(() => sorteio() - 0.5);
    return respostaOk({ numberMatched: todos.length, features: emb.slice(off, off + 1000) });
  };
  const r = await coletarSplink();
  assert.ok(r.length >= 4292 * 0.98, `só ${r.length} de 4292`);
});

test('speciesLink: erro da API interrompe a fonte (a rotina mantém os dados antigos)', async () => {
  globalThis.fetch = async () => respostaOk({ error: 'chave inválida' });
  await assert.rejects(coletarSplink(), /chave inválida/);
});

test('speciesLink: registros diferentes com o mesmo id são mantidos', async () => {
  const a = registro(1), b = registro(1); b.properties.locality = 'outro lugar';
  globalThis.fetch = async () => respostaOk({ numberMatched: 2, features: [a, b] });
  const r = await coletarSplink();
  assert.equal(r.length, 2);
});

test('correções manuais da taxonomia são aplicadas por nome e por gênero', () => {
  const final = { 'abortiporus biennis': ['Fungi', 'Basidiomycota', 'Agaricomycetes', 'Polyporales', 'Podoscyphaceae'], 'abortiporus': ['Fungi', 'Basidiomycota', 'Agaricomycetes', 'Polyporales', 'Podoscyphaceae'], 'x y': [] };
  const n = aplicarCorrecoes(final, { generos: { abortiporus: { family: 'Meruliaceae' } }, correcoes: { 'x y': { family: 'Teste' } } });
  assert.equal(n, 3);
  assert.equal(final['abortiporus biennis'][4], 'Meruliaceae');
  assert.equal(final['x y'][4], 'Teste');
});

test('auditoria acusa gênero com duas famílias e ordem fora do filo', () => {
  const outline = { fungi: { Basidiomycota: { Agaricomycetes: ['Polyporales', 'Agaricales'] } } };
  const final = {
    'polyporus a': ['Fungi', 'Basidiomycota', 'Agaricomycetes', 'Polyporales', 'Polyporaceae'],
    'polyporus b': ['Fungi', 'Basidiomycota', 'Agaricomycetes', 'Polyporales', 'Laetiporaceae'],
    'z z': ['Fungi', 'Ascomycota', 'Sordariomycetes', 'Polyporales', 'Outra']
  };
  const a = auditarTaxonomia(final, outline);
  assert.equal(a.generosComMaisDeUmaFamilia.length, 1);
  assert.equal(a.ordensForaDoOutline.length, 1);
});

/* servidor GBIF simulado: cada forma de consulta tem seu próprio conjunto de registros */
function gbifFalso(conjuntos, { encerraCedo = false } = {}) {
  let primeiraVez = true;
  return async url => {
    const u = new URL(url), qs = u.search;
    if (u.searchParams.get('datasetKey')) return respostaOk({ results: [] });
    const forma = qs.includes('gadmGid') ? 'gadm' : qs.includes('geometry') ? 'poligono' : qs.includes('hasCoordinate=false') ? 'semcoord' : 'texto';
    const todos = conjuntos[forma] || [];
    const off = +u.searchParams.get('offset'), lim = +u.searchParams.get('limit');
    let res = todos.slice(off, off + lim), fim = off + lim >= todos.length;
    if (encerraCedo && forma === 'poligono' && off === 600 && primeiraVez) { primeiraVez = false; res = []; fim = true; }   // lista encerrada antes do fim
    return respostaOk({ count: todos.length, endOfRecords: fim, results: res });
  };
}
const ocorrencia = i => ({ key: i, species: 'Agaricus campestris', stateProvince: 'Espírito Santo', decimalLatitude: -20.1, decimalLongitude: -40.5, eventDate: '2020-05-01' });
const ocorrencias = n => Array.from({ length: n }, (_, i) => ocorrencia(i + 1));

test('GBIF: uma forma de consulta que devolve só uma parte não reduz a base', async () => {
  globalThis.fetch = gbifFalso({ gadm: ocorrencias(4474), poligono: ocorrencias(13223), texto: ocorrencias(12000) });
  const r = await coletarGbif();
  assert.equal(r.length, 12000);   // o polígono (retângulo) fica de fora quando outra forma é quase completa
});

test('GBIF: polígono só entra quando as outras formas vêm muito incompletas', async () => {
  globalThis.fetch = gbifFalso({ gadm: ocorrencias(4474), poligono: ocorrencias(13223), texto: ocorrencias(3000) });
  const r = await coletarGbif();
  assert.equal(r.length, 13223);
});

test('speciesLink: campos em minúsculas (collector, species, yearcollected) são lidos', () => {
  const f = { geometry: { coordinates: [-40.5, -20.1] }, properties: { genus: 'Cladonia', species: 'rangiferina', collector: 'A. Silva', yearcollected: '2004', monthcollected: '3', daycollected: '9', catalognumber: 'VIES 777', county: 'Guarapari' } };
  const r = slimSplink(f);
  assert.equal(r.sci, 'Cladonia rangiferina');
  assert.equal(r.rank, 'species');
  assert.equal(r.rec, 'A. Silva');
  assert.equal(r.date, '2004-03-09');
  assert.equal(r.inst, 'VIES');
  assert.equal(r.cat, 'VIES:777');
  assert.equal(normPropsSplink({ species: 'Cladonia rangiferina' }).specificEpithet, 'rangiferina');
});

test('GBIF: lista encerrada antes do fim é retomada', async () => {
  globalThis.fetch = gbifFalso({ gadm: ocorrencias(300), poligono: ocorrencias(1500), texto: ocorrencias(300) }, { encerraCedo: true });
  const r = await coletarGbif();
  assert.equal(r.length, 1500);
});

test('GBIF: se todas as formas falham, a fonte falha (a rotina mantém os dados antigos)', async () => {
  globalThis.fetch = async () => ({ ok: false, status: 400, json: async () => ({}) });
  await assert.rejects(coletarGbif(), /tentadas 3 formas/);
});

test('uma fonte que trava é descartada pelo limite de tempo, sem derrubar as outras', async () => {
  const travada = new Promise(() => {});
  await assert.rejects(comTempo('fonte-lenta', travada, 30), /passou do limite/);
  assert.equal(await comTempo('fonte-rapida', Promise.resolve(42), 1000), 42);
});

test('correções por família aplicam-se a todos os taxa da família', () => {
  const final = {
    'mortierella a': ['Fungi', 'Mucoromycota', 'Mortierellomycetes', 'Mortierellales', 'Mortierellaceae'],
    'mortierella b': ['Fungi', 'Mucoromycota', 'Mortierellomycetes', 'Mortierellales', 'Mortierellaceae'],
    'outro taxon': ['Fungi', 'Ascomycota', 'Sordariomycetes', 'Xylariales', 'Xylariaceae']
  };
  const n = aplicarCorrecoes(final, { familias: { Mortierellaceae: { phylum: 'Mortierellomycota' } } });
  assert.equal(n, 2);
  assert.equal(final['mortierella b'][1], 'Mortierellomycota');
  assert.equal(final['outro taxon'][1], 'Ascomycota');
});

test('o Outline of Fungi manda em filo e classe quando a ordem consta nele', () => {
  const outline = { fungi: { Mortierellomycota: { Mortierellomycetes: ['Mortierellales'] }, Kickxellomycota: { Harpellomycetes: ['Harpellales'] }, Ascomycota: { 'Incertae sedis': ['Thelocarpales'] } } };
  const final = {
    'mortierella a': ['Fungi', 'Mucoromycota', 'Mortierellomycetes', 'Mortierellales', 'Mortierellaceae'],
    'classe sem ordem': ['Fungi', 'Mucoromycota', 'Harpellomycetes', '', ''],
    'ordem fora do outline': ['Fungi', 'Ascomycota', 'Sordariomycetes', 'Batistiales', 'Batistiaceae'],
    'incertae sedis': ['Fungi', 'Basidiomycota', 'ClasseGBIF', 'Thelocarpales', 'X'],
    'planta': ['Plantae', 'Tracheophyta', 'Magnoliopsida', 'Mortierellales', 'Y']
  };
  const n = alinharComOutline(final, outline);
  assert.equal(n, 3);
  assert.equal(final['mortierella a'][1], 'Mortierellomycota');
  assert.equal(final['classe sem ordem'][1], 'Kickxellomycota');
  assert.equal(final['ordem fora do outline'][1], 'Ascomycota');           // ausente do Outline: fica como o GBIF trouxe
  assert.equal(final['incertae sedis'][1], 'Ascomycota');
  assert.equal(final['incertae sedis'][2], 'ClasseGBIF');                 // classe "Incertae sedis" não sobrescreve
  assert.equal(final['planta'][1], 'Tracheophyta');                       // só Fungi
});
