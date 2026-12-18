// Offline cache. The cache name comes from version.js: bump APP_VERSION there whenever any file changes.
importScripts('version.js');
const VERSION = 'algobench-' + self.APP_VERSION;
const FILES = [
  './', './index.html', './guide.html', './version.js', './hl.js', './themes.js', './calc.js', './fonts.css', './manifest.webmanifest',
  // Database workspace (loads when its tab opens)
  './db/db.css', './db/view.js', './db/examples.js', './db/sql.js', './db/cost.js', './db/mongo.js', './db/cypher.js', './db/xquery.js', './db/norm.js',
  './icons/icon.svg', './icons/icon-192.png', './icons/icon-512.png',
  './icons/maskable-192.png', './icons/maskable-512.png', './icons/apple-touch-icon.png',
  "./fonts/Inter-latin-ext-UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa25L7W0Q5n-wU.woff2",
  "./fonts/Inter-latin-UcC73FwrK3iLTeHuS_nVMrMxCp50SjIa1ZL7W0Q5nw.woff2",
  "./fonts/JetBrainsMono-latin-ext-tDbv2o-flEEny0FZhsfKu5WU4zr3E_BX0PnT8RD8yKwBNntkaToggR7BYRbKPx7cwgknk-6nFg.woff2",
  "./fonts/JetBrainsMono-latin-tDbv2o-flEEny0FZhsfKu5WU4zr3E_BX0PnT8RD8yKwBNntkaToggR7BYRbKPxDcwgknk-4.woff2",
  "./fonts/SpaceGrotesk-latin-ext-V8mDoQDjQSkFtoMM3T6r8E7mPb94C_k3HqUtEw.woff2",
  "./fonts/SpaceGrotesk-latin-V8mDoQDjQSkFtoMM3T6r8E7mPbF4C_k3HqU.woff2",
  // Sequence diagram from code (Sketch): the analyzer and its parsers, so it works offline too
  './seqmap/seqmap.js', './seqmap/parsers.js', './seqmap/resolve.js', './seqmap/core.js', './seqmap/trace.js', './seqmap/diff.js', './seqmap/flow.js', './seqmap/remote.js', './seqmap/explore.js', './seqmap/review.js', './seqmap/usages.js', './seqmap/lifecycle.js', './seqmap/arch.js', './seqmap/gitread.js', './seqmap/uml.js',
  './seqmap/lang/java.js', './seqmap/lang/kotlin.js', './seqmap/lang/python.js', './seqmap/lang/cpp.js', './seqmap/lang/ts.js',
  './seqmap/vendor/tree-sitter.js', './seqmap/vendor/tree-sitter.wasm',
  './seqmap/vendor/tree-sitter-java.wasm', './seqmap/vendor/tree-sitter-kotlin.wasm', './seqmap/vendor/tree-sitter-python.wasm', './seqmap/vendor/tree-sitter-cpp.wasm',
  './seqmap/vendor/tree-sitter-typescript.wasm', './seqmap/vendor/tree-sitter-tsx.wasm',
];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// The page itself: network first (so updates show up right away), cache when offline.
// Everything else: cache first, refreshed in the background.
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  // pages, version.js and the seqmap / db modules: network first, so the code always matches the page
  // (the page is network first, so cache-first modules could be one version behind it)
  const path0 = new URL(req.url).pathname;
  if (req.mode === 'navigate' || path0.endsWith('/version.js') || /\/(seqmap|db)\/.*\.js$/.test(path0)) {
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      try {
        // no-cache: always ask the server whether the page changed, instead of trusting the browser's HTTP cache
        const res = await Promise.race([fetch(req.url, {cache: 'no-cache', credentials: 'same-origin'}), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000))]);
        const path = new URL(req.url).pathname;
        // the guide is cached under its own name; only the app page itself goes in as index.html
        const key = req.mode !== 'navigate' ? (path.endsWith('/version.js') ? './version.js' : req) : (path.endsWith('/') || path.endsWith('/index.html')) ? './index.html' : req;
        if (res.ok) cache.put(key, res.clone());
        return res;
      } catch (_) {
        if (req.mode !== 'navigate') return (await cache.match(path0.endsWith('/version.js') ? './version.js' : req, {ignoreSearch: true})) || Response.error();
        return (await cache.match(req, {ignoreSearch: true})) || (await cache.match('./index.html')) || (await cache.match('./')) || Response.error();
      }
    })());
    return;
  }
  e.respondWith(caches.open(VERSION).then(async cache => {
    const hit = await cache.match(req, {ignoreSearch: true});
    const net = fetch(req).then(res => { if (res.ok) cache.put(req, res.clone()); return res; }).catch(() => null);
    return hit || (await net) || Response.error();
  }));
});
