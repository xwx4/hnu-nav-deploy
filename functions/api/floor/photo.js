/**
 * Cloudflare Pages Function: POST /api/floor/photo
 * 现场采集入口：上传墙上那张楼层索引牌 / 疏散示意图，落库为 photo 级资产（待审核）。
 *
 * 请求 JSON：
 *   { buildingId, buildingName, rawLevel, image(dataURL), shops?:[{name,code}], note? }
 * 成功：200 { ok, assetId, status:"pending", asset }
 * 未绑定 KV：503 { error, hint }
 *
 * 前置：Cloudflare Pages → Settings → Functions → KV namespace bindings
 *       绑定名称 FLOOR_KV（与 /api/floor 共用）
 */

import { buildAsset, normalizeLevel } from "../../_lib/floor-core.js";

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

export async function onRequestPost(context) {
  var { request, env } = context;

  var body;
  try { body = await request.json(); } catch (e) { return json({ error: "bad json" }, 400); }

  var buildingId = String(body.buildingId || "").trim();
  var buildingName = String(body.buildingName || "").trim();
  var rawLevel = String(body.rawLevel || "").trim();
  var image = String(body.image || "");

  if (!buildingId || !rawLevel) return json({ error: "missing buildingId or rawLevel" }, 400);
  if (image.indexOf("data:image/") !== 0) return json({ error: "image must be a data URL" }, 400);
  if (image.length > 3.5 * 1024 * 1024) return json({ error: "image too large (max ~3.5MB base64)" }, 413);

  var KV = env && env.FLOOR_KV;
  if (!KV || typeof KV.put !== "function") {
    return json({
      error: "KV namespace FLOOR_KV not bound",
      hint: "在 Cloudflare Pages → Settings → Functions → KV namespace bindings 中绑定名称 FLOOR_KV"
    }, 503);
  }

  var lv = normalizeLevel(rawLevel);
  var level = lv.level == null ? rawLevel : String(lv.level);

  var asset = buildAsset({
    assetId: buildingId + "-" + level + "F-photo",
    buildingId: buildingId,
    buildingName: buildingName || buildingId,
    level: { raw: rawLevel },
    kind: "photo",
    image: { url: image, type: "raster" },
    shops: Array.isArray(body.shops) ? body.shops : [],
    provenance: {
      source: "photo",
      license: "authorized",
      collectedAt: new Date().toISOString(),
      note: String(body.note || "现场拍摄上传，待审核")
    },
    quality: { nameCoverage: 0, geoAccuracy: "exact", reviewed: false }
  });
  asset.status = "pending";

  var key = "floor:asset:" + buildingId + ":" + level;
  await KV.put(key, JSON.stringify(asset));

  /* 维护一份轻量索引，供 /api/floor/search 使用 */
  try {
    var idxRaw = await KV.get("floor:index");
    var idx = idxRaw ? JSON.parse(idxRaw) : [];
    idx = idx.filter(function (x) { return x.key !== key; });
    idx.push({
      key: key,
      buildingId: buildingId,
      buildingName: asset.buildingName,
      level: level,
      raw: rawLevel,
      status: "pending",
      names: asset.shops.map(function (s) { return s.name || s.code; }).filter(Boolean).slice(0, 200),
      updatedAt: asset.provenance.collectedAt
    });
    if (idx.length > 500) idx = idx.slice(idx.length - 500);
    await KV.put("floor:index", JSON.stringify(idx));
  } catch (e) { /* 索引失败不影响主数据 */ }

  return json({ ok: true, assetId: asset.assetId, status: "pending", asset: asset });
}

export async function onRequestGet() {
  return json({ error: "method not allowed" }, 405);
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    }
  });
}
