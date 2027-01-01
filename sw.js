// Notas — service worker: funciona offline depois da primeira abertura
const C = 'notas-v29';
const CORE = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './drive.js', './sync.js', './qrcode.js'];
// Leitor de PDF, gerador de PDF e fontes: baixados já na instalação, para o primeiro PDF abrir mesmo sem internet.
// Se a internet falhar nessa hora, a instalação segue e eles entram no cache na primeira vez que forem usados.
const LIBS = [
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js',
  'https://fonts.googleapis.com/css2?family=Figtree:wght@400;500;600;700&family=Newsreader:opsz,wght@6..72,500;6..72,600&display=swap'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(C).then(c => c.addAll(CORE).then(() => Promise.all(LIBS.map(u =>
    caches.match(u)
      .then(hit => hit ? c.put(u, hit) : fetch(u, { mode: 'cors' }).then(r => { if (r.ok) return c.put(u, r); }))
      .catch(() => {})
  )))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(ks => Promise.all(ks.filter(k => k !== C).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Página do app: rede primeiro (pega atualizações), cache se estiver offline
  if (req.mode === 'navigate' || (url.origin === location.origin && url.pathname.endsWith('/index.html'))) {
    e.respondWith(
      fetch(req).then(r => {
        const copy = r.clone();
        caches.open(C).then(c => c.put('./index.html', copy));
        return r;
      }).catch(() => caches.match('./index.html').then(r => r || caches.match('./')))
    );
    return;
  }

  // Cópia no Drive (drive.js) e notas compartilhadas (sync.js): rede primeiro, como a página, para pegar as correções sem esperar nova versão do cache
  const js = url.origin === location.origin && (/\/(drive|sync)\.js$/.exec(url.pathname) || [])[1];
  if (js) {
    const key = './' + js + '.js';
    e.respondWith(
      fetch(req).then(r => {
        if (r.ok) { const copy = r.clone(); caches.open(C).then(c => c.put(key, copy)); }
        return r;
      }).catch(() => caches.match(key))
    );
    return;
  }

  // Ícones, manifesto, leitor de PDF (cdnjs) e fontes: cache primeiro, guarda o que baixar
  const cacheable = url.origin === location.origin ||
    /(^|\.)cdnjs\.cloudflare\.com$|(^|\.)fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  if (!cacheable) return;

  e.respondWith(
    caches.match(req).then(hit => hit || fetch(req).then(r => {
      if (r && (r.ok || r.type === 'opaque')) {
        const copy = r.clone();
        caches.open(C).then(c => c.put(req, copy));
      }
      return r;
    }))
  );
});
