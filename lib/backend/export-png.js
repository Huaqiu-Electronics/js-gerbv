"use strict";

const { PNG } = require("pngjs");
const { parseColor, rgba } = require("./color.js");
const {
  Interp,
  ApertureState,
  Polarity,
  Aptype,
} = require("./image.js");

/**
 * @typedef {{ image: import('./image.js').Image, netColors?: import('./color.js').Rgba[]|null, defaultFg?: import('./color.js').Rgba, zIndex?: number }} LayerInput
 */

/**
 * Software ARGB buffer (row-major RGBA).
 */
class Raster {
  /**
   * @param {number} w
   * @param {number} h
   */
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.data = Buffer.alloc(w * h * 4);
  }

  /**
   * @param {number} x
   * @param {number} y
   * @param {import('./color.js').Rgba} c
   * @param {'over'|'source'|'dest_out'} [op]
   */
  setPixel(x, y, c, op = "over") {
    const xi = x | 0;
    const yi = y | 0;
    if (xi < 0 || yi < 0 || xi >= this.w || yi >= this.h) return;
    const i = (yi * this.w + xi) << 2;
    const d = this.data;
    const sr = Math.round(c.r * 255);
    const sg = Math.round(c.g * 255);
    const sb = Math.round(c.b * 255);
    const sa = Math.round(c.a * 255);
    if (op === "source") {
      d[i] = sr;
      d[i + 1] = sg;
      d[i + 2] = sb;
      d[i + 3] = sa;
      return;
    }
    if (op === "dest_out") {
      // reduce destination alpha by source alpha
      const da = d[i + 3];
      const outA = Math.round((da * (255 - sa)) / 255);
      if (outA <= 0) {
        d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0;
      } else {
        d[i + 3] = outA;
      }
      return;
    }
    // over
    const da = d[i + 3];
    const outA = sa + Math.round((da * (255 - sa)) / 255);
    if (outA === 0) {
      d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0;
      return;
    }
    d[i] = Math.round((sr * sa + (d[i] * da * (255 - sa)) / 255) / outA);
    d[i + 1] = Math.round((sg * sa + (d[i + 1] * da * (255 - sa)) / 255) / outA);
    d[i + 2] = Math.round((sb * sa + (d[i + 2] * da * (255 - sa)) / 255) / outA);
    d[i + 3] = outA;
  }

  /**
   * Fill circle in pixel space.
   * @param {number} cx
   * @param {number} cy
   * @param {number} r
   * @param {import('./color.js').Rgba} c
   * @param {'over'|'dest_out'} op
   */
  fillCircle(cx, cy, r, c, op, inner = 0) {
    if (!(r > 0)) return;
    const x0 = Math.floor(cx - r);
    const x1 = Math.ceil(cx + r);
    const y0 = Math.floor(cy - r);
    const y1 = Math.ceil(cy + r);
    const r2 = r * r;
    const inner2 = inner * inner;
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x + 0.5 - cx;
        const dy = y + 0.5 - cy;
        const distance2 = dx * dx + dy * dy;
        if (distance2 <= r2 && (!inner || distance2 > inner2)) this.setPixel(x, y, c, op);
      }
    }
  }

  /**
   * Stroke thick line with round caps (pixel space).
   */
  strokeLine(x1, y1, x2, y2, w, c, op) {
    const r = w / 2;
    if (!(r > 0)) return;
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    if (len < 1e-9) {
      this.fillCircle(x1, y1, r, c, op);
      return;
    }
    const steps = Math.max(1, Math.ceil(len));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      this.fillCircle(x1 + dx * t, y1 + dy * t, r, c, op);
    }
  }

  /**
   * Fill polygon contours with even-odd rule (pixel space).
   * @param {Array<Array<[number,number]>>} contours
   */
  fillEvenOdd(contours, c, op) {
    if (!contours.length) return;
    let minY = Infinity;
    let maxY = -Infinity;
    let minX = Infinity;
    let maxX = -Infinity;
    for (const contour of contours) {
      for (const [x, y] of contour) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
    const y0 = Math.max(0, Math.floor(minY));
    const y1 = Math.min(this.h - 1, Math.ceil(maxY));
    const x0 = Math.max(0, Math.floor(minX));
    const x1 = Math.min(this.w - 1, Math.ceil(maxX));

    for (let y = y0; y <= y1; y++) {
      const yy = y + 0.5;
      /** @type {number[]} */
      const xs = [];
      for (const contour of contours) {
        const n = contour.length;
        if (n < 3) continue;
        for (let i = 0, j = n - 1; i < n; j = i++) {
          const [xi, yi] = contour[i];
          const [xj, yj] = contour[j];
          if ((yi > yy) !== (yj > yy)) {
            const x = xi + ((yy - yi) * (xj - xi)) / (yj - yi);
            xs.push(x);
          }
        }
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const a = Math.max(x0, Math.ceil(xs[k]));
        const b = Math.min(x1, Math.floor(xs[k + 1]));
        for (let x = a; x <= b; x++) this.setPixel(x, y, c, op);
      }
    }
  }

  toPngBuffer() {
    const png = new PNG({ width: this.w, height: this.h });
    this.data.copy(png.data);
    return PNG.sync.write(png);
  }
}

