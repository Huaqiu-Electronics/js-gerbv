/**
 * 纯 JS Gerber / Excellon / PNG 导出（原 N-API+libgerbv 路径的原地替换）。
 *
 * createPolygon(x,y) / createHole(x,y) / createPolyline(x,y,w)：
 *   起点在 create*；后续 add* 只给下一点 / 终点。
 */
"use strict";

const { addText: drawText } = require("./lib/add-text.js");
const {
  sampleSplineFrom,
  sampleSplineCmd,
  splineCmd,
} = require("./lib/spline.js");
const native = require("./lib/backend");

/** @param {unknown} obj */
function unwrap(obj) {
  if (obj && typeof obj === "object" && "__handle" in obj) {
    return /** @type {{ __handle: unknown }} */ (obj).__handle;
  }
  return obj;
}

function requireXY(api, x, y) {
  if (typeof x !== "number" || typeof y !== "number" || Number.isNaN(x) || Number.isNaN(y)) {
    throw new Error(api + "(x, y) requires numeric start point");
  }
}

/** 矩形外环（左下角 + 宽高） */
function seedRectCmds(x, y, w, h) {
  return [
    { t: "L", x, y },
    { t: "L", x: x + w, y },
    { t: "L", x: x + w, y: y + h },
    { t: "L", x, y: y + h },
  ];
}

