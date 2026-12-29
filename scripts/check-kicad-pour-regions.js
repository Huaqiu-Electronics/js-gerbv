#!/usr/bin/env node
"use strict";

// Diagnostic only. Stop the regular renderer after CPR1 fills, before traces,
// pads, vias and text are drawn. Never write to the complete Gerber job.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { inspectCopper } = require("./check-kicad-copper");

function renderPours(input, output) {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT ||
    path.join(__dirname, "../../PCB_V5/lite"), "dist");
  const { loadProject } = require(path.join(dist, "orm"));
  const { conductorLayers } = require(path.join(dist, "src/board/layerSpan"));
  const { buildCopperFileNameMap } = require(path.join(dist, "src/export/gerbvCommon"));
  const { createGerbvSession } = require(path.join(dist, "src/export/gerbvSession"));
  const { renderGerbvCopperPours } = require(path.join(dist, "src/export/gerbvCopperPours"));
  const project = loadProject(input);
  const audit = inspectCopper(project);
  const session = createGerbvSession(project);
  assert.equal(session.exportProfile.vendor, "kicad");
  renderGerbvCopperPours(session);
  const names = buildCopperFileNameMap(project, conductorLayers(project), "kicad");
  fs.mkdirSync(output);
  for (const [layer, image] of session.images) {
    if (!session.meta.get(layer)?.conductor) continue;
    const file = names.get(layer);
    assert.ok(file && path.basename(file) === file, "Unmapped copper layer " + layer);
    fs.writeFileSync(path.join(output, file), image.exportRs274x(), { flag: "wx" });
  }
  return audit;
}

if (require.main === module) {
  const [lite, v5, output] = process.argv.slice(2);
  if (!lite || !v5 || !output) throw new Error("Expected lite.hqpcbx v5.hqpcbx new-directory");
  fs.mkdirSync(output);
  const a = renderPours(lite, path.join(output, "lite"));
  const b = renderPours(v5, path.join(output, "v5"));
  assert.deepEqual(a, b, "Different imported copper tables");
  console.log(JSON.stringify(a, null, 2));
}
