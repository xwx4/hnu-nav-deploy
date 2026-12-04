/**
 * Cloudflare Pages Function: GET /api/floor/suggest?q=
 *
 * 搜索联想：本地楼栋/房间优先，再补全球地名（Nominatim），用于搜索框下拉。
 * 返回 [{ label, sub, type, lat, lng }]
 */

import { SEED } from "../../_lib/floor-seed.js";
import { CAMPUS_BUILDINGS } from "../../_lib/campus-buildings.js";
import { searchPlaces } from "../../_lib/wikidata.js";

var UA = "hnu-nav/1.0 (campus floor asset resolver)";

function json(data, status, cache) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": cache || "public, max-age=300" }
  });
}

export async function onRequestGet(context) {
  var url = new URL(context.request.url);
  var q = String(url.searchParams.get("q") || "").trim();
  if (!q) return json({ ok: true, items: [] }, 200, "no-store");

  var lower = q.toLowerCase();
  var out = [];

  /* 本地楼栋 */
  CAMPUS_BUILDINGS.forEach(function (b) {
    if (out.length >= 4) return;
    if (String(b.name).toLowerCase().indexOf(lower) >= 0) {
      out.push({ label: b.name, sub: "校园楼栋", type: "campus", lat: b.lat, lng: b.lng });
    }
  });

  /* 本地房间/店铺 */
  SEED.buildings.forEach(function (b) {
    (b.floors || []).forEach(function (fl) {
      (fl.shops || []).forEach(function (s) {
        if (out.length >= 6) return;
        var n = s.name || s.code;
        if (String(n).toLowerCase().indexOf(lower) >= 0) {
          out.push({ label: n, sub: b.name + " · " + fl.raw, type: "room" });
        }
      });
    });
  });

  /* 全球地名（限制条数，失败不影响本地结果） */
  if (q.length >= 2 && out.length < 8) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 5000);
    try {
      var api = "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=20&addressdetails=0&accept-language=zh-CN,zh,en&q=" + encodeURIComponent(q);
      var resp = await fetch(api, { headers: { "Accept": "application/json", "User-Agent": UA }, signal: ctrl.signal });
      if (resp.ok) {
        var arr = await resp.json();
        var cands = [];
        (arr || []).forEach(function (it) {
          var label = it.name || String(it.display_name || "").split(",")[0];
          if (!label) return;
          if (out.some(function (x) { return x.label === label; })) return;
          /* 字符重合度：过滤「帝国→弟国」这类噪声，同时保留「长沙国金中心→长沙国际金融中心」 */
          var text = String(label) + " " + String(it.display_name || "");
          var rel = 0, lowText = text.toLowerCase();
          for (var i = 0; i < lower.length; i++) {
            if (lowText.indexOf(lower[i]) >= 0) rel++;
          }
          rel = lower.length ? rel / lower.length : 0;
          if (rel < 0.6) return;
          cands.push({
            rel: rel,
            item: {
              label: label,
              sub: String(it.display_name || "").split(",").slice(1, 3).join(", ").trim(),
              type: "place",
              lat: parseFloat(it.lat),
              lng: parseFloat(it.lon)
            }
          });
        });
        cands.sort(function (a, b) { return b.rel - a.rel; });
        cands.forEach(function (c) { if (out.length < 10) out.push(c.item); });
      }
    } catch (e) { /* 忽略，返回本地结果 */ }
    finally { clearTimeout(timer); }
  }

  /* Wikidata 补中文部分匹配（Nominatim 不做分词） */
  if (q.length >= 2 && out.length < 6) {
    try {
      var wd = await searchPlaces(q, 12);
      wd.forEach(function (it) {
        if (out.length >= 10) return;
        if (out.some(function (x) { return x.label === it.label; })) return;
        out.push({ label: it.label, sub: it.description || "全球地点", type: "place", lat: it.lat, lng: it.lng });
      });
    } catch (e) { /* 忽略 */ }
  }

  return json({ ok: true, items: out }, 200, "public, max-age=300");
}
