#!/usr/bin/env node
"use strict";

// Read only the two imported projects and their active font configuration.
// Neither the reference plot nor the comparison score participates in selection.
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

function fileHash(file) {
  return createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

// The same file may carry many weights. Keep the entire Fontconfig index,
// including the named instance in the high bits. Report the physical face.
function scanFace(file, index) {
  const format = "%{index}\t%{family}\t%{style[0]}\t%{weight}\t%{fontversion}\n";
  const rows = execFileSync("fc-scan", ["-f", format, file], { encoding: "utf8" });
  const row = rows.split("\n").find(line => line.startsWith(index + "\t"));
  if (!row) throw new Error(`Fontconfig index ${index} not found in ${file}`);
  const [, family, style, weight, fontversion] = row.split("\t");
  return { file: fs.realpathSync(file), sha256: fileHash(file), index,
    families: family.split(","), style, weight, fontversion };
}

function inspect(project, resolver, scan = scanFace) {
  const copper = new Set(project.rows("layer").filter(l => Number(l.is_conductor) === 1)
    .map(l => l.layer_id));
  const requests = new Map();
  for (const row of project.rows("graphic_label")) {
    if (!copper.has(row.layer_id) || !Number(row.is_inverted) || !Number(row.is_use_ttfonts)) continue;
    const family = row.font_family.trim();
    const style = { bold: !!Number(row.is_bold), italic: !!Number(row.is_italic) };
    const request = { layer: row.layer_id, family, ...style };
    const key = JSON.stringify([request, row.font_id]);
    if (requests.has(key)) {
      requests.get(key).count++;
      continue;
    }
    const embedded = resolver.resolveProjectFontFile(project, {
      fontId: Number(row.font_id), family, ...style,
    });
    const plot = embedded ? { file: embedded, faceIndex: 0 }
      : resolver.resolveKicadPlotFont(family, style);
    if (!plot.file) throw new Error(`No KiCad plot font for ${family}`);
    const face = scan(plot.file, plot.faceIndex);
    // Exact names are an audit observation only. Never infer an optical size
    // from a prefix, change the chosen style or inject a replacement family.
    const exactFamily = face.families.some(f => f.toLowerCase() === family.toLowerCase());
    requests.set(key, { ...request, count: 1, source: embedded ? "project" : "fontconfig",
      exactFamily, face });
  }
  return [...requests.values()].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

if (require.main === module) {
  const files = process.argv.slice(2);
  if (files.length !== 2) throw new Error("Expected lite.hqpcbx v5.hqpcbx");
  const lite = process.env.KICAD100_LITE_ROOT || path.resolve(__dirname, "../../PCB_V5/lite");
  const dist = path.resolve(lite, "dist");
  const { loadProject } = require(path.join(dist, "orm"));
  const resolver = require(path.join(dist, "src/export/cjkFont"));
  const [liteFaces, v5Faces] = files.map(file => inspect(loadProject(path.resolve(file)), resolver));
  const config = process.env.FONTCONFIG_FILE;
  console.log(JSON.stringify({ config, configSha256: config ? fileHash(config) : null,
    lite: liteFaces, v5: v5Faces }, null, 2));
  assert.deepEqual(liteFaces, v5Faces, "Copper knockout font declarations or selections differ");
}

module.exports = { inspect };
