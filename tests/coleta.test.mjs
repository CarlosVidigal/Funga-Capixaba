/* Testes da rotina de coleta (npm test). Não acessam a internet: a API é simulada. */
process.env.FUNGA_SEM_PAUSA = '1';
process.env.SPLINK_API_KEY = 'chave-de-teste';
import test from 'node:test';
import assert from 'node:assert/strict';
import { catKey, slimSplink, normPropsSplink, epitetoLimpo, coletarSplink, coletarGbif, comTempo, declaraOutroEstado, criarLimite, limiteCaixa, dentroDoLimite, aplicarLimite, csvDescartados, aplicarCorrecoes, alinharComOutline, resolverLinhagem, lerIndexFungorum, nomeAtualIndexFungorum, consultarIndexFungorum, auditarTaxonomia, normInst } from '../scripts/atualizar-dados.mjs';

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

test('Outline: o gênero define família, ordem, classe e filo; gênero aceito não vira sinônimo', () => {
  const outline = { fungi: { Basidiomycota: { Agaricomycetes: ['Agaricales', 'Boletales'] } } };
  const taxa = {
    generos: { Agaricus: ['Agaricaceae', 'Agaricales', 'Agaricomycetes', 'Basidiomycota'], Gomphidius: ['Gomphidiaceae', 'Boletales', 'Agaricomycetes', 'Basidiomycota'], Wiesneriomyces: ['Wiesneriomycetaceae', 'Tubeufiales', 'Dothideomycetes', 'Ascomycota'] },
    familias: { Agaricaceae: ['Agaricales', 'Agaricomycetes', 'Basidiomycota'], Peltigeraceae: ['Peltigerales', 'Lecanoromycetes', 'Ascomycota'] },
    sinonimos: { generos: { Agaricus: 'Gomphidius' }, familias: { Lobariaceae: 'Peltigeraceae' }, ordens: { Wiesneriomycetales: 'Tubeufiales' }, classes: {} }
  };
  const final = {
    'agaricus campestris': ['Fungi', 'Basidiomycota', 'Agaricomycetes', 'Boletales', 'Gomphidiaceae'],            // GBIF errado; "Agaricus" também aparece como sinônimo de outro gênero
    'wiesneriomyces laurinus': ['Fungi', 'Ascomycota', 'Dothideomycetes', 'Wiesneriomycetales', ''],
    'sticta weigelii': ['Fungi', 'Ascomycota', 'Lecanoromycetes', 'Peltigerales', 'Lobariaceae']
  };
  const div = [];
  alinharComOutline(final, outline, taxa, div);
  assert.deepEqual(final['agaricus campestris'].slice(3), ['Agaricales', 'Agaricaceae']);   // gênero aceito vale mais que o sinônimo
  assert.deepEqual(final['wiesneriomyces laurinus'].slice(3), ['Tubeufiales', 'Wiesneriomycetaceae']);
  assert.equal(final['sticta weigelii'][4], 'Peltigeraceae');                                // Lobariaceae = Peltigeraceae
  assert.ok(div.some(d => d.nome === 'agaricus campestris'));
});

test('sinonímia: o gênero do nome aceito decide a família (Chiodecton sanguineum → Herpothallon → Arthoniaceae)', async () => {
  globalThis.fetch = async () => respostaOk({ matchType: 'EXACT', confidence: 98, status: 'SYNONYM', synonym: true, kingdom: 'Fungi', phylum: 'Ascomycota', class: 'Arthoniomycetes', order: 'Arthoniales', family: 'Arthoniaceae', genus: 'Herpothallon', species: 'Herpothallon sanguineum' });
  const r = await resolverLinhagem('Chiodecton sanguineum');
  assert.equal(r.aceito, 'herpothallon sanguineum');
  const outline = { fungi: { Ascomycota: { Arthoniomycetes: ['Arthoniales'] } } };
  const taxa = { generos: { Chiodecton: ['Roccellaceae', 'Arthoniales', 'Arthoniomycetes', 'Ascomycota'], Herpothallon: ['Arthoniaceae', 'Arthoniales', 'Arthoniomycetes', 'Ascomycota'] }, familias: {}, sinonimos: {} };
  const final = { 'chiodecton sanguineum': r.l, chiodecton: ['Fungi', 'Ascomycota', 'Arthoniomycetes', 'Arthoniales', 'Roccellaceae'] };
  alinharComOutline(final, outline, taxa, [], { 'chiodecton sanguineum': r.aceito });
  assert.equal(final['chiodecton sanguineum'][4], 'Arthoniaceae');   // o nome antigo NÃO herda a família do gênero Chiodecton
  assert.equal(final.chiodecton[4], 'Roccellaceae');                  // o gênero Chiodecton em si continua em Roccellaceae
});

