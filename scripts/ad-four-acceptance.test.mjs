import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createRun, measured, merge, summarize, report } from "./ad-four-acceptance.mjs";

const sample = { label: "F Silk", gold: "text.gbr", exp: "legend.GTO" };
const one = { ...sample, sig: 1, tot: 1.25, sigMax: 1, ok: true, missingExport: false,
  goldSHA256: "f".repeat(64), expSHA256: "a".repeat(64) };
const read = result => measured(result, [sample], () => 1).get(sample.label);
const result = { status: 0, fail: false, dpi: 2540, rows: [one] };

test("a complete measured failure is retained separately from an invalid comparison", () => {
  assert.equal(read(result).passed, true);
  assert.equal(read({ ...result, status: 1, fail: true,
    rows: [{ ...one, sig: 1.0001, ok: false }] }).passed, false);
  for (const extra of [{ error: "parse" }, { status: 2 }, { rows: [] }, { dpi: 1270 }, { fail: true }])
    assert.throws(() => read({ ...result, ...extra }));
  for (const bad of [{ sig: null }, { sig: Infinity }, { sigMax: 2 }, { ok: false }, { missingExport: true },
    { goldSHA256: "" }, { gold: "other.gbr" }, { error: "invalid" }])
    assert.throws(() => read({ ...result, rows: [{ ...one, ...bad }] }));
});

const labels = n => ["Edge", "F Silk", "F Mask", ...Array.from({ length: n - 3 }, (_, i) => "Cu" + i)];
const clean = n => new Map(labels(n).map(label => [label, { sha256: "A", nativeSHA256: "B", sig: 0,
  tot: 0, passed: true, limit: label === "F Silk" ? 1 : 0.05 }]));
function failed(map, label) {
  map.set(label, { ...map.get(label), sha256: "C", sig: 2, tot: 2, passed: false });
}

test("supplemented plots cannot change another layer or switch reference", () => {
  const a = clean(13), b = clean(13);
  failed(a, "F Silk");
  assert.throws(() => merge("AD013", "lite", a, b, "F Mask"));
  assert.equal(merge("AD013", "lite", a, b, "F Silk")[1].supplemented.passed, true);
  b.get("F Silk").nativeSHA256 = "D";
  assert.throws(() => merge("AD013", "lite", a, b, "F Silk"), /原件/);
  assert.throws(() => merge("AD013", "lite", a, null, null, new Map([["F Silk", a.get("F Silk")]])));
});

function fixture() {
  const all = [];
  for (const [id, n] of [["AD013", 13], ["AD024", 17], ["AD032", 17], ["AD048", 19]]) {
    for (const route of ["lite", "v5", "lite_ascii", "v5_ascii"]) {
      const src = clean(n), normal = clean(n);
      const label = id === "AD013" ? "F Silk" : id === "AD032" ? "F Mask" : "Edge";
      if (id !== "AD032" || route.endsWith("ascii")) failed(src, label);
      const edge = label === "Edge";
      all.push(...merge(id, route, src, edge ? null : normal, label,
        edge ? new Map([["Edge", normal.get("Edge")]]) : null));
    }
  }
  return all;
}

test("the independent verdict counts every actual result, never promotes the default verdict", () => {
  const layers = fixture();
  const summary = summarize(layers);
  assert.deepEqual([summary.totals.original.passed, summary.totals.supplemented.passed,
    summary.totals.compatibility.passed], [250, 256, 264]);
  assert(summary.pass);
  assert.match(report({ ...summary, layers }), /250\/264 \| 256\/264 \| 264\/264/);
  for (const route of Object.values(summary.routes)) assert.equal(route.compatibility.passed, 66);
  const first = layers[0];
  first.compatibility = { ...first.compatibility, passed: false, sig: 0.051, tot: 0.051 };
  const fail = summarize(layers);
  assert.equal(fail.pass, false);
  assert.equal(fail.totals.compatibility.passed, 263);
  assert.match(report({ ...fail, layers }), /263\/264/);
  assert.throws(() => summarize(layers.slice(1)), /不完整/);
  assert.throws(() => summarize([...layers, first]), /重复/);
});

test("results cannot enter a source folder, follow a parent symlink into it, or reuse an output", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-accept-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "AD001"));
  fs.symlinkSync(path.join(root, "AD001"), path.join(root, "link"));
  for (const name of ["AD001", "link"])
    assert.throws(() => createRun(root, path.join(root, name, "test")), /样例/);
  createRun(root, path.join(root, "new"));
  assert.throws(() => createRun(root, path.join(root, "new")), /EEXIST/);
});

test("batch entry does not fall through to the ordinary sweep on invalid arguments", async t => {
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const root = process.env.AD100_SAMPLE_ROOT || fileURLToPath(
    new URL("../../PCB_V5/temp-samples/Altium_400plus_2/", import.meta.url));
  if (!fs.existsSync(path.join(root, "run_ad001_four_paths.mjs"))) return t.skip("未安装样例目录");
  // 复制入口到空目录，避免旧版本脚本触发实际样例导入或更新真实报告。
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-four-entry-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  for (const file of ["run_ad001_four_paths.mjs", "run_ad100_dual.mjs",
    "significant_diff_summary.mjs", "ad_fab_layers.mjs"])
    fs.copyFileSync(path.join(root, file), path.join(tmp, file));
  fs.writeFileSync(path.join(tmp, "sheet_origins.json"), "[]");
  const flag = "--four-acceptance";
  for (const args of [[flag], [flag + "=results"], [flag, "results", "--skip-export"],
    [flag, "results", "--sig-silk", "10"], [flag, "results", "--refresh-summary"]]) {
    const proc = spawnSync(process.execPath, ["run_ad001_four_paths.mjs", ...args],
      { cwd: tmp, encoding: "utf8" });
    assert.equal(proc.status, 1);
    assert.match(proc.stderr, /不可叠加其他参数/);
    assert(!fs.existsSync(path.join(tmp, "results")));
    assert(!fs.existsSync(path.join(tmp, "REPORT_OVERALL_INDEX.md")));
  }
});
