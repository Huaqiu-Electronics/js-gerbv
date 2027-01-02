/**
 * JS 侧矢量文字：
 * - 默认 Hershey/Newstroke 描边 → addLine（超表字符按 '?'，对齐 Pcbnew）
 * - 显式 fontFile / "system"：opentype 填轮廓
 * - Altium layout 且含非 ASCII：可自动选系统 TTF（中文）
 * - KiCad layout 勿因 ↓ 等非 ASCII 自动切 TTF（否则与金标 Newstroke+'?' 大块 XOR）
 *
 * Hershey 字体数据公有领域（Dr. A. V. Hershey / NBS）。
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const hersheyFutural = require("./hershey-futural.json");
const hersheyNewstroke = require("./hershey-newstroke.json");
const { kicadNewstrokeGlyph } = require("./kicad-newstroke.js");
const allegroStick = require("./allegro-stick.json");
const altiumStrokeFonts = require("./altium-stroke-fonts.json");
const { altiumDeviceOutline } = require("./altium-device-outline.js");
const { altiumFaceDevice } = require("./altium-face-grid.js");
const { variableFontCoordinates, formatVariation } = require("./variable-font.js");
const {
  resolveSystemFont,
  isSystemFontToken,
} = require("./system-font.js");

const DEG2RAD = Math.PI / 180;

/** FreeType 轮廓探测：环境变量或 scripts/ft-glyph-outline（可选，未编译则回落 opentype）。 */
const _ftGlyphCache = new Map();
// UTF-16 代理对按一个 Unicode 标量传给探针。每个工程字面一次收集用到的码点。
const _faceCharacters = new WeakMap();
const _collectionData = new WeakMap();
function extraCharacters(text, group) {
  if (group && !_faceCharacters.has(group)) {
    const unique = new Set();
    for (const row of group) for (const ch of row.text) unique.add(ch);
    _faceCharacters.set(group, [...unique].join(""));
  }
  const codes = new Set();
  for (const ch of text + (_faceCharacters.get(group) || "")) {
    const c = ch.codePointAt(0);
    if (c >= 128 && (c < 8192 || c > 8212) && !(c >= 0xd800 && c <= 0xdfff)) codes.add(c);
  }
  return [...codes].sort((a, b) => a - b);
}
const _ctGlyphCache = new Map();
let _ftProbePath;
let _ctProbePath;
function resolveFtProbe() {
  if (_ftProbePath !== undefined) return _ftProbePath;
  const env = process.env.JSGERBV_FT_PROBE;
  // dist 重装常丢 scripts/；再试 lite/node_modules 与同级 js-gerbv 源码树。
  const cand = [
    env,
    path.join(__dirname, "..", "scripts", "ft-glyph-outline"),
    path.resolve(process.cwd(), "scripts", "ft-glyph-outline"),
    path.resolve(__dirname, "..", "..", "..", "scripts", "ft-glyph-outline"),
    path.resolve(
      __dirname,
      "..",
      "..",
      "..",
      "..",
      "js-gerbv",
      "scripts",
      "ft-glyph-outline",
    ),
  ].filter(Boolean);
  _ftProbePath = null;
  for (const p of cand) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        _ftProbePath = p;
        break;
      }
    } catch (_) {
      /* ignore */
    }
  }
  return _ftProbePath;
}

function resolveCtProbe() {
  if (_ctProbePath !== undefined) return _ctProbePath;
  const env = process.env.JSGERBV_CT_PROBE;
  const cand = [
    env,
    path.join(__dirname, "..", "scripts", "ct-glyph-outline"),
    path.resolve(process.cwd(), "scripts", "ct-glyph-outline"),
  ].filter(Boolean);
  _ctProbePath = null;
  for (const p of cand) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        _ctProbePath = p;
        break;
      }
    } catch (_) {
      /* ignore */
    }
  }
  return _ctProbePath;
}

/**
 * @param {string} fontFile
 * @param {number} ppem
 * @returns {Record<string, {advance:number, commands:object[]}>|null}
 */
const _kicadFtGlyphCache = new Map();
const _kicadFontStyleCache = new Map();
let _kicadFtProbePath;
function resolveKicadFtProbe() {
  if (_kicadFtProbePath !== undefined) return _kicadFtProbePath;
  const env = process.env.JSGERBV_KICAD_FT_PROBE;
  const cand = [
    env,
    path.join(__dirname, "..", "scripts", "ft-kicad-outline"),
    path.resolve(process.cwd(), "scripts", "ft-kicad-outline"),
    path.resolve(__dirname, "..", "..", "..", "scripts", "ft-kicad-outline"),
  ].filter(Boolean);
  _kicadFtProbePath = null;
  for (const p of cand) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        _kicadFtProbePath = p;
        break;
      }
    } catch (_) {
      /* ignore */
    }
  }
  return _kicadFtProbePath;
}

/** KiCad FONTCONFIG::FindFont 仅在匹配字体族且缺少请求的样式时合成。 */
function kicadSyntheticStyles(opts) {
  const family = opts.fontFamily.trim().toLowerCase();
  const boldStyle = /bold|heavy|black|thick|dark/;
  const bold = opts.bold || boldStyle.test(family);
  if (!family || (!bold && !opts.italic)) return [];
  if (!_kicadFontStyleCache.has(opts.fontFile)) {
    const faces = new Map();
    try {
      // 同一文件可能含多个字面或可变字体的命名实例。沿用 fc-scan 的首条同索引记录。
      const lines = execFileSync("fc-scan", [
        "--format", "%{index}\t%{family}\t%{style[0]}\n", opts.fontFile,
      ], { encoding: "utf8", timeout: 2000 }).split("\n");
      for (const line of lines) {
        const [index, families, style] = line.toLowerCase().split("\t");
        if (!families || !style || faces.has(index)) continue;
        faces.set(index, { families: families.split(","), style });
      }
    } catch (_) {
      // 未取得字面样式时保留轮廓原貌。
    }
    _kicadFontStyleCache.set(opts.fontFile, faces);
  }
  const face = _kicadFontStyleCache.get(opts.fontFile).get(String(opts.fontFaceIndex));
  if (!face?.families.some(name => name.startsWith(family))) return [];
  // 与 KiCad 的样式判断顺序一致，Medium / Semibold 等按请求的字重处理。
  const hasBold = !/thin|light|regular|roman|book/.test(face.style) &&
    (/medium|semibold|demibold/.test(face.style) || boldStyle.test(face.style));
  const styles = [];
  if (bold && !hasBold) styles.push("--embolden");
  if (opts.italic && !/italic|oblique|slant/.test(face.style)) styles.push("--italic");
  return styles;
}

/**
 * KiCad OUTLINE_FONT：1152 dpi + FT_LOAD_NO_BITMAP，轮廓按 1 mm 字高给出（Y 向下）。
 * @returns {Record<string, {advance:number, contours:number[][][]}>|null}
 */
function loadKicadFreeTypeGlyphs(fontFile, styles = [], faceIndex = 0) {
  const probe = resolveKicadFtProbe();
  if (!probe || !fontFile) return null;
  const key = `${fontFile}\0${faceIndex}\0${styles.join(",")}`;
  if (_kicadFtGlyphCache.has(key)) return _kicadFtGlyphCache.get(key);
  try {
    const args = [...styles, "--face", String(faceIndex | 0), fontFile];
    const raw = execFileSync(probe, args, {
      maxBuffer: 64 * 1024 * 1024,
    });
    const parsed = JSON.parse(String(raw));
    _kicadFtGlyphCache.set(key, parsed);
    return parsed;
  } catch (_) {
    const fallback = styles.length ? loadKicadFreeTypeGlyphs(fontFile, [], faceIndex) : null;
    _kicadFtGlyphCache.set(key, fallback);
    return fallback;
  }
}

const _kicadShapeCache = new Map();

/** KiCad HarfBuzz 排版：同一字体+字符串的字形与 advance（1 mm 字高，Y 向下）。 */
function loadKicadShapedGlyphs(fontFile, text, styles = [], faceIndex = 0, kerning = "native") {
  const probe = resolveKicadFtProbe();
  if (!probe || !fontFile) return null;
  const key = `${kerning}\0${fontFile}\0${faceIndex}\0${styles.join(",")}\0${text}`;
  if (_kicadShapeCache.has(key)) return _kicadShapeCache.get(key);
  try {
    const args = [...styles, ...(kerning === "advance" ? ["--kern-advance"] : []),
      "--face", String(faceIndex | 0), fontFile, text];
    const raw = execFileSync(probe, args, {
      maxBuffer: 64 * 1024 * 1024,
    });
    const parsed = JSON.parse(String(raw));
    const glyphs = Array.isArray(parsed) ? parsed : null;
    if (!glyphs && kerning === "advance") throw new Error("Invalid --kern-advance output");
    _kicadShapeCache.set(key, glyphs);
    return glyphs;
  } catch (error) {
    if (kerning === "advance") throw error;
    const fallback = styles.length ? loadKicadShapedGlyphs(fontFile, text, [], faceIndex) : null;
    _kicadShapeCache.set(key, fallback);
    return fallback;
  }
}

function loadFreeTypeGlyphs(fontFile, ppem, interpreterArg, targetArg, embolden, font, codes = [], variation = null) {
  const probe = resolveFtProbe();
  if (!probe || !(ppem > 0) || !fontFile) return null;
  const interpreter =
    typeof interpreterArg === "number"
      ? interpreterArg
      : Number(process.env.FT_INTERPRETER || 40) || 40;
  const target =
    typeof targetArg === "number"
      ? targetArg
      : Number(process.env.FT_TARGET || 0) || 0;
  // arguments[4]: embolden 26.6（number 各向同性，或 "x,y" → EmboldenXY）
  const embArg =
    embolden != null && embolden !== ""
      ? embolden
      : process.env.FT_EMBOLDEN || 0;
  const embStr = String(embArg);
  const face = _collectionData.get(font);
  const variationKey = formatVariation(variation);
  const key =
    fontFile +
    ":" +
    ppem +
    ":" +
    interpreter +
    ":" +
    target +
    ":" +
    embStr + ":" + (face?.index ?? "") + ":" + codes.join(",") + ":" + variationKey;
  if (_ftGlyphCache.has(key)) return _ftGlyphCache.get(key);
  try {
    const args = [
      fontFile,
      String(ppem | 0),
      String(interpreter),
      String(target),
    ];
    const embOn =
      embStr.includes(",") ||
      (Number(embStr) || 0) > 0;
    let input;
    if (face || codes.length) {
      // 只在标准输入中发送校验后的字面副本和额外码点，不修改字库或写临时文件。
      const length = face?.bytes.length || 0;
      input = Buffer.allocUnsafe(8 + length + codes.length * 4);
      input.writeUInt32LE(length, 0);
      input.writeUInt32LE(codes.length, 4);
      if (face) face.bytes.copy(input, 8);
      codes.forEach((code, i) => input.writeUInt32LE(code, 8 + length + i * 4));
      args.push(embStr, "--subset");
    } else if (embOn) args.push(embStr);
    const raw = execFileSync(probe, args, {
      input,
      env: variationKey
        ? { ...process.env, JSGERBV_FT_VARIATIONS: variationKey }
        : process.env,
      maxBuffer: 64 * 1024 * 1024,
    });
    const parsed = JSON.parse(String(raw));
    _ftGlyphCache.set(key, parsed);
    return parsed;
  } catch (_) {
    _ftGlyphCache.set(key, null);
    return null;
  }
}

/**
 * CoreText 轮廓（macOS）；无 fpgm 定制字可试，格式同 FreeType probe。
 * @param {string} fontFile
 * @param {number} ppem
 * @param {string} text
 */
function loadCoreTextGlyphs(fontFile, ppem, text) {
  const probe = resolveCtProbe();
  if (!probe || !(ppem > 0) || !fontFile || !text) return null;
  const chars = Array.from(new Set(Array.from(text))).join("");
  if (!chars) return null;
  const key = fontFile + ":ct:" + ppem + ":" + chars;
  if (_ctGlyphCache.has(key)) return _ctGlyphCache.get(key);
  try {
    const raw = execFileSync(probe, [fontFile, String(ppem | 0), chars], {
      maxBuffer: 64 * 1024 * 1024,
    });
    const parsed = JSON.parse(String(raw));
    _ctGlyphCache.set(key, parsed);
    return parsed;
  } catch (_) {
    _ctGlyphCache.set(key, null);
    return null;
  }
}

const _bmGlyphCache = new Map();
let _bmProbePath;
function resolveBmProbe() {
  if (_bmProbePath !== undefined) return _bmProbePath;
  const env = process.env.JSGERBV_BM_PROBE;
  const cand = [
    env,
    path.join(__dirname, "..", "scripts", "ft-bitmap-outline"),
    path.resolve(process.cwd(), "scripts", "ft-bitmap-outline"),
  ].filter(Boolean);
  _bmProbePath = null;
  for (const p of cand) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        _bmProbePath = p;
        break;
      }
    } catch (_) {
      /* ignore */
    }
  }
  return _bmProbePath;
}

/**
 * FreeType mono 位图描边（近似 GDI GGO_BITMAP）。
 * @param {string} fontFile
 * @param {number} ppem
 * @param {string} text
 */
function loadBitmapGlyphs(fontFile, ppem, text) {
  const probe = resolveBmProbe();
  if (!probe || !(ppem > 0) || !fontFile || !text) return null;
  const chars = Array.from(new Set(Array.from(text))).join("");
  if (!chars) return null;
  const key = fontFile + ":bm:" + ppem + ":" + chars;
  if (_bmGlyphCache.has(key)) return _bmGlyphCache.get(key);
  try {
    const raw = execFileSync(probe, [fontFile, String(ppem | 0), chars], {
      maxBuffer: 64 * 1024 * 1024,
    });
    const parsed = JSON.parse(String(raw));
    _bmGlyphCache.set(key, parsed);
    return parsed;
  } catch (_) {
    _bmGlyphCache.set(key, null);
    return null;
  }
}

/** @param {string} [name] */
function resolveStrokeFont(name) {
  const n = String(name || "").toLowerCase().replace(/[\s_-]+/g, "");
  if (n === "futural" || n === "hershey") return hersheyFutural;
  if (n === "allegro" || n === "allegrostick" || n === "stick") return allegroStick;
  // 默认 KiCad Newstroke，与 Pcbnew 描边字对齐
  return hersheyNewstroke;
}

/**
 * Altium 内置 Stroke 字体（Default / Sans Serif / Serif）。
 * 字形与字距来自 Altium 随附 .Fnt（经 altium_monkey 的 altium_stroke_font_data 转写），
 * 不是 Hershey，也不是扫参系数。
 * @param {string} [name]
 * @returns {'default'|'sans'|'serif'}
 */
function resolveAltiumStrokeFace(name) {
  const n = String(name || "")
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
  if (n.includes("serif") && !n.includes("sans")) return "serif";
  if (
    n === "default" ||
    n === "stroke" ||
    n === "altiumstroke" ||
    n === "futural" ||
    n === "hershey"
  ) {
    // Futural 仅作历史别名：Altium Default 才是 AD Stroke Default 的对位字库
    if (n === "futural" || n === "hershey") return "sans";
    return "default";
  }
  // sansserif / strokesans / futural 调用方 → Sans Serif（AD001 主路径）
  return "sans";
}

const ALTIUM_DEFAULT_STROKE_DIVISOR = 6.00194;
const ALTIUM_SANS_SERIF_DIVISOR = 21.0045;
const decodedStrokeGlyphs = new WeakMap();

// 字库的部分顶点只保存了四位小数。原字格含十分格偏移，最小间距
// 1/(10*21.0045) 大于 0.0001，因此重编码相等时原格点唯一。
// 完整精度坐标和不属于此格的坐标原样保留，advance 不参与解码。
function decodeStrokeCoordinate(value, divisor) {
  const grid = Math.round(value * divisor * 10) / 10 / divisor;
  return Math.round(grid * 10000) / 10000 === value ? grid : value;
}

function altiumStrokeGlyph(face, ch) {
  const pack = altiumStrokeFonts.fonts[face] || altiumStrokeFonts.fonts.sans;
  const code = ch.charCodeAt(0);
  const g = pack[String(code)] || pack[String(ordFallback(code))];
  if (!g) return { advance: 0.6, strokes: [] };
  const cached = decodedStrokeGlyphs.get(g);
  if (cached) return cached;
  const divisor = face === "default" ? ALTIUM_DEFAULT_STROKE_DIVISOR : ALTIUM_SANS_SERIF_DIVISOR;
  const strokes = g.strokes.map(stroke => stroke.map(([x, y]) => [
    decodeStrokeCoordinate(x, divisor), decodeStrokeCoordinate(y, divisor),
  ]));
  const glyph = { advance: g.advance, strokes };
  decodedStrokeGlyphs.set(g, glyph);
  return glyph;
}

/**
 * Altium .Fnt 原生行栅格：Default 为 10/6.00194，Sans/Serif 为 32/21.0045。
 * 这里使用字库整数栅格与其 divisor，不用按截图拟合的浮点系数。
 */
function altiumStrokeLineAdvance(face) {
  return face === "default" ? 10 / ALTIUM_DEFAULT_STROKE_DIVISOR : 32 / ALTIUM_SANS_SERIF_DIVISOR;
}

/** 笔画字体一行的上下边界，单位为字形坐标。 */
function altiumStrokeLineYBounds(face, line) {
  let min = Infinity;
  let max = -Infinity;
  let descent = 0;
  for (const char of line) {
    const glyph = altiumStrokeGlyph(face, char);
    // Default.Fnt 的逗号尾笔占两格墨区，行进给下伸量为零。保留尾笔参与
    // 框边对齐和绘制，同行其余字形仍按各自的下伸量决定基线距离。
    const hangingComma = face === "default" && char === ",";
    for (const stroke of glyph.strokes || []) {
      for (const [, y] of stroke) {
        min = Math.min(min, y);
        max = Math.max(max, y);
        if (!hangingComma) descent = Math.max(descent, -y);
      }
    }
  }
  return { min, max, descent };
}

/** 底对齐 .Fnt 文本框的笔画基线。scale 和 strokeWidth 单位为毫米。 */
function altiumFrameBaselines(face, lines, scale, strokeWidth, continuations = new Set()) {
  // .Fnt 大写高度为 Default 6 格、Sans / Serif 21 格。行单元含两侧笔宽和 20% 行间距。
  const capHeight = (face === "default" ? 6 / ALTIUM_DEFAULT_STROKE_DIVISOR : 21 / ALTIUM_SANS_SERIF_DIVISOR) * scale;
  const rowGap = 2 * strokeWidth + 0.2 * (capHeight + 2 * strokeWidth);
  const baselines = new Array(lines.length);
  const last = lines.length - 1;
  let lower = altiumStrokeLineYBounds(face, lines[last]);
  baselines[last] = strokeWidth - (Number.isFinite(lower.min) ? lower.min * scale : 0);
  for (let i = last - 1; i >= 0; i--) {
    const upper = altiumStrokeLineYBounds(face, lines[i]);
    // 硬换行保留完整行单元。段内折行贴合下一行笔画上缘，空行仍保留大写高度。
    const ascent = continuations.has(i + 1) && Number.isFinite(lower.max)
      ? lower.max * scale : Math.max(capHeight, lower.max * scale);
    baselines[i] = baselines[i + 1] + ascent + rowGap + upper.descent * scale;
    lower = upper;
  }
  return baselines;
}

function ordFallback(code) {
  // Altium：缺字按 "?"（与 stroke font data 注释一致）
  return 63;
}

/** @type {Map<string, object>} */
const fontCache = new Map();

/** Hershey 仅覆盖 ASCII 可打印区；Altium/显式 TTF 时其余走轮廓。 */
function needsOutlineFont(text) {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 10 || c === 13) continue; // \n \r
    if (c < 32 || c > 126) return true;
  }
  return false;
}

/**
 * @param {string} text
 * @param {{
 *   height?: number,
 *   charWidth?: number,
 *   strokeWidth?: number,
 *   layoutStrokeWidth?: number, // KiCad 反白笔画字定位用的声明笔宽（毫米）
 *   align?: 'left'|'center'|'right',
 *   valign?: 'baseline'|'bottom'|'center'|'top',
 *   angle?: number,
 *   letterSpacing?: number,
 *   lineGap?: number,
 *   fontFile?: string|boolean, fontFaceIndex?: number,
 *   knockoutMargin?: number,
 * }} [opts]
 */