test('resolverLinhagem: nome aceito não gera sinonímia', async () => {
  globalThis.fetch = async () => respostaOk({ matchType: 'EXACT', confidence: 99, status: 'ACCEPTED', synonym: false, kingdom: 'Fungi', phylum: 'Basidiomycota', class: 'Agaricomycetes', order: 'Agaricales', family: 'Agaricaceae', genus: 'Agaricus', species: 'Agaricus campestris' });
  const r = await resolverLinhagem('Agaricus campestris');
  assert.equal(r.aceito, '');
  assert.equal(r.l[4], 'Agaricaceae');
});

const xmlIF = `<NewDataSet>
<IndexFungorum><NAME_x0020_OF_x0020_FUNGUS>Chiodecton sanguineum</NAME_x0020_OF_x0020_FUNGUS><AUTHORS>(Sw.) Vain.</AUTHORS><INFRASPECIFIC_x0020_RANK>sp.</INFRASPECIFIC_x0020_RANK><RECORD_x0020_NUMBER>382647</RECORD_x0020_NUMBER><CURRENT_x0020_NAME>Herpothallon sanguineum</CURRENT_x0020_NAME><CURRENT_x0020_NAME_x0020_RECORD_x0020_NUMBER>366532</CURRENT_x0020_NAME_x0020_RECORD_x0020_NUMBER><NAME_x0020_STATUS>Legitimate</NAME_x0020_STATUS></IndexFungorum>
<IndexFungorum><NAME_x0020_OF_x0020_FUNGUS>Chiodecton sanguineum f. rosaceocinctum</NAME_x0020_OF_x0020_FUNGUS><INFRASPECIFIC_x0020_RANK>f.</INFRASPECIFIC_x0020_RANK><RECORD_x0020_NUMBER>602728</RECORD_x0020_NUMBER><CURRENT_x0020_NAME_x0020_RECORD_x0020_NUMBER>481413</CURRENT_x0020_NAME_x0020_RECORD_x0020_NUMBER><NAME_x0020_STATUS>Orthographic variant</NAME_x0020_STATUS></IndexFungorum>
<IndexFungorum><NAME_x0020_OF_x0020_FUNGUS>Chiodecton sanguineum f. roseocincta</NAME_x0020_OF_x0020_FUNGUS><INFRASPECIFIC_x0020_RANK>f.</INFRASPECIFIC_x0020_RANK><RECORD_x0020_NUMBER>481413</RECORD_x0020_NUMBER><CURRENT_x0020_NAME>Herpothallon roseocinctum</CURRENT_x0020_NAME><NAME_x0020_STATUS>Legitimate</NAME_x0020_STATUS></IndexFungorum>
</NewDataSet>`;

test('Index Fungorum: o nome atual vem do campo CURRENT NAME do registro da espécie', () => {
  const regs = lerIndexFungorum(xmlIF);
  assert.equal(regs.length, 3);
  assert.equal(nomeAtualIndexFungorum(regs, 'chiodecton sanguineum'), 'herpothallon sanguineum');
});

