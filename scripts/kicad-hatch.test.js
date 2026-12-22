"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

// 同一图形在两层使用不同填充。负坐标和非整周期原点检验网格相位。
const source = `(kicad_pcb (version 20260206) (generator "pcbnew")
  (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (5 "F.SilkS" user) (7 "B.SilkS" user))
  (setup) (net 0 "")
  (gr_poly (pts (xy -2.45 -2.25) (xy 2.35 -2.25) (xy 2.35 2.15) (xy -2.45 2.15))
    (stroke (width 0.1) (type solid)) (fill hatch) (layer "F.SilkS"))
  (gr_rect (start -2.45 -2.25) (end 2.35 2.15)
    (stroke (width 0.1) (type solid)) (fill reverse_hatch) (layer "B.SilkS"))
  (gr_circle (center 12 6) (end 14 6)
    (stroke (width 0.1) (type solid)) (fill cross_hatch) (layer "F.SilkS"))
  (gr_rect (start 22 1) (end 36 15)
    (stroke (width 0.1) (type solid)) (fill cross_hatch) (layer "F.SilkS"))
  (gr_line (start 26 5) (end 32 5) (stroke (width 0.1) (type solid)) (layer "F.SilkS"))
  (gr_line (start 32 5) (end 32 11) (stroke (width 0.1) (type solid)) (layer "F.SilkS"))
  (gr_line (start 32 11) (end 26 11) (stroke (width 0.1) (type solid)) (layer "F.SilkS"))
  (gr_line (start 26 11) (end 26 5) (stroke (width 0.1) (type solid)) (layer "F.SilkS"))
  (gr_circle (center 12 6) (end 14 6)
    (stroke (width 0.1) (type solid)) (fill no) (layer "B.SilkS")))`;

test("KiCad 网格以板原点为基准，斜线、反向斜线与交叉填充重新打开后仍有独立面和孔", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI
    ? "set KICAD100_LITE_ROOT and HQPCB_CLI to test both importers" : false,
}, t => {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { convertKicadForGerber } = require(path.join(dist, "src/kicad/convert"));
  const { loadProject } = require(path.join(dist, "orm"));
  const { projectToGerberFiles } = require(path.join(dist, "src/export/toGerbv"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-hatch-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kicadPath = path.join(dir, "board.kicad_pcb");
  fs.writeFileSync(kicadPath, source);

  const signatures = ["lite", "v5"].map(mode => {
    const hqpcbxPath = path.join(dir, mode + ".hqpcbx");
    if (mode === "lite") convertKicadForGerber({ kicadPath, hqpcbxPath });
    else execFileSync(process.env.HQPCB_CLI, ["convert", kicadPath, hqpcbxPath], { timeout: 60000 });
    const project = loadProject(hqpcbxPath);
    const figures = project.rows("area_figure");
    assert.ok(figures.every(f => !f.raw_geom_json && !f.fill_options_json));
    const contours = project.rows("area_figure_contour");
    const edges = project.rows("area_figure_segment");
    const files = projectToGerberFiles(project).files;
    return [[1004, "SilkTop.GTO"], [1005, "SilkBottom.GBO"]].map(([layer, name]) => {
      const ids = new Set(figures.filter(f => Number(f.layer_id) === layer).map(f => f.id));
      const loops = contours.filter(c => ids.has(c.area_figure_id));
      const holes = loops.filter(c => Number(c.contour_type) === 2);
      assert.equal(holes.length > 0, layer === 1004);
      const segments = edges.filter(e => loops.some(c => e.contour_id === c.id));
      if (layer === 1004) {
        // 四条线的避让带围成闭环，内部网格必须单独建岛并拥有自己的孔。
        const interior = loops.find(c => {
          if (Number(c.contour_type) !== 1) return false;
          const ring = segments.filter(e => e.contour_id === c.id);
          return ring.length && ring.every(e => e.x1 > 26000000 && e.x1 < 32000000 &&
            e.y1 < -5000000 && e.y1 > -11000000);
        });
        assert.ok(interior);
        assert.ok(holes.some(c => c.area_figure_id === interior.area_figure_id));
      }
      // HQ 的 Y 方向已翻转。检查跨越原点的圆头笔画两条长直边。
      const offsets = segments.filter(e => Math.abs(e.x1 - e.x2) > 3000000)
        .map(e => Number(e.y1) + (layer === 1004 ? -1 : 1) * Number(e.x1));
      assert.ok(offsets.some(v => Math.abs(v) === 70710 || Math.abs(v) === 70711));
      assert.ok(ids.size >= 9);
      const film = files.find(f => f.name === name).data.toString();
      assert.ok(film.includes("G36*"));
      return [ids.size, loops.length, holes.length, segments.length];
    });
  });
  assert.deepEqual(signatures[0], signatures[1]);
});
