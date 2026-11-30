#!/usr/bin/env node
/**
 * 大规模性能基准。
 *
 *   node scripts/bench.js [--scale=1|2|4] [--png] [--out=dir] [--json]
 *
 * 场景覆盖：
 *   flashes          大量同径/多径 flash（光圈去重）
 *   strokes          密集折线网
 *   holes-many       大外环 + 大量互不重叠圆孔（cut-in）
 *   holes-overlap    大量重叠圆孔（union）
 *   curves           大量弧 / 贝塞尔 / 样条描边
 *   mixed-board      近似板级混合图元
 *   drill            大量钻孔
 *   png-*            上述场景的 PNG 栅格（默认中等 DPI；--png 全开）
 *
 * 输出：终端表 + 可选 JSON 报告。
 */
"use strict";

const fs = require("fs");
const path = require("path");
const gerbv = require("../index.js");

function parseArgs(argv) {
  const opts = {
    scale: 1,
    png: false,
    json: false,
    out: path.join(__dirname, "..", "examples", "out", "bench"),
  };
  for (const a of argv) {
    if (a === "--png") opts.png = true;
    else if (a === "--json") opts.json = true;
    else if (a.startsWith("--scale=")) opts.scale = Math.max(1, Number(a.slice(8)) || 1);
    else if (a.startsWith("--out=")) opts.out = path.resolve(a.slice(6));
  }
  return opts;
}

function memMb() {
  const m = process.memoryUsage();
  return {
    rss: +(m.rss / 1048576).toFixed(1),
    heapUsed: +(m.heapUsed / 1048576).toFixed(1),
  };
}

/**
 * @param {string} name
 * @param {() => { meta?: object, export?: () => { name: string, run: () => Buffer|string }[] }} build
 */
function measure(name, build) {
  global.gc && global.gc();
  const mem0 = memMb();
  const t0 = process.hrtime.bigint();
  const built = build();
  const t1 = process.hrtime.bigint();
  const buildMs = Number(t1 - t0) / 1e6;

  /** @type {object[]} */
  const exports = [];
  for (const step of (built.export && built.export()) || []) {
    const s0 = process.hrtime.bigint();
    const buf = step.run();
    const s1 = process.hrtime.bigint();
    const ms = Number(s1 - s0) / 1e6;
    const size = Buffer.isBuffer(buf) ? buf.length : Buffer.byteLength(String(buf));
    exports.push({
      name: step.name,
      ms: +ms.toFixed(2),
      bytes: size,
      kb: +(size / 1024).toFixed(1),
    });
  }

  const mem1 = memMb();
  return {
    name,
    buildMs: +buildMs.toFixed(2),
    meta: built.meta || {},
    exports,
    mem: { before: mem0, after: mem1 },
  };
}

function n(scale, base) {
  return Math.max(1, Math.round(base * scale));
}

