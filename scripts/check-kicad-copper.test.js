"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { inspectCopper, inspectViaLayers, sourceGroups } = require("./check-kicad-copper");

test("同一位置的过孔仍按网络、跨度、钻径和实际分层铜环核对", () => {
  const stack = "9007199254740993";
  const data = {
    constraint_net: [{ id: "1", netname: "GND" }, { id: "2", netname: "VCC" }],
    via: [{ padstackdef_id: stack, x_mm: 32, y_mm: -1, net_id: "1", layer_to_id: 3 }],
    padstack_def: [{ id: stack }],
    object_node: [{ id: "a", object_id: stack }, { id: "b", parent_node_id: "a", object_id: "d" },
      { id: "c", parent_node_id: "a", object_id: "p" }],
    drill_geometry: [{ id: "d", diameter_mm: 300000 }],
    pad_geometry: [{ id: "p", pad_use_type: 1, layer_id: 1, geometry_type: 2, diameter_mm: 600000 }],
  };
  const inspect = () => inspectViaLayers({ rows: key => data[key] }).viaLayersSha256;
  const before = inspect();
  data.object_node.reverse();
  assert.equal(inspect(), before);
  for (const [row, key, change] of [[data.via[0], "net_id", "2"], [data.via[0], "layer_to_id", 2],
    [data.drill_geometry[0], "diameter_mm", 300001], [data.pad_geometry[0], "layer_id", 2],
    [data.pad_geometry[0], "diameter_mm", 600001]]) {
    const value = row[key];
    row[key] = change;
    assert.notEqual(inspect(), before);
    row[key] = value;
  }
  data.pad_geometry[0].layer_id = 4;
  assert.throws(inspect, /越过/);
  data.pad_geometry.length = 0;
  data.drill_geometry.length = 0;
  assert.throws(inspect, /钻孔/);
});

function fixture() {
  const tables = {
    trace_segment: [], area_figure: [], graphic_path: [], line_figure: [], graphic_label: [],
    pad_geometry: [{ id: "pad" }], symbol_pin_def: [],
    constraint_net: [{ id: "15", netname: "GND" }, { id: "16", netname: "3V3" }],
    copper_pour: [{ id: "p", layer_id: "0" }],
    copper_pour_geometry: [
      { id: "b", pour_id: "p", geom_role: "BASE" },
      { id: "a", pour_id: "p", geom_role: "ACTUAL" },
    ],
    copper_pour_region: [],
    copper_pour_contour: [],
    copper_pour_segment: [],
  };
  for (const x of [0, 10]) {
    const id = String(x);
    tables.copper_pour_region.push({ id, geometry_id: "a" });
    tables.copper_pour_contour.push({ id, region_id: id, is_closed: "1", contour_type: "1" });
    const points = [[x, 0], [x + 1, 0], [x + 1, 2], [x, 2]];
    points.forEach(([x1, y1], i) => {
      const [x2, y2] = points[(i + 1) % points.length];
      tables.copper_pour_segment.push({ contour_id: id, seq_no: i, segment_type: 1, x1, y1, x2, y2 });
    });
  }
  tables.copper_pour_region.push({ id: "part", geometry_id: "b" });
  tables.copper_pour_contour.push({ id: "outline", region_id: "part", is_closed: 1, contour_type: 1 });
  const edges = tables.copper_pour_segment.slice(0, 4).map(s => ({ ...s, contour_id: "outline" }));
  tables.copper_pour_segment.push(...edges);
  return { ...tables, rows: key => tables[key] };
}

test("直线铜段允许 HQPCBX 的 NULL 缺省标记，仍拒绝额外 JSON 和圆弧缺失的圆心", () => {
  const p = fixture();
  const before = inspectCopper(p);
  const edge = p.copper_pour_segment[0];
  Object.assign(edge, { cx: "NULL", cy: "NULL", radius: "NULL", sweep_angle_deg: "NULL", extra_json: "NULL" });
  assert.deepEqual(inspectCopper(p), before);
  edge.extra_json = "{}";
  assert.throws(() => inspectCopper(p), /铜段含额外 JSON/);
  Object.assign(edge, { segment_type: 2, sweep_angle_deg: "90", extra_json: "NULL", radius: "1" });
  assert.throws(() => inspectCopper(p), /安全整数/);
});

