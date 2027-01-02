"use strict";
// 每次只处理一个工程的一条通路。此进程不读取样例的 Gerber 目录。
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const os = require("node:os");
const { execFileSync } = require("node:child_process");

const [boards, dest, id, route] = process.argv.slice(2);
if (process.argv.length !== 6 || !/^AD\d{4}$/.test(id) || !/^(lite|v5)(_ascii)?$/.test(route))
  throw Error("boards output ADxxxx lite|lite_ascii|v5|v5_ascii");
const v5 = path.resolve(__dirname, "../../PCB_V5");
const dist = path.resolve(process.env.AD1000_DIST || path.join(v5, "lite/dist"));
const load = file => require(path.join(dist, file));
const { loadProject } = load("orm");
const { projectToGerberFiles } = load("src/export/toGerbv");
const board = path.join(boards, id);
const binary = path.join(board, id + ".PcbDoc");
const source = route.endsWith("_ascii") ? path.join(board, id + "_ASCII.PcbDoc") : binary;
const out = path.resolve(dest, id, route);
const file = path.join(out, "x.hqpcbx");
const sha = bytes => crypto.createHash("sha256").update(bytes).digest("hex");

// 这一批 AD25 作业的名义设备字高由独立源尺寸约束确定，见 ad1000-font-device.cjs。
// 同一作业四路共用配置。已有唯一墨区字格的文字仍按自身量化结果排版。
const jobFont = Object.freeze({ altiumDeviceEm: 1080 });
// 重放时由调用方传入原作业的本地制片日期。缺省保持工程变量，不借用文件修改时间。
const printDate = process.env.AD1000_PRINT_DATE;
// 批量作业要求各制造层独立出片。层集来自工程，不用参考片目录判断哪些层为空。
const overrides = { font: jobFont, altiumIncludeEmptyLayers: true };
if (printDate !== undefined) overrides.altiumPrintDate = printDate;

// ASCII 和部分 V5 工程不携带字库。仅在缺字报错时提供同板 EmbeddedFonts6
// 中该族的字面，逐份校验并记录摘要。绝不借用另一块板或修改工程里的标签。
function plot(project, fonts) {
  const render = () => projectToGerberFiles(project, { vendor: "auto", overrides });
  try { return render(); }
  catch (error) {
    let family = /needs a TTF\/OTF font.*\(family=(.*)\)\./.exec(error.message)?.[1];
    if (!family || /[\\/\0]/.test(family)) throw error;
    const cfb = new (load("src/altium/cfb").AltiumCfb)();
    cfb.open(binary);
    const faces = [];
    load("src/altium/fontScan").parseAltiumEmbeddedFonts(cfb, faces, []);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad1000-font-"));
    const previous = process.env.HQPCB_FONT_DIR;
    try {
      for (;;) {
        const previousCount = Object.keys(fonts).length;
        const matches = faces.filter(face => face.familyName.toLowerCase() === family.toLowerCase());
        for (const face of matches) {
          if (face.faceIndex || !["ttf","otf"].includes(face.format)) continue;
          const hash = sha(face.data);
          if (hash !== face.contentSha256) throw Error("EmbeddedFonts6 checksum mismatch");
          // 有些字体的完整名称本身就是字族名，且没有独立样式名。
          // 这类字面必须按声明的全名查找，重复追加字重会导致文件名与源名称不符。
          // 独立字族的 Regular 也可带 600/900 字重。样式名明确时按族名提供，
          // 不再从数值字重推导一个额外的 Bold 后缀。字库本身的 OS/2 位保持原值。
          const namedFace = (!face.styleName && face.displayName === face.familyName) ||
            (face.styleName === "Regular" && !face.italic);
          const name = namedFace ? family
            : family + (face.weight >= 600 ? " Bold" : "") + (face.italic ? " Italic" : "");
          // EmbeddedFonts6 的族名与显示名是两个独立字段。唯一字面且 AD 样式名为空时，
          // 无样式请求也能按声明的族名定位它。保留 SFNT 字重和斜体，不覆盖多字面族。
          const names = new Set([name]);
          if (matches.length === 1 && !face.styleName) names.add(family);
          for (const key of names) {
            if (Object.hasOwn(fonts, key) && fonts[key] !== hash) throw Error("ambiguous embedded font " + key);
            fonts[key] = hash;
            fs.writeFileSync(path.join(dir, key + "." + face.format), face.data);
          }
        }
        if (Object.keys(fonts).length === previousCount) throw error;
        process.env.HQPCB_FONT_DIR = dir;
        try { return render(); }
        catch (next) {
          family = /needs a TTF\/OTF font.*\(family=(.*)\)\./.exec(next.message)?.[1];
          if (!family || /[\\/\0]/.test(family)) throw next;
          error = next;
        }
      }
    } finally {
      if (previous === undefined) delete process.env.HQPCB_FONT_DIR;
      else process.env.HQPCB_FONT_DIR = previous;
      fs.rmSync(dir, { recursive: true });
    }
  }
}

