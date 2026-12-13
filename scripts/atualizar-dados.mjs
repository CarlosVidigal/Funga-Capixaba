#!/usr/bin/env node
/**
 * Funga Capixaba · coleta semanal das bases abertas
 *
 * Gera data/funga-capixaba-dados.json NO MESMO FORMATO que o index.html usa
 * ({ funga:1, raw:{ inat, jabot, gbif, sibbr, splink } }), de modo que o app
 * carrega o arquivo diretamente. Autor do app: Dr. Carlos Augusto Vidigal Fraga Jr.
 *
 * Regras:
 *  - Baixa TUDO de cada fonte, com paginação completa (iNaturalist, GBIF, speciesLink).
 *  - Compara com a versão anterior por id e conta novos, alterados e removidos.
 *  - Fonte que falha (ou volta com menos de metade dos registros antigos) mantém os dados antigos.
 *  - Só grava a base (e sobe a versão) quando algo mudou. data/status.json é regravado
 *    sempre, o que mantém o agendamento do GitHub ativo.
 *  - Sai com erro (workflow vermelho) se NENHUMA fonte responder.
 *
 * A deduplicação entre fontes (iNaturalist x GBIF etc.) continua no app (build()).
 */
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import readline from 'node:readline';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

const DATA_PATH = path.resolve('data/funga-capixaba-dados.json');
const STATUS_PATH = path.resolve('data/status.json');
const FFB_PATH = path.resolve('data/funga-ffb.json');
const LIMITE_PATH = path.resolve('data/limite-es.json');                 // contorno do ES (IBGE), guardado para uso sem conexão
const AJUSTES_PATH = path.resolve('data/coordenadas-correcoes.json');       // correções manuais de coordenadas, por id de registro
const DESCARTADOS_PATH = path.resolve('data/registros-descartados.csv');   // registros ignorados por estarem fora do ES e de Trindade
const TAX_PATH = path.resolve('data/taxonomia.json');
const TAX_CORR_PATH = path.resolve('data/taxonomia-correcoes.json');   // correções manuais (não são sobrescritas pela rotina)
const TAX_AUD_PATH = path.resolve('data/auditoria-taxonomia.json');
const OUTLINE_PATH = path.resolve('data/outline-fungi.json');
const OUTLINE_TAXA_PATH = path.resolve('data/outline-taxa.json');   // famílias, gêneros e sinônimos (scripts/importar-outline.mjs)

const INAT_API = 'https://api.inaturalist.org/v1';
const INAT_SLUG = 'funga-capixaba';
const INAT_DS = '50c9509d-22c7-4a22-a47d-8c48425ef4a7';
const RB_DS = '4300f8d5-1ae5-49e5-a101-63894b005868'; // herbário RB (JBRJ), coleção do JABOT
const JABOT_HERB = ['RB', 'VIES', 'CAP', 'CEUNES', 'MBML', 'CVRD', 'UFES', 'SRVD'];
const ES_WKT = 'POLYGON((-41.9 -21.35,-39.6 -21.35,-39.6 -17.85,-41.9 -17.85,-41.9 -21.35))';
const ST_ES = 'stateProvince=Esp%C3%ADrito%20Santo&stateProvince=Espirito%20Santo';
const SPLINK = 'https://specieslink.net/ws/1.0/search';
// Flora e Funga do Brasil: arquivo Darwin Core do IPT do JBRJ (fonte primária; a cópia do GBIF é mais antiga)
const FFB_URLS = [
  'https://ipt.jbrj.gov.br/jbrj/archive.do?r=lista_especies_flora_brasil',
  'http://ipt.jbrj.gov.br/jbrj/archive.do?r=lista_especies_flora_brasil'
];

const FONTES = ['inat', 'jabot', 'gbif', 'sibbr', 'splink'];
const ENRICH = new Set(['mun', 'ck0', 'ak', 'an', 'ts', 'cks', 'rg', 'rgR']); // campos que o app calcula sozinho
const MIN_RATIO = 0.5; // proteção contra respostas parciais
const MAX_HISTORY = 104; // ~2 anos de histórico semanal

/* ---------- utilidades (iguais às do index.html) ---------- */
const sleep = ms => new Promise(r => setTimeout(r, process.env.FUNGA_SEM_PAUSA ? 0 : ms));
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const num = v => { const n = parseFloat(v); return isFinite(n) ? n : null; };
const LOW = ['subspecies', 'variety', 'form'];
const keyOf = (n, rank) => norm(LOW.includes(rank) ? String(n || '').split(' ').slice(0, 2).join(' ') : n).replace(/\s+/g, ' ').trim();
const isoDate = d => {
  if (typeof d === 'number') { try { return new Date(d).toISOString().slice(0, 10); } catch { return ''; } }
  return String(d || '').slice(0, 10);
};
const rk = o => o.species ? 'species' : o.genus ? 'genus' : o.family ? 'family' : o.order ? 'order' : o.class ? 'class' : o.phylum ? 'phylum' : o.kingdom ? 'kingdom' : '';
const fixPt = v => String(v || '').replace(/([Ll])íquens/g, '$1iquens'); // plural de líquen não leva acento
const JB = { pub: '' }; // organização publicadora do JBRJ (descoberta ao carregar o GBIF)

async function getJSON(url, tentativas = 4) {
  let erro;
  for (let t = 0; t < tentativas; t++) {
    try {
      const r = await fetch(url, {
        signal: AbortSignal.timeout(60000),
        headers: { Accept: 'application/json', 'User-Agent': 'funga-capixaba-atualizador (GitHub Actions)' }
      });
      if (r.ok) return await r.json();
      erro = new Error(`HTTP ${r.status}`);
      if (r.status >= 400 && r.status < 500 && r.status !== 429) break; // erro do cliente: não adianta repetir
    } catch (e) { erro = e; }
    await sleep(2000 * (t + 1));
  }
  throw erro;
}

async function getTexto(url, tentativas = 2) {
  let erro;
  for (let t = 0; t < tentativas; t++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(30000), headers: { Accept: 'application/xml,text/xml', 'User-Agent': 'funga-capixaba-atualizador (GitHub Actions)' } });
      if (r.ok) return await r.text();
      erro = new Error(`HTTP ${r.status}`);
      if (r.status >= 400 && r.status < 500 && r.status !== 429) break;
    } catch (e) { erro = e; }
    await sleep(1500 * (t + 1));
  }
  throw erro;
}

/* ---- Index Fungorum (serviço web Fungus.asmx / NameSearch) ----
   A resposta é um XML em que cada registro traz NAME OF FUNGUS, INFRASPECIFIC RANK, RECORD NUMBER, NAME STATUS e, quando há opinião
   taxonômica (Species Fungorum), CURRENT NAME. Os espaços dos nomes das tags vêm como _x0020_. */
const IF_URL = 'https://www.indexfungorum.org/IXFWebService/Fungus.asmx/NameSearch';
const xmlTexto = t => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();
export function lerIndexFungorum(xml) {
  const registros = [];
  for (const m of String(xml).matchAll(/<IndexFungorum>([\s\S]*?)<\/IndexFungorum>/g)) {
    const r = {};
    for (const c of m[1].matchAll(/<([A-Za-z0-9_]+)>([\s\S]*?)<\/\1>/g)) r[c[1].replace(/_x0020_/g, ' ')] = xmlTexto(c[2]);
    registros.push({ nome: r['NAME OF FUNGUS'] || '', rank: r['INFRASPECIFIC RANK'] || '', numero: r['RECORD NUMBER'] || '', atual: r['CURRENT NAME'] || '', atualNumero: r['CURRENT NAME RECORD NUMBER'] || '', status: r['NAME STATUS'] || '' });
  }
  return registros;
}
/* nome atual (minúsculo) de uma espécie segundo o Index Fungorum, ou '' se não há opinião taxonômica ou o nome já é o atual */
export function nomeAtualIndexFungorum(registros, nome) {
  const alvo = nome.toLowerCase();
  const reg = registros.find(r => r.nome.toLowerCase() === alvo && r.rank === 'sp.');
  if (!reg) return '';
  let atual = reg.atual;
  if (!atual && reg.atualNumero && reg.atualNumero !== reg.numero) atual = registros.find(r => r.numero === reg.atualNumero)?.atual || '';   // variante ortográfica: segue para o registro do nome correto
  atual = atual.toLowerCase().trim();
  return atual && atual !== alvo ? atual : '';
}
const NOME_BINOMIAL = /^[a-z-]+ [a-z-]+$/;
let ifFalhas = 0;   // falhas seguidas do Index Fungorum: depois de muitas, a rotina deixa de consultá-lo nesta execução
export async function consultarIndexFungorum(nome) {
  if (!NOME_BINOMIAL.test(nome) || ifFalhas >= 15) return '';
  try {
    const xml = await getTexto(`${IF_URL}?SearchText=${encodeURIComponent(nome)}&AnywhereInText=false&MaxNumber=10`);
    ifFalhas = 0;
    return nomeAtualIndexFungorum(lerIndexFungorum(xml), nome);
  } catch (e) {
    if (++ifFalhas === 15) console.log(`::warning::Index Fungorum indisponível (${e.message || e}); a sinonímia desta execução usa só o GBIF.`);
    return '';
  }
}