function normalizeOpts(opts, text) {
  const o = opts || {};
  const height = typeof o.height === "number" && o.height > 0 ? o.height : 1;
  const charWidth =
    typeof o.charWidth === "number" && o.charWidth > 0 ? o.charWidth : height;
  const strokeWidth =
    typeof o.strokeWidth === "number" && o.strokeWidth > 0
      ? o.strokeWidth
      : height * 0.08;
  const align = o.align === "center" || o.align === "right" ? o.align : "left";
  const valign =
    o.valign === "bottom" || o.valign === "center" || o.valign === "top"
      ? o.valign
      : "baseline";
  const angle = typeof o.angle === "number" ? o.angle : 0;
  const letterSpacing =
    typeof o.letterSpacing === "number" ? o.letterSpacing : 0;
  const lineGap = typeof o.lineGap === "number" && o.lineGap > 0 ? o.lineGap : 1.2;
  // 保留调用方写的脸名。resolveStrokeFont("default") 会变成 Hershey 对象，
  // 再 String() 成 "[object Object]"，Altium Default 会被误画成 Sans。
  const strokeFontName = String(o.strokeFont || o.font || "");
  const strokeFont = resolveStrokeFont(strokeFontName);
  // Altium Stroke*：等宽字盒（≈0.82×H）；KiCad 仍走字形自带 advance。
  const fixedAdvance =
    typeof o.fixedAdvance === "number" && o.fixedAdvance > 0
      ? o.fixedAdvance
      : 0;
  const layoutRaw = String(o.layout || o.strokeLayout || "").toLowerCase();
  const layout =
    layoutRaw === "altium"
      ? "altium"
      : layoutRaw === "allegro"
        ? "allegro"
        : "kicad";

  let fontFile = "";
  const raw = o.fontFile;
  const wantSystem = isSystemFontToken(raw);
  const wantAuto = raw == null || raw === "" || wantSystem;
  const preferCjk = needsOutlineFont(text || "");
  // 指定 .Fnt 时按该字库及其缺字规则绘制，不能因一个超表字符更换整段字体。
  const explicitStroke = layout === "altium" && !!o.strokeFont;
  const autoOutline =
    preferCjk && ((layout === "altium" && !explicitStroke) || o.forceOutlineFont === true);

  if (typeof raw === "string" && raw.trim() && !wantSystem) {
    fontFile = path.resolve(raw.trim());
  } else if (wantSystem || (wantAuto && autoOutline)) {
    const sys = resolveSystemFont({ preferCjk: preferCjk || wantSystem });
    if (!sys) {
      throw new Error(
        "addText: no system TTF/OTF found" +
          (preferCjk ? " for CJK" : "") +
          ". Set fontFile to a .ttf/.otf path, or JS_GERBV_FONT."
      );
    }
    fontFile = sys;
  }

  const boxHeight =
    typeof o.boxHeight === "number" && o.boxHeight > 0 ? o.boxHeight : 0;
  const boxWidth =
    typeof o.boxWidth === "number" && o.boxWidth > 0 ? o.boxWidth : 0;
  const altiumDeviceEm =
    typeof o.altiumDeviceEm === "number" && o.altiumDeviceEm > 0
      ? o.altiumDeviceEm
      : 1400;
  const ttfMaxChordMm =
    typeof o.ttfMaxChordMm === "number" && o.ttfMaxChordMm > 0
      ? o.ttfMaxChordMm
      : 0.02;
  const ttfMaxChordDeviceUnits =
    typeof o.ttfMaxChordDeviceUnits === "number" && o.ttfMaxChordDeviceUnits > 0
      ? o.ttfMaxChordDeviceUnits
      : 0;
  const ttfMaxFlatnessDeviceUnits =
    typeof o.ttfMaxFlatnessDeviceUnits === "number" &&
    o.ttfMaxFlatnessDeviceUnits > 0
      ? o.ttfMaxFlatnessDeviceUnits
      : 0;
  // Altium GerberFontParams.ttfSnapDeviceGrid：弦化后吸附到设备栅格。
  const ttfSnapDeviceGrid = o.ttfSnapDeviceGrid === true;
  const ttfUnhintedUseEmCell = o.ttfUnhintedUseEmCell === true;
  // 无/有 fpgm 轮廓缩放：各向同性为底；ScaleX/Y>0 时覆盖对应轴（AD001 各向异性）。
  const ttfUnhintedOutlineScale =
    typeof o.ttfUnhintedOutlineScale === "number" &&
    o.ttfUnhintedOutlineScale > 0
      ? o.ttfUnhintedOutlineScale
      : 1;
  const ttfUnhintedOutlineScaleX =
    typeof o.ttfUnhintedOutlineScaleX === "number" &&
    o.ttfUnhintedOutlineScaleX > 0
      ? o.ttfUnhintedOutlineScaleX
      : 0;
  const ttfUnhintedOutlineScaleY =
    typeof o.ttfUnhintedOutlineScaleY === "number" &&
    o.ttfUnhintedOutlineScaleY > 0
      ? o.ttfUnhintedOutlineScaleY
      : 0;
  const ttfHintedOutlineScale =
    typeof o.ttfHintedOutlineScale === "number" &&
    o.ttfHintedOutlineScale > 0
      ? o.ttfHintedOutlineScale
      : 1;
  const ttfHintedOutlineScaleX =
    typeof o.ttfHintedOutlineScaleX === "number" &&
    o.ttfHintedOutlineScaleX > 0
      ? o.ttfHintedOutlineScaleX
      : 0;
  const ttfHintedOutlineScaleY =
    typeof o.ttfHintedOutlineScaleY === "number" &&
    o.ttfHintedOutlineScaleY > 0
      ? o.ttfHintedOutlineScaleY
      : 0;
  // 无 fpgm 字专用弦长 DU；0=仍用 ttfMaxChordDeviceUnits。
  const ttfUnhintedMaxChordDeviceUnits =
    typeof o.ttfUnhintedMaxChordDeviceUnits === "number" &&
    o.ttfUnhintedMaxChordDeviceUnits > 0
      ? o.ttfUnhintedMaxChordDeviceUnits
      : 0;
  const useFreeTypeHinting = o.useFreeTypeHinting !== false;
  const ttfHoleFill = o.ttfHoleFill === "nolpc" ? "nolpc" : "lpc";
  // auto|freetype|coretext|bitmap|opentype（GerberFontParams.ttfOutlineEngine）
  const eng = String(o.ttfOutlineEngine || "auto").toLowerCase();
  const ttfOutlineEngine =
    eng === "freetype" ||
    eng === "coretext" ||
    eng === "bitmap" ||
    eng === "opentype"
      ? eng
      : "auto";
  const bold = o.bold === true;
  const italic = o.italic === true;
  // embedded 落盘 sha.ttf：调用方传 fontFamily / fontWeight / faceAlreadyBold。
  const fontFamily = String(o.fontFamily || "");
  const fontWeight =
    typeof o.fontWeight === "number" && o.fontWeight > 0 ? o.fontWeight : 0;
  const faceAlreadyBold = o.faceAlreadyBold === true;
  // FreeType 的低 16 位为集合内字面，高 15 位为可变字体命名实例，必须完整传递。
  const fontFaceIndex = layout === "kicad" ? (o.fontFaceIndex ?? 0) : 0;
  if (!Number.isInteger(fontFaceIndex) || fontFaceIndex < 0 || fontFaceIndex > 0x7fffffff) {
    throw new RangeError("Invalid KiCad fontFaceIndex");
  }
  /** Altium 大框注释 bottom 内缩/填距（AD003）；位号框勿开。 */
  const strokeBoxPad = o.strokeBoxPad === true;

  return {
    height,
    charWidth,
    inkSize: o.inkSize,
    altiumInkGroup: o.altiumInkGroup,
    altiumBoldFace: o.altiumBoldFace,
    altiumFaceGroup: o.altiumFaceGroup,
    altiumSingleLineStroke: o.altiumSingleLineStroke === true,
    altiumStrokeOriginAu: o.altiumStrokeOriginAu,
    widthScale: charWidth / height,
    strokeWidth,
    layoutStrokeWidth: layout === "kicad" && o.inverted === true &&
      Number.isFinite(o.layoutStrokeWidth) && o.layoutStrokeWidth > 0
      ? o.layoutStrokeWidth : strokeWidth,
    align,
    valign,
    angle,
    letterSpacing,
    lineGap,
    fontFile,
    fontFaceIndex,
    fontFamily,
    fontWeight,
    faceAlreadyBold,
    strokeFont,
    strokeFontName,
    fixedAdvance,
    layout,
    bold,
    italic,
    strokeBoxPad,
    inverted: o.inverted === true,
    invertedRect: o.invertedRect === true,
    clear: o.clear === true,
    knockoutMargin: Number.isFinite(o.knockoutMargin) && o.knockoutMargin >= 0
      ? o.knockoutMargin : null,
    barcode: o.barcode,
    // 独立存储的框角与字形原点同属板坐标，零坐标也是有效值。
    boxOrigin: Number.isFinite(o.boxOrigin?.x) && Number.isFinite(o.boxOrigin?.y)
      ? o.boxOrigin : null,
    // 先镜像字形再算 knockout 包围盒（mirror(AABB)≠AABB(mirror)）。
    mirrorX: o.mirrorX === true,
    // 正向可选 X=KiROUND；镜像走 trunc(origin−frac)，勿再强制 KiROUND。
    strokeGridMm: Number.isFinite(o.strokeGridMm) && o.strokeGridMm > 0 ? o.strokeGridMm : 0,
    roundGlyphXKi: o.roundGlyphXKi === true,
    boxHeight,
    boxWidth,
    altiumDeviceEm,
    ttfMaxChordMm,
    ttfMaxChordDeviceUnits,
    ttfMaxFlatnessDeviceUnits,
    ttfSnapDeviceGrid,
    ttfUnhintedUseEmCell,
    ttfUnhintedOutlineScale,
    ttfUnhintedOutlineScaleX,
    ttfUnhintedOutlineScaleY,
    ttfHintedOutlineScale,
    ttfHintedOutlineScaleX,
    ttfHintedOutlineScaleY,
    ttfUnhintedMaxChordDeviceUnits,
    ttfOutlineEngine,
    useFreeTypeHinting,
    ttfHoleFill,
    kicadGlyphRegions: o.kicadGlyphRegions,
    kicadKnockoutRegions: o.kicadKnockoutRegions,
  };
}

/**
 * Hershey 迭代用字符：去掉 VS15/VS16（U+FE0E/FE0F）。
 * KiCad stroke 忽略变体选择符；022「©️」= ©+FE0F，若把 FE0F 画成 '?'
 * 会多推约一字宽，B Silk 升到 ~5。
 * @param {string} s
 * @returns {string[]}
 */
function hersheyChars(s) {
  return Array.from(s || "").filter((ch) => ch !== "\uFE0E" && ch !== "\uFE0F");
}

function glyphForHershey(ch, font) {
  // KiCad stroke_font：tab 只推进不描墨；其余缺字才 '?'。
  // 080 版本字尾 tab 若画成 '?'，镜像后落在 JLC 旁 → B Silk file2_only≈0.34。
  // ©（U+00A9）及 Latin-1（U+00A0–00FF，含 é/ü/µ 等）、西里尔（U+0400–04FF）、
  // ⊕⊖⊗（U+2295–2297）已从 KiCad newstroke_font.cpp 解码入 hershey-newstroke.json；
  // 缺字仍回退 '?'（对齐 Pcbnew）。
  if (ch === "\t") return { o: 0, s: [], tab: true };
  // 保险：单独落到 VS 时也不描墨、不占宽。
  if (ch === "\uFE0E" || ch === "\uFE0F") return { o: 0, s: [], tab: true };
  const glyphs = (font || hersheyNewstroke).glyphs || {};
  if (Object.prototype.hasOwnProperty.call(glyphs, ch)) {
    return glyphs[ch];
  }
  if (!font || font === hersheyNewstroke) {
    const glyph = kicadNewstrokeGlyph(ch);
    if (glyph) return glyph;
  }
  return glyphs["?"] || { o: 10, s: [] };
}

/**
 * Hershey/Newstroke 字宽：优先用字形自带 advance（`o`）。
 * KiCad Newstroke 的 `o` = glyphEndX - glyphStartX（与 newstroke_font 首两字节一致）；
 * 旧逻辑用 maxX+minX 抬宽，会把 "r"/"l"/"D" 等字距撑开，行宽累积偏大。
 * @param {{ o?: number, s?: number[][] }} g
 */
function glyphAdvanceHershey(g) {
  if (g.zeroAdvance) return 0;
  const declared = typeof g.o === "number" && g.o > 0 ? g.o : 0;
  if (declared > 0) return declared;
  let minX = Infinity;
  let maxX = -Infinity;
  const strokes = g.s || [];
  for (const flat of strokes) {
    if (!flat) continue;
    for (let i = 0; i + 1 < flat.length; i += 2) {
      const x = flat[i];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) return 10;
  return Math.max(10, maxX - minX);
}

/**
 * KiCad 文本 markup：`_{sub}` / `^{super}` / `~{over}`（可嵌套）。
 * style bit：1=subscript，2=superscript，4=overbar。
 * @param {string} s
 * @param {boolean} requireClosingBrace KiCad 逐行解析，未成对的标记按原文绘制。
 * @returns {{ text: string, style: number }[]}
 */
function parseKicadMarkup(s, requireClosingBrace = true) {
  if (!/[~_^]\{/.test(s)) return s ? [{ text: s, style: 0 }] : [];
  /** @type {{ text: string, style: number }[]} */
  const runs = [];
  // 先配对花括号。未闭合的外层不应吞掉后面独立闭合的上下标。
  const ends = new Map();
  const opens = [];
  for (let j = 0; j < s.length; j++) {
    if (s[j] === "{") opens.push(j);
    else if (s[j] === "}" && opens.length) ends.set(opens.pop(), j);
  }
  let i = 0;
  let buf = "";
  function flush() {
    if (buf) {
      runs.push({ text: buf, style: 0 });
      buf = "";
    }
  }
  while (i < s.length) {
    const c = s[i];
    if ((c === "_" || c === "^" || c === "~") && s[i + 1] === "{" &&
        (!requireClosingBrace || ends.has(i + 1))) {
      flush();
      const bit = c === "_" ? 1 : c === "^" ? 2 : 4;
      const end = ends.get(i + 1) ?? s.length;
      const inner = s.slice(i + 2, end);
      i = end + 1;
      for (const r of parseKicadMarkup(inner, requireClosingBrace)) {
        runs.push({ text: r.text, style: r.style | bit });
      }
    } else {
      buf += c;
      i++;
    }
  }
  flush();
  return runs;
}

const SUPER_SUB_SIZE = 0.8;
const SUB_HEIGHT_OFFSET = 0.15;
const SUPER_HEIGHT_OFFSET = 0.35;
const KICAD_OVERBAR_HEIGHT = 1.23;
const KICAD_OVERBAR_END_TRIM = 0.1;
/** KiCad ARC_HIGH_DEF_MM — TransformOvalToPolygon 弦高误差 */
const ARC_HIGH_DEF_MM = 0.005;
/** KiCad Newstroke 斜体剪切：x −= y_up · (1/8) */
const KICAD_ITALIC_TILT = 1 / 8;
/**
 * KiCad OUTLINE_FONT::m_outlineFontSizeCompensation。
 * 描边字高按帽高；TTF 按全高（含升降部）会偏小，金标再 ×1.4。
 */
const KICAD_OUTLINE_FONT_SIZE_COMPENSATION = 1.4;

/**
 * KiCad TransformOvalToPolygon（ERROR_INSIDE）：圆头 stadium 顶点环（未闭合）。
 * @returns {{x:number,y:number}[]}
 */
function ovalToPolygonRing(x1, y1, x2, y2, width, aError) {
  const iu = 1e6;
  const round = (v) => Math.sign(v) * Math.round(Math.abs(v));
  const radius = Math.trunc(round(width * iu) / 2);
  if (radius <= 0) return [];
  const error = Math.max(1, round(aError * iu));
  let sx = round(x1 * iu);
  let sy = round(y1 * iu);
  const ex = round(x2 * iu);
  const ey = round(y2 * iu);
  let dx = ex - sx;
  let dy = ey - sy;
  if (dx < 0) {
    dx = -dx;
    dy = -dy;
    sx = ex;
    sy = ey;
  }
  // GetArcToSegmentCount uses the full sagitta angle and rounds before alignment to eight.
  const step = Math.min(Math.PI / 4, 2 * Math.acos(Math.max(-1, 1 - error / radius)));
  const numSegs = Math.ceil(Math.round(2 * Math.PI / step) / 8) * 8;
  const segLen = round(Math.hypot(dx, dy));
  const delta = (Math.PI * 2) / numSegs;
  const local = [];
  local.push({ x: segLen, y: radius });
  for (let a = delta / 2; a < Math.PI - 1e-12; a += delta) {
    local.push({ x: segLen + round(radius * Math.sin(a)), y: round(radius * Math.cos(a)) });
  }
  local.push({ x: segLen, y: -radius });
  local.push({ x: 0, y: -radius });
  for (let a = delta / 2; a < Math.PI - 1e-12; a += delta) {
    local.push({ x: round(-radius * Math.sin(a)), y: round(-radius * Math.cos(a)) });
  }
  local.push({ x: 0, y: radius });
  const ang = segLen > 1e-15 ? Math.atan2(dy, dx) : 0;
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  return local.map((p) => ({
    x: (sx + round(p.x * c - p.y * s)) / iu,
    y: (sy + round(p.x * s + p.y * c)) / iu,
  }));
}

/**
 * KiCad knockout：hull − ∪oval(seg) → 单层 dark 轮廓（cut-in / keyhole，无 %LPC*%）。
 * jetson 仅数十处 inverted；UCM4 inverted=0，不影响导出耗时。
 * @returns {boolean}
 */
function drawKnockoutLikeKicad(img, corners, segs, sw) {
  let pc;
  try {
    pc = require("polygon-clipping");
  } catch (_) {
    return false;
  }
  if (!pc || typeof pc.difference !== "function") return false;

  const {
    ringsToCutIn,
    ringsToKeyhole,
  } = require("./fill-holes.js");

  /** @type {[number, number][]} */
  const outerRing = corners.map(({ x, y }) => [x, y]);
  outerRing.push(outerRing[0]);
  /** @type {[number, number][][][]} */
  const stadiums = [];
  for (const seg of segs) {
    const ring = ovalToPolygonRing(
      seg[0],
      seg[1],
      seg[2],
      seg[3],
      sw,
      ARC_HIGH_DEF_MM
    );
    if (!ring || ring.length < 3) continue;
    /** @type {[number, number][]} */
    const closed = ring.map((p) => [p.x, p.y]);
    const a = closed[0];
    const b = closed[closed.length - 1];
    if (Math.hypot(a[0] - b[0], a[1] - b[1]) > 1e-12) {
      closed.push([a[0], a[1]]);
    }
    stadiums.push([closed]);
  }
  if (!stadiums.length) return false;

  let textShape = stadiums[0];
  for (let i = 1; i < stadiums.length; i++) {
    try {
      textShape = pc.union(textShape, stadiums[i]);
    } catch (_) {
      /* skip bad stadium */
    }
  }

  let diff;
  try {
    diff = pc.difference([outerRing], textShape);
  } catch (_) {
    return false;
  }
  if (!diff || !diff.length) return false;

  const draw = (pts) => {
    if (!pts || pts.length < 3) return;
    const cmds = pts.map((p) => ({ t: "L", x: p.x, y: p.y }));
    if (typeof img.__drawContour === "function") {
      img.__drawContour(cmds, false);
    } else if (typeof img.createPolygon === "function") {
      const poly = img.createPolygon(cmds[0].x, cmds[0].y);
      for (let i = 1; i < cmds.length; i++) {
        poly.addPolygonLine(cmds[i].x, cmds[i].y);
      }
      if (poly && typeof poly.endArea === "function") poly.endArea();
    }
  };

  for (const poly of diff) {
    if (!poly || !poly.length || !poly[0] || poly[0].length < 3) continue;
    const outer = poly[0].map((pt) => ({ x: pt[0], y: pt[1] }));
    // drop closing dup
    if (outer.length >= 2) {
      const f = outer[0];
      const l = outer[outer.length - 1];
      if (Math.hypot(f.x - l.x, f.y - l.y) < 1e-12) outer.pop();
    }
    const holes = [];
    for (let i = 1; i < poly.length; i++) {
      const h = poly[i].map((pt) => ({ x: pt[0], y: pt[1] }));
      if (h.length >= 2) {
        const f = h[0];
        const l = h[h.length - 1];
        if (Math.hypot(f.x - l.x, f.y - l.y) < 1e-12) h.pop();
      }
      if (h.length >= 3) holes.push(h);
    }
    if (!holes.length) {
      draw(outer);
      continue;
    }
    const joined =
      ringsToCutIn(outer, holes) || ringsToKeyhole(outer, holes);
    if (joined && joined.length >= 3) draw(joined);
    else if (typeof img.__fillWithHoles === "function") {
      img.__fillWithHoles(
        outer.map((p) => ({ t: "L", x: p.x, y: p.y })),
        holes.map((h) => h.map((p) => ({ t: "L", x: p.x, y: p.y })))
      );
    } else {
      return false;
    }
  }
  return true;
}

/** KiCad STROKE_FONT::GetTextAsGlyphs：tab 对齐到下一 4 列（列宽=字号）。 */
const KICAD_TAB_WIDTH = 4;

function kicadSpaceWidth(font) {
  const capHeight = (font && font.capHeight) || 21;
  return glyphAdvanceHershey(glyphForHershey(" ", font)) / capHeight;
}

/**
 * KiCad tab：char_count 先跳到下一 4 列−1，cursor 落到
 * origin + size×char_count + size×space_width；若仍未超过当前笔位再加 4 列。
 */
function applyKicadTab(pen, origin, size, spaceWidth, charCount) {
  let cc = Math.floor(charCount / KICAD_TAB_WIDTH + 1) * KICAD_TAB_WIDTH - 1;
  let next = origin + size * cc + size * spaceWidth;
  while (next <= pen) {
    cc += KICAD_TAB_WIDTH;
    next += size * KICAD_TAB_WIDTH;
  }
  return { pen: next, charCount: cc };
}

function lineWidthHershey(line, letterSpacing, font) {
  let w = 0;
  const runs = parseKicadMarkup(line);
  const capHeight = (font && font.capHeight) || 21;
  const spaceWidth = kicadSpaceWidth(font);
  let charCount = 0;
  for (const run of runs) {
    const scale =
      run.style & 1 || run.style & 2 ? SUPER_SUB_SIZE : 1;
    const chars = hersheyChars(run.text);
    const size = capHeight * scale;
    for (let i = 0; i < chars.length; i++) {
      if (chars[i] === "\t") {
        const tab = applyKicadTab(w, 0, size, spaceWidth, charCount);
        w = tab.pen;
        charCount = tab.charCount;
      } else {
        w += glyphAdvanceHershey(glyphForHershey(chars[i], font)) * scale;
        if (i + 1 < chars.length) w += letterSpacing * scale;
      }
      charCount++;
    }
  }
  // 字间 letterSpacing 仅 run 内累加；跨 run 不加（与 KiCad 连续绘制一致）
  return w;
}

/**
 * 与绘制时 pen 相同：逐字 KiROUND(adv*sizeNm/capHeight) 累加后的行宽（mm）。
 * Allegro/Cadence：字距 CharacterSpace 只出现在相邻字之间，行宽 =
 * (n-1)·fixedAdvance + charWidth（charWidth = height·widthScale）；勿用 n·advance。
 */
function lineWidthHersheyMm(
  runs,
  letterSpacing,
  font,
  heightMm,
  widthScale,
  fixedAdvanceMm,
  fixedAdvanceCadence
) {
  const capHeight = (font && font.capHeight) || 21;
  let wNm = 0;
  const useFixed =
    typeof fixedAdvanceMm === "number" && fixedAdvanceMm > 0;
  const spaceWidth = kicadSpaceWidth(font);
  let charCount = 0;
  for (const run of runs) {
    const runScale = run.style & 1 || run.style & 2 ? SUPER_SUB_SIZE : 1;
    const sizeXnm = Math.round(heightMm * widthScale * runScale * 1e6);
    const fixedNm = useFixed
      ? Math.round(fixedAdvanceMm * runScale * 1e6)
      : 0;
    const chars = hersheyChars(run.text);
    if (useFixed && fixedAdvanceCadence) {
      const n = chars.length;
      if (n === 1) wNm += sizeXnm;
      else if (n > 1) wNm += (n - 1) * fixedNm + sizeXnm;
      continue;
    }
    for (let i = 0; i < chars.length; i++) {
      if (useFixed) {
        wNm += fixedNm;
      } else if (chars[i] === "\t") {
        const tab = applyKicadTab(wNm, 0, sizeXnm, spaceWidth, charCount);
        wNm = Math.trunc(tab.pen);
        charCount = tab.charCount;
      } else {
        wNm += Math.round(
          (glyphAdvanceHershey(glyphForHershey(chars[i], font)) * sizeXnm) /
            capHeight
        );
        if (i + 1 < chars.length) {
          wNm += Math.round((letterSpacing * sizeXnm) / capHeight);
        }
      }
      if (!useFixed) charCount++;
    }
  }
  return wNm / 1e6;
}

// opentype.js 的 cmap 结果没有保留编码号。按同一子表选择顺序读取
// SFNT 目录，只有 Windows Symbol (3,0) 才使用单字节到 F000 页的映射。
const symbolFaces = new WeakSet();
function glyphHasOutline(font, ch) {
  if (!font.charToGlyphIndex(ch)) return false;
  const box = font.charToGlyph(ch).getBoundingBox();
  return box.x2 > box.x1 || box.y2 > box.y1;
}

function usesWindowsSymbolCmap(data) {
  if (data.length < 12) return false;
  const count = data.readUInt16BE(4);
  for (let i = 0; i < count; i++) {
    const entry = 12 + i * 16;
    if (entry + 16 > data.length) return false;
    if (data.toString("ascii", entry, entry + 4) !== "cmap") continue;
    const start = data.readUInt32BE(entry + 8);
    const size = data.readUInt32BE(entry + 12);
    if (size < 4 || start + size > data.length) return false;
    const records = data.readUInt16BE(start + 2);
    if (4 + records * 8 > size) return false;
    for (let j = records - 1; j >= 0; j--) {
      const pos = start + 4 + j * 8;
      const platform = data.readUInt16BE(pos);
      const encoding = data.readUInt16BE(pos + 2);
      if (platform === 3 && encoding === 0) return true;
      if ((platform === 3 && (encoding === 1 || encoding === 10)) ||
          (platform === 0 && encoding <= 4)) return false;
    }
    return false;
  }
  return false;
}

function loadOpenTypeFont(fontFile, faceIndex = 0) {
  const key = faceIndex ? `${fontFile}\0${faceIndex}` : fontFile;
  if (fontCache.has(key)) return fontCache.get(key);
  if (!fs.existsSync(fontFile)) {
    throw new Error("addText fontFile not found: " + fontFile);
  }
  const opentype = require("opentype.js");
  let font;
  try {
    const source = fs.readFileSync(fontFile);
    // 嵌入集合的字面共享表偏移。仅在全部目录与表校验通过后按同一基址读取。
    const data = require("./sfnt-collection").collectionFace(source, faceIndex) || source;
    font = opentype.parse(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
    if (data !== source) _collectionData.set(font, { bytes: data, index: faceIndex });
    if (usesWindowsSymbolCmap(data)) symbolFaces.add(font);
  } catch (e) {
    // macOS Helvetica 等是 TTC；KiCad FreeType 能读，opentype 不能。
    const kicadGlyphs = loadKicadFreeTypeGlyphs(fontFile, [], faceIndex);
    if (kicadGlyphs) {
      const unitsPerEm = 1000;
      font = {
        unitsPerEm,
        ascender: 800,
        descender: -200,
        tables: {},
        charToGlyph(ch) {
          const rec =
            kicadGlyphs[String(ch).codePointAt(0)] ||
            kicadGlyphs["63"] ||
            null;
          const advMm = rec && rec.advance > 0 ? rec.advance : 0.5;
          return {
            advanceWidth: (advMm * unitsPerEm) / 1.4,
            getPath() {
              return new opentype.Path();
            },
          };
        },
      };
    } else {
      const msg = e && e.message ? e.message : String(e);
      throw new Error(
        "addText failed to load font (TTF/OTF only, not TTC): " +
          fontFile +
          " — " +
          msg
      );
    }
  }
  fontCache.set(key, font);
  return font;
}

/**
 * @param {object[]} commands
 */
function commandsToContours(commands) {
  /** @type {object[][]} */
  const contours = [];
  /** @type {object[]|null} */
  let cur = null;
  for (const c of commands || []) {
    if (c.type === "M") {
      if (cur && cur.length) contours.push(cur);
      cur = [{ t: "L", x: c.x, y: c.y }];
    } else if (!cur) {
      continue;
    } else if (c.type === "L") {
      cur.push({ t: "L", x: c.x, y: c.y });
    } else if (c.type === "Q") {
      cur.push({ t: "B2", c1x: c.x1, c1y: c.y1, x: c.x, y: c.y });
    } else if (c.type === "C") {
      cur.push({
        t: "B3",
        c1x: c.x1,
        c1y: c.y1,
        c2x: c.x2,
        c2y: c.y2,
        x: c.x,
        y: c.y,
      });
    }
  }
  if (cur && cur.length) contours.push(cur);
  return contours;
}

/**
 * @param {{x?:number,y?:number}[]} pts
 */
function signedAreaApprox(pts) {
  let a = 0;
  const n = pts.length;
  if (n < 3) return 0;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % n];
    a += (p.x || 0) * (q.y || 0) - (q.x || 0) * (p.y || 0);
  }
  return a / 2;
}

function contourSamplePts(contour) {
  return contour
    .filter((c) => typeof c.x === "number" && typeof c.y === "number")
    .map((c) => ({ x: c.x, y: c.y }));
}

function strokeContours(img, contours, mapPoint, strokeWidth) {
  for (const contour of contours) {
    if (contour.length < 2) continue;
    let prev = null;
    for (const c of contour) {
      if (c.t === "L") {
        const pt = mapPoint(c.x, c.y);
        if (prev) img.addLine(prev[0], prev[1], pt[0], pt[1], strokeWidth);
        prev = pt;
      } else if (c.t === "B2") {
        const c1 = mapPoint(c.c1x, c.c1y);
        const pt = mapPoint(c.x, c.y);
        if (prev && typeof img.addBezier2 === "function") {
          img.addBezier2(prev[0], prev[1], c1[0], c1[1], pt[0], pt[1], strokeWidth);
        } else if (prev) {
          img.addLine(prev[0], prev[1], pt[0], pt[1], strokeWidth);
        }
        prev = pt;
      } else if (c.t === "B3") {
        const c1 = mapPoint(c.c1x, c.c1y);
        const c2 = mapPoint(c.c2x, c.c2y);
        const pt = mapPoint(c.x, c.y);
        if (prev && typeof img.addBezier3 === "function") {
          img.addBezier3(
            prev[0],
            prev[1],
            c1[0],
            c1[1],
            c2[0],
            c2[1],
            pt[0],
            pt[1],
            strokeWidth
          );
        } else if (prev) {
          img.addLine(prev[0], prev[1], pt[0], pt[1], strokeWidth);
        }
        prev = pt;
      }
    }
  }
}

function mapContourCmds(contour, mapPoint) {
  const cmds = [];
  for (const c of contour) {
    if (c.t === "L") {
      const [x, y] = mapPoint(c.x, c.y);
      cmds.push({ t: "L", x, y });
    } else if (c.t === "B2") {
      const [c1x, c1y] = mapPoint(c.c1x, c.c1y);
      const [x, y] = mapPoint(c.x, c.y);
      cmds.push({ t: "B2", c1x, c1y, x, y });
    } else if (c.t === "B3") {
      const [c1x, c1y] = mapPoint(c.c1x, c.c1y);
      const [c2x, c2y] = mapPoint(c.c2x, c.c2y);
      const [x, y] = mapPoint(c.x, c.y);
      cmds.push({ t: "B3", c1x, c1y, c2x, c2y, x, y });
    }
  }
  return cmds;
}

function pointInPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > y !== yj > y &&
      x < ((xj - xi) * (y - yi)) / (yj - yi + 0.0) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function ringCentroid(pts) {
  let x = 0;
  let y = 0;
  for (const p of pts) {
    x += p.x;
    y += p.y;
  }
  const n = Math.max(1, pts.length);
  return { x: x / n, y: y / n };
}

function ringInteriorPoint(ring) {
  const c = ringCentroid(ring);
  if (pointInPoly(c.x, c.y, ring)) return c;
  // 凹环的顶点平均值可能落在环外，改取一条边内侧的点。
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (!(len > 0)) continue;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const nx = -dy / len;
    const ny = dx / len;
    for (const step of [1e-4, -1e-4, 1e-3, -1e-3]) {
      const x = mx + nx * step;
      const y = my + ny * step;
      if (pointInPoly(x, y, ring)) return { x, y };
    }
  }
  return c;
}

