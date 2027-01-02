#!/usr/bin/env node
"use strict";

// 只读制造用 HQPCBX。比较两路实际铜形，不能代替对同目录 Gerber 的面积验收。
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const path = require("node:path");

function digest(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function byParent(rows, field) {
  const index = new Map();
  for (const row of rows) {
    const id = row[field];
    if (!index.has(id)) index.set(id, []);
    index.get(id).push(row);
  }
  return index;
}

// 一条正式记录只能归属一个父对象。遍历后仍有子行，表示存在未纳入摘要的孤岛或断链。
function take(index, id) {
  const rows = index.get(id);
  index.delete(id);
  return rows;
}

// ORM 将省略的整数列还原为默认的 0。拒绝不完整数值以免哈希时变成 null。
function integer(value) {
  const n = Number(value || 0);
  assert.ok(Number.isSafeInteger(n), "铜形坐标或序号不是安全整数");
  return n;
}

// BASE 是闭环，服务可以选不同的起边。按循环次序取最小表示，不能逆转方向。
function closedDigest(edges) {
  const keys = edges.map(edge => JSON.stringify(edge));
  let first = 0;
  for (let i = 1; i < keys.length; i++) {
    for (let j = 0; j < keys.length; j++) {
      const a = keys[(i + j) % keys.length], b = keys[(first + j) % keys.length];
      if (a === b) continue;
      if (a < b) first = i;
      break;
    }
  }
  return digest(edges.slice(first).concat(edges.slice(0, first)));
}

// 条件铜环可能完全落在实心铜区里面，单看 XOR 或区轮廓无法发现连错层。
// 按正式对象树找到每个过孔的分层几何。对象 ID 超出 JS 安全整数，始终按字符串关联。
function inspectViaLayers(project) {
  const vias = project.rows("via");
  const nets = new Map(project.rows("constraint_net").map(r => [r.id, r.netname]));
  const stacks = new Set(vias.map(v => v.padstackdef_id));
  const nodes = project.rows("object_node");
  const parents = new Map(nodes.filter(n => stacks.has(n.object_id)).map(n => [n.id, n.object_id]));
  const owner = new Map();
  for (const n of nodes) {
    const id = parents.get(n.parent_node_id);
    if (id) owner.set(n.object_id, id);
  }
  const geometry = new Map();
  for (const row of project.rows("padstack_def")) {
    if (stacks.has(row.id)) geometry.set(row.id, { pads: [], drills: [] });
  }
  for (const pad of project.rows("pad_geometry")) {
    const stack = geometry.get(owner.get(pad.id));
    if (!stack || integer(pad.pad_use_type) !== 1) continue;
    stack.pads.push([integer(pad.layer_id), integer(pad.geometry_type),
      integer(pad.diameter_mm), integer(pad.width_mm), integer(pad.height_mm)]);
  }
  for (const drill of project.rows("drill_geometry")) {
    const stack = geometry.get(owner.get(drill.id));
    if (stack) stack.drills.push(integer(drill.diameter_mm));
  }
  for (const stack of geometry.values()) {
    stack.pads.sort((a, b) => a[0] - b[0]);
    stack.drills.sort((a, b) => a - b);
    assert.equal(new Set(stack.pads.map(p => p[0])).size, stack.pads.length, "过孔同层铜环重复");
  }
  let rings = 0;
  const connections = vias.map(v => {
    const s = geometry.get(v.padstackdef_id);
    assert.ok(s && s.drills.length, "过孔缺少正式焊盘栈或钻孔");
    const name = integer(v.net_id) ? nets.get(v.net_id) : null;
    assert.notEqual(name, undefined, "过孔指向不存在的网络");
    const first = integer(v.layer_from_id), last = integer(v.layer_to_id);
    assert.ok(s.pads.every(([layer]) => layer >= first && layer <= last), "铜环越过钻孔跨度");
    rings += s.pads.length;
    return digest([integer(v.x_mm), integer(v.y_mm), name, first, last, s.drills, s.pads]);
  });
  return { vias: vias.length, rings, viaLayersSha256: digest(connections.sort()) };
}

// 直导核验按源区分组，保留同层同网的重复岛。空区也参与比较。
function zoneGroup(layer, name, drop, islands) {
  return digest([layer, name || null, Number(drop), islands.slice().sort()]);
}

// 输入为扫描并完成 Y 翻转的板。旧描边填充已由导入器还原，此处不重铺也不改变边界。
function sourceGroups(board, { dbu, mapKicadLayer }) {
  const nets = new Map(board.nets.map(net => [net.id, net.name]));
  const layerId = name => mapKicadLayer(name, board.copperCount, board.copperLayerNames);
  const groups = [];
  for (const zone of board.zones) {
    if (zone.isKeepout || (!zone.fills.length && zone.outline.length < 3)) continue;
    const layers = new Map();
    for (const target of zone.layers) {
      const id = layerId(target);
      if (id !== undefined && id < board.copperCount) layers.set(id, []);
    }
    if (!layers.size) continue;
    const name = zone.netName || (zone.netId > 0 && nets.get(zone.netId));
    assert.ok(!zone.netId || name, "源铜区网号无法解析");
    for (const fill of zone.fills) {
      const id = layerId(fill.layer);
      if (id >= board.copperCount) continue;
      assert.ok(layers.has(id), "实际铜岛不属于源铜区的任何目标铜层");
      const points = fill.pts.slice();
      const last = points.at(-1);
      if (points.length && dbu(last.xMm) === dbu(points[0].xMm) && dbu(last.yMm) === dbu(points[0].yMm)) {
        if (last.isArc && !points[0].isArc) points[0] = last;
        points.pop();
      }
      assert.ok(points.length >= 3, "源填充岛不足三点");
      const edges = points.map((p, i) => {
        const q = points[(i + 1) % points.length];
        const xy = [dbu(p.xMm), dbu(p.yMm), dbu(q.xMm), dbu(q.yMm)];
        return q.isArc ? [2, ...xy, dbu(q.cxMm), dbu(q.cyMm), dbu(q.radiusMm), +!!q.clockwise]
          : [1, ...xy, 0, 0, 0, 0];
      });
      // 每个 filled_polygon 对应一个 region，其孔和热桥保留在有向边序列中。
      layers.get(id).push(digest([[1, digest(edges)]]));
    }
    for (const [layer, islands] of layers) {
      groups.push(zoneGroup(layer, name && name.trim(), !!zone.isTeardrop, islands));
    }
  }
  return groups.sort();
}

// 按字段名检查正式列和嵌套属性，普通文字、网络名或属性值即使同名也不是几何。
const snapshotFields = ["raw_geom_json", "fill_options_json", "fill_options", "raw_pin_obj", "raw_vx_item"];
function checkManufacturingRow(row, table) {
  const type = table === "pad_geometry" ? "焊盘" : table === "copper_pour" ? "铜区" : table;
  function check(obj, suffix) {
    for (const key of snapshotFields) {
      if (obj[key]) assert.fail(`制造${type}${suffix}含旁路字段 ${table}.${key}`);
    }
  }
  check(row, "");
  if (!row.properties_json) return;
  const pending = [JSON.parse(row.properties_json)];
  while (pending.length) {
    const obj = pending.pop();
    if (!obj || typeof obj !== "object") continue;
    check(obj, "属性");
    for (const value of Object.values(obj)) {
      if (value && typeof value === "object") pending.push(value);
    }
  }
}

function inspectCopper(project, expectedGroups) {
  const pours = project.rows("copper_pour");
  // 旧工程可能只在引脚上保留源对象，焊盘表和铜区表的检查无法覆盖它。
  // 走线、图形和自定义焊盘也能直接出铜。没有铜区时同样检查。
  for (const table of ["symbol_pin_def", "pad_geometry", "trace_segment", "area_figure",
    "graphic_path", "line_figure", "graphic_label"]) {
    for (const row of project.rows(table)) checkManufacturingRow(row, table);
  }
  // net_id 是本次导入分配的序号。独立打开两个数据库后只比较正式网络名。
  const nets = new Map(project.rows("constraint_net").map(row => [integer(row.id), row.netname]));
  const geometry = byParent(project.rows("copper_pour_geometry"), "pour_id");
  const regions = byParent(project.rows("copper_pour_region"), "geometry_id");
  const contourRows = project.rows("copper_pour_contour");
  // HQPCBX 按表头绑定列，缺省单元格也有键。V5 四列表仅以正式段表达闭合。
  const segmentOnly = contourRows.length > 0 && !Object.hasOwn(contourRows[0], "is_closed");
  const contours = byParent(contourRows, "region_id");
  const segments = byParent(project.rows("copper_pour_segment"), "contour_id");
  const result = { pours: pours.length, actual: 0, regions: 0, contours: 0, segments: 0 };
  const groups = [];
  const bases = [];
  const connections = [];
  const imported = [];
  let baseRegions = 0;
  let baseSegments = 0;
  const drops = [];

  function ring(contour, base) {
    checkManufacturingRow(contour, "copper_pour_contour");
    // 空 BLOB 在文本格式中的默认标记是反斜杠、b 和空格。
    assert.ok(!contour.ring_data || contour.ring_data === "\\b ", "发现轮廓快照");
    if (segmentOnly) {
      assert.deepEqual(Object.keys(contour).sort(), ["contour_type", "id", "region_id", "seq_no"],
        "铜区轮廓表结构不一致");
    } else {
      assert.equal(integer(contour.is_closed), 1, "铜区轮廓未闭合");
    }
    const edges = take(segments, contour.id);
    assert.ok(edges?.length, "铜区轮廓缺少正式段");
    edges.sort((a, b) => integer(a.seq_no) - integer(b.seq_no));
    if (base) {
      baseSegments += edges.length;
    } else {
      result.contours++;
      result.segments += edges.length;
    }
    const chain = edges.map((s, i) => {
      checkManufacturingRow(s, "copper_pour_segment");
      // 文本 HQPCBX 会将省略的可空列还原为表头中的 NULL 标记。
      assert.ok(!s.extra_json || s.extra_json === "NULL", "铜段含额外 JSON");
      if (i) assert.notEqual(integer(edges[i - 1].seq_no), integer(s.seq_no), "段序号重复");
      const next = edges[(i + 1) % edges.length];
      assert.equal(integer(s.x2), integer(next.x1), "轮廓端点 X 不连续");
      assert.equal(integer(s.y2), integer(next.y1), "轮廓端点 Y 不连续");
      const type = integer(s.segment_type);
      assert.ok(type === 1 || type === 2, "不支持的铜段类型");
      const coords = [s.x1, s.y1, s.x2, s.y2].map(integer);
      if (type === 1) {
        assert.ok(coords[0] !== coords[2] || coords[1] !== coords[3], "存在零长直线段");
      }
      // CPR1 仅用有符号扫角表示弧向，旧表以 clockwise 为准，与正式出图一致。
      let clockwise = integer(s.clockwise);
      if (type === 2 && !Object.hasOwn(s, "clockwise")) {
        const sweep = Number(s.sweep_angle_deg);
        assert.ok(Number.isFinite(sweep) && sweep !== 0, "铜区圆弧缺少有符号扫角");
        clockwise = Number(sweep < 0);
      }
      const arc = [s.cx, s.cy, s.radius].map(v => type === 1 && v === "NULL" ? 0 : integer(v));
      return [type, ...coords, ...arc, clockwise];
    });
    return [integer(contour.contour_type), base ? closedDigest(chain) : digest(chain)];
  }

  function regionHashes(islands, base) {
    return islands.map(island => {
      checkManufacturingRow(island, "copper_pour_region");
      const loops = take(contours, island.id);
      assert.ok(loops?.length, "铜区区域缺少轮廓");
      // 每个区域只承载一个外环及它的孔。两路同时把两岛拼进一个区域时，
      // 即使段集、层和网络完全相同，也不能通过几何一致性检查。
      let outers = 0;
      for (const loop of loops) {
        const role = integer(loop.contour_type);
        if (role === 1) outers++;
        else assert.equal(role, 2, "铜区轮廓角色无效");
      }
      assert.equal(outers, 1, "铜区每个区域必须恰有一个外环");
      return digest(loops.map(loop => ring(loop, base)).sort());
    }).sort();
  }

  for (const pour of pours) {
    checkManufacturingRow(pour, "copper_pour");
    const rows = take(geometry, pour.id) || [];
    for (const row of rows) checkManufacturingRow(row, "copper_pour_geometry");
    assert.ok(rows.every(g => g.geom_role === "BASE" || g.geom_role === "ACTUAL"), "铜区含未知几何角色");
    assert.equal(rows.filter(g => g.geom_role === "BASE").length, 1, "铜区应有一个 BASE");
    const actual = rows.filter(g => g.geom_role === "ACTUAL");
    assert.ok(actual.length <= 1, "同一铜区的岛未共用 ACTUAL");
    // 空铜区可能只有 BASE，或者保留空 ACTUAL。两者均不应在制造图上出铜。
    const islands = (actual.length && take(regions, actual[0].id)) || [];
    const hashes = regionHashes(islands, false);
    // 即使实际出铜相同，也要能发现 BASE 上丢失的岛或错配的填充。
    const base = rows.find(g => g.geom_role === "BASE");
    const parts = take(regions, base.id);
    assert.ok(parts?.length, "铜区缺少 BASE 区域");
    baseRegions += parts.length;
    const pair = [integer(pour.layer_id), regionHashes(parts, true), hashes];
    bases.push(digest(pair));
    const netId = integer(pour.net_id);
    const name = netId === 0 ? null : nets.get(netId);
    assert.ok(netId === 0 || (netId > 0 && name), "铜区指向不存在的网络");
    // 同层同网的两个区也必须保持各自的 BASE 和 ACTUAL 配对。空岛和无网区同样参与。
    connections.push(digest([name, pair, integer(pour.is_teardrop)]));
    if (expectedGroups) imported.push(zoneGroup(pair[0], name, integer(pour.is_teardrop), hashes));
    if (integer(pour.is_teardrop)) drops.push(pair);
    if (!islands.length) continue;
    result.actual++;
    result.regions += islands.length;
    // 保留分组、层和有向段顺序。记录 ID、岛顺序和铜区顺序允许不同。
    groups.push([integer(pour.layer_id), digest(hashes)]);
  }
  for (const [name, index] of Object.entries({ geometry, regions, contours, segments })) {
    assert.equal(index.size, 0, `铜区存在未归属的 ${name}`);
  }
  if (expectedGroups) {
    assert.deepEqual(imported.sort(), expectedGroups, "源区与正式 ACTUAL 的层、网络、泪滴或铜岛分组不一致");
    result.sourceGroupsSha256 = digest(imported);
  }
  return { ...result, sha256: digest(groups.sort()), baseRegions, baseSegments,
    baseActualSha256: digest(bases.sort()), netGeometrySha256: digest(connections.sort()),
    teardrops: drops.length,
    teardropSha256: digest(drops.map(digest).sort()) };
}

// 直导只读原板缓存。工程复验在独立临时目录重新生成源岛，不能回读任一路输出充当依据。
function sourceForAudit(src, file, options) {
  const { withZoneSource } = require(path.join(src, "refillZones"));
  const { loadKicadBoardFile } = require(path.join(src, "scan"));
  const { flipKicadBoardYToHq } = require(path.join(src, "flip"));
  return withZoneSource(path.resolve(file), options, input => {
    const board = loadKicadBoardFile(input);
    flipKicadBoardYToHq(board);
    return sourceGroups(board, require(path.join(src, "layers")));
  });
}

if (require.main === module) {
  const { positionals: files, values } = require("node:util").parseArgs({
    allowPositionals: true,
    options: {
      project: { type: "string" }, rules: { type: "string" },
      "plot-date": { type: "string" }, "refill-zones": { type: "boolean" },
      "silk-text": { type: "string" },
    },
  });
  const refill = values.project !== undefined || values["refill-zones"] ||
    values["plot-date"] !== undefined || values["silk-text"] !== undefined;
  if ((files.length !== 2 && files.length !== 3) ||
      (refill && files.length !== 3) || values.project === "" ||
      (values.rules !== undefined && (!refill || !values.rules))) {
    console.error("用法  node scripts/check-kicad-copper.js lite.hqpcbx v5.hqpcbx [原板.kicad_pcb [--refill-zones | --project 同提交工程 [--rules 规则]] [--plot-date YYYY-MM-DD] [--silk-text saved|redraw]]");
    process.exitCode = 2;
  } else {
    const lite = process.env.KICAD100_LITE_ROOT || path.resolve(__dirname, "../../PCB_V5/lite");
    const { loadProject } = require(path.resolve(lite, "dist/orm/index.js"));
    let expected;
    if (files.length === 3) {
      const src = path.resolve(lite, "dist/src/kicad");
      expected = sourceForAudit(src, files.pop(), refill ? {
        ...values, plotDate: values["plot-date"], silkText: values["silk-text"],
      } : undefined);
    }
    const [a, b] = files.map(file => {
      const project = loadProject(path.resolve(file));
      return { ...inspectCopper(project, expected), ...inspectViaLayers(project) };
    });
    console.log(JSON.stringify({ lite: a, v5: b }, null, 2));
    if (a.viaLayersSha256 !== b.viaLayersSha256 ||
        a.sha256 !== b.sha256 || a.baseActualSha256 !== b.baseActualSha256 ||
        a.teardropSha256 !== b.teardropSha256 || a.netGeometrySha256 !== b.netGeometrySha256)
      process.exitCode = 1;
  }
}

module.exports = { inspectCopper, inspectViaLayers, sourceGroups };