/** 圆形外环：均匀折线（避免两段半圆弧在接合处留下缺口） */
function seedCircleCmds(cx, cy, diam, segments) {
  const r = diam / 2;
  const n = Math.max(24, segments || 64);
  /** @type {{t:string,x:number,y:number}[]} */
  const cmds = [];
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n;
    cmds.push({ t: "L", x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return cmds;
}

/**
 * 圆环：外环 CCW + 内环 CW，同角桥接成单轮廓（无孔、无三角缝）。
 * @param {number} cx
 * @param {number} cy
 * @param {number} d 外径
 * @param {number} w 环宽
 * @param {number} [segments]
 */
function seedCircleRingCmds(cx, cy, d, w, segments) {
  const Ro = d / 2;
  const Ri = Ro - w;
  const n = Math.max(24, segments || 64);
  /** @type {{t:string,x:number,y:number}[]} */
  const cmds = [];
  for (let i = 0; i <= n; i++) {
    const a = (2 * Math.PI * i) / n;
    cmds.push({ t: "L", x: cx + Ro * Math.cos(a), y: cy + Ro * Math.sin(a) });
  }
  for (let i = 0; i <= n; i++) {
    const a = (-2 * Math.PI * i) / n;
    cmds.push({ t: "L", x: cx + Ri * Math.cos(a), y: cy + Ri * Math.sin(a) });
  }
  cmds.push({ t: "L", x: cx + Ro, y: cy });
  return cmds;
}

/**
 * @param {object} native
 * @param {unknown} imageHandle
 * @param {object[]} cmds
 * @param {boolean} clear
 */
function replayCmdsOnto(native, h, cmds, fromIdx) {
  let curX = 0;
  let curY = 0;
  let has = false;
  const start = fromIdx | 0;
  for (let i = start; i < cmds.length; i++) {
    const c = cmds[i];
    if (c.t === "L") {
      native.addPolygonLine(h, c.x, c.y);
      curX = c.x;
      curY = c.y;
      has = true;
    } else if (c.t === "A") {
      native.addPolygonArc(h, c.cx, c.cy, c.x, c.y, !!c.cw);
      curX = c.x;
      curY = c.y;
      has = true;
    } else if (c.t === "B2") {
      native.addPolygonBezier2(h, c.c1x, c.c1y, c.x, c.y);
      curX = c.x;
      curY = c.y;
      has = true;
    } else if (c.t === "B3") {
      native.addPolygonBezier3(h, c.c1x, c.c1y, c.c2x, c.c2y, c.x, c.y);
      curX = c.x;
      curY = c.y;
      has = true;
    } else if (c.t === "S" && has) {
      for (const p of sampleSplineCmd(curX, curY, c)) {
        native.addPolygonLine(h, p.x, p.y);
        curX = p.x;
        curY = p.y;
      }
    }
  }
}

function replayContour(native, imageHandle, cmds, clear) {
  if (!cmds.length) return;
  const h = native.createPolygon(imageHandle, !!clear);
  replayCmdsOnto(native, h, cmds, 0);
  native.endPolygon(h);
}

/**
 * Altium 金标 TTF：同一 G36 内外环（D02×2）even-odd 挖孔，无 %LPC*%（AD013/100 Legend）。
 * @param {object} native
 * @param {unknown} imageHandle
 * @param {object[]} outerCmds
 * @param {object[][]} holeCmdsList
 */
function replayEvenOddHoles(native, imageHandle, outerCmds, holeCmdsList) {
  if (!outerCmds || outerCmds.length < 2) return;
  if (typeof native.addPolygonContour !== "function") {
    // 无多轮廓 API：退回单环+LPC 孔。
    replayContour(native, imageHandle, outerCmds, false);
    replayClearContours(native, imageHandle, holeCmdsList);
    return;
  }
  const h = native.createPolygon(imageHandle, false);
  replayCmdsOnto(native, h, outerCmds, 0);
  for (const hole of holeCmdsList || []) {
    if (!hole || hole.length < 2) continue;
    const p0 = hole[0];
    if (!p0 || typeof p0.x !== "number" || typeof p0.y !== "number") continue;
    native.addPolygonContour(h, p0.x, p0.y);
    replayCmdsOnto(native, h, hole, 1);
  }
  native.endPolygon(h);
}

/**
 * 每个孔单独 CLEAR region（多次 G36/G37）。
 * 同区多轮廓是 even-odd，大清铜与热焊盘孔重叠会抵消热连接。
 * @param {object} native
 * @param {unknown} imageHandle
 * @param {object[][]} contours
 */
function replayClearContours(native, imageHandle, contours) {
  const list = (contours || []).filter((c) => c && c.length >= 2);
  if (!list.length) return;
  for (let i = 0; i < list.length; i++) {
    const cmds = list[i];
    const h = native.createPolygon(imageHandle, true);
    replayCmdsOnto(native, h, cmds, 0);
    native.endPolygon(h);
  }
}

/**
 * 外环：add* 只追加下一点；createHole(x,y) / addCircleHole / endArea。
 * @param {object[]} cmds
 * @param {object} extras
 */
function wrapOuter(cmds, extras) {
  const contour = {
    addPolygonLine(x, y) {
      cmds.push({ t: "L", x, y });
      return contour;
    },
    addPolygonArc(cx, cy, x, y, clockwise) {
      cmds.push({ t: "A", cx, cy, x, y, cw: !!clockwise });
      return contour;
    },
    addPolygonBezier2(c1x, c1y, x, y) {
      cmds.push({ t: "B2", c1x, c1y, x, y });
      return contour;
    },
    addPolygonBezier3(c1x, c1y, c2x, c2y, x, y) {
      cmds.push({ t: "B3", c1x, c1y, c2x, c2y, x, y });
      return contour;
    },
    /**
     * B 样条边。points 为追加控制点（末点=终点）；控制多边形=[当前, ...points]。
     * @param {Array<[number,number]|{x:number,y:number}>} points
     * @param {{ degree?: number, knots?: number[], steps?: number }} [opts]
     */
    addPolygonSpline(points, opts) {
      cmds.push(splineCmd(points, opts));
      return contour;
    },
    createHole: extras.createHole,
    addCircleHole: extras.addCircleHole,
    endArea: extras.endArea,
  };
  return contour;
}

/**
 * 孔：起点已在 createHole(x,y)；add* 只给下一点；endHole 结束。
 * @param {object[]} cmds
 */
function wrapHole(cmds) {
  let ended = false;
  function ensureOpen(api) {
    if (ended) throw new Error(api + ": hole already ended");
  }
  const hole = {
    addPolygonLine(x, y) {
      ensureOpen("addPolygonLine");
      cmds.push({ t: "L", x, y });
      return hole;
    },
    addPolygonArc(cx, cy, x, y, clockwise) {
      ensureOpen("addPolygonArc");
      cmds.push({ t: "A", cx, cy, x, y, cw: !!clockwise });
      return hole;
    },
    addPolygonBezier2(c1x, c1y, x, y) {
      ensureOpen("addPolygonBezier2");
      cmds.push({ t: "B2", c1x, c1y, x, y });
      return hole;
    },
    addPolygonBezier3(c1x, c1y, c2x, c2y, x, y) {
      ensureOpen("addPolygonBezier3");
      cmds.push({ t: "B3", c1x, c1y, c2x, c2y, x, y });
      return hole;
    },
    /**
     * B 样条边。points 为追加控制点（末点=终点）；控制多边形=[当前, ...points]。
     * @param {Array<[number,number]|{x:number,y:number}>} points
     * @param {{ degree?: number, knots?: number[], steps?: number }} [opts]
     */
    addPolygonSpline(points, opts) {
      ensureOpen("addPolygonSpline");
      cmds.push(splineCmd(points, opts));
      return hole;
    },
    endHole() {
      ended = true;
    },
  };
  return hole;
}

/**
 * @param {object} native
 * @param {unknown} imageHandle
 * @param {object[]} seedOuter 至少含起点
 */
function wrapRegion(native, imageHandle, seedOuter, clear) {
  const { fillWithHolesNoLpc } = require("./lib/fill-holes.js");
  const outerCmds = seedOuter.slice();
  /** @type {object[][]} */
  const holes = [];
  let finished = false;

  const region = wrapOuter(outerCmds, {
    createHole(x, y) {
      if (finished) throw new Error("polygon already ended");
      requireXY("createHole", x, y);
      const holeCmds = [{ t: "L", x, y }];
      holes.push(holeCmds);
      return wrapHole(holeCmds);
    },
    addCircleHole(cx, cy, diam) {
      if (finished) throw new Error("polygon already ended");
      holes.push(seedCircleCmds(cx, cy, diam));
      return region;
    },
    endArea() {
      if (finished) return;
      finished = true;
      // 超多孔：直接写 RS-274X 片段，不经 nets（铜皮上万孔否则 OOM）
      const TRUST = 32;
      if (
        holes.length >= TRUST &&
        typeof native.appendRegionLpc === "function"
      ) {
        native.appendRegionLpc(imageHandle, outerCmds, holes);
        return;
      }
      const draw = (cmds, clear) =>
        replayContour(native, imageHandle, cmds, !!clear);
      const drawClearContours = (list) =>
        replayClearContours(native, imageHandle, list);
      // 有孔：sanitize 后外环 dark + 孔 %LPC*%（规范推荐；同 G36 多轮廓是并集不能挖空）
      if (holes.length) {
        fillWithHolesNoLpc(draw, outerCmds, holes, null, drawClearContours);
        return;
      }
      replayContour(native, imageHandle, outerCmds, !!clear);
    },
  });
  return region;
}

/**
 * 多段线描边：createPolyline(x,y,width)；add* 只给下一点；endPolyline。
 * @param {object} native
 * @param {unknown} imageHandle
 * @param {number} x0
 * @param {number} y0
 * @param {number} width
 */
function wrapPolyline(native, imageHandle, x0, y0, width, clear) {
  let curX = x0;
  let curY = y0;
  let finished = false;
  function ensureOpen(api) {
    if (finished) throw new Error(api + ": polyline already ended");
  }
  const pl = {
    addPolylineLine(x, y) {
      ensureOpen("addPolylineLine");
      native.addLine(imageHandle, curX, curY, x, y, width, !!clear);
      curX = x;
      curY = y;
      return pl;
    },
    addPolylineArc(cx, cy, x, y, clockwise) {
      ensureOpen("addPolylineArc");
      native.addArc(imageHandle, cx, cy, curX, curY, x, y, width, !!clockwise, !!clear);
      curX = x;
      curY = y;
      return pl;
    },
    addPolylineBezier2(c1x, c1y, x, y) {
      ensureOpen("addPolylineBezier2");
      native.addBezier2(imageHandle, curX, curY, c1x, c1y, x, y, width);
      curX = x;
      curY = y;
      return pl;
    },
    addPolylineBezier3(c1x, c1y, c2x, c2y, x, y) {
      ensureOpen("addPolylineBezier3");
      native.addBezier3(
        imageHandle,
        curX,
        curY,
        c1x,
        c1y,
        c2x,
        c2y,
        x,
        y,
        width
      );
      curX = x;
      curY = y;
      return pl;
    },
    /**
     * B 样条描边。points 为追加控制点（末点=终点）；控制多边形=[当前, ...points]。
     * @param {Array<[number,number]|{x:number,y:number}>} points
     * @param {{ degree?: number, knots?: number[], steps?: number }} [opts]
     */
    addPolylineSpline(points, opts) {
      ensureOpen("addPolylineSpline");
      const samples = sampleSplineFrom(curX, curY, points, opts);
      for (const p of samples) {
        native.addLine(imageHandle, curX, curY, p.x, p.y, width, !!clear);
        curX = p.x;
        curY = p.y;
      }
      return pl;
    },
    endPolyline() {
      finished = true;
    },
  };
  return pl;
}

/**
 * @param {object} native
 * @param {unknown} handle
 * @param {{ name?: string, zIndex?: number, color?: string|{r,g,b,a} }} [layerOpts]
 * @param {object} [imageOpts]
 */
function wrapImage(native, handle, layerOpts, imageOpts = {}) {
  const opts = layerOpts || {};
  const textFilm = imageOpts.inchApertureQuantize &&
    ["mm", "metric"].includes(String(imageOpts.unit ?? "mm").toLowerCase())
    ? {
        x: Number.isFinite(imageOpts.originX) ? imageOpts.originX : 0,
        y: Number.isFinite(imageOpts.originY) ? imageOpts.originY : 0,
        scale: Number.isInteger(imageOpts.inchCoordDigits) && imageOpts.inchCoordDigits >= 1 &&
          imageOpts.inchCoordDigits < 6 ? 10 ** imageOpts.inchCoordDigits : 1e6,
      }
    : null;
  let zIndex = typeof opts.zIndex === "number" ? opts.zIndex : 0;
  if (opts.color != null) native.setLayerColor(handle, opts.color);

  const img = {
    /** @internal */
    __handle: handle,
    name: opts.name || "",
    get zIndex() {
      return zIndex;
    },
    set zIndex(v) {
      zIndex = typeof v === "number" ? v : 0;
    },
    /** 层默认色（优先级最低） */
    setLayerColor(color) {
      native.setLayerColor(handle, color);
      return img;
    },
    /** 别名：层色 */
    setColor(color) {
      return img.setLayerColor(color);
    },
    /** 对象色（次于网络）；null/undefined 清除 */
    setObjectColor(color) {
      native.setObjectColor(handle, color == null ? null : color);
      return img;
    },
    /** 网络色（最高优先）；null/undefined 清除 */
    setNetColor(color) {
      native.setNetColor(handle, color == null ? null : color);
      return img;
    },
    /**
     * 内部：按轮廓命令填色（供 addText TTF 使用）。
     * @param {object[]} cmds  {t:'L'|'A'|'B2'|'B3', ...}，世界坐标
     * @param {boolean} [clear]
     */
    __drawContour(cmds, clear) {
      replayContour(native, handle, cmds || [], !!clear);
      return img;
    },
    /**
     * 外环+孔填色（cut-in / earcut / LPC；供 KiCad 等）。
     * @param {object[]} outerCmds
     * @param {object[][]} holeCmdsList
     */
    __fillWithHoles(outerCmds, holeCmdsList) {
      const { fillWithHolesNoLpc: fill } = require("./lib/fill-holes.js");
      fill(
        (cmds, clear) => replayContour(native, handle, cmds || [], !!clear),
        outerCmds || [],
        holeCmdsList || []
      );
      return img;
    },
    /**
     * Altium TTF 字腔：单 G36 多轮廓 even-odd（金标 Legend D02=2，无 LPC）。
     * @param {object[]} outerCmds
     * @param {object[][]} holeCmdsList
     */
    __fillWithHolesEvenOdd(outerCmds, holeCmdsList) {
      replayEvenOddHoles(native, handle, outerCmds || [], holeCmdsList || []);
      return img;
    },
    addLine(x1, y1, x2, y2, width, clear) {
      native.addLine(handle, x1, y1, x2, y2, width, !!clear);
      return img;
    },
    addArc(cx, cy, x1, y1, x2, y2, width, clockwise, clear) {
      native.addArc(handle, cx, cy, x1, y1, x2, y2, width, !!clockwise, !!clear);
      return img;
    },
    addBezier2(x1, y1, c1x, c1y, x2, y2, width) {
      native.addBezier2(handle, x1, y1, c1x, c1y, x2, y2, width);
      return img;
    },
    addBezier3(x1, y1, c1x, c1y, c2x, c2y, x2, y2, width) {
      native.addBezier3(handle, x1, y1, c1x, c1y, c2x, c2y, x2, y2, width);
      return img;
    },
    addFlashCircle(x, y, diam, clear) {
      native.addFlashCircle(handle, x, y, diam, clear);
      return img;
    },
    addFlashRect(x, y, width, height, clear) {
      if (typeof native.addFlashRect === "function") {
        native.addFlashRect(handle, x, y, width, height, clear);
      } else {
        // fallback: corner-based rect flash via legacy addRect aperture path
        native.addRect(handle, x - width / 2, y - height / 2, width, height);
      }
      return img;
    },
    addFlashObround(x, y, width, height, clear) {
      if (typeof native.addFlashObround === "function") {
        native.addFlashObround(handle, x, y, width, height, clear);
      } else {
        native.addFlashCircle(handle, x, y, Math.min(width, height));
      }
      return img;
    },
    addFlashHorizOval(cx, cy, width, x1, y1, x2, y2, optsOrClear, clear) {
      if (typeof native.addFlashHorizOval === "function") {
        native.addFlashHorizOval(
          handle,
          cx,
          cy,
          width,
          x1,
          y1,
          x2,
          y2,
          optsOrClear,
          clear,
        );
      } else {
        native.addFlashCircle(handle, cx, cy, width);
      }
      return img;
    },
    addFlashRoundRect(x, y, width, height, radius, opts, clear) {
      if (typeof native.addFlashRoundRect === "function") {
        native.addFlashRoundRect(handle, x, y, width, height, radius, opts, clear);
      } else if (typeof native.addFlashRect === "function") {
        native.addFlashRect(handle, x, y, width, height, clear);
      } else {
        native.addRect(handle, x - width / 2, y - height / 2, width, height);
      }
      return img;
    },
    addFlashRotRect(x, y, width, height, rotationDeg, optsOrClear, clear) {
      if (typeof native.addFlashRotRect === "function") {
        native.addFlashRotRect(
          handle,
          x,
          y,
          width,
          height,
          rotationDeg || 0,
          optsOrClear,
          clear,
        );
      } else if (typeof native.addFlashRect === "function") {
        native.addFlashRect(handle, x, y, width, height, clear);
      }
      return img;
    },
    addFlashDrillSymbol(x, y, diameter, stroke, letter, grid) {
      return native.addFlashDrillSymbol(handle, x, y, diameter, stroke, letter, grid);
    },
    addFlashDrillPaths(x, y, stroke, paths, label) {
      return native.addFlashDrillPaths(handle, x, y, stroke, paths, label);
    },
    addFlashAnnulus(x, y, outer, inner, clear = false) {
      native.addFlashAnnulus(handle, x, y, outer, inner, clear);
      return img;
    },
    // P 光圈的角度指向局部首顶点，直径为外接圆直径。
    addFlashRegularPolygon(x, y, diameter, sides, rotationDeg = 0, clear = false) {
      native.addFlashRegularPolygon(handle, x, y, diameter, sides, rotationDeg, clear);
      return img;
    },
    addFlashFreePoly(x, y, pts, rotationDeg, clear) {
      if (typeof native.addFlashFreePoly === "function") {
        native.addFlashFreePoly(handle, x, y, pts, rotationDeg || 0, clear);
      }
      return img;
    },
    // One symbol, one exposure. Each ring is an independent filled outline.
    addFlashMultiPoly(x, y, rings, rotationDeg = 0, clear = false) {
      native.addFlashMultiPoly(handle, x, y, rings, rotationDeg, clear);
      return img;
    },
    addFlashThermal(x, y, outerDiam, innerDiam, gapMm, rotationDeg, clear) {
      if (typeof native.addFlashThermal === "function") {
        native.addFlashThermal(
          handle,
          x,
          y,
          outerDiam,
          innerDiam,
          gapMm,
          rotationDeg == null ? 45 : rotationDeg,
          clear,
        );
      } else if (typeof native.addFlashCircle === "function") {
        // 无 THD 时退化为外径整圆 CLEAR（负片开窗下界）。
        native.addFlashCircle(handle, x, y, outerDiam, clear);
      }
      return img;
    },
    addFlashThermalOval(
      x,
      y,
      hubW,
      hubH,
      airgapMm,
      conductorMm,
      rotationDeg,
      clear,
    ) {
      if (typeof native.addFlashThermalOval === "function") {
        native.addFlashThermalOval(
          handle,
          x,
          y,
          hubW,
          hubH,
          airgapMm,
          conductorMm,
          rotationDeg == null ? 0 : rotationDeg,
          clear,
        );
      } else if (typeof native.addFlashThermal === "function") {
        const od = Math.max(hubW, hubH) + 2 * airgapMm;
        const id = Math.max(hubW, hubH);
        native.addFlashThermal(
          handle,
          x,
          y,
          od,
          id,
          conductorMm,
          45,
          clear,
        );
      }
      return img;
    },
    restoreDarkPolarity() {
      if (typeof native.restoreDarkPolarity === "function") {
        native.restoreDarkPolarity(handle);
      }
      return img;
    },
    addRect(x, y, width, height) {
      return wrapRegion(native, handle, seedRectCmds(x, y, width, height));
    },
    addCircle(cx, cy, diam) {
      return wrapRegion(native, handle, seedCircleCmds(cx, cy, diam));
    },
    addCircleRing(cx, cy, d, w) {
      if (!(typeof d === "number" && d > 0)) return img;
      if (!(typeof w === "number" && w > 0) || w >= d / 2) {
        // 线宽盖满内孔 → 实心圆：对齐 KiCad Gerber 两段半圆弧
        // （路径半径=stroke/2、孔径=stroke；金标 G02+I/J，非 16 段折线）。
        const plotW = d / 2;
        const rPath = plotW / 2;
        const x0 = cx + rPath;
        const y0 = cy;
        const x1 = cx - rPath;
        native.addArc(handle, cx, cy, x0, y0, x1, y0, plotW, false);
        native.addArc(handle, cx, cy, x1, y0, x0, y0, plotW, false);
        return img;
      }
      // 中径圆孔径描边（两段半圆）：无 G36/LPC，避免折线闭合缝与三角细缝
      const r = d / 2 - w / 2;
      const x0 = cx + r;
      const y0 = cy;
      const x1 = cx - r;
      native.addArc(handle, cx, cy, x0, y0, x1, y0, w, false);
      native.addArc(handle, cx, cy, x1, y0, x0, y0, w, false);
      return img;
    },
    /** @param {number} x @param {number} y */
    createPolygon(x, y, clear) {
      requireXY("createPolygon", x, y);
      return wrapRegion(native, handle, [{ t: "L", x, y }], !!clear);
    },
    /** @param {number} x @param {number} y @param {number} width */
    createPolyline(x, y, width, clear) {
      requireXY("createPolyline", x, y);
      if (typeof width !== "number" || !Number.isFinite(width) || width < 0) {
        throw new Error("createPolyline(x, y, width) requires a non-negative width");
      }
      return wrapPolyline(native, handle, x, y, width, !!clear);
    },
    /**
     * 矢量文字（Hershey Futural 描边 → 线段）。支持 \\n 多行。
     * @param {number} x 锚点 X
     * @param {number} y 锚点 Y
     * @param {string} text
     * @param {{
     *   height?: number, strokeWidth?: number,
     *   align?: 'left'|'center'|'right',
     *   valign?: 'baseline'|'bottom'|'center'|'top',
     *   angle?: number, letterSpacing?: number, lineGap?: number,
     *   fontFile?: string|boolean
     * }} [textOpts]  fontFile:"system"/路径；非 ASCII 可省略并自动系统字体；ASCII 默认 Hershey
     */
    addText(x, y, text, textOpts) {
      return drawText(img, x, y, text, textOpts, textFilm);
    },
    /**
     * 外环 DARK + 多孔 CLEAR，直接写 RS-274X（不经 nets）。
     * @param {object[]} outerCmds
     * @param {object[][]} [holeCmdsList]
     * @param {{ collapseNearCircle?: boolean }} [opts]
     */
    appendRegionLpc(outerCmds, holeCmdsList, opts) {
      if (typeof native.appendRegionLpc !== "function") {
        throw new Error("appendRegionLpc not supported by backend");
      }
      native.appendRegionLpc(handle, outerCmds, holeCmdsList || [], opts);
      return img;
    },
    exportRs274x() {
      return native.exportRs274x(handle);
    },
    exportDrill() {
      return native.exportDrill(handle);
    },
    /**
     * 单层栅格化 PNG。
     * @param {{
     *   width?: number, height?: number, padding?: number, dpi?: number,
     *   region?: {minX,minY,maxX,maxY}|{x,y,width,height},
     *   background?: string|{r,g,b,a}, foreground?: string|{r,g,b,a}
     * }} [exportOpts]
     * @returns {Buffer}
     */
    exportPng(exportOpts) {
      return native.exportPng(handle, exportOpts || {});
    },
  };
  return img;
}

/**
 * @param {unknown[]} layers
 * @param {object} [exportOpts]
 */
function exportPngLayers(layers, exportOpts) {
  if (!Array.isArray(layers) || layers.length === 0) {
    throw new Error("exportPngLayers requires a non-empty layers array");
  }
  const packed = layers.map((L, i) => {
    if (L && typeof L === "object" && "image" in L) {
      return {
        image: unwrap(L.image),
        zIndex: typeof L.zIndex === "number" ? L.zIndex : i,
      };
    }
    return {
      image: unwrap(L),
      zIndex: typeof L.zIndex === "number" ? L.zIndex : i,
    };
  });
  return native.exportPngLayers(packed, exportOpts || {});
}

/**
 * @param {object} native
 * @param {{ unit?: 'inch'|'mm'|'in', precision?: number }} [docOpts]
 */
function wrapDocument(native, docOpts) {
  const base = docOpts || {};
  /** @type {ReturnType<typeof wrapImage>[]} */
  const layers = [];
  const doc = {
    /**
     * @param {{ name?: string, color?: string|{r,g,b,a}, zIndex?: number }} [layerOpts]
     */
    createLayer(layerOpts) {
      const lo = layerOpts || {};
      const z =
        typeof lo.zIndex === "number" ? lo.zIndex : layers.length;
      const layer = wrapImage(native, native.createImage(base), {
        name: lo.name,
        color: lo.color,
        zIndex: z,
      }, base);
      layers.push(layer);
      return layer;
    },
    get layers() {
      return layers.slice();
    },
    /**
     * 多层导出（按各层 zIndex 升序叠加；低在下）。
     * @param {{
     *   layers?: unknown[],
     *   width?: number, height?: number, padding?: number, dpi?: number,
     *   region?: {minX,minY,maxX,maxY}|{x,y,width,height},
     *   background?: string|{r,g,b,a}
     * }} [exportOpts]
     */
    exportPng(exportOpts) {
      const o = exportOpts || {};
      const ls = o.layers || layers;
      const { layers: _drop, ...rest } = o;
      return exportPngLayers(ls, rest);
    },
  };
  return doc;
}

module.exports = {
  backend: native.backend,
  __addonPath: null,
  __platformKey: process.platform + "-" + process.arch,
  /**
   * @param {{ unit?: 'inch'|'mm'|'in', precision?: number }} [opts]
   */
  createImage(opts) {
    return wrapImage(native, native.createImage(opts || {}), undefined, opts || {});
  },
  /**
   * 多图层文档：createLayer + exportPng（zIndex 控制叠加顺序）。
   * @param {{ unit?: 'inch'|'mm'|'in', precision?: number }} [opts]
   */
  createDocument(opts) {
    return wrapDocument(native, opts || {});
  },
  exportPngLayers,
  /** @deprecated 优先用 img.createPolygon(x, y) */
  createPolygon(image, x, y) {
    requireXY("createPolygon", x, y);
    return wrapRegion(native, unwrap(image), [{ t: "L", x, y }]);
  },
  /** @deprecated */
  addLine(image, x1, y1, x2, y2, width) {
    native.addLine(unwrap(image), x1, y1, x2, y2, width);
  },
  addArc(image, cx, cy, x1, y1, x2, y2, width, clockwise, clear) {
    native.addArc(unwrap(image), cx, cy, x1, y1, x2, y2, width, !!clockwise, !!clear);
  },
  addBezier2(image, x1, y1, c1x, c1y, x2, y2, width) {
    native.addBezier2(unwrap(image), x1, y1, c1x, c1y, x2, y2, width);
  },
  addBezier3(image, x1, y1, c1x, c1y, c2x, c2y, x2, y2, width) {
    native.addBezier3(
      unwrap(image),
      x1,
      y1,
      c1x,
      c1y,
      c2x,
      c2y,
      x2,
      y2,
      width
    );
  },
  addFlashCircle(image, x, y, diam) {
    native.addFlashCircle(unwrap(image), x, y, diam);
  },
  addRect(image, x, y, width, height) {
    wrapRegion(
      native,
      unwrap(image),
      seedRectCmds(x, y, width, height)
    ).endArea();
  },
  exportRs274x(image) {
    return native.exportRs274x(unwrap(image));
  },
  exportDrill(image) {
    return native.exportDrill(unwrap(image));
  },
  exportPng(image, opts) {
    return native.exportPng(unwrap(image), opts || {});
  },
  setLayerColor(image, color) {
    native.setLayerColor(unwrap(image), color);
  },
  setObjectColor(image, color) {
    native.setObjectColor(unwrap(image), color == null ? null : color);
  },
  setNetColor(image, color) {
    native.setNetColor(unwrap(image), color == null ? null : color);
  },
};
