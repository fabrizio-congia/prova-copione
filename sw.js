const V = "prova-copione-8";
const BIG = "prova-copione-voci";
const FILES = ["./", "index.html", "app.js", "parser.js", "manifest.webmanifest", "lib/vosk.js", "lib/pdf.min.js", "lib/pdf.worker.min.js", "lib/mammoth.browser.min.js", "lib/words.txt", "voice.js", "voice-worker.js", "icons/icon-192.png", "icons/icon-512.png"];
self.addEventListener("install", e => { e.waitUntil(caches.open(V).then(c => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== V && x !== BIG).map(x => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin || u.pathname.includes("/model/")) return;
  // File grandi delle voci: si scaricano una volta sola e restano salvati
  if (u.pathname.includes("/voices/") || u.pathname.includes("/lib/piper/")) {
    e.respondWith(caches.open(BIG).then(c => c.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }))));
    return;
  }
  // Prima la versione aggiornata da internet, altrimenti quella salvata
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then(r => { if (r.ok) { const c = r.clone(); caches.open(V).then(x => x.put(e.request, c)); } return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true })));
});
