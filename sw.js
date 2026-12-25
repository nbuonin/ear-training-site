// Service worker. build_site.py replaces the two placeholders below: a version (a hash of every file, so a
// new build gets a new cache) and the list of files to keep for offline use. MusicXML is cached as it is used,
// or all at once by the "Save for offline" button (js/offline.js).
const VERSION = "3eb832405e99";
const SHELL = ["./", "audio/salamander/A0.mp3", "audio/salamander/A1.mp3", "audio/salamander/A2.mp3", "audio/salamander/A3.mp3", "audio/salamander/A4.mp3", "audio/salamander/A5.mp3", "audio/salamander/A6.mp3", "audio/salamander/C1.mp3", "audio/salamander/C2.mp3", "audio/salamander/C3.mp3", "audio/salamander/C4.mp3", "audio/salamander/C5.mp3", "audio/salamander/C6.mp3", "audio/salamander/C7.mp3", "audio/salamander/Ds1.mp3", "audio/salamander/Ds2.mp3", "audio/salamander/Ds3.mp3", "audio/salamander/Ds4.mp3", "audio/salamander/Ds5.mp3", "audio/salamander/Ds6.mp3", "audio/salamander/Fs1.mp3", "audio/salamander/Fs2.mp3", "audio/salamander/Fs3.mp3", "audio/salamander/Fs4.mp3", "audio/salamander/Fs5.mp3", "audio/salamander/Fs6.mp3", "audio/salamander/README.md", "books/index.json", "books/lavignac/book.json", "css/site.css", "icons/icon-192.png", "icons/icon-512.png", "icons/maskable-192.png", "icons/maskable-512.png", "index.html", "js/app.js", "js/engine.js", "js/offline.js", "js/renotate.js", "js/subbars.js", "js/transpose.js", "manifest.webmanifest", "vendor/Tone.js", "vendor/opensheetmusicdisplay.min.js"];
const CACHE = "dictation-" + VERSION;

/** Music saved under the previous version stays saved: checked again online, else the old copy. */
async function keepMusic(cache) {
  for (const k of await caches.keys()) {
    if (!k.startsWith("dictation-") || k === CACHE) continue;
    const old = await caches.open(k);
    const music = (await old.keys()).filter((r) => r.url.endsWith(".musicxml"));
    const next = async () => {
      for (let r; (r = music.pop());) {
        const res = await fetch(r.url, { cache: "no-cache" }).catch(() => null);
        if (res?.ok) await cache.put(r.url, res);
        else if (res?.status !== 404) await cache.put(r.url, await old.match(r));
      }
    };
    await Promise.all(Array.from({ length: 8 }, next));
  }
}

self.addEventListener("install", (e) => {
  // "reload": past the browser's HTTP cache (GitHub Pages: 10 min), or a new version could keep an old file for good.
  // skipWaiting: take over at once, or browsers go on showing the old version (js/offline.js then reloads the page).
  e.waitUntil(caches.open(CACHE)
    .then(async (c) => { await c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" }))); await keepMusic(c); })
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("dictation-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("message", async (e) => {
  const d = e.data || {};
  if (d.type === "skip-waiting") return self.skipWaiting();
  if (d.type === "cache-urls") {  // {urls: [...]}: fetch what is missing, reporting progress to the sender
    const cache = await caches.open(CACHE);
    let done = 0, failed = 0;
    for (const u of d.urls) {
      try { if (!(await cache.match(u))) await cache.add(u); } catch { failed++; }
      if (++done % 25 === 0 || done === d.urls.length) e.source.postMessage({ type: "progress", done, total: d.urls.length, failed });
    }
  }
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone());
      return res;
    })
  );
});
