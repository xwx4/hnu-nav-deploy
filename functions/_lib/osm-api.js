/**
 * 全球建筑轮廓：OpenStreetMap 官方 API（/api/0.6/map?bbox=）
 *
 * 为什么用它：公共 Overpass 经常满载，OSM 主 API 是独立服务，响应更快、更稳。
 * 限制：bbox 必须很小（这里约 ±65m），只适合「按当前坐标找最近一栋楼」。
 * 返回：{ building, polygon, center, distanceMeters } 或 null
 */

var UA = "hnu-nav/1.0 (campus floor asset resolver)";

import { normalizeUnit, floorNormOf } from "./floor-core.js";

function attr(tag, name) {
  var m = tag.match(new RegExp(name + '="([^"]*)"'));
  return m ? m[1] : "";
}

function distance(a, b) {
  var dx = (a.lng - b.lng) * 111320 * Math.cos((a.lat * Math.PI) / 180);
  var dy = (a.lat - b.lat) * 110540;
  return Math.sqrt(dx * dx + dy * dy);
}

function pointInPoly(pt, poly) {
  var inside = false;
  for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    var xi = poly[i].lng, yi = poly[i].lat;
    var xj = poly[j].lng, yj = poly[j].lat;
    var hit = ((yi > pt.lat) !== (yj > pt.lat)) &&
      (pt.lng < ((xj - xi) * (pt.lat - yi)) / ((yj - yi) || 1e-12) + xi);
    if (hit) inside = !inside;
  }
  return inside;
}

function polyArea(poly) {
  var s = 0;
  for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    s += poly[j].lng * poly[i].lat - poly[i].lng * poly[j].lat;
  }
  return Math.abs(s / 2);
}

