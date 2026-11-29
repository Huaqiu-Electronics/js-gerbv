/**
 * 解析本机可用于 opentype.js 的默认字体（仅 TTF/OTF；TTC 不可用）。
 * 优先环境变量 JS_GERBV_FONT / GERBV_FONT，再按平台候选列表。
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");

/** @type {string|null|undefined} */
let cachedPath;
/** @type {string|null|undefined} */
let cachedCjkPath;

function isUsableFontFile(p) {
  if (!p || typeof p !== "string") return false;
  const ext = path.extname(p).toLowerCase();
  if (ext !== ".ttf" && ext !== ".otf") return false;
  try {
    return fs.existsSync(p) && fs.statSync(p).isFile();
  } catch (_) {
    return false;
  }
}

function winFontsDir() {
  const windir = process.env.WINDIR || process.env.SystemRoot || "C:\\Windows";
  return path.join(windir, "Fonts");
}

/**
 * 含 CJK 倾向的候选（opentype 可读的单文件）。
 * @returns {string[]}
 */
function cjkCandidates() {
  const home = os.homedir();
  if (process.platform === "darwin") {
    return [
      "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
      "/Library/Fonts/Arial Unicode.ttf",
      path.join(home, "Library/Fonts/Arial Unicode.ttf"),
      // 部分环境有拆开的 Source Han / Noto SC
      path.join(home, "Library/Fonts/NotoSansSC-Regular.otf"),
      path.join(home, "Library/Fonts/SourceHanSansSC-Regular.otf"),
      "/Library/Fonts/NotoSansSC-Regular.otf",
      "/Library/Fonts/SourceHanSansSC-Regular.otf",
    ];
  }
  if (process.platform === "win32") {
    const d = winFontsDir();
    return [
      path.join(d, "Arial Unicode.ttf"),
      // 常见第三方安装
      path.join(d, "NotoSansSC-Regular.otf"),
      path.join(d, "NotoSansCJKsc-Regular.otf"),
      path.join(d, "SourceHanSansSC-Regular.otf"),
      path.join(home, "AppData/Local/Microsoft/Windows/Fonts/NotoSansSC-Regular.otf"),
    ];
  }
  // linux / others
  return [
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", // filtered out by ext
    "/usr/share/fonts/opentype/noto/NotoSansCJKsc-Regular.otf",
    "/usr/share/fonts/opentype/noto/NotoSansSC-Regular.otf",
    "/usr/share/fonts/truetype/noto/NotoSansSC-Regular.otf",
    "/usr/share/fonts/truetype/noto/NotoSansCJKsc-Regular.otf",
    "/usr/share/fonts/opentype/source-han-sans/SourceHanSansSC-Regular.otf",
    "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
    path.join(home, ".local/share/fonts/NotoSansSC-Regular.otf"),
    path.join(home, ".fonts/NotoSansSC-Regular.otf"),
  ];
}

/** 拉丁/通用回退 */
function latinCandidates() {
  if (process.platform === "darwin") {
    return [
      "/System/Library/Fonts/Supplemental/Arial.ttf",
      "/Library/Fonts/Arial.ttf",
      "/System/Library/Fonts/Supplemental/Times New Roman.ttf",
      "/System/Library/Fonts/Helvetica.ttc",
    ];
  }
  if (process.platform === "win32") {
    const d = winFontsDir();
    return [
      path.join(d, "arial.ttf"),
      path.join(d, "Arial.ttf"),
      path.join(d, "times.ttf"),
      path.join(d, "calibri.ttf"),
    ];
  }
  return [
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    "/usr/share/fonts/truetype/freefont/FreeSans.ttf",
    "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
  ];
}

function firstExisting(list) {
  for (const p of list) {
    if (isUsableFontFile(p)) return path.resolve(p);
  }
  return null;
}

function envFont() {
  const raw = process.env.JS_GERBV_FONT || process.env.GERBV_FONT || "";
  const p = String(raw).trim();
  if (!p) return null;
  if (isUsableFontFile(p)) return path.resolve(p);
  return null;
}

/**
 * @param {{ preferCjk?: boolean }} [opts]
 * @returns {string|null}
 */
function resolveSystemFont(opts) {
  const preferCjk = !!(opts && opts.preferCjk);
  const env = envFont();
  if (env) return env;

  if (preferCjk) {
    if (cachedCjkPath !== undefined && cachedCjkPath) return cachedCjkPath;
    const cjk = firstExisting(cjkCandidates());
    if (cjk) {
      cachedCjkPath = cjk;
      return cjk;
    }
    cachedCjkPath = null;
  } else if (cachedPath !== undefined && cachedPath) {
    return cachedPath;
  }

  const hit =
    firstExisting(cjkCandidates()) || firstExisting(latinCandidates());
  if (!preferCjk) cachedPath = hit;
  return hit;
}

/** 重置缓存（测试用） */
function clearSystemFontCache() {
  cachedPath = undefined;
  cachedCjkPath = undefined;
}

/**
 * fontFile 选项是否表示「用系统字体」。
 * @param {unknown} v
 */
function isSystemFontToken(v) {
  if (v === true) return true;
  if (typeof v !== "string") return false;
  const s = v.trim().toLowerCase();
  return s === "system" || s === "default" || s === "auto";
}

module.exports = {
  resolveSystemFont,
  clearSystemFontCache,
  isSystemFontToken,
  isUsableFontFile,
};