/**
 * 子环的内部点落在父环内才算嵌套。
 * 凹环不能用顶点平均值代替内部点。分离横笔可以和竖笔重叠，
 * 只要横笔内部点在竖笔外，就仍是独立实心轮廓。
 */
function ringInsideRing(child, parent) {
  if (!child.length || !parent.length) return false;
  const p = ringInteriorPoint(child);
  return pointInPoly(p.x, p.y, parent);
}

/**
 * 将折线顶点吸附到 Altium GDI 设备栅格（局部 mm），并去掉吸附后重合点。
 * @param {{x:number,y:number}[]} ring
 * @param {number} deviceUnit
 */
function snapRingToDeviceGrid(ring, deviceUnit) {
  if (!(deviceUnit > 0) || !ring || !ring.length) return ring || [];
  // A/B：栅格相位（+0.5 = 半格）。正式值走 GerberFontParams，环境变量仅扫参。
  const biasX = Number(process.env.FT_SNAP_BIAS_X || 0) || 0;
  const biasY = Number(process.env.FT_SNAP_BIAS_Y || 0) || 0;
  /** @type {{x:number,y:number}[]} */
  const out = [];
  for (const p of ring) {
    const x = Math.round(p.x / deviceUnit + biasX) * deviceUnit;
    const y = Math.round(p.y / deviceUnit + biasY) * deviceUnit;
    if (out.length) {
      const last = out[out.length - 1];
      if (Math.abs(last.x - x) < 1e-12 && Math.abs(last.y - y) < 1e-12) continue;
    }
    out.push({ x, y });
  }
  return out;
}

/**
 * 去掉共线中间点（栅格吸附后的 HV/对角长边），贴近金标较少顶点口径。
 * @param {{x:number,y:number}[]} ring
 */
function collapseColinearRing(ring) {
  if (!ring || ring.length < 3) return ring || [];
  /** @type {{x:number,y:number}[]} */
  const out = [ring[0]];
  for (let i = 1; i < ring.length - 1; i++) {
    const a = out[out.length - 1];
    const b = ring[i];
    const c = ring[i + 1];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) <= 1e-12) continue;
    out.push(b);
  }
  out.push(ring[ring.length - 1]);
  return out;
}

// OUTLINE_FONT::GetTextAsGlyphs attaches a counter to the first outline
// containing its first vertex. An unowned counter is a separate outline.
function kicadGlyphIslands(rings) {
  // Older probes only provide line segments. The signed area integral of
  // the entire outline gives its winding in the transformed coordinates.
  const area = rings.reduce((sum, r) => sum + r.area, 0);
  const solid = r => r.solid ?? (r.area * area > 0);
  const islands = rings.filter(solid).map(r => ({ outer: r.ring, holes: [] }));
  for (const r of rings) {
    if (solid(r)) continue;
    const p = r.ring[0];
    const owner = islands.find(i => pointInPoly(p.x, p.y, i.outer));
    if (owner) owner.holes.push(r.ring);
    else islands.push({ outer: r.ring, holes: [] });
  }
  return islands;
}

/**
 * Fill outline rings and counters in nesting order. Path coordinates are
 * Y-down; mapPoint converts them to world coordinates.
 */
function drawOpenTypeContours(img, contours, mapPoint, strokeWidth, textOpts, filled) {
  if (typeof img.__drawContour !== "function") {
    strokeContours(img, contours, mapPoint, strokeWidth);
    return;
  }

  const { cmdsToRing } = require("./fill-holes.js");
  // AD001 金标小字边长众数 ≈0.02mm；大字改按 deviceUnit×ttfMaxChordDeviceUnits。
  let TTF_GOLD_CHORD_MM =
    textOpts && textOpts.ttfMaxChordMm > 0 ? textOpts.ttfMaxChordMm : 0.02;
  const chordDu =
    textOpts &&
    textOpts.ttfMaxChordDeviceUnits > 0 &&
    textOpts.deviceUnit > 0
      ? textOpts.ttfMaxChordDeviceUnits * textOpts.deviceUnit
      : 0;
  if (chordDu > 0) TTF_GOLD_CHORD_MM = chordDu;
  // GDI 风格弦高：>0 时优先于弦长步进（GerberFontParams.ttfMaxFlatnessDeviceUnits）。
  const flatDu =
    textOpts &&
    textOpts.ttfMaxFlatnessDeviceUnits > 0 &&
    textOpts.deviceUnit > 0
      ? textOpts.ttfMaxFlatnessDeviceUnits * textOpts.deviceUnit
      : 0;
  const TTF_MAX_STEPS = 512;
  const holeFill =
    textOpts && textOpts.ttfHoleFill === "nolpc" ? "nolpc" : "lpc";
  // GerberFontParams.ttfSnapDeviceGrid：局部弦化后再吸附，对齐金标 Overlay 栅格顶点。
  const snapDu =
    textOpts &&
    textOpts.ttfSnapDeviceGrid === true &&
    textOpts.deviceUnit > 0
      ? textOpts.deviceUnit
      : 0;
  const ringOpts = flatDu
    ? { maxFlatnessMm: flatDu, maxSteps: TTF_MAX_STEPS }
    : { maxChordMm: TTF_GOLD_CHORD_MM, maxSteps: TTF_MAX_STEPS };

  /** @type {{cmds:object[], area:number, ring:{x:number,y:number}[], solid?:boolean}[]} */
  const rings = [];
  for (const [index, contour] of contours.entries()) {
    if (contour.length < 2) continue;
    let ring;
    if (snapDu) {
      // 先在字形局部坐标弦化并吸附，再 map 到世界（旋转 0°/90° 时仍落在板轴栅格）。
      const local = cmdsToRing(contour, ringOpts);
      // 不去共线点：AD001 实测 collapse 会抬 F Silk XOR（1.1655→保留折点 1.1608）。
      const snapped = snapRingToDeviceGrid(local, snapDu);
      if (snapped.length < 3) continue;
      ring = snapped.map((p) => {
        const [x, y] = mapPoint(p.x, p.y);
        return { x, y };
      });
    } else {
      const cmds = mapContourCmds(contour, mapPoint);
      ring = cmdsToRing(cmds, ringOpts);
    }
    if (ring.length < 3) continue;
    // 外环/孔按 |area| 排序；必须用折线环面积，不能用贝塞尔端点折线（会错判孔为外环）。
    const area = signedAreaApprox(ring);
    const lineCmds = ring.map((p) => ({ t: "L", x: p.x, y: p.y }));
    rings.push({ cmds: lineCmds, area, ring, solid: filled?.[index] });
  }
  if (!rings.length) return;

  // KiCad classifies contours in the original font coordinates. Overlapping
  // strokes with the same winding (such as a separate crossbar) stay solid.
  if (textOpts?.layout === "kicad" && !textOpts.ttfInvertPolarity && holeFill === "nolpc" &&
      typeof textOpts.kicadGlyphRegions === "function") {
    const islands = kicadGlyphIslands(rings);
    const regions = islands.some(i => i.holes.length)
      ? textOpts.kicadGlyphRegions(islands) : islands.map(i => i.outer);
    for (const region of regions) {
      img.__drawContour(region.map(({ x, y }) => ({ t: "L", x, y })), false);
    }
    return;
  }

  // Find the immediate enclosing contour. A contour inside a counter is
  // solid again (e.g. the dots in the MiSTer logo font).
  rings.sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
  const depths = [];
  const children = rings.map(() => []);
  for (let i = 0; i < rings.length; i++) {
    let parent = -1;
    for (let j = i - 1; j >= 0; j--) {
      if (ringInsideRing(rings[i].ring, rings[j].ring)) {
        parent = j;
        break;
      }
    }
    depths.push(parent === -1 ? 0 : depths[parent] + 1);
    if (parent !== -1) children[parent].push(i);
  }

  // 阴文矩形：先铺文本框，字形外环改挖空、孔改填回。
  const invert = textOpts && textOpts.ttfInvertPolarity === true;
  const draw = (cmds, clear) =>
    img.__drawContour(cmds, invert ? !clear : !!clear);
  // Altium 默认 lpc：外环 dark + %LPC*%（金标 Overlay）；nolpc=earcut（KiCad）。
  // invert 时必须走 LPC 挖空（__fillWithHoles 不认 invert，否则阴文只剩实心字）。
  const fill =
    !invert &&
    holeFill === "nolpc" &&
    typeof img.__fillWithHoles === "function"
      ? (outerCmds, holeCmds) => img.__fillWithHoles(outerCmds, holeCmds)
      : (outerCmds, holeCmds) => {
          draw(outerCmds, false);
          for (const h of holeCmds || []) {
            if (h && h.length >= 2) draw(h, true);
          }
        };

  for (let i = 0; i < rings.length; i++) {
    if (depths[i] % 2 !== 0) continue;
    const holes = children[i].map((j) => rings[j].cmds);
    if (!holes.length) draw(rings[i].cmds, false);
    else fill(rings[i].cmds, holes);
  }
}

// 单独计算每行基线，旋转、镜像和平移均由外层坐标变换统一执行。
function altiumFrameLayout(layouts, capHeight, valign, snap) {
  const baselines = [];
  let height = 0;
  for (const line of layouts) {
    // 相邻行的墨迹间隔为大写高度的五分之一，间隔保留亚像素。
    if (baselines.length) height += capHeight / 5;
    const hasInk = Number.isFinite(line.top) && Number.isFinite(line.bottom);
    const top = hasInk ? snap(line.top) : capHeight;
    const bottom = hasInk ? snap(line.bottom) : 0;
    baselines.push(-height - top);
    height += top - bottom;
  }
  const offset = valign === "top" ? 0 : valign === "center" ? height / 2 : height;
  return { baselines: baselines.map(y => y + offset), height };
}

// One group belongs to one export, face and nominal height. Never reuse
// measurements from another drawing, even when it embeds the same font.
const inkGrids = new WeakMap();
function measuredInkGrid(font, group, height, cell, o) {
  const styled = !!(o.bold || o.italic);
  // A synthetic style has no independent source outline. Only the actual
  // requested face may supply a grid for a styled lower-left label.
  if (styled && (!nativeAltiumStyle(font, o) || !o.fontFile || o.letterSpacing ||
      !(o.ttfOutlineEngine === "freetype" || (o.ttfOutlineEngine === "auto" && o.useFreeTypeHinting !== false)))) return null;
  const cached = inkGrids.get(group);
  if (cached && cached.font === font && cached.height === height && cached.cell === cell && cached.styled === styled) {
    return cached.grid;
  }
  let grid = solveInkGrid(font, group, height, cell, null, styled);
  if (grid && styled) {
    // Different device heights can produce the same integer em and pitch.
    // Require every stored extent to match the actual monochrome outlines.
    const glyphs = loadFreeTypeGlyphs(o.fontFile, grid.em, 40, 1, 0, font, extraCharacters("", group),
      variableFontCoordinates(o.fontFile, o.fontFamily, o.fontFaceIndex));
    if (!glyphs || !outlineInkFits(font, group, null, grid.em, glyphs, grid.pitch)) grid = null;
  }
  inkGrids.set(group, { font, height, cell, styled, grid });
  return grid;
}

