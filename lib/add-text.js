/**
 * JS 侧矢量文字：
 * - 默认 Hershey Futural 描边 → addLine（ASCII）
 * - fontFile 为路径 / "system"，或文本含非 ASCII 时：opentype 填轮廓（可中文）
 *
 * Hershey 字体数据公有领域（Dr. A. V. Hershey / NBS）。
 */
"use strict";

const fs = require("fs");
const path = require("path");
const hersheyFutural = require("./hershey-futural.json");
const hersheyNewstroke = require("./hershey-newstroke.json");
const {
  resolveSystemFont,
  isSystemFontToken,
} = require("./system-font.js");

const DEG2RAD = Math.PI / 180;

/** @param {string} [name] */
function resolveStrokeFont(name) {
  const n = String(name || "").toLowerCase();
  if (n === "futural" || n === "hershey") return hersheyFutural;
  // 默认 KiCad Newstroke，与 Pcbnew 描边字对齐
  return hersheyNewstroke;
}

/** @type {Map<string, object>} */
const fontCache = new Map();

/** Hershey 仅覆盖 ASCII 可打印区；其余需系统/指定 TTF。 */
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
 *   align?: 'left'|'center'|'right',
 *   valign?: 'baseline'|'bottom'|'center'|'top',
 *   angle?: number,
 *   letterSpacing?: number,
 *   lineGap?: number,
 *   fontFile?: string|boolean,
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
  const strokeFont = resolveStrokeFont(o.strokeFont || o.font);

  let fontFile = "";
  const raw = o.fontFile;
  const wantSystem = isSystemFontToken(raw);
  const wantAuto = raw == null || raw === "" || wantSystem;
  const preferCjk = needsOutlineFont(text || "");

  if (typeof raw === "string" && raw.trim() && !wantSystem) {
    fontFile = path.resolve(raw.trim());
  } else if (wantSystem || (wantAuto && preferCjk)) {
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

  return {
    height,
    charWidth,
    widthScale: charWidth / height,
    strokeWidth,
    align,
    valign,
    angle,
    letterSpacing,
    lineGap,
    fontFile,
    strokeFont,
  };
}