/**
 * @param {import('./image.js').Image} image
 * @param {import('./image.js').Net} net
 * @returns {Array<[number,number]>}
 */
function appendPolyArcPts(net) {
  /** @type {Array<[number,number]>} */
  const pts = [];
  if (!net.cirseg) {
    pts.push([net.stopX, net.stopY]);
    return pts;
  }
  const cx = net.cirseg.cpX;
  const cy = net.cirseg.cpY;
  const r = net.cirseg.width;
  let a0 = net.cirseg.angle1;
  let a1 = net.cirseg.angle2;
  let diff = a1 - a0;
  const cw = net.interpolation === Interp.CW;
  if (cw) {
    while (diff > 0) diff -= 360;
    if (diff === 0) diff = -360;
  } else {
    while (diff < 0) diff += 360;
    if (diff === 0) diff = 360;
  }
  const steps = Math.max(1, Math.ceil(Math.abs(diff)));
  for (let i = 1; i <= steps; i++) {
    const a = ((a0 + (diff * i) / steps) * Math.PI) / 180;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

/**
 * World→pixel transform helpers.
 * @param {{ ox: number, oy: number, scale: number, minX: number, minY: number, bh: number }} T
 */
function worldToPix(T, x, y) {
  // cairo: translate(ox, oy+bh*scale); scale(s,-s); translate(-minX,-minY)
  const px = T.ox + (x - T.minX) * T.scale;
  const py = T.oy + T.bh * T.scale - (y - T.minY) * T.scale;
  return [px, py];
}

/**
 * @param {Raster} rast
 * @param {import('./image.js').Image} image
 * @param {import('./color.js').Rgba[]|null|undefined} netColors
 * @param {import('./color.js').Rgba} defaultFg
 * @param {*} T
 */
function renderNets(rast, image, netColors, defaultFg, T) {
  let inPoly = false;
  /** @type {Array<Array<[number,number]>>} */
  let polyContours = [];
  /** @type {Array<[number,number]>} */
  let polyPts = [];
  let polyFg = defaultFg;
  let polyClear = false;

  const flushContour = () => {
    if (polyPts.length >= 3) polyContours.push(polyPts);
    polyPts = [];
  };

  const colorFor = (idx) => {
    if (netColors && idx < netColors.length) return netColors[idx];
    return defaultFg;
  };

  const apertureWidth = (idx) => {
    const a = image.apertures.get(idx);
    if (!a) return 0;
    return a.params[0] || 0;
  };

  for (let netIndex = 0; netIndex < image.nets.length; netIndex++) {
    const net = image.nets[netIndex];
    const clear = net.polarity === Polarity.CLEAR;
    const fg = colorFor(netIndex);
    const op = clear ? "dest_out" : "over";
    const drawColor = clear ? rgba(0, 0, 0, 1) : fg;

    if (net.interpolation === Interp.RAW_CHUNK) {
      // 预格式化 RS-274X 铜皮片段仅参与 Gerber 导出；PNG 路径暂不解析 raw。
      continue;
    }

    if (net.interpolation === Interp.PAREA_START) {
      inPoly = true;
      polyContours = [];
      polyPts = [];
      polyFg = fg;
      polyClear = clear;
      continue;
    }
    if (net.interpolation === Interp.PAREA_END) {
      flushContour();
      if (polyContours.length) {
        const pixContours = polyContours.map((c) =>
          c.map(([x, y]) => worldToPix(T, x, y))
        );
        const col = polyClear ? rgba(0, 0, 0, 1) : polyFg;
        rast.fillEvenOdd(pixContours, col, polyClear ? "dest_out" : "over");
      }
      inPoly = false;
      polyContours = [];
      polyPts = [];
      continue;
    }

    if (inPoly) {
      if (net.apertureState === ApertureState.OFF) {
        if (polyPts.length) flushContour();
        polyPts.push([net.stopX, net.stopY]);
        continue;
      }
      if (
        net.interpolation === Interp.LINEAR ||
        net.interpolation === Interp.CW ||
        net.interpolation === Interp.CCW
      ) {
        if (!polyPts.length) polyPts.push([net.startX, net.startY]);
        if (net.interpolation === Interp.CW || net.interpolation === Interp.CCW) {
          for (const p of appendPolyArcPts(net)) polyPts.push(p);
        } else {
          polyPts.push([net.stopX, net.stopY]);
        }
      }
      continue;
    }

    const w = apertureWidth(net.aperture);

    if (net.apertureState === ApertureState.FLASH) {
      const a = image.apertures.get(net.aperture);
      const [px, py] = worldToPix(T, net.stopX, net.stopY);
      if (a && a.type === Aptype.ANNULUS) {
        // Leave existing pixels inside the aperture hole untouched for both polarities.
        rast.fillCircle(px, py, a.params[0] * T.scale / 2, drawColor, op, a.params[1] * T.scale / 2);
      } else if (a && a.type === Aptype.MULTIPOLY) {
        const angle = a.params[0] * Math.PI / 180;
        const c = Math.cos(angle), s = Math.sin(angle);
        // Positive primitives overlap by union, even when one contains another.
        for (const ring of a.rings) {
          const pts = ring.map(({ x, y }) => worldToPix(T,
            net.stopX + c * x - s * y, net.stopY + s * x + c * y));
          rast.fillEvenOdd([pts], drawColor, op);
        }
      } else if (a && a.type === Aptype.FREEPOLY) {
        // AM FreePoly 顶点在焊盘局部坐标，params[1] 为逆时针角度。
        const ring = image.freePolyMacros.get(a.params[0] | 0) || [];
        const angle = (a.params[1] || 0) * Math.PI / 180;
        const c = Math.cos(angle), s = Math.sin(angle);
        const pts = ring.map(({ x, y }) => worldToPix(T,
          net.stopX + c * x - s * y, net.stopY + s * x + c * y));
        if (pts.length >= 3) rast.fillEvenOdd([pts], drawColor, op);
      } else if (a && a.type === Aptype.REGULAR_POLYGON) {
        const pts = a.vertices.map(([x, y]) => worldToPix(T, net.stopX + x, net.stopY + y));
        rast.fillEvenOdd([pts], drawColor, op);
      } else if (a && a.type === Aptype.RECTANGLE) {
        const rw = a.params[0] * T.scale;
        const rh = a.params[1] * T.scale;
        // axis-aligned rect flash
        const x0 = Math.floor(px - rw / 2);
        const y0 = Math.floor(py - rh / 2);
        const x1 = Math.ceil(px + rw / 2);
        const y1 = Math.ceil(py + rh / 2);
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) rast.setPixel(x, y, drawColor, op);
        }
      } else if (a && a.type === Aptype.ROUNDRECT) {
        const rw = a.params[0] * T.scale;
        const rh = a.params[1] * T.scale;
        const rr = Math.max(
          0,
          Math.min(a.params[2] * T.scale, Math.min(rw, rh) / 2)
        );
        const x0 = Math.floor(px - rw / 2);
        const y0 = Math.floor(py - rh / 2);
        const x1 = Math.ceil(px + rw / 2);
        const y1 = Math.ceil(py + rh / 2);
        const left = px - rw / 2 + rr;
        const right = px + rw / 2 - rr;
        const bottom = py - rh / 2 + rr;
        const top = py + rh / 2 - rr;
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            const inCore =
              x >= left - 1e-9 &&
              x <= right + 1e-9 &&
              y >= y0 &&
              y <= y1;
            const inMid =
              y >= bottom - 1e-9 &&
              y <= top + 1e-9 &&
              x >= x0 &&
              x <= x1;
            if (inCore || inMid) {
              rast.setPixel(x, y, drawColor, op);
              continue;
            }
          }
        }
        rast.fillCircle(left, bottom, rr, drawColor, op);
        rast.fillCircle(right, bottom, rr, drawColor, op);
        rast.fillCircle(right, top, rr, drawColor, op);
        rast.fillCircle(left, top, rr, drawColor, op);
      } else if (a && a.type === Aptype.HORIZOVAL) {
        const stroke = (a.params[0] || 0) * T.scale;
        const [ax, ay] = worldToPix(
          T,
          net.stopX + a.params[1],
          net.stopY + a.params[2],
        );
        const [bx, by] = worldToPix(
          T,
          net.stopX + a.params[3],
          net.stopY + a.params[4],
        );
        rast.strokeLine(ax, ay, bx, by, stroke, drawColor, op);
        rast.fillCircle(ax, ay, stroke / 2, drawColor, op);
        rast.fillCircle(bx, by, stroke / 2, drawColor, op);
      } else if (a && a.type === Aptype.OBROUND) {
        const rw = a.params[0] * T.scale;
        const rh = a.params[1] * T.scale;
        const x0 = Math.floor(px - rw / 2);
        const y0 = Math.floor(py - rh / 2);
        const x1 = Math.ceil(px + rw / 2);
        const y1 = Math.ceil(py + rh / 2);
        if (rw >= rh) {
          const r = rh / 2;
          const left = px - (rw / 2 - r);
          const right = px + (rw / 2 - r);
          for (let y = y0; y <= y1; y++) {
            for (let x = Math.floor(left); x <= Math.ceil(right); x++) {
              rast.setPixel(x, y, drawColor, op);
            }
          }
          rast.fillCircle(left, py, r, drawColor, op);
          rast.fillCircle(right, py, r, drawColor, op);
        } else {
          const r = rw / 2;
          const bot = py - (rh / 2 - r);
          const top = py + (rh / 2 - r);
          for (let y = Math.floor(bot); y <= Math.ceil(top); y++) {
            for (let x = x0; x <= x1; x++) rast.setPixel(x, y, drawColor, op);
          }
          rast.fillCircle(px, bot, r, drawColor, op);
          rast.fillCircle(px, top, r, drawColor, op);
        }
      } else if (a && a.type === Aptype.ROTRECT) {
        // KiCad AMRotRect: axis-aligned box (w×h) rotated CCW by params[2] deg.
        const rw = a.params[0] * T.scale;
        const rh = a.params[1] * T.scale;
        const rad = ((a.params[2] || 0) * Math.PI) / 180;
        const c = Math.cos(rad);
        const s = Math.sin(rad);
        const hw = rw / 2;
        const hh = rh / 2;
        const corners = [
          [-hw, -hh],
          [hw, -hh],
          [hw, hh],
          [-hw, hh],
        ].map(([lx, ly]) => [px + lx * c - ly * s, py + lx * s + ly * c]);
        let minX = corners[0][0];
        let maxX = corners[0][0];
        let minY = corners[0][1];
        let maxY = corners[0][1];
        for (const [x, y] of corners) {
          minX = Math.min(minX, x);
          maxX = Math.max(maxX, x);
          minY = Math.min(minY, y);
          maxY = Math.max(maxY, y);
        }
        const x0 = Math.floor(minX);
        const x1 = Math.ceil(maxX);
        const y0 = Math.floor(minY);
        const y1 = Math.ceil(maxY);
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            const dx = x - px;
            const dy = y - py;
            const lx = dx * c + dy * s;
            const ly = -dx * s + dy * c;
            if (Math.abs(lx) <= hw + 1e-9 && Math.abs(ly) <= hh + 1e-9) {
              rast.setPixel(x, y, drawColor, op);
            }
          }
        }
      } else if (a && a.type === Aptype.THERMAL) {
        // Altium THD primitive 7：环带 [ID,OD] 扣 4 条 gap（宽=params[2]，rot=params[3]）。
        const od = (a.params[0] || 0) * T.scale;
        const id = (a.params[1] || 0) * T.scale;
        const gap = Math.max(0, (a.params[2] || 0) * T.scale);
        const rotDeg = a.params[3] || 0;
        const ro = od / 2;
        const ri = id / 2;
        if (ro > ri && ri > 0) {
          const meanR = 0.5 * (ro + ri);
          const gapHalfAng =
            meanR > 1e-9
              ? Math.asin(Math.min(1, 0.5 * gap / meanR))
              : 0;
          const rot = (rotDeg * Math.PI) / 180;
          const x0 = Math.floor(px - ro);
          const x1 = Math.ceil(px + ro);
          const y0 = Math.floor(py - ro);
          const y1 = Math.ceil(py + ro);
          for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
              const dx = x - px;
              const dy = y - py;
              const r = Math.hypot(dx, dy);
              if (r < ri - 1e-9 || r > ro + 1e-9) continue;
              let ang = Math.atan2(dy, dx) - rot;
              ang = ((ang % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
              // 每 90° 扇区中心为 spoke；两端 gapHalfAng 为缝。
              if (ang < gapHalfAng || ang > Math.PI / 2 - gapHalfAng) continue;
              rast.setPixel(x, y, drawColor, op);
            }
          }
        }
      } else if (a && a.type === Aptype.THERMAL_OVAL) {
        // Altium THOVALD：外 stadium 减内 stadium 再减 4 条对角 gap（与 export-rs274x 同构）。
        const hubW = (a.params[0] || 0) * T.scale;
        const hubH = (a.params[1] || 0) * T.scale;
        const air = (a.params[2] || 0) * T.scale;
        const cond = (a.params[3] || 0) * T.scale;
        const rotDeg = a.params[4] || 0;
        const strokeOut = Math.min(hubW, hubH);
        const len = Math.abs(hubW - hubH);
        const strokeIn = strokeOut - 2 * air;
        if (strokeOut > strokeIn && strokeIn > 0 && cond > 0) {
          const half = 0.5 * len;
          const rad = (rotDeg * Math.PI) / 180;
          const c0 = Math.cos(rad);
          const s0 = Math.sin(rad);
          const inv = Math.SQRT1_2;
          const hU = half * inv;
          const ext = 0.5 * strokeOut;
          const ch = 0.5 * cond;
          const s2 = Math.SQRT2;
          const gapRanges = [
            { u0: hU, u1: hU + ext, v0: hU - ch, v1: hU + ch },
            { u0: hU - ch, u1: hU + ch, v0: hU, v1: hU + ext },
            { u0: -hU - ext, u1: -hU, v0: -hU - ch, v1: -hU + ch },
            { u0: -hU - ch, u1: -hU + ch, v0: -hU - ext, v1: -hU },
          ];
          const inGap = (lx, ly) => {
            const u = (lx + ly) / s2;
            const v = (lx - ly) / s2;
            for (const g of gapRanges) {
              if (u >= g.u0 - 1e-9 && u <= g.u1 + 1e-9 && v >= g.v0 - 1e-9 && v <= g.v1 + 1e-9) {
                return true;
              }
            }
            return false;
          };
          // stadium 距离：局部长轴 X，半宽 stroke/2，半长 half+stroke/2 的 capsule。
          const inStadium = (lx, ly, stroke) => {
            const r = 0.5 * stroke;
            const ax = Math.abs(lx);
            if (ax <= half) return Math.abs(ly) <= r + 1e-9;
            const dx = ax - half;
            return Math.hypot(dx, ly) <= r + 1e-9;
          };
          const reach = 0.5 * strokeOut + half + 2;
          const x0 = Math.floor(px - reach);
          const x1 = Math.ceil(px + reach);
          const y0 = Math.floor(py - reach);
          const y1 = Math.ceil(py + reach);
          for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
              const dx = x - px;
              const dy = y - py;
              // 旋到局部（逆 rot）
              const lx = dx * c0 + dy * s0;
              const ly = -dx * s0 + dy * c0;
              if (!inStadium(lx, ly, strokeOut)) continue;
              if (inStadium(lx, ly, strokeIn)) continue;
              if (inGap(lx, ly)) continue;
              rast.setPixel(x, y, drawColor, op);
            }
          }
        }
      } else {
        const diam = (w > 0 ? w : 0.01) * T.scale;
        rast.fillCircle(px, py, diam / 2, drawColor, op);
      }
      continue;
    }

    if (net.apertureState !== ApertureState.ON) continue;
    const strokeW = (w > 0 ? w : 0.01) * T.scale;

    if (net.interpolation === Interp.CW || net.interpolation === Interp.CCW) {
      if (!net.cirseg) {
        const [a, b] = worldToPix(T, net.startX, net.startY);
        const [c, d] = worldToPix(T, net.stopX, net.stopY);
        rast.strokeLine(a, b, c, d, strokeW, drawColor, op);
        continue;
      }
      let a0 = (net.cirseg.angle1 * Math.PI) / 180;
      let a1 = (net.cirseg.angle2 * Math.PI) / 180;
      const cw = net.interpolation === Interp.CW;
      if (Math.abs(a0 - a1) < 1e-12) {
        a1 = cw ? a0 - 2 * Math.PI : a0 + 2 * Math.PI;
      }
      let diff = a1 - a0;
      if (cw) {
        while (diff > 0) diff -= 2 * Math.PI;
        if (diff === 0) diff = -2 * Math.PI;
      } else {
        while (diff < 0) diff += 2 * Math.PI;
        if (diff === 0) diff = 2 * Math.PI;
      }
      const steps = Math.max(8, Math.ceil((Math.abs(diff) / Math.PI) * 32));
      const cx = net.cirseg.cpX;
      const cy = net.cirseg.cpY;
      const r = net.cirseg.width;
      let prev = worldToPix(T, cx + r * Math.cos(a0), cy + r * Math.sin(a0));
      for (let i = 1; i <= steps; i++) {
        const a = a0 + (diff * i) / steps;
        const cur = worldToPix(T, cx + r * Math.cos(a), cy + r * Math.sin(a));
        rast.strokeLine(prev[0], prev[1], cur[0], cur[1], strokeW, drawColor, op);
        prev = cur;
      }
    } else if (net.interpolation === Interp.LINEAR) {
      if (
        Math.abs(net.startX - net.stopX) < 1e-12 &&
        Math.abs(net.startY - net.stopY) < 1e-12
      ) {
        const [px, py] = worldToPix(T, net.stopX, net.stopY);
        rast.fillCircle(px, py, strokeW / 2, drawColor, op);
      } else {
        const [a, b] = worldToPix(T, net.startX, net.startY);
        const [c, d] = worldToPix(T, net.stopX, net.stopY);
        rast.strokeLine(a, b, c, d, strokeW, drawColor, op);
      }
    }
  }
}