// Every measured dimension must be an integral number of device pixels.
// Test every divisor, including finer grids. Ambiguous or inconsistent data
// leaves the configured device unchanged.
function solveInkGrid(font, group, height, cell, frameDescent = null, bothAxes = false) {
  const au = mm => Math.round(mm * 10000 / 0.0254);
  const nominal = au(height);
  const units = font.unitsPerEm;
  const metrics = new Map();
  const lines = [];
  let gcd = 0;
  for (const label of group) {
    const width = au(label.width);
    for (let n of [width, au(label.height)]) {
      if (!Number.isSafeInteger(n) || n <= 0) return null;
      while (n) [gcd, n] = [n, gcd % n];
    }
    const glyphs = [];
    for (const ch of label.text) {
      if (!metrics.has(ch)) {
        const g = font.charToGlyph(ch);
        if (!g.index || !Number.isFinite(g.advanceWidth)) return null;
        const { x1, x2, y1, y2 } = g.getBoundingBox();
        metrics.set(ch, { x1, x2, y1, y2, advance: g.advanceWidth });
      }
      glyphs.push(metrics.get(ch));
    }
    if (label.bottom || frameDescent != null) {
      // A lower-left anchor includes the descender. Quantize the top and
      // bottom separately, as the baseline is itself a grid line. Blank
      // glyphs advance the pen but contribute no vertical extent.
      let low = Infinity, high = -Infinity;
      for (const { y1, y2 } of glyphs) {
        if (y1 >= y2) continue;
        low = Math.min(low, y1);
        high = Math.max(high, y2);
      }
      if (!(low < high)) return null;
      lines.push({ low, high, height: au(label.height) });
    }
    if (!label.bottom || frameDescent != null || bothAxes) lines.push({ width, glyphs });
  }
  function fits(em, pitch, exactWidth = false) {
    for (const line of lines) {
      if (!line.glyphs) {
        const low = Math.round(line.low * em / units);
        const pixels = Math.round(line.high * em / units) - low;
        if (pixels * pitch !== line.height) return false;
        if (frameDescent != null && -low * pitch !== frameDescent) return false;
        continue;
      }
      const { width, glyphs } = line;
      let pen = 0, left = Infinity, right = -Infinity;
      for (const { x1, x2, advance } of glyphs) {
        if (x1 < x2) {
          left = Math.min(left, pen + x1 * em / units);
          right = Math.max(right, pen + x2 * em / units);
        }
        pen += Math.round(advance * em / units);
      }
      // Each horizontal edge lies on one of the two surrounding grid
      // lines. The pen is already integral after each hmtx advance.
      const pixels = width / pitch;
      if (exactWidth && pixels !== Math.round(right) - Math.round(left)) return false;
      if (pixels < Math.floor(right) - Math.ceil(left) ||
          pixels > Math.ceil(right) - Math.floor(left)) return false;
    }
    return true;
  }
  let result = null;
  function check(pitch) {
    // Invert pitch = floor(nominal / deviceHeight) in integer AU.
    const first = Math.floor(nominal / (pitch + 1)) + 1;
    const last = Math.floor(nominal / pitch);
    let previous = 0;
    for (let device = first; device <= last; device++) {
      const em = Math.round(device * units / cell);
      if (em > 0xffff) break; // FreeType FT_Size_Metrics.x_ppem is FT_UShort.
      if (em === previous) continue;
      previous = em;
      if (!fits(em, pitch)) continue;
      if (result) return false;
      result = { em, pitch };
    }
    return true;
  }
  for (let d = 1; d * d <= gcd; d++) {
    if (gcd % d) continue;
    if (!check(d) || (d * d !== gcd && !check(gcd / d))) return null;
  }
  // Reject ambiguous edge quantization before checking the nearest-pixel
  // width. Rounding alone cannot disambiguate two possible device grids.
  if ((frameDescent != null || bothAxes) && result && !fits(result.em, result.pitch, true)) return null;
  return result;
}

const knockoutGrids = new WeakMap();

// A device height D gives pitch floor(size / D) in AU. All three measured
// distances must be integral multiples of that pitch. Visit entire intervals
// on which the pitch vector is constant, rejecting distinct possible vectors.
function knockoutInterval(group) {
  const sizes = new Map();
  for (const { width, height, knockout } of group) {
    const size = knockout?.size;
    if (!Number.isSafeInteger(size) || size <= 0 || size > 0x7fffffff) return null;
    let gcd = sizes.get(size) || 0;
    for (let n of [Math.round(width / 0.00000254), Math.round(height / 0.00000254),
      Math.abs(knockout.descent)]) {
      if (!Number.isSafeInteger(n)) return null;
      while (n) [gcd, n] = [n, gcd % n];
    }
    sizes.set(size, gcd);
  }
  if (sizes.size < 2) return null;
  const entries = [...sizes].sort((a, b) => a[0] - b[0]);
  const limit = entries[0][0];
  let interval = null;
  for (let first = 1, last; first <= limit; first = last + 1) {
    last = limit;
    let valid = true;
    for (const [size, gcd] of entries) {
      const pitch = Math.floor(size / first);
      last = Math.min(last, Math.floor(size / pitch));
      if (gcd % pitch) {
        valid = false;
        break;
      }
    }
    if (!valid) continue;
    if (interval) return null;
    interval = { first, last };
  }
  return interval;
}

// Reconstruct the ink using the same hinted outline and hmtx advances as
// layoutLine. Keep styles separate even when they share the device pitch.
function outlineInkFits(font, labels, device, em, glyphs, fixedPitch) {
  const metrics = new Map();
  for (const { text, width, height, knockout } of labels) {
    let pen = 0, left = Infinity, right = -Infinity, low = Infinity, high = -Infinity;
    for (const ch of text) {
      if (!metrics.has(ch)) {
        const glyph = font.charToGlyph(ch);
        const path = glyphs[ch.codePointAt(0)]?.commands;
        // opentype.js populates TrueType point flags lazily on first path
        // access. They distinguish implied endpoints from explicit vertices.
        if (!glyph.index || !glyph.path || !path || !Number.isFinite(glyph.advanceWidth)) return false;
        const box = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity,
          advance: Math.round(glyph.advanceWidth * em / font.unitsPerEm) };
        for (const p of altiumDeviceOutline(path, glyph.points)) {
          if (!p) continue;
          if (p.type !== "M" && p.type !== "L") return false;
          box.x0 = Math.min(box.x0, p.x);
          box.x1 = Math.max(box.x1, p.x);
          box.y0 = Math.min(box.y0, -p.y);
          box.y1 = Math.max(box.y1, -p.y);
        }
        metrics.set(ch, box);
      }
      const box = metrics.get(ch);
      left = Math.min(left, pen + box.x0);
      right = Math.max(right, pen + box.x1);
      low = Math.min(low, box.y0);
      high = Math.max(high, box.y1);
      pen += box.advance;
    }
    const pitch = fixedPitch ?? Math.floor(knockout.size / device);
    if ((right - left) * pitch !== Math.round(width / 0.00000254) ||
        (high - low) * pitch !== Math.round(height / 0.00000254) ||
        (knockout?.descent != null && -low * pitch !== knockout.descent)) return false;
  }
  return true;
}

function sharedKnockoutGrid(font, o, cell) {
  const group = o.altiumInkGroup;
  if (!group?.length || font.tables.post?.isFixedPitch ||
      !(o.ttfOutlineEngine === "freetype" ||
        (o.ttfOutlineEngine === "auto" && o.useFreeTypeHinting !== false))) return null;
  if (!knockoutGrids.has(group)) {
    knockoutGrids.set(group, { interval: knockoutInterval(group), faces: new WeakMap() });
  }
  const { interval, faces } = knockoutGrids.get(group);
  if (!interval) return null;
  const variation = variableFontCoordinates(o.fontFile, o.fontFamily, o.fontFaceIndex);
  const key = [cell, o.bold, o.italic, formatVariation(variation)].join("/");
  if (!faces.has(font)) faces.set(font, new Map());
  const cache = faces.get(font);
  if (!cache.has(key)) {
    const labels = group.filter(({ knockout: k }) => k.bold === o.bold && k.italic === o.italic);
    const pixels = d => Math.round(d * font.unitsPerEm / cell);
    const first = pixels(interval.first), last = pixels(interval.last);
    cache.set(key, null);
    // Bound external probe work. Never accept a partial search.
    if (!labels.length || first < 1 || last > 0xffff || last - first >= 16) return null;
    let match = null;
    for (let em = first; em <= last; em++) {
      const glyphs = loadFreeTypeGlyphs(o.fontFile, em, 40, 1, 0, font, extraCharacters("", labels), variation);
      if (!glyphs) return null;
      if (!outlineInkFits(font, labels, interval.first, em, glyphs)) continue;
      if (match) return null;
      match = em;
    }
    cache.set(key, match);
  }
  const em = cache.get(key);
  const pitch = Math.floor(Math.round(o.height / 0.00000254) / interval.first);
  return em && pitch ? { em, pitch } : null;
}

function nativeAltiumStyle(font, o) {
  const { os2, head } = font.tables;
  if (o.bold && !(os2?.fsSelection & 32 || head?.macStyle & 1 || os2?.usWeightClass >= 700)) return false;
  if (o.italic && !(os2?.fsSelection & 1 || head?.macStyle & 2)) return false;
  return true;
}

// An Altium knockout can carry two independent origins: the frame corner and
// the left ink edge on the baseline. Invert the plot transform exactly for
// quarter turns. Never use the stroke width as a proxy for frame padding.
function knockoutInkGrid(font, text, x, y, o, cell) {
  if (!o.inverted || !o.invertedRect || !o.boxOrigin || o.align !== "left" ||
      o.valign !== "baseline" || o.angle % 90 !== 0 || o.letterSpacing ||
      !text || /[\r\n\t]/.test(text) || text.trim() !== text) return null;
  // Synthetic style changes invalidate the face's design bounds.
  if (!nativeAltiumStyle(font, o)) return null;

  const shared = sharedKnockoutGrid(font, o, cell);
  if (shared) return shared;
  const dx = x - o.boxOrigin.x, dy = y - o.boxOrigin.y;
  const turn = ((o.angle / 90) % 4 + 4) % 4;
  const [u, v] = [[dx, dy], [dy, -dx], [-dx, -dy], [-dy, dx]][turn];
  const au = mm => Math.round(mm * 10000 / 0.0254);
  const inset = au(o.mirrorX ? -u : u);
  const width = au(o.boxWidth) - 2 * inset;
  const height = au(o.boxHeight) - 2 * inset;
  if (inset < 0 || width <= 0 || height <= 0) return null;
  // Only accept a unique device grid that reproduces all four ink edges
  // with equal insets and the independently stored baseline, in integer AU.
  const mm = n => n * 0.0254 / 10000;
  return solveInkGrid(font, [{ text, width: mm(width), height: mm(height) }],
    o.height, cell, au(v) - inset);
}

// 自由反白矩形的框角由基线、单边距和字形下伸量确定。捕捉点与基线重合时不能当框角。
function recoverInvertedRectOrigin(font, text, x, y, o, cell) {
  // 零坐标也可以是独立框角。只有来源明确提供内距且未指定框角时才反算。
  if (o.boxOrigin || !o.inverted || !o.invertedRect || o.align !== "left" ||
      o.valign !== "baseline" || !(o.boxWidth > 0 && o.boxHeight > 0) || o.knockoutMargin == null) return;
  const scale = o.height / cell;
  let inkBottom = 0;
  for (const ch of text) {
    const glyph = font.charToGlyph(ch);
    if (!glyph || !glyph.index) continue;
    const box = glyph.getBoundingBox();
    if (box.y1 < box.y2) inkBottom = Math.min(inkBottom, box.y1 * scale);
  }
  const border = o.knockoutMargin;
  const lx = o.mirrorX ? border : -border;
  const ly = inkBottom - border;
  const rad = (o.angle || 0) * Math.PI / 180;
  const c = Math.cos(rad), s = Math.sin(rad);
  o.boxOrigin = { x: x + lx * c - ly * s, y: y + lx * s + ly * c };
}

function fontCellMetrics(font, o) {
  const unitsPerEm = font.unitsPerEm || 1000;
  const altiumTtf = o.layout === "altium";
  // Altium PCB TrueType「Text Height」= Windows GDI 单元格高度
  // (usWinAscent + usWinDescent)，不是 em square。金标 Arial 字宽比验证：
  // em 口径偏大 ≈ upm/(winA+winD)（Arial ≈1.117）。
  const os2 = font.tables && font.tables.os2;
  const winAscent =
    os2 && os2.usWinAscent > 0
      ? os2.usWinAscent
      : font.ascender || unitsPerEm * 0.8;
  // 整个字面位于基线上方时，hhea 和 sTypoDescender 可同时为正。
  // 仅当 WinDescent 精确等于该值取负后的 16 位表示时，恢复有符号距离。
  const signedDescent = altiumTtf && font.descender > 0 && os2 &&
    os2.sTypoDescender === font.descender && os2.usWinDescent === 0x10000 - font.descender;
  // 标志字体可将整个字面放在基线上方。两个表均明确给出 0 时不能补入默认下伸量。
  const zeroDescent = altiumTtf && os2 && os2.usWinAscent > 0 &&
    os2.usWinDescent === 0 && font.descender === 0;
  const winDescent = signedDescent ? -font.descender
    : os2 && (os2.usWinDescent > 0 || zeroDescent)
      ? os2.usWinDescent
      : Math.abs(font.descender || unitsPerEm * 0.2);
  const winCell = Math.max(1, winAscent + winDescent);
  const hasHints = !!(font.tables && (font.tables.fpgm || font.tables.prep));
  // GerberFontParams.ttfUnhintedUseEmCell：无 hint 且单元格≈upm 时用 em（MiSTer logo）。
  const useEmCell =
    altiumTtf &&
    o.ttfUnhintedUseEmCell === true &&
    !hasHints &&
    Math.abs(winCell - unitsPerEm) <= 2;
  const cell = altiumTtf ? (useEmCell ? unitsPerEm : winCell) : unitsPerEm;
  return { os2, winAscent, winDescent, hasHints, useEmCell, cell };
}

// 横向进给含字距和边距，不能用字符串的总宽猜字重。竖向墨区只取决于字形。
// 在作业给定的设备字高下，要求每条记录的宽高都在同一整数 AU 网格上，
// 每个字号的步长一致，且两种字面中恰有一种能重现所有单色墨高。
const boldFaceCache = new WeakMap();
function measuredBoldBase(font, o) {
  const group = o.altiumBoldFace;
  const device = o.altiumDeviceEm;
  if (!group?.regular || !o.bold || o.italic || !Number.isInteger(device) || !(device > 0) ||
      !o.ttfSnapDeviceGrid || o.faceAlreadyBold || o.letterSpacing ||
      !(o.ttfOutlineEngine === "freetype" || (o.ttfOutlineEngine === "auto" && o.useFreeTypeHinting)) ||
      !nativeAltiumStyle(font, o)) return false;
  const cached = boldFaceCache.get(group);
  if (cached && cached.font === font && cached.device === device) return cached.useRegular;
  const record = { font, device, useRegular: false };
  boldFaceCache.set(group, record);
  const rows = group.rows;
  if (new Set(rows.map(r => r.size)).size < 2) return false;
  // 不跨版本、不同族或可变字体切换。缺字和探针不可用均不能排除正式粗体。
  let regular;
  try { regular = loadOpenTypeFont(group.regular); } catch { return false; }
  if (!font.names?.fontFamily?.en || !font.names?.version?.en ||
      font.names.fontFamily.en !== regular.names?.fontFamily?.en ||
      font.names.version.en !== regular.names?.version?.en ||
      regular.tables.os2?.usWeightClass !== 400 || nativeAltiumStyle(regular, o) ||
      nativeAltiumStyle(regular, { italic: true }) || nativeAltiumStyle(font, { italic: true }) ||
      font.tables.fvar || regular.tables.fvar) return false;
  const codes = extraCharacters("", rows);
  function fits(face, file, synthetic) {
    const { cell } = fontCellMetrics(face, o);
    const em = Math.round(device * face.unitsPerEm / cell);
    const stroke = synthetic ? Math.floor(em / 48) : 0;
    if (!(em > 0 && em <= 65535) || (synthetic && !stroke)) return null;
    const glyphs = loadFreeTypeGlyphs(file, em - stroke, 40, 1, stroke * 64, face, codes);
    if (!glyphs) return null;
    const bounds = new Map(), pitches = new Map();
    let valid = true;
    for (const { text, width, height, size } of rows) {
      if (![width, height, size].every(n => Number.isSafeInteger(n) && n > 0)) return null;
      let low = Infinity, high = -Infinity;
      for (const ch of text) {
        if (!bounds.has(ch)) {
          const g = face.charToGlyph(ch), commands = glyphs[ch.codePointAt(0)]?.commands;
          if (!g.index || !g.path || !commands) return null;
          let min = Infinity, max = -Infinity;
          for (const p of altiumDeviceOutline(commands, g.points)) {
            if (!p) continue;
            if (p.type !== "M" && p.type !== "L") return null;
            min = Math.min(min, p.y);
            max = Math.max(max, p.y);
          }
          bounds.set(ch, { min, max });
        }
        const box = bounds.get(ch);
        low = Math.min(low, box.min);
        high = Math.max(high, box.max);
      }
      if (!(high > low)) return null;
      const pitch = height / (high - low);
      if (!Number.isInteger(pitch) || width % pitch ||
          (pitch !== Math.floor(size / device) && pitch !== Math.ceil(size / device)) ||
          (pitches.has(size) && pitches.get(size) !== pitch)) valid = false;
      pitches.set(size, pitch);
    }
    return valid;
  }
  record.useRegular = fits(font, o.fontFile, false) === false && fits(regular, group.regular, true) === true;
  return record.useRegular;
}