/** @param {number} scale */
function scenarios(scale, withPng) {
  /** @type {{ name: string, run: () => ReturnType<typeof measure> }[]} */
  const list = [];

  list.push({
    name: "flashes",
    run: () =>
      measure("flashes", () => {
        const cols = n(scale, 160);
        const rows = n(scale, 120);
        const img = gerbv.createImage({ unit: "mm", precision: 6 });
        img.setLayerColor("#fab005");
        let count = 0;
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            const d = c % 5 === 0 ? 1.2 : 0.8;
            img.addFlashCircle(c * 1.5, r * 1.5, d);
            count++;
          }
        }
        const region = {
          x: -1,
          y: -1,
          width: cols * 1.5 + 2,
          height: rows * 1.5 + 2,
        };
        return {
          meta: { flashes: count, rows, cols },
          export: () => {
            const steps = [
              { name: "exportRs274x", run: () => img.exportRs274x() },
            ];
            if (withPng) {
              steps.push({
                name: "exportPng@72dpi",
                run: () =>
                  img.exportPng({
                    dpi: 72,
                    region,
                    padding: 8,
                    background: "#102a43",
                  }),
              });
            }
            return steps;
          },
        };
      }),
  });

  list.push({
    name: "strokes",
    run: () =>
      measure("strokes", () => {
        const lines = n(scale, 10000);
        const img = gerbv.createImage({ unit: "mm", precision: 6 });
        img.setLayerColor("#51cf66");
        for (let i = 0; i < lines; i++) {
          const y = (i % 200) * 0.4;
          const x0 = Math.floor(i / 200) * 30;
          img.addLine(x0, y, x0 + 25, y + ((i % 3) - 1) * 0.15, 0.2);
        }
        // 额外：多段线弧
        const arcs = n(scale, 500);
        for (let i = 0; i < arcs; i++) {
          const cx = 5 + (i % 40) * 3;
          const cy = 90 + Math.floor(i / 40) * 4;
          img.addArc(cx, cy, cx - 1.2, cy, cx + 1.2, cy, 0.25, i % 2 === 0);
        }
        const region = { x: -2, y: -2, width: 220, height: 140 };
        return {
          meta: { lines, arcs },
          export: () => {
            const steps = [
              { name: "exportRs274x", run: () => img.exportRs274x() },
            ];
            if (withPng) {
              steps.push({
                name: "exportPng@50dpi",
                run: () =>
                  img.exportPng({
                    dpi: 50,
                    region,
                    padding: 4,
                    background: "#102a43",
                  }),
              });
            }
            return steps;
          },
        };
      }),
  });

  list.push({
    name: "holes-many",
    run: () =>
      measure("holes-many", () => {
        // cut-in 对孔数近似 O(n²)，scale=1 用 8×6=48；过大易跑数分钟
        const cols = n(scale, 8);
        const rows = n(scale, 6);
        const img = gerbv.createImage({ unit: "mm", precision: 6 });
        img.setLayerColor("#e8590c");
        const w = cols * 3 + 2;
        const h = rows * 3 + 2;
        const tAdd0 = process.hrtime.bigint();
        const pad = img.addRect(0, 0, w, h);
        let holes = 0;
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            pad.addCircleHole(1.5 + c * 3, 1.5 + r * 3, 1.6);
            holes++;
          }
        }
        const tAdd1 = process.hrtime.bigint();
        pad.endArea();
        const tEnd = process.hrtime.bigint();
        const region = { x: -1, y: -1, width: w + 2, height: h + 2 };
        return {
          meta: {
            holes,
            cols,
            rows,
            addHolesMs: +(Number(tAdd1 - tAdd0) / 1e6).toFixed(2),
            cutInMs: +(Number(tEnd - tAdd1) / 1e6).toFixed(2),
          },
          export: () => {
            const steps = [
              { name: "exportRs274x", run: () => img.exportRs274x() },
            ];
            if (withPng) {
              steps.push({
                name: "exportPng@60dpi",
                run: () =>
                  img.exportPng({
                    dpi: 60,
                    region,
                    padding: 4,
                    background: "#102a43",
                  }),
              });
            }
            return steps;
          },
        };
      }),
  });

  list.push({
    name: "holes-overlap",
    run: () =>
      measure("holes-overlap", () => {
        // union 代价随重叠孔上升；scale=1 用 24
        const count = n(scale, 24);
        const img = gerbv.createImage({ unit: "mm", precision: 6 });
        img.setLayerColor("#d9480f");
        const t0 = process.hrtime.bigint();
        const pad = img.addRect(0, 0, 40, 28);
        for (let i = 0; i < count; i++) {
          const cx = 6 + (i % 8) * 3.5;
          const cy = 6 + Math.floor(i / 8) * 3.5;
          pad.addCircleHole(cx, cy, 4.2);
        }
        const t1 = process.hrtime.bigint();
        pad.endArea();
        const t2 = process.hrtime.bigint();
        const region = { x: -1, y: -1, width: 42, height: 30 };
        return {
          meta: {
            holes: count,
            note: "overlapping → unionHoles+cut-in",
            addHolesMs: +(Number(t1 - t0) / 1e6).toFixed(2),
            cutInMs: +(Number(t2 - t1) / 1e6).toFixed(2),
          },
          export: () => {
            const steps = [
              { name: "exportRs274x", run: () => img.exportRs274x() },
            ];
            if (withPng) {
              steps.push({
                name: "exportPng@72dpi",
                run: () =>
                  img.exportPng({
                    dpi: 72,
                    region,
                    padding: 4,
                    background: "#102a43",
                  }),
              });
            }
            return steps;
          },
        };
      }),
  });

  list.push({
    name: "curves",
    run: () =>
      measure("curves", () => {
        const arcs = n(scale, 1200);
        const bez = n(scale, 600);
        const splines = n(scale, 200);
        const img = gerbv.createImage({ unit: "mm", precision: 6 });
        img.setLayerColor("#7048e8");
        for (let i = 0; i < arcs; i++) {
          const cx = (i % 40) * 4;
          const cy = Math.floor(i / 40) * 4;
          img.addArc(cx, cy, cx - 1.5, cy, cx + 1.5, cy, 0.3, i % 2 === 0);
        }
        for (let i = 0; i < bez; i++) {
          const x = (i % 20) * 6;
          const y = 50 + Math.floor(i / 20) * 5;
          if (i % 2 === 0) img.addBezier2(x, y, x + 2, y + 3, x + 4, y, 0.25);
          else img.addBezier3(x, y, x + 1, y + 4, x + 3, y - 2, x + 5, y, 0.25);
        }
        for (let i = 0; i < splines; i++) {
          const x = (i % 10) * 10;
          const y = 100 + Math.floor(i / 10) * 8;
          const pl = img.createPolyline(x, y, 0.28);
          pl.addPolylineSpline(
            [
              [x + 3, y + 4],
              [x + 6, y - 2],
              [x + 9, y + 3],
            ],
            { degree: 3, steps: 24 }
          );
          pl.endPolyline();
        }
        // 若干曲线封闭区
        const regions = n(scale, 20);
        for (let i = 0; i < regions; i++) {
          const x = 5 + (i % 5) * 18;
          const y = 140 + Math.floor(i / 5) * 16;
          const poly = img.createPolygon(x, y);
          poly
            .addPolygonBezier3(x + 6, y - 4, x + 12, y + 2, x + 8, y + 10)
            .addPolygonBezier3(x + 2, y + 8, x - 2, y + 2, x, y)
            .endArea();
        }
        const region = { x: -2, y: -2, width: 180, height: 220 };
        return {
          meta: { arcs, bez, splines, regions },
          export: () => {
            const steps = [
              { name: "exportRs274x", run: () => img.exportRs274x() },
            ];
            if (withPng) {
              steps.push({
                name: "exportPng@40dpi",
                run: () =>
                  img.exportPng({
                    dpi: 40,
                    region,
                    padding: 4,
                    background: "#102a43",
                  }),
              });
            }
            return steps;
          },
        };
      }),
  });

  list.push({
    name: "mixed-board",
    run: () =>
      measure("mixed-board", () => {
        const pads = n(scale, 4000);
        const traces = n(scale, 2000);
        const pourHoles = n(scale, 24);
        const img = gerbv.createImage({ unit: "mm", precision: 6 });
        img.setLayerColor("#d4b21a");

        // copper pour with holes
        const pour = img.addRect(0, 0, 100, 80);
        for (let i = 0; i < pourHoles; i++) {
          const cx = 8 + (i % 8) * 11;
          const cy = 8 + Math.floor(i / 8) * 12;
          pour.addCircleHole(cx, cy, 4 + (i % 3));
        }
        pour.endArea();

        img.setObjectColor("#fab005");
        for (let i = 0; i < pads; i++) {
          const c = i % 50;
          const r = Math.floor(i / 50);
          img.addFlashCircle(2 + c * 2, 2 + r * 2, i % 7 === 0 ? 1.1 : 0.7);
        }
        img.setObjectColor(null);

        img.setNetColor("#74c0fc");
        for (let i = 0; i < traces; i++) {
          const y = (i % 100) * 0.7;
          const x0 = Math.floor(i / 100) * 20;
          const pl = img.createPolyline(x0, y, 0.25);
          pl.addPolylineLine(x0 + 8, y)
            .addPolylineArc(x0 + 10, y, x0 + 10, y + 1.5, false)
            .addPolylineLine(x0 + 16, y + 1.5)
            .endPolyline();
        }
        img.setNetColor(null);

        const region = { x: -2, y: -2, width: 110, height: 90 };
        return {
          meta: { pads, traces, pourHoles },
          export: () => {
            const steps = [
              { name: "exportRs274x", run: () => img.exportRs274x() },
            ];
            if (withPng) {
              steps.push({
                name: "exportPng@80dpi",
                run: () =>
                  img.exportPng({
                    dpi: 80,
                    region,
                    padding: 8,
                    background: "#0b132b",
                  }),
              });
            }
            return steps;
          },
        };
      }),
  });

  list.push({
    name: "drill",
    run: () =>
      measure("drill", () => {
        const hits = n(scale, 20000);
        const img = gerbv.createImage({ unit: "mm", precision: 6 });
        const diams = [0.3, 0.5, 0.8, 1.0, 1.2];
        for (let i = 0; i < hits; i++) {
          const d = diams[i % diams.length];
          const x = (i % 100) * 1.2;
          const y = Math.floor(i / 100) * 1.2;
          img.addFlashCircle(x, y, d);
        }
        return {
          meta: { hits, tools: diams.length },
          export: () => [
            { name: "exportDrill", run: () => img.exportDrill() },
            { name: "exportRs274x", run: () => img.exportRs274x() },
          ],
        };
      }),
  });

  // 单独的大 PNG 压力（固定开）
  list.push({
    name: "png-dense",
    run: () =>
      measure("png-dense", () => {
        const cols = n(scale, 80);
        const rows = n(scale, 60);
        const img = gerbv.createImage({ unit: "mm", precision: 6 });
        img.setLayerColor("#ffd43b");
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            img.addFlashCircle(c * 1.2, r * 1.2, 0.7);
          }
        }
        // 若干区域
        for (let i = 0; i < n(scale, 10); i++) {
          img
            .addRect(i * 5, rows * 1.2 + 2, 4, 3)
            .addCircleHole(i * 5 + 2, rows * 1.2 + 3.5, 1.5)
            .endArea();
        }
        const region = {
          x: -1,
          y: -1,
          width: cols * 1.2 + 2,
          height: rows * 1.2 + 8,
        };
        return {
          meta: { flashes: cols * rows, regions: n(scale, 10), dpi: 120 },
          export: () => [
            {
              name: "exportPng@120dpi",
              run: () =>
                img.exportPng({
                  dpi: 120,
                  region,
                  padding: 4,
                  background: "#102a43",
                }),
            },
          ],
        };
      }),
  });

  return list;
}