test("铜区属性不能夹带源几何或填充选项", () => {
  const p = fixture();
  for (const key of ["raw_geom_json", "fill_options_json", "fill_options"]) {
    p.copper_pour[0].properties_json = JSON.stringify({ version: 1, [key]: "{}" });
    assert.throws(() => inspectCopper(p), /铜区属性含旁路字段/);
  }
});

test("逐层检查铜区、引脚和文字中的嵌套对象，普通文字不作为字段名", () => {
  for (const table of ["copper_pour", "symbol_pin_def", "graphic_label"]) {
    const p = fixture();
    if (!p[table].length) p[table].push({});
    const row = p[table][0];
    row.properties_json = JSON.stringify({ layers: [{ text: "raw_geom_json" }] });
    inspectCopper(p);
    for (const key of ["raw_geom_json", "fill_options_json", "fill_options", "raw_pin_obj", "raw_vx_item"]) {
      row.properties_json = JSON.stringify({ layers: [{ nested: { [key]: { data: [] } } }] });
      assert.throws(() => inspectCopper(p), /属性含旁路字段/);
    }
  }
});

test("原板直导按区核验两个岛，能查出两路都漏掉或合并的岛", () => {
  const p = fixture();
  p.copper_pour[0].net_id = "15";
  const fill = x => ({
    layer: "F.Cu",
    pts: [[x, 0], [x + 1, 0], [x + 1, 2], [x, 2], [x, 0]].map(([xMm,yMm]) => ({xMm,yMm})),
  });
  const zone = { layers: ["F.Cu"], netId: 7, fills: [fill(10), fill(0)] };
  const expected = zones => sourceGroups({ nets: [{ id: 7, name: "GND" }], copperCount: 2, zones },
    { dbu: x => x, mapKicadLayer: name => ["F.Cu","B.Cu"].indexOf(name) });
  const check = zones => inspectCopper(p, expected(zones));
  assert.ok(check([zone]).sourceGroupsSha256);
  assert.throws(() => check([{ ...zone, fills: [fill(10)] }]), /铜岛分组/);
  assert.throws(() => check(zone.fills.map(f => ({ ...zone, fills: [f] }))), /铜岛分组/);
  assert.throws(() => check([{ ...zone, netName: "3V3" }]), /铜岛分组/);
  assert.throws(() => check([{ ...zone, isTeardrop: true }]), /铜岛分组/);
  zone.fills[0].pts[1].xMm++;
  assert.throws(() => check([zone]), /铜岛分组/);
  zone.fills[0].layer = "B.Cu";
  assert.throws(() => check([zone]), /目标铜层/);
});

test("两路网络序号可不同，但铜区和填充岛必须属于同名网络", () => {
  const p = fixture();
  const pour = p.copper_pour[0];
  const unconnected = inspectCopper(p);
  pour.net_id = "15";
  const gnd = inspectCopper(p);
  assert.notEqual(gnd.netGeometrySha256, unconnected.netGeometrySha256);
  p.constraint_net[0].id = pour.net_id = "97";
  assert.deepEqual(inspectCopper(p), gnd);
  pour.net_id = "16";
  const power = inspectCopper(p);
  assert.equal(power.baseActualSha256, gnd.baseActualSha256);
  assert.notEqual(power.netGeometrySha256, gnd.netGeometrySha256);
  pour.net_id = "15";
  assert.throws(() => inspectCopper(p), /不存在的网络/);
});