function addTextOpenType(img, x, y, text, o) {
  let font = loadOpenTypeFont(o.fontFile, o.fontFaceIndex);
  if (o.layout === "altium" && measuredBoldBase(font, o)) {
    o = { ...o, fontFile: o.altiumBoldFace.regular };
    font = loadOpenTypeFont(o.fontFile);
  }
  const unitsPerEm = font.unitsPerEm || 1000;
  const altiumTtf = o.layout === "altium";
  if (altiumTtf && symbolFaces.has(font)) {
    // 已有字形沿用原码。未映射的字节按 Windows Symbol 的 F000 页查表。
    text = text.replace(/[\x20-\xff]/g, ch => {
      if (glyphHasOutline(font, ch)) return ch;
      const symbol = String.fromCharCode(0xf000 + ch.charCodeAt(0));
      // 无轮廓的字形也可能有进给，例如符号字库的空格。不能用缺字符的宽度替代。
      if (!font.charToGlyphIndex(ch)) return font.charToGlyphIndex(symbol) ? symbol : ch;
      return glyphHasOutline(font, symbol) ? symbol : ch;
    });
  }
  const { os2, winAscent, winDescent, hasHints, useEmCell, cell } = fontCellMetrics(font, o);
  if (altiumTtf) recoverInvertedRectOrigin(font, text, x, y, o, cell);
  // Altium plots outlines on an integer device grid before applying the
  // requested PCB height. Nominal altiumDeviceEm=1400 → Arial Bold 1401 /
  // MiSTer 1400 realized（可由 GerberExportProfile.font.altiumDeviceEm 覆盖）。
  const deviceEm = o.altiumDeviceEm > 0 ? o.altiumDeviceEm : 1400;
  // GDI 正字号表示整个字体单元格。以整数像素选择 em，提示轮廓和 hmtx 共用同一字号。
  let grid = altiumTtf && o.ttfSnapDeviceGrid && (o.altiumInkGroup && !o.inverted
    ? measuredInkGrid(font, o.altiumInkGroup, o.height, cell, o)
    : knockoutInkGrid(font, text, x, y, o, cell));
  if (!grid && altiumTtf && o.altiumFaceGroup && o.ttfSnapDeviceGrid && !o.inverted &&
      !o.bold && !o.italic && !o.letterSpacing && o.fontFile &&
      (o.ttfOutlineEngine === "freetype" || (o.ttfOutlineEngine === "auto" && o.useFreeTypeHinting !== false))) {
    const device = altiumFaceDevice(font, cell, o.altiumFaceGroup, (row, d, em) => {
      const glyphs = loadFreeTypeGlyphs(o.fontFile, em, 40, 1, 0, font, extraCharacters(row.text, o.altiumFaceGroup),
        variableFontCoordinates(o.fontFile, o.fontFamily, o.fontFaceIndex));
      return glyphs && outlineInkFits(font, [{ text: row.text, width: row.width * 0.00000254,
        height: row.height * 0.00000254, knockout: { size: row.size } }], d, em, glyphs);
    });
    const pitch = device && Math.floor(Math.round(o.height / 0.00000254) / device);
    if (pitch > 0) grid = { em: Math.round(device * unitsPerEm / cell), pitch };
  }
  const emPixels = grid ? grid.em : Math.round((deviceEm * unitsPerEm) / cell);
  const emToDevice = emPixels / unitsPerEm;
  let realizedCell =
    emPixels > 0
      ? Math.ceil(winAscent * emToDevice) + Math.ceil(winDescent * emToDevice)
      : 0;
  // em 单元格：设备高度即 emPixels（勿再用 winA/winD ceil 涨到 upm+2）。
  if (useEmCell && emPixels > 0) realizedCell = emPixels;
  // Altium Gerber 设备像素是整数 AU（1 AU = 1e-4 mil）：
  // pixelAU = floor(heightAU / altiumDeviceEm)。金标字高与顶点网格：
  // Helvetica 27.5591/59.0551/70.8661/98.4252 mil、Arial 80 mil 均落在该像素。
  // 勿用 H/realizedCell（Arial 80 mil 碰巧接近 1401，1.5 mm Helvetica 会偏 0.2%）。
  let deviceUnit = 0;
  if (altiumTtf && realizedCell > 0) {
    const auPerMm = 10000 / 0.0254;
    const heightAu = Math.round(o.height * auPerMm);
    const pixelAu = grid ? grid.pitch : Math.floor(heightAu / deviceEm);
    deviceUnit = pixelAu > 0 ? pixelAu / auPerMm : o.height / realizedCell;
  }
  // 供 drawOpenTypeContours 在 ttfSnapDeviceGrid 时做弦化后吸附。
  o.deviceUnit = deviceUnit;
  if (
    !hasHints &&
    o.ttfUnhintedMaxChordDeviceUnits > 0
  ) {
    o.ttfMaxChordDeviceUnits = o.ttfUnhintedMaxChordDeviceUnits;
  }
  // KiCad：em→字高后再 ×1.4（outline_font.h）；Altium 仍走 GDI 单元格/deviceUnit。
  const scale = deviceUnit
    ? emToDevice * deviceUnit
    : (o.height * KICAD_OUTLINE_FONT_SIZE_COMPENSATION) / cell;
  const scaleX = altiumTtf ? scale : scale * o.widthScale;
  const toDeviceGrid = (mm) =>
    deviceUnit ? Math.round(mm / deviceUnit) * deviceUnit : mm;
  const fontSize = scale * unitsPerEm;
  const ascender = winAscent * scale;
  const descender = -winDescent * scale;
  // Altium 的最后一个换行只结束当前行，连续换行仍包含显式空行。
  // KiCad：导入侧已剥一个尾随空行；此处再剥会把 `INNATE CMD R7.1\n` 收成单行（0141 knockout）。
  let lines = text.split(/\r\n|\r|\n/);
  if (altiumTtf) {
    if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  }
  // Altium TTF 轮廓引擎：freetype / coretext / bitmap / opentype / auto。
  // auto：useFreeTypeHinting→FreeType（无 fpgm 的 MiSTer 也走 FT 缩放，
  // AD001 实测优于 opentype）；否则 opentype。
  const engine = o.ttfOutlineEngine || "auto";
  let ftGlyphs = null;
  let syntheticOverhang = 0;
  // KiCad Gerber：与 pcbnew OUTLINE_FONT 同一套 FreeType 取形，不用 opentype 弦化。
  const kicadStyles = o.layout === "kicad" && !!o.fontFile &&
    resolveKicadFtProbe() ? kicadSyntheticStyles(o) : [];
  const kicadFtGlyphs =
    !altiumTtf && o.fontFile
      ? loadKicadFreeTypeGlyphs(o.fontFile, kicadStyles, o.fontFaceIndex)
      : null;
  if (o.fontFaceIndex && !kicadFtGlyphs) {
    throw new Error(`Cannot load KiCad font face ${o.fontFaceIndex} from ${o.fontFile}`);
  }
  const kerning = o.layout === "kicad" ? (process.env.JSGERBV_KICAD_KERNING ?? "native") : "native";
  if (kerning !== "native" && kerning !== "advance") {
    throw new Error(`Invalid JSGERBV_KICAD_KERNING: ${kerning}`);
  }
  if (kerning === "advance" && o.fontFile && !kicadFtGlyphs) {
    throw new Error("Cannot load KiCad outlines for --kern-advance");
  }
  if (altiumTtf && deviceUnit && o.fontFile && engine !== "opentype") {
    const wantFt =
      engine === "freetype" ||
      (engine === "auto" && o.useFreeTypeHinting !== false);
    const wantCt = engine === "coretext";
    const wantBm = engine === "bitmap";
    if (wantBm) ftGlyphs = loadBitmapGlyphs(o.fontFile, emPixels, text);
    if (!ftGlyphs && wantCt)
      ftGlyphs = loadCoreTextGlyphs(o.fontFile, emPixels, text);
    if (!ftGlyphs && wantFt) {
      // 检查当前文件的正式样式位。工程字体落盘常为摘要文件名，文件名不能判别字重。
      const faceAlreadyBold = !!(os2?.fsSelection & 0x20) ||
        !!(font.tables?.head?.macStyle & 1) ||
        (os2?.usWeightClass ?? o.fontWeight ?? 0) >= 700 || !!o.faceAlreadyBold;
      // Keep the synthetic stroke inside the requested em. Split the FreeType
      // synthesis strength (em/24) equally between the inset and dilation,
      // quantizing once in whole monochrome pixels before converting to 26.6.
      const synthetic = o.bold && !faceAlreadyBold;
      const strokePx = synthetic ? Math.floor(emPixels / 24 / 2) : 0;
      const ftTarget = 1; // FT_LOAD_TARGET_MONO
      ftGlyphs = loadFreeTypeGlyphs(o.fontFile, emPixels - strokePx, 40, ftTarget, strokePx * 64, font,
        extraCharacters(text, o.altiumFaceGroup || o.altiumInkGroup),
        altiumTtf ? variableFontCoordinates(o.fontFile, o.fontFamily, o.fontFaceIndex) : null);
      // The pen uses the original hmtx cell, including the extra column
      // of a simulated bold cell. Fixed cells keep their declared pitch.
      if (ftGlyphs && strokePx) syntheticOverhang = deviceUnit;
    }
  }

  // 单色轮廓提示会改变字形的左右边距。笔位由 hmtx 独立量化，避免累计轮廓误差。
  const useDesignMetrics = altiumTtf && o.ttfSnapDeviceGrid && ftGlyphs;
  // 缺少真实斜体时，AD 在字形局部坐标内按 1:3 合成斜体。独立斜体和倾斜字面保持原轮廓。
  const syntheticItalic = altiumTtf && o.italic && !nativeAltiumStyle(font, { italic: true }) &&
    !(font.tables.os2?.fsSelection & 0x200) && !font.tables.post?.italicAngle;
  // head 位 1 声明左边距等于 xMin，位 4 允许指令改变水平进给。
  // 只有左边距可从设计坐标直接得到且水平度量线性时才用原字面的笔位。
  const designBearing = useDesignMetrics && hasHints && (font.tables.head?.flags & 0x12) === 0x02 &&
    o.boxWidth > 0 && o.boxHeight > 0 && !o.inverted && !o.italic && !syntheticOverhang;
  // A fixed-pitch font lays out cells at the requested device height.
  // Rounding the outline em first would accumulate an extra pixel per
  // character. An explicit measured grid already supplies its own em.
  const fixedPitch = useDesignMetrics && !grid && font.tables.post?.isFixedPitch;
  // TrueType head.flags bit 4 permits instructions to alter advance widths.
  // For a synthesized face those instructions ran at the inset outline size.
  const instructedAdvance = syntheticOverhang && (font.tables.head?.flags & 0x10);
  const layoutLine = (line, runOrigin = 0, script = false, anchorNm = 0) => {
    let width = 0;
    let left = Infinity;
    let right = -Infinity;
    let bottom = Infinity;
    let top = -Infinity;
    // OUTLINE_FONT::GetTextAsGlyphs separates runs before shaping. A tab
    // advances to the next four-space stop without emitting a .notdef glyph.
    if (o.layout === "kicad" && line.includes("\t")) {
      const glyphs = [];
      const startNm = Math.round(runOrigin * 1e6);
      let penNm = startNm;
      const tabNm = Math.round((o.charWidth > 0 ? o.charWidth : o.height) * 4 * 0.6 * 1e6);
      for (const [index, textRun] of line.split("\t").entries()) {
        if (index && tabNm > 0) {
          // Keep the signed C++ remainder for positions left of the anchor.
          penNm += tabNm - (penNm - anchorNm) % tabNm;
        }
        if (!textRun) continue;
        const offset = (penNm - startNm) / 1e6;
        const part = layoutLine(textRun, 0, script);
        left = Math.min(left, offset + part.left);
        right = Math.max(right, offset + part.right);
        bottom = Math.min(bottom, part.bottom);
        top = Math.max(top, part.top);
        for (const glyph of part.glyphs) glyphs.push({ ...glyph, x: offset + glyph.x });
        // Quantize the absolute cursor after each shaped run.
        penNm = Math.trunc(penNm + part.width * 1e6);
      }
      return { width: (penNm - startNm) / 1e6, left, right, bottom, top, glyphs };
    }
    const shaped = kicadFtGlyphs && o.fontFile
      ? loadKicadShapedGlyphs(o.fontFile, line,
          script ? [...kicadStyles, "--script"] : kicadStyles, o.fontFaceIndex, kerning)
      : null;
    const characters = shaped || Array.from(line);
    const glyphs = characters.map((char, i) => {
      const glyph = font.charToGlyph(shaped ? " " : char);
      const path = glyph.getPath(0, 0, fontSize);
      const kicadHinted = shaped
        ? char
        : kicadFtGlyphs?.[char.codePointAt(0)];
      if (kicadHinted && Array.isArray(kicadHinted.contours)) {
        // KiCad (size H W)：轮廓 X 跟字宽 W，Y 跟字高 H。探针按 1 mm 出轮廓。
        const h = o.height;
        const w = o.charWidth > 0 ? o.charWidth : h;
        path.commands = [];
        for (const ring of kicadHinted.contours) {
          if (!ring || ring.length < 2) continue;
          path.commands.push({
            type: "M",
            x: ring[0][0] * w,
            y: ring[0][1] * h,
          });
          for (let k = 1; k < ring.length; k++) {
            path.commands.push({
              type: "L",
              x: ring[k][0] * w,
              y: ring[k][1] * h,
            });
          }
          path.commands.push({ type: "Z" });
        }
      } else if (!altiumTtf && path.commands && path.commands.length) {
        // 探针失败回落 opentype 时同样按 W/H 压字宽。
        const sx = o.widthScale > 0 ? o.widthScale : 1;
        if (Math.abs(sx - 1) > 1e-12) {
          for (const command of path.commands) {
            for (const key of ["x", "x1", "x2"]) {
              if (typeof command[key] === "number") command[key] *= sx;
            }
          }
        }
      }
      const hinted = ftGlyphs?.[char.codePointAt(0)];
      if (hinted && Array.isArray(hinted.commands)) {
        // probe：像素坐标（y 已翻成 path +y down）；× deviceUnit → mm。
        // Altium 的字面边界和曝光轮廓共用一组设备坐标，测量前先生成折线。
        const outline = altiumTtf && o.ttfSnapDeviceGrid
          ? altiumDeviceOutline(hinted.commands, glyph.points)
          : hinted.commands;
        path.commands = outline
          .slice(1)
          .filter(Boolean)
          .map((cmd) => {
            const out = { type: cmd.type };
            for (const key of Object.keys(cmd)) {
              if (key === "type") continue;
              const v = cmd[key];
              // GerberFontParams：各向同性为底，ScaleX/Y>0 覆盖轴（AD001 各向异性）。
              const iso = hasHints
                ? o.ttfHintedOutlineScale > 0
                  ? o.ttfHintedOutlineScale
                  : 1
                : o.ttfUnhintedOutlineScale > 0
                  ? o.ttfUnhintedOutlineScale
                  : 1;
              const bx =
                (hasHints
                  ? o.ttfHintedOutlineScaleX > 0
                    ? o.ttfHintedOutlineScaleX
                    : iso
                  : o.ttfUnhintedOutlineScaleX > 0
                    ? o.ttfUnhintedOutlineScaleX
                    : iso);
              const by =
                (hasHints
                  ? o.ttfHintedOutlineScaleY > 0
                    ? o.ttfHintedOutlineScaleY
                    : iso
                  : o.ttfUnhintedOutlineScaleY > 0
                    ? o.ttfUnhintedOutlineScaleY
                    : iso);
              if (typeof v === "number") {
                if (key === "x" || key === "x1" || key === "x2")
                  out[key] = v * deviceUnit * bx;
                else if (key === "y" || key === "y1" || key === "y2")
                  out[key] = v * deviceUnit * by;
                else out[key] = v;
              } else out[key] = v;
            }
            return out;
          });
      } else if (deviceUnit && o.ttfSnapDeviceGrid !== true) {
        // ttfSnapDeviceGrid 时留给弦化后吸附；此处早 round 会抬 F Silk XOR。
        for (const command of path.commands) {
          for (const key of ["x", "y", "x1", "y1", "x2", "y2"]) {
            if (typeof command[key] === "number") {
              command[key] = toDeviceGrid(command[key]);
            }
          }
        }
      }
      // 路径的 Y 轴向下。只改本次绘制的路径和控制点，在量墨区、镜像和旋转前完成剪切。
      // 字距仍取原始水平度量，避免每个字符重复累加斜体伸出量。
      if (syntheticItalic) {
        for (const command of path.commands) {
          if (Number.isFinite(command.y)) command.x -= command.y / 3;
          if (Number.isFinite(command.y1)) command.x1 -= command.y1 / 3;
          if (Number.isFinite(command.y2)) command.x2 -= command.y2 / 3;
        }
      }
      const x = width;
      if (path.commands.length) {
        const bounds = path.getBoundingBox();
        left = Math.min(left, x + bounds.x1);
        right = Math.max(right, x + bounds.x2);
        bottom = Math.min(bottom, -bounds.y2);
        top = Math.max(top, -bounds.y1);
      }
      // 每个字形的进给量只量化一次。
      const advMm = kicadHinted
        ? kicadHinted.advance * (o.charWidth > 0 ? o.charWidth : o.height)
        : useDesignMetrics && Number.isFinite(glyph.advanceWidth)
        ? fixedPitch
          ? Math.round(glyph.advanceWidth * deviceEm / cell) * deviceUnit
          : (instructedAdvance && Number.isFinite(hinted?.advance)
              ? hinted.advance * deviceUnit
              : toDeviceGrid(glyph.advanceWidth * scale)) + (glyph.advanceWidth ? syntheticOverhang : 0)
        : hinted
        ? altiumTtf
          ? hinted.advance * deviceUnit
          : toDeviceGrid(hinted.advance * deviceUnit)
        : toDeviceGrid((glyph.advanceWidth || 0) * scaleX);
      width += advMm;
      if (i + 1 < characters.length) width += o.letterSpacing * scale;
      return { x, path, filled: kicadHinted?.filled };
    });
    return { width, left, right, bottom, top, glyphs };
  };
  const layoutOutlineLine = (line, origin = 0, anchorNm = 0) => {
    if (altiumTtf || o.inverted || !/[~_^]\{/.test(line)) return layoutLine(line, origin, false, anchorNm);
    const runs = parseKicadMarkup(line, o.layout === "kicad");
    const result = {
      width: 0, left: Infinity, right: -Infinity, bottom: Infinity, top: -Infinity,
      glyphs: [], overbars: [],
    };
    for (const run of runs) {
      // OUTLINE_FONT uses its own reduced FreeType face size. Its baseline
      // offsets include the 1.4 em compensation, independently of Newstroke.
      const script = !!(run.style & 3);
      const size = script ? 0.64 : 1;
      const runScale = script && !kicadFtGlyphs ? size : 1;
      const runDy = run.style & 1 ? -o.height * size * 0.25 * KICAD_OUTLINE_FONT_SIZE_COMPENSATION
        : run.style & 2 ? o.height * size * 0.45 * KICAD_OUTLINE_FONT_SIZE_COMPENSATION : 0;
      const part = layoutLine(run.text, (origin + result.width) / runScale, script, anchorNm);
      const start = result.width;
      result.left = Math.min(result.left, start + part.left * runScale);
      result.right = Math.max(result.right, start + part.right * runScale);
      result.bottom = Math.min(result.bottom, part.bottom * runScale + runDy);
      result.top = Math.max(result.top, part.top * runScale + runDy);
      for (const glyph of part.glyphs) {
        result.glyphs.push({ ...glyph, x: start + glyph.x * runScale, runScale, runDy });
      }
      result.width += part.width * runScale;
      if (run.style & 4) result.overbars.push([start, result.width]);
    }
    return result;
  };
  const kicadOutline = o.layout === "kicad" && !!kicadFtGlyphs;
  const hasOutlineTab = line => kicadOutline && line.includes("\t");
  // FONT::boundingBoxSingleLine measures with a zero origin at board X.
  let lineLayouts = lines.map(line => layoutOutlineLine(line, hasOutlineTab(line) ? x : 0));
  // 显式段落按反白框的净宽折行。固定框及独立基线框不参与重排。
  const negativeFrame = altiumTtf && o.inverted && o.invertedRect && o.knockoutMargin != null &&
    o.boxWidth > 0 && o.boxHeight > 0 && !o.boxOrigin;
  const padding = negativeFrame ? o.knockoutMargin : 0;
  const contentWidth = o.boxWidth - 2 * padding;
  let wrappedFrame = false;
  if (altiumTtf && (!o.inverted || negativeFrame) && contentWidth > 0 && o.boxHeight > 0) {
    // 工程按纳米存储，AD 字框与边距的原单位是 2.54 nm。各尺寸分别还原到
    // 整数 AU 再做减法，避免等宽的行因单独存储框宽时的舍入被拆成两行。
    const units = o.ttfSnapDeviceGrid ? mm => Math.round(mm / 0.00000254) : mm => mm;
    const available = units(o.boxWidth) - 2 * units(padding);
    const fits = line => units(line.right - line.left) <= available;
    const reflowed = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (fits(lineLayouts[i])) {
        reflowed.push(line);
        continue;
      }
      let start = 0;
      let end = 0;
      for (const word of line.matchAll(/\S+/gu)) {
        const nextEnd = word.index + word[0].length;
        if (end > start) {
          const candidate = layoutLine(line.slice(start, nextEnd));
          if (!fits(candidate)) {
            reflowed.push(line.slice(start, end));
            start = word.index;
            wrappedFrame = true;
          }
        }
        end = nextEnd;
      }
      reflowed.push(line.slice(start));
    }
    if (wrappedFrame) {
      lines = reflowed;
      lineLayouts = lines.map(layoutLine);
    }
  }
  // FONT::getLinePositions uses integer board units for the text block,
  // including the first line's height and both halves of a centered offset.
  const heightNm = Math.round(o.height * 1e6);
  const interlineNm = Math.trunc(heightNm * o.lineGap);
  const lineHeights = kicadOutline ? interlineNm / 1e6 : o.height * o.lineGap;
  // Altium 普通多行框先排各行墨迹，再整体对齐。设备格上的大写高度
  // 决定行间留白，字形的上下伸出部分归该行，空行占一个大写高度。
  let frame = null;
  if (altiumTtf && (negativeFrame || (!o.inverted && lines.length > 1)) && o.lineGap === 1) {
    const cap = layoutLine("H");
    const capHeight = Number.isFinite(cap.top)
      ? toDeviceGrid(cap.top) - toDeviceGrid(cap.bottom)
      : toDeviceGrid((os2?.sCapHeight || 0) * scale);
    if (capHeight > 0 && Number.isFinite(capHeight)) {
      frame = altiumFrameLayout(lineLayouts, capHeight, o.valign, toDeviceGrid);
    }
  }
  // 框宽用于换行与对齐，不能按框宽与字宽的比值压缩字形。
  const blockWidth = Math.max(0, ...lineLayouts.map((line) => line.width));
  const blockHeight = frame ? frame.height : o.height + (lines.length - 1) * lineHeights;

  let anchorDy = 0;
  const ascent = ascender;
  const descent = Math.abs(descender);
  // 显式居中的无框文字先将两侧墨迹投影到光绘设备格，再取中点。
  // 两个边界可以相差奇数格，不能再对中心取整。
  const centeredLabel = altiumTtf && o.align === "center" &&
    (o.valign === "center" || o.valign === "bottom") &&
    (!o.inverted || o.knockoutMargin != null) && lines.length === 1 && !o.boxWidth && !o.boxHeight;
  const inkCenter = (a, b) => centeredLabel && o.ttfSnapDeviceGrid
    ? (toDeviceGrid(a) + toDeviceGrid(b)) / 2
    : (a + b) / 2;
  // 无框左对齐文字的原点就是基线。单行底对齐框的高度包含基线到
  // 字形底边的留白，只有下伸部低于基线时才需要把基线抬高。
  // 九点对齐的底中、底右与左下共用这一条基线，不能把墨区底边贴到框底。
  const bottomFrame = lines.length === 1 &&
    o.boxHeight > 0 && o.boxWidth > 0 && !o.inverted;
  const alignInkBottom =
    altiumTtf &&
    o.valign === "bottom" &&
    (bottomFrame ||
      lines.length > 1 || o.align !== "left" || /\r?\n$/.test(text));
  if (frame) {
    anchorDy = frame.baselines[0];
  } else if (kicadOutline && o.valign !== "baseline") {
    const blockNm = Math.trunc(heightNm * 1.17) + (lines.length - 1) * interlineNm;
    const offsetNm = o.valign === "bottom" ? blockNm
      : o.valign === "center" || o.valign === "middle" ? Math.trunc(blockNm / 2) : 0;
    anchorDy = (offsetNm - heightNm) / 1e6;
  } else if (o.valign === "top") {
    // KiCad FONT::getLinePositions：TOP 时 offset.y += Size.y → 首行 baseline。
    // TTF 用字高而非 FreeType ascender，与 Newstroke/金标一致。
    // 普通 Altium 文本框以上边缘对齐首行墨迹。字体全局上升部包含
    // 该行未使用的字形，不能用于确定首行的实际顶点。空首行仍保留行高。
    const firstTop = lineLayouts[0]?.top;
    if (altiumTtf && o.boxHeight > 0 && !o.inverted && Number.isFinite(firstTop)) {
      anchorDy = -firstTop;
    } else {
      anchorDy = altiumTtf ? -ascent : -o.height;
    }
  } else if (o.valign === "center") {
    if (altiumTtf) {
      // 单行框与不使用自动行距的文本保留其各自锚点。
      const cellCenter = (ascent - descent) / 2;
      if (centeredLabel || (o.boxHeight > 0 && lines.length === 1)) {
        // 无框居中仍按墨区中心。单行正片框在墨区整体高于基线时，
        // 基线落在框心下方半个墨区高度，不能把墨区中心贴到框心。
        const first = lineLayouts[0];
        const frameInkAboveBaseline = !centeredLabel && !o.inverted && !o.invertedRect &&
          Number.isFinite(first.bottom) && first.bottom > 0;
        anchorDy = !Number.isFinite(first.top) ? -cellCenter
          : frameInkAboveBaseline ? -(first.top - first.bottom) / 2
          : -inkCenter(first.top, first.bottom);
      } else {
        anchorDy = ((lines.length - 1) * lineHeights) / 2 - cellCenter;
      }
    } else {
      // KiCad：firstLineBox = H×1.17；CENTER → offset.y = H − box/2（与 Hershey 同）。
      const kicadBlockBox =
        o.height * 1.17 + Math.max(0, lines.length - 1) * lineHeights;
      anchorDy = -(o.height - kicadBlockBox / 2);
    }
  } else if (o.valign === "bottom") {
    if (altiumTtf) {
      anchorDy = (lines.length - 1) * lineHeights;
    } else {
      // KiCad BOTTOM：offset.y = H − blockBox
      const kicadBlockBox =
        o.height * 1.17 + Math.max(0, lines.length - 1) * lineHeights;
      anchorDy = -(o.height - kicadBlockBox);
    }
  }

  // RotatePoint uses exact quarter turns, including for mirrored text.
  const quarter = kicadOutline && o.angle % 90 === 0 ? ((o.angle / 90) % 4 + 4) % 4 : -1;
  const cos = quarter < 0 ? Math.cos(o.angle * DEG2RAD) : [1, 0, -1, 0][quarter];
  const sin = quarter < 0 ? Math.sin(o.angle * DEG2RAD) : [0, 1, 0, -1][quarter];

  // Free TrueType glyphs are filled regions. Project the transformed
  // vertices only after computing the ink bounds, alignment and pen offset.
  const knockout = o.inverted && o.invertedRect && o.boxOrigin && o.valign === "baseline" &&
    o.align === "left" && lines.length === 1;
  const free = !o.inverted && !o.invertedRect && !(o.boxWidth > 0 || o.boxHeight > 0);
  const sheet = altiumTtf && o.ttfSnapDeviceGrid && (free || knockout) && o.altiumStrokeOriginAu;
  const plot = Number.isSafeInteger(sheet?.x) && Number.isSafeInteger(sheet?.y);
  const au = mm => Math.round(mm * 10000 / 0.0254);
  const baseX = plot && au(x) - sheet.x, baseY = plot && au(y) - sheet.y;
  const sheetX = plot && sheetMillimetres(sheet.x), sheetY = plot && sheetMillimetres(sheet.y);
  function mapWorld(lx, ly, origin = null) {
    // 与 Newstroke/Stroke 一致：先 mirrorX 再旋转（AD004 B Silk 标题此前漏镜像）。
    if (o.mirrorX) lx = -lx;
    const rx = lx * cos - ly * sin;
    const ry = lx * sin + ly * cos;
    if (plot) {
      const bx = origin ? au(origin.x) - sheet.x : baseX;
      const by = origin ? au(origin.y) - sheet.y : baseY;
      return [sheetX + regionPlotMm(bx + au(rx)), sheetY + regionPlotMm(by + au(ry))];
    }
    return [(origin?.x ?? x) + rx, (origin?.y ?? y) + ry];
  }

  // 条码注字按等宽槽排列。按字体的实际墨区确定基线和码条下边界，
  // 保留固定框高度；自由条码在码高之外增加注字高度。
  if (altiumTtf && o.barcode && img.__drawContour) {
    const b = o.barcode;
    const chars = Array.from(text, ch => layoutLine(ch));
    const high = chars.reduce((v, g) => Math.max(v, toDeviceGrid(g.top)), 0);
    const low = chars.reduce((v, g) => Math.min(v, toDeviceGrid(g.bottom)), 0);
    const caption = high - low;
    const height = b.height + (b.fixed ? 0 : caption);
    const barBottom = b.bottom + caption, barTop = height - b.bottom;
    const rect = (x1, y1, x2, y2) => {
      if (x2 <= x1 || y2 <= y1) return;
      img.__drawContour([[x1,y1],[x2,y1],[x2,y2],[x1,y2]].map(([lx,ly]) => {
        // 先完成本地镜像和旋转，再由工程按相对图纸坐标制片。
        const world = mapWorld(lx, ly);
        const [wx, wy] = b.plot ? b.plot(...world) : world;
        return { t: "L", x: wx, y: wy };
      }), false);
    };
    // 反白时直接绘制条间墨区，避免清除同层早先画出的线段。
    if (b.reversed) {
      rect(0, 0, b.width, barBottom);
      rect(0, barTop, b.width, height);
    }
    const count = Array.from(b.runs).reduce((total, n) => total + Number(n), 0);
    // 码条共用一个整数 AU 的模块宽度。注字和留白仍受原框约束。
    const moduleAu = count ? Math.round(au(b.inner) / count) : 0;
    let modules = 0, edge = b.left;
    if (b.reversed) rect(0, barBottom, edge, barTop);
    for (let n = 0; n < b.runs.length; n++) {
      modules += Number(b.runs[n]);
      const next = b.left + moduleAu * modules * 0.00000254;
      if ((n % 2 === 1) === b.reversed) rect(edge, barBottom, next, barTop);
      edge = next;
    }
    if (b.reversed) rect(edge, barBottom, b.width, barTop);
    o.ttfInvertPolarity = b.reversed;
    // Code 39 的起止符间隔占一个窄模块，注字以半个间隔的左边界为起点。
    const start = b.left - (b.code39 && count ? b.inner / count / 2 : 0);
    const advance = b.inner / chars.length;
    for (let i = 0; i < chars.length; ++i) {
      const g = chars[i];
      const ox = start + (i + 0.5) * advance - g.width / 2;
      for (const glyph of g.glyphs) {
        drawOpenTypeContours(img, commandsToContours(glyph.path.commands),
          (px, py) => mapWorld(ox + glyph.x + px, b.bottom - py), o.strokeWidth, o, glyph.filled);
      }
    }
    img.__lastTextBounds = { width: b.width, height, ascent, descent };
    return img;
  }

  /** @type {{contours: object[][], mapPoint: (px:number,py:number)=>[number,number]}[]} */
  const glyphDraws = [];
  // 自适应反白在局部坐标计算各行墨区的并集，随后与字形一起镜像、旋转。
  const autoBox = altiumTtf && o.inverted && !o.invertedRect && o.knockoutMargin != null
    ? { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity } : null;
  const overbarDraws = [];
  for (let li = 0; li < lines.length; li++) {
    let ox = 0;
    if (kicadOutline) {
      const tabs = hasOutlineTab(lines[li]);
      const measuredNm = lineLayouts[li].width * 1e6;
      const widthNm = tabs ? Math.round(measuredNm) : Math.trunc(measuredNm);
      if (o.align === "center") ox = -Math.trunc(widthNm / 2) / 1e6;
      else if (o.align === "right") ox = -widthNm / 1e6;
      if (tabs) {
        // drawMarkup uses the measured alignment but moves tab stops to
        // the text anchor. Mirror and rotate only after this second pass.
        lineLayouts[li] = layoutOutlineLine(lines[li], x + ox, Math.round(x * 1e6));
      }
    }
    const { width, left, right, bottom, glyphs, overbars } = lineLayouts[li];
    if (altiumTtf && Number.isFinite(left)) {
      if (o.align === "center") ox = -inkCenter(left, right);
      else if (o.align === "right") ox = -right;
      else {
        // 框左边界对齐首字的实际轮廓。只看首字，保留行首空格的进给量。
        const first = glyphs[0]?.path;
        if (useDesignMetrics && first?.commands.length) {
          ox = -toDeviceGrid(first.getBoundingBox().x1);
        } else {
          const g0 = font.charToGlyph(lines[li][0]);
          ox = -toDeviceGrid((g0.xMin ?? g0.leftSideBearing ?? 0) * scale);
        }
      }
    } else if (!kicadOutline) {
      if (o.align === "center") ox = -width / 2;
      else if (o.align === "right") ox = -width;
    }

    // 正字框按提示后的墨区对齐，落笔仍以首字的设计左边距为准。
    // 在行局部坐标补回差值，镜像和旋转时与整行一起变换。行首空白没有墨区。
    if (designBearing && glyphs[0]?.path.commands.length) {
      const first = font.charToGlyph(String.fromCodePoint(lines[li].codePointAt(0)));
      if (first.index && Number.isFinite(first.xMin)) {
        ox += toDeviceGrid(glyphs[0].path.getBoundingBox().x1) - toDeviceGrid(first.xMin * scale);
      }
    }
    if (negativeFrame && o.align !== "center") ox += o.align === "right" ? -padding : padding;
    let baselineY = frame ? frame.baselines[li] : anchorDy - li * lineHeights;
    if (negativeFrame && o.valign !== "center") baselineY += o.valign === "top" ? -padding : padding;
    if (!frame && alignInkBottom && Number.isFinite(bottom)) {
      const low = bottomFrame ? Math.min(0, bottom) : bottom;
      baselineY -= centeredLabel && o.ttfSnapDeviceGrid ? toDeviceGrid(low) : low;
    }
    if (autoBox && Number.isFinite(left) && Number.isFinite(bottom)) {
      // 首尾空格没有墨迹，但占用反白底板的行进宽度。使用排版后的起止笔位，
      // 避免给正常字形的左右边距额外加宽，也保留越过笔位的斜体轮廓。
      const x0 = lines[li].startsWith(" ") ? Math.min(0, left) : left;
      const x1 = lines[li].endsWith(" ") ? Math.max(width, right) : right;
      autoBox.x0 = Math.min(autoBox.x0, ox + x0 - o.knockoutMargin);
      autoBox.x1 = Math.max(autoBox.x1, ox + x1 + o.knockoutMargin);
      autoBox.y0 = Math.min(autoBox.y0, baselineY + bottom - o.knockoutMargin);
      autoBox.y1 = Math.max(autoBox.y1, baselineY + lineLayouts[li].top + o.knockoutMargin);
    }
    if (overbars) {
      // KiCad drawMarkup uses full glyph advance and trims each round cap by 0.1 × char width.
      const trim = KICAD_OVERBAR_END_TRIM * o.charWidth;
      const barY = baselineY + KICAD_OVERBAR_HEIGHT * o.height;
      for (const [start, end] of overbars) {
        overbarDraws.push([
          mapWorld(ox + start + trim, barY),
          mapWorld(ox + end - trim, barY),
        ]);
      }
    }
    // An explicit ink rectangle describes the entire shaped line. A frame
    // controls wrapping instead, and has no effect on the glyph scale.
    let ink = null;
    if (altiumTtf && o.inkSize && lines.length === 1 && !o.inverted &&
        !o.boxWidth && !o.boxHeight && o.align === "left" && o.valign === "bottom") {
      const edge = o.ttfSnapDeviceGrid ? toDeviceGrid : v => v;
      // Altium counts explicit end spaces in the saved extent. Their
      // advances belong to the line even though they have no contours.
      const x0 = edge(lines[li].startsWith(" ") ? Math.min(0, left) : left);
      const x1 = edge(lines[li].endsWith(" ") ? Math.max(width, right) : right);
      const y0 = edge(bottom);
      const dx = x1 - x0, dy = edge(lineLayouts[li].top) - y0;
      // Natural ink extents anchor the shaped line, including descenders,
      // without changing advances or stretching to the saved display box.
      const { width: w, height: h } = o.inkSize === "auto"
        ? { width: dx, height: dy } : o.inkSize;
      if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 && dx > 0 && dy > 0) {
        // A rotated label still has a local ink anchor. Its board bounds
        // cannot be applied as independent scales on the local axes.
        ink = o.angle % 360 === 0
          ? { x0, y0, sx: w / dx, sy: h / dy }
          : { x0, y0, sx: 1, sy: 1 };
      }
    }
    for (const { x: penLocal, path, filled, runScale = 1, runDy = 0 } of glyphs) {
      const contours = commandsToContours(path.commands);
      const mapPoint = (px, py) => {
        px *= runScale;
        py = py * runScale - runDy;
        if (ink) return mapWorld((penLocal + px - ink.x0) * ink.sx, (-py - ink.y0) * ink.sy);
        if (kicadOutline) {
          // OUTLINE_FONT keeps fractional glyph vertices through mirror and
          // rotation. SHAPE_LINE_CHAIN::Append truncates the world coordinates.
          const dx = (Math.round(ox * 1e6) + (penLocal + px) * 1e6) * (o.mirrorX ? -1 : 1);
          const dy = Math.round(baselineY * 1e6) - py * 1e6;
          const wx = Math.round(x * 1e6) + (dx * cos - dy * sin);
          const wy = Math.round(y * 1e6) + (dx * sin + dy * cos);
          return [Math.trunc(wx) / 1e6, Math.trunc(wy) / 1e6];
        }
        const lx = ox + penLocal + px;
        const ly = baselineY - py; // path +y down → local +y up
        return mapWorld(lx, ly);
      };
      glyphDraws.push({ contours, mapPoint, filled });
    }
  }

  // Altium inverted rect：文本框实填，字形挖空。
  // Texts6 存矩形角点；applyAltiumTextAnchor 已把原点移到 justCode 锚点
  // （阴文条多为 center/middle → 框须绕锚点对称，勿固定 [0,boxW]）。
  if (o.inverted && img.__drawContour && (autoBox || (o.boxWidth > 0 && o.boxHeight > 0))) {
    let x0 = 0;
    let y0 = 0;
    let x1 = o.boxWidth;
    // 折行后底板至少包住各行墨迹和上下边距，九点锚点保持不动。
    const frameHeight = negativeFrame && frame ? Math.max(o.boxHeight, frame.height + 2 * padding) : o.boxHeight;
    let y1 = frameHeight;
    if (autoBox) {
      if (!(autoBox.x1 > autoBox.x0 && autoBox.y1 > autoBox.y0)) return;
      ({ x0, y0, x1, y1 } = autoBox);
    } else if (o.invertedRect) {
      if (o.align === "center") {
        x0 = -o.boxWidth / 2;
        x1 = o.boxWidth / 2;
      } else if (o.align === "right") {
        x0 = -o.boxWidth;
        x1 = 0;
      }
      if (o.valign === "center" || o.valign === "middle") {
        y0 = -frameHeight / 2;
        y1 = frameHeight / 2;
      } else if (o.valign === "top") {
        y0 = -frameHeight;
        y1 = 0;
      }
    }
    const corners = [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ];
    img.__drawContour(
      corners.map(([lx, ly]) => {
        const [wx, wy] = mapWorld(lx, ly, altiumTtf ? o.boxOrigin : null);
        return { t: "L", x: wx, y: wy };
      }),
      false
    );
    o.ttfInvertPolarity = true;
  } else if (o.inverted && img.__drawContour && glyphDraws.length) {
    // KiCad TTF knockout：hull = 弦化轮廓 AABB + GetKnockoutTextMargin；
    // 金标 keyhole（无 LPC）= 外框 − ∪字形外环 + 孔回填。
    const {
      cmdsToRing,
      ringsToLeftCutIn,
      sanitizeHoles,
      triangulateRings,
    } = require("./fill-holes.js");
    const NM = 1e6;
    const fromNm = (nm) => nm / NM;
    const kiRound = (d) =>
      d < 0 ? Math.trunc(d - 0.5) : Math.trunc(d + 0.5);
    const originXNm = Math.round(x * NM);
    const originYNm = Math.round(y * NM);
    const sw = o.strokeWidth || 0;
    const marginNm = Math.max(
      kiRound((sw / 2) * NM),
      kiRound((o.height / 9) * NM)
    );
    const ang = (o.angle || 0) * DEG2RAD;
    const cUn = Math.cos(-ang);
    const sUn = Math.sin(-ang);
    const toLocalNm = (wx, wy) => {
      if (o.layout !== "kicad") {
        const dx = wx - x;
        const dy = wy - y;
        return {
          x: Math.trunc((dx * cUn - dy * sUn) * NM),
          y: Math.trunc((dx * sUn + dy * cUn) * NM),
        };
      }
      // SHAPE_POLY_SET::Rotate works on integer world vertices. Recover them
      // before subtracting the anchor so a millimetre subtraction cannot lose
      // one nanometre. RotatePoint rounds its integer result with KiROUND.
      const dx = Math.round(wx * NM) - originXNm;
      const dy = Math.round(wy * NM) - originYNm;
      return {
        x: kiRound(dx * cUn - dy * sUn),
        y: kiRound(dx * sUn + dy * cUn),
      };
    };
    let minXnm = Infinity;
    let minYnm = Infinity;
    let maxXnm = -Infinity;
    let maxYnm = -Infinity;
    const absorb = (lx, ly) => {
      if (lx < minXnm) minXnm = lx;
      if (ly < minYnm) minYnm = ly;
      if (lx > maxXnm) maxXnm = lx;
      if (ly > maxYnm) maxYnm = ly;
    };
    const chordMm =
      o.ttfMaxChordMm > 0 ? o.ttfMaxChordMm : 0.02;
    const ringOpts = { maxChordMm: chordMm, maxSteps: 512 };
    /** @type {{x:number,y:number}[][]} */
    const worldRings = [];
    // Keep counters attached to their own glyph until the integer kernel
    // has processed it. Intersecting solid strokes are separate islands.
    const knockoutGlyphs = o.layout === "kicad" && typeof o.kicadKnockoutRegions === "function"
      ? [] : null;
    for (const { contours, mapPoint, filled } of glyphDraws) {
      const glyphRings = [];
      for (const [index, contour] of contours.entries()) {
        if (!contour || contour.length < 2) continue;
        const local = cmdsToRing(contour, ringOpts);
        if (!local || local.length < 3) continue;
        const ring = local.map((p) => {
          const [wx, wy] = mapPoint(p.x, p.y);
          const lp = toLocalNm(wx, wy);
          absorb(lp.x, lp.y);
          return { x: wx, y: wy };
        });
        if (knockoutGlyphs) {
          glyphRings.push({ ring, area: signedAreaApprox(ring), solid: filled?.[index] });
        } else {
          worldRings.push(ring);
        }
      }
      if (glyphRings.length) knockoutGlyphs.push(kicadGlyphIslands(glyphRings));
    }
    if (Number.isFinite(minXnm) && (knockoutGlyphs?.length || worldRings.length)) {
      const cR = Math.cos(ang);
      const sR = Math.sin(ang);
      const corners = [
        [minXnm - marginNm, minYnm - marginNm],
        [maxXnm + marginNm, minYnm - marginNm],
        [maxXnm + marginNm, maxYnm + marginNm],
        [minXnm - marginNm, maxYnm + marginNm],
      ].map(([lxNm, lyNm]) => {
        const rxNm = kiRound(lxNm * cR - lyNm * sR);
        const ryNm = kiRound(lxNm * sR + lyNm * cR);
        return {
          x: fromNm(originXNm + rxNm),
          y: fromNm(originYNm + ryNm),
        };
      });
      if (knockoutGlyphs) {
        // A knockout is local to the lettering. Never issue a clear exposure
        // that could remove unrelated copper already plotted on this layer.
        const regions = o.kicadKnockoutRegions(corners, knockoutGlyphs);
        for (const region of regions) {
          img.__drawContour(region.map(({ x, y }) => ({ t: "L", x, y })), false);
        }
      } else {
        drawNestedKnockout(corners);
      }
      glyphDraws.length = 0;
    }
    function drawNestedKnockout(corners) {
      // 嵌套：偶层=字形外环（挖空），奇层=孔（回填）。
      worldRings.sort(
        (a, b) => Math.abs(signedAreaApprox(b)) - Math.abs(signedAreaApprox(a))
      );
      const depths = [];
      /** @type {number[][]} */
      const children = worldRings.map(() => []);
      for (let i = 0; i < worldRings.length; i++) {
        let parent = -1;
        for (let j = i - 1; j >= 0; j--) {
          if (ringInsideRing(worldRings[i], worldRings[j])) {
            parent = j;
            break;
          }
        }
        depths.push(parent === -1 ? 0 : depths[parent] + 1);
        if (parent !== -1) children[parent].push(i);
      }
      const glyphHoles = [];
      for (let i = 0; i < worldRings.length; i++) {
        if (depths[i] % 2 !== 0) continue;
        glyphHoles.push(worldRings[i]);
      }
      // 字形孔只挖当前阴文区域，不清除之前画在同一位置的图形。
      const holes = sanitizeHoles(corners, glyphHoles);
      const linked = ringsToLeftCutIn(corners, holes);
      const regions = linked ? [linked] : triangulateRings(corners, holes);
      if (!regions.length) throw new Error("Cannot construct knockout text region");
      const drawDark = (ring) => {
        if (o.layout !== "kicad") {
          img.__drawContour(ring.map((p) => ({ t: "L", x: p.x, y: p.y })), false);
          return;
        }
        // Clipper's positive board-coordinate outer contours become negative
        // in Gerber's Y-up coordinates. Preserve that native region winding,
        // including the return bridges used to connect each glyph counter.
        const points = ring.map(p => [BigInt(kiRound(p.x * NM)), BigInt(kiRound(p.y * NM))]);
        const area = points.reduce((sum, p, i) => {
          const q = points[(i + 1) % points.length];
          return sum + p[0] * q[1] - p[1] * q[0];
        }, 0n);
        const native = area > 0n ? ring.slice().reverse() : ring;
        img.__drawContour(native.map((p) => ({ t: "L", x: p.x, y: p.y })), false);
      };
      for (const region of regions) drawDark(region);
      for (let i = 0; i < worldRings.length; i++) {
        if (depths[i] % 2 !== 0) drawDark(worldRings[i]);
      }
    }
  }

  for (const { contours, mapPoint, filled } of glyphDraws) {
    drawOpenTypeContours(img, contours, mapPoint, o.strokeWidth, o, filled);
  }
  for (const [a, b] of overbarDraws) {
    img.addLine(a[0], a[1], b[0], b[1], o.strokeWidth);
  }

  img.__lastTextBounds = {
    width: blockWidth,
    height: blockHeight,
    ascent,
    descent,
  };
  return img;
}

