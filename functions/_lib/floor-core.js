/**
 * 楼层资产核心逻辑（无外部依赖，供 Pages Functions 共用）
 *
 * 设计要点（v2）：
 * - 交付物是「楼层资产」而不是导航拓扑：图 + 名字清单 + 近似点位
 * - kind 表示可信度：verified（实测/官方图）> photo（现场拍摄）> derived（示意）> name_only（只有名单）
 * - 楼层标签同时保留原始值与归一化 level，避免 L3 / 3F / UG / MTR 对不上
 */

/* 楼层标签归一化对照：只认常见写法，识别不出时保持原值、level=null */
export function normalizeLevel(raw) {
  var s = String(raw == null ? "" : raw).trim();
  var upper = s.toUpperCase().replace(/\s+/g, "");
  var out = { raw: s, level: null, isBasement: false, kind: "floor" };

  if (!upper) return out;

  /* 明确的地下/特殊层 */
  if (/^(B|BF|BM|LG)\d*$/.test(upper) || /^地下\d+层?$/.test(s)) {
    var bn = upper.match(/\d+/);
    out.level = bn ? -parseInt(bn[0], 10) : -1;
    out.isBasement = true;
    return out;
  }
  if (upper === "MTR" || upper === "地铁层") { out.kind = "metro"; return out; }
  if (upper === "RF" || upper === "ROOF" || /^屋顶层?$/.test(s)) { out.kind = "roof"; return out; }
  /* UG / GF 表示地面层，按 1 层处理 */
  if (upper === "UG" || upper === "GF" || upper === "UGF") { out.level = 1; return out; }

  /* 夹层：M / 夹层 / 1M */
  var mezz = upper.match(/^(\d+)?M$/);
  if (mezz || /夹层/.test(s)) {
    out.level = mezz && mezz[1] ? parseInt(mezz[1], 10) + 0.5 : null;
    out.kind = "mezzanine";
    return out;
  }

  /* 常规：3F / F3 / L3 / 3层 / 3 */
  var m = upper.match(/^(?:F|L)?(\d+)(?:F|层)?$/);
  if (m) {
    out.level = parseInt(m[1], 10);
    /* UG/GF 表示地面层，按 1 层处理 */
    if (upper.indexOf("UG") === 0 || upper.indexOf("GF") === 0) out.level = 1;
    return out;
  }
  return out;
}

/* 从铺位号里取排序用的数字：301→301，L3-08→308，B1-12→112（负数层仅用于排序） */
export function codeNumber(code) {
  var s = String(code == null ? "" : code);
  var m = s.match(/(\d+)\s*$/);
  if (m) return parseInt(m[1], 10);
  var all = s.match(/\d+/g);
  return all && all.length ? parseInt(all[all.length - 1], 10) : null;
}

/* 由归一化坐标给出方位词，用于「大概在东侧」这类描述 */
export function anchorOf(x, y) {
  if (typeof x !== "number" || typeof y !== "number") return "";
  var ns = y < 0.34 ? "北" : (y > 0.66 ? "南" : "");
  var ew = x < 0.34 ? "西" : (x > 0.66 ? "东" : "");
  return (ns + ew) || "中部";
}

/**
 * 编号排序启发式：把铺位号沿楼层长边排成双列走廊阵列。
 * 不使用生成模型，结果可解释、可人工拖拽修正。
 * @param {Array<{name,code}>} shops
 * @returns {Array} 带 xy 的新数组（xy 为 0~1 归一化坐标）
 */
