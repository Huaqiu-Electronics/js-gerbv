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
function contacts(x, id, mode, footprint = "", through = "", smd = "",
  { layers = '(layer "F.Cu")', islandMode = 1 } = {}) {
  return `(footprint "Contacts" (layer "F.Cu") (at ${x + 6} 6) ${footprint}
      (pad "1" thru_hole circle (at 0 0) (size 2 2) (drill 0.8)
        (layers "*.Cu" "*.Mask") (net 1 "GND") ${through})
      (pad "2" smd rect (at 12 0) (size 2 2) (layers "F.Cu") (net 1 "GND") ${smd}))
    (segment (start ${x + 12} 1) (end ${x + 12} 11) (width 0.5) (layer "F.Cu") (net 2))
    (zone (net 1) (net_name "GND") ${layers}
      (uuid "${id}") (hatch edge 0.5)
      (connect_pads ${mode} (clearance 0.2)) (min_thickness 0.15)
      (fill yes (thermal_gap 0.4) (thermal_bridge_width 0.3) (island_removal_mode ${islandMode}))
      (polygon (pts (xy ${x + 2} 2) (xy ${x + 22} 2) (xy ${x + 22} 10) (xy ${x + 2} 10)))
      (filled_polygon (layer "F.Cu") (pts (xy ${x + 3} 3) (xy ${x + 4} 3) (xy ${x + 4} 4) (xy ${x + 3} 4))))`;
}

const left = "2ce813f5-38cb-4bf0-9498-2ea8a321af70";
const right = "24e66399-e15b-4cc6-8264-cdc2a7a4a05b";

function layout(width, ...sections) {
  return `(kicad_pcb (version 20240108) (generator pcbnew)
    (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (44 "Edge.Cuts" user))
    (setup) (net 0 "") (net 1 "GND") (net 2 "SIG")
    (gr_rect (start 0 0) (end ${width} 12) (stroke (width 0.1) (type default))
      (fill none) (layer "Edge.Cuts"))
    ${sections.join("\n")})`;
}

function board(...settings) {
  return layout(24, contacts(0, left, ...settings));
}

const integration = {
  skip: !process.env.KICAD_PYTHON || !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI,
};

