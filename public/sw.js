// يُستبدل PRECACHE و VERSION تلقائياً أثناء البناء (انظر vite.config.ts)
const PRECACHE = [];
const VERSION = "dev";
const CACHE = `mushaf-tilawa-${VERSION}`;

async function precache() {
  const cache = await caches.open(CACHE);
  const rest = [];
  for (const path of ["./", ...PRECACHE]) {
    // ملفات ort/ مسارها يحمل رقم الإصدار: ننسخها من الكاش السابق بدل إعادة تنزيلها
    const old = path.startsWith("./ort/") ? await caches.match(path) : undefined;
    if (old) await cache.put(path, old);
    else rest.push(path);
  }
  await cache.addAll(rest);
}

self.addEventListener("install", (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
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
  // تلاوات حفظها المستخدم تُقدَّم من الجهاز
  if (url.hostname === "everyayah.com") {
    event.respondWith(caches.match(req.url, { cacheName: "mushaf-audio" }).then((hit) => hit || fetch(req)));
    return;
  }
  if (url.origin !== self.location.origin) return;

  // استراتيجية Network-First لصفحة التنقل الرئيسية لضمان التقاط التحديثات فور النشر
  if (req.mode === "navigate") {
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const cached = (await cache.match(req, { ignoreSearch: true })) || (await cache.match("./"));
        const network = fetch(req).then((fresh) => {
          if (fresh.ok) cache.put("./", fresh.clone()).catch(() => {});
          return fresh;
        });
        if (!cached) return network;
        // شبكة ضعيفة: بعد 3 ثوانٍ نعرض النسخة المخزّنة
        const timeout = new Promise((resolve) => setTimeout(() => resolve(cached), 3000));
        return Promise.race([network.catch(() => cached), timeout]);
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