test("岛和行可重排，层、孔和分组不能丢失", () => {
  const p = fixture();
  const before = inspectCopper(p);
  p.copper_pour_region.reverse();
  p.copper_pour_segment.reverse();
  assert.deepEqual(inspectCopper(p), before);
  p.copper_pour[0].layer_id = "1";
  assert.notEqual(inspectCopper(p).sha256, before.sha256);
  p.copper_pour[0].layer_id = "0";
  p.copper_pour_contour[0].contour_type = "2";
  assert.throws(() => inspectCopper(p), /恰有一个外环/);
  p.copper_pour_contour[0].contour_type = "1";
  // 扩大整数坐标以容纳一个独立的顺时针孔，合法加孔也必须改变摘要。
  for (const edge of p.copper_pour_segment) {
    for (const key of ["x1", "y1", "x2", "y2"]) edge[key] *= 10;
  }
  const solid = inspectCopper(p);
  p.copper_pour_contour.push({ id: "hole", region_id: "0", is_closed: "1", contour_type: "2" });
  const points = [[2, 2], [2, 8], [8, 8], [8, 2]];
  points.forEach(([x1, y1], i) => {
    const [x2, y2] = points[(i + 1) % points.length];
    p.copper_pour_segment.push({ contour_id: "hole", seq_no: i, segment_type: 1, x1, y1, x2, y2 });
  });
  assert.notEqual(inspectCopper(p).sha256, solid.sha256);
  p.copper_pour_geometry.push({ id: "a2", pour_id: "p", geom_role: "ACTUAL" });
  assert.throws(() => inspectCopper(p), /共用 ACTUAL/);
});

test("正式焊盘及铜区完整时也拒绝引脚保留的源对象", () => {
  const p = fixture();
  p.symbol_pin_def.push({ raw_pin_obj: "" });
  inspectCopper(p);
  p.symbol_pin_def[0].raw_pin_obj = "{}";
  assert.throws(() => inspectCopper(p), /symbol_pin_def\.raw_pin_obj/);
});

test("没有铜区时也拒绝焊盘几何旁路字段", () => {
  for (const key of ["raw_geom_json", "fill_options_json", "raw_vx_item"]) {
    const p = fixture();
    p.copper_pour.length = 0;
    p.pad_geometry[0][key] = "{}";
    assert.throws(() => inspectCopper(p), /焊盘含旁路字段/);
  }
});

test("走线及图形也不能借助几何或填充选项快照出铜", () => {
  for (const table of ["trace_segment", "area_figure", "graphic_path", "line_figure", "graphic_label"]) {
    for (const key of ["raw_geom_json", "fill_options_json", "raw_vx_item"]) {
      const p = fixture();
      p[table].push({ [key]: "{}" });
      assert.throws(() => inspectCopper(p), new RegExp(table + "含旁路字段"));
    }
  }
});

test("遗漏父对象的岛、孔、段不能从两路摘要中同时消失", () => {
  for (const [table, parent] of [["geometry", "pour_id"], ["region", "geometry_id"],
    ["contour", "region_id"], ["segment", "contour_id"]]) {
    const p = fixture();
    p["copper_pour_" + table].push({ [parent]: "orphan" });
    assert.throws(() => inspectCopper(p), /未归属/);
  }
  const p = fixture();
  p.copper_pour_geometry[1].geom_role = "other";
  assert.throws(() => inspectCopper(p), /未知几何角色/);
});

test("BASE 与 ACTUAL 的几何、岛、轮廓和段均不得附带填充规则或源几何", () => {
  for (const table of ["copper_pour_geometry", "copper_pour_region",
    "copper_pour_contour", "copper_pour_segment"]) {
    for (const key of ["raw_geom_json", "fill_options_json"]) {
      const p = fixture();
      for (const row of [p[table][0], p[table].at(-1)]) {
        row[key] = "{}";
        assert.throws(() => inspectCopper(p), /旁路字段/);
        delete row[key];
        row.properties_json = JSON.stringify({ nested: [{ [key]: "{}" }] });
        assert.throws(() => inspectCopper(p), /属性含旁路字段/);
        delete row.properties_json;
      }
    }
  }
});

test("同一铜区可以有多岛，每岛必须有一个外环，内孔不能独立冒充铜岛", () => {
  const p = fixture();
  assert.equal(inspectCopper(p).regions, 2);
  const loop = p.copper_pour_contour[1];
  loop.contour_type = 2;
  assert.throws(() => inspectCopper(p), /恰有一个外环/);
  loop.contour_type = 3;
  assert.throws(() => inspectCopper(p), /轮廓角色无效/);
  loop.contour_type = 1;
  loop.region_id = p.copper_pour_region[0].id;
  p.copper_pour_region.splice(1, 1);
  assert.throws(() => inspectCopper(p), /恰有一个外环/);
});

