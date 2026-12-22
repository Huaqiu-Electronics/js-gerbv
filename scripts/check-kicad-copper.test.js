"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { inspectCopper, inspectViaLayers } = require("./check-kicad-copper");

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
    pad_geometry: [{ id: "pad" }],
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
  assert.notEqual(inspectCopper(p).sha256, before.sha256);
  p.copper_pour_contour[0].contour_type = "1";
  p.copper_pour_geometry.push({ id: "a2", pour_id: "p", geom_role: "ACTUAL" });
  assert.throws(() => inspectCopper(p), /共用 ACTUAL/);
});

test("没有铜区时也拒绝焊盘几何旁路字段", () => {
  for (const key of ["raw_geom_json", "fill_options_json"]) {
    const p = fixture();
    p.copper_pour.length = 0;
    p.pad_geometry[0][key] = "{}";
    assert.throws(() => inspectCopper(p), /焊盘含旁路字段/);
  }
});

test("拒绝铜区旁路数据、断边和零长边", () => {
  for (const key of ["raw_geom_json", "fill_options_json"]) {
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
  assert.equal(inspectCopper(p).actual, 0);
  assert.equal(inspectCopper(p).teardrops, 1);
  p.copper_pour[0].is_teardrop = "0";
  assert.equal(inspectCopper(p).teardrops, 0);
});