test('Index Fungorum: nome sem opinião taxonômica, já atual ou ausente devolve vazio', () => {
  const regs = lerIndexFungorum(xmlIF);
  assert.equal(nomeAtualIndexFungorum(regs, 'herpothallon sanguineum'), '');                 // não está na lista
  assert.equal(nomeAtualIndexFungorum(lerIndexFungorum('<NewDataSet><IndexFungorum><NAME_x0020_OF_x0020_FUNGUS>Agaricus campestris</NAME_x0020_OF_x0020_FUNGUS><INFRASPECIFIC_x0020_RANK>sp.</INFRASPECIFIC_x0020_RANK><RECORD_x0020_NUMBER>1</RECORD_x0020_NUMBER><CURRENT_x0020_NAME>Agaricus campestris</CURRENT_x0020_NAME></IndexFungorum></NewDataSet>'), 'agaricus campestris'), '');
});

test('Index Fungorum: variante ortográfica segue o registro do nome correto', () => {
  const regs = lerIndexFungorum(xmlIF.replace('Chiodecton sanguineum</NAME', 'Chiodecton sanguineum f. rosaceocinctum</NAME').replace('sp.</INFRASPECIFIC', 'sp.</INFRASPECIFIC'));
  const variante = regs.find(r => r.numero === '602728');
  assert.equal(variante.atual, '');
  assert.equal(nomeAtualIndexFungorum([{ ...variante, rank: 'sp.', nome: 'x y' }, regs.find(r => r.numero === '481413')], 'x y'), 'herpothallon roseocinctum');
});

test('Index Fungorum: a consulta usa o serviço e ignora nomes que não são binômios', async () => {
  let chamadas = 0;
  globalThis.fetch = async () => { chamadas++; return { ok: true, status: 200, text: async () => xmlIF }; };
  assert.equal(await consultarIndexFungorum('chiodecton sanguineum'), 'herpothallon sanguineum');
  assert.equal(await consultarIndexFungorum('lentinus aff. crinitus'), '');
  assert.equal(await consultarIndexFungorum('chiodecton'), '');
  assert.equal(chamadas, 1);
});

test('speciesLink: epíteto que já traz o binômio não repete o gênero', () => {
  assert.equal(epitetoLimpo('Aspergillus', 'aspergillus niger'), 'niger');
  assert.equal(epitetoLimpo('Aspergillus', 'niger'), 'niger');
  assert.equal(epitetoLimpo('Cladonia', ''), '');
  const r = slimSplink({ geometry: { coordinates: [-40.5, -20.1] }, properties: { genus: 'Aspergillus', specificepithet: 'aspergillus niger', catalognumber: 'VIES 5' } });
  assert.equal(r.sci, 'Aspergillus niger');
});

test('Outline: a família define a ordem, mesmo para gêneros que o Outline não lista', () => {
  const outline = { fungi: { Ascomycota: { Lecanoromycetes: ['Graphidales', 'Ostropales'] } } };
  const taxa = { generos: {}, familias: { Graphidaceae: ['Graphidales', 'Lecanoromycetes', 'Ascomycota'] }, sinonimos: {} };
  const final = { 'genero desconhecido x': ['Fungi', 'Ascomycota', 'Lecanoromycetes', 'Ostropales', 'Graphidaceae'] };
  alinharComOutline(final, outline, taxa, []);
  assert.equal(final['genero desconhecido x'][3], 'Graphidales');
});

test('estado declarado: variantes do ES passam, outros estados não', () => {
  for (const uf of ['', 'Espírito Santo', 'Espirito Santo', 'ES', 'Es', 'Ilha da Trindade', 'Espírito Santo State']) assert.equal(declaraOutroEstado(uf), false, uf);
  for (const uf of ['Minas Gerais', 'Bahia', 'Rio de Janeiro', 'MG']) assert.equal(declaraOutroEstado(uf), true, uf);
});

test('GBIF: no retângulo, registros que declaram outro estado são descartados', async () => {
  const dentro = i => ({ ...ocorrencia(i), stateProvince: 'Espírito Santo' }), fora = i => ({ ...ocorrencia(i), stateProvince: 'Minas Gerais' });
  globalThis.fetch = gbifFalso({ gadm: ocorrencias(100), poligono: [...Array.from({ length: 900 }, (_, i) => dentro(i + 1)), ...Array.from({ length: 300 }, (_, i) => fora(i + 1000))], texto: ocorrencias(100) });
  const r = await coletarGbif();
  assert.equal(r.length, 900);
});

