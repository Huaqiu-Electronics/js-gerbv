"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { inspectCopper, inspectViaLayers } = require("./check-kicad-copper.js");

test("反白笔画字从正式文字表读取声明笔宽，排版和挖空分别使用原始宽度和有效宽度", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI,
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-knockout-pen-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pcb = path.join(dir, "pen.kicad_pcb");
  fs.writeFileSync(pcb, `(kicad_pcb (version 20241229) (generator "pcbnew")
    (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (5 "F.SilkS" user))
    (setup) (net 0 "")
    (gr_text "I" (at 30 20 90) (layer "F.SilkS" knockout)
      (effects (font (size 3.5 3.5) (thickness 1) (bold yes)) (justify left bottom mirror))))`);
  execFileSync(process.execPath, [path.join(__dirname, "import-kicad-zones.js"), pcb, dir, "--direct"], {
    env: { ...process.env, KICAD100_V5_CLI: process.env.HQPCB_CLI }, timeout: 90000,
  });
  const { loadProject } = require(path.resolve(process.env.KICAD100_LITE_ROOT, "dist/orm"));
  for (const tag of ["lite", "v5"]) {
    const labels = loadProject(path.join(dir, tag + ".hqpcbx")).rows("graphic_label");
    assert.equal(labels.length, 1, tag);
    assert.equal(+labels[0].stroke_width_mm, 1000000, tag);
    const film = fs.readFileSync(path.join(dir, tag, "SilkTop.GTO"), "utf8");
    const coords = [...film.matchAll(/X(-?\d+)Y(-?\d+)D0[12]\*/g)];
    const bounds = [1, 2].flatMap(axis => {
      const values = coords.map(match => +match[axis]);
      return [Math.min(...values), Math.max(...values)];
    });
    // KiCad 10.0.8 的反白外框，单位为 nm。
    assert.deepEqual(bounds, [25148410, 30390924, -22366227, -20616227], tag);
  }
});

test("KiCad 重铺阻焊文字只成面一次，圆端保持笔宽且孔归属对应岛", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI || !process.env.KICAD_PYTHON,
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-mask-letters-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const board = path.join(dir, "letter.kicad_pcb");
  fs.writeFileSync(path.join(dir, "letter.kicad_pro"),
    JSON.stringify({ board: { design_settings: { rules: { max_error: 0.005 } } } }));
  fs.writeFileSync(board, `(kicad_pcb (version 20240108) (generator "pcbnew")
    (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (38 "B.Mask" user) (39 "F.Mask" user))
    (setup (pad_to_mask_clearance 0) (solder_mask_min_width 0.05)) (net 0 "")
    (gr_text "I" (at 10 10) (layer "F.Mask") (uuid "00000000-0000-4000-8000-000000000001")
      (effects (font (size 2 2) (thickness 0.4))))
    (gr_text "O" (at 17 10) (layer "F.Mask") (uuid "00000000-0000-4000-8000-000000000002")
      (effects (font (size 2 2) (thickness 0.4)))))`);
  execFileSync(process.execPath, [path.join(__dirname, "import-kicad-zones.js"), board, dir], {
    env: { ...process.env, KICAD100_V5_CLI: process.env.HQPCB_CLI }, timeout: 90000,
  });
  const { loadProject } = require(path.resolve(process.env.KICAD100_LITE_ROOT, "dist/orm"));
  for (const route of ["lite", "v5"]) {
    const project = loadProject(path.join(dir, route + ".hqpcbx"));
    const faces = project.rows("area_figure").filter(row => +row.layer_id === 1000);
    assert.equal(faces.length, 2);
    const rings = project.rows("area_figure_contour");
    const groups = faces.map(face => {
      assert.equal(face.figure_name, "kicad_mask_zone");
      assert.ok(!face.raw_geom_json && !face.fill_options_json);
      return rings.filter(r => r.area_figure_id === face.id).map(r => +r.contour_type).sort();
    });
    assert.deepEqual(groups.sort((a, b) => a.length - b.length), [[1], [1, 2]]);

    // KiCad 10.0.8 原生 F.Mask 的纳米边界。I 的两端能区分圆端补偿与二次外扩。
    const gerber = fs.readFileSync(path.join(dir, route, "Soldermask_Top.GBR"), "utf8");
    const bounds = Array.from(gerber.matchAll(/G36\*([\s\S]*?)G37\*/g), ([, region]) => {
      const xs = Array.from(region.matchAll(/X(-?\d+)/g), m => Number(m[1]));
      const ys = Array.from(region.matchAll(/Y(-?\d+)/g), m => Number(m[1]));
      return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    });
    assert.deepEqual(bounds.sort((a, b) => a[0] - b[0]), [
      [9795000, -11105595, 10205000, -8703281],
      [16128333, -11109438, 17871666, -8699438],
    ]);
  }
});

test("非实线多边形、矩形和圆只出边线，编辑态保留实心填充", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI,
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-patterned-fill-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { loadProject } = require(path.join(dist, "orm"));
  const { convertKicadPcbToHqpcbx } = require(path.join(dist, "src/kicad/convert"));
  const kicadPath = path.join(dir, "shapes.kicad_pcb");
  fs.writeFileSync(kicadPath, `(kicad_pcb (version 20241229) (generator "pcbnew")
 (general (thickness 1.6))
 (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (5 "F.SilkS" user) (7 "B.SilkS" user) (1 "F.Mask" user))
 (setup) (net 0 "")
 (gr_poly (pts (xy 2 1) (xy 7 2) (xy 4 6)) (stroke (width 0.2) (type dot)) (fill yes) (layer "B.SilkS"))
 (gr_circle (center 12 4) (end 12 6) (stroke (width 0.2) (type dash_dot)) (fill yes) (layer "B.SilkS"))
 (gr_rect (start 16 1) (end 20 6) (stroke (width 0.2) (type dash)) (fill yes) (layer "B.SilkS"))
 (footprint "Shapes" (layer "F.Cu") (at 23 1)
  (fp_poly (pts (xy 0 0) (xy 5 1) (xy 1 4)) (stroke (width 0.2) (type dash_dot_dot)) (fill yes) (layer "B.SilkS")))
 (gr_poly (pts (xy 2 8) (xy 7 9) (xy 4 13)) (stroke (width 0.2) (type solid)) (fill yes) (layer "B.SilkS"))
 (gr_poly (pts (xy 2 1) (xy 7 2) (xy 4 6)) (stroke (width 0) (type dash)) (fill yes) (layer "F.SilkS"))
 (gr_circle (center 12 4) (end 12 6) (stroke (width 0) (type dash)) (fill yes) (layer "F.SilkS"))
 (gr_rect (start 16 1) (end 20 6) (stroke (width 0) (type dash)) (fill yes) (layer "F.SilkS")))`);
  const hqpcbxPath = path.join(dir, "edit.hqpcbx");
  convertKicadPcbToHqpcbx({ kicadPath, hqpcbxPath });
  assert.equal(loadProject(hqpcbxPath).rows("area_figure").length, 8);
  execFileSync(process.execPath, [path.join(__dirname, "import-kicad-zones.js"), kicadPath, dir, "--direct"], {
    env: { ...process.env, KICAD100_V5_CLI: process.env.HQPCB_CLI }, timeout: 60000,
  });
  for (const route of ["lite", "v5"]) {
    const project = loadProject(path.join(dir, route + ".hqpcbx"));
    assert.deepEqual(project.rows("area_figure").map(row => [row.figure_name, +row.layer_id]),
      [["kicad_filled_poly", 1005]], route);
    // KiCad 10.0.8 的零宽虚线无墨迹。底面只保留实线三角形的区域及四种线型的描边。
    assert.ok(project.rows("graphic_path").every(row => +row.layer_id === 1005));
    assert.equal(fs.existsSync(path.join(dir, route, "SilkTop.GTO")), false);
    const data = fs.readFileSync(path.join(dir, route, "SilkBottom.GBO"), "utf8");
    assert.equal(data.match(/G36\*/g)?.length, 1, route);
    assert.equal(data.match(/D01\*/g)?.length, 489, route);
    assert.match(data, /G36\*\s+G01X0*2000000Y-0*8000000D02\*/);
    assert.match(data, /X0*2039223Y-0*1007845D01\*/);
  }
});