/**
 * @param {LayerInput[]} layers
 * @param {object} opts
 * @param {import('./image.js').Image|null} unitRef
 * @returns {Buffer}
 */
function renderLayersToPng(layers, opts, unitRef) {
  if (!layers.length) throw new Error("no layers");

  let minX;
  let minY;
  let maxX;
  let maxY;

  if (opts.region && opts.region.enabled) {
    minX = opts.region.minX;
    minY = opts.region.minY;
    maxX = opts.region.maxX;
    maxY = opts.region.maxY;
    if (!(maxX > minX) || !(maxY > minY)) throw new Error("invalid region");
  } else {
    minX = Infinity;
    minY = Infinity;
    maxX = -Infinity;
    maxY = -Infinity;
    for (const L of layers) {
      const b = L.image.bbox();
      minX = Math.min(minX, b.minX);
      minY = Math.min(minY, b.minY);
      maxX = Math.max(maxX, b.maxX);
      maxY = Math.max(maxY, b.maxY);
    }
    if (!Number.isFinite(minX)) {
      minX = 0;
      minY = 0;
      maxX = 1;
      maxY = 1;
    }
  }

  const bw = Math.max(1e-9, maxX - minX);
  const bh = Math.max(1e-9, maxY - minY);
  const paddingPx = Math.max(0, opts.paddingPx | 0);
  // bbox 为图像单位（mm/inch）；DPI 按 inch 计，需乘 toInch
  const toInch =
    unitRef && typeof unitRef.toInch === "number" && unitRef.toInch > 0
      ? unitRef.toInch
      : 1;

  let widthPx = opts.widthPx | 0;
  let heightPx = opts.heightPx | 0;
  if (opts.dpi > 0) {
    widthPx = Math.round(bw * toInch * opts.dpi) + 2 * paddingPx;
    heightPx = Math.round(bh * toInch * opts.dpi) + 2 * paddingPx;
  } else {
    if (widthPx <= 0) widthPx = 800;
    if (heightPx <= 0) {
      heightPx = Math.round((widthPx - 2 * paddingPx) * (bh / bw) + 2 * paddingPx);
    }
  }
  if (widthPx < 1) widthPx = 1;
  if (heightPx < 1) heightPx = 1;

  const rast = new Raster(widthPx, heightPx);
  const bg = opts.background || rgba(0, 0, 0, 1);
  for (let i = 0; i < widthPx * heightPx; i++) {
    rast.setPixel(i % widthPx, (i / widthPx) | 0, bg, "source");
  }

  const drawW = Math.max(1, widthPx - 2 * paddingPx);
  const drawH = Math.max(1, heightPx - 2 * paddingPx);
  const scale = Math.min(drawW / bw, drawH / bh);
  const ox = paddingPx + (drawW - bw * scale) * 0.5;
  const oy = paddingPx + (drawH - bh * scale) * 0.5;
  const T = { ox, oy, scale, minX, minY, bh };

  const order = layers.map((_, i) => i);
  order.sort((a, b) => {
    const za = layers[a].zIndex || 0;
    const zb = layers[b].zIndex || 0;
    if (za !== zb) return za - zb;
    return a - b;
  });

  for (const idx of order) {
    const L = layers[idx];
    renderNets(
      rast,
      L.image,
      L.netColors,
      L.defaultFg || L.image.layerColor,
      T
    );
  }

  return rast.toPngBuffer();
}

