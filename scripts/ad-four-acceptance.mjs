/** AD 四路专项验收。只由样例批处理显式调用，生成器无需读取参考图形。 */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const hash = data => createHash("sha256").update(data).digest("hex");
const sha = file => hash(fs.readFileSync(file));
const json = file => JSON.parse(fs.readFileSync(file, "utf8"));
const write = (file, data) => fs.writeFileSync(file, data, { flag: "wx" });
const writeJSON = (file, value) => write(file, JSON.stringify(value, null, 2) + "\n");
const routes = ["lite", "v5", "lite_ascii", "v5_ascii"];
const names = ["二进制 Lite", "二进制 V5", "ASCII Lite", "ASCII V5"];
const stages = ["original", "supplemented", "compatibility"];
const headings = ["原始输入", "补充输入", "独立兼容"];
// 固定样例集及最低完整性约束。实际层名、层数和配对来自批量入口的 discoverPairs。
const expected = { AD013: 13, AD024: 17, AD032: 17, AD048: 19 };
const boards = Object.keys(expected);
const sourceName = k => k.endsWith("_ascii") ? "Board_ASCII.PcbDoc" : "Board.PcbDoc";

export function createRun(root, output) {
  const dest = path.join(fs.realpathSync(path.dirname(output)), path.basename(output));
  const rel = path.relative(fs.realpathSync(root), dest);
  if (/^AD\d{3}([/\\]|$)/i.test(rel)) throw Error("不得写入样例工程目录");
  // 必须是新目录，避免读取旧结果或覆盖现有出片。
  fs.mkdirSync(dest);
  return dest;
}

