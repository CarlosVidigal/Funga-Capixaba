/* Importa o Outline of Fungi (https://www.outlineoffungi.org/outline.php) para o projeto.
   Uso:  node scripts/importar-outline.mjs [arquivo.html]        (sem argumento, baixa a página)
   Gera: data/outline-fungi.json  (filo > classe > ordens; é o que o painel e a rotina usam)
         data/outline-taxa.json   (famílias, gêneros e sinônimos; só a rotina usa)
   Só a seção "Outline of Fungi" é lida; fósseis e organismos "fungus-like" (que vêm depois na página) ficam de fora. */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const URL_OUTLINE = 'https://www.outlineoffungi.org/outline.php';
const decodificar = t => t.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
const titulo = p => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
const primeira = t => (t.match(/^[A-Za-z-]+/) || [''])[0];

/* quebra o HTML (exportado do Word) em linhas { negrito, texto } da seção de Fungi */
export function linhasDoOutline(html) {
  const ini = html.indexOf('id="match_content"');
  const corpo = ini >= 0 ? html.slice(ini) : html;
  const linhas = [];
  for (const m of corpo.matchAll(/<p class="MsoNormal"[^>]*>([\s\S]*?)<\/p>/g)) {
    const texto = decodificar(m[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
    if (!texto) continue;
    if (/^OUTLINE OF FOSSIL FUNGI/i.test(texto)) break;           // o que vem depois não é Fungi (fósseis, fungus-like)
    linhas.push({ negrito: /<strong/.test(m[1]), texto });
  }
  return linhas;
}

export function lerOutline(html) {
  const linhas = linhasDoOutline(html);
  const classes = new Map(), ordens = new Map(), familias = new Map(), generos = new Map();
  const sinClasse = {}, sinOrdem = {}, sinFamilia = {}, sinGenero = {};
  const subfilos = new Set();
  const dupGeneros = new Set();
  let filo = '', cls = '', ordem = '', familia = '';
  const sinonimos = (t, alvo, aceito) => { for (const m of t.matchAll(/=\s*([A-Z][A-Za-z-]+)/g)) if (m[1] !== aceito && !(m[1] in alvo)) alvo[m[1]] = aceito; };
  for (const { negrito, texto } of linhas) {
    const t = texto.split('*')[0].trim();
    if (!t || /^Kingdom:/i.test(t)) continue;
    let m;
    if ((m = t.match(/^Phylum\s+([A-Za-z-]+)/))) { filo = titulo(m[1]); cls = ordem = familia = ''; continue; }
    if ((m = t.match(/^Subphylum\s+([A-Za-z-]+)/))) { subfilos.add(m[1].toLowerCase()); continue; }   // não zera a classe: em alguns filos a classe vem antes do subfilo
    if ((m = t.match(/^Class\s+([A-Za-z-]+)/))) { cls = m[1]; ordem = familia = ''; if (!classes.has(cls)) classes.set(cls, filo); sinonimos(t, sinClasse, cls); continue; }
    if (/^Subclass\s/.test(t)) { ordem = familia = ''; continue; }
    if (/^Suborder\s/.test(t)) continue;
    if ((m = t.match(/^([A-Za-z-]+)\s+(genera|genus|families|family|familia|orders|order)\s+incertae\s+(sedis|cedis)/i))) {
      const quem = m[1], tipo = m[2].toLowerCase(), eFilo = quem.toLowerCase() === filo.toLowerCase();
      const eSubfilo = subfilos.has(quem.toLowerCase()), eClasse = [...classes.keys()].some(k => k.split('|')[0] === quem);
      if (eFilo || eSubfilo) { cls = 'Incertae sedis'; ordem = familia = ''; }        // sem classe definida dentro do filo/subfilo
      else if (eClasse) { cls = quem; ordem = familia = ''; }
      else if (/(ales|ineae)$/.test(quem)) { familia = ''; }                            // dentro de uma ordem/subordem: só zera a família
      else { ordem = familia = ''; }
      continue;
    }
    const w = primeira(t);
    if (/^[A-Z][a-z]+ales$/.test(w) || (negrito && /^[A-Z][a-z]+ida$/.test(w) && !/\(\s*(ca\s*)?\d/.test(t))) {
      ordem = w; familia = '';
      if (!ordens.has(w)) ordens.set(w, { filo, classe: cls });
      sinonimos(t, sinOrdem, w); continue;
    }
    if (/^[A-Z][a-z]+(ceae|idae)$/.test(w) && !/\(\s*(ca\s*)?\d+\s*\)/.test(t.slice(w.length, w.length + 12))) {
      familia = w;
      if (!familias.has(w)) familias.set(w, { ordem, classe: cls, filo });
      sinonimos(t, sinFamilia, w); continue;
    }
    if (/^[A-Z][a-z]+(ineae)$/.test(w)) continue;                 // subordens sem o prefixo "Suborder"
    if (/^[A-Z][a-z]+$/.test(w) && filo) {                        // gênero
      if (generos.has(w)) { dupGeneros.add(w); continue; }
      generos.set(w, { familia, ordem, classe: cls, filo });
      sinonimos(t, sinGenero, w);
    }
  }
  /* um nome aceito nunca é tratado como sinônimo (o Outline cita sinônimos antigos de um gênero que também é aceito em outro lugar) */
  for (const k of Object.keys(sinGenero)) if (generos.has(k)) delete sinGenero[k];
  for (const k of Object.keys(sinFamilia)) if (familias.has(k)) delete sinFamilia[k];
  for (const k of Object.keys(sinOrdem)) if (ordens.has(k)) delete sinOrdem[k];
  for (const k of Object.keys(sinClasse)) if (classes.has(k)) delete sinClasse[k];
  /* filo > classe > ordens (formato do painel) */
  const fungi = {};
  for (const [c, f] of classes) { const [nome] = c.split('|'); ((fungi[f] ||= {})[nome] ||= []); }
  for (const [o, { filo, classe }] of ordens) { if (!filo) continue; const c = classe || 'Incertae sedis'; ((fungi[filo] ||= {})[c] ||= []).push(o); }
  for (const f of Object.keys(fungi)) for (const c of Object.keys(fungi[f])) if (c === 'Incertae sedis' && !fungi[f][c].length) delete fungi[f][c];
  return { fungi, ordens, familias, generos, sinonimos: { classes: sinClasse, ordens: sinOrdem, familias: sinFamilia, generos: sinGenero }, dupGeneros: [...dupGeneros] };
}

export function contagens(fungi) {
  const filos = Object.keys(fungi);
  return { phyla: filos.length, classes: filos.reduce((n, f) => n + Object.keys(fungi[f]).filter(c => c !== 'Incertae sedis').length, 0), orders: filos.reduce((n, f) => n + Object.values(fungi[f]).reduce((a, l) => a + l.length, 0), 0) };
}

async function principal() {
  const arq = process.argv[2];
  const html = arq ? fs.readFileSync(arq, 'utf-8') : await (await fetch(URL_OUTLINE)).text();
  const r = lerOutline(html), hoje = new Date().toISOString().slice(0, 10);
  const caminho = path.resolve('data/outline-fungi.json');
  let antigo = {}; try { antigo = JSON.parse(fs.readFileSync(caminho, 'utf-8')); } catch { /* primeira vez */ }
  if (r.generos.size < 5000 || r.familias.size < 600 || contagens(r.fungi).orders < 200) throw new Error(`O Outline lido parece incompleto (${r.generos.size} gêneros, ${r.familias.size} famílias): a página pode ter mudado de formato. Nada foi alterado.`);
  const fonte = `Outline of Fungi, ${URL_OUTLINE} (consulta em ${hoje}). Base: Wijayawardene NN et al. (2022) Outline of Fungi and fungus-like taxa – 2021. Mycosphere 13(1): 53–453. doi:10.5943/mycosphere/13/1/2, atualizada no site.`;
  const novo = {
    source: fonte,
    note: 'Seção "Outline of Fungi" do site (filo > classe > ordens); fósseis e organismos fungus-like não entram aqui. "Incertae sedis" agrupa ordens sem classe definida. "fungusLike", "outside", "aliases" e "obsolete" são acréscimos do painel (grupos que bases de dados podem lançar sob Fungi, mas que o Outline não trata como Fungi, e nomes antigos de filos). Gerado por scripts/importar-outline.mjs.',
    consultadoEm: hoje,
    counts: contagens(r.fungi),
    fungi: r.fungi,
    fungusLike: antigo.fungusLike || {}, outside: antigo.outside || {}, aliases: antigo.aliases || {}, obsolete: antigo.obsolete || {}
  };
  fs.writeFileSync(caminho, JSON.stringify(novo, null, 1), 'utf-8');
  const taxa = {
    source: fonte, consultadoEm: hoje,
    note: 'Famílias, gêneros e sinônimos do Outline of Fungi, para a rotina semanal alinhar a classificação. Gerado por scripts/importar-outline.mjs.',
    counts: { families: r.familias.size, genera: r.generos.size, generaDuplicados: r.dupGeneros.length },
    familias: Object.fromEntries([...r.familias].map(([f, v]) => [f, [v.ordem, v.classe, v.filo]])),
    generos: Object.fromEntries([...r.generos].map(([g, v]) => [g, [v.familia, v.ordem, v.classe, v.filo]])),
    sinonimos: r.sinonimos
  };
  fs.writeFileSync(path.resolve('data/outline-taxa.json'), JSON.stringify(taxa), 'utf-8');
  console.log('Outline importado:', novo.counts, taxa.counts);
  if (antigo.counts) console.log('Antes:', antigo.counts);
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) principal().catch(e => { console.error(e); process.exit(1); });