// Cadence artwork converts board units to mils, then inches, then six-place
// coordinate words. At a half word the even integer wins. Preserve the unit
// conversions in order, before the image rounds metric positions to nm.
function allegroFilmPosition(units, unitsPerMil, originMm, scale = 1e6) {
  const mils = units / unitsPerMil - originMm / 0.0254;
  const word = mils * 0.001 * scale;
  const lower = Math.floor(word);
  const rounded = word - lower === 0.5 && lower % 2 === 0 ? lower : Math.round(word);
  return originMm + rounded * 25.4 / scale;
}

function addTextHershey(img, x, y, text, o, textFilm) {
  const font = o.strokeFont || hersheyNewstroke;
  const capHeight = font.capHeight || 21;
  const baseline = font.baseline != null ? font.baseline : capHeight;
  const fontDescent = font.descent != null ? font.descent : 7;
  const scaleY = o.height / capHeight;
  // KiCad (size H W)：横纵可不等；用 widthScale 压/拉字宽维。
  const scaleX = scaleY * (o.widthScale || 1);
  // KiCad 只吃掉存储用的一个尾随 '\n'；`Channel 7\n\n` 仍保留一行空行参与行距。
  const lines = text.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const lineHeights = o.height * o.lineGap;
  // 行宽与下方 pen 的 KiROUND 逐字 advance 一致，避免 center/right 锚点偏 1nm。
  // Allegro：center/right 用 Cadence 行宽 (n-1)·adv+charWidth（样板 03 MH8 just=center）。
  const cadenceWidth = o.layout === "allegro" && o.fixedAdvance > 0;
  const lineRuns = lines.map((line) => parseKicadMarkup(line, o.layout === "kicad"));
  const widths = lineRuns.map((runs) =>
    lineWidthHersheyMm(
      runs,
      o.letterSpacing,
      font,
      o.height,
      o.widthScale || 1,
      o.fixedAdvance || 0,
      cadenceWidth
    )
  );
  const blockWidth = widths.length ? Math.max(0, ...widths) : 0;
  const blockHeight =
    lines.length <= 1 ? o.height : o.height + (lines.length - 1) * lineHeights;

  let anchorDy = 0;
  // KiCad font.cpp getLinePositions（stroke）：
  //   offset.x = sw/1.52；offset.y = H - sw*0.052；
  //   left 保留 offset.x；center 用 -w/2（丢掉 x fudge）；
  //   right 用 -(w + offset.x)；
  //   center/bottom 再按 firstLineBox=H*1.17 调 Y。
  // 我们的字形 Y 相对 KiCad 取反（ly = (baseline-fy)*s），故对 offset.y 取负。
  // Altium layout：无 KiCad fudge；bottom = 字盒底（descent 贴锚点）。
  const ascent = capHeight * scaleY;
  const descent = fontDescent * scaleY;
  // Altium / Allegro stick：无 KiCad stroke fudge；baseline 贴锚点。
  const altiumLayout = o.layout === "altium" || o.layout === "allegro";
  const italicTilt =
    !altiumLayout && o.italic === true ? KICAD_ITALIC_TILT : 0;
  // FONT::getLinePositions writes each offset into VECTOR2I before mirroring.
  // Keep the integer division here separate from the final glyph truncation.
  // PCB_TEXT::TransformTextToPolySet passes the original text attributes
  // to the font. Only the knockout strokes and margin use the limited pen.
  const strokeNm = Math.round(o.layoutStrokeWidth * 1e6);
  const strokeFudgeX = altiumLayout ? 0 : Math.trunc(strokeNm / 1.52) / 1e6;
  if (altiumLayout) {
    // 多行：baselineY = anchorDy - li*lineHeights；bottom = 末行 baseline 贴锚点。
    if (o.valign === "top") anchorDy = -o.height;
    else if (o.valign === "center") {
      anchorDy = -o.height / 2 + ((lines.length - 1) * lineHeights) / 2;
    } else if (o.valign === "bottom") {
      anchorDy = (lines.length - 1) * lineHeights;
    }
    // baseline → anchorDy = 0（首行）
  } else if (o.valign !== "baseline") {
    const heightNm = Math.round(o.height * 1e6);
    const offsetNm = Math.trunc(heightNm - strokeNm * 0.052);
    const blockNm = Math.trunc(heightNm * 1.17) + (lines.length - 1) * Math.round(lineHeights * 1e6);
    const alignNm = o.valign === "center" ? Math.trunc(blockNm / 2)
      : o.valign === "bottom" ? blockNm : 0;
    anchorDy = (alignNm - offsetNm) / 1e6;
  }

  const cos = Math.cos(o.angle * DEG2RAD);
  const sin = Math.sin(o.angle * DEG2RAD);

  // Pcbnew：字形点保持 double（scale/offset/mirror/rotate），CALLBACK_GAL
  // VECTOR2D→VECTOR2I 用 static_cast（向 0 截断），不是 KiROUND。
  // 故最终板坐标两侧都 Math.trunc；先 KiROUND Y 会在负 Y 上系统性 −1nm（085 B Silk）。
  const NM = 1e6;
  const toNm = (mm) => Math.round(mm * NM);
  const fromNm = (nm) => nm / NM;
  const kiRound = (d) =>
    d < 0 ? Math.trunc(d - 0.5) : Math.trunc(d + 0.5);
  const originXNm = toNm(x);
  const originYNm = toNm(y);
  // 字形偏移保持小数；roundGlyphXKi 仅兼容旧调用方。
  const glyphOffsetXNm = (fontUnit, sizeNm) => {
    const v = (fontUnit * sizeNm) / capHeight;
    if (o.roundGlyphXKi && !o.mirrorX) return kiRound(v);
    return v;
  };
  const glyphOffsetYNm = (fontUnit, sizeNm) =>
    (fontUnit * sizeNm) / capHeight;

  /** 局部 nm（可小数）→ 板坐标 mm；最终 IU = trunc（向 0）。 */
  function emitWorld(xLocalNm, yLocalNm) {
    let lx = xLocalNm;
    const ly = yLocalNm;
    if (o.mirrorX) lx = -lx;
    const rx = lx * cos - ly * sin;
    const ry = lx * sin + ly * cos;
    // Cadence quantizes placed stroke vertices, including mirrored text, in board units.
    if (o.layout === "allegro" && o.strokeGridMm) {
      const step = o.strokeGridMm;
      const gridNm = step * NM;
      if (!textFilm) {
        return [kiRound((originXNm + rx) / gridNm) * step,
                kiRound((originYNm + ry) / gridNm) * step];
      }
      // The label anchor came from the board grid via integer nm. Recover
      // that grid point before adding the rotated glyph displacement.
      const ix = kiRound(originXNm / gridNm) + kiRound(rx / gridNm);
      const iy = kiRound(originYNm / gridNm) + kiRound(ry / gridNm);
      const unitsPerMil = 0.0254 / step;
      return [allegroFilmPosition(ix, unitsPerMil, textFilm.x, textFilm.scale),
              allegroFilmPosition(iy, unitsPerMil, textFilm.y, textFilm.scale)];
    }
    return [
      fromNm(Math.trunc(originXNm + rx)),
      fromNm(Math.trunc(originYNm + ry)),
    ];
  }

  /** @type {[number, number, number, number][]} */
  const segs = [];
  for (let li = 0; li < lines.length; li++) {
    const runs = lineRuns[li];
    const w = widths[li];
    let ox = strokeFudgeX;
    if (o.align === "center") ox = altiumLayout ? -w / 2 : -Math.trunc(toNm(w) / 2) / NM;
    else if (o.align === "right") ox = -(w + strokeFudgeX);
    const baselineY = anchorDy - li * lineHeights;
    let penNm = 0;
    let lineCharCount = 0;
    // Cadence centres a fixed-pitch line on the board grid before placing
    // any strokes. An odd span moves the local origin by a whole grid unit
    // at the tie. Mirroring and rotation act on that same local origin.
    const grid = cadenceWidth && o.align === "center" &&
      runs.length === 1 && !runs[0].style ? o.strokeGridMm : 0;
    const cell = grid ? kiRound(o.charWidth / grid) : 0;
    const pitch = grid ? kiRound(o.fixedAdvance / grid) : 0;
    const span = grid ? cell + (hersheyChars(runs[0].text).length - 1) * pitch : 0;
    const oxNm = grid ? -kiRound(span / 2) * grid * NM : toNm(ox);
    const baselineYNm = toNm(baselineY);
    for (const run of runs) {
      const isSub = !!(run.style & 1);
      const isSuper = !!(run.style & 2);
      const isOver = !!(run.style & 4);
      const runScale = isSub || isSuper ? SUPER_SUB_SIZE : 1;
      // A board unit can be a fraction of a nanometre. Keep the declared
      // cell and pitch in that grid until the final vertex projection.
      const sizeXnm = grid ? cell * grid * NM : toNm(o.height * (o.widthScale || 1) * runScale);
      const sizeYnm = toNm(o.height * runScale);
      // KiCad GetTextAsGlyphs：sub 在 PCB +Y（字下方）偏移 0.15*H'，super 在 -Y 偏移 0.35*H'。
      // 我们的字形用 (baseline-fy) 把 Newstroke 的 +Y-down 翻成与 KiCad 字形轴相反：
      // 本地 +ly ≡ KiCad -y，故 sub/super 的 runDy 相对 KiCad 取反。
      let runDy = 0;
      if (isSub) runDy = -o.height * runScale * SUB_HEIGHT_OFFSET;
      else if (isSuper) runDy = o.height * runScale * SUPER_HEIGHT_OFFSET;
      const runDyNm = toNm(runDy);
      const runPen0Nm = penNm;
      const chars = hersheyChars(run.text);
      const spaceWidth = kicadSpaceWidth(font);
      for (let ci = 0; ci < chars.length; ci++) {
        const g = glyphForHershey(chars[ci], font);
        const strokes = g.s || [];
        for (const flat of strokes) {
          if (!flat || flat.length < 4) continue;
          let prev = null;
          for (let i = 0; i + 1 < flat.length; i += 2) {
            const fx = flat[i];
            const fy = flat[i + 1];
            let xFrac = oxNm + penNm + glyphOffsetXNm(fx, sizeXnm);
            const yFrac =
              baselineYNm + runDyNm + glyphOffsetYNm(baseline - fy, sizeYnm);
            if (italicTilt > 0) {
              // KiCad: x −= y_up·(1/8)；本地 ly=(baseline−fy) ≡ −y_up → x += ly·tilt。
              xFrac += glyphOffsetYNm(baseline - fy, sizeYnm) * italicTilt;
            }
            const [wx, wy] = emitWorld(xFrac, yFrac);
            if (prev) {
              segs.push([prev[0], prev[1], wx, wy]);
            }
            prev = [wx, wy];
          }
        }
        // Altium Stroke：等宽字盒；KiCad：cursor.x += KiROUND(glyphExtents.x)
        if (o.fixedAdvance > 0) {
          penNm += grid ? pitch * grid * NM : Math.round(o.fixedAdvance * runScale * NM);
        } else if (chars[ci] === "\t") {
          const tab = applyKicadTab(
            penNm,
            0,
            sizeXnm,
            spaceWidth,
            lineCharCount
          );
          penNm = Math.trunc(tab.pen);
          lineCharCount = tab.charCount;
        } else {
          penNm += Math.round(
            (glyphAdvanceHershey(g) * sizeXnm) / capHeight
          );
          if (ci + 1 < run.text.length) {
            penNm += Math.round((o.letterSpacing * sizeXnm) / capHeight);
          }
        }
        if (!(o.fixedAdvance > 0)) lineCharCount++;
      }
      if (isOver && penNm > runPen0Nm) {
        // KiCad FONT::drawMarkup：Y+向下时 overbar 在 baseline.y − 1.23×H（朝字顶）。
        // 本路径字形已用 (baseline−fy) 翻成局部 +ly≡字顶，故 overbar 取 +1.23×H。
        // 旧式 −0.05×H 会画到字脚一侧（013 `~{RES-OUT}` 等顶线全落到 file1_only）。
        const yOverNm =
          baselineYNm +
          runDyNm +
          Math.round(o.height * runScale * KICAD_OVERBAR_HEIGHT * NM);
        // barTrim = size.x × 0.1，缩短两端以免圆头显得过长。
        const trimNm = Math.round(o.height * (o.widthScale || 1) * runScale * KICAD_OVERBAR_END_TRIM * NM);
        const x0Nm = oxNm + runPen0Nm + trimNm;
        const x1Nm = oxNm + penNm - trimNm;
        if (x1Nm > x0Nm) {
          const [wx0, wy0] = emitWorld(x0Nm, yOverNm);
          const [wx1, wy1] = emitWorld(x1Nm, yOverNm);
          segs.push([wx0, wy0, wx1, wy1]);
        }
      }
    }
  }

  // 调用方只要 Newstroke 中心线时，不再描边。阻焊最小桥宽路径要把同一批线段收成多边形。
  if (o.collectSegments) return segs;

  // KiCad PCB_TEXT knockout：从旋转后的外框中减去圆头笔画的并集。
  if (o.inverted) {
    const sw = o.strokeWidth || 0;
    // GetKnockoutTextMargin：max(KiROUND(th/2), KiROUND(H/9))，IU 整数。
    const marginNm = Math.max(
      kiRound((sw / 2) * NM),
      kiRound((o.height / 9) * NM)
    );
    const ang = (o.angle || 0) * DEG2RAD;
    const cUn = Math.cos(-ang);
    const sUn = Math.sin(-ang);
    // 解旋到字本地再取整型框（与 pcb_text.cpp buildBoundingHull / BOX2I 一致）。
    const toLocalNm = (wx, wy) => {
      const dx = wx - x;
      const dy = wy - y;
      return {
        x: kiRound((dx * cUn - dy * sUn) * NM),
        y: kiRound((dx * sUn + dy * cUn) * NM),
      };
    };
    let minXnm = Infinity;
    let minYnm = Infinity;
    let maxXnm = -Infinity;
    let maxYnm = -Infinity;
    const absorb = (lx, ly) => {
      if (lx < minXnm) minXnm = lx;
      if (ly < minYnm) minYnm = ly;
      if (lx > maxXnm) maxXnm = lx;
      if (ly > maxYnm) maxYnm = ly;
    };
    // 与 KiCad 相同：TransformOvalToPolygon 顶点解旋并取整后构成 BOX2I。
    for (const s of segs) {
      const ring = ovalToPolygonRing(s[0], s[1], s[2], s[3], sw, ARC_HIGH_DEF_MM);
      if (!ring || !ring.length) {
        const halfNm = Math.trunc((sw / 2) * NM);
        for (let i = 0; i < 4; i += 2) {
          const lp = toLocalNm(s[i], s[i + 1]);
          absorb(lp.x - halfNm, lp.y - halfNm);
          absorb(lp.x + halfNm, lp.y + halfNm);
        }
        continue;
      }
      for (const p of ring) {
        const lp = toLocalNm(p.x, p.y);
        absorb(lp.x, lp.y);
      }
    }
    // 纯空格无笔画：KiCad SHAPE_POLY_SET::BBox 是默认 BOX2I(0,0)，Inflate(margin)
    // 后绕 GetDrawPos 旋转（0326 空格 knockout 方块落到板外）。勿用字位本地 0。
    if (!Number.isFinite(minXnm)) {
      const cR = Math.cos(ang);
      const sR = Math.sin(ang);
      const corners = [
        [-marginNm, -marginNm],
        [marginNm, -marginNm],
        [marginNm, marginNm],
        [-marginNm, marginNm],
      ].map(([wxNm, wyNm]) => {
        const dx = wxNm - originXNm;
        const dy = wyNm - originYNm;
        const rxNm = kiRound(dx * cR - dy * sR);
        const ryNm = kiRound(dx * sR + dy * cR);
        return {
          x: fromNm(originXNm + rxNm),
          y: fromNm(originYNm + ryNm),
        };
      });
      if (typeof img.__drawContour === "function") {
        img.__drawContour(
          corners.map((p) => ({ t: "L", x: p.x, y: p.y })),
          false
        );
      } else if (typeof img.addRect === "function") {
        const xs = corners.map((p) => p.x);
        const ys = corners.map((p) => p.y);
        const x0 = Math.min(...xs);
        const y0 = Math.min(...ys);
        const area = img.addRect(x0, y0, Math.max(...xs) - x0, Math.max(...ys) - y0);
        if (area && typeof area.endArea === "function") area.endArea();
      }
    } else if (Number.isFinite(minXnm)) {
      // BOX2I::BBox(margin)：按实际笔画轮廓外扩，旋回后的四个角直接参与成面。
      const cR = Math.cos(ang);
      const sR = Math.sin(ang);
      const corners = [
        [minXnm - marginNm, minYnm - marginNm],
        [maxXnm + marginNm, minYnm - marginNm],
        [maxXnm + marginNm, maxYnm + marginNm],
        [minXnm - marginNm, maxYnm + marginNm],
      ].map(([lxNm, lyNm]) => {
        // RotatePoint(IU)：浮点旋后再 KiROUND 回整数。
        const rxNm = kiRound(lxNm * cR - lyNm * sR);
        const ryNm = kiRound(lxNm * sR + lyNm * cR);
        return {
          x: fromNm(originXNm + rxNm),
          y: fromNm(originYNm + ryNm),
        };
      });
      const xs = corners.map((p) => p.x);
      const ys = corners.map((p) => p.y);
      const x0 = Math.min(...xs);
      const y0 = Math.min(...ys);
      const bw = Math.max(...xs) - x0;
      const bh = Math.max(...ys) - y0;
      const ok = drawKnockoutLikeKicad(img, corners, segs, sw);
      if (!ok) {
        if (typeof img.addRect === "function") {
          const area = img.addRect(x0, y0, bw, bh);
          if (area && typeof area.endArea === "function") area.endArea();
        }
        for (const s of segs) {
          if (skipDegenerateStrokeSeg(s)) continue;
          img.addLine(s[0], s[1], s[2], s[3], sw, true);
        }
      }
    }
  } else {
    for (const s of segs) {
      if (skipDegenerateStrokeSeg(s)) continue;
      img.addLine(s[0], s[1], s[2], s[3], o.strokeWidth, o.clear);
    }
  }

  img.__lastTextBounds = {
    width: blockWidth,
    height: blockHeight,
    ascent,
    descent,
  };
  return img;
}

