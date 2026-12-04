/**
 * Cloudflare Pages Function: GET /api/floor/place?q=<楼名或地址>
 *
 * 全球「按名字找楼」：Nominatim 搜索 + 建筑多边形。
 * 返回结构对齐 /api/floor/outline：{ ok, building, polygon, center, source }
 * 命中的是点位而非面时，polygon 为 null，前端仍可显示楼栋信息。
 */

var UA = "hnu-nav/1.0 (campus floor asset resolver)";

import { searchPlaces } from "../../_lib/wikidata.js";
import { fetchFromOsmApi } from "../../_lib/osm-api.js";

function json(data, status, cache) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": cache || "public, max-age=3600" }
  });
}

function ringToPolygon(gj) {
  if (!gj) return null;
  if (gj.type === "Polygon" && gj.coordinates && gj.coordinates[0]) return gj.coordinates[0];
  if (gj.type === "MultiPolygon" && gj.coordinates && gj.coordinates[0] && gj.coordinates[0][0]) return gj.coordinates[0][0];
  return null;
}

export async function onRequestGet(context) {
  var url = new URL(context.request.url);
  var q = String(url.searchParams.get("q") || "").trim();
  if (!q) return json({ ok: false, error: "missing param q" }, 400, "no-store");

  var api = "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&polygon_geojson=1&extratags=1&namedetails=1&addressdetails=0&accept-language=zh-CN,zh,en&q=" + encodeURIComponent(q);

  var ctrl = new AbortController();
  var timer = setTimeout(function () { ctrl.abort(); }, 7000);
  try {
    var resp = await fetch(api, { headers: { "Accept": "application/json", "User-Agent": UA }, signal: ctrl.signal });
    if (!resp.ok) return json({ ok: false, error: "place service HTTP " + resp.status }, 502, "no-store");
    var arr = await resp.json();
    if (!arr || !arr.length) {
      /* 中文部分匹配兜底：Wikidata 前缀检索 → 取坐标 → 再取轮廓 */
      var wd = [];
      try { wd = await searchPlaces(q, 5); } catch (e2) { wd = []; }
      if (wd.length) {
        var hit = wd[0];
        var b = null;
        try { b = await fetchFromOsmApi(hit.lat, hit.lng); } catch (e3) { b = null; }
        if (b) {
          if (!b.building.name) b.building.name = hit.label;
          return json(Object.assign({ ok: true, matchedBy: "wikidata" }, b), 200, "public, max-age=3600");
        }
        return json({
          ok: true,
          building: { id: "wikidata:" + hit.label, name: hit.label, levels: null, height: null, type: "place" },
          polygon: null,
          center: { lat: hit.lat, lng: hit.lng },
          source: "wikidata",
          matchedBy: "wikidata",
          hint: "已按名称定位，但周边没有可用的建筑轮廓；到现场可用「用当前位置找楼」"
        }, 200, "public, max-age=3600");
      }
      return json({ ok: true, building: null, hint: "没有找到这个地点" }, 200, "public, max-age=600");
    }

    var it = arr[0];
    var et = it.extratags || {};
    var poly = ringToPolygon(it.geojson);
    var levels = parseInt(et["building:levels"] || "0", 10) || null;
    var label = it.name || String(it.display_name || "").split(",")[0];

    /* 相关性：Nominatim 对中文短词会给出「弟国」这类噪声 */
    var low = q.toLowerCase();
    var text = (String(label) + " " + String(it.display_name || "")).toLowerCase();
    var hitChars = 0;
    for (var ci = 0; ci < low.length; ci++) {
      if (text.indexOf(low[ci]) >= 0) hitChars++;
    }
    var rel = low.length ? hitChars / low.length : 0;

    if (rel < 0.6) {
      var wd2 = [];
      try { wd2 = await searchPlaces(q, 12); } catch (e4) { wd2 = []; }
      if (wd2.length) {
        var w2 = wd2[0];
        var b2 = null;
        try { b2 = await fetchFromOsmApi(w2.lat, w2.lng); } catch (e5) { b2 = null; }
        if (b2) {
          if (!b2.building.name) b2.building.name = w2.label;
          return json(Object.assign({ ok: true, matchedBy: "wikidata" }, b2), 200, "public, max-age=3600");
        }
        return json({
          ok: true,
          building: { id: "wikidata:" + w2.label, name: w2.label, levels: null, height: null, type: "place" },
          polygon: null,
          center: { lat: w2.lat, lng: w2.lng },
          source: "wikidata",
          matchedBy: "wikidata",
          hint: "已按名称定位，但周边没有可用的建筑轮廓"
        }, 200, "public, max-age=3600");
      }
    }

    /* 命中的是 POI 点位（如某家店）时，用它的坐标反查所在楼栋，这样能顺带拿到楼内点位 */
    if (!poly) {
      var b3 = null;
      try { b3 = await fetchFromOsmApi(parseFloat(it.lat), parseFloat(it.lon)); } catch (e6) { b3 = null; }
      if (b3) return json(Object.assign({ ok: true, matchedBy: "poi+outline" }, b3), 200, "public, max-age=3600");
    }

    return json({
      ok: true,
      building: {
        id: "osm:" + (it.osm_type || "place") + "/" + (it.osm_id || ""),
        name: (it.namedetails && (it.namedetails["name:zh"] || it.namedetails["name"])) || it.name || String(it.display_name || "").split(",")[0],
        levels: levels,
        height: parseFloat(et.height || "0") || null,
        type: et.building || it.type || "place"
      },
      polygon: poly,
      center: { lat: parseFloat(it.lat), lng: parseFloat(it.lon) },
      address: it.display_name || "",
      source: "nominatim",
      hint: poly ? "该平面按建筑轮廓生成，仅作方位参考" : "该结果是地点坐标，暂无轮廓；到现场可用「用当前位置找楼」"
    }, 200, "public, max-age=3600");
  } catch (e) {
    return json({ ok: false, error: "place failed: " + e.message }, 502, "no-store");
  } finally {
    clearTimeout(timer);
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