function exportBoard() {
  const started = Date.now();
  if (fs.existsSync(file)) throw Error("output already exists");
  if (route.startsWith("v5")) {
    const cli = process.env.AD1000_CLI || path.join(v5, "cmake-build-release/Runtime/App/HQPCB_CLI");
    execFileSync(cli, ["convert", source, file], { timeout: 300000 });
  } else {
    load("src/altium/convert").convertAltiumPcbToHqpcbx({ pcbPath: source, hqpcbxPath: file });
  }
  const project = loadProject(file), rows = name => project.rows(name);
  const meta = Object.fromEntries(rows("project_meta").filter(x => /^(altium_(origin_[xy]_au|sheet_[xy]_mm)|gerber_grid_nm)$/.test(x.key))
    .map(x => [x.key, Number(x.value)]));
  const bad = {};
  for (const name of ["area_figure", "copper_pour", "copper_pour_geometry", "pad_geometry", "graphic_path", "trace_path"]) {
    const n = rows(name).filter(x => x.raw_geom_json || x.geom_json || x.fill_options_json).length;
    if (n) bad[name] = n;
  }
  // 属性包也必须检查。仅检查同名顶层列会漏掉转义后的二次 JSON。
  for (const row of rows("copper_pour")) {
    const properties = JSON.parse(row.properties_json || "{}");
    for (const key of ["raw_geom_json", "geom_json", "fill_options_json", "fill_options", "source_copper"]) {
      if (Object.hasOwn(properties, key)) bad[key] = (bad[key] || 0) + 1;
    }
    if (![5, 6].includes(properties.source_kind)) throw Error("unexpected copper source kind");
  }
  if (Object.keys(bad).length) throw Error("unexpected payload " + JSON.stringify(bad));
  const actual = rows("copper_pour_geometry").filter(x => x.geom_role === "ACTUAL");
  const groups = new Map(actual.map(x => [x.id, 0])), regions = new Set();
  for (const row of rows("copper_pour_region")) {
    if (!groups.has(row.geometry_id)) continue;
    groups.set(row.geometry_id, groups.get(row.geometry_id) + 1);
    regions.add(row.id);
  }
  const details = {
    id, route, meta, bad, input: sha(fs.readFileSync(source)), project: sha(fs.readFileSync(file)),
    suppressed: rows("layer_stack").filter(x => +x.via_suppressed && +x.pin_suppressed).map(x => x.layer_name),
    pinSuppressed: rows("layer_stack").filter(x => +x.pin_suppressed).map(x => x.layer_name),
    viaSuppressed: rows("layer_stack").filter(x => +x.via_suppressed).map(x => x.layer_name),
    pours: rows("copper_pour").length, actual: actual.length, islands: regions.size,
    multi: [...groups.values()].filter(n => n > 1).length,
    actualHoles: rows("copper_pour_contour").filter(x => +x.contour_type === 2 && regions.has(x.region_id)).length,
    fonts: Object.create(null)
  };
  // 铜、阻焊和钢网专项不渲染丝印和机械说明。目标层缺字仍会报错。
  const copperOnly = process.env.AD1000_COPPER_ONLY === "1";
  const excludeSilk = copperOnly || process.env.AD1000_EXCLUDE_SILK_LABELS === "1";
  const silkOnly = process.env.AD1000_SILK_ONLY === "1";
  const overlays = new Set((process.env.AD1000_SILK_FILMS || "GTO,GBO").split(","));
  if (silkOnly && [...overlays].some(key => !["GTO", "GBO"].includes(key))) throw Error("invalid overlay");
  if (silkOnly && excludeSilk) throw Error("conflicting target layers");
  const view = excludeSilk || silkOnly ? Object.create(project) : project;
  if (copperOnly) {
    // 仅铜层专项保留全部导体文字。未渲染文字的非铜文件在下方禁止写出。
    const { LayerType, MAXIMUM_SUB_LAYERS } = load("src/altium/layers");
    const labels = rows("graphic_label");
    const kept = labels.filter(row => {
      const lid = Number(row.layer_id || 0);
      return lid >= LayerType.Conductor1 && lid < LayerType.Conductor1 + MAXIMUM_SUB_LAYERS;
    });
    details.excludedNonCopperLabels = labels.length - kept.length;
    view.rows = name => name === "graphic_label" ? kept : rows(name);
  } else if (silkOnly) {
    const { SILK_LAYER_TOP, SILK_LAYER_BOTTOM } = load("src/export/gerbvCommon");
    const labels = rows("graphic_label");
    // 单面专项须完整保留目标层。另一面缺少字体时，也不能把未排版的一面存成结果。
    const ids = new Set([...overlays].map(key => key === "GTO" ? SILK_LAYER_TOP : SILK_LAYER_BOTTOM));
    const kept = labels.filter(row => ids.has(Number(row.layer_id)));
    details.excludedNonSilkLabels = labels.length - kept.length;
    details.selectedOverlays = [...overlays];
    view.rows = name => name === "graphic_label" ? kept : rows(name);
  } else if (excludeSilk) {
    const { SILK_LAYER_TOP, SILK_LAYER_BOTTOM } = load("src/export/gerbvCommon");
    const { mapAltiumLayerId } = load("src/altium/layers");
    const userLayers = new Set(Array.from({ length: 16 }, (_, i) => mapAltiumLayerId(57 + i, 2)));
    const labels = rows("graphic_label");
    const nonSilk = labels.filter(row => ![SILK_LAYER_TOP, SILK_LAYER_BOTTOM].includes(Number(row.layer_id)));
    const kept = nonSilk.filter(row => !userLayers.has(Number(row.layer_id)));
    details.excludedSilkLabels = labels.length - nonSilk.length;
    details.excludedUserLabels = nonSilk.length - kept.length;
    view.rows = name => name === "graphic_label" ? kept : rows(name);
  }
  details.jobFont = jobFont;
  details.altiumIncludeEmptyLayers = overrides.altiumIncludeEmptyLayers;
  if (printDate !== undefined) details.altiumPrintDate = printDate;
  const { files } = plot(view, details.fonts);
  for (const f of files) {
    // 禁止保存排除了文字的片。允许同一次制造输出再作铜层初筛。
    if (silkOnly && !(f.name === "SilkTop.GTO" && overlays.has("GTO")) &&
        !(f.name === "SilkBottom.GBO" && overlays.has("GBO"))) continue;
    if (excludeSilk && !/^Copper.*\.G(TL|BL|P?[1-9]\d*)$/.test(f.name) &&
        (copperOnly || !/^(Soldermask|Pastemask)_(Top|Bottom)\.GBR$/.test(f.name))) continue;
    if (path.basename(f.name) !== f.name) throw Error("invalid export filename");
    fs.writeFileSync(path.join(out, f.name), f.data);
  }
  details.ms = Date.now() - started;
  fs.writeFileSync(path.join(out, "meta.json"), JSON.stringify(details));
  // 批量回归的可选节省空间模式。仅清理本次新建且已完整出片、记录摘要的工程副本。
  if (process.env.AD1000_DISCARD_PROJECT === "1") fs.unlinkSync(file);
  console.log(id, route, details.islands, details.fonts);
}

fs.mkdirSync(out, { recursive: true });
if (fs.existsSync(path.join(out, "meta.json"))) throw Error("use a new output folder");
try { exportBoard(); }
catch (err) {
  fs.writeFileSync(path.join(out, "error.txt"), err.stack);
  console.error(id, route, err.message.slice(-500));
  process.exitCode = 1;
}