/* "ES" de brinquedo: um quadrado de 2° x 2° com um buraco, mais a ilha de Trindade (caixa fixa do código) */
const contorno = { features: [{ geometry: { type: 'Polygon', coordinates: [[[-41, -21], [-39, -21], [-39, -19], [-41, -19], [-41, -21]], [[-40.2, -20.2], [-39.8, -20.2], [-39.8, -19.8], [-40.2, -19.8], [-40.2, -20.2]]] } }] };
const reg = (id, lat, lng, extra = {}) => ({ id, src: 'gbif', sci: 'Agaricus sp', lat, lng, uf: '', ...extra });

test('limite do ES: dentro, fora, perto da costa, buraco, Trindade e sem coordenadas', () => {
  const lim = criarLimite(contorno);
  assert.equal(dentroDoLimite(reg('a', -20.0, -40.5), lim), true);          // dentro
  assert.equal(dentroDoLimite(reg('b', -22.5, -40.5), lim), false);         // fora (outro estado)
  assert.equal(dentroDoLimite(reg('c', -20.0, -38.98), lim), true);         // a 0,02° da borda: tolerância da costa
  assert.equal(dentroDoLimite(reg('d', -20.0, -38.5), lim), false);         // 0,5° da borda
  assert.equal(dentroDoLimite(reg('d2', -20.0, -38.85, { obs: true }), lim), true);   // obscurecida: margem de 0,25°
  assert.equal(dentroDoLimite(reg('d3', -20.0, -38.85), lim), false);
  assert.equal(dentroDoLimite(reg('e', -20.5, -29.3), lim), true);          // Trindade e Martim Vaz
  assert.equal(dentroDoLimite(reg('f', null, null), lim), true);            // sem coordenadas: não dá para testar
  assert.equal(dentroDoLimite(reg('g', 'x', -40), lim), false);             // coordenada inválida
  assert.equal(dentroDoLimite(reg('h', -17.0, -40.5), limiteCaixa), false); // plano B sem o contorno
});

test('aplicarLimite descarta, lista e marca alerta de estado divergente', () => {
  const lim = criarLimite(contorno), descartados = new Map();
  const mantidos = aplicarLimite([
    reg('ok', -20.0, -40.5, { uf: 'Espírito Santo' }),
    reg('fora', -22.5, -40.5, { uf: 'Espírito Santo' }),
    reg('diverge', -20.0, -40.5, { uf: 'Minas Gerais' }),
    reg('velho', -20.0, -40.5, { uf: 'ES', alerta: 'alerta antigo' })
  ], lim, descartados);
  assert.deepEqual(mantidos.map(r => r.id), ['ok', 'diverge', 'velho']);
  assert.deepEqual([...descartados.keys()], ['fora']);
  assert.match(mantidos[1].alerta, /Minas Gerais/);
  assert.equal(mantidos[0].alerta, undefined);
  assert.equal(mantidos[2].alerta, undefined);                              // alerta que não vale mais é removido
});

test('lista de descartados em CSV traz fonte, id, estado informado e coordenadas', () => {
  const csv = csvDescartados(new Map([['fora', reg('fora', -22.5, -40.5, { uf: 'ES', uri: 'https://x/y', sci: 'Boletus "edulis"' })]]));
  assert.match(csv, /^\ufefffonte,id,nome,estado_informado/);
  assert.match(csv, /gbif,fora,"Boletus ""edulis""",ES,,-22.5,-40.5/);
  assert.equal(csvDescartados(new Map()).trim().split('\n').length, 1);       // só o cabeçalho
});