function parse(xml, lat, lng) {
  var nodes = {};

  function addNode(tagStr, inner) {
    var id = attr(tagStr, "id"), la = attr(tagStr, "lat"), lo = attr(tagStr, "lon");
    if (!id || !la || !lo) return;
    var tags = {};
    if (inner) {
      (inner.match(/<tag\b[^>]*\/>/g) || []).forEach(function (t) {
        tags[attr(t, "k")] = attr(t, "v");
      });
    }
    nodes[id] = { lat: parseFloat(la), lng: parseFloat(lo), tags: tags };
  }

  (xml.match(/<node\b[^>]*\/>/g) || []).forEach(function (t) { addNode(t, ""); });
  var reNode = /<node\b([^>]*)>([\s\S]*?)<\/node>/g, mn;
  while ((mn = reNode.exec(xml))) addNode(mn[1], mn[2]);

  var ways = xml.match(/<way\b[^>]*>[\s\S]*?<\/way>/g) || [];
  var here = { lat: lat, lng: lng };
  var best = null, bestD = Infinity, bestContains = false, bestArea = 0;

  ways.forEach(function (w) {
    if (!/k="building"/.test(w)) return;
    var refs = [], mm, re = /<nd\s+ref="(\d+)"/g;
    while ((mm = re.exec(w))) refs.push(mm[1]);
    if (refs.length < 3) return;

    var geom = refs.map(function (r) { return nodes[r]; }).filter(Boolean);
    if (geom.length < 3) return;

    var c = { lat: 0, lng: 0 };
    geom.forEach(function (p) { c.lat += p.lat; c.lng += p.lng; });
    c.lat /= geom.length; c.lng /= geom.length;

    var d = distance(here, c);
    var contains = pointInPoly(here, geom);
    var area = polyArea(geom);
    var tags = {};
    (w.match(/<tag\b[^>]*\/>/g) || []).forEach(function (t) {
      tags[attr(t, "k")] = attr(t, "v");
    });
    var cand = {
      building: {
        id: "osm:way/" + attr(w, "id"),
        name: tags["name:zh"] || tags.name || tags["addr:housename"] || "",
        levels: parseInt(tags["building:levels"] || "0", 10) || null,
        height: parseFloat(tags.height || "0") || null,
        type: tags.building || "yes",
        updatedAt: String(attr(w, "timestamp") || "").slice(0, 10)
      },
      polygon: geom.map(function (p) { return [p.lng, p.lat]; }),
      center: c,
      distanceMeters: Math.round(d),
      source: "osm-api"
    };

    /* 优先选「包含当前坐标」的那栋；同为包含时取面积最大的 */
    if (contains) {
      if (!bestContains || area > bestArea) {
        bestContains = true; bestArea = area; best = cand; bestD = d;
      }
    } else if (!bestContains && d < bestD) {
      bestD = d; best = cand;
    }
  });

  /* 把楼内/楼旁的 POI（店名、设施）挂到轮廓上，得到「楼层 + 近似点位」 */
  if (best) {
    var lons = best.polygon.map(function (p) { return p[0]; });
    var lats = best.polygon.map(function (p) { return p[1]; });
    var minLng = Math.min.apply(null, lons), maxLng = Math.max.apply(null, lons);
    var minLat = Math.min.apply(null, lats), maxLat = Math.max.apply(null, lats);
    var w = Math.max(maxLng - minLng, 1e-9), h = Math.max(maxLat - minLat, 1e-9);
    var r3 = function (n) { return Math.round(n * 1000) / 1000; };
    var shops = [];

    Object.keys(nodes).forEach(function (id) {
      var n = nodes[id], t = n.tags || {};
      var name = t.name || t["name:zh"] || t.brand || "";
      if (!name) return;
      var kind = t.shop || t.amenity || t.office || t.tourism || t.leisure || t.craft || t.healthcare || "";
      if (!kind) return;
      if (distance(best.center, n) > 400) return;

      var x = (n.lng - minLng) / w;
      var y = 1 - (n.lat - minLat) / h;
      if (x < -0.05 || x > 1.05 || y < -0.05 || y > 1.05) return;

      shops.push({
        name: name,
        code: t["addr:unit"] || t.ref || "",
        unit_norm: normalizeUnit(t["addr:unit"] || t.ref || ""),
        kind: kind,
        levelRaw: t.level || t["addr:floor"] || "",
        floor_norm: floorNormOf(t.level || t["addr:floor"] || ""),
        xy: [r3(x), r3(y)],
        anchor: x < 0.34 ? "西" : (x > 0.66 ? "东" : (y < 0.34 ? "北" : (y > 0.66 ? "南" : "中"))),
        bind_status: "poi",
        score: 1,
        source: "poi"
      });
    });

    var seen = {}, uniq = [];
    shops.forEach(function (s) {
      var k = s.name + "|" + s.xy[0].toFixed(2) + "|" + s.xy[1].toFixed(2);
      if (seen[k]) return;
      seen[k] = 1;
      uniq.push(s);
    });

    best.shops = uniq.slice(0, 80);
    best.shopCount = best.shops.length;
  }

  return best;
}

export async function fetchReverseName(lat, lng) {
  var ctrl = new AbortController();
  var timer = setTimeout(function () { ctrl.abort(); }, 4000);
  try {
    var resp = await fetch(
      "https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&accept-language=zh-CN,zh,en&lat=" + lat + "&lon=" + lng,
      { headers: { "Accept": "application/json", "User-Agent": UA }, signal: ctrl.signal }
    );
    if (!resp.ok) return "";
    var j = await resp.json();
    return j.name || String(j.display_name || "").split(",")[0] || "";
  } catch (e) {
    return "";
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchFromOsmApi(lat, lng) {
  /* 由小到大逐步扩大搜索框：先找脚下这栋，找不到再找最近的邻栋 */
  var sizes = [0.0006, 0.0015, 0.003];
  for (var i = 0; i < sizes.length; i++) {
    var d = sizes[i];
    var bbox = [lng - d, lat - d, lng + d, lat + d].join(",");
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 6000);
    try {
      var resp = await fetch("https://api.openstreetmap.org/api/0.6/map?bbox=" + bbox, {
        headers: { "User-Agent": UA, "Accept": "application/xml" },
        signal: ctrl.signal
      });
      if (resp.ok) {
        var xml = await resp.text();
        var hit = parse(xml, lat, lng);
        if (hit && (hit.distanceMeters <= 350 || i === sizes.length - 1)) return hit;
      }
    } catch (e) {
      /* 换更大的框再试 */
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}
