/* 湖大立体导航 Service Worker
 * 策略：
 * - 页面导航：网络优先（保证单文件应用更新及时），3 秒超时回退缓存
 * - 静态资源：stale-while-revalidate
 * - /api/* 与 POST 请求：完全不缓存，直接走网络
 */
var VERSION = "hnu-nav-v1-20261204";
var CORE = [
  "/manifest.webmanifest",
  "/floor.html",
  "/icons/icon-192.png",
  "/icons/icon-512.png"
];

self.addEventListener("install", function (event) {
  event.waitUntil(
    caches.open(VERSION).then(function (cache) {
      /* 逐个添加，单个失败不影响整体安装 */
      return Promise.all(CORE.map(function (u) {
        return cache.add(u).catch(function () { /* 忽略 */ });
      }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener("activate", function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== VERSION; }).map(function (k) {
        return caches.delete(k);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

function networkFirst(request, timeoutMs) {
  return new Promise(function (resolve) {
    var timer = setTimeout(function () {
      caches.match(request).then(function (hit) { if (hit) resolve(hit); });
    }, timeoutMs);

    fetch(request).then(function (resp) {
      clearTimeout(timer);
      if (resp && resp.ok) {
        var copy = resp.clone();
        caches.open(VERSION).then(function (c) { c.put(request, copy); });
      }
      resolve(resp);
    }).catch(function () {
      clearTimeout(timer);
      caches.match(request).then(function (hit) {
        resolve(hit || caches.match("/"));
      });
    });
  });
}

function staleWhileRevalidate(request) {
  return caches.match(request).then(function (hit) {
    var network = fetch(request).then(function (resp) {
      if (resp && resp.ok) {
        var copy = resp.clone();
        caches.open(VERSION).then(function (c) { c.put(request, copy); });
      }
      return resp;
    }).catch(function () { return hit; });
    return hit || network;
  });
}

self.addEventListener("fetch", function (event) {
  var req = event.request;
  if (req.method !== "GET") return;

  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf("/api/") === 0) return;

  if (req.mode === "navigate") {
    event.respondWith(networkFirst(req, 3000));
    return;
  }
  event.respondWith(staleWhileRevalidate(req));
});
