/**
 * Wikidata 检索：补中文「部分匹配」的短板。
 * Nominatim 不做中文分词（搜「帝国」找不到帝国大厦），Wikidata 的前缀检索可以。
 * 返回 [{ label, description, lat, lng }]，最多 5 条。
 */

var UA = "hnu-nav/1.0 (campus floor asset resolver)";

async function getJson(url) {
  var ctrl = new AbortController();
  var timer = setTimeout(function () { ctrl.abort(); }, 5000);
  try {
    var r = await fetch(url, { headers: { "Accept": "application/json", "User-Agent": UA }, signal: ctrl.signal });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function coordOf(entity) {
  var claims = entity && entity.claims;
  var p625 = claims && claims.P625 && claims.P625[0];
  var v = p625 && p625.mainsnak && p625.mainsnak.datavalue && p625.mainsnak.datavalue.value;
  if (!v || typeof v.latitude !== "number") return null;
  return { lat: v.latitude, lng: v.longitude };
}

/* 中文维基的检索排序比 Wikidata 更贴近日常叫法（如「帝国」→「帝国大厦」） */
async function searchWikipedia(q, limit) {
  /* opensearch 是前缀联想接口，比全文检索更贴近输入法习惯 */
  var u0 = "https://zh.wikipedia.org/w/api.php?action=opensearch&format=json&origin=*&limit=" +
    limit + "&search=" + encodeURIComponent(q);
  var o = await getJson(u0);
  var titles = (o && o[1]) || [];

  if (!titles.length) {
    var u1 = "https://zh.wikipedia.org/w/api.php?action=query&format=json&origin=*&list=search&srlimit=" +
      limit + "&srsearch=" + encodeURIComponent(q);
    var s = await getJson(u1);
    var hits = (s && s.query && s.query.search) || [];
    titles = hits.map(function (h) { return h.title; });
  }
  if (!titles.length) return [];

  var u2 = "https://zh.wikipedia.org/w/api.php?action=query&format=json&origin=*&prop=coordinates&colimit=max&titles=" +
    encodeURIComponent(titles.join("|"));
  var c = await getJson(u2);
  var pages = (c && c.query && c.query.pages) || {};
  var byTitle = {};
  Object.keys(pages).forEach(function (k) {
    var p = pages[k];
    if (p.coordinates && p.coordinates[0]) byTitle[p.title] = p.coordinates[0];
  });

  var out = [];
  titles.forEach(function (t) {
    var co = byTitle[t];
    if (!co) return;
    out.push({ label: t, description: "", lat: co.lat, lng: co.lon });
  });
  return out;
}

export async function searchPlaces(q, limit) {
  limit = limit || 5;

  var wiki = [];
  try { wiki = await searchWikipedia(q, limit); } catch (e0) { wiki = []; }
  if (wiki.length) return wiki;
  var searchUrl = "https://www.wikidata.org/w/api.php?action=wbsearchentities&format=json&origin=*&language=zh&uselang=zh&limit=" +
    limit + "&search=" + encodeURIComponent(q);
  var s = await getJson(searchUrl);
  var hits = (s && s.search) || [];
  if (!hits.length) return [];

  var ids = hits.map(function (h) { return h.id; }).join("|");
  var entUrl = "https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&origin=*&ids=" +
    encodeURIComponent(ids) + "&props=claims|labels&languages=zh";
  var e = await getJson(entUrl);
  var ents = (e && e.entities) || {};

  var out = [];
  hits.forEach(function (h) {
    var ent = ents[h.id];
    var c = coordOf(ent);
    if (!c) return;
    var label = h.label || (ent && ent.labels && ent.labels.zh && ent.labels.zh.value) || h.id;
    out.push({
      label: label,
      description: h.description || "",
      lat: c.lat,
      lng: c.lng,
      _start: String(label).indexOf(q) === 0 ? 0 : 1,
      _len: String(label).length
    });
  });

  /* 完全匹配 > 以输入开头 > 更短名称（「帝国大厦」优先于「伦敦帝国学院」） */
  out.sort(function (a, b) {
    var ae = a.label === q ? 0 : 1, be = b.label === q ? 0 : 1;
    if (ae !== be) return ae - be;
    if (a._start !== b._start) return a._start - b._start;
    return a._len - b._len;
  });
  return out.map(function (x) {
    return { label: x.label, description: x.description, lat: x.lat, lng: x.lng };
  });
}
