"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { inspectCopper, inspectViaLayers } = require("./check-kicad-copper.js");

test("旧板省略钻径时采用所属类，显式值、微孔和默认类彼此独立", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI,
}, t => {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { convertKicadForGerber } = require(path.join(dist, "src/kicad/convert"));
  const { loadProject } = require(path.join(dist, "orm"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-drill-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kicadPath = path.join(dir, "drill.kicad_pcb");
  fs.writeFileSync(kicadPath, `(kicad_pcb (version 20171130) (host pcbnew "5.1")
    (layers (0 F.Cu signal) (31 B.Cu signal))
    (setup (via_min_drill 0.2) (via_drill 0.35) (uvia_drill 0.1))
    (net 0 "") (net 1 GND) (net 2 DATA)
    (net_class "Fast" "" (via_drill 0.25) (uvia_drill 0.125) (add_net "DATA"))
    (net_class Default "" (via_drill 0.4) (uvia_drill 0.12))
    (via (at 1 1) (size 0.8) (layers F.Cu B.Cu) (net 1))
    (via (at 2 1) (size 0.8) (layers F.Cu B.Cu) (net 2))
    (via (at 3 1) (size 0.8) (drill 0.33) (layers F.Cu B.Cu) (net 2))
    (via micro (at 4 1) (size 0.5) (layers F.Cu B.Cu) (net 2)))`);
  const results = ["lite", "v5"].map(route => {
    const hqpcbxPath = path.join(dir, route + ".hqpcbx");
    if (route === "lite") convertKicadForGerber({ kicadPath, hqpcbxPath });
    else execFileSync(process.env.HQPCB_CLI, ["convert", kicadPath, hqpcbxPath], { timeout: 60000 });
    const p = loadProject(hqpcbxPath);
    const nodes = p.rows("object_node");
    const ids = new Map(nodes.map(n => [n.id, n.object_id]));
    const owners = new Map(nodes.map(n => [n.object_id, ids.get(n.parent_node_id)]));
    const holes = new Map(p.rows("drill_geometry").map(d => [owners.get(d.id), +d.diameter_mm]));
    const vias = p.rows("via").slice().sort((a, b) => +a.x_mm - b.x_mm);
    assert.deepEqual(vias.map(v => holes.get(v.padstackdef_id)), [400000, 250000, 330000, 125000], route);
    return inspectViaLayers(p);
  });
  assert.deepEqual(results[0], results[1]);
});

test("仅按板上网络身份关联路径和过孔，接触点相同不能合并不同网络", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI,
}, t => {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { convertKicadForGerber } = require(path.join(dist, "src/kicad/convert"));
  const { loadProject } = require(path.join(dist, "orm"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-net-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kicadPath = path.join(dir, "nets.kicad_pcb");
  // KiCad 10 没有板级编号表。最后一个焊盘的网络与两条走线均无关。
  const results = [];
  for (const named of [true, false]) {
    const refs = named ? ['"A"', '"B"'] : ["8", "17"];
    fs.writeFileSync(kicadPath, `(kicad_pcb (version ${named ? 20260206 : 20241229}) (generator "pcbnew")
      (layers (0 "F.Cu" signal) (2 "B.Cu" signal)) (setup)
      ${named ? "" : '(net 0 "") (net 8 "A") (net 17 "B") (net 20 "C")'}
      (footprint "Test" (layer "F.Cu") (at 8 8)
        (pad "1" smd circle (at 0 0) (size 1 1) (layers "F.Cu") (net ${named ? '"C"' : '20 "C"'})))
      (segment (start 1 2) (end 2 2) (width 0.2) (layer "F.Cu") (net ${refs[0]}))
      (segment (start 2 2) (end 3 2) (width 0.2) (layer "F.Cu") (net ${refs[1]}))
      (via (at 1 2) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net ${refs[0]}))
      (via (at 3 2) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu") (net ${refs[1]}))
      (via (at 5 2) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu")))`);
    for (const route of ["lite", "v5"]) {
      const hqpcbxPath = path.join(dir, route + named + ".hqpcbx");
      if (route === "lite") convertKicadForGerber({ kicadPath, hqpcbxPath });
      else execFileSync(process.env.HQPCB_CLI, ["convert", kicadPath, hqpcbxPath], { timeout: 60000 });
      const p = loadProject(hqpcbxPath);
      const names = new Map(p.rows("constraint_net").map(n => [n.id, n.netname]));
      const nets = (table, col) => p.rows(table).slice().sort((a, b) => +a[col] - b[col])
        .map(row => Number(row.net_id) ? names.get(row.net_id) : null);
      assert.deepEqual(nets("trace_path", "x1_mm"), ["A", "B"], route);
      assert.deepEqual(nets("via", "x_mm"), ["A", "B", null], route);
      assert.ok(p.rows("trace_segment").every(s => !s.raw_geom_json && !s.fill_options_json));
      results.push(inspectViaLayers(p));
    }
  }
  for (const r of results) assert.deepEqual(r, results[0]);
});

test("KiCad 自定义焊盘的旧式零线宽圆与显式实心圆使用相同端点", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI
    ? "set KICAD100_LITE_ROOT and HQPCB_CLI to test both importers" : false,
}, t => {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { convertKicadForGerber } = require(path.join(dist, "src/kicad/convert"));
  const { loadProject } = require(path.join(dist, "orm"));
  const { projectToGerberFiles } = require(path.join(dist, "src/export/toGerbv"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "legacy-pad-circle-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  function mask(mode, fill) {
    const kicadPath = path.join(dir, "circle.kicad_pcb");
    const hqpcbxPath = path.join(dir, mode + (fill ? "-solid" : "-legacy") + ".hqpcbx");
    fs.writeFileSync(kicadPath, `(kicad_pcb (version 20171130) (host pcbnew "5.1")
      (layers (0 F.Cu signal) (31 B.Cu signal) (39 F.Mask user))
      (setup (pad_to_mask_clearance 0) (solder_mask_min_width 0.25)) (net 0 "")
      (module Test (layer F.Cu) (at 10 20)
        (pad 1 smd custom (at 0 0) (size 1 0.5) (layers F.Cu F.Mask)
          (options (clearance outline) (anchor rect))
          (primitives (gr_circle (center 0 0.25) (end 0.5 0.25) (width 0) ${fill})
            (gr_circle (center 0 -0.25) (end 0.5 -0.25) (width 0) ${fill})
            (gr_poly (pts (xy 0 -0.75) (xy 0.5 -0.75) (xy 0.5 0.75) (xy 0 0.75)) (width 0))))))`);
    if (mode === "lite") convertKicadForGerber({ kicadPath, hqpcbxPath });
    else execFileSync(process.env.HQPCB_CLI, ["convert", kicadPath, hqpcbxPath], { timeout: 60000 });
    const project = loadProject(hqpcbxPath);
    inspectCopper(project);
    const file = projectToGerberFiles(project).files.find(f => f.name === "Soldermask_Top.GBR");
    const points = file.data.toString().match(/X-?\d+Y-?\d+D0[12]\*/g);
    assert.ok(points?.length > 4);
    return points;
  }
  const solid = mask("lite", "(fill yes)");
  assert.deepEqual(mask("lite", ""), solid);
  assert.deepEqual(mask("v5", "(fill yes)"), solid);
  assert.deepEqual(mask("v5", ""), solid);
});

// 同一铜区两层的岛交错存放。顶层首岛沿往返边围孔，第二岛带 island 标记。
// 仅改变规则时，孔、桥、岛及焊盘闪光均须保持。改变实际边界时只有顶层变化。
function source(connect, padMode, gap, islandMode, edge) {
  return `(kicad_pcb (version 20241229) (generator "pcbnew")
    (layers (0 "F.Cu" signal) (2 "B.Cu" signal)) (setup) (net 0 "") (net 1 "GND")
    (footprint "Contact" (layer "F.Cu") (at 3 3)
      (pad "1" smd rect (at 0 0) (size 1 1) (layers "F.Cu")
        (net 1 "GND") (zone_connect ${padMode})))
    (zone (net 1) (net_name "GND") (layers "F&B.Cu")
      (connect_pads ${connect} (clearance 0.2)) (min_thickness 0.15)
      (fill yes (thermal_gap ${gap}) (thermal_bridge_width 0.25)
        (island_removal_mode ${islandMode}))
      (polygon (pts (xy 0 0) (xy 12 0) (xy 12 8) (xy 0 8)))
      (filled_polygon (layer "F.Cu") (pts (xy 1 1) (xy 6 1) (xy 6 6) (xy 1 6)
        (xy 1 4) (xy 2 4) (xy 4 4) (xy 4 2) (xy 2 2) (xy 2 4) (xy 1 4)))
      (filled_polygon (layer "B.Cu") (pts (xy 1 1) (xy 10 1) (xy 10 6) (xy 1 6)))
      (filled_polygon (layer "F.Cu") (island)
        (pts (xy 8 2) (xy ${edge} 2) (xy ${edge} 5) (xy 8 5)))))`;
}

// 回读后监控访问，连被 try/catch 吞掉的 JSON 解析也要能发现。
function exportFormalLayers(project, exportFiles, route) {
  const reads = [];
  for (const [table, key] of [
    ["copper_pour", "raw_geom_json"], ["copper_pour", "fill_options_json"],
    ["symbol_pin_def", "raw_pin_obj"], ["pad_geometry", "raw_geom_json"],
    ["area_figure", "raw_geom_json"], ["trace_segment", "raw_geom_json"],
  ]) {
    for (const row of project.rows(table)) {
      assert.ok(!row[key], route + " " + table + "." + key);
      Object.defineProperty(row, key, { get() { reads.push(table + "." + key); return ""; } });
    }
  }
  const { files } = exportFiles(project);
  assert.deepEqual(reads, [], route);
  return files;
}

test("KiCad 制造导入隔离热连接和孤岛策略，实际铜岛的修改仍逐层传递", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI
    ? "set KICAD100_LITE_ROOT and HQPCB_CLI to test both importers" : false,
}, t => {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { convertKicadForGerber } = require(path.join(dist, "src/kicad/convert"));
  const { loadProject } = require(path.join(dist, "orm"));
  const { projectToGerberFiles } = require(path.join(dist, "src/export/toGerbv"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zone-isolation-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kicadPath = path.join(dir, "board.kicad_pcb");
  function convert(mode, variant, text) {
    fs.writeFileSync(kicadPath, text);
    const hqpcbxPath = path.join(dir, mode + "-" + variant + ".hqpcbx");
    if (mode === "lite") convertKicadForGerber({ kicadPath, hqpcbxPath });
    else execFileSync(process.env.HQPCB_CLI, ["convert", kicadPath, hqpcbxPath], { timeout: 60000 });
    const project = loadProject(hqpcbxPath);
    const copper = inspectCopper(project);
    assert.deepEqual([copper.pours, copper.actual, copper.regions], [2, 2, 3]);
    if (variant === "arc") {
      const arcs = project.rows("copper_pour_segment").filter(s => Number(s.segment_type) === 2);
      assert.equal(arcs.length, 2);
      for (const s of arcs) {
        assert.deepEqual([s.cx, s.cy, s.radius, s.clockwise].map(Number), [12000000, -4000000, 4000000, 0]);
      }
    }
    assert.ok(project.rows("pad_geometry").every(p => !p.raw_geom_json && !p.fill_options_json));
    const files = exportFormalLayers(project, projectToGerberFiles, mode);
    const layer = name => files.find(f => f.name === name).data.toString();
    const front = layer("CopperTop.GTL"), back = layer("CopperBottom.GBL");
    assert.equal(front.match(/G36\*/g)?.length, 2);
    assert.equal(back.match(/G36\*/g)?.length, 1);
    assert.equal(front.match(/D03\*/g)?.length, 1);
    return { copper, front, back };
  }
  const results = ["lite", "v5"].map(mode => {
    const original = convert(mode, "thermal", source("", 1, 0.4, 0, 10));
    const isolated = convert(mode, "none", source("no", 0, 0.6, 2, 10));
    assert.deepEqual(isolated, original);
    const changed = convert(mode, "changed", source("no", 0, 0.6, 2, 11));
    assert.notEqual(changed.copper.sha256, original.copper.sha256);
    assert.notEqual(changed.front, original.front);
    assert.equal(changed.back, original.back);
    // 直线沿原路返回弧起点。删掉往返边后，两层各保留三条直线和一个半圆。
    const curved = source("", 1, 0.4, 0, 10).replace("(xy 12 8)",
      "(xy 12 0.001) (arc (start 12 0) (mid 16 4) (end 12 8))");
    const arc = convert(mode, "arc", curved);
    assert.equal(arc.copper.baseSegments, 8);
    assert.notEqual(arc.copper.baseActualSha256, original.copper.baseActualSha256);
    assert.equal(arc.front, original.front);
    assert.equal(arc.back, original.back);
    return [original.copper, arc.copper];
  });
  assert.deepEqual(results[0], results[1]);
});

test("旧板条件铜环按同层实际岛和桥接孔确定，热连接设置不改变已经保存的铜", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI
    ? "set KICAD100_LITE_ROOT and HQPCB_CLI to test both importers" : false,
}, t => {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { convertKicadForGerber } = require(path.join(dist, "src/kicad/convert"));
  const { loadProject } = require(path.join(dist, "orm"));
  const { projectToGerberFiles } = require(path.join(dist, "src/export/toGerbv"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "legacy-via-islands-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kicadPath = path.join(dir, "contact.kicad_pcb");
  // 3 位于第一岛的孔内，5 在第一岛实铜上，9 位于第二岛。另一内层只连接第一个孔。
  const via = x => `(via (at ${x} 3) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu")
    (remove_unused_layers yes) (keep_end_layers yes) (net 1))`;
  const results = [];
  for (const mode of ["lite", "v5"]) for (const connect of ["yes", "no"]) {
    fs.writeFileSync(kicadPath, `(kicad_pcb (version 20211014) (generator "pcbnew")
      (layers (0 "F.Cu" signal) (1 "In1.Cu" signal) (2 "In2.Cu" signal) (31 "B.Cu" signal))
      (setup) (net 0 "") (net 1 "GND") ${[3,5,9].map(via).join(" ")}
      (zone (net 1) (net_name "GND") (layers "In1.Cu" "In2.Cu")
        (connect_pads ${connect} (clearance 0.2)) (min_thickness 0.15) (filled_areas_thickness no)
        (fill yes (thermal_gap 0.4) (thermal_bridge_width 0.25))
        (polygon (pts (xy 0 0) (xy 12 0) (xy 12 8) (xy 0 8)))
        (filled_polygon (layer "In1.Cu") (pts (xy 1 1) (xy 6 1) (xy 6 6) (xy 1 6)
          (xy 1 4) (xy 2 4) (xy 4 4) (xy 4 2) (xy 2 2) (xy 2 4) (xy 1 4)))
        (filled_polygon (layer "In2.Cu") (pts (xy 1 1) (xy 4 1) (xy 4 6) (xy 1 6)))
        (filled_polygon (layer "In1.Cu") (island) (pts (xy 8 2) (xy 10 2) (xy 10 5) (xy 8 5)))))`);
    const hqpcbxPath = path.join(dir, mode + connect + ".hqpcbx");
    if (mode === "lite") convertKicadForGerber({ kicadPath, hqpcbxPath });
    else execFileSync(process.env.HQPCB_CLI, ["convert", kicadPath, hqpcbxPath], { timeout: 60000 });
    const project = loadProject(hqpcbxPath);
    results.push([inspectCopper(project), inspectViaLayers(project)]);
    const files = exportFormalLayers(project, projectToGerberFiles, mode);
    // 与导出坐标逐点核对，防止相同数量的闪光落在另一块岛或另一层。
    for (const [ext, xs] of [[".G1", [5,9]], [".G2", [3]]]) {
      const data = files.find(f => f.name.endsWith(ext)).data.toString();
      const centers = [...data.matchAll(/X(-?\d+)Y(-?\d+)D03\*/g)].map(m => [+m[1], +m[2]]);
      assert.deepEqual(centers.sort((a,b) => a[0] - b[0]), xs.map(x => [x * 1e6, -3000000]));
    }
  }
  for (const result of results) assert.deepEqual(result, results[0]);
});

test("制造文件只用正式焊盘与禁布内环，细铜线按源光圈输出", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI,
}, t => {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { convertKicadForGerber, convertKicadPcbToHqpcbx } = require(path.join(dist, "src/kicad/convert"));
  const { loadProject } = require(path.join(dist, "orm"));
  const { projectToGerberFiles } = require(path.join(dist, "src/export/toGerbv"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "formal-copper-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kicadPath = path.join(dir, "formal.kicad_pcb");
  fs.writeFileSync(kicadPath, `(kicad_pcb (version 20240108) (generator "pcbnew")
    (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (40 "Dwgs.User" user))
    (setup) (net 0 "") (net 1 "GND")
    (footprint "Test" (layer "F.Cu") (at 10 5)
      (pad "" np_thru_hole circle (at 0 0) (size 1.25 1.25) (drill 1.016) (layers "Dwgs.User"))
      (pad "1" smd circle (at 2 0) (size 1 1) (layers "F.Cu") (net 1 "GND")
        (zone_connect 1) (thermal_gap 0.3) (thermal_bridge_width 0.25)))
    (segment (start 1 2) (end 3 2) (width 0.001) (layer "F.Cu") (net 1))
    (gr_line (start 1 3) (end 3 3) (stroke (width 0.00254) (type solid)) (layer "F.Cu"))
    (zone (net 0) (net_name "") (layer "F.Cu") (hatch edge 0.5)
      (keepout (tracks not_allowed) (vias allowed) (pads allowed) (copperpour not_allowed))
      (polygon (pts (xy 4 4) (xy 8 4) (xy 8 8) (xy 4 8)))
      (polygon (pts (xy 5 5) (xy 5 7) (xy 7 7) (xy 7 5)))))`);
  const edit = path.join(dir, "edit.hqpcbx");
  convertKicadPcbToHqpcbx({ kicadPath, hqpcbxPath: edit });
  const editable = loadProject(edit);
  assert.ok(editable.rows("symbol_pin_def").some(r => JSON.parse(r.raw_pin_obj).thermalGapMm === 0.3));
  assert.ok(editable.rows("area_figure").some(r => r.raw_geom_json && JSON.parse(r.raw_geom_json).keepoutRules));
  for (const route of ["lite", "v5"]) {
    const hqpcbxPath = path.join(dir, route + ".hqpcbx");
    if (route === "lite") convertKicadForGerber({ kicadPath, hqpcbxPath });
    else execFileSync(process.env.HQPCB_CLI, ["convert", kicadPath, hqpcbxPath], { timeout: 60000 });
    const p = loadProject(hqpcbxPath);
    assert.equal(p.rows("symbol_pin_def").length, 2);
    const keepout = p.rows("area_figure").find(a => +a.figure_type === 2);
    assert.ok(keepout, route);
    const contours = p.rows("area_figure_contour").filter(c => c.area_figure_id === keepout.id);
    assert.deepEqual(contours.map(c => +c.contour_type).sort(), [1, 2], route);
    assert.ok(p.rows("drill_geometry").some(r => +r.diameter_mm === 1016000), route);
    const data = exportFormalLayers(p, projectToGerberFiles, route)
      .find(f => f.name.endsWith(".GTL")).data.toString();
    assert.deepEqual([...data.matchAll(/X(-?\d+)Y(-?\d+)D03\*/g)].map(m => [+m[1], +m[2]]),
      [[12000000, -5000000]], route);
    const diameters = new Map([...data.matchAll(/%ADD(\d+)C,([.\d]+)\*%/g)].map(m => [m[1], +m[2]]));
    const lines = [];
    let pen;
    for (const row of data.split(/\r?\n/)) {
      const ap = row.match(/^(?:G54)?D([1-9]\d+)\*/);
      if (ap) pen = diameters.get(ap[1]);
      const end = row.match(/X(-?\d+)Y(-?\d+)D01\*/);
      if (end) lines.push([+end[1], +end[2], pen]);
    }
    assert.deepEqual(lines.sort(), [[3000000, -2000000, 0.001], [3000000, -3000000, 0.00254]].sort(), route);
  }
});
