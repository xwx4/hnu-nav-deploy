/**
 * Cloudflare Pages Function: GET /api/floor/search?q=<房间号/店名>&limit=20
 *
 * 用户真实入口：搜「302」或「打印店」，返回 楼栋 / 楼层 / 方位 / 点位。
 * 检索范围：内置种子 + KV 中已上传的楼层资产（env.FLOOR_KV）。
 */

import { SEED } from "../../_lib/floor-seed.js";
import { anchorOf, normalizeLevel } from "../../_lib/floor-core.js";

function json(data, status, cache) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cache || "public, max-age=60"
    }
  });
}

function hit(text, q) {
  return String(text || "").toLowerCase().indexOf(q) >= 0;
}

export async function onRequestGet(context) {
  var { request, env } = context;
  var url = new URL(request.url);
  var q = String(url.searchParams.get("q") || "").trim().toLowerCase();
  var limit = Math.min(parseInt(url.searchParams.get("limit") || "20", 10) || 20, 50);

  if (!q) return json({ ok: false, error: "missing param q" }, 400, "no-store");

  var results = [];

  /* 1) 内置种子 */
  SEED.buildings.forEach(function (b) {
    (b.floors || []).forEach(function (fl) {
      var lv = normalizeLevel(fl.raw);
      (fl.shops || []).forEach(function (s) {
        if (results.length >= limit) return;
        if (!hit(s.name, q) && !hit(s.code, q)) return;
        results.push({
          name: s.name || s.code,
          code: s.code || "",
          buildingId: b.id,
          buildingName: b.name,
          level: lv.level,
          rawLevel: fl.raw,
          xy: s.xy || null,
          anchor: s.xy ? anchorOf(s.xy[0], s.xy[1]) : "",
          kind: fl.kind || "derived"
        });
      });
    });
  });

  /* 2) KV 中已采集的楼层（只读索引中的名字，避免逐条取大对象） */
  try {
    var KV = env && env.FLOOR_KV;
    if (KV && typeof KV.get === "function") {
      var idxRaw = await KV.get("floor:index");
      var idx = idxRaw ? JSON.parse(idxRaw) : [];
      for (var i = 0; i < idx.length && results.length < limit; i++) {
        var item = idx[i];
        var names = Array.isArray(item.names) ? item.names : [];
        var matched = names.filter(function (n) { return hit(n, q); })[0];
        if (!matched) continue;

        /* 取回资产本体，把真实点位与铺位号带回结果 */
        var shop = null;
        try {
          var aRaw = await KV.get(item.key);
          var asset = aRaw ? JSON.parse(aRaw) : null;
          shop = (asset && asset.shops || []).filter(function (s) {
            return hit(s.name, q) || hit(s.code, q);
          })[0] || null;
        } catch (e2) { shop = null; }

        var lv2 = normalizeLevel(item.raw);
        results.push({
          name: (shop && shop.name) || matched,
          code: (shop && shop.code) || "",
          buildingId: item.buildingId,
          buildingName: item.buildingName,
          level: lv2.level,
          rawLevel: item.raw,
          xy: shop && shop.xy ? shop.xy : null,
          anchor: shop && shop.xy ? anchorOf(shop.xy[0], shop.xy[1]) : "",
          kind: "photo",
          status: item.status || "pending"
        });
      }
    }
  } catch (e) { /* 索引读取失败时仅返回种子结果 */ }

  return json({ ok: true, query: q, count: results.length, results: results }, 200, "public, max-age=60");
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