function invoke(exe, args) {
  const result = spawnSync(exe, args, { stdio: "inherit", timeout: 120000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error("无法准备授权输入 " + args.join(" "));
}

function prepare({ root, dist }, dir) {
  const recipe = path.join(root, "AD_four_reopen_20261223");
  const inputs = path.join(dir, "inputs");
  const font = path.join(recipe, "font-input.json");
  invoke(process.env.OLE_PYTHON || "python3", ["-B", path.join(recipe, "prepare_font.py"),
    path.join(root, "AD013"), path.join(inputs, "AD013"), font]);
  invoke(process.execPath, [path.join(recipe, "supplement.cjs"), dist, root, inputs]);
  // 绑定两种格式的输入版本，禁止借用上轮工程或打分数据。
  const fontFiles = json(path.join(recipe, "font-changes.json"));
  const padFile = json(path.join(recipe, "pad-changes.json"));
  const supplements = new Map();
  function register(board, file, record, allowed) {
    const source = path.join(inputs, board, file);
    assert.equal(sha(path.join(root, board, file)), record.source);
    assert.equal(sha(source), record.result);
    supplements.set(board + "/" + file, { source, allowed });
  }
  for (const file of ["Board.PcbDoc", "Board_ASCII.PcbDoc"])
    register("AD013", file, fontFiles[file], "F Silk");
  register("AD032", "Board_ASCII.PcbDoc", padFile, "F Mask");
  const profiles = json(path.join(recipe, "cases.json")).profiles;
  assert.deepEqual([...profiles].sort(), ["AD024", "AD048"]);
  return { supplements, profiles, font: json(font) };
}

function verifyFont(dist, proj, spec) {
  const { resolveProjectFontFile, resolveExactFontFile } = require(path.join(dist, "src/export/cjkFont.js"));
  const [x, y] = spec.anchorAU.map(n => Math.round(n * 2.54));
  const labels = proj.rows("graphic_label").filter(r => r.text === spec.character &&
    +r.origin_x_mm === x && +r.origin_y_mm === y && r.font_family === spec.target);
  assert.equal(labels.length, 1, "授权标签未唯一匹配");
  const opts = { family: spec.target, bold: false, italic: false };
  const face = resolveProjectFontFile(proj, { ...opts, fontId: +labels[0].font_id }) ||
    resolveExactFontFile(spec.target, opts);
  assert.equal(sha(face), spec.fontSHA256, "字库与板内字面不符");
  return spec.fontSHA256;
}

function build(ctx, board, route, source, stage, profile, font) {
  const { apis, dist, cli, dir } = ctx;
  const folder = path.join(dir, stage, board, route);
  const plots = path.join(folder, "Gerber");
  fs.mkdirSync(plots, { recursive: true });
  const project = path.join(folder, "Board.hqpcbx");
  const input = sha(source);
  const sheet = apis.loadAltiumBoard(source).sheet;
  assert(sheet?.valid && sheet.originAu && [sheet.xMm, sheet.yMm].every(Number.isFinite), "缺少图纸原点");
  if (route.startsWith("v5")) ctx.convertV5(source, project, cli);
  else apis.convertAltiumPcbToHqpcbx({ pcbPath: source, hqpcbxPath: project, overwrite: false });
  const pcb = sha(project);
  const proj = apis.loadProject(project);
  const meta = new Map(proj.rows("project_meta").map(r => [r.key, r.value]));
  for (const axis of ["x", "y"])
    assert.equal(Number(meta.get("altium_origin_" + axis + "_au")), sheet.originAu[axis], "原点不一致");
  const fontHash = font ? verifyFont(dist, proj, font) : undefined;
  // 兼容文本与制造输出分别保存，工程只重开一次。原始板框依然通过普通制造文件评分。
  const pair = profile ? ctx.compareProfile(proj, source) : null;
  const { files } = pair?.manufacturing ?? apis.projectToGerberFiles(proj, { vendor: "auto" });
  for (const f of files) {
    assert.equal(path.basename(f.name), f.name);
    assert(!f.data.includes("COMPARISON ONLY"), "制造文件夹不能包含兼容文本");
    write(path.join(plots, f.name), f.data);
  }
  let diagnostic;
  if (pair) {
    diagnostic = path.join(dir, "comparison-only", board, route);
    fs.mkdirSync(diagnostic, { recursive: true });
    assert.equal(pair.comparison.name, "BoardOutline.comparison.txt");
    assert.match(pair.comparison.text, /^G04 COMPARISON ONLY - NOT FOR FABRICATION/);
    write(path.join(diagnostic, pair.comparison.name), pair.comparison.text);
  }
  assert.equal(sha(project), pcb);
  assert.equal(sha(source), input);
  ctx.inputs.push({ board, route, stage, source: path.basename(source), input, pcb, fontHash,
    project: path.relative(dir, project), files: files.length, originAu: sheet.originAu });
  return { board, route, plots, sheet, diagnostic };
}

// 超限允许继续计算，比较器异常、漏层、空结果和不完整的文件摘要直接拒绝。
export function measured(result, pairs, limit) {
  assert(!result.error && [0, 1].includes(result.status), result.error || "比较器异常");
  assert.equal(result.dpi, 2540);
  assert.equal(result.rows.length, pairs.length);
  const byLabel = new Map();
  for (const [i, p] of pairs.entries()) {
    const r = result.rows[i];
    assert(!r.error && !r.missingExport, r.error || "缺少导出层");
    assert.deepEqual([r.label, r.gold, r.exp], [p.label, p.gold, p.exp]);
    assert(!byLabel.has(r.label), "重复制造层");
    for (const digest of [r.goldSHA256, r.expSHA256]) assert.match(digest, /^[0-9a-f]{64}$/);
    assert([r.sig, r.tot].every(n => Number.isFinite(n) && n >= 0));
    assert.equal(r.sigMax, limit(r.label));
    assert.equal(r.ok, r.sig <= r.sigMax);
    byLabel.set(r.label, { file: r.exp, native: r.gold, nativeSHA256: r.goldSHA256,
      sha256: r.expSHA256, sig: +r.sig.toFixed(4), tot: +r.tot.toFixed(4), limit: r.sigMax, passed: r.ok });
  }
  assert.equal(result.fail, [...byLabel.values()].some(r => !r.passed));
  assert.equal(result.status, +result.fail);
  return byLabel;
}

function score(ctx, run, stage) {
  const { board, route, plots, sheet, diagnostic } = run;
  const sample = path.join(ctx.root, board), gerber = path.join(sample, "Gerber");
  const pairs = ctx.discoverPairs(gerber, plots);
  assert.equal(pairs.length, expected[board], "样例制造层不完整 " + board);
  const isTrace = stage === "compatibility";
  const chosen = isTrace ? pairs.filter(p => p.label === "Edge").map(p =>
    ({ ...p, exp: "BoardOutline.comparison.txt" })) : pairs;
  if (isTrace) assert.equal(chosen.length, 1);
  const result = ctx.compareBoard(sample, gerber, isTrace ? diagnostic : plots,
    board + "-" + route + "-" + stage, chosen, isTrace ? { xMm: 0, yMm: 0 } : sheet, ctx.review);
  if (!ctx.comparator) ctx.comparator = result.comparatorSHA256;
  assert.equal(result.comparatorSHA256, ctx.comparator);
  return measured(result, chosen, ctx.sigMaxForLabel);
}

export function merge(board, route, original, alt, allowed, trace) {
  assert.equal(original.size, expected[board]);
  if (alt) assert.equal(alt.size, original.size);
  if (trace) assert(trace.size === 1 && trace.has("Edge"));
  return [...original].map(([label, base]) => {
    const adjusted = alt ? alt.get(label) : base;
    const compat = trace && label === "Edge" ? trace.get(label) : adjusted;
    for (const other of [adjusted, compat]) {
      assert.equal(other.nativeSHA256, base.nativeSHA256, "样例原件变化");
      assert.equal(other.limit, base.limit);
    }
    if (label !== allowed) assert.equal(adjusted.sha256, base.sha256, "非授权层变化 " + label);
    return { board, route, label, original: base, supplemented: adjusted, compatibility: compat };
  });
}

function stats(rows) {
  const result = { count: rows.length };
  for (const key of stages) {
    const sum = field => rows.reduce((n, row) => n + Math.round(row[key][field] * 10000), 0) / 10000;
    result[key] = { passed: rows.filter(r => r[key].passed).length, sig: sum("sig"), tot: sum("tot") };
  }
  return result;
}

export function summarize(rows) {
  const counts = new Map();
  for (const r of rows) {
    assert(boards.includes(r.board) && routes.includes(r.route));
    const key = r.board + "/" + r.route;
    if (!counts.has(key)) counts.set(key, new Set());
    assert(!counts.get(key).has(r.label), "重复计分");
    counts.get(key).add(r.label);
  }
  for (const board of boards) for (const route of routes)
    assert.equal(counts.get(board + "/" + route)?.size, expected[board], "通路不完整");
  const group = (keys, field) => Object.fromEntries(keys.map(k => [k, stats(rows.filter(r => r[field] === k))]));
  return { pass: rows.every(r => r.compatibility.passed), totals: stats(rows),
    boards: group(boards, "board"), routes: group(routes, "route") };
}

export function report(result) {
  const row = (title, r) => "| " + [title, ...stages.map(k => r[k].passed + "/" + r.count),
    ...stages.map(k => r[k].sig.toFixed(4))].join(" | ") + " |";
  return ["# AD 四板四路批量验收", "",
    "独立兼容验收 **" + (result.pass ? "PASS" : "FAIL") + "**。默认成绩只取原始输入。所有面积单位为 mm²。", "",
    "| 板或通路 | 原始通过 | 补充通过 | 兼容通过 | 原始显著差 | 补充显著差 | 兼容显著差 |",
    "|---|---:|---:|---:|---:|---:|---:|",
    ...boards.map(b => row(b, result.boards[b])), ...routes.map((k, i) => row(names[i], result.routes[k])),
    row("四板合计", result.totals), "",
    "013 仅为指定文字提供板内 Arial，032 仅给 ASCII 副本补入同版二进制的三个外扩值。补充列沿用闭合板框。兼容列仅追加 024、048 独立板框文本，可能含不等半径弧或首笔省轴，禁止用于制造。", "",
    "逐层比较样例 Gerber 原件。2540 DPI，四连通域至少 4 像素，丝印上限 1 mm²，其他层上限 0.05 mm²。独立文本已扣除图纸原点。", "",
    "[汇总](summary.json) · [逐层对照](layers.json) · [导入记录](inputs.json)", "",
    "## 原始超限和独立验收超限", "",
    "| 板 | 通路 | 层 | 原始显著差 | 补充显著差 | 兼容显著差 | 限值 | 兼容结果 |",
    "|---|---|---|---:|---:|---:|---:|---|",
    ...result.layers.filter(r => stages.some(k => !r[k].passed)).map(r =>
      "| " + [r.board, names[routes.indexOf(r.route)], r.label, ...stages.map(k => r[k].sig.toFixed(4)),
        r.original.limit, r.compatibility.passed ? "PASS" : "FAIL"].join(" | ") + " |"), ""].join("\n");
}

export async function runAcceptance(options) {
  const { root, cli, dist, python } = options;
  const dir = createRun(root, options.output);
  const review = { results: path.join(dir, "metrics"), cache: path.join(dir, "cache"), python };
  fs.mkdirSync(review.cache);
  const context = { ...options, dir, review, inputs: [],
    compareProfile: require(path.join(dist, "src/export/toGerbv.js")).projectToAltiumProfileComparison };
  const { supplements, profiles, font } = prepare(context, dir);
  const layers = [], cliSHA256 = sha(cli);
  for (const board of boards) for (const route of routes) {
    console.log("========", board, route, "========");
    const file = sourceName(route);
    const main = build(context, board, route, path.join(root, board, file), "original", profiles.includes(board));
    const original = score(context, main, "original");
    const input = supplements.get(board + "/" + file);
    const alt = input && score(context, build(context, board, route, input.source, "supplemented", false,
      input.allowed === "F Silk" ? font : undefined), "supplemented");
    const trace = main.diagnostic && score(context, main, "compatibility");
    layers.push(...merge(board, route, original, alt, input?.allowed, trace));
  }
  assert.equal(sha(cli), cliSHA256);
  assert.equal(context.inputs.length, 22);
  const summary = { ...summarize(layers), generatedAt: new Date().toISOString(), dpi: 2540,
    comparatorSHA256: context.comparator, cliSHA256 };
  writeJSON(path.join(dir, "layers.json"), layers);
  writeJSON(path.join(dir, "inputs.json"), context.inputs);
  writeJSON(path.join(dir, "summary.json"), summary);
  write(path.join(dir, "REPORT.md"), report({ ...summary, layers }));
  for (const [i, k] of stages.entries()) console.log(headings[i], summary.totals[k].passed + "/" + layers.length);
  console.log("独立验收", summary.pass ? "PASS" : "FAIL", path.join(dir, "REPORT.md"));
  return summary;
}
