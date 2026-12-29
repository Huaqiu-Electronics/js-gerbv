"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { inspectCopper, inspectViaLayers } = require("./check-kicad-copper");

const [board, output, ...options] = process.argv.slice(2);
const { values } = require("node:util").parseArgs({
  args: options,
  options: {
    direct: { type: "boolean" }, "kicad-project": { type: "string" },
    "kicad-rules": { type: "string" }, "kicad-plot-date": { type: "string" },
    "kicad-silk-text": { type: "string" },
  },
});
if (values.direct && ["kicad-project", "kicad-rules", "kicad-plot-date", "kicad-silk-text"].some(key => values[key] !== undefined)) {
  throw new Error("--direct cannot be combined with project or refill options");
}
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
  refillZones: values.direct ? false : {
    project: values["kicad-project"], rules: values["kicad-rules"], plotDate: values["kicad-plot-date"],
    silkText: values["kicad-silk-text"],
  },
});
const refillArgs = values.direct ? ["--no-refill-zones"] : ["--refill-zones", ...options];
execFileSync(cli, ["convert", board, v5, ...refillArgs], {
  stdio: "inherit", env: { ...process.env, DYLD_LIBRARY_PATH: "" },
});

// 逐路重开正式表。高密度丝印板的两份工程不必同时常驻内存。
// 临时目录只在二次核验和全部层导出成功后由调用方发布。
function exportRoute(name, filePath, expected) {
  const project = loadProject(filePath);
  const audit = { ...inspectCopper(project), ...inspectViaLayers(project) };
  if (expected) {
    for (const field of ["sha256", "baseActualSha256", "netGeometrySha256", "teardropSha256", "viaLayersSha256"]) {
      if (audit[field] !== expected[field]) throw new Error("两路铜区不一致 " + field);
    }
  }
  const folder = path.join(output, name);
  fs.mkdirSync(folder);
  for (const file of projectToGerberFiles(project).files) {
    fs.writeFileSync(path.join(folder, file.name), file.data);
  }
  return audit;
}
const copper = exportRoute("lite", lite);
exportRoute("v5", v5, copper);
console.log("Copper", copper);
