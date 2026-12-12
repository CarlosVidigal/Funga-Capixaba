import test from 'node:test';
import assert from 'node:assert/strict';
import { lerOutline, contagens } from '../scripts/importar-outline.mjs';

const p = (texto, negrito = true) => `<p class="MsoNormal" style="margin-left: 1.0cm">${negrito ? '<strong>' : '<em>'}${texto}${negrito ? '</strong>' : '</em>'}</p>`;
const html = `<div id="match_content">
${p('Kingdom: FUNGI Bartling')}
${p('Phylum ASCOMYCOTA Caval.-Sm.')}
${p('Subphylum PEZIZOMYCOTINA O.E. Erikss. &amp; Winka')}
${p('Class Lichinomycetes V. Reeb (= Candelariomycetes Voglmayr)')}
${p('Candelariales Miądl.')}
${p('Candelariaceae Hakul.')}
${p('Candelaria A. Massal. (8)', false)}
${p('Class Arthoniomycetes O.E. Erikss.')}
${p('Arthoniales Henssen')}
${p('Roccellaceae Chevall. (= Chiodectonaceae Zahlbr.)')}
${p('Chiodecton Ach. (ca 20)', false)}
${p('Pezizomycotina orders incertae sedis')}
${p('Thelocarpales Lücking &amp; Lumbsch')}
${p('Thelocarpaceae Zukal')}
${p('Carneothele Fryday (1)*Note 101', false)}
${p('Phylum ZOOPAGOMYCOTA Gryganskyi')}
${p('Class Zoopagomycetes Doweld')}
${p('Subphylum Zoopagomycotina Benny')}
${p('Zoopagales Bessey')}
${p('Cochlonemataceae Dudd.')}
${p('Amoebophilus P.A. Dang. (6)', false)}
${p('OUTLINE OF FOSSIL FUNGI')}
${p('Phylum FALSO')}
</div>`;

test('o Outline é lido em filo > classe > ordem > família > gênero', () => {
  const r = lerOutline(html);
  assert.deepEqual(r.generos.get('Chiodecton'), { familia: 'Roccellaceae', ordem: 'Arthoniales', classe: 'Arthoniomycetes', filo: 'Ascomycota' });
  assert.deepEqual(r.familias.get('Candelariaceae'), { ordem: 'Candelariales', classe: 'Lichinomycetes', filo: 'Ascomycota' });
  assert.equal(r.fungi.Ascomycota.Lichinomycetes[0], 'Candelariales');
});

test('sinônimos de classe e família são registrados', () => {
  const r = lerOutline(html);
  assert.equal(r.sinonimos.classes.Candelariomycetes, 'Lichinomycetes');
  assert.equal(r.sinonimos.familias.Chiodectonaceae, 'Roccellaceae');
});

test('ordens fora de classe ("incertae sedis") não herdam a classe anterior', () => {
  const r = lerOutline(html);
  assert.equal(r.ordens.get('Thelocarpales').classe, 'Incertae sedis');
});

test('a classe declarada antes do subfilo continua valendo', () => {
  const r = lerOutline(html);
  assert.equal(r.ordens.get('Zoopagales').classe, 'Zoopagomycetes');
});

test('o que vem depois da seção de Fungi (fósseis, fungus-like) não é lido', () => {
  const r = lerOutline(html);
  assert.ok(!('Falso' in r.fungi));
  assert.equal(contagens(r.fungi).phyla, 2);
});
