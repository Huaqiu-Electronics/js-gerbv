/**
 * JS 侧矢量文字：
 * - 默认 Hershey Futural 描边 → addLine（ASCII）
 * - 传入 fontFile（TTF/OTF）时用 opentype.js 填轮廓 → __drawContour（可中文）
 *
 * Hershey 字体数据公有领域（Dr. A. V. Hershey / NBS）。
 */
"use strict";

const fs = require("fs");
const path = require("path");
const hershey = require("./hershey-futural.json");

const DEG2RAD = Math.PI / 180;

/** @type {Map<string, object>} */
const fontCache = new Map();

/**
 * @param {string} text
 * @param {{
 *   height?: number,
 *   strokeWidth?: number,
 *   align?: 'left'|'center'|'right',
 *   valign?: 'baseline'|'bottom'|'center'|'top',
 *   angle?: number,
 *   letterSpacing?: number,
 *   lineGap?: number,
 *   fontFile?: string,
 * }} [opts]
 */
function normalizeOpts(opts) {
  const o = opts || {};
  const height = typeof o.height === "number" && o.height > 0 ? o.height : 1;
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
  const fontFile =
    typeof o.fontFile === "string" && o.fontFile.trim()
      ? path.resolve(o.fontFile.trim())
      : "";
  return {
    height,
    strokeWidth,
    align,
    valign,
    angle,
    letterSpacing,
    lineGap,
    fontFile,
  };
}

function glyphForHershey(ch) {
  if (Object.prototype.hasOwnProperty.call(hershey.glyphs, ch)) {
    return hershey.glyphs[ch];
  }
  return hershey.glyphs["?"] || { o: 10, s: [] };
}

/**
 * @param {{ o?: number, s?: number[][] }} g
 */
function glyphAdvanceHershey(g) {
  const declared = typeof g.o === "number" && g.o > 0 ? g.o : 0;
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
  if (!Number.isFinite(minX) || !Number.isFinite(maxX)) {
    return declared || 10;
  }
  const leftBearing = Math.max(0, minX);
  return Math.max(declared, maxX + leftBearing);
}

function lineWidthHershey(line, letterSpacing) {
  let w = 0;
  for (let i = 0; i < line.length; i++) {
    w += glyphAdvanceHershey(glyphForHershey(line[i]));
    if (i + 1 < line.length) w += letterSpacing;
  }
  return w;
}

