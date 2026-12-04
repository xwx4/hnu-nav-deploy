/**
 * 全球建筑轮廓：OpenStreetMap 官方 API（/api/0.6/map?bbox=）
 *
 * 为什么用它：公共 Overpass 经常满载，OSM 主 API 是独立服务，响应更快、更稳。
 * 限制：bbox 必须很小（这里约 ±65m），只适合「按当前坐标找最近一栋楼」。
 * 返回：{ building, polygon, center, distanceMeters } 或 null
 */

var UA = "hnu-nav/1.0 (campus floor asset resolver)";

function attr(tag, name) {
  var m = tag.match(new RegExp(name + '="([^"]*)"'));
  return m ? m[1] : "";
}

function distance(a, b) {
  var dx = (a.lng - b.lng) * 111320 * Math.cos((a.lat * Math.PI) / 180);
  var dy = (a.lat - b.lat) * 110540;
  return Math.sqrt(dx * dx + dy * dy);
}

function parse(xml, lat, lng) {
  var nodes = {};
  (xml.match(/<node\b[^>]*\/>/g) || []).forEach(function (tag) {
    var id = attr(tag, "id"), la = attr(tag, "lat"), lo = attr(tag, "lon");
    if (id && la && lo) nodes[id] = { lat: parseFloat(la), lng: parseFloat(lo) };
  });

  var ways = xml.match(/<way\b[^>]*>[\s\S]*?<\/way>/g) || [];
  var here = { lat: lat, lng: lng };
  var best = null, bestD = Infinity;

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
    if (d < bestD) {
      bestD = d;
      var tags = {};
      (w.match(/<tag\b[^>]*\/>/g) || []).forEach(function (t) {
        tags[attr(t, "k")] = attr(t, "v");
      });
      best = {
        building: {
          id: "osm:way/" + attr(w, "id"),
          name: tags["name:zh"] || tags.name || tags["addr:housename"] || "",
          levels: parseInt(tags["building:levels"] || "0", 10) || null,
          height: parseFloat(tags.height || "0") || null,
          type: tags.building || "yes"
        },
        polygon: geom.map(function (p) { return [p.lng, p.lat]; }),
        center: c,
        distanceMeters: Math.round(d),
        source: "osm-api"
      };
    }
  });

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