/* ---------- conversão para o formato do app ---------- */
function slimInat(o) {
  const t = o.taxon || {}, c = o.geojson?.coordinates;
  return {
    src: 'inat', id: 'i' + o.id, oid: o.id, k: keyOf(t.name, t.rank), sci: t.name || '', com: fixPt(t.preferred_common_name), rank: t.rank || '',
    tph: t.default_photo?.square_url || '', ph: (o.photos?.[0]?.url || '').replace('square', 'medium'),
    lat: c ? +c[1] : null, lng: c ? +c[0] : null, date: o.observed_on || '', grade: o.quality_grade, user: o.user?.login || '',
    place: o.place_guess || '', acc: o.positional_accuracy, obs: !!o.obscured, uri: o.uri, ds: 'Projeto Funga Capixaba'
  };
}

function slimGbif(o) {
  let ic = (o.institutionCode || '').toUpperCase();
  if (ic === 'SAMES') ic = 'CEUNES';
  if (ic === 'UFES') ic = 'VIES';
  if (ic === 'SRVD' || ic === 'VALE') ic = 'CVRD';
  const sci = o.species || o.genus || o.family || o.order || o.scientificName || '';
  const jb = o.datasetKey === RB_DS || JABOT_HERB.includes(ic) || (JB.pub && o.publishingOrgKey === JB.pub) ||
    /jabot|jbrj/i.test([o.references, o.occurrenceID, o.datasetName].filter(Boolean).join(' '));
  const tr = (o.taxonRank || '').toLowerCase();
  const img = (o.media || []).find(m => m.type === 'StillImage' && m.identifier);
  const m = String(o.occurrenceID || '').match(/inaturalist\.org\/observations\/(\d+)/);
  return {
    src: jb ? 'jabot' : 'gbif', via: 'gbif', id: 'g' + o.key, inatDs: o.datasetKey === INAT_DS, rec: o.recordedBy || '', uf: o.stateProvince || '',
    cty: o.county || o.municipality || '', inst: ic, alt: num(o.elevation ?? o.minimumElevationInMeters), jflag: !!jb, k: keyOf(sci), sci,
    com: fixPt(o.vernacularName), rank: LOW.includes(tr) ? tr : (rk(o) || tr), tph: '', ph: img ? img.identifier : '',
    lat: o.decimalLatitude ?? null, lng: o.decimalLongitude ?? null, date: isoDate(o.eventDate), grade: o.datasetKey === INAT_DS ? 'research' : '',
    user: o.recordedBy || ic || '', place: [o.locality, o.county, o.stateProvince].filter(Boolean).join(', '), acc: o.coordinateUncertaintyInMeters, obs: false,
    uri: 'https://www.gbif.org/occurrence/' + o.key,
    ds: (jb ? 'JABOT (herbário RB) · ' : '') + [ic, o.collectionCode, o.basisOfRecord].filter(Boolean).join(' · '),
    inatId: m ? +m[1] : 0, cat: catKey(ic, o.catalogNumber)
  };
}


const hash = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36); };
const pad2 = v => String(v).padStart(2, '0');
function normInst(v) {
  let ic = String(v || '').toUpperCase();
  if (ic === 'SAMES') ic = 'CEUNES';
  if (ic === 'UFES') ic = 'VIES';
  if (ic === 'SRVD' || ic === 'VALE') ic = 'CVRD';
  return ic;
}

/* Chave de catálogo "INSTITUIÇÃO:NÚMERO" (ex.: VIES:9902240), igual em todas as fontes, para reconhecer o mesmo espécime
   quando ele chega por mais de um caminho (JABOT, GBIF, speciesLink). Devolve '' quando não há como montar. */
export function catKey(inst, cat) {
  const c = String(cat || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!c) return '';
  const m = c.match(/^([A-Z]*)(\d.*)$/);
  let letras = m ? m[1] : '', resto = m ? m[2] : c;
  let i = normInst(inst); letras = normInst(letras);
  if (i && letras && !(i.startsWith(letras) || letras.startsWith(i))) { resto = letras + resto; letras = ''; }
  const ins = i || letras;
  const num = resto.replace(/^0+/, '');
  return ins && num ? `${ins}:${num}` : '';
}
/* instituição a partir do prefixo do número de catálogo ("VIES 9902240" → VIES; "SAMES 16620" → CEUNES) */
function instDoCatalogo(cat) {
  const m = String(cat || '').trim().match(/^([A-Za-z]{2,10})[\s:_-]*\d/);
  return m ? normInst(m[1]) : '';
}
/* Limita o tempo de cada fonte: se uma travar, ela conta como falha (os dados antigos ficam) e as outras ainda são salvas. */
export function comTempo(nome, promessa, ms) {
  const t0 = Date.now();
  let timer;
  const limite = new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${nome}: passou do limite de ${Math.round(ms / 60000)} min; resposta descartada`)), ms); });
  return Promise.race([promessa, limite]).then(
    v => { clearTimeout(timer); console.log(`${nome}: coleta concluída em ${((Date.now() - t0) / 60000).toFixed(1)} min.`); return v; },
    e => { clearTimeout(timer); console.log(`${nome}: coleta terminou com erro após ${((Date.now() - t0) / 60000).toFixed(1)} min.`); throw e; }
  );
}
/* diagnóstico por fonte, gravado em data/status.json */
const DIAG = {};
/* Página do próprio registro no portal do speciesLink (mostra o registro na interface de busca):
   https://specieslink.net/search/records/collectioncode/<id da coleção>/catalognumber/<número de catálogo>
   (o endereço permanente /guid/<coleção>/<catálogo> devolve só os dados em JSON, por isso não é usado como link).
   A API fornece collectionID e catalogNumber; se vier um /guid/ pronto, ele é convertido para esse formato. */
function linkSplink(p) {
  let col = null, cat = '';
  const g = Object.values(p).map(v => (typeof v === 'string' ? v.match(/specieslink\.net\/guid\/(\d+)\/([^/?#]+)/i) : null)).find(Boolean);
  if (g) { col = g[1]; try { cat = decodeURIComponent(g[2]); } catch { cat = g[2]; } }
  else {
    const c = String(p.collectionID ?? p.collectionid ?? p.coll_id ?? '').match(/(\d+)\/?$/);
    col = c ? c[1] : null;
    cat = String(p.catalogNumber ?? p.catalognumber ?? '').trim();
  }
  if (col && cat) return `https://specieslink.net/search/records/collectioncode/${col}/catalognumber/${encodeURIComponent(cat)}`;
  return 'https://specieslink.net/search/';   // sem coleção ou número de catálogo: abre apenas a busca
}
/* speciesLink API v1.0: GeoJSON; os campos ficam em feature.properties, em camelCase (DwC) */
/* A API do speciesLink devolve os campos em minúsculas e com alguns nomes próprios (collector, species = epíteto); os registros
   chegavam sem data, coletor, epíteto e número de catálogo. Esta função acrescenta os nomes Darwin Core usados abaixo. */
const ALIAS_SPLINK = { catalognumber: 'catalogNumber', institutioncode: 'institutionCode', collectioncode: 'collectionCode', specificepithet: 'specificEpithet',
  scientificname: 'scientificName', yearcollected: 'yearCollected', monthcollected: 'monthCollected', daycollected: 'dayCollected', recordedby: 'recordedBy',
  stateprovince: 'stateProvince', decimallatitude: 'decimalLatitude', decimallongitude: 'decimalLongitude', minimumelevationinmeters: 'minimumElevationInMeters',
  coordinateprecision: 'coordinatePrecision' };
