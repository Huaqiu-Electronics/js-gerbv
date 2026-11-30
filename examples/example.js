#!/usr/bin/env node
/**
 * js-gerbv 分类示例（同时输出产物 + 预期说明/校验）。
 *
 *   node examples/example.js [outDir] [category...]
 *
 * 每个用例写出：
 *   <stem>.gbr / .png（或 .exc）
 *   <stem>.expected.json   — 预期说明 + checks + verify 结果
 *
 * 汇总：
 *   EXPECTED.md
 *   expected-index.json
 *
 * 目录：
 *   demo/ shapes/ holes/ curves/ strokes/ text/ colors/ layers/ drill/
 */
"use strict";

const path = require("path");
const gerbv = require("../index.js");
const { createCtx } = require("./common.js");

const cats = [
  require("./cats/demo.js"),
  require("./cats/shapes.js"),
  require("./cats/holes.js"),
  require("./cats/curves.js"),
  require("./cats/strokes.js"),
  require("./cats/text.js"),
  require("./cats/colors.js"),
  require("./cats/layers.js"),
  require("./cats/drill.js"),
];

const argv = process.argv.slice(2);
let outDir = path.join(__dirname, "out");
/** @type {string[]} */
const filter = [];
for (const a of argv) {
  if (a.startsWith("-")) continue;
  if (a.includes("/") || a.includes("\\") || a === "out" || a.endsWith("out")) {
    outDir = path.resolve(a);
  } else {
    filter.push(a);
  }
}
outDir = path.resolve(outDir);

const ctx = createCtx(outDir);
const selected =
  filter.length === 0
    ? cats
    : cats.filter((c) => filter.some((f) => c.name === f || c.name.startsWith(f)));

if (!selected.length) {
  console.error("no matching category. available:", cats.map((c) => c.name).join(", "));
  process.exit(1);
}

for (const cat of selected) {
  console.log("→", cat.name);
  cat.run(gerbv, ctx);
}

ctx.writeIndex();

const failed = ctx.failedChecks;
const nExp = ctx.expectedIndex.length;
const nFailCases = ctx.expectedIndex.filter((e) => e.verify && !e.verify.ok).length;

console.log("backend=", gerbv.backend);
console.log("cases=", nExp, "failedCases=", nFailCases, "failedChecks=", failed);
console.log("total", ctx.wrote.length, "files →", outDir);
for (const p of ctx.wrote) console.log("  ", path.relative(outDir, p));

if (nFailCases > 0) {
  console.error("some expected checks failed — see *.expected.json verify section");
  process.exit(1);
}
