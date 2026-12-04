/**
 * Cloudflare Pages Function: GET /api/floor?b=<楼栋ID或名称>&f=<楼层>
 *
 * 楼层资产解析：真图(verified) → 现场拍摄(photo) → 示意(derived) → 仅名单(name_only)
 * 命中 KV（env.FLOOR_KV）优先，否则回退内置种子数据。
 *
 * 成功：200 { ok, asset, chain }
 * 未收录：200 { ok:true, asset:null, kind:"unknown", available:[...] }
 */

import { SEED } from "../../_lib/floor-seed.js";
import { buildAsset, normalizeLevel, fidelityRank } from "../../_lib/floor-core.js";

function json(data, status, cache) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": cache || "public, max-age=60"
    }
  });
}

function findBuilding(b) {
  var q = String(b || "").trim().toLowerCase();
  if (!q) return null;
  return SEED.buildings.filter(function (x) {
    if (String(x.id).toLowerCase() === q) return true;
    if (String(x.name).toLowerCase() === q) return true;
    if (String(x.name).indexOf(q) >= 0) return true;
    return (x.alias || []).some(function (a) { return String(a).toLowerCase().indexOf(q) >= 0; });
  })[0] || null;
}

function findSeedFloor(building, f) {
  var want = normalizeLevel(f);
  var raw = String(f || "").trim().toUpperCase().replace(/\s+/g, "");
  return (building.floors || []).filter(function (fl) {
    if (raw && String(fl.raw).toUpperCase() === raw) return true;
    if (want.level == null) return false;
    return normalizeLevel(fl.raw).level === want.level;
  })[0] || null;
}

async function readKVAsset(env, buildingId, level) {
  if (!env || !env.FLOOR_KV || typeof env.FLOOR_KV.get !== "function") return null;
  try {
    var raw = await env.FLOOR_KV.get("floor:asset:" + buildingId + ":" + level);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

export async function onRequestGet(context) {
  var { request, env } = context;
  var url = new URL(request.url);
  var b = url.searchParams.get("b");
  var f = url.searchParams.get("f");

  if (!b) return json({ ok: false, error: "missing param b" }, 400, "no-store");

  var building = findBuilding(b);
  if (!building) {
    return json({
      ok: true,
      query: { b: b, f: f || "" },
      asset: null,
      kind: "unknown",
      hint: "该楼栋尚未收录。可先用 /api/floor/photo 上传楼层索引牌，或等待批量导入。"
    }, 200, "no-store");
  }

  var seedFloor = findSeedFloor(building, f);
  var lv = normalizeLevel(f || (seedFloor && seedFloor.raw) || "1F");
  var levelNum = lv.level == null ? (seedFloor ? normalizeLevel(seedFloor.raw).level : 1) : lv.level;

  var kvAsset = await readKVAsset(env, building.id, String(levelNum));

  /* KV 里是更新的数据（例如现场拍摄），优先使用；否则用种子 */
  var chosen = kvAsset || (seedFloor ? {
    assetId: building.id + "-" + levelNum + "F",
    buildingId: building.id,
    buildingName: building.name,
    level: { raw: seedFloor.raw },
    kind: seedFloor.kind,
    image: null,
    shops: seedFloor.shops,
    provenance: seedFloor.provenance,
    quality: null
  } : null);

  if (!chosen) {
    return json({
      ok: true,
      query: { b: b, f: f || "" },
      asset: null,
      kind: "unknown",
      available: (building.floors || []).map(function (x) { return x.raw; }),
      hint: "该楼层暂无资产，可选楼层见 available。"
    }, 200, "no-store");
  }

  var asset = buildAsset(chosen);
  var chain = ["verified", "photo", "derived", "name_only"].filter(function (k) {
    return fidelityRank(k) >= 0;
  });

  return json({
    ok: true,
    query: { b: b, f: f || "" },
    asset: asset,
    chain: chain
  }, 200, "public, max-age=60");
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