test("最小桥宽阻焊的非实线填充保留整层成面输入", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI,
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-patterned-mask-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const board = path.join(dir, "mask.kicad_pcb");
  fs.writeFileSync(board, `(kicad_pcb (version 20241229) (generator "pcbnew")
    (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (1 "F.Mask" user))
    (setup (solder_mask_min_width 0.05)) (net 0 "")
    (gr_poly (pts (xy 2 1) (xy 7 2) (xy 4 6)) (stroke (width 0.2) (type dot)) (fill yes) (layer "F.Mask"))
    (gr_circle (center 12 4) (end 12 6) (stroke (width 0.2) (type dash)) (fill yes) (layer "F.Mask")))`);
  execFileSync(process.execPath, [path.join(__dirname, "import-kicad-zones.js"), board, dir, "--direct"], {
    env: { ...process.env, KICAD100_V5_CLI: process.env.HQPCB_CLI }, timeout: 60000,
  });
  const { loadProject } = require(path.resolve(process.env.KICAD100_LITE_ROOT, "dist/orm"));
  for (const route of ["lite", "v5"]) {
    const project = loadProject(path.join(dir, route + ".hqpcbx"));
    assert.deepEqual(project.rows("area_figure").map(row => +row.layer_id), [1000, 1000], route);
  }
});

test("空心圆即使笔宽超过直径仍保留原半径和笔宽，实心圆单独成面", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI,
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-circle-stroke-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const board = path.join(dir, "circle.kicad_pcb");
  fs.writeFileSync(board, `(kicad_pcb (version 20240108) (generator "pcbnew")
 (general (thickness 1.6))
 (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (37 "F.SilkS" user "F.Silkscreen") (39 "F.Mask" user) (44 "Edge.Cuts" user))
 (setup (pad_to_mask_clearance 0))
 (net 0 "")
 (gr_rect (start 0 0) (end 40 20) (stroke (width 0.05) (type solid)) (fill none) (layer "Edge.Cuts"))
 (gr_circle (center 5 5) (end 6 5) (stroke (width 3) (type solid)) (fill none) (layer "F.Cu"))
 (gr_circle (center 15 5) (end 16 5) (stroke (width 3) (type solid)) (fill solid) (layer "F.Cu"))
 (gr_circle (center 25 5) (end 26 5) (stroke (width 0.2) (type solid)) (fill none) (layer "F.Cu"))
 (footprint "Test" (layer "F.Cu") (at 30 0)
  (fp_circle (center 5 5) (end 6 5) (stroke (width 3) (type solid)) (fill none) (layer "B.Cu")))
 (gr_circle (center 5 15) (end 6 15) (stroke (width 3) (type solid)) (fill none) (layer "F.SilkS"))
 (gr_circle (center 15 15) (end 16 15) (stroke (width 3) (type solid)) (fill none) (layer "F.Mask")))`);
  execFileSync(process.execPath, [path.join(__dirname, "import-kicad-zones.js"), board, dir, "--direct"], {
    env: { ...process.env, KICAD100_V5_CLI: process.env.HQPCB_CLI }, timeout: 60000,
  });
  const { loadProject } = require(path.resolve(process.env.KICAD100_LITE_ROOT, "dist/orm"));
  for (const route of ["lite", "v5"]) {
    const project = loadProject(path.join(dir, route + ".hqpcbx"));
    const strokes = project.rows("graphic_path").filter(row => +row.source_shape_type === 4 && +row.layer_id < 2);
    assert.deepEqual(strokes.map(r => [+r.width_mm, +r.line_width_mm]).sort(),
      [[2000000, 200000], [2000000, 3000000], [2000000, 3000000]], route);
    // KiCad 原生出片用两段 G02。描边圆保留路径半径，实心圆以外半径作笔宽。
    for (const [file, radii] of [["CopperTop.GTL", [1000000, 1000000, 1250000]],
      ["CopperBottom.GBL", [1000000]]]) {
      const data = fs.readFileSync(path.join(dir, route, file), "utf8");
      assert.match(data, /%ADD\d+C,3(?:\.0+)?\*%/, route);
      const half = Array.from(data.matchAll(/G02X-?\d+Y-?\d+I(-?\d+)J0+D01\*/g), m => Number(m[1]));
      assert.deepEqual(half.sort((a, b) => a - b), radii.flatMap(r => [-r, r]).sort((a, b) => a - b), route);
    }
  }
});