export function normPropsSplink(p0) {
  const p = { ...p0 };
  for (const [k, v] of Object.entries(p0)) { const a = ALIAS_SPLINK[k.toLowerCase()]; if (a && (p[a] === undefined || p[a] === null || p[a] === '')) p[a] = v; }
  if (!p.recordedBy) p.recordedBy = p0.collector ?? p0.Collector ?? '';
  if (!p.stateProvince && p0.state) p.stateProvince = p0.state;
  if (!p.specificEpithet && p0.species) p.specificEpithet = String(p0.species).trim().split(/\s+/).pop();   // "species" é só o epíteto (ou o binômio)
  return p;
}
/* O speciesLink às vezes traz no campo do epíteto o binômio inteiro ("aspergillus niger"): sem esta limpeza o nome saía "Aspergillus aspergillus niger". */
export function epitetoLimpo(genero, epiteto) {
  const w = String(epiteto || '').trim().split(/\s+/).filter(Boolean);
  if (w.length && genero && w[0].toLowerCase() === String(genero).toLowerCase()) w.shift();
  return w[0] || '';
}
export function slimSplink(f) {
  const p = normPropsSplink(f.properties || {}), c = f.geometry?.coordinates;
  /* coordenada ausente (null, vazio ou texto) é "sem coordenada", e não 0 nem NaN; com só uma das duas, o par inteiro fica sem coordenada */
  const nn = v => (v === null || v === undefined || v === '' || !Number.isFinite(+v) ? null : +v);
  let lat = num(p.decimalLatitude) ?? (c ? nn(c[1]) : null);
  let lng = num(p.decimalLongitude) ?? (c ? nn(c[0]) : null);
  if (lat === null || lng === null) { lat = null; lng = null; }
  const gen = String(p.genus || '').trim(), ep = epitetoLimpo(gen, p.specificEpithet);
  let sci = '', rank = '';
  if (gen && ep) { sci = `${gen} ${ep}`; rank = 'species'; }
  else if (gen) { sci = gen; rank = 'genus'; }
  else {
    const w = String(p.scientificName || '').trim().split(/\s+/);
    if (/^[A-Z][a-z-]+$/.test(w[0] || '') && /^[a-z-]+$/.test(w[1] || '')) { sci = `${w[0]} ${w[1]}`; rank = 'species'; }
    else if (/^[A-Z][a-z-]+$/.test(w[0] || '') && w.length === 1) { sci = w[0]; rank = /aceae$/.test(w[0]) ? 'family' : 'genus'; }
    else if (p.family) { sci = String(p.family); rank = 'family'; }
  }
  const y = p.yearCollected ? String(p.yearCollected) : '';
  const date = y && +p.monthCollected && +p.dayCollected ? `${y}-${pad2(p.monthCollected)}-${pad2(p.dayCollected)}` : y && +p.monthCollected ? `${y}-${pad2(p.monthCollected)}` : y;
  const inst = normInst(p.institutionCode) || instDoCatalogo(p.catalogNumber);
  const chave = p.catalogNumber ? [p.institutionCode, p.collectionCode, p.catalogNumber].filter(Boolean).join(':')
    : p.barcode || hash([sci, lat, lng, date, p.locality].join('|'));
  return {
    src: 'splink', via: 'splink', id: 'sl' + chave, rec: p.recordedBy || '', uf: p.stateProvince || '', cty: p.county || '', inst,
    alt: num(p.minimumElevationInMeters), jflag: false, k: keyOf(sci, rank), sci, com: '', rank, tph: '', ph: '',
    lat, lng, date, grade: '', user: p.recordedBy || inst || '',
    place: [p.locality, p.county, p.stateProvince].filter(Boolean).join(', '), acc: num(p.coordinatePrecision) ?? undefined, obs: false,
    uri: linkSplink(p), ds: ['speciesLink', inst, p.collectionCode].filter(Boolean).join(' · '), inatId: 0, cat: catKey(inst, p.catalogNumber)
  };
}

/* ---------- coletores (um por fonte, todos com paginação completa) ---------- */
async function coletarInat() {
  const out = new Map();
  let depois = 0, total = 0;
  for (;;) {
    const j = await getJSON(`${INAT_API}/observations?project_id=${INAT_SLUG}&per_page=200&order=asc&order_by=id&id_above=${depois}&locale=pt-BR`);
    if (!total) total = j.total_results || 0;
    if (!j.results?.length) break;
    for (const o of j.results) { const r = slimInat(o); out.set(r.id, r); }
    depois = j.results[j.results.length - 1].id;
    if (out.size >= total) break;
    await sleep(1000); // limite recomendado pelo iNaturalist: ~1 requisição por segundo
  }
  return [...out.values()];
}

export async function gbifPaginas(qs, mapa) {
  let off = 0, count = null, retomadas = 0;
  for (;;) {
    const j = await getJSON(`https://api.gbif.org/v1/occurrence/search?taxonKey=5&${qs}&limit=300&offset=${off}`);
    if (count === null) count = j.count ?? null;
    const res = j.results || [];
    for (const o of res) { const r = slimGbif(o); mapa.set(r.id, r); }
    off += res.length;
    /* a API às vezes encerra a lista antes do fim (página vazia ou endOfRecords cedo demais): tenta de novo antes de aceitar */
    const faltando = count !== null && off < count * 0.98;
    if ((!res.length || j.endOfRecords) && faltando && retomadas < 3) { retomadas++; await sleep(3000 * retomadas); continue; }
    if (j.endOfRecords || !res.length || off + 300 > 100000) break;
    await sleep(200);
  }
  return { informados: count, recebidos: off };
}
/* Consulta as três formas de recortar o Espírito Santo (divisão administrativa do GBIF, polígono e texto do estado) e fica com a que
   trouxe mais registros. Antes a rotina usava a primeira que não dava erro, mas uma forma pode "funcionar" e devolver só uma parte
   (ex.: 4.474 registros em vez de 13.223) quando o GBIF reprocessa os dados. */
/* o retângulo em volta do ES também pega trechos de MG, BA e RJ: registros que declaram outro estado ficam de fora */
export function declaraOutroEstado(uf) {
  const t = String(uf || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[.,]/g, ' ').trim();
  if (!t) return false;
  return !/^(es|espirito santo|ilha da trindade|trindade|martim vaz|ilhas de trindade)\b/.test(t);
}
export async function coletarGbif() {
  try {
    const j = await getJSON(`https://api.gbif.org/v1/occurrence/search?datasetKey=${RB_DS}&limit=1`);
    JB.pub = j.results?.[0]?.publishingOrgKey || '';
  } catch { /* sem a organização, o JABOT é reconhecido pelos outros critérios */ }
  const formas = [['gadmGid=BRA.8_1', 'divisão administrativa (GADM)'], ['country=BR&geometry=' + encodeURIComponent(ES_WKT), 'polígono'], ['country=BR&hasCoordinate=true&' + ST_ES, 'texto do estado']];
  let melhor = null, ultimo = null;
  const tentativas = [];
  /* as três formas rodam ao mesmo tempo: o tempo total é o da mais lenta, não a soma (a rotina tem limite de tempo no GitHub) */
  const rodadas = await Promise.all(formas.map(async ([qs, nome]) => {
    const m = new Map();
    try { return { nome, m, r: await gbifPaginas(qs, m) }; } catch (e) { return { nome, erro: e }; }
  }));
  const candidatas = [];
  for (const { nome, m, r, erro } of rodadas) {
    if (erro) { ultimo = erro; tentativas.push({ forma: nome, erro: String(erro.message || erro) }); console.log(`::warning::gbif: a forma "${nome}" falhou: ${erro.message || erro}`); continue; }
    tentativas.push({ forma: nome, informados: r.informados, recebidos: r.recebidos, unicos: m.size });
    console.log(`gbif: ${nome}: ${m.size} registros únicos (${r.informados ?? '?'} informados pela API).`);
    candidatas.push({ mapa: m, nome });
  }
  /* O polígono é um retângulo em volta do estado e traz também pedaços de MG, BA e RJ (o painel os descarta, mas inflam a base).
     Por isso só vale quando as formas por divisão administrativa e por texto do estado trouxeram menos de 60% dele (resposta parcial). */
  const poligono = candidatas.find(c => c.nome === 'polígono');
  const proprias = candidatas.filter(c => c.nome !== 'polígono').sort((x, y) => y.mapa.size - x.mapa.size);
  melhor = proprias[0] || poligono || null;
  if (melhor && poligono && melhor !== poligono && melhor.mapa.size < poligono.mapa.size * 0.6) melhor = poligono;
  if (!melhor) throw new Error((ultimo?.message || 'falha') + ' (tentadas 3 formas de consulta)');
  if (melhor.nome === 'polígono') for (const [id, r] of melhor.mapa) if (declaraOutroEstado(r.uf)) melhor.mapa.delete(id);
  DIAG.gbif = { escolhida: melhor.nome, formas: tentativas };
  try { await gbifPaginas('country=BR&hasCoordinate=false&' + ST_ES, melhor.mapa); } catch { /* registros sem coordenadas: opcional */ }
  return [...melhor.mapa.values()];
}


/* speciesLink exige chave gratuita (secret SPLINK_API_KEY). Sem chave, é ignorado e os dados antigos ficam.
   Filtros iguais aos do site: reino Fungi e estado do ES. Inclui registros sem coordenadas. A API aceita vários
   valores separados por vírgula e devolve no máximo 5000 por página (numberMatched vem na primeira). */