function printTable(results, scale) {
  console.log(`\njs-gerbv bench  backend=${gerbv.backend}  scale=${scale}  node=${process.version}`);
  console.log("-".repeat(88));
  console.log(
    pad("scenario", 18) +
      pad("build(ms)", 12) +
      pad("export", 18) +
      pad("ms", 10) +
      pad("size", 12) +
      "meta"
  );
  console.log("-".repeat(88));
  for (const r of results) {
    const meta = JSON.stringify(r.meta);
    if (!r.exports.length) {
      console.log(
        pad(r.name, 18) + pad(String(r.buildMs), 12) + pad("-", 18) + pad("-", 10) + pad("-", 12) + meta
      );
      continue;
    }
    r.exports.forEach((ex, i) => {
      console.log(
        pad(i === 0 ? r.name : "", 18) +
          pad(i === 0 ? String(r.buildMs) : "", 12) +
          pad(ex.name, 18) +
          pad(String(ex.ms), 10) +
          pad(ex.kb + "KB", 12) +
          (i === 0 ? meta : "")
      );
    });
  }
  console.log("-".repeat(88));
  const totalBuild = results.reduce((s, r) => s + r.buildMs, 0);
  const totalExport = results.reduce(
    (s, r) => s + r.exports.reduce((a, e) => a + e.ms, 0),
    0
  );
  console.log(
    `total build=${totalBuild.toFixed(1)}ms  export=${totalExport.toFixed(1)}ms  rss≈${results[results.length - 1].mem.after.rss}MB`
  );
}