test("板级和封装零宽圆与矩形按缺省填充成面，显式空心圆仍有描边", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI,
}, t => {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { convertKicadForGerber } = require(path.join(dist, "src/kicad/convert"));
  const { loadProject } = require(path.join(dist, "orm"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-zero-paint-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kicadPath = path.join(dir, "shapes.kicad_pcb");
  fs.writeFileSync(kicadPath, `(kicad_pcb (version 20241229) (generator pcbnew)
    (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (1 "F.Mask" user) (3 "B.Mask" user))
    (setup) (net 0 "")
    (gr_circle (center 1 2) (end 2 2) (layer "F.Mask") (stroke (width 0) (type solid)))
    (gr_rect (start 3 4) (end 5 7) (layer "F.Mask") (width 0))
    (gr_circle (center 7 2) (end 8 2) (layer "F.Mask") (width 0) (fill no))
    (footprint "Test" (layer "F.Cu") (at 10 20)
      (fp_circle (center 1 2) (end 2.143 2) (layer "B.Mask") (width 0))
      (fp_rect (start 3 4) (end 6 6) (layer "B.Mask") (stroke (width 0) (type solid)))
      (fp_circle (center 7 2) (end 8 2) (layer "B.Mask") (width 0.12))))`);
  for (const route of ["lite", "v5"]) {
    const hqpcbxPath = path.join(dir, route + ".hqpcbx");
    if (route === "lite") convertKicadForGerber({ kicadPath, hqpcbxPath });
    else execFileSync(process.env.HQPCB_CLI, ["convert", kicadPath, hqpcbxPath], { timeout: 60000 });
    const project = loadProject(hqpcbxPath);
    const mask = r => [1000, 1001].includes(+r.layer_id);
    const areas = project.rows("area_figure").filter(mask);
    assert.equal(areas.length, 4, route);
    assert.ok(areas.every(a => +a.is_filled && !a.raw_geom_json && !a.fill_options_json));
    assert.deepEqual(areas.filter(a => +a.geometry_type === 2)
      .map(a => [+a.layer_id, +a.origin_x_mm, +a.origin_y_mm, +a.diameter_mm]).sort(),
      [[1000, 1000000, -2000000, 2000000], [1001, 11000000, -22000000, 2286000]], route);
    assert.deepEqual(project.rows("graphic_path").filter(mask).map(r => +r.line_width_mm).sort(),
      [100000, 120000], route);
  }
});

test("铜与阻焊共用多边形时只外扩同侧开窗，零值覆盖板级外扩", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI,
}, t => {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { convertKicadForGerber } = require(path.join(dist, "src/kicad/convert"));
  const { loadProject } = require(path.join(dist, "orm"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-mask-plot-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kicadPath = path.join(dir, "plot.kicad_pcb");
  fs.writeFileSync(kicadPath, `(kicad_pcb (version 20241229) (generator pcbnew)
    (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (1 "F.Mask" user) (3 "B.Mask" user))
    (setup (pad_to_mask_clearance 0.03)) (net 0 "")
    (gr_poly (pts (xy 1 1) (xy 2 1) (xy 2 2)) (stroke (width 0.2) (type solid))
      (fill yes) (layers "F.Mask" "F.Cu") (solder_mask_margin 0.05))
    (gr_rect (start 4 4) (end 6 6) (width 0.1) (fill yes) (layers "B.Cu" "B.Mask"))
    (gr_rect (start 7 7) (end 9 9) (width 0.11) (fill yes) (layers "B.Cu" "B.Mask")
      (solder_mask_margin 0))
    (gr_rect (start 11 11) (end 13 13) (width 0.12) (fill yes) (layer "F.Mask"))
    (footprint "Test" (layer "F.Cu") (at 20 20)
      (fp_poly (pts (xy 1 1) (xy 2 1) (xy 2 2)) (stroke (width 0) (type solid))
        (fill yes) (layers "F.Cu" "F.Mask") (solder_mask_margin 0.1))))`);
  for (const route of ["lite", "v5"]) {
    const hqpcbxPath = path.join(dir, route + ".hqpcbx");
    if (route === "lite") convertKicadForGerber({ kicadPath, hqpcbxPath });
    else execFileSync(process.env.HQPCB_CLI, ["convert", kicadPath, hqpcbxPath], { timeout: 60000 });
    const project = loadProject(hqpcbxPath);
    const strokes = project.rows("graphic_path");
    const widths = match => strokes.filter(r => match(+r.layer_id)).map(r => +r.line_width_mm).sort();
    assert.deepEqual(widths(id => id === 1000), [120000, 200000, 300000], route);
    assert.deepEqual(widths(id => id === 1001), [110000, 160000], route);
    assert.deepEqual(widths(id => id !== 1000 && id !== 1001), [100000, 110000, 200000], route);
    assert.ok(strokes.every(r => !r.raw_geom_json && !r.fill_options_json));
  }
});

test("单孔盖油按面继承，扁平 front/back 与嵌套 no 独立控制阻焊开窗", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI,
}, t => {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { convertKicadForGerber } = require(path.join(dist, "src/kicad/convert"));
  const { loadProject } = require(path.join(dist, "orm"));
  const { projectToGerberFiles } = require(path.join(dist, "src/export/toGerbv"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-via-tenting-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const settings = ["front", "back", "none", "(front none) (back no)", "(front no) (back yes)"];
  const vias = settings.map((s, i) => `(via (at ${i + 1} 2) (size 0.4) (drill 0.2)
    (layers "F.Cu" "B.Cu") (tenting ${s}) (net 1))`).join("\n");
  // 由 KiCad 的 PCB_VIA::IsTented 逐层核对。1 表示盖油，0 表示开窗。
  for (const [defaults, states] of [["front back", ["11","11","11","10","01"]],
    ["none", ["10","01","00","00","01"]], ["back", ["11","01","01","00","01"]]]) {
    const kicadPath = path.join(dir, defaults + ".kicad_pcb");
    fs.writeFileSync(kicadPath, `(kicad_pcb (version 20241229) (generator pcbnew)
      (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (1 "F.Mask" user) (3 "B.Mask" user))
      (setup (tenting ${defaults})) (net 0 "") (net 1 "GND") ${vias})`);
    for (const route of ["lite", "v5"]) {
      const hqpcbxPath = path.join(dir, defaults + route + ".hqpcbx");
      if (route === "lite") convertKicadForGerber({ kicadPath, hqpcbxPath });
      else execFileSync(process.env.HQPCB_CLI, ["convert", kicadPath, hqpcbxPath], { timeout: 60000 });
      const project = loadProject(hqpcbxPath);
      const rows = project.rows("via").slice().sort((a, b) => +a.x_mm - b.x_mm);
      assert.deepEqual(rows.map(r => String(+r.is_tented_top) + Number(r.is_tented_bottom)), states, route);
      const files = exportFormalLayers(project, projectToGerberFiles, route);
      for (const [side, name] of ["Top", "Bottom"].entries()) {
        const file = files.find(f => f.name === "Soldermask_" + name + ".GBR");
        const centers = [...file.data.toString().matchAll(/X(-?\d+)Y(-?\d+)D03\*/g)].map(m => [+m[1], +m[2]]);
        assert.deepEqual(centers.sort(), states.flatMap((s, i) => s[side] === "0" ? [[(i + 1) * 1e6, -2000000]] : []), route);
      }
    }
  }
});

test("自定义实心多边形的描边和整盘外扩分两步计入阻焊，铜和锡膏保持原宽", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI,
}, t => {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { convertKicadForGerber } = require(path.join(dist, "src/kicad/convert"));
  const { loadProject } = require(path.join(dist, "orm"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-mask-stroke-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kicadPath = path.join(dir, "poly.kicad_pcb");
  const pads = [0, 0.1].map((width, i) => `(pad "${i + 1}" smd custom (at ${i * 5} 0) (size 0.2 0.2)
    (layers "F.Cu" "F.Mask" "F.Paste") (options (clearance outline) (anchor rect))
    (primitives (gr_poly (pts (xy -1 -1) (xy 1 -1) (xy 1 1) (xy -1 1)) (width ${width}) (fill yes))))`);
  fs.writeFileSync(kicadPath, `(kicad_pcb (version 20241229) (generator pcbnew)
    (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (1 "F.Mask" user) (3 "F.Paste" user))
    (setup (solder_mask_min_width 0.25)) (net 0 "")
    (footprint "X" (layer "F.Cu") (at 10 10) ${pads.join("\n")}))`);
  for (const route of ["lite", "v5"]) {
    const hqpcbxPath = path.join(dir, route + ".hqpcbx");
    if (route === "lite") convertKicadForGerber({ kicadPath, hqpcbxPath });
    else execFileSync(process.env.HQPCB_CLI, ["convert", kicadPath, hqpcbxPath], { timeout: 60000 });
    const project = loadProject(hqpcbxPath);
    // 量正式轮廓，不能用锚盘尺寸代替。带描边的阻焊比零线宽多一次每边 5 µm 的外扩。
    for (const scope of ["Begin", "Paste_Top", "Solder_Top"]) {
      const widths = project.rows("pad_geometry").filter(g => g.layer_scope === scope).map(g => {
        const contours = project.rows("pad_geometry_contour").filter(c => c.pad_geometry_id === g.id);
        assert.equal(contours.length, 1);
        const xs = project.rows("pad_geometry_contour_segment").filter(s => s.contour_id === contours[0].id)
          .map(s => +s.x1);
        return Math.max(...xs) - Math.min(...xs);
      });
      assert.deepEqual(widths.sort((a, b) => a - b),
        scope === "Solder_Top" ? [2010000, 2120000] : [2000000, 2100000], route + " " + scope);
    }
  }
});

test("自定义锡膏盘内缩后两路正式表保留相同的整数端点和重数", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI,
}, t => {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { convertKicadForGerber } = require(path.join(dist, "src/kicad/convert"));
  const { loadProject } = require(path.join(dist, "orm"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-paste-shrink-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kicadPath = path.join(dir, "paste.kicad_pcb");
  fs.writeFileSync(kicadPath, `(kicad_pcb (version 20241229) (generator pcbnew)
    (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (3 "F.Paste" user))
    (setup) (net 0 "")
    (footprint "X" (layer "F.Cu") (at 10 10)
      (pad "1" smd custom (at 0 0) (size 0.71 0.28) (layers "F.Cu" "F.Paste")
        (solder_paste_margin -0.05) (options (clearance outline) (anchor rect))
        (primitives (gr_circle (center 0.355 0) (end 0.495 0) (width 0) (fill yes))))))`);
  const rings = [];
  for (const route of ["lite", "v5"]) {
    const hqpcbxPath = path.join(dir, route + ".hqpcbx");
    if (route === "lite") convertKicadForGerber({ kicadPath, hqpcbxPath });
    else execFileSync(process.env.HQPCB_CLI, ["convert", kicadPath, hqpcbxPath], { timeout: 60000 });
    const project = loadProject(hqpcbxPath);
    const pad = project.rows("pad_geometry").find(g => g.layer_scope === "Paste_Top");
    const contours = project.rows("pad_geometry_contour").filter(c => c.pad_geometry_id === pad.id);
    assert.equal(contours.length, 1, route);
    const points = project.rows("pad_geometry_contour_segment")
      .filter(s => s.contour_id === contours[0].id).map(s => [+s.x1, +s.y1]);
    const ys = points.map(p => p[1]);
    assert.equal(Math.max(...ys) - Math.min(...ys), 180000, route);
    // 原生 F.Paste 的两条水平边各只有两个端点，锚盘右边界落在边内。
    for (const y of [-90000, 90000]) {
      assert.deepEqual(points.filter(p => p[1] === y).map(p => p[0]).sort((a, b) => a - b),
        [-305000, 348506], route);
    }
    rings.push(points.sort());
  }
  assert.deepEqual(rings[0], rings[1]);
});

test("同名工程变量优先于旧板属性，空值和嵌套引用按 KiCad 解析", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI,
}, t => {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { convertKicadForGerber } = require(path.join(dist, "src/kicad/convert"));
  const { loadProject } = require(path.join(dist, "orm"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-vars-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "board.kicad_pro"), JSON.stringify({
    text_variables: {
      VERSION: "v2.0.3", BUILD: "${VERSION}/${ID}", ID: "project", EMPTY: "fallback",
      BLANK: "", NUMBER: 17, ["__proto__"]: "literal", REV: "1.1", REVISION: "unused",
    },
  }));
  for (const name of ["board", "alone"]) {
    const kicadPath = path.join(dir, name + ".kicad_pcb");
    fs.writeFileSync(kicadPath, `(kicad_pcb (version 20211014) (generator pcbnew)
      (title_block (rev "header"))
      (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (37 "F.SilkS" user))
      (setup) (property "ID" "board") (property "EMPTY" "") (net 0 "")
      (property "BLANK" "old") (property "BOARD_ONLY" "kept") (property "REV" "1.0")
      (gr_text "\${ID}:\${BUILD}:\${EMPTY}:\${BLANK}:\${BOARD_ONLY}:\${UNKNOWN}:\${NUMBER}:\${__proto__}:\${REV}:\${REVISION}"
        (at 8 4) (layer "F.SilkS") (effects (font (size 1 1)))))`);
    for (const route of ["lite", "v5"]) {
      const hqpcbxPath = path.join(dir, name + route + ".hqpcbx");
      if (route === "lite") convertKicadForGerber({ kicadPath, hqpcbxPath });
      else execFileSync(process.env.HQPCB_CLI, ["convert", kicadPath, hqpcbxPath], { timeout: 60000 });
      const expected = name === "board" ? "project:v2.0.3/project:fallback::kept:${UNKNOWN}:${NUMBER}:literal:1.1:header"
        : "board:${BUILD}::old:kept:${UNKNOWN}:${NUMBER}:${__proto__}:1.0:header";
      assert.deepEqual(loadProject(hqpcbxPath).rows("graphic_label").map(r => r.text), [expected], route);
    }
  }
});

test("DATE、FILE 和 PROJECT 是普通变量，只有完整内建名读取标题栏和路径", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI,
}, t => {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { convertKicadForGerber } = require(path.join(dist, "src/kicad/convert"));
  const { loadProject } = require(path.join(dist, "orm"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-title-vars-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kicadPath = path.join(dir, "sample.kicad_pcb");
  fs.writeFileSync(kicadPath, `(kicad_pcb (version 20241229) (generator "pcbnew")
    (title_block (date "2022-02-02"))
    (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (5 "F.SilkS" user))
    (setup) (net 0 "")
    (gr_text "\${DATE}|\${ISSUE_DATE}|\${FILE}|\${FILENAME}|\${PROJECT}|\${PROJECTNAME}"
      (at 8 4) (layer "F.SilkS") (effects (font (size 1 1) (thickness 0.15)))))`);
  for (const [name, variables, expected] of [
    ["missing", {}, "${DATE}|2022-02-02|${FILE}|sample.kicad_pcb|${PROJECT}|sample"],
    ["defined", { DATE: "custom", FILE: "", PROJECT: "${DATE}" }, "custom|2022-02-02||sample.kicad_pcb|custom|sample"],
  ]) {
    fs.writeFileSync(path.join(dir, "sample.kicad_pro"), JSON.stringify({ text_variables: variables }));
    for (const route of ["lite", "v5"]) {
      const hqpcbxPath = path.join(dir, name + route + ".hqpcbx");
      if (route === "lite") convertKicadForGerber({ kicadPath, hqpcbxPath, refillZones: false });
      else execFileSync(process.env.HQPCB_CLI, ["convert", kicadPath, hqpcbxPath, "--no-refill-zones"]);
      assert.deepEqual(loadProject(hqpcbxPath).rows("graphic_label").map(r => r.text), [expected], name + route);
    }
  }
});

test("首空行参与基线定位，镜像不颠倒行序，末尾只去一个换行", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI,
}, t => {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { convertKicadForGerber } = require(path.join(dist, "src/kicad/convert"));
  const { loadProject } = require(path.join(dist, "orm"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-baselines-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kicadPath = path.join(dir, "lines.kicad_pcb");
  fs.writeFileSync(kicadPath, String.raw`(kicad_pcb (version 20211014) (generator pcbnew)
    (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (36 "B.SilkS" user) (37 "F.SilkS" user))
    (setup) (net 0 "")
    (gr_text "\nA\n" (at 4 8) (layer "F.SilkS") (effects (font (size 1 1))))
    (gr_text "\n\nB" (at 4 8) (layer "B.SilkS") (effects (font (size 1 1)) (justify mirror)))
    (gr_text "C\n\n" (at 4 8 90) (layer "F.SilkS") (effects (font (size 1 1))))
    (gr_text "\n" (at 4 8) (layer "F.SilkS") (effects (font (size 1 1)))))`);
  for (const route of ["lite", "v5"]) {
    const hqpcbxPath = path.join(dir, route + ".hqpcbx");
    if (route === "lite") convertKicadForGerber({ kicadPath, hqpcbxPath });
    else execFileSync(process.env.HQPCB_CLI, ["convert", kicadPath, hqpcbxPath], { timeout: 60000 });
    const project = loadProject(hqpcbxPath);
    const rows = project.rows("graphic_label");
    // 1 mm Newstroke 的行距为 1.609944 mm。空文本块可保留编辑信息，
    // 有墨行的基线不受占位标签影响，空块本身不得产生制造图元。
    const anchors = rows.filter(r => r.text).map(r => [r.text, +r.origin_x_mm, +r.origin_y_mm]).sort();
    assert.deepEqual(anchors, [["A", 4000000, -8804972], ["B", 4000000, -9609944],
      ["C", 3195028, -8000000]], route);
    for (const row of rows.filter(r => !r.text)) {
      assert.equal(JSON.parse(row.properties_json).kicadBlock.text, "\n");
      assert.deepEqual([+row.origin_x_mm, +row.origin_y_mm], [4000000, -8000000]);
    }
    const { projectToGerberFiles } = require(path.join(dist, "src/export/toGerbv"));
    const visible = { rows: name => name === "graphic_label"
      ? rows.filter(r => r.text) : project.rows(name) };
    assert.deepEqual(projectToGerberFiles(project).files, projectToGerberFiles(visible).files);
  }
});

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

test("显式板级丝印按完整文字与角度选取轮廓，孔和反白实心岛经正式面表回读", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI || !process.env.KICAD_PYTHON,
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-saved-silk-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pcb = path.join(dir, "silk.kicad_pcb");
  const command = path.join(__dirname, "import-kicad-zones.py");
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { loadProject } = require(path.join(dist, "orm"));
  const { projectToGerberFiles } = require(path.join(dist, "src/export/toGerbv"));
  const options = { timeout: 90000, stdio: "pipe" };
  // 缓存点已经是板坐标。镜像或旋转后的字形不得再套一次位置变换。
  const text = (id, layer, label, key, angle, cachedAngle) => `
    (gr_text "${label}" (at ${50 + id} 12 ${angle}) (layer ${layer})
      (uuid "00d310ab-a82b-4d90-b739-213662e7100${id}")
      (effects (font (face "Arial") (size 0.9 0.9) (thickness 0.1)) (justify mirror))
      (render_cache "${key}" ${cachedAngle}
        (polygon (pts (xy 2 2) (xy 8 2) (xy 8 8) (xy 2 8))
                 (pts (xy 3 3) (xy 3 7) (xy 7 7) (xy 7 3)))))`;
  const source = `(kicad_pcb (version 20241229) (generator pcbnew)
    (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (5 "F.SilkS" user) (7 "B.SilkS" user))
    (setup) (net 0 "")
    ${text(1, '"F.SilkS"', "O\\n", "O\\n", 0, 0)}
    ${text(2, '"B.SilkS" knockout', "O", "O", 90, 90)}
    ${text(3, '"F.SilkS"', "O\\n", "O", 0, 0)}
    ${text(4, '"B.SilkS"', "O", "O", 90, 0)}
    ${text(5, '"F.Cu"', "O", "O", 0, 0)})`;
  fs.writeFileSync(pcb, source);
  fs.writeFileSync(path.join(dir, "silk.kicad_pro"), "{}");
  for (const bad of [["--direct", "--silk-text", "saved"], ["--silk-text", "auto"]]) {
    assert.throws(() => execFileSync(process.env.KICAD_PYTHON, [command, pcb, path.join(dir, "bad"), ...bad], options));
    assert.ok(!fs.existsSync(path.join(dir, "bad")));
  }
  for (const mode of ["saved", "redraw"]) {
    const out = path.join(dir, mode);
    execFileSync(process.env.KICAD_PYTHON, [command, pcb, out, "--silk-text", mode], options);
    for (const route of ["lite", "v5"]) {
      const project = loadProject(path.join(out, route + ".hqpcbx"));
      const areas = project.rows("area_figure").filter(row => row.figure_name === "kicad_silk_zone");
      assert.equal(areas.length, mode === "saved" ? 3 : 0, route);
      const files = exportFormalLayers(project, projectToGerberFiles, route);
      // 在每个实心区域内用奇偶规则核对孔、实心岛和反白框，远离边界取样。
      function dark(name, x, y) {
        const film = files.find(file => file.name === name).data.toString();
        return [...film.matchAll(/G36\*([\s\S]*?)G37\*/g)].some(([, region]) => {
          const ring = [...region.matchAll(/X(-?\d+)Y(-?\d+)D0[12]\*/g)].map(m => [+m[1] / 1e6, -m[2] / 1e6]);
          let inside = false;
          for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [a, b] = ring[i], [c, d] = ring[j];
            if ((b > y) !== (d > y) && x < a + (c - a) * (y - b) / (d - b)) inside = !inside;
          }
          return inside;
        });
      }
      const saved = mode === "saved";
      assert.equal(dark("SilkTop.GTO", 2.5, 5), saved);
      assert.equal(dark("SilkTop.GTO", 5, 5), false);
      assert.equal(dark("SilkBottom.GBO", 1.95, 5), saved);
      assert.equal(dark("SilkBottom.GBO", 2.5, 5), false);
      assert.equal(dark("SilkBottom.GBO", 5, 5), saved);
      assert.equal(dark("CopperTop.GTL", 2.5, 5), false);
    }
  }
  assert.equal(fs.readFileSync(pcb, "utf8"), source);
});

test("封装丝印只转换有效的图形文字和无边框文本框，缓存保持板坐标", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI || !process.env.KICAD_PYTHON,
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-footprint-silk-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const pcb = path.join(dir, "fp.kicad_pcb");
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { loadProject } = require(path.join(dist, "orm"));
  const { projectToGerberFiles } = require(path.join(dist, "src/export/toGerbv"));
  const helper = path.join(dist, "src/kicad/assets/refill_zones.py");
  const options = { timeout: 90000, stdio: "pipe" };
  const id = n => `(uuid "48bceea9-409a-454c-892a-28c64419e2${String(n).padStart(2, "0")}")`;
  const glyph = (n, key, angle = 0) => `
      ${id(n)} (effects (font (face "Arial") (size 1 1) (thickness 0.1)))
      (render_cache "${key}" ${angle}
        (polygon (pts (xy ${n} 2) (xy ${n + 1} 2) (xy ${n + 1} 3) (xy ${n} 3))))`;
  // 对比不同封装内的同名文字。板坐标有意远离封装原点，以便识别重复放置。
  const box = (n, text, key, border) => `(fp_text_box "${text}" (start 0 ${n}) (end 30 ${n + 3})
    (layer "F.SilkS") (border ${border}) (stroke (width 0.1) (type solid)) ${glyph(n, key)})`;
  const source = `(kicad_pcb (version 20241229) (generator pcbnew)
    (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (5 "F.SilkS" user) (7 "B.SilkS" user))
    (setup) (net 0 "")
    (footprint "Rotated" (layer "F.Cu") ${id(1)} (at 70 40 90)
      (fp_text user "A" (at 2 0 90) (layer "B.SilkS" knockout) ${glyph(10, "A", 90)})
      (fp_text user "A" (at 4 0 90) (layer "B.SilkS") ${glyph(12, "A", 0)}))
    (footprint "Boxes" (layer "F.Cu") ${id(2)} (at 40 50)
      (fp_text reference "J1" (at 0 0) (layer "F.SilkS") ${glyph(14, "J1")})
      (fp_text value "Port" (at 2 0) (layer "F.SilkS") ${glyph(16, "Port")})
      (fp_text user "A" (at 4 0) (layer "F.SilkS") ${glyph(18, "A")})
      ${box(20, "X\tY\\n", "X\tY", "no")}
      ${box(24, "Border", "Border", "yes")}
      ${box(28, "X\tZ", "X Z", "no")}
      (fp_text user "Cu" (at 5 6) (layer "B.Cu") ${glyph(32, "Cu")})))`;
  fs.writeFileSync(pcb, source);
  fs.writeFileSync(path.join(dir, "fp.kicad_pro"), "{}");
  const edit = path.join(dir, "edit");
  execFileSync(process.env.KICAD_PYTHON, [helper, pcb, edit, "--editable"], options);
  assert.equal(fs.readFileSync(path.join(edit, path.basename(pcb)), "utf8"), source);
  assert.throws(() => execFileSync(process.env.KICAD_PYTHON,
    [helper, pcb, path.join(dir, "bad"), "--editable", "--silk-text", "saved"], options));
  for (const mode of ["saved", "redraw"]) {
    const out = path.join(dir, mode);
    execFileSync(process.env.KICAD_PYTHON, [path.join(__dirname, "import-kicad-zones.py"),
      pcb, out, "--silk-text", mode], options);
    for (const route of ["lite", "v5"]) {
      const project = loadProject(path.join(out, route + ".hqpcbx"));
      const areas = project.rows("area_figure").filter(row => row.figure_name === "kicad_silk_zone");
      const saved = mode === "saved";
      assert.equal(areas.length, saved ? 3 : 0, route);
      // 仅保留一副矩形边框，匹配到的文字不得同时按本机字形重绘。
      assert.equal(project.rows("graphic_path_segment").length, 4, route);
      const labels = project.rows("graphic_label").map(row => row.text);
      assert.ok(labels.includes("Border") && labels.includes("X\tZ"), route);
      assert.equal(labels.filter(text => text === "A").length, saved ? 1 : 3, route);
      const files = exportFormalLayers(project, projectToGerberFiles, route);
      const film = name => files.find(f => f.name === name).data.toString();
      const top = film("SilkTop.GTO");
      assert.equal(top.includes("X18000000Y-2000000D"), saved);
      assert.equal(top.includes("X20000000Y-2000000D"), saved);
      assert.equal(film("SilkBottom.GBO").includes("X10000000Y-2000000D"), saved);
    }
  }
  assert.equal(fs.readFileSync(pcb, "utf8"), source);
});

test("板级铜层文本框按绘制角度和分行后的文字选取字形，轮廓保持板坐标", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI,
}, t => {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { convertKicadForGerber } = require(path.join(dist, "src/kicad/convert"));
  const { loadProject } = require(path.join(dist, "orm"));
  const { projectToGerberFiles } = require(path.join(dist, "src/export/toGerbv"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-copper-box-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kicadPath = path.join(dir, "boxes.kicad_pcb");
  // 一个终止换行不产生新行。第二个换行保留空行，不能 trim 或忽略缓存角度。
  const cases = [["1\\n", "1", 90], ["2\\n\\n", "2\\n", 90],
    ["3\\n\\n", "3", 90], ["4\\n", "4", 0], ["5", "6", 90]];
  const boxes = cases.map(([label, shown, angle], i) => {
    const x = 10 * (i + 1);
    return `(gr_text_box "${label}" (start ${x} 10) (end ${x + 4} 4)
      (angle 90) (layer "F.Cu") (border no) (margins 0.2 0.2 0.2 0.2)
      (effects (font (face "Arial") (size 1 1)) (justify top))
      (render_cache "${shown}" ${angle}
        (polygon (pts (xy ${x} 5) (xy ${x + 1} 5) (xy ${x} 7)))))`;
  });
  fs.writeFileSync(kicadPath, `(kicad_pcb (version 20241229) (generator pcbnew)
    (layers (0 "F.Cu" signal) (2 "B.Cu" signal)) (setup) (net 0 "") ${boxes.join("\n")})`);
  for (const route of ["lite", "v5"]) {
    const hqpcbxPath = path.join(dir, route + ".hqpcbx");
    if (route === "lite") convertKicadForGerber({ kicadPath, hqpcbxPath });
    else execFileSync(process.env.HQPCB_CLI, ["convert", kicadPath, hqpcbxPath], { timeout: 60000 });
    const project = loadProject(hqpcbxPath);
    const glyphs = project.rows("area_figure").filter(row => row.figure_name === "kicad_text_render_cache");
    assert.equal(glyphs.length, 2, route);
    const labels = project.rows("graphic_label");
    assert.ok(labels.length >= cases.length && labels.every(row => +row.rotation_deg === 90), route);
    const files = exportFormalLayers(project, projectToGerberFiles, route);
    const copper = files.find(file => file.name === "CopperTop.GTL").data.toString();
    for (const [index] of cases.entries()) {
      const vertex = new RegExp("X0*" + (index + 1) * 10000000 + "Y-0*5000000D0[12]\\*");
      assert.equal(vertex.test(copper), index < 2, route + " " + index);
    }
  }
});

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
    for (const pour of project.rows("copper_pour")) {
      const props = JSON.parse(pour.properties_json);
      for (const field of ["raw_geom_json", "fill_options_json", "fill_options"]) {
        assert.ok(!Object.hasOwn(pour, field) && !Object.hasOwn(props, field), mode + " " + field);
      }
    }
    if (variant === "arc") {
      const arcs = project.rows("copper_pour_segment").filter(s => Number(s.segment_type) === 2);
      assert.equal(arcs.length, 2);
      for (const s of arcs) {
        assert.deepEqual([s.cx, s.cy, s.radius].map(Number), [12000000, -4000000, 4000000]);
        assert.equal(Number(s.sweep_angle_deg), 180);
      }
      // 还要经过桌面端的文本工程回读。直线的圆弧参数、缺省精度包均应恢复为 NULL。
      const db = path.join(dir, mode + ".hqpcb");
      execFileSync(process.env.HQPCB_CLI, ["convert", hqpcbxPath, db], { timeout: 60000 });
      const counts = execFileSync("python3", ["-c", `
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
def count(table, where="1"):
    return db.execute("select count(*) from " + table + " where " + where).fetchone()[0]
print(json.dumps([
    count("copper_pour_region"),
    count("copper_pour_geometry", "precision_data is not null"),
    count("copper_pour_segment", "segment_type=1 and (cx is not null or cy is not null or radius is not null or sweep_angle_deg is not null)"),
    count("copper_pour_segment", "segment_type=2 and cx=12000000 and cy=-4000000 and radius=4000000 and sweep_angle_deg=180"),
    count("copper_pour_segment")
]))
`, db], { encoding: "utf8" });
      assert.deepEqual(JSON.parse(counts), [5, 0, 0, 2, project.rows("copper_pour_segment").length], mode);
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

test("自定义焊盘先合并有向圆环和锚盘，再从孔向左作水平往返切口", {
  skip: !process.env.KICAD100_LITE_ROOT,
}, t => {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { convertKicadForGerber } = require(path.join(dist, "src/kicad/convert"));
  const { loadProject } = require(path.join(dist, "orm"));
  const { projectToGerberFiles } = require(path.join(dist, "src/export/toGerbv"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "annular-pad-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // 圆环左侧覆盖圆锚。穿过孔的实铜笔画把同一个孔分成两个，不能被孔全局扣掉。
  const circle = width => `(gr_circle (center 2.6 0) (end 5 0) (width ${width}) (fill no))`;
  const bar = "(gr_line (start 2.6 -2.4) (end 2.6 2.4) (width 0.2))";
  const kicadPath = path.join(dir, "annuli.kicad_pcb");
  const pads = [circle("1.2"), circle("1.200001"), circle("1.2") + bar, bar + circle("1.2"),
    circle("1.200006")];
  fs.writeFileSync(kicadPath, `(kicad_pcb (version 20241229) (generator pcbnew)
    (layers (0 "F.Cu" signal) (31 "B.Cu" signal)) (setup) (net 0 "")
    (footprint "Ring" (layer "F.Cu") (at 10 10)
      ${pads.map((parts, i) => `(pad "${i + 1}" smd custom (at ${i * 10} 0) (size 0.5 0.5)
        (layers "F.Cu") (options (clearance outline) (anchor circle))
        (primitives ${parts}))`).join("\n")}))`);
  const routes = [];
  for (const route of ["lite", "v5"]) {
    if (route === "v5" && !process.env.HQPCB_CLI) {
      t.diagnostic("未指定 HQPCB_CLI，本次仅检查 Lite");
      break;
    }
    const hqpcbxPath = path.join(dir, route + ".hqpcbx");
    if (route === "lite") convertKicadForGerber({ kicadPath, hqpcbxPath });
    else execFileSync(process.env.HQPCB_CLI, ["convert", kicadPath, hqpcbxPath], { timeout: 60000 });
    const p = loadProject(hqpcbxPath);
    const geoms = p.rows("pad_geometry").filter(r => r.layer_scope === "Begin");
    const cuts = [];
    const outlines = geoms.map(g => {
      const contours = p.rows("pad_geometry_contour").filter(c => c.pad_geometry_id === g.id);
      assert.equal(contours.length, 1);
      const edges = p.rows("pad_geometry_contour_segment").filter(s => s.contour_id === contours[0].id)
        .map(s => [+s.x1, +s.y1, +s.x2, +s.y2]);
      const bridges = edges.filter(([x,y,u,v]) => x < u && y === v &&
        edges.some(([a,b,c,d]) => a === u && b === v && c === x && d === y));
      cuts.push(bridges.length);
      return { edges, bridges };
    });
    // 同一组图元无论顺序，都必须在孔内保留竖条并形成两条切口。
    assert.ok(cuts.includes(2) && cuts.every(n => n === 1 || n === 2), route);
    const single = outlines.filter(r => r.bridges.length === 1);
    assert.equal(single.length, 3);
    for (const { edges, bridges } of single) {
      assert.equal(edges.length, 107);
      assert.equal(Math.abs(bridges[0][1]), 117978);
    }
    // 正式表逐纳米保留外边界及孔的切口，光圈复用仅发生在出图阶段。
    assert.deepEqual(single.map(r => [Math.max(...r.edges.map(e => e[0])), r.bridges[0][2]]).sort(),
      [[5595280, 800000], [5595281, 800000], [5595283, 800003]]);
    const files = exportFormalLayers(p, projectToGerberFiles, route);
    const top = files.find(f => f.name.endsWith(".GTL")).data.toString();
    const flashes = new Map();
    let aperture;
    for (const line of top.split(/\r?\n/)) {
      const select = /^(?:G54)?D([1-9]\d+)\*/.exec(line);
      if (select) aperture = select[1];
      const flash = /X(-?\d+)Y(-?\d+)D03\*/.exec(line);
      if (flash) {
        assert.ok(aperture);
        assert.equal(+flash[2], -10000000);
        assert.ok(!flashes.has(+flash[1]));
        flashes.set(+flash[1], aperture);
      }
    }
    assert.deepEqual([...flashes.keys()].sort(), [10000000, 20000000, 30000000, 40000000, 50000000]);
    // KiCad GERBER_PLOTTER 的 polyCompare 允许同序顶点每轴相差至多 2 nm。
    assert.equal(flashes.get(10000000), flashes.get(20000000));
    assert.notEqual(flashes.get(10000000), flashes.get(50000000));
    assert.equal(flashes.get(30000000), flashes.get(40000000));
    assert.equal(new Set(flashes.values()).size, 3);
    const shapes = outlines.map(r => r.edges.map(e => e.join(",")).sort().join("|"));
    routes.push([...new Set(shapes)].sort());
  }
  if (routes.length === 2) assert.deepEqual(routes[0], routes[1]);
});

for (const route of ["lite", "v5"]) {
  test(`${route} 旧网号与区网名冲突时，两个岛和条件铜环都使用显式网名`, {
    skip: !process.env.KICAD100_LITE_ROOT || (route === "v5" && !process.env.HQPCB_CLI),
  }, t => {
    const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
    const { convertKicadForGerber } = require(path.join(dist, "src/kicad/convert"));
    const { loadProject } = require(path.join(dist, "orm"));
    const { projectToGerberFiles } = require(path.join(dist, "src/export/toGerbv"));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "zone-net-name-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const via = (x, id) => `(via (at ${x} 3) (size 0.6) (drill 0.3) (layers "F.Cu" "B.Cu")
      (remove_unused_layers yes) (keep_end_layers yes) (net ${id}))`;
    // 两条网的孔都与实铜相交，只有同网孔应在内层闪绘。无网和新网都不能借用旧号。
    let actual;
    for (const [input, expected, xs] of [
      ['(net 2) (net_name "GND")', "GND", [3,9]],
      ['(net 1) (net_name "AUX")', "AUX", [5]],
      ['(net 1) (net_name "NEW")', "NEW", []],
      ['(net 1) (net_name "")', "", []],
      ["(net 1)", "GND", [3,9]],
    ]) {
      const stem = path.join(dir, String(input.length) + expected);
      const kicadPath = stem + ".kicad_pcb";
      const hqpcbxPath = stem + ".hqpcbx";
      fs.writeFileSync(kicadPath, `(kicad_pcb (version 20211014) (generator pcbnew)
        (layers (0 "F.Cu" signal) (1 "In1.Cu" signal) (2 "In2.Cu" signal) (31 "B.Cu" signal))
        (setup) (net 0 "") (net 1 "GND") (net 2 "AUX")
        ${via(3, 1)} ${via(5, 2)} ${via(9, 1)}
        (zone ${input} (layer "In1.Cu") (filled_areas_thickness no)
          (connect_pads (clearance 0.2)) (fill yes (thermal_gap 0.4) (thermal_bridge_width 0.25))
          (polygon (pts (xy 0 0) (xy 12 0) (xy 12 8) (xy 0 8)))
          (filled_polygon (pts (xy 1 1) (xy 6 1) (xy 6 6) (xy 1 6)))
          (filled_polygon (island) (pts (xy 8 2) (xy 10 2) (xy 10 5) (xy 8 5)))))`);
      if (route === "lite") convertKicadForGerber({ kicadPath, hqpcbxPath });
      else execFileSync(process.env.HQPCB_CLI, ["convert", kicadPath, hqpcbxPath], { timeout: 60000 });
      const project = loadProject(hqpcbxPath);
      const copper = inspectCopper(project);
      assert.equal(copper.regions, 2);
      actual ??= copper.sha256;
      assert.equal(copper.sha256, actual);
      const id = +project.rows("copper_pour")[0].net_id;
      const name = id ? project.rows("constraint_net").find(r => +r.id === id).netname : "";
      assert.equal(name, expected, input);
      const inner = exportFormalLayers(project, projectToGerberFiles, route).find(f => f.name.endsWith(".G1"));
      const centers = [...inner.data.toString().matchAll(/X(-?\d+)Y(-?\d+)D03\*/g)];
      assert.deepEqual(centers.map(m => [+m[1], +m[2]]).sort(), xs.map(x => [x * 1e6, -3000000]), input);
    }
  });
}
