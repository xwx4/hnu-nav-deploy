/**
 * 诊断接口：GET /api/floor/probe?lat=&lng=
 * 一次性探测多个全球建筑轮廓来源，返回各自可用性，用于选择生产主通道。
 * 仅用于排障，可随时删除。
 */

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

function timeout(ms) {
  var ctrl = new AbortController();
  setTimeout(function () { ctrl.abort(); }, ms);
  return ctrl.signal;
}

var UA = "hnu-nav/1.0 (campus floor asset resolver)";

export async function onRequestGet(context) {
  var url = new URL(context.request.url);
  var lat = parseFloat(url.searchParams.get("lat"));
  var lng = parseFloat(url.searchParams.get("lng"));
  if (isNaN(lat) || isNaN(lng)) return json({ ok: false, error: "bad lat/lng" }, 400);

  var d = 0.0006;
  var bbox = [lng - d, lat - d, lng + d, lat + d].join(",");
  var q = '[out:json][timeout:8];way["building"](around:100,' + lat + "," + lng + ");out tags geom;";

  var tasks = [
    { name: "osm-api", url: "https://api.openstreetmap.org/api/0.6/map?bbox=" + bbox, accept: "application/xml" },
    { name: "overpass-main", url: "https://overpass-api.de/api/interpreter?data=" + encodeURIComponent(q), accept: "application/json" },
    { name: "overpass-ch", url: "https://overpass.osm.ch/api/interpreter?data=" + encodeURIComponent(q), accept: "application/json" },
    { name: "nominatim", url: "https://nominatim.openstreetmap.org/reverse?lat=" + lat + "&lon=" + lng + "&format=jsonv2&zoom=18&polygon_geojson=1", accept: "application/json" }
  ];

  var results = await Promise.all(tasks.map(async function (t) {
    var t0 = Date.now();
    try {
      var r = await fetch(t.url, {
        headers: { "Accept": t.accept, "User-Agent": UA },
        signal: timeout(6000)
      });
      var txt = await r.text();
      return {
        name: t.name,
        status: r.status,
        ok: r.ok,
        ms: Date.now() - t0,
        bytes: txt.length,
        sample: txt.slice(0, 60).replace(/\s+/g, " "),
        hasBuilding: /building/.test(txt)
      };
    } catch (e) {
      return { name: t.name, status: 0, ok: false, ms: Date.now() - t0, err: String(e && e.message || e) };
    }
  }));

  return json({ ok: true, lat: lat, lng: lng, results: results });
}