test("拒绝铜区旁路数据、断边和零长边", () => {
  for (const key of ["raw_geom_json", "fill_options_json", "fill_options", "raw_pin_obj", "raw_vx_item"]) {
    const p = fixture();
    p.copper_pour[0][key] = "{}";
    assert.throws(() => inspectCopper(p), /旁路/);
  }
  const p = fixture();
  const segments = p.copper_pour_segment;
  segments[0].x2 = 0;
  assert.throws(() => inspectCopper(p), /不连续/);
  segments[1].x1 = 0;
  assert.throws(() => inspectCopper(p), /零长/);
});

test("四列铜区轮廓按正式段闭合，保留旧表显式闭合检查", () => {
  const p = fixture();
  const before = inspectCopper(p);
  p.copper_pour_contour[0].is_closed = "0";
  assert.throws(() => inspectCopper(p), /未闭合/);
  for (const row of p.copper_pour_contour) {
    delete row.is_closed;
    row.seq_no = "0";
  }
  assert.deepEqual(inspectCopper(p), before);
  const last = p.copper_pour_contour.at(-1);
  last.is_closed = "0";
  assert.throws(() => inspectCopper(p), /表结构/);
  delete last.is_closed;
  const first = p.copper_pour_segment[0];
  first.x1 = Number(first.x1) - 1;
  assert.throws(() => inspectCopper(p), /不连续/);
});

test("铜弧按正式表弧向比较，CPR1 负扫角等价于旧表顺时针", () => {
  const p = fixture();
  const arc = p.copper_pour_segment[0];
  Object.assign(arc, { segment_type: 2, clockwise: "1", cx: 0, cy: 1, radius: 1 });
  const before = inspectCopper(p);
  delete arc.clockwise;
  arc.sweep_angle_deg = "-90";
  assert.deepEqual(inspectCopper(p), before);
  arc.sweep_angle_deg = "90";
  assert.notEqual(inspectCopper(p).sha256, before.sha256);
  delete arc.sweep_angle_deg;
  assert.throws(() => inspectCopper(p), /有符号扫角/);
});

test("普通铜区也要检测 BASE 丢岛，不能只看 ACTUAL", () => {
  const p = fixture();
  const before = inspectCopper(p);
  p.copper_pour_region.push({ id: "other", geometry_id: "b" });
  p.copper_pour_contour.push({ id: "extra", region_id: "other", is_closed: 1, contour_type: 1 });
  p.copper_pour_segment.push(...p.copper_pour_segment.slice(4, 8).map(s => ({ ...s, contour_id: "extra" })));
  const after = inspectCopper(p);
  assert.equal(after.sha256, before.sha256);
  assert.equal(after.baseRegions, 2);
  assert.equal(after.baseSegments, 8);
  assert.notEqual(after.baseActualSha256, before.baseActualSha256);
  p.copper_pour_region.splice(2);
  assert.throws(() => inspectCopper(p), /缺少 BASE/);
});

test("泪滴独立核验 BASE，多岛不改变 ACTUAL，起边可旋转但 1 nm 不能忽略", () => {
  const p = fixture();
  p.copper_pour[0].is_teardrop = "1";
  const edges = p.copper_pour_segment.filter(s => s.contour_id === "outline");
  const first = inspectCopper(p);
  assert.equal(first.teardrops, 1);
  assert.equal(first.segments, 8);
  edges.forEach(e => e.seq_no = (e.seq_no + 1) % 4);
  assert.deepEqual(inspectCopper(p), first);
  edges[0].x2 = edges[1].x1 = 2;
  assert.equal(inspectCopper(p).sha256, first.sha256);
  assert.notEqual(inspectCopper(p).teardropSha256, first.teardropSha256);
  p.copper_pour_region.splice(0, 2);
  p.copper_pour_contour.splice(0, 2);
  p.copper_pour_segment.splice(0, 8);
  assert.equal(inspectCopper(p).actual, 0);
  assert.equal(inspectCopper(p).teardrops, 1);
  p.copper_pour[0].is_teardrop = "0";
  assert.equal(inspectCopper(p).teardrops, 0);
});
