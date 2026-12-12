/* Confere os duplicados entre fontes: para cada espécime que chega por mais de um caminho (mesma chave instituição:número de catálogo),
   compara o registro mantido com o descartado e diz se os dois parecem mesmo o mesmo espécime.
   Uso:  node scripts/conferir-duplicados.mjs [data/funga-capixaba-dados.json]
   Saída: resumo no terminal e o arquivo conferencia-duplicados.csv (abra no Excel; "revisar" = olhe estes primeiro). */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PRIORIDADE = { inat: 0, jabot: 1, gbif: 2, splink: 3 };   // quem é mantido em caso de repetição (igual ao painel)
const semAcento = t => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const km = (a, b) => {
  const r = x => x * Math.PI / 180, dLa = r(b.lat - a.lat), dLo = r(b.lng - a.lng);
  const h = Math.sin(dLa / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLo / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
};
const temCoord = o => typeof o.lat === 'number' && typeof o.lng === 'number';

/* compara um par (mantido x descartado) */
export function compararPar(a, b) {
  const sa = semAcento(a.sci), sb = semAcento(b.sci);
  const mesmoGenero = !!sa && !!sb ? sa.split(' ')[0] === sb.split(' ')[0] : null;
  const mesmaEspecie = sa && sb && sa.includes(' ') && sb.includes(' ') ? sa === sb : null;
  const mesmoAno = a.date && b.date ? String(a.date).slice(0, 4) === String(b.date).slice(0, 4) : null;
  const dist = temCoord(a) && temCoord(b) ? km(a, b) : null;
  const mesmoMun = a.cty && b.cty ? semAcento(a.cty) === semAcento(b.cty) : null;
  /* "revisar" quando algum critério comparável discorda */
  const discorda = mesmoGenero === false || mesmoAno === false || mesmoMun === false || (dist !== null && dist > 5);
  return { mesmoGenero, mesmaEspecie, mesmoAno, mesmoMun, dist, veredito: discorda ? 'revisar' : 'coerente' };
}

export function conferir(raw, catKeyDe) {
  const grupos = new Map();
  for (const lista of Object.values(raw)) for (const o of lista) {
    const k = catKeyDe(o); if (!k) continue;
    (grupos.get(k) || grupos.set(k, []).get(k)).push(o);
  }
  const pares = [];
  for (const [k, g] of grupos) {
    if (new Set(g.map(o => o.src)).size < 2) continue;
    g.sort((x, y) => (PRIORIDADE[x.src] ?? 9) - (PRIORIDADE[y.src] ?? 9));
    const [mantido, ...resto] = g;
    for (const d of resto) if (d.src !== mantido.src) pares.push({ chave: k, mantido, descartado: d, ...compararPar(mantido, d) });
  }
  return pares;
}

const csv = v => { const t = v === null || v === undefined ? '' : String(v); return /[",\n;]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
const pct = (n, d) => (d ? `${Math.round(n / d * 100)}% (${n} de ${d})` : 'sem dados para comparar');

async function principal() {
  const { catKey } = await import('./atualizar-dados.mjs');
  const arq = process.argv[2] || 'data/funga-capixaba-dados.json';
  const raw = JSON.parse(fs.readFileSync(arq, 'utf-8')).raw;
  const deUri = o => {
    if (o.cat) return o.cat;
    const m = o.src === 'splink' && o.uri ? o.uri.match(/catalognumber\/([^/?#]+)/i) : null;
    return m ? catKey(o.inst, decodeURIComponent(m[1])) : '';
  };
  const pares = conferir(raw, deUri);
  const cont = f => pares.filter(p => p[f] !== null);
  console.log(`Pares de duplicados entre fontes: ${pares.length}`);
  console.log(`  mesmo gênero:    ${pct(cont('mesmoGenero').filter(p => p.mesmoGenero).length, cont('mesmoGenero').length)}`);
  console.log(`  mesma espécie:   ${pct(cont('mesmaEspecie').filter(p => p.mesmaEspecie).length, cont('mesmaEspecie').length)}`);
  console.log(`  mesmo ano:       ${pct(cont('mesmoAno').filter(p => p.mesmoAno).length, cont('mesmoAno').length)}`);
  console.log(`  mesmo município: ${pct(cont('mesmoMun').filter(p => p.mesmoMun).length, cont('mesmoMun').length)}`);
  console.log(`  coordenadas a até 5 km: ${pct(pares.filter(p => p.dist !== null && p.dist <= 5).length, pares.filter(p => p.dist !== null).length)}`);
  const rev = pares.filter(p => p.veredito === 'revisar');
  console.log(`Para revisar: ${rev.length} de ${pares.length}. Os 10 primeiros:`);
  for (const p of rev.slice(0, 10)) console.log(`  ${p.chave}: ${p.mantido.src} "${p.mantido.sci}" ${p.mantido.date || ''} ${p.mantido.cty || ''}  x  ${p.descartado.src} "${p.descartado.sci}" ${p.descartado.date || ''} ${p.descartado.cty || ''}`);
  const cab = ['chave', 'veredito', 'mantido_fonte', 'mantido_nome', 'mantido_data', 'mantido_municipio', 'mantido_coletor', 'mantido_lat', 'mantido_lng', 'descartado_fonte', 'descartado_nome', 'descartado_data', 'descartado_municipio', 'descartado_coletor', 'descartado_lat', 'descartado_lng', 'mesmo_genero', 'mesma_especie', 'mesmo_ano', 'mesmo_municipio', 'distancia_km', 'link_descartado'];
  const linhas = [...pares].sort((a, b) => (a.veredito === b.veredito ? 0 : a.veredito === 'revisar' ? -1 : 1)).map(p => [p.chave, p.veredito, p.mantido.src, p.mantido.sci, p.mantido.date, p.mantido.cty, p.mantido.rec, p.mantido.lat, p.mantido.lng, p.descartado.src, p.descartado.sci, p.descartado.date, p.descartado.cty, p.descartado.rec, p.descartado.lat, p.descartado.lng, p.mesmoGenero, p.mesmaEspecie, p.mesmoAno, p.mesmoMun, p.dist === null ? '' : p.dist.toFixed(1), p.descartado.uri].map(csv).join(','));
  fs.writeFileSync('conferencia-duplicados.csv', '\ufeff' + cab.join(',') + '\n' + linhas.join('\n'), 'utf-8');
  console.log('Arquivo gravado: conferencia-duplicados.csv');
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) principal();
