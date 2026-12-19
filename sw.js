// 앱 셸 오프라인 캐시. 캐시 이름을 바꾸면 옛 캐시 자동 폐기.
// Pages 는 max-age=600 이라 브라우저 HTTP 캐시를 거치면 10분간 옛 파일이 남음 → 항상 no-cache(서버 확인)로 받음.
const CACHE = "family-schedule-v12";
const ASSETS = ["./", "./index.html", "./app.js", "./styles.css", "./manifest.webmanifest", "./icon.svg", "./icon-maskable.svg"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: "no-cache" })))).catch(() => {}));
  self.skipWaiting();
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
// 같은 출처 GET 만 네트워크 우선→캐시 폴백. API(workers.dev) 등 외부는 건드리지 않음.
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(req.url, { cache: "no-cache" }).then((res) => { const cp = res.clone(); caches.open(CACHE).then((c) => c.put(req, cp)).catch(() => {}); return res; })
      .catch(() => caches.match(req).then((r) => r || caches.match("./index.html")))
  );
});