export async function coletarSplink() {
  const chave = process.env.SPLINK_API_KEY;
  if (!chave) return null;
  const estados = encodeURIComponent('ES,Espírito Santo,Espirito Santo');
  const LIM = 5000;   // o total (~4,3 mil) cabe numa só página: sem paginação por offset, que nesta API repete e pula registros
  const url = off => `${SPLINK}?kingdom=Fungi&stateProvince=${estados}&offset=${off}&limit=${LIM}&apikey=${encodeURIComponent(chave)}`;
  const out = new Map(), assinatura = new Map();
  let total = null, recebidos = 0, identicos = 0, colisoes = 0;
  /* A API não garante ordem estável entre páginas: com offset, o mesmo registro vem em duas páginas e outros não vêm
     (4.292 recebidos, 1.292 repetidos idênticos, 3.000 únicos). Por isso repete a coleta e junta o que for novo,
     até uma passagem não acrescentar nada (máximo de 6). O offset avança pelo que a API realmente devolveu,
     para não pular registros se ela limitar o tamanho da página. */
  let passe = 0, antes = 0;
  do {
    passe++; antes = out.size;
    let off = 0;
    while (off <= 200000) {
      const j = await getJSON(url(off));
      if (j.error || j.detail) throw new Error(`speciesLink: ${j.error || j.detail}`);
      if (total === null) total = j.numberMatched ?? null;
      const feats = j.features || [];
      if (passe === 1 && off === 0 && feats[0]) console.log(`splink: campos recebidos: ${Object.keys(feats[0].properties || {}).join(', ')}`);
      for (const f of feats) {
        recebidos++;
        const r = slimSplink(f), h = hash(JSON.stringify(f.properties || {}));
        if (!assinatura.has(r.id)) { out.set(r.id, r); assinatura.set(r.id, h); continue; }
        if (assinatura.get(r.id) === h) { identicos++; continue; }   // o mesmo registro veio duas vezes na resposta
        r.id = `${r.id}~${h}`;                                       // registro diferente com o mesmo id: mantém os dois
        if (!out.has(r.id)) { out.set(r.id, r); colisoes++; } else identicos++;
      }
      off += feats.length;
      if (!feats.length || (total !== null && off >= total)) break;
      await sleep(500);
    }
    console.log(`splink: passagem ${passe}: ${out.size} únicos (${out.size - antes} novos nesta passagem).`);
  } while (out.size > antes && passe < 6);
  console.log(`splink: ${total ?? '?'} informados pela API, ${recebidos} recebidos, ${identicos} repetidos idênticos, ${colisoes} distintos com o mesmo id, ${out.size} únicos.`);
  DIAG.splink = { informados: total, recebidos, repetidos: identicos, mesmoIdDistintos: colisoes, unicos: out.size, passagens: passe };
  if (total && out.size < total * 0.9) console.log(`::warning::splink: ${out.size} registros únicos de ${total} informados (${recebidos} recebidos, ${identicos} repetidos idênticos). Se "recebidos" ficar abaixo do total, a API repetiu ou pulou páginas.`);
  return [...out.values()];
}

/* ---------- Flora e Funga do Brasil (checklist oficial) ---------- */
async function baixarArquivo(url, destino) {
  const r = await fetch(url, { signal: AbortSignal.timeout(15 * 60 * 1000), headers: { 'User-Agent': 'funga-capixaba-atualizador (GitHub Actions)' } });
  if (!r.ok) throw new Error(`HTTP ${r.status} em ${url}`);
  await pipeline(Readable.fromWeb(r.body), createWriteStream(destino));
  return { lastModified: r.headers.get('last-modified') || null };
}

