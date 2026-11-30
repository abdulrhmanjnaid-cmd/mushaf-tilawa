// يُستبدل PRECACHE و VERSION تلقائياً أثناء البناء (انظر vite.config.ts)
const PRECACHE = [];
const VERSION = "dev";
const CACHE = `mushaf-tilawa-${VERSION}`;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(["./", ...PRECACHE])));
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k.startsWith("mushaf-tilawa-") && k !== CACHE).map((k) => caches.delete(k)))
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // نموذج التلاوة وWASM يديرهما محرك Tilawa بنفسه
  if (url.origin !== self.location.origin) return;

  // استراتيجية Network-First لصفحة التنقل الرئيسية لضمان التقاط التحديثات فور النشر
  if (req.mode === "navigate") {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        try {
          const fresh = await fetch(req);
          if (fresh && fresh.ok) {
            cache.put("./", fresh.clone()).catch(() => {});
          }
          return fresh;
        } catch {
          return (
            (await cache.match(req, { ignoreSearch: true })) ||
            (await cache.match("./")) ||
            Response.error()
          );
        }
      })
    );
    return;
  }

  // استراتيجية Cache-First للأصول الثابتة المجزّأة (JS/CSS/Fonts/Data)
  event.respondWith(
    caches.open(CACHE).then(async (cache) => {
      const cached = await cache.match(req, { ignoreSearch: true });
      if (cached) return cached;
      try {
        const res = await fetch(req);
        if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
        return res;
      } catch {
        return Response.error();
      }
    })
  );
});
