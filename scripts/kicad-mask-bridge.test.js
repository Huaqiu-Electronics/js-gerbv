"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

// 通孔正面开窗与阻焊区相距 0.05 mm，背面没有阻焊区。独立的贴片焊盘保留锡膏。
const source = `(kicad_pcb (version 20240108) (generator pcbnew)
  (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (35 "F.Paste" user)
    (38 "B.Mask" user) (39 "F.Mask" user) (44 "Edge.Cuts" user))
  (setup (pad_to_mask_clearance 0) (solder_mask_min_width 0.2)) (net 0 "")
  (gr_rect (start 0 0) (end 16 12) (stroke (width 0.1) (type default))
    (fill none) (layer "Edge.Cuts"))
  (footprint "Test" (layer "F.Cu") (at 8.45 5)
    (pad "1" thru_hole circle (at 0 0) (size 0.8 0.8) (drill 0.3) (layers "*.Cu" "*.Mask"))
    (pad "2" smd rect (at 4 0) (size 1 1) (layers "F.Cu" "F.Paste" "F.Mask")))
  (zone (net 0) (net_name "") (layer "F.Mask") (uuid "f702093a-8eb9-4ea6-adae-73d919636516")
    (hatch edge 0.5) (connect_pads (clearance 0)) (min_thickness 0.1)
    (fill yes (thermal_gap 0.2) (thermal_bridge_width 0.2))
    (polygon (pts (xy 2 2) (xy 8 2) (xy 8 8) (xy 2 8)))
    (polygon (pts (xy 3 3) (xy 3 4) (xy 4 4) (xy 4 3)))))`;

test("制造重铺合并阻焊区与焊盘开窗，保留岛孔、铜、锡膏和编辑开窗", {
  skip: !process.env.KICAD100_LITE_ROOT || !process.env.KICAD_PYTHON || !process.env.HQPCB_CLI,
}, t => {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { loadProject } = require(path.join(dist, "orm"));
  const { convertKicadPcbToHqpcbx } = require(path.join(dist, "src/kicad/convert"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-mask-bridge-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kicadPath = path.join(dir, "openings.kicad_pcb");
  const hqpcbxPath = path.join(dir, "edit.hqpcbx");
  fs.writeFileSync(kicadPath, source);
  fs.writeFileSync(path.join(dir, "openings.kicad_pro"), "{}");
  execFileSync(process.execPath, [path.join(__dirname, "import-kicad-zones.js"), kicadPath, dir], {
    env: { ...process.env, KICAD100_V5_CLI: process.env.HQPCB_CLI }, timeout: 120000,
  });
  convertKicadPcbToHqpcbx({ kicadPath, hqpcbxPath, refillZones: true });
  const edit = loadProject(hqpcbxPath);
  const padLayers = project => project.rows("pad_geometry").map(r => +r.layer_id).sort((a, b) => a - b);
  assert.deepEqual(padLayers(edit), [0, 0, 1, 1000, 1000, 1001, 1002]);
  for (const route of ["lite", "v5"]) {
    const project = loadProject(path.join(dir, route + ".hqpcbx"));
    assert.deepEqual(padLayers(project), [0, 0, 1, 1002], route);
    assert.equal(project.rows("drill_geometry").length, 1);
    const rings = project.rows("area_figure_contour");
    const faces = project.rows("area_figure").filter(r => r.figure_name === "kicad_mask_zone");
    const groups = faces.map(face => [+face.layer_id,
      ...rings.filter(r => r.area_figure_id === face.id).map(r => +r.contour_type).sort()]);
    assert.deepEqual(groups.sort(), [[1000, 1], [1000, 1, 2], [1001, 1]], route);
  }
  assert.equal(fs.readFileSync(kicadPath, "utf8"), source);
});
