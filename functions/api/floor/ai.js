/**
 * POST /api/floor/ai
 * 按需「AI 推测」某栋楼的楼层店铺分布。
 *
 * 定位：只作为最低可信度的一层补充（kind=ai），必须由前端明确标注「未核实」。
 * 不写入数据库、不与实测/地图点位混用。
 *
 * 请求：{ name, floors? }
 * 返回：{ ok, floors:[{ level, shops:[{ name, anchor }] }], model, disclaimer }
 */

var ENDPOINT = "https://tokenhub.tencentmaas.com/v1/chat/completions";
var MODELS = "https://tokenhub.tencentmaas.com/v1/models";

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

function pickModel(list) {
  var ids = (list || []).map(function (m) { return m.id; });
  /* 已验证可用的对话模型优先；避免选到 3D/图像/嵌入类服务 */
  var prefer = ["deepseek-v4-pro-0813", "deepseek-v4-pro", "kimi-k3", "glm-5.3", "hy4", "minimax-m4", "step-5"];
  for (var i = 0; i < prefer.length; i++) {
    if (ids.indexOf(prefer[i]) >= 0) return prefer[i];
  }
  for (var j = 0; j < ids.length; j++) {
    var id = String(ids[j]).toLowerCase();
    if (/3d|image|embed|rerank|tts|asr|video|polygen|texture/.test(id)) continue;
    if (/kimi|deepseek|glm|hy4|minimax|step|qwen|hunyuan/.test(id)) return ids[j];
  }
  return ids[0] || "";
}

function extractJson(text) {
  if (!text) return null;
  var start = text.indexOf("{");
  var end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch (e) { return null; }
}

export async function onRequestPost(context) {
  var key = context.env && context.env.TOKENHUB_API_KEY;
  if (!key) return json({ ok: false, error: "AI 未配置（缺少 TOKENHUB_API_KEY）" }, 503);

  var body;
  try { body = await context.request.json(); } catch (e) { return json({ ok: false, error: "bad json" }, 400); }
  var name = String((body && body.name) || "").trim();
  if (!name) return json({ ok: false, error: "missing name" }, 400);

  var ids = [];
  try {
    var mr = await fetch(MODELS, { headers: { "Authorization": "Bearer " + key } });
    if (mr.ok) {
      var mj = await mr.json();
      ids = ((mj && mj.data) || []).map(function (m) { return m.id; });
    }
  } catch (e) { /* 用默认模型名兜底 */ }

  var primary = pickModel(ids);
  var candidates = [];
  [primary, "deepseek-v4-pro-0813", "deepseek-v4-pro", "kimi-k3", "glm-5.3", "hy4"].forEach(function (m) {
    if (m && candidates.indexOf(m) < 0) candidates.push(m);
  });

  var prompt =
    "你是建筑楼层信息整理助手。请仅依据你**确知的公开信息**回答，不要编造品牌。\n" +
    "建筑名称：" + name + "\n" +
    "任务：列出该建筑的主要楼层（如 B1、1F、3F）以及各层你确信存在的店铺/设施名称。\n" +
    "若不确定该建筑的具体楼层分布，返回 {\"floors\":[]}，不要猜测。\n" +
    "每层最多 8 个，anchor 只能是 东/南/西/北/中 之一。\n" +
    "只输出 JSON，格式：{\"floors\":[{\"level\":3,\"shops\":[{\"name\":\"星巴克\",\"anchor\":\"东\"}]}]}";

  var lastErr = "";
  for (var ci = 0; ci < candidates.length; ci++) {
    var model = candidates[ci];
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, 20000);
    try {
      var resp = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Authorization": "Bearer " + key },
        signal: ctrl.signal,
        body: JSON.stringify({
          model: model,
          messages: [{ role: "user", content: prompt }],
          temperature: 0.1,
          max_tokens: 900
        })
      });
      if (!resp.ok) {
        var t = await resp.text();
        lastErr = "HTTP " + resp.status + ": " + t.slice(0, 140);
        /* 额度/鉴权类错误换模型也没用，直接结束 */
        if (resp.status === 401 || resp.status === 402 || resp.status === 403) break;
        continue;
      }
      var j = await resp.json();
      var text = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
      var parsed = extractJson(text);
      var floors = (parsed && parsed.floors) || [];

      floors = floors.filter(function (f) {
        return f && typeof f.level !== "undefined" && Array.isArray(f.shops);
      }).map(function (f) {
        return {
          level: parseInt(f.level, 10),
          shops: f.shops.filter(function (s) { return s && s.name; }).slice(0, 8).map(function (s) {
            var a = String(s.anchor || "中");
            if (["东", "南", "西", "北", "中"].indexOf(a) < 0) a = "中";
            return { name: String(s.name).slice(0, 24), anchor: a };
          })
        };
      });

      return json({
        ok: true,
        kind: "ai",
        building: name,
        floors: floors,
        model: model,
        disclaimer: "AI 推测，未经核实；仅用于提示可能的位置，请以现场索引牌为准。"
      });
    } catch (e) {
      lastErr = e.message || String(e);
    } finally {
      clearTimeout(timer);
    }
  }
  return json({ ok: false, error: "AI 请求失败：" + lastErr }, 502);
}
