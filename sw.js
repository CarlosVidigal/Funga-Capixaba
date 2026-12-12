/* Service worker do painel Funga Capixaba.
   - Páginas e dados do próprio site: rede primeiro (sempre a versão mais nova), com cópia guardada para uso sem conexão.
   - Bibliotecas (Leaflet, Chart.js etc., cdnjs): cópia guardada primeiro, rede só quando falta.
   - Mapas, fotos e APIs de terceiros não são guardados.
   A VERSAO precisa ser igual à do painel (o teste tests/estrutura.test.mjs confere), para renovar o cache a cada versão. */
const VERSAO = '1.2.3';
const CACHE = `funga-capixaba-${VERSAO}`;
const BASICO = ['./', 'index.html', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(BASICO)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('funga-capixaba-') && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin) {
    e.respondWith(fetch(req).then(r => {
      if (r.ok) { const c = r.clone(); caches.open(CACHE).then(ca => ca.put(req, c)); }
      return r;
    }).catch(() => caches.match(req).then(r => r || (req.mode === 'navigate' ? caches.match('index.html') : Response.error()))));
  } else if (url.hostname === 'cdnjs.cloudflare.com') {
    e.respondWith(caches.match(req).then(r => r || fetch(req).then(n => {
      if (n.ok || n.type === 'opaque') { const c = n.clone(); caches.open(CACHE).then(ca => ca.put(req, c)); }
      return n;
    })));
  }
});