function pad(s, n) {
  const t = String(s);
  return t.length >= n ? t.slice(0, n) : t + " ".repeat(n - t.length);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  fs.mkdirSync(opts.out, { recursive: true });

  console.log(
    `running bench scale=${opts.scale} png=${opts.png ? "on(all)" : "dense-only"} …`
  );

  const sc = scenarios(opts.scale, opts.png);
  /** @type {object[]} */
  const results = [];
  for (const s of sc) {
    process.stdout.write(`  ${s.name}…`);
    const r = s.run();
    results.push(r);
    const ex = r.exports.map((e) => `${e.name}=${e.ms}ms`).join(", ");
    console.log(` build=${r.buildMs}ms ${ex}`);
  }

  printTable(results, opts.scale);

  const report = {
    at: new Date().toISOString(),
    backend: gerbv.backend,
    node: process.version,
    platform: process.platform + "-" + process.arch,
    scale: opts.scale,
    pngAll: opts.png,
    results,
  };
  const jsonPath = path.join(opts.out, `bench-scale${opts.scale}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2) + "\n");
  console.log("wrote", jsonPath);

  // 轻量预期：各场景应在合理时间内完成（随 scale 放宽）
  const budgetBuild = 120000 * opts.scale; // ms
  const budgetExport = 180000 * opts.scale;
  let failed = 0;
  for (const r of results) {
    if (r.buildMs > budgetBuild) {
      console.error(`FAIL ${r.name} build ${r.buildMs}ms > ${budgetBuild}`);
      failed++;
    }
    for (const ex of r.exports) {
      if (ex.ms > budgetExport) {
        console.error(`FAIL ${r.name}/${ex.name} ${ex.ms}ms > ${budgetExport}`);
        failed++;
      }
    }
  }
  if (failed) process.exit(1);
}

main();