/* lê uma tabela TSV de dentro do zip (usa o unzip do sistema, presente no ubuntu-latest), linha a linha */
function lerTabela(zip, nome, aoLinha) {
  return new Promise((resolve, reject) => {
    const p = spawn('unzip', ['-p', zip, nome]);
    const rl = readline.createInterface({ input: p.stdout, crlfDelay: Infinity });
    let cab = null;
    rl.on('line', l => {
      if (!l) return;
      const c = l.split('\t');
      if (!cab) { cab = c.map(h => h.replace(/^\ufeff/, '').replace(/^.*[\/#]/, '').trim()); return; }
      const o = {};
      for (let i = 0; i < cab.length; i++) o[cab[i]] = c[i];
      aoLinha(o);
    });
    const fim = new Promise(r => rl.on('close', r));
    const saida = new Promise((res, rej) => { p.on('error', rej); p.on('close', code => (code === 0 || code === null ? res() : rej(new Error(`unzip falhou (${code}) ao abrir ${nome}`)))); });
    p.stderr.on('data', () => {});
    Promise.all([fim, saida]).then(() => resolve(cab), reject);
  });
}

const FFB_ACEITO = /^(NOME_ACEITO|ACCEPTED)$/i, FFB_SIN = /^(SINONIMO|SYNONYM)$/i;
async function atualizarFfb() {
  const zip = path.join(os.tmpdir(), 'ffb-dwca.zip');
  let meta = null, erro = null, urlUsada = '';
  for (const u of FFB_URLS) { try { meta = await baixarArquivo(u, zip); urlUsada = u; break; } catch (e) { erro = e; } }
  if (!meta) throw new Error(`não foi possível baixar o arquivo do IPT: ${erro?.message}`);

  const taxa = new Map();
  const cab = await lerTabela(zip, 'taxon.txt', o => {
    if (!/fungi/i.test(o.kingdom || '')) return;
    taxa.set(o.id, { g: (o.genus || '').trim(), e: (o.specificEpithet || '').trim(), r: o.taxonRank || '', st: o.taxonomicStatus || '', aid: o.acceptedNameUsageID || '', an: o.acceptedNameUsage || '',
      hi: { genus: (o.genus || '').trim(), family: (o.family || '').trim(), order: (o.order || '').trim(), class: (o.class || '').trim(), phylum: (o.phylum || '').trim() } });
  });
  if (!cab || !['id', 'kingdom', 'genus', 'specificEpithet', 'taxonomicStatus'].every(c => cab.includes(c)))
    throw new Error(`taxon.txt com estrutura inesperada (colunas: ${(cab || []).join(', ')})`);
  if (taxa.size < 1000) throw new Error(`apenas ${taxa.size} registros de Fungi no taxon.txt; arquivo suspeito`);

  const dist = new Map(); // id -> 1 (consta o ES) | 0 (tem distribuição, sem o ES)
  await lerTabela(zip, 'distribution.txt', o => {
    if (!taxa.has(o.id)) return;
    const es = /^BR-ES$/i.test((o.locationID || '').trim()) || /Esp[ií]rito Santo/i.test(o.locality || '');
    dist.set(o.id, dist.get(o.id) === 1 || es ? 1 : 0);
  });
  const esDe = id => (dist.has(id) ? dist.get(id) : -1);
  const binomio = t => (t.g && t.e ? `${t.g} ${t.e}` : '');
  const ehEsp = t => /^(ESPECIE|SPECIES)$/i.test(t.r);

  const names = {};
  let nA = 0, nS = 0;
  // 1) nomes aceitos (espécies); 2) sinônimos; 3) infraespecíficos só se o binômio ainda não existir
  for (const [id, t] of taxa) if (ehEsp(t) && FFB_ACEITO.test(t.st) && binomio(t)) { const k = keyOf(binomio(t)); if (!names[k]) { names[k] = ['A', '', esDe(id)]; nA++; } }
  for (const [, t] of taxa) {
    if (!ehEsp(t) || !FFB_SIN.test(t.st) || !binomio(t)) continue;
    const k = keyOf(binomio(t));
    if (names[k]) continue;
    const ac = taxa.get(t.aid);
    const nome = ac && binomio(ac) ? binomio(ac) : String(t.an).split(/\s+/).slice(0, 2).join(' ');
    if (!nome) continue;
    names[k] = ['S', nome, ac ? esDe(t.aid) : -1]; nS++;
  }
  for (const [id, t] of taxa) {
    if (ehEsp(t) || !binomio(t)) continue;
    const k = keyOf(binomio(t));
    if (names[k]) continue;
    if (FFB_ACEITO.test(t.st)) names[k] = ['A', '', esDe(id)];
  }

  // gênero, família, ordem, classe e filo: existem na lista? Alguma espécie aceita do grupo tem o ES na distribuição? (1 sim | 0 não | -1 sem dados)
  const higher = { genus: {}, family: {}, order: {}, class: {}, phylum: {} };
  const junta = (a, b) => (a === 1 || b === 1 ? 1 : a === 0 || b === 0 ? 0 : -1);
  for (const [id, t] of taxa) {
    if (!ehEsp(t) || !FFB_ACEITO.test(t.st)) continue;
    const es = esDe(id);
    for (const [nivel, nome] of Object.entries(t.hi)) {
      if (!nome) continue;
      const k = keyOf(nome);
      higher[nivel][k] = k in higher[nivel] ? junta(higher[nivel][k], es) : es;
    }
  }
  let antigos = null;
  try { antigos = JSON.parse(await fs.readFile(FFB_PATH, 'utf-8')); } catch { /* primeira vez */ }
  const mudou = !antigos || JSON.stringify(antigos.names) !== JSON.stringify(names) || JSON.stringify(antigos.higher) !== JSON.stringify(higher);
  if (mudou) {
    await fs.mkdir(path.dirname(FFB_PATH), { recursive: true });
    await fs.writeFile(FFB_PATH, JSON.stringify({
      source: 'Flora e Funga do Brasil (JBRJ, arquivo Darwin Core do IPT)', url: urlUsada.replace(/^http:/, 'https:'),
      lastModified: meta.lastModified, generated: new Date().toISOString(),
      counts: { accepted: nA, synonyms: nS, names: Object.keys(names).length, families: Object.keys(higher.family).length, genera: Object.keys(higher.genus).length },
      // chave normalizada -> [situação (A aceito | S sinônimo), nome aceito (só para sinônimos), ES (1 consta | 0 não consta | -1 sem dados)]
      names,
      // níveis acima de espécie: chave normalizada -> ES (1 | 0 | -1)
      higher
    }), 'utf-8');
  }
  console.log(`Flora e Funga do Brasil: ${nA} nomes aceitos, ${nS} sinônimos${mudou ? ' (arquivo atualizado)' : ' (sem mudanças)'}.`);
  await fs.rm(zip, { force: true });
  return { ok: true, names: Object.keys(names).length, accepted: nA, synonyms: nS, changed: mudou, lastModified: meta.lastModified };
}

/* ---------- linhagem taxonômica de cada nome (reino, filo, classe, ordem, família) ----------
   Serve para o painel separar Fungi do que não é Fungi e agrupar por filo, usando o Outline of Fungi como
   referência (data/outline-fungi.json). A linhagem vem do GBIF Backbone (species/match), primeiro com a dica
   kingdom=Fungi (resolve homônimos) e, se não houver correspondência confiável, sem a dica (revela organismos
   que as bases lançam como "Fungi" mas não são, como Myxomycetes e Oomycota). */
const camposLinhagem = j => [j.kingdom || '', j.phylum || '', j.class || '', j.order || '', j.family || ''];
const matchOk = j => j && j.matchType && j.matchType !== 'NONE' && (j.confidence == null || j.confidence >= 90);
/* Para um nome que o GBIF trata como sinônimo (ex.: Chiodecton sanguineum = Herpothallon sanguineum), a classificação devolvida já é a do nome
   aceito; guardamos também o nome aceito, porque é o GÊNERO ATUAL que decide a família no Outline of Fungi. */
const nomeAceito = j => (j && (j.synonym || j.status === 'SYNONYM') ? String(j.species || j.genus || j.canonicalName || '').toLowerCase() : '');
export async function resolverLinhagem(nome) {
  const base = 'https://api.gbif.org/v1/species/match?strict=false&name=' + encodeURIComponent(nome);
  let j = await getJSON(base + '&kingdom=Fungi');
  if (matchOk(j) && j.kingdom === 'Fungi') return { l: camposLinhagem(j), aceito: nomeAceito(j) };
  j = await getJSON(base);
  return matchOk(j) ? { l: camposLinhagem(j), aceito: nomeAceito(j) } : { l: [], aceito: '' };
}
const CAMPOS_TAX = ['kingdom', 'phylum', 'class', 'order', 'family'];
/* O Outline of Fungi (https://www.outlineoffungi.org) manda na classificação: filo, classe, ordem e família.
   1) Pelo gênero: se o gênero do nome consta no Outline (data/outline-taxa.json), família, ordem, classe e filo passam a ser os dele.
   2) Pelos níveis superiores: se a ordem (ou, na falta dela, a classe) consta em data/outline-fungi.json, filo e classe passam a ser os dele.
   (se o Index Fungorum ou o GBIF dizem que o nome é sinônimo, vale o gênero do nome atual: Chiodecton sanguineum → Herpothallon → Arthoniaceae)
   3) Sinônimos do Outline (ex.: Wiesneriomycetales = Tubeufiales, Candelariomycetes = Lichinomycetes) viram o nome aceito.
   Campos que o Outline deixa em branco ("incertae sedis") não apagam o que o GBIF trouxe. O que o Outline não cobre continua vindo
   do GBIF e aparece na auditoria. `divergencias` (opcional) recebe os nomes cuja família mudou, para conferência. */
export function alinharComOutline(final, outline, taxa = null, divergencias = null, aceitos = {}) {
  const ordens = new Map(), classes = new Map();
  const marca = (m, k, v) => m.set(k, m.has(k) && m.get(k).chave !== v.chave ? { ambiguo: true } : v);
  for (const [ph, cls] of Object.entries(outline?.fungi || {})) for (const [c, ords] of Object.entries(cls)) {
    marca(classes, c, { ph, chave: ph });
    for (const o of ords) marca(ordens, o, { ph, c, chave: `${ph}|${c}` });
  }
  const gen = taxa?.generos || {}, fam = taxa?.familias || {}, sin = taxa?.sinonimos || {};
  const cap = t => t.charAt(0).toUpperCase() + t.slice(1);
  let n = 0;
  for (const [k, v] of Object.entries(final)) {
    if (!v || v.length < 5 || v[0] !== 'Fungi') continue;
    const novo = [...v], palavras = (aceitos[k] || k).split(' '), g = cap(palavras[0]);   // o gênero ATUAL (nome aceito) decide a família
    const aceito = gen[g] ? g : (sin.generos?.[g] ?? g);                   // gênero aceito nunca vira sinônimo
    if (gen[aceito]) {                                                    // 1) pelo gênero
      const [f, o, c, p] = gen[aceito];
      if (p) novo[1] = p;
      if (c && c !== 'Incertae sedis') novo[2] = c;
      if (o) novo[3] = o;
      if (f) novo[4] = f;
    } else if (palavras.length === 1 && fam[cap(k)]) {                    // nome de família: usa a ordem/classe/filo dela
      const [o, c, p] = fam[cap(k)];
      if (p) novo[1] = p;
      if (c && c !== 'Incertae sedis') novo[2] = c;
      if (o) novo[3] = o;
      novo[4] = cap(k);
    }
    if (!fam[novo[4]] && sin.familias?.[novo[4]]) novo[4] = sin.familias[novo[4]];
    const fo = fam[novo[4]];                                              // a família no Outline define a ordem (ex.: Graphidaceae → Graphidales)
    if (fo) { const [o, c, p] = fo; if (p) novo[1] = p; if (c && c !== 'Incertae sedis') novo[2] = c; if (o) novo[3] = o; }       // 3) sinônimos
    if (!ordens.has(novo[3]) && sin.ordens?.[novo[3]]) novo[3] = sin.ordens[novo[3]];
    if (!classes.has(novo[2]) && sin.classes?.[novo[2]]) novo[2] = sin.classes[novo[2]];
    const od = ordens.get(novo[3]), cl = classes.get(novo[2]);           // 2) níveis superiores
    if (novo[3] && od && !od.ambiguo) { novo[1] = od.ph; if (od.c !== 'Incertae sedis') novo[2] = od.c; }
    else if (!novo[3] && novo[2] && cl && !cl.ambiguo) novo[1] = cl.ph;
    if (novo.some((x, i) => x !== v[i])) {
      final[k] = novo; n++;
      if (divergencias && novo[4] !== v[4]) divergencias.push({ nome: k, gbif: { ordem: v[3], familia: v[4] }, outline: { ordem: novo[3], familia: novo[4] } });
    }
  }
  return n;
}

/* aplica data/taxonomia-correcoes.json: { "correcoes": { "nome completo": {family:"..."} }, "generos": { "gênero": {...} }, "familias": { "Família": {order:"..."} } } (ordem de aplicação: nomes, gêneros, famílias) */
export function aplicarCorrecoes(final, corr) {
  let n = 0;
  const aplica = (k, c) => {
    const v = final[k] && final[k].length ? [...final[k]] : ['', '', '', '', ''];
    let mudou = false;
    CAMPOS_TAX.forEach((campo, i) => { if (typeof c[campo] === 'string' && v[i] !== c[campo]) { v[i] = c[campo]; mudou = true; } });
    if (mudou) { final[k] = v; n++; }
  };
  for (const [k, c] of Object.entries(corr.correcoes || {})) if (k in final) aplica(k, c);
  for (const [g, c] of Object.entries(corr.generos || {})) for (const k of Object.keys(final)) if (k.split(' ')[0] === g) aplica(k, c);
  for (const [f, c] of Object.entries(corr.familias || {})) for (const k of Object.keys(final)) if (final[k]?.[4] === f) aplica(k, c);   // todos os taxa de uma família
  return n;
}
/* aponta incoerências para conferência humana (não altera nada): gêneros com mais de uma família, famílias com mais de uma
   ordem e ordens que o Outline of Fungi não reconhece dentro do filo informado */
export function auditarTaxonomia(final, outline, aceitos = {}) {
  const gen = new Map(), fam = new Map();
  const ordensOutline = new Map();
  for (const [ph, classes] of Object.entries(outline?.fungi || {})) for (const ords of Object.values(classes)) for (const o of ords) (ordensOutline.get(o) || ordensOutline.set(o, new Set()).get(o)).add(ph);
  const ordensSuspeitas = [];
  for (const [k, v] of Object.entries(final)) {
    if (!v || v.length < 5) continue;
    const [, ph, , od, fa] = v, g = (aceitos[k] || k).split(' ')[0];   // nomes antigos contam no gênero atual
    if (fa) {
      const m = gen.get(g) || gen.set(g, new Map()).get(g);
      (m.get(fa) || m.set(fa, []).get(fa)).push(k);
      (fam.get(fa) || fam.set(fa, new Set()).get(fa)).add(od);
    }
    if (od && outline?.fungi && !(ordensOutline.get(od) || new Set()).has(ph)) ordensSuspeitas.push({ nome: k, filo: ph, ordem: od });
  }
  const generos = [...gen].filter(([, m]) => m.size > 1).map(([g, m]) => ({ genero: g, familias: Object.fromEntries([...m].map(([f, l]) => [f, l.length > 6 ? [...l.slice(0, 6), `… +${l.length - 6}`] : l])) })).sort((a, b) => a.genero.localeCompare(b.genero));
  const familias = [...fam].filter(([, o]) => o.size > 1).map(([f, o]) => ({ familia: f, ordens: [...o].sort() })).sort((a, b) => a.familia.localeCompare(b.familia));
  return { generosComMaisDeUmaFamilia: generos, familiasComMaisDeUmaOrdem: familias, ordensForaDoOutline: ordensSuspeitas.sort((a, b) => a.nome.localeCompare(b.nome)) };
}
export async function atualizarTaxonomia(raw) {
  const nomes = new Map();
  for (const a of Object.values(raw)) for (const o of a) if (o.k && o.sci && !nomes.has(o.k)) nomes.set(o.k, o.sci);
  let ant = { taxa: {} };
  try { ant = JSON.parse(await fs.readFile(TAX_PATH, 'utf-8')); } catch { /* primeira vez */ }
  const taxa = {}, aceitos = {};
  const recomeca = (ant.schema || 1) < 3;   // arquivos antigos não guardavam o nome aceito: reclassifica tudo uma vez
  for (const [k, v] of Object.entries(ant.taxa || {})) if (!recomeca && nomes.has(k) && !(process.env.REFRESH_TAXONOMIA && !v.length)) { taxa[k] = v; if (ant.aceitos?.[k]) aceitos[k] = ant.aceitos[k]; }
  const faltam = [...nomes].filter(([k]) => !(k in taxa));
  let i = 0, falhas = 0, novos = 0;
  const trabalhador = async () => {
    while (i < faltam.length && falhas < 40) {
      const [k, nome] = faltam[i++];
      try {
        const r = await resolverLinhagem(nome); taxa[k] = r.l; novos++; falhas = 0;
        const atual = await consultarIndexFungorum(k) || r.aceito;                 // o Index Fungorum manda; o GBIF completa
        if (atual && atual !== k) aceitos[k] = atual;
      }
      catch { falhas++; }
      await sleep(40);
    }
  };
  await Promise.all(Array.from({ length: 6 }, trabalhador));
  if (falhas >= 40) throw new Error('GBIF instável: a classificação foi interrompida (os nomes já resolvidos foram guardados)');
  const final = {};
  for (const k of [...nomes.keys()].sort()) if (k in taxa) final[k] = taxa[k];
  let outline = null;
  try { outline = JSON.parse(await fs.readFile(OUTLINE_PATH, 'utf-8')); } catch { /* sem Outline */ }
  let outlineTaxa = null;
  try { outlineTaxa = JSON.parse(await fs.readFile(OUTLINE_TAXA_PATH, 'utf-8')); } catch { /* sem famílias/gêneros do Outline */ }
  const divergencias = [];
  const alinhados = alinharComOutline(final, outline, outlineTaxa, divergencias, aceitos);   // 1º o Outline manda em filo, classe, ordem e família
  let corr = {};
  try { corr = JSON.parse(await fs.readFile(TAX_CORR_PATH, 'utf-8')); } catch { /* sem correções */ }
  const corrigidos = aplicarCorrecoes(final, corr);             // 2º as correções manuais valem por cima de tudo
  const aud = auditarTaxonomia(final, outline, aceitos);
  const audTxt = JSON.stringify({ note: 'Gerado pela rotina semanal. Aponta incoerências da classificação para conferência; para corrigir, use data/taxonomia-correcoes.json. "familiaAlteradaPeloOutline" lista os nomes cuja família o GBIF trazia diferente do Outline of Fungi (o Outline vale; se for um nome antigo de espécie hoje em outro gênero, corrija o nome em taxonomia-correcoes.json).', familiaAlteradaPeloOutline: divergencias.sort((x, y) => x.nome.localeCompare(y.nome)), ...aud }, null, 1);
  let audAnt = ''; try { audAnt = await fs.readFile(TAX_AUD_PATH, 'utf-8'); } catch { /* primeira vez */ }
  if (audAnt !== audTxt) { await fs.mkdir(path.dirname(TAX_AUD_PATH), { recursive: true }); await fs.writeFile(TAX_AUD_PATH, audTxt, 'utf-8'); }
  const aceitosFinal = Object.fromEntries(Object.entries(aceitos).filter(([k]) => k in final).sort(([x], [y]) => x.localeCompare(y)));
  const mudou = recomeca || !ant.taxa || JSON.stringify(ant.taxa) !== JSON.stringify(final) || JSON.stringify(ant.aceitos || {}) !== JSON.stringify(aceitosFinal);
  if (mudou) {
    await fs.mkdir(path.dirname(TAX_PATH), { recursive: true });
    await fs.writeFile(TAX_PATH, JSON.stringify({ source: 'GBIF Backbone (species/match) e Index Fungorum (sinonímia), alinhados ao Outline of Fungi', schema: 3, generated: new Date().toISOString(), fields: ['kingdom', 'phylum', 'class', 'order', 'family'], aceitos: aceitosFinal, taxa: final }), 'utf-8');
  }
  const semMatch = Object.values(final).filter(v => !v.length).length;
  console.log(`Taxonomia: ${Object.keys(final).length} nomes (${novos} novos, ${semMatch} sem correspondência)${mudou ? ' (arquivo atualizado)' : ' (sem mudanças)'}.`);
  console.log(`Taxonomia: ${alinhados} nomes alinhados ao Outline of Fungi, ${corrigidos} correções manuais aplicadas; auditoria: ${aud.generosComMaisDeUmaFamilia.length} gêneros com mais de uma família, ${aud.familiasComMaisDeUmaOrdem.length} famílias com mais de uma ordem, ${aud.ordensForaDoOutline.length} ordens fora do Outline.`);
  return { ok: true, total: Object.keys(final).length, novos, semCorrespondencia: semMatch, changed: mudou, alinhados, corrigidos, auditoria: { generos: aud.generosComMaisDeUmaFamilia.length, familias: aud.familiasComMaisDeUmaOrdem.length, ordens: aud.ordensForaDoOutline.length } };
}

/* ---------- base atual ---------- */
async function carregarBase() {
  try {
    const j = JSON.parse(await fs.readFile(DATA_PATH, 'utf-8'));
    for (const s of FONTES) j.raw[s] ||= [];
    j.syncHistory ||= [];
    j.version ||= 0;
    return j;
  } catch {
    return { funga: 1, version: 0, lastUpdated: null, syncHistory: [], raw: Object.fromEntries(FONTES.map(s => [s, []])) };
  }
}

const GRUPOS = {
  inat: o => o.src === 'inat',
  gbif: o => o.via === 'gbif',
  sibbr: o => o.via === 'sibbr',
  splink: o => o.src === 'splink'
};
const semEnriquecimento = o => JSON.stringify(Object.fromEntries(Object.entries(o).filter(([k]) => !ENRICH.has(k))));

/* ---- Limite do Espírito Santo -------------------------------------------------------------------------------------------------
   Os registros chegam das fontes como "do ES" (pelo projeto, pelo estado informado ou pela divisão administrativa), mas algumas coordenadas
   caem fora do estado. A rotina descarta esses registros e os lista em data/registros-descartados.csv. O critério é o mesmo do painel:
   dentro do contorno do ES (IBGE) com tolerância de 0,03° perto da costa, ou dentro do arquipélago de Trindade e Martim Vaz. */
const TRINDADE = (x, y) => y >= -20.65 && y <= -20.35 && x >= -29.5 && x <= -28.7;
const CAIXA_ES = (x, y) => y >= -21.4 && y <= -17.8 && x >= -41.95 && x <= -39.6;   // plano B sem o contorno do IBGE
const noAnel = (x, y, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const a = r[i], b = r[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
const pertoDoAnel = (x, y, r, t) => {
  for (let i = 1; i < r.length; i++) {
    const a = r[i - 1], b = r[i], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
    let u = L2 ? ((x - a[0]) * dx + (y - a[1]) * dy) / L2 : 0; u = Math.max(0, Math.min(1, u));
    const px = a[0] + u * dx - x, py = a[1] + u * dy - y; if (px * px + py * py < t * t) return true;
  }
  return false;
};
export function criarLimite(geojson) {
  const polis = [];
  for (const f of geojson?.features || []) {
    const g = f.geometry; if (!g) continue;
    const ps = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    for (const p of ps) { let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; p[0].forEach(([x, y]) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }); polis.push({ p, bb: [x0, y0, x1, y1] }); }
  }
  if (!polis.length) return null;
  return { tipo: 'contorno do IBGE', poligonos: polis.length, dentro(x, y, t = 0.05) {
    for (const { p, bb } of polis) {
      if (x < bb[0] - t || x > bb[2] + t || y < bb[1] - t || y > bb[3] + t) continue;
      if (noAnel(x, y, p[0]) && !p.slice(1).some(h => noAnel(x, y, h))) return true;
      if (pertoDoAnel(x, y, p[0], t)) return true;
    }
    return false;
  } };
}
export const limiteCaixa = { tipo: 'caixa em volta do ES (sem o contorno do IBGE)', dentro: (x, y) => CAIXA_ES(x, y) };
const URLS_LIMITE = [
  'https://servicodados.ibge.gov.br/api/v3/malhas/estados/32?formato=application/vnd.geo+json&qualidade=intermediaria',
  'https://servicodados.ibge.gov.br/api/v3/malhas/estados/32?formato=application/vnd.geo+json&qualidade=minima',
  'https://servicodados.ibge.gov.br/api/v3/malhas/estados/32?formato=application/vnd.geo+json&intrarregiao=municipio&qualidade=minima',
  'https://cdn.jsdelivr.net/gh/tbrugz/geodata-br@master/geojson/geojs-32-mun.json'
];
async function carregarLimite() {
  for (const u of URLS_LIMITE) {
    try {
      const g = await getJSON(u, 2), lim = criarLimite(g);
      if (lim) { await fs.mkdir(path.dirname(LIMITE_PATH), { recursive: true }); await fs.writeFile(LIMITE_PATH, JSON.stringify(g), 'utf-8'); return lim; }
    } catch { /* tenta a próxima */ }
  }
  try { const lim = criarLimite(JSON.parse(await fs.readFile(LIMITE_PATH, 'utf-8'))); if (lim) { lim.tipo += ' (cópia guardada no repositório)'; return lim; } } catch { /* sem cópia */ }
  console.log('::warning::Contorno do ES indisponível (IBGE e cópia guardada); o limite usa só uma caixa em volta do estado.');
  return limiteCaixa;
}
/* true se o registro pode ficar: sem coordenadas (não há como testar), dentro do ES ou de Trindade e Martim Vaz.
   Coordenadas obscurecidas pelo iNaturalist (ou com precisão pior que 10 km) têm margem maior (0,25°), porque a posição real é desconhecida. */
export function dentroDoLimite(r, limite) {
  if (r.lat === null || r.lat === undefined || r.lng === null || r.lng === undefined) return true;
  const x = +r.lng, y = +r.lat;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  if (TRINDADE(x, y)) return true;
  const incerta = r.obs === true || (r.acc != null && r.acc > 10000);
  return limite.dentro(x, y, incerta ? 0.25 : 0.05);
}
/* Cada registro passa por quatro testes, nesta ordem:
   1) coordenada 0 (ou com um 0): valor-reserva da origem, inválido; o registro fica SEM coordenadas, com alerta;
   2) coordenada fora do ES: se o sinal negativo se perdeu na origem (latitude e longitude do Brasil chegam positivas) e, com o sinal
      restaurado, o ponto cai dentro do ES, a coordenada é corrigida, com alerta e com o valor original guardado em coordOrig;
   3) ainda fora do ES e de Trindade: descartado (guardado em `descartados`, por id);
   4) dentro do ES, mas com outro estado informado na origem: mantido, com alerta.
   Os alertas são refeitos a cada passagem a partir de coordOrig e do estado informado. */
export function aplicarLimite(lista, limite, descartados, ajustes = {}) {
  const mantidos = [];
  for (const r of lista) {
    const aj = ajustes[r.id];                                   // 0) correção manual (data/coordenadas-correcoes.json) vale antes de tudo
    if (aj) {
      if (!r.coordOrig && r.lat !== null && r.lat !== undefined) r.coordOrig = [r.lat, r.lng];
      if (aj.semCoordenadas) { r.lat = null; r.lng = null; } else if (Number.isFinite(+aj.lat) && Number.isFinite(+aj.lng)) { r.lat = +aj.lat; r.lng = +aj.lng; }
      r.ajusteManual = aj.motivo || 'correção manual';
    } else delete r.ajusteManual;
    if (!r.ajusteManual && r.lat !== null && r.lat !== undefined && (+r.lat === 0 || +r.lng === 0)) { r.coordOrig = [r.lat, r.lng]; r.lat = null; r.lng = null; }
    if (r.lat !== null && r.lat !== undefined && !dentroDoLimite(r, limite)) {
      const la = +r.lat, lo = +r.lng, cla = la > 0 ? -la : la, clo = lo > 0 ? -lo : lo;
      if (!r.ajusteManual && (la > 0 || lo > 0) && Number.isFinite(cla) && Number.isFinite(clo) && (TRINDADE(clo, cla) || limite.dentro(clo, cla, 0))) { r.coordOrig = [r.lat, r.lng]; r.lat = cla; r.lng = clo; }
      else { descartados.set(r.id, r); continue; }
    }
    const avisos = [];
    if (r.ajusteManual) avisos.push(`Coordenada corrigida manualmente (${r.coordOrig ? 'original: ' + r.coordOrig.join(', ') : 'sem coordenada na origem'}): ${r.ajusteManual}`);
    else if (r.coordOrig) avisos.push(r.lat === null ? `Coordenadas inválidas na origem (${r.coordOrig.join(', ')}): registro mantido sem coordenadas` : `Coordenada corrigida pela rotina: a origem informava ${r.coordOrig.join(', ')} (sinal negativo perdido); o ponto corrigido está no ES`);
    if (r.lat !== null && r.lat !== undefined && declaraOutroEstado(r.uf)) avisos.push(`Estado informado na origem: “${r.uf}”, mas as coordenadas estão no Espírito Santo`);
    if (avisos.length) r.alerta = avisos.join(' · '); else delete r.alerta;
    mantidos.push(r);
  }
  return mantidos;
}
export function csvDescartados(descartados) {
  const q = v => { const t = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  const cab = ['fonte', 'id', 'nome', 'estado_informado', 'municipio_informado', 'latitude', 'longitude', 'data', 'coletor_ou_observador', 'link', 'motivo'];
  const linhas = [...descartados.values()].sort((a, b) => (a.src + a.id < b.src + b.id ? -1 : 1))
    .map(r => [r.src, r.id, r.sci, r.uf, r.cty, r.lat, r.lng, r.date, r.rec || r.user, r.uri, (r.coordOrig ? 'coordenadas fora do ES e de Trindade e Martim Vaz (mesmo com o sinal corrigido)' : 'coordenadas fora do ES e de Trindade e Martim Vaz')].map(q).join(','));
  return '\ufeff' + cab.join(',') + '\n' + linhas.join('\n') + (linhas.length ? '\n' : '');
}

export async function main() {
  const base = await carregarBase();
  /* O SiBBr deixou de ser consultado (o servidor bloqueia as execuções do GitHub com HTTP 403): os registros antigos dele saem da base. */
  const todosAntigos = FONTES.flatMap(s => base.raw[s]);
  const antigos = todosAntigos.filter(o => o.via !== 'sibbr');
  if (todosAntigos.length !== antigos.length) console.log(`SiBBr: fonte descontinuada; ${todosAntigos.length - antigos.length} registros antigos removidos da base.`);

  const consultas = { inat: coletarInat, gbif: coletarGbif, splink: coletarSplink };
  const nomes = Object.keys(consultas);
  const resultados = await Promise.allSettled(nomes.map(n => comTempo(n, consultas[n](), 22 * 60000)));

  const novos = {}, falhas = [], puladas = [], motivos = {}, mudancas = {};
  resultados.forEach((res, i) => {
    const nome = nomes[i], velhos = antigos.filter(GRUPOS[nome]).length;
    if (res.status === 'rejected') { falhas.push(nome); motivos[nome] = String(res.reason?.message || res.reason); console.log(`::warning::${nome}: ${motivos[nome]}`); return; }
    if (res.value === null) { puladas.push(nome); console.log(`${nome}: ignorada (sem chave de API). Dados anteriores mantidos.`); return; }
    if (velhos >= 20 && res.value.length < velhos * (nome === 'splink' ? 0.9 : MIN_RATIO)) {
      falhas.push(nome);
      motivos[nome] = `voltou com ${res.value.length} registros contra ${velhos} na base (resposta parcial)`;
      console.log(`::warning::${nome}: voltou com ${res.value.length} registros contra ${velhos} na base. Resposta tratada como parcial; dados anteriores mantidos.`);
      return;
    }
    novos[nome] = res.value;
    DIAG[nome] = { ...(DIAG[nome] || {}), coletados: res.value.length, anteriores: velhos };
    console.log(`${nome}: ${res.value.length} registros coletados.`);
  });

  if (!Object.keys(novos).length) throw new Error('Nenhuma fonte retornou dados utilizáveis. Base não alterada.');

  /* limite do ES: registros fora do estado e de Trindade e Martim Vaz são descartados e listados; os que declaram outro estado, mas estão no ES, recebem alerta */
  const limite = await carregarLimite();
  let ajustes = {};
  try { ajustes = JSON.parse(await fs.readFile(AJUSTES_PATH, 'utf-8')).correcoes || {}; } catch { /* sem correções manuais */ }
  const descartados = new Map();
  for (const nome of Object.keys(novos)) novos[nome] = aplicarLimite(novos[nome], limite, descartados, ajustes);
  console.log(`Limite do ES (${limite.tipo}); ${Object.keys(ajustes).length} correções manuais de coordenadas.`);

  /* upsert por id: mantém o objeto antigo (com campos calculados pelo app) quando nada mudou */
  const finais = [];
  let add = 0, chg = 0, rem = 0;
  for (const [nome, pertence] of Object.entries(GRUPOS)) {
    const velhos = antigos.filter(pertence);
    if (!novos[nome]) { finais.push(...aplicarLimite(velhos, limite, descartados, ajustes)); continue; }
    for (const o of velhos) if (!dentroDoLimite(o, limite)) descartados.set(o.id, o);   // registros antigos já gravados fora do limite
    const porId = new Map(velhos.map(o => [o.id, o]));
    const vistos = new Set();
    const d = (mudancas[nome] = { added: 0, changed: 0, removed: 0 });
    for (const r of novos[nome]) {
      vistos.add(r.id);
      const antigo = porId.get(r.id);
      if (!antigo) { add++; d.added++; finais.push(r); }
      else if (semEnriquecimento(antigo) === JSON.stringify(r)) finais.push(antigo);
      else { chg++; d.changed++; finais.push(r); }
    }
    for (const id of porId.keys()) if (!vistos.has(id)) { rem++; d.removed++; }
  }
  finais.push(...aplicarLimite(antigos.filter(o => !Object.values(GRUPOS).some(f => f(o))), limite, descartados, ajustes)); // registros fora dos grupos: preservados

  const raw = Object.fromEntries(FONTES.map(s => [s, []]));
  for (const r of finais) (raw[r.src] ||= []).push(r);
  for (const s in raw) raw[s].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)); // ordem estável = diffs pequenos no Git
  const porFonte = Object.fromEntries(Object.entries(raw).map(([s, a]) => [s, a.length]));
  const total = Object.values(porFonte).reduce((a, b) => a + b, 0);

  const agora = new Date();
  const mudou = add + chg + rem > 0 || base.version === 0;
  let version = base.version;

  if (mudou) {
    version += 1;
    const rotulo = agora.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
    const historico = [...base.syncHistory, {
      version: `v${version}`, label: `v${version} (${rotulo})`, date: agora.toISOString(),
      total, added: add, changed: chg, removed: rem, bySource: porFonte, changes: mudancas
    }].slice(-MAX_HISTORY);
    const saida = { funga: 1, version, lastUpdated: agora.toISOString(), syncHistory: historico, raw };
    await fs.mkdir(path.dirname(DATA_PATH), { recursive: true });
    const tmp = DATA_PATH + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(saida), 'utf-8');
    await fs.rename(tmp, DATA_PATH);
    console.log(`Base atualizada para v${version}: +${add} novos, ${chg} alterados, ${rem} removidos (total ${total}).`);
  } else {
    console.log(`Nenhuma mudança. Versão v${version} mantida (total ${total}).`);
  }

  let ffb;
  try { ffb = await atualizarFfb(); }
  catch (e) { ffb = { ok: false, error: String(e.message || e) }; console.log(`::warning::Flora e Funga do Brasil: ${ffb.error}. Arquivo anterior mantido.`); }

  let taxo;
  try { taxo = await atualizarTaxonomia(raw); }
  catch (e) { taxo = { ok: false, error: String(e.message || e) }; console.log(`::warning::Taxonomia: ${taxo.error}. Arquivo anterior mantido.`); }

  const descPorFonte = {};
  for (const r of descartados.values()) descPorFonte[r.src] = (descPorFonte[r.src] || 0) + 1;
  const alertas = finais.filter(r => r.alerta).length;
  const csvNovo = csvDescartados(descartados);
  let csvAnt = ''; try { csvAnt = await fs.readFile(DESCARTADOS_PATH, 'utf-8'); } catch { /* primeira vez */ }
  if (csvNovo !== csvAnt) { await fs.mkdir(path.dirname(DESCARTADOS_PATH), { recursive: true }); await fs.writeFile(DESCARTADOS_PATH, csvNovo, 'utf-8'); }
  console.log(`Fora do limite do ES: ${descartados.size} registros descartados${descartados.size ? ' (' + Object.entries(descPorFonte).map(([k, v]) => `${k}: ${v}`).join(', ') + '); lista em data/registros-descartados.csv' : ''}. Alerta de estado divergente: ${alertas} registros.`);
  if (descartados.size) console.log(`::warning::${descartados.size} registros fora do ES e de Trindade foram descartados (lista em data/registros-descartados.csv).`);

  await fs.mkdir(path.dirname(STATUS_PATH), { recursive: true });
  await fs.writeFile(STATUS_PATH, JSON.stringify({
    lastChecked: agora.toISOString(), version, total, added: add, changed: chg, removed: rem, changes: mudancas, failureReasons: motivos,
    sourcesOk: Object.keys(novos), sourcesFailed: falhas, sourcesSkipped: puladas, diagnostico: DIAG, limiteES: { criterio: limite.tipo, descartados: descartados.size, descartadosPorFonte: descPorFonte, alertaEstadoDivergente: alertas }, ffb, taxonomia: taxo
  }, null, 2) + '\n', 'utf-8');

  if (process.env.GITHUB_STEP_SUMMARY) {
    const grupos = { inat: 'iNaturalist', gbif: 'GBIF (inclui JABOT via GBIF)', splink: 'speciesLink' };
    const md = `### Base Funga Capixaba · v${version}\n\n| Fonte | Registros |\n|---|---|\n` +
      Object.entries(porFonte).map(([s, n]) => `| ${s} | ${n} |`).join('\n') +
      `\n\n**Mudanças nesta execução** (total: +${add} novos · ${chg} alterados · ${rem} removidos)\n\n| Fonte | Novos | Alterados | Removidos | Situação |\n|---|---|---|---|---|\n` +
      Object.entries(grupos).map(([g, rot]) => {
        const m = mudancas[g], sit = novos[g] ? 'ok' : puladas.includes(g) ? 'ignorada (sem chave)' : `⚠️ falhou: ${motivos[g] || 'sem detalhe'}`;
        return `| ${rot} | ${m ? m.added : '–'} | ${m ? m.changed : '–'} | ${m ? m.removed : '–'} | ${sit} |`;
      }).join('\n') +
      `\n\n**Limite do ES** (${limite.tipo}): ${descartados.size ? `⚠️ ${descartados.size} registros fora do ES e de Trindade descartados (${Object.entries(descPorFonte).map(([k, v]) => `${k}: ${v}`).join(', ')}); lista em data/registros-descartados.csv` : 'nenhum registro descartado'} · ${alertas} registros com estado divergente (alerta)` +
      (falhas.length ? `\n\n⚠️ Fontes com falha (dados antigos mantidos): ${falhas.join(', ')}` : '') +
      (ffb.ok ? `\n\nFlora e Funga do Brasil: ${ffb.names} nomes (${ffb.accepted} aceitos, ${ffb.synonyms} sinônimos)` : `\n\n⚠️ Flora e Funga do Brasil: ${ffb.error}`) +
      (taxo.ok ? `\n\nTaxonomia (Outline of Fungi): ${taxo.total} nomes classificados, ${taxo.novos} novos, ${taxo.semCorrespondencia} sem correspondência no GBIF` : `\n\n⚠️ Taxonomia: ${taxo.error}`) + '\n';
    await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, md);
  }
}

export { normInst };

/* roda a coleta só quando o arquivo é executado diretamente (os testes importam as funções sem disparar a rotina) */
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  /* sai explicitamente: uma coleta descartada por tempo não pode manter o processo vivo */
  main().then(() => process.exit(0), err => { console.error(err); process.exit(1); });
}
