#!/usr/bin/env node
"use strict";

// 独立进程中的阻焊顺序对照。只取正式区域及轮廓，生成时不读参考 Gerber。
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const digest = data => createHash("sha256").update(data).digest("hex");

function collect(project, common, shape, views) {
  const owners = views.pinOwners(project);
  const figures = new Map();
  const contours = new Map();
  for (const row of project.rows("area_figure")) {
    const lid = Number(row.layer_id);
    if (lid !== common.MASK_LAYER_TOP && lid !== common.MASK_LAYER_BOTTOM) continue;
    if (+row.figure_type !== 0 || !+row.is_filled || views.isUnplacedOwned(owners, row.id)) continue;
    figures.set(row.id, { id: row.id, lid, outer: [], holes: [] });
  }
  for (const row of project.rows("area_figure_contour")) {
    const figure = figures.get(row.area_figure_id);
    if (!figure) continue;
    const ring = [];
    (common.isHoleContour(+row.contour_type) ? figure.holes : figure.outer).push(ring);
    contours.set(row.id, ring);
  }
  for (const row of project.rows("area_figure_segment")) {
    const ring = contours.get(row.contour_id);
    if (!ring) continue;
    const seg = shape.segFromRow(row, "x1", "y1", "x2", "y2", "cx", "cy", "radius");
    ring.push({ ...seg, order: +row.seq_no });
  }
  const selected = [...figures.values()].filter(f => f.holes.length);
  for (const f of selected) {
    assert.equal(f.outer.length, 1, "expected one outer ring per filled area");
    for (const ring of [...f.outer, ...f.holes]) {
      ring.sort((a, b) => a.order - b.order);
      assert.ok(ring.length >= 3);
      for (const [i, s] of ring.entries()) {
        const next = ring[(i + 1) % ring.length];
        assert.equal(s.st, 1, "this experiment requires linearized regions");
        assert.ok(s.x2 === next.x1 && s.y2 === next.y1, "open contour");
      }
    }
  }
  return selected;
}

function render(lite, project) {
  const load = name => require(path.join(lite, "src", name));
  const sessions = load("export/gerbvSession");
  const common = load("export/gerbvCommon");
  const shape = load("export/gerbvShapeGeometry");
  const views = load("board/objectViews");
  const { projectToGerberFiles } = load("export/toGerbv");
  const baseline = projectToGerberFiles(project, { vendor: "auto" }).files;
  const create = sessions.createGerbvSession;
  const areas = [];
  // 仅在本次同步对照中，将正式环交给同一绘图器。后续遍历跳过已经画过的实体。
  sessions.createGerbvSession = function (proj, opts) {
    const s = create(proj, opts);
    assert.ok(s.fromAltiumVendor && !s.images.size, "expected fresh Altium session");
    const selected = collect(proj, common, shape, views);
    assert.ok(selected.length, "no filled mask with holes");
    for (const f of selected) {
      const image = s.ensure(f.lid);
      assert.equal(typeof image.appendRegionLpc, "function");
      shape.fillRegionWithHoleSegs(image, f.outer[0], f.holes, false, 0, false, { collapseNearCircle: false });
      areas.push({ layer: f.lid, id: f.id, outer: f.outer[0].length, holes: f.holes.map(r => r.length) });
    }
    const done = new Set(selected.map(f => f.id));
    const pending = proj.rows("area_figure").filter(r => !done.has(r.id));
    s.proj = new Proxy(proj, {
      get(target, key) {
        if (key !== "rows") return Reflect.get(target, key);
        return (name, ...args) => name === "area_figure" ? pending : target.rows(name, ...args);
      },
    });
    return s;
  };
  let trial;
  try {
    trial = projectToGerberFiles(project, { vendor: "auto" }).files;
  } finally {
    sessions.createGerbvSession = create;
  }
  assert.ok(areas.length);
  assert.equal(trial.length, baseline.length);
  return { baseline, trial, areas };
}

function main([flag, build, input, out]) {
  if (flag !== "--comparison-only" || !out) {
    throw Error("Usage: ad-mask-order-check.js --comparison-only <lite-build> <hqpcbx> <new-dir>");
  }
  const lite = path.resolve(build);
  const { loadProject } = require(path.join(lite, "orm"));
  const pcb = digest(fs.readFileSync(input));
  const { baseline, trial, areas } = render(lite, loadProject(input));
  const changed = [];
  for (const file of baseline) {
    const other = trial.find(t => t.name === file.name);
    assert.ok(other);
    if (digest(other.data) === digest(file.data)) continue;
    assert.match(file.name, /^Soldermask_(?:Top|Bot|Bottom)\.GBR$/);
    const marked = Buffer.concat([Buffer.from("G04 COMPARISON ONLY - NOT FOR FABRICATION*\n"), other.data]);
    changed.push({ name: file.name, before: digest(file.data), after: digest(marked), marked });
  }
  assert.equal(changed.length, new Set(areas.map(f => f.layer)).size);
  assert.equal(digest(fs.readFileSync(input)), pcb);
  fs.mkdirSync(out);
  for (const f of changed) fs.writeFileSync(path.join(out, f.name + ".txt"), f.marked);
  const files = changed.map(({ name, before, after }) => ({ name, before, after }));
  const manifest = { mode: "comparison-only", pcb, areas, files, unchanged: baseline.length - files.length };
  fs.writeFileSync(path.join(out, "order.json"), JSON.stringify(manifest, null, 2));
}

if (require.main === module) main(process.argv.slice(2));