function importer(t, options = {}) {
  const { loadProject } = require(path.resolve(process.env.KICAD100_LITE_ROOT, "dist/orm"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-refill-connections-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "contacts.kicad_pcb");
  return (name, source, inspect) => {
    fs.writeFileSync(file, source);
    const out = path.join(dir, name);
    execFileSync(process.env.KICAD_PYTHON, [
      path.join(__dirname, "import-kicad-zones.py"), file, out, "--standalone",
    ], { env: { ...process.env, ...options, KICAD100_V5_CLI: process.env.HQPCB_CLI }, stdio: "pipe" });
    assert.equal(fs.readFileSync(file, "utf8"), source);
    return ["lite", "v5"].map(route =>
      inspect(loadProject(path.join(out, route + ".hqpcbx")), route, out));
  };
}

test("整板重铺得到空区时不再单区补铺，相邻同网热连接双岛保留", integration, t => {
  // 旧缓存故意带铜。全覆盖的禁布区应清掉左区，保留右区的两个实际岛。
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-empty-fill-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const reject = path.join(dir, "unexpected.py");
  fs.writeFileSync(reject, 'raise SystemExit("unexpected second fill")\n');
  const run = importer(t, { KICAD_FILL_MISSING_PY: reject });
  const keepout = `(zone (net 0) (net_name "") (layer "F.Cu")
    (uuid "9d9e4365-fc37-4c23-a360-81282e0417b9") (hatch edge 0.5)
    (connect_pads (clearance 0)) (min_thickness 0.15)
    (keepout (tracks allowed) (vias allowed) (pads allowed) (copperpour not_allowed) (footprints allowed))
    (polygon (pts (xy 1 1) (xy 23 1) (xy 23 11) (xy 1 11))))`;
  const source = layout(48, contacts(0, left, ""), contacts(24, right, "thru_hole_only"), keepout);
  const results = run("empty", source, (project, route) => {
    const audit = inspectCopper(project);
    assert.deepEqual([audit.pours, audit.baseRegions, audit.actual, audit.regions], [2, 2, 1, 2], route);
    const base = project.rows("copper_pour").find(row => Number(row.min_x) === 2000000);
    assert.ok(base, route);
    const actual = project.rows("copper_pour_geometry").filter(g =>
      g.pour_id === base.id && g.geom_role === "ACTUAL");
    assert.ok(!project.rows("copper_pour_region").some(r => actual.some(g => g.id === r.geometry_id)));
    return audit.netGeometrySha256;
  });
  assert.equal(results[0], results[1]);
});

test("显式重铺按通孔和贴片的有效连接成面，重开两路工程仍保留同区双岛", integration, t => {
  const run = importer(t);
  function convert(name, source) {
    return run(name, source, (project, route, out) => {
      const audit = inspectCopper(project);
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

test("禁连贴片一侧的孤岛按导入时的移除规则处理，覆盖为热连后恢复双岛", integration, t => {
  const run = importer(t);
  function convert(name, mode, smd, islandMode, regions) {
    const source = board(mode, "", "(zone_connect 1)", smd, { islandMode });
    const routes = run(name, source, (project, route, out) => {
      const audit = inspectCopper(project);
      assert.deepEqual([audit.pours, audit.baseRegions, audit.actual, audit.regions],
        [1, 1, 1, regions], name + " " + route);
      if (regions === 1) {
        // 夹具中分隔走线在 x = 12 mm。检查实际保留的是通孔一侧，排除删错岛。
        const actual = project.rows("copper_pour_geometry").find(g => g.geom_role === "ACTUAL");
        const island = project.rows("copper_pour_region").find(r => r.geometry_id === actual.id);
        const contours = new Set(project.rows("copper_pour_contour")
          .filter(c => c.region_id === island.id).map(c => c.id));
        const edges = project.rows("copper_pour_segment").filter(s => contours.has(s.contour_id));
        assert.ok(edges.length && edges.every(s => s.x1 < 12_000_000 && s.x2 < 12_000_000));
      }
      return {
        geometry: audit.netGeometrySha256,
        copper: fs.readFileSync(path.join(out, route, "CopperTop.GTL"), "utf8"),
      };
    });
    assert.equal(routes[0].geometry, routes[1].geometry);
    return routes;
  }

  // 左侧通孔始终热连。只有右侧贴片禁连时，右岛才失去连接。
  const keep = convert("keep", "no", "", 1, 2);
  const remove = convert("remove", "no", "", 0, 1);
  assert.deepEqual(convert("pad-none", "", "(zone_connect 0)", 0, 1), remove);
  const restored = convert("pad-thermal", "no", "(zone_connect 1)", 0, 2);
  assert.deepEqual(restored, convert("thermal", "", "", 1, 2));
  for (const route of [0, 1]) {
    for (const key of ["geometry", "copper"]) {
      assert.equal(new Set([keep, remove, restored].map(pair => pair[route][key])).size, 3);
    }
  }
});

// 按正式外键取单个铜区的整棵几何树，保留 BASE 和 ACTUAL 的对应关系。
// 不依赖数据库分配的行号、区顺序或岛顺序，也不按坐标反推归属。
function zoneAudits(project) {
  return project.rows("copper_pour").map(pour => {
    const tables = { copper_pour: [pour] };
    let parents = new Set([pour.id]);
    for (const [table, key] of [["geometry", "pour_id"], ["region", "geometry_id"],
      ["contour", "region_id"], ["segment", "contour_id"]]) {
      const name = "copper_pour_" + table;
      const rows = project.rows(name).filter(row => parents.has(row[key]));
      tables[name] = rows;
      parents = new Set(rows.map(row => row.id));
    }
    const audit = inspectCopper({ rows: name => tables[name] ?? project.rows(name) });
    assert.deepEqual([audit.pours, audit.actual], [1, 1]);
    return { layer: Number(pour.layer_id), audit };
  });
}

function perZone(project) {
  return zoneAudits(project).map(({ audit }) => {
    assert.equal(audit.regions, 2);
    return audit.netGeometrySha256;
  }).sort();
}

test("同层同网的直连区和热连区各自保留双岛，交换源区顺序不改变归属", integration, t => {
  const run = importer(t);
  const thermal = contacts(0, left, "");
  const full = contacts(24, right, "yes");
  // 分别重铺两个互不相交的区，以独立结果检查同板时的分岛与热桥。
  const a = run("left", layout(48, thermal), perZone);
  const b = run("right", layout(48, full), perZone);
  const expected = a.map((hashes, index) => {
    assert.equal(hashes.length, 1);
    assert.equal(b[index].length, 1);
    return [hashes[0], b[index][0]].sort();
  });
  assert.deepEqual(expected[0], expected[1]);
  assert.deepEqual(run("both", layout(48, thermal, full), perZone), expected);
  assert.deepEqual(run("reversed", layout(48, full, thermal), perZone), expected);
});

test("同一双面铜区按层分岛，仅通孔热连时底层不受顶层贴片覆盖影响", integration, t => {
  const run = importer(t);
  function convert(name, mode, smd = "") {
    // 只有顶层有贯穿铜区的异网走线和贴片，底层只有通孔。
    const source = board(mode, "", "", smd, { layers: '(layers "F&B.Cu")' });
    const routes = run(name, source, (project, route, out) => {
      const zones = zoneAudits(project).sort((a, b) => a.layer - b.layer);
      assert.deepEqual(zones.map(z => [z.layer, z.audit.regions]), [[0, 2], [1, 1]]);
      return zones.map(({ audit }, index) => ({
        geometry: audit.netGeometrySha256,
        gerber: fs.readFileSync(path.join(out, route, ["CopperTop.GTL", "CopperBottom.GBL"][index]), "utf8"),
      }));
    });
    assert.deepEqual(routes[0].map(z => z.geometry), routes[1].map(z => z.geometry));
    return routes;
  }
  const thermal = convert("thermal", "");
  const mixed = convert("through-only", "thru_hole_only");
  const full = convert("full", "yes");
  for (const route of [0, 1]) {
    for (const key of ["geometry", "gerber"]) {
      assert.notEqual(thermal[route][0][key], mixed[route][0][key]);
      assert.equal(thermal[route][1][key], mixed[route][1][key]);
      assert.notEqual(full[route][1][key], mixed[route][1][key]);
    }
  }
  // 通孔仍按区规则热连，贴片覆盖只恢复顶层热桥。
  assert.deepEqual(convert("pad-override", "thru_hole_only", "(zone_connect 1)"), thermal);
});