/**
 * @param {object} img
 * @param {number} x
 * @param {number} y
 * @param {string} text
 * @param {object} [opts]
 */
/**
 * Altium Stroke*：圆笔中心线 + .Fnt 比例字距。
 * 坐标系：字高归一到 1.0；y=0 为字底，+y 向上（与 Texts6 Height 对齐）。
 */
/** Altium 金标丝印不写零长 D03；.Fnt 重合顶点/占位段同 KiCad 段表过滤。 */
function skipDegenerateStrokeSeg(s) {
  const dx = s[2] - s[0];
  const dy = s[3] - s[1];
  return dx * dx + dy * dy <= 1e-12;
}


/**
 * Altium Stroke 真框（boxW）：串宽超过框宽时按空格折行（AD046「12V EXT」）。
 * 用 .Fnt advance 度量；无空格不可折；已含换行不二次折。
 * @param {string} face
 * @param {string} line
 * @param {number} scale
 * @param {number} boxW
 * @returns {string[]|null}
 */
function wrapAltiumStrokeLineToBox(face, line, scale, boxW, tol, wholeAu = false) {
  if (!(boxW > 0) || !(scale > 0) || !line) return null;
  if (/\r|\n/.test(line)) return null;
  // 串宽 = 前 n-1 字 advance + 末字笔画右缘（Altium 文字框贴墨迹，不含末字右侧留白）。
  // 框宽出自 Altium 自家度量，与 .Fnt 差不足一笔宽时视为同宽（AD059 ALIGN CONENCTORS
  // 框 31.244 vs 墨迹 31.323，金标单行不折）。
  // 按源 AU 排版时逐字取整，恰好相等的末字右缘仍在框内。
  const lim = wholeAu ? boxW : boxW + (tol > 0 ? tol : 0) + 1e-9;
  const distance = n => wholeAu ? Math.round(n * scale) : n * scale;
  const measure = (s) => {
    let w = 0;
    for (let i = 0; i < s.length; i++) {
      const g = altiumStrokeGlyph(face, s[i]);
      if (i < s.length - 1) {
        w += distance(g.advance || 0);
      } else {
        // 竖线字形的最右笔画可以恰好在原点。只有空白字才用进给宽度。
        let xr = -Infinity;
        for (const st of g.strokes || []) for (const p of st) xr = Math.max(xr, p[0]);
        w += distance(Number.isFinite(xr) ? xr : g.advance || 0);
      }
    }
    return w;
  };
  if (measure(line) <= lim) return null;
  // 按原串切行。行内连续空格各有独立的 .Fnt advance，只有断行处的间隔被消耗。
  /** @type {string[]} */
  const out = [];
  let start = 0;
  let end = 0;
  for (const word of line.matchAll(/\S+/g)) {
    const next = word.index + word[0].length;
    if (end > start && measure(line.slice(start, next)) > lim) {
      out.push(line.slice(start, end));
      start = word.index;
    }
    end = next;
  }
  if (end > start) out.push(line.slice(start, end));
  return out.length > 1 ? out : null;
}

/** .Fnt 文本框的对齐点已在导入时旋转到板坐标。所有行先在局部毫米坐标排版。 */
function layoutAltiumFrame(face, text, o) {
  const scale = o.height;
  const sw = o.strokeWidth;
  const paragraphs = String(text).split(/\r?\n/);
  // 末尾的换行结束当前行。连续的换行仍各占一个行单元。
  if (paragraphs.length > 1 && paragraphs.at(-1) === "") paragraphs.pop();
  // 每字进给和末字右缘分别取整为 AU。框宽不能先舍入到最近的整字格。
  const height = o.strokeHeightAu;
  const pen = Math.round(sw * 10000 / 0.0254);
  // Default 框的左右内距分别包含两个整数半笔宽，奇数笔宽不进位。
  const inset = face === "default" ? 2 * Math.trunc(pen / 2) : pen;
  const columns = Math.round(o.boxWidth * 10000 / 0.0254) - 2 * inset;
  const lines = [];
  const continuations = new Set();
  for (let p = 0; p < paragraphs.length; p++) {
    const line = paragraphs[p];
    const parts = wrapAltiumStrokeLineToBox(face, line, height, columns, 0, true) || [line];
    // The last glyph can fit by ink width while its advance already puts
    // the pen outside the frame. Carry only the spaces starting beyond
    // the last column into the next explicit line, without adding a row.
    if (columns > 0 && p + 1 < paragraphs.length && line.endsWith(" ")) {
      const last = parts.length - 1;
      const tail = line.slice(line.trimEnd().length);
      const body = parts[last].trimEnd();
      const advance = ch => Math.round(altiumStrokeGlyph(face, ch).advance * height);
      let column = 0;
      for (const ch of body) column += advance(ch);
      let i = 0;
      while (i < tail.length && column < columns) column += advance(tail[i++]);
      parts[last] = body + tail.slice(0, i);
      paragraphs[p + 1] = tail.slice(i) + paragraphs[p + 1];
    }
    for (const [index, part] of parts.entries()) {
      if (index > 0) continuations.add(lines.length);
      lines.push(part);
    }
  }
  const baselines = altiumFrameBaselines(face, lines, scale, sw, continuations);
  const rows = [];
  let blockWidth = 0;
  let top = -Infinity;
  let bottom = Infinity;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let left = /^\s/.test(line) ? 0 : Infinity;
    let right = -Infinity;
    let pen = 0;
    for (const ch of line) {
      const g = altiumStrokeGlyph(face, ch);
      for (const stroke of g.strokes) {
        for (const [fx, fy] of stroke) {
          left = Math.min(left, pen + fx * scale);
          right = Math.max(right, pen + fx * scale);
          top = Math.max(top, baselines[i] + fy * scale);
          bottom = Math.min(bottom, baselines[i] + fy * scale);
        }
      }
      pen += strokeAdvance(g, o);
    }
    if (!Number.isFinite(right)) {
      // 空行参与块高计算，横向不占墨迹宽度。
      bottom = Math.min(bottom, baselines[i]);
      top = Math.max(top, baselines[i] + (face === "default" ? scale * 6 / ALTIUM_DEFAULT_STROKE_DIVISOR : scale * 21 / ALTIUM_SANS_SERIF_DIVISOR));
      continue;
    }
    const ox = o.align === "center" ? -(left + right) / 2
      : o.align === "right" ? -sw - right : sw - left;
    rows.push({ line, ox, baselineY: baselines[i] });
    blockWidth = Math.max(blockWidth, right - left);
  }
  // 居中内容溢出框高时，最下行仍保留底部内距。
  const dy = o.valign === "center" ? Math.max(-(top + bottom) / 2, sw - o.boxHeight / 2 - bottom)
    : o.valign === "top" ? -sw - top : sw - bottom;
  for (const row of rows) row.baselineY += dy;
  return { rows, blockWidth, blockHeight: top - bottom };
}

