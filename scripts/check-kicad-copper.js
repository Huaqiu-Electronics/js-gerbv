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

function inspectCopper(project) {
  const pours = project.rows("copper_pour");
  // 没有铜区的板也可能含自定义焊盘，逐层检查正式焊盘几何。
  for (const pad of project.rows("pad_geometry")) {
    assert.ok(!pad.raw_geom_json && !pad.fill_options_json, "制造焊盘含旁路字段");
  }
  // net_id 是本次导入分配的序号。独立打开两个数据库后只比较正式网络名。
  const nets = new Map(project.rows("constraint_net").map(row => [integer(row.id), row.netname]));
  const geometry = byParent(project.rows("copper_pour_geometry"), "pour_id");
  const regions = byParent(project.rows("copper_pour_region"), "geometry_id");
  const contours = byParent(project.rows("copper_pour_contour"), "region_id");
  const segments = byParent(project.rows("copper_pour_segment"), "contour_id");
  const result = { pours: pours.length, actual: 0, regions: 0, contours: 0, segments: 0 };
  const groups = [];
  const bases = [];
  const connections = [];
  let baseRegions = 0;
  let baseSegments = 0;
  const drops = [];

  function ring(contour, base) {
    // 空 BLOB 在文本格式中的默认标记是反斜杠、b 和空格。
    assert.ok(!contour.ring_data || contour.ring_data === "\\b ", "发现轮廓快照");
    assert.equal(integer(contour.is_closed), 1, "铜区轮廓未闭合");
    const edges = segments.get(contour.id);
    assert.ok(edges?.length, "铜区轮廓缺少正式段");
    edges.sort((a, b) => integer(a.seq_no) - integer(b.seq_no));
    if (base) {
      baseSegments += edges.length;
    } else {
      result.contours++;
      result.segments += edges.length;
    }
    const chain = edges.map((s, i) => {
      assert.ok(!s.extra_json, "铜段含额外 JSON");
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
      return [type, ...coords, ...[s.cx, s.cy, s.radius, s.clockwise].map(integer)];
    });
    return [integer(contour.contour_type), base ? closedDigest(chain) : digest(chain)];
  }

  function regionHashes(islands, base) {
    return islands.map(island => {
      const loops = contours.get(island.id);
      assert.ok(loops?.length, "铜区区域缺少轮廓");
      return digest(loops.map(loop => ring(loop, base)).sort());
    }).sort();
  }

  for (const pour of pours) {
    assert.ok(!pour.raw_geom_json && !pour.fill_options_json, "制造铜区含旁路字段");
    const rows = geometry.get(pour.id) || [];
    assert.equal(rows.filter(g => g.geom_role === "BASE").length, 1, "铜区应有一个 BASE");
    const actual = rows.filter(g => g.geom_role === "ACTUAL");
    assert.ok(actual.length <= 1, "同一铜区的岛未共用 ACTUAL");
    // 空铜区可能只有 BASE，或者保留空 ACTUAL。两者均不应在制造图上出铜。
    const islands = (actual.length && regions.get(actual[0].id)) || [];
    const hashes = regionHashes(islands, false);
    // 即使实际出铜相同，也要能发现 BASE 上丢失的岛或错配的填充。
    const base = rows.find(g => g.geom_role === "BASE");
    const parts = regions.get(base.id);
    assert.ok(parts?.length, "铜区缺少 BASE 区域");
    baseRegions += parts.length;
    const pair = [integer(pour.layer_id), regionHashes(parts, true), hashes];
    bases.push(digest(pair));
    const netId = integer(pour.net_id);
    const name = netId === 0 ? null : nets.get(netId);
    assert.ok(netId === 0 || (netId > 0 && name), "铜区指向不存在的网络");
    // 同层同网的两个区也必须保持各自的 BASE 和 ACTUAL 配对。空岛和无网区同样参与。
    connections.push(digest([name, pair, integer(pour.is_teardrop)]));
    if (integer(pour.is_teardrop)) drops.push(pair);
    if (!islands.length) continue;
    result.actual++;
    result.regions += islands.length;
    // 保留分组、层和有向段顺序。记录 ID、岛顺序和铜区顺序允许不同。
    groups.push([integer(pour.layer_id), digest(hashes)]);
  }
  return { ...result, sha256: digest(groups.sort()), baseRegions, baseSegments,
    baseActualSha256: digest(bases.sort()), netGeometrySha256: digest(connections.sort()),
    teardrops: drops.length,
    teardropSha256: digest(drops.map(digest).sort()) };
}

if (require.main === module) {
  const files = process.argv.slice(2);
  if (files.length !== 2) {
    console.error("用法  node scripts/check-kicad-copper.js lite.hqpcbx v5.hqpcbx");
    process.exitCode = 2;
  } else {
    const lite = process.env.KICAD100_LITE_ROOT || path.resolve(__dirname, "../../PCB_V5/lite");
    const { loadProject } = require(path.resolve(lite, "dist/orm/index.js"));
    const [a, b] = files.map(file => {
      const project = loadProject(path.resolve(file));
      return { ...inspectCopper(project), ...inspectViaLayers(project) };
    });
    console.log(JSON.stringify({ lite: a, v5: b }, null, 2));
    if (a.viaLayersSha256 !== b.viaLayersSha256 ||
        a.sha256 !== b.sha256 || a.baseActualSha256 !== b.baseActualSha256 ||
        a.teardropSha256 !== b.teardropSha256 || a.netGeometrySha256 !== b.netGeometrySha256)
      process.exitCode = 1;
  }
}

module.exports = { inspectCopper, inspectViaLayers };
