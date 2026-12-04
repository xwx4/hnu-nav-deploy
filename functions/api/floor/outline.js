/**
 * Cloudflare Pages Function: GET /api/floor/outline?lat=&lng=&r=
 *
 * 任意坐标 → 建筑轮廓 + 层数（OSM / Overpass）。
 * 用途：没有任何楼层资产时，至少给出「这是什么楼、几层、占地轮廓」，
 *       再配合房间清单生成示意阵列（kind=derived）。
 *
 * 成功：200 { ok, building:{id,name,levels,height}, polygon:[[lng,lat],...], center }
 * 未命中：200 { ok:true, building:null }
 */

function json(data, status, cache) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cache || "public, max-age=86400"
    }
  });
}

function centroid(geom) {
  var sx = 0, sy = 0, n = 0;
  (geom || []).forEach(function (p) { sx += p.lon; sy += p.lat; n++; });
  return n ? { lng: sx / n, lat: sy / n } : null;
}

function distance(a, b) {
  var dx = (a.lng - b.lng) * 111320 * Math.cos((a.lat * Math.PI) / 180);
  var dy = (a.lat - b.lat) * 110540;
  return Math.sqrt(dx * dx + dy * dy);
}

export async function onRequestGet(context) {
  var { request } = context;
  var url = new URL(request.url);
  var lat = parseFloat(url.searchParams.get("lat"));
  var lng = parseFloat(url.searchParams.get("lng"));
  var r = Math.min(parseFloat(url.searchParams.get("r")) || 80, 300);

  if (isNaN(lat) || isNaN(lng)) return json({ ok: false, error: "missing or invalid lat/lng" }, 400, "no-store");

  var query = '[out:json][timeout:20];way["building"](around:' + r + "," + lat + "," + lng + ");out tags geom;";

  /* Overpass 会拒绝没有 User-Agent 的请求（406）；主站失败时换镜像 */
  var endpoints = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter"
  ];

  try {
    var data = null, lastStatus = 0, lastErr = "";
    var ua = "hnu-nav/1.0 (campus floor asset resolver)";

    /* 先 GET 再 POST：GET 对代理最友好，POST 作为兜底 */
    for (var i = 0; i < endpoints.length && !data; i++) {
      var attempts = [
        { url: endpoints[i] + "?data=" + encodeURIComponent(query), opts: { method: "GET" } },
        { url: endpoints[i], opts: { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "data=" + encodeURIComponent(query) } }
      ];
      for (var a = 0; a < attempts.length && !data; a++) {
        try {
          var opts = attempts[a].opts;
          opts.headers = Object.assign({ "Accept": "application/json", "User-Agent": ua }, opts.headers || {});
          var resp = await fetch(attempts[a].url, opts);
          lastStatus = resp.status;
          var txt = await resp.text();
          if (resp.ok && txt) {
            try { data = JSON.parse(txt); }
            catch (e2) { lastErr = "bad json: " + txt.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 160); }
          } else if (!resp.ok) {
            lastErr = "HTTP " + resp.status + " " + txt.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 120);
          }
        } catch (e) { lastErr = String(e && e.message || e); }
      }
    }
    if (!data) return json({ ok: false, error: "overpass unavailable (HTTP " + lastStatus + ")", detail: lastErr }, 502, "no-store");

    var list = (data.elements || []).filter(function (e) { return e.type === "way" && e.geometry && e.geometry.length > 2; });
    if (!list.length) return json({ ok: true, building: null, hint: "附近没有带建筑轮廓的 OSM 数据" }, 200, "public, max-age=3600");

    var here = { lat: lat, lng: lng };
    var best = null, bestD = Infinity;
    list.forEach(function (e) {
      var c = centroid(e.geometry);
      if (!c) return;
      var d = distance(here, c);
      if (d < bestD) { bestD = d; best = e; }
    });
    if (!best) return json({ ok: true, building: null }, 200, "public, max-age=3600");

    var tags = best.tags || {};
    return json({
      ok: true,
      building: {
        id: "osm:way/" + best.id,
        name: tags.name || tags["name:zh"] || tags["addr:housename"] || "",
        levels: parseInt(tags["building:levels"] || "0", 10) || null,
        height: parseFloat(tags.height || "0") || null,
        type: tags.building || "yes"
      },
      polygon: best.geometry.map(function (p) { return [p.lon, p.lat]; }),
      center: centroid(best.geometry),
      distanceMeters: Math.round(bestD)
    }, 200, "public, max-age=86400");
  } catch (e) {
    return json({ ok: false, error: "outline failed: " + e.message }, 502, "no-store");
  }
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    }
  });
}