/**
 * Parse export opts from user object (user units for region).
 * @param {object} o
 * @param {import('./image.js').Image} unitRef
 */
function parsePngOpts(o, unitRef) {
  const opts = {
    widthPx: 800,
    heightPx: 0,
    paddingPx: 16,
    dpi: 0,
    background: rgba(0, 0, 0, 1),
    region: { enabled: false, minX: 0, minY: 0, maxX: 0, maxY: 0 },
  };
  if (!o) return opts;
  if (typeof o.width === "number") opts.widthPx = o.width;
  if (typeof o.height === "number") opts.heightPx = o.height;
  if (typeof o.padding === "number") opts.paddingPx = o.padding;
  if (typeof o.dpi === "number") opts.dpi = o.dpi;
  if (o.background != null) {
    const p = parseColor(o.background);
    if (!p.ok) throw new TypeError("exportPng: " + p.error);
    opts.background = p.color;
  }
  if (o.region && typeof o.region === "object") {
    const r = o.region;
    let minX;
    let minY;
    let maxX;
    let maxY;
    if ("minX" in r) {
      minX = r.minX;
      minY = r.minY;
      maxX = r.maxX;
      maxY = r.maxY;
    } else if ("x" in r) {
      minX = r.x;
      minY = r.y;
      maxX = r.x + r.width;
      maxY = r.y + r.height;
    } else {
      throw new TypeError("region needs minX..maxY or x,y,width,height");
    }
    if (
      [minX, minY, maxX, maxY].some((v) => typeof v !== "number" || Number.isNaN(v))
    ) {
      throw new TypeError("region fields must be numbers");
    }
    const conv = (v) => unitRef.convert(v);
    opts.region = {
      enabled: true,
      minX: conv(minX),
      minY: conv(minY),
      maxX: conv(maxX),
      maxY: conv(maxY),
    };
  }
  return opts;
}

module.exports = {
  renderLayersToPng,
  parsePngOpts,
};
