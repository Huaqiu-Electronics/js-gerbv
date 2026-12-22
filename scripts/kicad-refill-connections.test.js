"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { inspectCopper } = require("./check-kicad-copper");

// 异网走线贯穿铜区，左右两岛分别有通孔和贴片。旧缓存故意只有一个小岛。
// 相同的有效连接可以由区规则、封装继承或单焊盘覆盖给出。
function board(mode, footprint = "", through = "", smd = "") {
  return `(kicad_pcb (version 20240108) (generator pcbnew)
    (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
    (setup) (net 0 "") (net 1 "GND") (net 2 "SIG")
    (gr_rect (start 0 0) (end 24 12) (stroke (width 0.1) (type default))
      (fill none) (layer "Edge.Cuts"))
    (footprint "Contacts" (layer "F.Cu") (at 6 6) ${footprint}
      (pad "1" thru_hole circle (at 0 0) (size 2 2) (drill 0.8)
        (layers "*.Cu" "*.Mask") (net 1 "GND") ${through})
      (pad "2" smd rect (at 12 0) (size 2 2) (layers "F.Cu") (net 1 "GND") ${smd}))
    (segment (start 12 1) (end 12 11) (width 0.5) (layer "F.Cu") (net 2))
    (zone (net 1) (net_name "GND") (layer "F.Cu")
      (uuid "2ce813f5-38cb-4bf0-9498-2ea8a321af70") (hatch edge 0.5)
      (connect_pads ${mode} (clearance 0.2)) (min_thickness 0.15)
      (fill yes (thermal_gap 0.4) (thermal_bridge_width 0.3) (island_removal_mode 1))
      (polygon (pts (xy 2 2) (xy 22 2) (xy 22 10) (xy 2 10)))
      (filled_polygon (layer "F.Cu") (pts (xy 3 3) (xy 4 3) (xy 4 4) (xy 3 4)))))`;
}

test("显式重铺按通孔和贴片的有效连接成面，重开两路工程仍保留同区双岛", {
  skip: !process.env.KICAD_PYTHON || !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI,
}, t => {
  const { loadProject } = require(path.resolve(process.env.KICAD100_LITE_ROOT, "dist/orm"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-refill-connections-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "contacts.kicad_pcb");
  function convert(name, source) {
    fs.writeFileSync(file, source);
    const out = path.join(dir, name);
    execFileSync(process.env.KICAD_PYTHON, [
      path.join(__dirname, "import-kicad-zones.py"), file, out, "--standalone",
    ], { env: { ...process.env, KICAD100_V5_CLI: process.env.HQPCB_CLI }, stdio: "pipe" });
    assert.equal(fs.readFileSync(file, "utf8"), source);
    return ["lite", "v5"].map(route => {
      const audit = inspectCopper(loadProject(path.join(out, route + ".hqpcbx")));
      assert.deepEqual([audit.pours, audit.actual, audit.regions], [1, 1, 2], name + " " + route);
      const copper = fs.readFileSync(path.join(out, route, "CopperTop.GTL"), "utf8");
      return { geometry: audit.netGeometrySha256, copper };
    });
  }

  const thermal = convert("thermal", board(""));
  const full = convert("full", board("yes"));
  const none = convert("none", board("no"));
  const mixed = convert("through-only", board("thru_hole_only"));
  for (const route of [0, 1]) {
    const variants = [thermal, full, none, mixed].map(pair => pair[route]);
    assert.equal(new Set(variants.map(v => v.geometry)).size, 4);
    assert.equal(new Set(variants.map(v => v.copper)).size, 4);
  }
  // 封装直连，通孔独立指定热连接，贴片继承封装。区的缺省连接在此无效。
  assert.deepEqual(convert("overrides", board("no", "(zone_connect 2)", "(zone_connect 1)")), mixed);
  // 反向覆盖，通孔继承封装热连接，贴片独立指定直连。
  assert.deepEqual(convert("smd", board("yes", "(zone_connect 1)", "", "(zone_connect 2)")), mixed);
});
