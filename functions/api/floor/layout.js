/**
 * POST /api/floor/layout
 *
 * 方案 §5「没图时用规则算点位」的可执行入口。
 * 输入：楼层轮廓 + 名字/铺位号清单
 * 输出：带归一化坐标、方位、置信度的点位（kind=derived，不做米级承诺）
 *
 * 请求：{ polygon:[[x,y],...], rooms:[{name, code}], floor: "3F" }
 * 返回：{ ok, shops, confidence, contract }
 */

import { layoutByPolygon, floorNormOf, normalizeUnit } from "../../_lib/floor-core.js";

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }
  });
}

export async function onRequestPost(context) {
  var body;
  try { body = await context.request.json(); } catch (e) { return json({ ok: false, error: "bad json" }, 400); }

  var rooms = Array.isArray(body && body.rooms) ? body.rooms : null;
  if (!rooms || !rooms.length) return json({ ok: false, error: "missing rooms[]" }, 400);
  if (rooms.length > 200) return json({ ok: false, error: "too many rooms (max 200)" }, 400);

  var floor = body.floor;
  var floorNorm = floorNormOf(floor);
  var floorN = floorNorm === null ? null : parseFloat(floorNorm);

  var result = layoutByPolygon(body.polygon || [], rooms, floorN);

  return json({
    ok: true,
    floor: { raw: String(floor || ""), floor_norm: floorNorm },
    shops: result.shops,
    confidence: result.confidence,
    contract: {
      coordinate: "normalized-0-1",
      joinKey: "unit_norm",
      kind: "derived",
      note: "点位为规则推断，仅用于方位参考；接图或拍牌后升级为 verified/photo"
    },
    count: result.shops.length,
    unitNormSample: result.shops.slice(0, 3).map(function (s) { return normalizeUnit(s.unit); })
  });
}