export function layoutFromCodes(shops) {
  var list = (shops || []).map(function (s, i) {
    return { shop: s, n: codeNumber(s.code || s.name), i: i };
  });
  list.sort(function (a, b) {
    var an = a.n == null ? Infinity : a.n;
    var bn = b.n == null ? Infinity : b.n;
    if (an !== bn) return an - bn;
    return a.i - b.i;
  });

  var n = list.length;
  var out = [];
  if (!n) return out;

  /* 少于 4 个点时不强行分列，避免看起来像编的 */
  var columns = n <= 3 ? 1 : 2;
  var perCol = Math.ceil(n / columns);

  list.forEach(function (item, idx) {
    var col = Math.floor(idx / perCol);
    var k = idx % perCol;
    var cnt = Math.min(perCol, n - col * perCol);
    var x, y;
    if (columns === 1) {
      y = 0.5;
      x = cnt <= 1 ? 0.5 : 0.12 + (0.76 * (k + 0.5)) / cnt;
    } else if (col === 0) {
      y = 0.3;
      x = 0.12 + (0.76 * (k + 0.5)) / cnt;
    } else {
      y = 0.7;
      x = 0.88 - (0.76 * (k + 0.5)) / cnt;
    }
    var shop = Object.assign({}, item.shop);
    if (typeof shop.xy === "undefined") {
      shop.xy = [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000];
      shop.positionSource = "derived";
    }
    if (!shop.anchor) shop.anchor = anchorOf(shop.xy[0], shop.xy[1]);
    out.push(shop);
  });
  return out;
}

/* 统一资产结构：任何来源都收敛到这里 */
export function buildAsset(input) {
  var a = input || {};
  var lv = normalizeLevel(a.level && a.level.raw ? a.level.raw : a.level);
  var shops = Array.isArray(a.shops) ? a.shops.slice() : [];

  var missing = shops.filter(function (s) { return !Array.isArray(s.xy); });
  if (missing.length) shops = layoutFromCodes(shops);

  var named = shops.filter(function (s) { return s && (s.name || s.code); }).length;

  return {
    assetId: a.assetId || "",
    buildingId: a.buildingId || "",
    buildingName: a.buildingName || "",
    level: { raw: (a.level && a.level.raw) || lv.raw, level: lv.level, isBasement: lv.isBasement, kind: lv.kind },
    kind: a.kind || "derived",
    image: a.image || null,
    shops: shops,
    provenance: a.provenance || { source: "unknown", license: "unknown", collectedAt: "" },
    quality: a.quality || {
      nameCoverage: shops.length ? Math.round((named / shops.length) * 100) / 100 : 0,
      geoAccuracy: a.kind === "verified" || a.kind === "photo" ? "exact" : "approx",
      reviewed: a.kind === "verified"
    }
  };
}

/* 可信度排序：数值越小越可信 */
export function fidelityRank(kind) {
  return ({ verified: 0, photo: 1, derived: 2, name_only: 3 })[kind] == null ? 9 : ({ verified: 0, photo: 1, derived: 2, name_only: 3 })[kind];
}

/* WGS-84 → GCJ-02：设备定位是 WGS-84，项目内楼栋坐标是 GCJ-02，比较前必须转换 */
export function wgs84ToGcj02(lat, lng) {
  var a = 6378245.0, ee = 0.00669342162296594323;
  if (lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271) return { lat: lat, lng: lng };

  function tLat(x, y) {
    var r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
    r += (20 * Math.sin(y * Math.PI) + 40 * Math.sin(y / 3 * Math.PI)) * 2 / 3;
    r += (160 * Math.sin(y / 12 * Math.PI) + 320 * Math.sin(y * Math.PI / 30)) * 2 / 3;
    return r;
  }
  function tLng(x, y) {
    var r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * Math.PI) + 20 * Math.sin(2 * x * Math.PI)) * 2 / 3;
    r += (20 * Math.sin(x * Math.PI) + 40 * Math.sin(x / 3 * Math.PI)) * 2 / 3;
    r += (150 * Math.sin(x / 12 * Math.PI) + 300 * Math.sin(x / 30 * Math.PI)) * 2 / 3;
    return r;
  }

  var dLat = tLat(lng - 105.0, lat - 35.0);
  var dLng = tLng(lng - 105.0, lat - 35.0);
  var radLat = lat / 180 * Math.PI;
  var magic = Math.sin(radLat);
  magic = 1 - ee * magic * magic;
  var sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180) / ((a * (1 - ee)) / (magic * sqrtMagic) * Math.PI);
  dLng = (dLng * 180) / (a / sqrtMagic * Math.cos(radLat) * Math.PI);
  return { lat: lat + dLat, lng: lng + dLng };
}