function glyphForHershey(ch, font) {
  const glyphs = (font || hersheyNewstroke).glyphs || {};
  if (Object.prototype.hasOwnProperty.call(glyphs, ch)) {
    return glyphs[ch];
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

function lineWidthHershey(line, letterSpacing, font) {
  let w = 0;
  for (let i = 0; i < line.length; i++) {
    w += glyphAdvanceHershey(glyphForHershey(line[i], font));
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

/**
 * TrueType：外环+孔三角化为仅 dark（与 createPolygon/createHole 同路径，无 %LPC*%）。
 * path 为 canvas 系（Y 向下）；mapPoint 已翻转到世界坐标。
 */
function drawOpenTypeContours(img, contours, mapPoint, strokeWidth) {
  if (typeof img.__drawContour !== "function") {
    strokeContours(img, contours, mapPoint, strokeWidth);
    return;
  }

  const { fillWithHolesNoLpc, cmdsToRing } = require("./fill-holes.js");

  /** @type {{cmds:object[], area:number, ring:{x:number,y:number}[]}[]} */
  const rings = [];
  for (const contour of contours) {
    if (contour.length < 2) continue;
    const area = signedAreaApprox(contourSamplePts(contour));
    const cmds = mapContourCmds(contour, mapPoint);
    const ring = cmdsToRing(cmds);
    if (ring.length < 3) continue;
    rings.push({ cmds, area, ring });
  }
  if (!rings.length) return;

  const outers = rings
    .filter((r) => r.area >= 0)
    .sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
  const holes = rings.filter((r) => r.area < 0);
  if (!outers.length) {
    rings.sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
    outers.push(rings[0]);
    for (let i = 1; i < rings.length; i++) holes.push(rings[i]);
  }

  const draw = (cmds, clear) => img.__drawContour(cmds, !!clear);
  const fillHoles =
    typeof img.__fillWithHoles === "function"
      ? (outerCmds, holeCmds) => img.__fillWithHoles(outerCmds, holeCmds)
      : (outerCmds, holeCmds) => fillWithHolesNoLpc(draw, outerCmds, holeCmds);
  const used = new Set();

  for (const outer of outers) {
    /** @type {object[][]} */
    const myHoles = [];
    holes.forEach((h, idx) => {
      if (used.has(idx)) return;
      const c = ringCentroid(h.ring);
      if (pointInPoly(c.x, c.y, outer.ring)) {
        myHoles.push(h.cmds);
        used.add(idx);
      }
    });
    const ok = fillHoles(outer.cmds, myHoles);
    if (ok === false) {
      draw(outer.cmds, false);
      for (const hc of myHoles) draw(hc, true);
    }
  }
  holes.forEach((h, idx) => {
    if (used.has(idx)) return;
    fillHoles(h.cmds, []) || draw(h.cmds, false);
  });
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
  const font = o.strokeFont || hersheyNewstroke;
  const capHeight = font.capHeight || 21;
  const baseline = font.baseline != null ? font.baseline : capHeight;
  const fontDescent = font.descent != null ? font.descent : 7;
  const scaleY = o.height / capHeight;
  // KiCad (size H W)：横纵可不等；用 widthScale 压/拉字宽维。
  const scaleX = scaleY * (o.widthScale || 1);
  const lines = text.split(/\r?\n/);
  const lineHeights = o.height * o.lineGap;
  const widths = lines.map(
    (ln) => lineWidthHershey(ln, o.letterSpacing, font) * scaleX
  );
  const blockWidth = widths.length ? Math.max(0, ...widths) : 0;
  const blockHeight =
    lines.length <= 1 ? o.height : o.height + (lines.length - 1) * lineHeights;

  let anchorDy = 0;
  // KiCad font.cpp getLinePositions（stroke）：
  //   offset.y = H - sw*0.052；center 再减 firstLineBox/2，
  //   firstLineBox = H*1.17（6.0 定位 fudge）。
  // 我们的字形 Y 相对 KiCad 取反（ly = (baseline-fy)*s），故对 offset 取负。
  const ascent = capHeight * scaleY;
  const descent = fontDescent * scaleY;
  const strokeFudgeY = (o.strokeWidth || 0) * 0.052;
  const kicadFirstLineBox = o.height * 1.17;
  const kicadBlockBox =
    lines.length <= 1
      ? kicadFirstLineBox
      : kicadFirstLineBox + (lines.length - 1) * lineHeights;
  if (o.valign === "top") {
    anchorDy = -(o.height - strokeFudgeY);
  } else if (o.valign === "center") {
    anchorDy = -(o.height - strokeFudgeY - kicadBlockBox / 2);
  } else if (o.valign === "bottom") {
    anchorDy = -(o.height - strokeFudgeY - kicadBlockBox);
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
      const g = glyphForHershey(line[ci], font);
      const strokes = g.s || [];
      for (const flat of strokes) {
        if (!flat || flat.length < 4) continue;
        let prev = null;
        for (let i = 0; i + 1 < flat.length; i += 2) {
          const fx = flat[i];
          const fy = flat[i + 1];
          const lx = ox + pen + fx * scaleX;
          const ly = baselineY + (baseline - fy) * scaleY;
          const [wx, wy] = mapPoint(lx, ly);
          if (prev) {
            img.addLine(prev[0], prev[1], wx, wy, o.strokeWidth);
          }
          prev = [wx, wy];
        }
      }
      pen += glyphAdvanceHershey(g) * scaleX;
      if (ci + 1 < line.length) pen += o.letterSpacing * scaleX;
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

  const o = normalizeOpts(opts, text);
  if (o.fontFile) {
    return addTextOpenType(img, x, y, text, o);
  }
  return addTextHershey(img, x, y, text, o);
}

module.exports = {
  addText,
  fontMeta: {
    name: hersheyNewstroke.name,
    capHeight: hersheyNewstroke.capHeight,
    baseline: hersheyNewstroke.baseline,
    ascent: hersheyNewstroke.ascent,
    descent: hersheyNewstroke.descent,
  },
  resolveStrokeFont,
  loadOpenTypeFont,
  needsOutlineFont,
  resolveSystemFont,
};