function loadOpenTypeFont(fontFile) {
  if (fontCache.has(fontFile)) return fontCache.get(fontFile);
  if (!fs.existsSync(fontFile)) {
    throw new Error("addText fontFile not found: " + fontFile);
  }
  const opentype = require("opentype.js");
  let font;
  try {
    font = opentype.loadSync(fontFile);
  } catch (e) {
    const msg = e && e.message ? e.message : String(e);
    throw new Error(
      "addText failed to load font (TTF/OTF only, not TTC): " +
        fontFile +
        " — " +
        msg
    );
  }
  fontCache.set(fontFile, font);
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

/**
 * TrueType：按 winding 填 dark/clear（Gerber %LPC*% 挖孔）。
 * path 为 canvas 系（Y 向下）；mapPoint 已翻转到世界坐标。
 */
function drawOpenTypeContours(img, contours, mapPoint, strokeWidth) {
  if (typeof img.__drawContour === "function") {
    for (const contour of contours) {
      if (contour.length < 2) continue;
      const pts = contourSamplePts(contour);
      // path 系（Y 向下）：外轮廓面积通常 >0；孔 area < 0 → clear
      const area = signedAreaApprox(pts);
      const clear = area < 0;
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
      img.__drawContour(cmds, clear);
    }
    return;
  }
  strokeContours(img, contours, mapPoint, strokeWidth);
}

function addTextOpenType(img, x, y, text, o) {
  const font = loadOpenTypeFont(o.fontFile);
  const unitsPerEm = font.unitsPerEm || 1000;
  const scale = o.height / unitsPerEm;
  const fontSize = o.height;
  const ascender = (font.ascender || unitsPerEm * 0.8) * scale;
  const descender = (font.descender || -unitsPerEm * 0.2) * scale;
  const lines = text.split(/\r?\n/);
  const lineHeights = o.height * o.lineGap;

  const widths = lines.map((ln) => {
    let w = 0;
    for (let i = 0; i < ln.length; i++) {
      const g = font.charToGlyph(ln[i]);
      w += (g.advanceWidth || 0) * scale;
      if (i + 1 < ln.length) w += o.letterSpacing * scale;
    }
    return w;
  });
  const blockWidth = widths.length ? Math.max(0, ...widths) : 0;
  const blockHeight =
    lines.length <= 1 ? o.height : o.height + (lines.length - 1) * lineHeights;

  let anchorDy = 0;
  const ascent = ascender;
  const descent = Math.abs(descender);
  if (o.valign === "top") {
    anchorDy = -ascent;
  } else if (o.valign === "center") {
    anchorDy =
      (-ascent + (lines.length - 1) * lineHeights + descent) / 2;
  } else if (o.valign === "bottom") {
    anchorDy = (lines.length - 1) * lineHeights + descent;
  }

  const cos = Math.cos(o.angle * DEG2RAD);
  const sin = Math.sin(o.angle * DEG2RAD);

  function mapWorld(lx, ly) {
    const rx = lx * cos - ly * sin;
    const ry = lx * sin + ly * cos;
    return [x + rx, y + ry];
  }

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const w = widths[li];
    let ox = 0;
    if (o.align === "center") ox = -w / 2;
    else if (o.align === "right") ox = -w;

    const baselineY = anchorDy - li * lineHeights;
    let pen = 0;
    for (let ci = 0; ci < line.length; ci++) {
      const glyph = font.charToGlyph(line[ci]);
      const p = glyph.getPath(0, 0, fontSize);
      const contours = commandsToContours(p.commands);
      const penLocal = pen;
      function mapPoint(px, py) {
        const lx = ox + penLocal + px;
        const ly = baselineY - py; // path +y down → local +y up
        return mapWorld(lx, ly);
      }
      drawOpenTypeContours(img, contours, mapPoint, o.strokeWidth);
      pen += (glyph.advanceWidth || 0) * scale;
      if (ci + 1 < line.length) pen += o.letterSpacing * scale;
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

function addTextHershey(img, x, y, text, o) {
  const scale = o.height / hershey.capHeight;
  const lines = text.split(/\r?\n/);
  const lineHeights = o.height * o.lineGap;
  const widths = lines.map((ln) => lineWidthHershey(ln, o.letterSpacing) * scale);
  const blockWidth = widths.length ? Math.max(0, ...widths) : 0;
  const blockHeight =
    lines.length <= 1 ? o.height : o.height + (lines.length - 1) * lineHeights;

  let anchorDy = 0;
  const ascent = hershey.ascent * scale;
  const descent = hershey.descent * scale;
  if (o.valign === "top") {
    anchorDy = -ascent;
  } else if (o.valign === "center") {
    anchorDy =
      (-ascent + (lines.length - 1) * lineHeights + descent) / 2;
  } else if (o.valign === "bottom") {
    anchorDy = (lines.length - 1) * lineHeights + descent;
  }

  const cos = Math.cos(o.angle * DEG2RAD);
  const sin = Math.sin(o.angle * DEG2RAD);

  function mapPoint(lx, ly) {
    const rx = lx * cos - ly * sin;
    const ry = lx * sin + ly * cos;
    return [x + rx, y + ry];
  }

  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const w = widths[li];
    let ox = 0;
    if (o.align === "center") ox = -w / 2;
    else if (o.align === "right") ox = -w;

    const baselineY = anchorDy - li * lineHeights;
    let pen = 0;
    for (let ci = 0; ci < line.length; ci++) {
      const g = glyphForHershey(line[ci]);
      const strokes = g.s || [];
      for (const flat of strokes) {
        if (!flat || flat.length < 4) continue;
        let prev = null;
        for (let i = 0; i + 1 < flat.length; i += 2) {
          const fx = flat[i];
          const fy = flat[i + 1];
          const lx = ox + pen + fx * scale;
          const ly = baselineY + (hershey.baseline - fy) * scale;
          const [wx, wy] = mapPoint(lx, ly);
          if (prev) {
            img.addLine(prev[0], prev[1], wx, wy, o.strokeWidth);
          }
          prev = [wx, wy];
        }
      }
      pen += glyphAdvanceHershey(g) * scale;
      if (ci + 1 < line.length) pen += o.letterSpacing * scale;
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
function addText(img, x, y, text, opts) {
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

  const o = normalizeOpts(opts);
  if (o.fontFile) {
    return addTextOpenType(img, x, y, text, o);
  }
  return addTextHershey(img, x, y, text, o);
}

module.exports = {
  addText,
  fontMeta: {
    name: hershey.name,
    capHeight: hershey.capHeight,
    baseline: hershey.baseline,
    ascent: hershey.ascent,
    descent: hershey.descent,
  },
  loadOpenTypeFont,
};