test('coordenada com o sinal perdido é corrigida (e guardada), 0 vira sem coordenadas, o resto fora é descartado', () => {
  const lim = criarLimite(contorno), descartados = new Map();
  const mantidos = aplicarLimite([
    reg('sinal', 20.0, 40.5, { uf: 'Espírito Santo' }),      // (-20,-40,5) está no ES
    reg('so-lat', 20.0, -40.5, { uf: 'Espírito Santo' }),
    reg('zero', 0, 0, { uf: 'Espírito Santo' }),
    reg('um-zero', 20.5853, 0, { uf: 'Espírito Santo' }),
    reg('longe', 25.0, 60.0, { uf: 'Espírito Santo' }),      // com o sinal trocado continua fora
    reg('sp', -23.1, -45.8, { uf: 'Espírito Santo' })
  ], lim, descartados);
  assert.deepEqual(mantidos.map(r => r.id), ['sinal', 'so-lat', 'zero', 'um-zero']);
  assert.deepEqual([...descartados.keys()].sort(), ['longe', 'sp']);
  assert.deepEqual([mantidos[0].lat, mantidos[0].lng], [-20, -40.5]);
  assert.deepEqual(mantidos[0].coordOrig, [20, 40.5]);
  assert.match(mantidos[0].alerta, /sinal negativo perdido/);
  assert.equal(mantidos[1].lat, -20);
  assert.equal(mantidos[2].lat, null);
  assert.match(mantidos[2].alerta, /inválidas/);
  assert.equal(mantidos[3].lat, null);
  // refazer a passagem (registro já corrigido, vindo da base) mantém o alerta
  const de_novo = aplicarLimite(mantidos, lim, new Map());
  assert.match(de_novo[0].alerta, /sinal negativo perdido/);
});

test('speciesLink: coordenada ausente não vira 0 nem NaN', () => {
  const sem = slimSplink({ geometry: { coordinates: [null, null] }, properties: { genus: 'Usnea', catalognumber: 'X 1' } });
  assert.equal(sem.lat, null); assert.equal(sem.lng, null);
  const sem2 = slimSplink({ properties: { genus: 'Usnea', catalognumber: 'X 2' } });
  assert.equal(sem2.lat, null);
  const meia = slimSplink({ properties: { genus: 'Usnea', catalognumber: 'X 3', decimallatitude: '-20.5' } });
  assert.equal(meia.lat, null); assert.equal(meia.lng, null);
  const ok = slimSplink({ properties: { genus: 'Usnea', catalognumber: 'X 4', decimallatitude: '-20.5', decimallongitude: '-40.5' } });
  assert.deepEqual([ok.lat, ok.lng], [-20.5, -40.5]);
});

test('correção manual de coordenada vale antes do limite, deixa alerta e é refeita a cada passagem', () => {
  const lim = criarLimite(contorno), descartados = new Map();
  const ajustes = {
    digitado: { lat: -20.0, lng: -40.5, motivo: 'latitude digitada com 2 no lugar de 1' },
    apagar: { semCoordenadas: true, motivo: 'ponto em alto-mar' }
  };
  const mantidos = aplicarLimite([reg('digitado', -28.0, -40.5), reg('apagar', -22.5, -40.5), reg('longe', -22.5, -40.5)], lim, descartados, ajustes);
  assert.deepEqual(mantidos.map(r => r.id), ['digitado', 'apagar']);
  assert.deepEqual([...descartados.keys()], ['longe']);
  assert.deepEqual([mantidos[0].lat, mantidos[0].lng], [-20, -40.5]);
  assert.deepEqual(mantidos[0].coordOrig, [-28, -40.5]);
  assert.match(mantidos[0].alerta, /corrigida manualmente \(original: -28, -40.5\): latitude digitada/);
  assert.equal(mantidos[1].lat, null);
  const de_novo = aplicarLimite(mantidos, lim, new Map(), ajustes);
  assert.deepEqual(de_novo[0].coordOrig, [-28, -40.5]);                    // a coordenada de origem continua guardada
  const sem = aplicarLimite(mantidos, lim, new Map(), {});                  // correção removida do arquivo: o alerta manual some
  assert.ok(!sem[0].ajusteManual);
});
