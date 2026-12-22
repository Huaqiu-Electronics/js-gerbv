"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { inspectCopper, inspectViaLayers } = require("./check-kicad-copper");

const [board, output, ...options] = process.argv.slice(2);
const { values } = require("node:util").parseArgs({
  args: options,
  options: { "kicad-project": { type: "string" }, "kicad-rules": { type: "string" } },
});
const root = path.resolve(__dirname, "../../PCB_V5");
const dist = path.resolve(process.env.KICAD100_LITE_ROOT || path.join(root, "lite"), "dist");
const cli = process.env.KICAD100_V5_CLI || path.join(root, "cmake-build-release/Runtime/App/HQPCB_CLI");
const { convertKicadForGerber } = require(path.join(dist, "src/kicad/convert"));
const { loadProject } = require(path.join(dist, "orm"));
const { projectToGerberFiles } = require(path.join(dist, "src/export/toGerbv"));

const lite = path.join(output, "lite.hqpcbx");
const v5 = path.join(output, "v5.hqpcbx");
convertKicadForGerber({
  kicadPath: board,
  hqpcbxPath: lite,
  refillZones: { project: values["kicad-project"], rules: values["kicad-rules"] },
});
execFileSync(cli, ["convert", board, v5, "--refill-zones", ...options], {
  stdio: "inherit", env: { ...process.env, DYLD_LIBRARY_PATH: "" },
});

// 两路都重新打开 HQPCBX。先检查正式铜区表、岛与网络关联，再从持久化结果导出。
const projects = [lite, v5].map(file => loadProject(file));
const [a, b] = projects.map(p => ({ ...inspectCopper(p), ...inspectViaLayers(p) }));
for (const field of ["sha256", "baseActualSha256", "netGeometrySha256", "teardropSha256", "viaLayersSha256"]) {
  if (a[field] !== b[field]) throw new Error("两路铜区不一致 " + field);
}
console.log("Copper", a);
for (const [index, name] of ["lite", "v5"].entries()) {
  const folder = path.join(output, name);
  fs.mkdirSync(folder);
  for (const file of projectToGerberFiles(projects[index]).files) {
    fs.writeFileSync(path.join(folder, file.name), file.data);
  }
}
