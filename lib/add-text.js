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
    inverted: o.inverted === true,
    // 先镜像字形再算 knockout 包围盒（mirror(AABB)≠AABB(mirror)）。
    mirrorX: o.mirrorX === true,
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

/**
 * KiCad 文本 markup：`_{sub}` / `^{super}` / `~{over}`（可嵌套）。
 * style bit：1=subscript，2=superscript，4=overbar。
 * @param {string} s
 * @returns {{ text: string, style: number }[]}
 */
function parseKicadMarkup(s) {
  /** @type {{ text: string, style: number }[]} */
  const runs = [];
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
    if ((c === "_" || c === "^" || c === "~") && s[i + 1] === "{") {
      flush();
      const bit = c === "_" ? 1 : c === "^" ? 2 : 4;
      i += 2;
      let depth = 1;
      const start = i;
      while (i < s.length && depth > 0) {
        if (s[i] === "{") depth++;
        else if (s[i] === "}") depth--;
        if (depth === 0) break;
        i++;
      }
      const inner = s.slice(start, i);
      if (i < s.length && s[i] === "}") i++;
      for (const r of parseKicadMarkup(inner)) {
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
/** KiCad ARC_HIGH_DEF_MM — TransformOvalToPolygon 弦高误差 */
const ARC_HIGH_DEF_MM = 0.005;

/**
 * KiCad TransformOvalToPolygon（ERROR_INSIDE）：圆头 stadium 顶点环（未闭合）。
 * @returns {{x:number,y:number}[]}
 */
function ovalToPolygonRing(x1, y1, x2, y2, width, aError) {
  const radius = (width > 0 ? width : 0) / 2;
  if (!(radius > 1e-12)) return [];
  const err = aError > 0 ? aError : ARC_HIGH_DEF_MM;
  let dx = x2 - x1;
  let dy = y2 - y1;
  let segLen = Math.hypot(dx, dy);
  let sx = x1;
  let sy = y1;
  if (dx < 0) {
    dx = -dx;
    dy = -dy;
    sx = x2;
    sy = y2;
    segLen = Math.hypot(dx, dy);
  }
  // GetArcToSegmentCount ≈ sagitta；再对齐到 8 的倍数
  let numSegs = 8;
  if (radius > err) {
    const ang = Math.acos(Math.max(-1, Math.min(1, (radius - err) / radius)));
    if (ang > 1e-9) numSegs = Math.max(8, Math.ceil((Math.PI * 2) / ang));
  }
  numSegs = Math.ceil(numSegs / 8) * 8;
  const delta = (Math.PI * 2) / numSegs;
  const local = [];
  local.push({ x: segLen, y: radius });
  for (let a = delta / 2; a < Math.PI - 1e-12; a += delta) {
    local.push({ x: segLen + radius * Math.sin(a), y: radius * Math.cos(a) });
  }
  local.push({ x: segLen, y: -radius });
  local.push({ x: 0, y: -radius });
  for (let a = delta / 2; a < Math.PI - 1e-12; a += delta) {
    local.push({ x: -radius * Math.sin(a), y: -radius * Math.cos(a) });
  }
  local.push({ x: 0, y: radius });
  for (const p of local) {
    if (p.y > radius) p.y = radius;
    if (p.y < -radius) p.y = -radius;
  }
  const ang = segLen > 1e-15 ? Math.atan2(dy, dx) : 0;
  const c = Math.cos(ang);
  const s = Math.sin(ang);
  return local.map((p) => ({
    x: sx + p.x * c - p.y * s,
    y: sy + p.x * s + p.y * c,
  }));
}

/**
 * KiCad knockout：hull − ∪oval(seg) → 单层 dark 轮廓（cut-in / keyhole，无 %LPC*%）。
 * jetson 仅数十处 inverted；UCM4 inverted=0，不影响导出耗时。
 * @returns {boolean}
 */
function drawKnockoutLikeKicad(img, x0, y0, bw, bh, segs, sw) {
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
  const outerRing = [
    [x0, y0],
    [x0 + bw, y0],
    [x0 + bw, y0 + bh],
    [x0, y0 + bh],
    [x0, y0],
  ];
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

function lineWidthHershey(line, letterSpacing, font) {
  let w = 0;
  const runs = parseKicadMarkup(line);
  let nChars = 0;
  for (const run of runs) {
    const scale =
      run.style & 1 || run.style & 2 ? SUPER_SUB_SIZE : 1;
    for (let i = 0; i < run.text.length; i++) {
      w += glyphAdvanceHershey(glyphForHershey(run.text[i], font)) * scale;
      nChars++;
      if (i + 1 < run.text.length) w += letterSpacing * scale;
    }
  }
  // 字间 letterSpacing 仅 run 内累加；跨 run 不加（与 KiCad 连续绘制一致）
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
  //   offset.x = sw/1.52；offset.y = H - sw*0.052；
  //   left 保留 offset.x；center 用 -w/2（丢掉 x fudge）；
  //   right 用 -(w + offset.x)；
  //   center/bottom 再按 firstLineBox=H*1.17 调 Y。
  // 我们的字形 Y 相对 KiCad 取反（ly = (baseline-fy)*s），故对 offset.y 取负。
  const ascent = capHeight * scaleY;
  const descent = fontDescent * scaleY;
  const strokeFudgeX = (o.strokeWidth || 0) / 1.52;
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

  /** @type {[number, number, number, number][]} */
  const segs = [];
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const w = widths[li];
    let ox = strokeFudgeX;
    if (o.align === "center") ox = -w / 2;
    else if (o.align === "right") ox = -(w + strokeFudgeX);
    const baselineY = anchorDy - li * lineHeights;
    let pen = 0;
    const runs = parseKicadMarkup(line);
    for (const run of runs) {
      const isSub = !!(run.style & 1);
      const isSuper = !!(run.style & 2);
      const isOver = !!(run.style & 4);
      const runScale = isSub || isSuper ? SUPER_SUB_SIZE : 1;
      const sX = scaleX * runScale;
      const sY = scaleY * runScale;
      // KiCad GetTextAsGlyphs：sub 在 PCB +Y（字下方）偏移 0.15*H'，super 在 -Y 偏移 0.35*H'。
      // 我们的字形用 (baseline-fy) 把 Newstroke 的 +Y-down 翻成与 KiCad 字形轴相反：
      // 本地 +ly ≡ KiCad -y，故 sub/super 的 runDy 相对 KiCad 取反。
      let runDy = 0;
      if (isSub) runDy = -o.height * runScale * SUB_HEIGHT_OFFSET;
      else if (isSuper) runDy = o.height * runScale * SUPER_HEIGHT_OFFSET;
      const runPen0 = pen;
      for (let ci = 0; ci < run.text.length; ci++) {
        const g = glyphForHershey(run.text[ci], font);
        const strokes = g.s || [];
        for (const flat of strokes) {
          if (!flat || flat.length < 4) continue;
          let prev = null;
          for (let i = 0; i + 1 < flat.length; i += 2) {
            const fx = flat[i];
            const fy = flat[i + 1];
            let lx = ox + pen + fx * sX;
            const ly = baselineY + runDy + (baseline - fy) * sY;
            // 绕本地原点 X 镜像（在 mapPoint 旋到板坐标之前）。
            if (o.mirrorX) lx = -lx;
            const [wx, wy] = mapPoint(lx, ly);
            if (prev) {
              segs.push([prev[0], prev[1], wx, wy]);
            }
            prev = [wx, wy];
          }
        }
        pen += glyphAdvanceHershey(g) * sX;
        if (ci + 1 < run.text.length) pen += o.letterSpacing * sX;
      }
      if (isOver && pen > runPen0) {
        // 顶线：字高顶部附近一条横线（KiCad overbar）
        const yOver = baselineY + runDy - o.height * runScale * 0.05;
        let xOver0 = ox + runPen0;
        let xOver1 = ox + pen;
        if (o.mirrorX) {
          xOver0 = -xOver0;
          xOver1 = -xOver1;
        }
        const [wx0, wy0] = mapPoint(xOver0, yOver);
        const [wx1, wy1] = mapPoint(xOver1, yOver);
        segs.push([wx0, wy0, wx1, wy1]);
      }
    }
  }

  // KiCad PCB_TEXT knockout：hull − ∪TransformOvalToPolygon(seg) → 单 G36（无 LPC）。
  // mirrorX 时字形已在本地翻过，此处 AABB 即 KiCad「先镜像再解旋取框」。
  if (o.inverted) {
    const sw = o.strokeWidth || 0;
    // KiCad buildBoundingHull：对描边后的 textShape 做 BBox(margin)。
    // 用 stadium 多边形顶点 AABB（非中心线）+ margin，与 BBox(margin) 同口径。
    const margin = Math.max(sw / 2, o.height / 9);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const s of segs) {
      const ring = ovalToPolygonRing(s[0], s[1], s[2], s[3], sw, ARC_HIGH_DEF_MM);
      if (!ring || !ring.length) {
        const half = sw / 2;
        for (let i = 0; i < 4; i += 2) {
          const px = s[i];
          const py = s[i + 1];
          if (px - half < minX) minX = px - half;
          if (py - half < minY) minY = py - half;
          if (px + half > maxX) maxX = px + half;
          if (py + half > maxY) maxY = py + half;
        }
        continue;
      }
      for (const p of ring) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
    }
    if (Number.isFinite(minX)) {
      const x0 = minX - margin;
      const y0 = minY - margin;
      const bw = maxX - minX + 2 * margin;
      const bh = maxY - minY + 2 * margin;
      const ok = drawKnockoutLikeKicad(img, x0, y0, bw, bh, segs, sw);
      if (!ok) {
        if (typeof img.addRect === "function") {
          const area = img.addRect(x0, y0, bw, bh);
          if (area && typeof area.endArea === "function") area.endArea();
        }
        for (const s of segs) {
          img.addLine(s[0], s[1], s[2], s[3], sw, true);
        }
      }
    }
  } else {
    for (const s of segs) {
      img.addLine(s[0], s[1], s[2], s[3], o.strokeWidth);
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
