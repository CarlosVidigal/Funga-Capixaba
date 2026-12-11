/* Verificações do repositório (npm test): versão em sincronia, JSONs válidos, tamanhos e sintaxe do painel. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const raiz = path.resolve(import.meta.dirname, '..');
const ler = f => fs.readFileSync(path.join(raiz, f), 'utf-8');
const existe = f => fs.existsSync(path.join(raiz, f));

test('a versão é a mesma no painel, no CHANGELOG e no service worker', () => {
  const html = ler('index.html');
  const v = html.match(/const VERSOES=\[\{v:'(\d+\.\d+\.\d+)'/)?.[1];
  assert.ok(v, 'VERSOES não encontrada em index.html');
  const cl = ler('CHANGELOG.md').match(/^## (\d+\.\d+\.\d+)/m)?.[1];
  assert.equal(cl, v, 'o primeiro título do CHANGELOG.md difere da versão do painel');
  const sw = ler('sw.js').match(/const VERSAO = '(\d+\.\d+\.\d+)'/)?.[1];
  assert.equal(sw, v, 'a versão em sw.js difere da do painel (o cache não seria renovado)');
});

test('o JavaScript do painel tem sintaxe válida', () => {
  const html = ler('index.html');
  const js = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join('\n');
  assert.ok(js.length > 1000);
  assert.doesNotThrow(() => new Function(js));
});

test('os arquivos JSON de dados são válidos e cabem no GitHub', () => {
  const dir = path.join(raiz, 'data');
  if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.json'))) {
    const caminho = path.join(dir, f), mb = fs.statSync(caminho).size / 1048576;
    assert.ok(mb < 80, `${f} tem ${mb.toFixed(0)} MB (o GitHub recusa arquivos acima de 100 MB)`);
    assert.doesNotThrow(() => JSON.parse(fs.readFileSync(caminho, 'utf-8')), `${f} não é um JSON válido`);
  }
});

test('a base de dados mantém a estrutura esperada pelo painel', () => {
  if (!existe('data/funga-capixaba-dados.json')) return;
  const j = JSON.parse(ler('data/funga-capixaba-dados.json'));
  for (const s of ['inat', 'jabot', 'gbif', 'sibbr', 'splink']) assert.ok(Array.isArray(j.raw?.[s]), `fonte ${s} ausente`);
  const ids = new Set();
  for (const s of Object.keys(j.raw)) for (const o of j.raw[s]) {
    assert.ok(o.id, `registro sem id em ${s}`);
    assert.ok(!ids.has(o.id), `id repetido: ${o.id}`);
    ids.add(o.id);
  }
});

test('manifesto do aplicativo e ícone existem', () => {
  const m = JSON.parse(ler('manifest.webmanifest'));
  assert.ok(m.name && m.start_url && m.icons?.length);
  assert.ok(existe('icon.svg'));
});
