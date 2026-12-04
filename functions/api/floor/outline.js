/**
 * Cloudflare Pages Function: GET /api/floor/outline?lat=&lng=&r=
 *
 * 任意坐标 → 建筑轮廓 + 层数（OSM / Overpass）。
 * 用途：没有任何楼层资产时，至少给出「这是什么楼、几层、占地轮廓」。
 * 上游不可用时，回退到校园楼栋坐标表（GCJ-02），仍能回答「你在哪栋楼」。
 *
 * 成功：200 { ok, building:{id,name,levels,height}, polygon:[[lng,lat],...], center }
 * 未命中：200 { ok:true, building:null }
 * 上游繁忙：200 { ok:true, building:{...}, polygon:null, source:"campus-registry" } 或 503
 */

import { wgs84ToGcj02 } from "../../_lib/floor-core.js";
import { CAMPUS_BUILDINGS } from "../../_lib/campus-buildings.js";
import { fetchFromOsmApi, fetchReverseName } from "../../_lib/osm-api.js";

function json(data, status, cache) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cache || "public, max-age=86400"
    }
  });
}

function nearestCampus(lat, lng) {
  var g = wgs84ToGcj02(lat, lng);
  var best = null, bestD = Infinity;
  CAMPUS_BUILDINGS.forEach(function (b) {
    var d = distance(g, { lat: b.lat, lng: b.lng });
    if (d < bestD) { bestD = d; best = b; }
  });
  if (!best || bestD > 300) return null;
  return {
    ok: true,
    building: { id: best.id, name: best.name, levels: best.floors, height: null, type: "campus" },
    polygon: null,
    center: { lat: best.lat, lng: best.lng },
    distanceMeters: Math.round(bestD),
    source: "campus-registry",
    hint: "在线轮廓服务暂不可用，已按校园楼栋坐标定位；楼层图可直接拍索引牌补全"
  };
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

  /* 通道 1：OSM 官方 API（小 bbox），全球可用且比公共 Overpass 稳 */
  var viaApi = await fetchFromOsmApi(lat, lng);
  if (viaApi) {
    if (!viaApi.building.name) {
      var nm = await fetchReverseName(lat, lng);
      if (nm) viaApi.building.name = nm;
    }
    return json(Object.assign({ ok: true }, viaApi), 200, "public, max-age=86400");
  }

  var query = '[out:json][timeout:10];way["building"](around:' + r + "," + lat + "," + lng + ");out tags geom;";

  /* Overpass 需要 User-Agent；主站经常满载，按镜像轮询。
   * 每次请求 7 秒硬超时，避免 Functions 被上游拖死（总预算 < 20 秒）。 */
  var endpoints = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.nchc.org.tw/api/interpreter"
  ];
  var ua = "hnu-nav/1.0 (campus floor asset resolver)";

  try {
    var data = null, lastStatus = 0, lastErr = "";

    for (var i = 0; i < endpoints.length && !data; i++) {
      var ctrl = new AbortController();
      var timer = setTimeout(function () { ctrl.abort(); }, 7000);
      try {
        var resp = await fetch(endpoints[i] + "?data=" + encodeURIComponent(query), {
          method: "GET",
          headers: { "Accept": "application/json", "User-Agent": ua },
          signal: ctrl.signal
        });
        lastStatus = resp.status;
        var txt = await resp.text();
        if (resp.ok && txt) {
          try { data = JSON.parse(txt); }
          catch (e2) { lastErr = "bad json: " + txt.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 140); }
        } else if (!resp.ok) {
          lastErr = "HTTP " + resp.status + " " + txt.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 100);
        }
      } catch (e) { lastErr = String(e && e.message || e); }
      finally { clearTimeout(timer); }
    }
    if (!data) {
      var near = nearestCampus(lat, lng);
      if (near) return json(near, 200, "public, max-age=600");
      return json({
        ok: false,
        error: "outline service busy",
        detail: lastErr,
        hint: "OSM 轮廓服务暂时不可用，可稍后重试，或直接拍楼层索引牌补图"
      }, 503, "no-store");
    }

    var list = (data.elements || []).filter(function (e) { return e.type === "way" && e.geometry && e.geometry.length > 2; });
    if (!list.length) {
      var near2 = nearestCampus(lat, lng);
      if (near2) return json(near2, 200, "public, max-age=600");
      return json({ ok: true, building: null, hint: "附近没有带建筑轮廓的 OSM 数据" }, 200, "public, max-age=3600");
    }

    var here = { lat: lat, lng: lng };
    var best = null, bestD = Infinity;
    list.forEach(function (e) {
      var c = centroid(e.geometry);
      if (!c) return;
      var d = distance(here, c);
      if (d < bestD) { bestD = d; best = e; }
    });
    if (!best) {
      var near3 = nearestCampus(lat, lng);
      return json(near3 || { ok: true, building: null }, 200, near3 ? "public, max-age=600" : "public, max-age=3600");
    }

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
      distanceMeters: Math.round(bestD),
      source: "osm"
    }, 200, "public, max-age=86400");
  } catch (e) {
    var near4 = null;
    try { near4 = nearestCampus(lat, lng); } catch (e3) { }
    if (near4) return json(near4, 200, "public, max-age=600");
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