// A stroke pen advances by whole Altium units (0.0001 mil) per glyph.
// Measure and draw with the same advances, including spaces.
function strokeAdvance(glyph, o) {
  return o.strokeHeightAu != null
    ? Math.round(glyph.advance * o.strokeHeightAu) * 0.0254 / 10000
    : glyph.advance * o.height;
}

// One AU is 127/500 of an X45 tick. The sheet offset uses fixed point.
// A D01 endpoint uses decimal rounding at exact half ticks, then passes
// through the single precision plotter in sheet-relative coordinates.
function sheetMillimetres(au) {
  return Math.sign(au) * Math.floor((Math.abs(au) * 127 + 250) / 500) / 1e5;
}

// Region vertices use fixed-point conversion even at a half tick.
function regionPlotMm(au) {
  const mm = sheetMillimetres(au);
  return Math.sign(mm) * Math.round(Math.abs(Math.fround(mm)) * 1e5) / 1e5;
}

function strokePlotMm(au) {
  const mm = Math.abs(au) % 500 === 250
    ? Number((au * 0.0254 / 10000).toFixed(5))
    : sheetMillimetres(au);
  return Math.sign(mm) * Math.round(Math.abs(Math.fround(mm)) * 1e5) / 1e5;
}

function layoutAltiumStrokeText(face, x, y, text, o) {
  const scale = o.height;
  const boxWEarly = o.boxWidth;
  const boxHEarly = o.boxHeight;
  // 单行 AD 笔画字保留没有对应轮廓的码位，统一走字库的缺字字形。
  let lines = o.altiumSingleLineStroke ? [String(text)] : String(text).split(/\r\n|\r|\n/);
  while (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  const sourceSingleLine = lines.length === 1;
  // 真框超宽按空格折行（AD046 12V EXT；AD073 Pounder 已有换行仍可能超框）。
  let didWrapToBox = false;
  if (boxWEarly > 0) {
    /** @type {string[]} */
    const wrappedLines = [];
    for (const ln of lines) {
      const wrapped = wrapAltiumStrokeLineToBox(
        face,
        ln,
        scale,
        boxWEarly,
        typeof o.strokeWidth === "number" ? o.strokeWidth : 0,
      );
      if (wrapped) {
        wrappedLines.push(...wrapped);
        didWrapToBox = true;
      } else {
        wrappedLines.push(ln);
      }
    }
    if (didWrapToBox) lines = wrappedLines;
  }
  // 多行行距：Default 用 .Fnt 原生；Sans 0.2mm 外间隙；其它 MULTILINE_PITCH。
  const OVERSIZED_PITCH_OVER_H = 2.97091 / 1.5;
  const MULTILINE_PITCH_OVER_H = 2.27961 / 1.5;
  // 竖排 2 行 L1 路径基线 / sw（金标 0.41424/0.2）；L0=pitch+该值
  const VERT_2LINE_L1_INSET_OVER_SW = 0.41424158 / 0.2;
  const strokeW =
    typeof o.strokeWidth === "number" && o.strokeWidth > 0 ? o.strokeWidth : 0;
  const boxH = boxHEarly;
  const boxW = boxWEarly;
  const boxed = boxH > 0 || boxW > 0;
  // 仅源串单行折行后按框心排版（AD046 12V EXT）。已有换行的多行（AD073 Pounder）
  // 金标仍左下，勿因其中一行超框把整块移到框心。
  if (
    didWrapToBox &&
    sourceSingleLine &&
    boxW > 0 &&
    boxH > 0 &&
    o.align !== "center" &&
    (o.valign === "bottom" || o.valign === "baseline" || !o.valign)
  ) {
    const swIns =
      typeof o.strokeWidth === "number" && o.strokeWidth > 0 ? o.strokeWidth : 0;
    const lx = boxW / 2 - swIns;
    const ly = boxH / 2 - swIns;
    const rad = ((Number(o.angle) || 0) * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    x += lx * c - ly * s;
    y += lx * s + ly * c;
    o = Object.assign({}, o, { align: "center", valign: "center" });
  }
  const rot = ((Number(o.angle) || 0) % 360 + 360) % 360;
  const vertical = Math.abs(rot - 90) < 1 || Math.abs(rot - 270) < 1;
  const oversizedBox =
    lines.length >= 2 && boxH >= 2 * lines.length * o.height;
  const vertTwoLine = lines.length === 2 && vertical && !oversizedBox;
  let lineHeights = o.height * altiumStrokeLineAdvance(face);
  let topAlignInBox = false;
  let boxPitchFilled = false;
  if (lines.length >= 2) {
    if (oversizedBox) lineHeights = o.height * OVERSIZED_PITCH_OVER_H;
    else if (face === "sans" && Math.abs(strokeW - 0.2) < 1e-6) {
      lineHeights = 1.2 * o.height + 0.47961;
    } else if (face !== "default") {
      lineHeights = o.height * MULTILINE_PITCH_OVER_H;
    }
    if (boxH > 0 && strokeW > 0) {
      const boxPitch = boxH - o.height - 2 * strokeW;
      // 竖排填框：亦须 strokeBoxPad（AD006 12V）；默认关以免伤 AD001/2。
      // 横排填框/顶齐：仅 strokeBoxPad（AD003 Spy/FPGA）；AD001 RGB 勿填。
      if (vertical && o.strokeBoxPad === true && boxPitch > lineHeights) {
        lineHeights = boxPitch - 1.2 * strokeW;
        topAlignInBox = true;
        boxPitchFilled = true;
      } else if (!vertical && o.strokeBoxPad === true && !oversizedBox) {
        if (boxPitch > lineHeights * 1.2) {
          lineHeights = boxH - o.height - 4 * strokeW;
          topAlignInBox = true;
        } else if (boxPitch > lineHeights) {
          lineHeights = boxPitch;
          boxPitchFilled = true;
        }
      }
    }
  }
  const frameBaselines = (
    face === "default" && (rot === 0 || rot === 180) &&
    lines.length > 1 && !didWrapToBox && o.valign === "bottom" &&
    boxW > 0 && boxH > 0 && strokeW > 0
  ) ? altiumFrameBaselines(face, lines, scale, strokeW) : null;
  const widths = lines.map((ln) => {
    let w = 0;
    for (let i = 0; i < ln.length; i++) {
      w += strokeAdvance(altiumStrokeGlyph(face, ln[i]), o);
    }
    return w;
  });
  const blockWidth = widths.length ? Math.max(0, ...widths) : 0;
  const baselineSpan = frameBaselines
    ? frameBaselines[0] - frameBaselines[lines.length - 1]
    : (lines.length - 1) * lineHeights;
  const blockHeight = o.height + baselineSpan;

  // 圆笔半宽外扩：
  // - 单行无框/baseline：路径贴锚点，墨水左/底缘 ≈ 锚点 − sw/2（位号 DUT）
  // - 多行 bottom 横排：路径相对锚点内缩 sw（金标 RGB 墨水左/底 ≈ 锚点 + sw/2）
  // - 单行有框 bottom：仅 strokeBoxPad（AD003 CURRENT）；位号框勿开（AD001）。
  // - 多行 bottom 竖排 2 行：L1 内缩 sw×(0.41424/0.2)（金标 AUDIO/AIN）
  // - 双向居中的单行文本框：按导入的框心对齐。
  // - 其余 center 文本沿用对应的基线和框高。
  const strokeInset =
    typeof o.strokeWidth === "number" && o.strokeWidth > 0 ? o.strokeWidth : 0;
  const multilineBottom = o.valign === "bottom" && lines.length > 1;
  const boxedSingleBottom =
    o.valign === "bottom" &&
    lines.length === 1 &&
    o.strokeBoxPad === true &&
    strokeInset > 0;
  const padBottom = multilineBottom || boxedSingleBottom;
  const centerStroke = o.valign === "center" && strokeInset > 0;
  // 正式文本框的中心由导入器提供，笔画应在该中心两侧对称排布。
  const singleCenteredFrame =
    o.align === "center" && lines.length === 1 && boxW > 0 && boxH > 0;
  const centeredFrame = centerStroke && singleCenteredFrame;
  const centerInset = didWrapToBox || centeredFrame ? 0 : strokeInset;
  // 框的底边中点已由导入器确定。用笔画左右边界居中，排除末字尾随字距。
  const centerInk = singleCenteredFrame && !o.inverted &&
    (o.valign === "bottom" || o.valign === "baseline");
  // 竖排填框（12V）：金标 L0/L1 底均为 +1·sw，不用 AUDIO/AIN 的 2.07·sw。
  const vertTwoLineBottomInset =
    vertTwoLine && !boxPitchFilled
      ? strokeInset * VERT_2LINE_L1_INSET_OVER_SW
      : strokeInset;

  // Snap the outer corner after substitution. A quote can extend above
  // the cap line and a descender can move the lower edge below the baseline.
  const leftCorner = o.altiumStrokeOriginAu && !boxW && !boxH && lines.length === 1 &&
    o.align === "left" && (o.valign === "top" || o.valign === "bottom");
  let anchorDy = 0;
  if (leftCorner) {
    const { min, max } = altiumStrokeLineYBounds(face, lines[0]);
    const top = o.valign === "top";
    const edge = top ? max : min;
    const offset = Number.isFinite(edge) ? Math.round(edge * o.strokeHeightAu) : 0;
    anchorDy = (top ? -strokeInset : strokeInset) - offset * 0.0254 / 10000;
  } else if (o.valign === "top") anchorDy = -o.height;
  else if (o.valign === "center") {
    const multi = ((lines.length - 1) * lineHeights) / 2;
    // 松框 −boxH/2：仅 strokeBoxPad 或显式松框（AD005）；默认 −H/2−sw（AD001 P2）。
    // didWrapToBox 已把锚点移到框心，勿再 −boxH/2（AD046 12V EXT）。
    if (
      !didWrapToBox &&
      !centeredFrame &&
      centerStroke &&
      boxH > o.height + 2 * strokeInset + 1e-4 &&
      (o.strokeBoxPad === true || boxH > o.height + 2 * strokeInset + 0.05)
    ) {
      anchorDy = -boxH / 2 + multi;
    } else {
      anchorDy = -o.height / 2 + multi;
      if (centerStroke) anchorDy -= centerInset;
    }
  } else if (o.valign === "bottom") {
    if (topAlignInBox) {
      // L0 顶到框内顶 −sw；L1 = L0 − pitch（Spy：ay+3·sw）
      anchorDy = boxH - strokeInset - o.height;
    } else {
      anchorDy = (lines.length - 1) * lineHeights;
      if (padBottom) anchorDy += vertTwoLineBottomInset;
    }
    if (lines.length === 1 && boxW > 0 && boxH > 0) {
      // 文本框按字形下缘对齐。字形中的下伸笔画可低于字体基线。
      const { min: bottom } = altiumStrokeLineYBounds(face, lines[0]);
      if (Number.isFinite(bottom)) anchorDy -= bottom * scale;
    }
  }
  // baseline → anchorDy = 0

  // 横排左缘 1×sw（RGB/AUDIO/CURRENT）；竖排填框多行金标起笔 ≈2.0877×sw
  // （AD006 12V：OY−maxY=0.4593，2×sw=0.44 仍偏 0.019）。
  // 竖排 L1 高向内缩见 vertTwoLineBottomInset。
  const strokeLeft = leftCorner ? strokeInset :
    o.align === "left" && padBottom
      ? strokeInset *
        (vertical && multilineBottom && boxPitchFilled ? 2.0877 : 1)
      : 0;

  const rows = [];
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const w = widths[li];
    let ox = strokeLeft;
    // center：
    // - middle+stroke（P2）：path 中线落在 OX−sw（与 Y：midY=OY−sw 同构；
    //   金标 path mid=128.600=OX−0.254；仅 −advW/2 会偏右 ≈0.0835mm）
    // - 底边居中的有框单行使用实际笔画宽度，无框保留字符进给宽度。
    if (o.align === "center") {
      if (centerStroke || centerInk) {
        const inset = centerInk ? 0 : centerInset;
        let pMin = Infinity;
        let pMax = -Infinity;
        let pPen = 0;
        for (let pci = 0; pci < line.length; pci++) {
          const pg = altiumStrokeGlyph(face, line[pci]);
          for (const poly of pg.strokes || []) {
            for (const pt of poly || []) {
              const px = pPen + pt[0] * scale;
              if (px < pMin) pMin = px;
              if (px > pMax) pMax = px;
            }
          }
          pPen += strokeAdvance(pg, o);
        }
        if (Number.isFinite(pMin) && Number.isFinite(pMax) && pMax >= pMin) {
          ox = -inset - (pMin + pMax) / 2;
        } else {
          ox = -w / 2 - inset;
        }
      } else {
        ox = -w / 2;
        if (strokeInset > 0 && o.valign !== "center") ox += strokeInset / 2;
      }
    } else if (o.align === "right") ox = -w;
    const baselineY = frameBaselines ? frameBaselines[li] : anchorDy - li * lineHeights;
    rows.push({ line, ox, baselineY });
  }
  return { x, y, rows, blockWidth, blockHeight };
}

function addTextAltiumStroke(img, x, y, text, o) {
  const face = resolveAltiumStrokeFace(
    o.strokeFontName ||
      (typeof o.strokeFont === "string" ? o.strokeFont : "") ||
      (typeof o.font === "string" ? o.font : "")
  );
  // Only a complete source origin enables AU plotting. A rounded sheet
  // coordinate alone cannot distinguish the original integer anchors.
  const au = mm => Math.round(mm * 10000 / 0.0254);
  const origin = o.altiumStrokeOriginAu;
  // 普通框和自由文字都画 D01。框只决定局部排版，旋转后的端点共用图纸原点。
  if (o.inverted || o.invertedRect ||
      !Number.isSafeInteger(origin?.x) || !Number.isSafeInteger(origin?.y)) {
    o.altiumStrokeOriginAu = undefined;
  } else {
    o.strokeHeightAu = au(o.height);
    o.height = o.strokeHeightAu * 0.0254 / 10000;
  }
  const scale = o.height; // font unit 1.0 == height mm
  // 单行也在框内按墨迹和笔宽排版。末尾单个换行只结束当前行。
  // Sans / Serif 单行底中锚点在导入时已内缩，不能在这里重复位移。
  const preInset = face !== "default" && o.align === "center" && o.valign === "bottom" &&
    !/\n[\s\S]/.test(text);
  const frame = !preInset && !o.inverted && o.boxWidth > 0 && o.boxHeight > 0 && o.valign !== "baseline";
  if (frame) o.strokeHeightAu = au(scale);
  const layout = frame ? layoutAltiumFrame(face, text, o)
    : layoutAltiumStrokeText(face, x, y, text, o);
  const { rows, blockWidth, blockHeight } = layout;
  x = layout.x ?? x;
  y = layout.y ?? y;
  const grid = o.altiumStrokeOriginAu;
  const baseX = grid && au(x) - grid.x;
  const baseY = grid && au(y) - grid.y;
  const sheetX = grid && sheetMillimetres(grid.x);
  const sheetY = grid && sheetMillimetres(grid.y);
  const cos = Math.cos(o.angle * DEG2RAD);
  const sin = Math.sin(o.angle * DEG2RAD);
  function mapPoint(lx, ly) {
    if (o.mirrorX) lx = -lx;
    const rx = lx * cos - ly * sin;
    const ry = lx * sin + ly * cos;
    if (grid) {
      return [sheetX + strokePlotMm(baseX + au(rx)), sheetY + strokePlotMm(baseY + au(ry))];
    }
    // Altium stroke endpoints use the X45 plot grid. Quantize after the
    // complete transform so repeated advances retain their full precision.
    return [Math.round((x + rx) * 1e5) / 1e5, Math.round((y + ry) * 1e5) / 1e5];
  }

  /** @type {[number, number, number, number][]} */
  const segs = [];
  for (const { line, ox, baselineY } of rows) {
    let pen = 0;
    for (let ci = 0; ci < line.length; ci++) {
      const g = altiumStrokeGlyph(face, line[ci]);
      const strokes = g.strokes || [];
      for (const poly of strokes) {
        if (!poly || poly.length < 2) continue;
        let prev = null;
        let prevFx = null;
        let prevFy = null;
        for (let i = 0; i < poly.length; i++) {
          const fx = poly[i][0];
          const fy = poly[i][1];
          // 重合顶点→零长 addLine→C flash。AD005 金标丝印 D03=0；跳过即可
          // （折角仍有圆头；i/j 纯点暂略，避免 469×C0.15 抬 F Silk）。
          if (prevFx != null && fx === prevFx && fy === prevFy) continue;
          // font +y up → board +y up；字底 y=0
          const lx = ox + pen + fx * scale;
          const ly = baselineY + fy * scale;
          const pt = mapPoint(lx, ly);
          if (prev) segs.push([prev[0], prev[1], pt[0], pt[1]]);
          prev = pt;
          prevFx = fx;
          prevFy = fy;
        }
      }
      pen += strokeAdvance(g, o);
    }
  }

  if (o.inverted && o.invertedRect && o.boxWidth > 0 && o.boxHeight > 0 && img.__drawContour) {
    // 声明的反白矩形按九点锚点落框。空白标签没有笔画，框本身就是墨区。
    let x0 = 0, y0 = 0, x1 = o.boxWidth, y1 = o.boxHeight;
    if (o.align === "center") {
      x0 = -o.boxWidth / 2;
      x1 = o.boxWidth / 2;
    } else if (o.align === "right") {
      x0 = -o.boxWidth;
      x1 = 0;
    }
    if (o.valign === "center" || o.valign === "middle") {
      y0 = -o.boxHeight / 2;
      y1 = o.boxHeight / 2;
    } else if (o.valign === "top") {
      y0 = -o.boxHeight;
      y1 = 0;
    }
    img.__drawContour(
      [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([lx, ly]) => {
        const [wx, wy] = mapPoint(lx, ly);
        return { t: "L", x: wx, y: wy };
      }),
      false
    );
    for (const s of segs) {
      if (skipDegenerateStrokeSeg(s)) continue;
      img.addLine(s[0], s[1], s[2], s[3], o.strokeWidth || 0, true);
    }
  } else if (o.inverted) {
    // 与 Hershey 阴文同口径：AABB knockout + 线段挖空
    const sw = o.strokeWidth || 0;
    const margin = Math.max(sw / 2, o.height / 9);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const s of segs) {
      for (let i = 0; i < 4; i += 2) {
        const px = s[i];
        const py = s[i + 1];
        if (px < minX) minX = px;
        if (py < minY) minY = py;
        if (px > maxX) maxX = px;
        if (py > maxY) maxY = py;
      }
    }
    if (Number.isFinite(minX)) {
      const pad = margin + sw / 2;
      img.__drawContour(
        [
          { t: "L", x: minX - pad, y: minY - pad },
          { t: "L", x: maxX + pad, y: minY - pad },
          { t: "L", x: maxX + pad, y: maxY + pad },
          { t: "L", x: minX - pad, y: maxY + pad },
        ],
        false
      );
      for (const s of segs) {
        if (skipDegenerateStrokeSeg(s)) continue;
        img.addLine(s[0], s[1], s[2], s[3], sw, true);
      }
    }
  } else {
    for (const s of segs) {
      if (skipDegenerateStrokeSeg(s)) continue;
      img.addLine(s[0], s[1], s[2], s[3], o.strokeWidth, o.clear);
    }
  }

  img.__lastTextBounds = {
    width: blockWidth,
    height: blockHeight,
    ascent: o.height,
    descent: 0,
  };
  return img;
}

/** 与 addText 同一套 Newstroke 排版，返回板坐标毫米线段 [x1,y1,x2,y2]。 */
function kicadStrokeSegments(x, y, text, opts) {
  if (typeof text !== "string") {
    throw new Error("kicadStrokeSegments(x, y, text, opts?): text must be a string");
  }
  const o = normalizeOpts(opts || {}, text);
  o.collectSegments = true;
  return addTextHershey(null, x, y, text, o);
}

function addText(img, x, y, text, opts, textFilm) {
  if (typeof text !== "string") {
    throw new Error("addText(x, y, text, opts?): text must be a string");
  }
  if (
    typeof x !== "number" ||
    typeof y !== "number" ||
    Number.isNaN(x) ||
    Number.isNaN(y)
  ) {
    throw new Error("addText(x, y, text) requires numeric anchor");
  }

  const o = normalizeOpts(opts, text);
  if (o.fontFile) {
    return addTextOpenType(img, x, y, text, o);
  }
  // Altium Stroke*：用 .Fnt 字形/字距，勿走 Hershey + 扫参 fixedAdvance
  // Allegro stick 仍走 Hershey 路径（ansifont→allegro-stick.json），勿进 Altium .Fnt。
  if (o.layout === "altium") {
    return addTextAltiumStroke(img, x, y, text, o);
  }
  return addTextHershey(img, x, y, text, o, textFilm);
}

module.exports = {
  addText,
  kicadStrokeSegments,
  fontMeta: {
    name: hersheyNewstroke.name,
    capHeight: hersheyNewstroke.capHeight,
    baseline: hersheyNewstroke.baseline,
    ascent: hersheyNewstroke.ascent,
    descent: hersheyNewstroke.descent,
  },
  resolveStrokeFont,
  resolveAltiumStrokeFace,
  loadOpenTypeFont,
  needsOutlineFont,
  resolveSystemFont,
};
