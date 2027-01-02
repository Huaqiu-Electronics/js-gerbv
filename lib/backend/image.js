"use strict";

const { rgba, parseColor, colorNear } = require("./color.js");

// 英制 2.5 光圈表先写到 0.001 mil，再输出五位英寸。非中点可直接整除。
// 中点按双精度数的二进制指数确定十进制尺度，先归一化再形成 18 位系数。
// 两次乘法的舍入各自有效，不能合并为乘 1e5。最后在整数域舍入，避免再次丢位。
function imperialApertureTicks(nm) {
  const microInches = Math.round(nm * 10 / 254);
  if (microInches % 10 !== 5) return Math.floor((microInches + 5) / 10);
  const mil = microInches / 1000;
  const inch = mil / 1000;
  const exponent = Math.floor(Math.log2(inch));
  const order = Math.floor(exponent * Math.log10(2));
  const normalized = inch * 10 ** -order;
  const coefficient = BigInt(Math.round(normalized * 1e17));
  const divisor = 10n ** BigInt(17 - order - 5);
  return Number((coefficient + divisor / 2n) / divisor);
}

/** @enum {string} */
const Interp = {
  LINEAR: "linear",
  CW: "cw",
  CCW: "ccw",
  PAREA_START: "parea_start",
  PAREA_END: "parea_end",
  /** Preformatted RS-274X chunk (e.g. copper pour LPC); keep call order vs nets */
  RAW_CHUNK: "raw_chunk",
};

/** @enum {string} */
const ApertureState = {
  OFF: "off",
  ON: "on",
  FLASH: "flash",
};

/** @enum {string} */
const Polarity = {
  DARK: "dark",
  CLEAR: "clear",
};

/** @enum {string} */
const Aptype = {
  CIRCLE: "circle",
  RECTANGLE: "rectangle",
  OBROUND: "obround",
  /** 标准 P 光圈，参数依次为外接圆直径、边数、首顶点逆时针角度。 */
  REGULAR_POLYGON: "regular_polygon",
  ANNULUS: "annulus",
  /** KiCad-compatible rounded rectangle (AMRoundRect) */
  ROUNDRECT: "roundrect",
  /** KiCad-compatible rotated rectangle (AMRotRect / primitive 21) */
  ROTRECT: "rotrect",
  /**
   * KiCad rotated obround (AMHorizOval): stroke width + two end centers.
   * Rotation is baked into the end points; the macro instantiation angle is 0.
   */
  HORIZOVAL: "horizoval",
  /** KiCad custom mask/copper FreePoly aperture macro */
  FREEPOLY: "freepoly",
  /** Numbered circular drill drawing, in local coordinates. */
  DRILL_SYMBOL: "drill_symbol",
  /** Independent local outlines in a single aperture. */
  MULTIPOLY: "multipoly",
  /**
   * Altium Internal Plane thermal（%AMTHDn* primitive 7）。
   * params: [outerDiam, innerDiam, gap, rotationDeg]
   */
  THERMAL: "thermal",
  /**
   * Altium Internal Plane oval thermal（%AMTHOVALDn*）。
   * params: [hubW, hubH, airgap, conductor, rotationDeg]
   */
  THERMAL_OVAL: "thermal_oval",
};

const APERTURE_MIN = 10;

/**
 * @typedef {{ type: string, params: number[], rings?: {x:number,y:number}[][] }} Aperture
 * @typedef {{
 *   interpolation: string,
 *   apertureState: string,
 *   aperture: number,
 *   startX: number, startY: number,
 *   stopX: number, stopY: number,
 *   polarity: string,
 *   cirseg?: { cpX: number, cpY: number, width: number, height: number, angle1: number, angle2: number }|null
 * }} Net
 */

class Image {
  /**
   * @param {{ unit?: string, precision?: number, originX?: number, originY?: number, splitFullCircles?: boolean, inchApertureQuantize?: boolean, freePolySnapMm?: number, plotGridNm?: number, plotGridOriginX?: number, plotGridOriginY?: number }} [opts]
   * opts.splitFullCircles 由上层 GerberExportProfile.image 传入（kicad 套为 true）。
   * opts.plotGridNm：毫米图像的输出步长（整数纳米），plotGridOriginX/Y 是图像内的网格原点（毫米）。
   * opts.inchApertureQuantize：Gerber 导出参数；为 true 时 ADD 尺寸经 inch 6 位量化。
   * opts.freePolySnapMm：Gerber 导出参数（GerberExportProfile.sample.freePolySnapMm）；
   *   FreePoly 顶点网格（mm），0=不 snap。
   */
  constructor(opts) {
    const o = opts || {};
    /** @type {'mm'|'inch'} 输入与导出单位；默认 mm */
    this.unit = "mm";
    /** 用户单位 → inch，供 PNG dpi 等物理尺寸换算 */
    this.toInch = 1 / 25.4;
    this.precision = -1;
    this.name = "hqpcb-lite";
    // Gerber 参数：整圆拆两段 180°（单段 360° 在比较器常丢墨）。默认关。
    this.splitFullCircles = !!o.splitFullCircles;
    // 可选的原生制片网格。保留毫米工程坐标，直到输出光绘字时才量化。
    if (o.plotGridNm != null) {
      const step = o.plotGridNm;
      const ox = o.plotGridOriginX ?? 0, oy = o.plotGridOriginY ?? 0;
      if (!Number.isSafeInteger(step) || step <= 0 || !Number.isFinite(ox) || !Number.isFinite(oy) ||
          o.inchApertureQuantize || (o.unit && !["mm", "metric"].includes(String(o.unit).toLowerCase()))) {
        throw new TypeError("plotGridNm requires a positive integer step and mm coordinates");
      }
      // DBU 为整数纳米。正负半格都向远离原点的方向取整，避免浮点相减改变半格方向。
      const snap = v => Math.sign(v) * Math.floor((Math.round(Math.abs(v) * 1e6) + step / 2) / step) * step / 1e6;
      this.plotGrid = {
        // 英制 2.5 的光圈表以 0.001 mil 为单位。先形成尺寸表中的 mil 数，
        // 再换算英寸并输出五位小数。坐标和 I/J 不经过光圈表。
        length(v) {
          const n = Math.round(Math.abs(v) * 1e6);
          if (step === 254) {
            return Math.sign(v) * imperialApertureTicks(n) * step / 1e6;
          }
          const q = Math.floor(n / step);
          if (2 * (n - q * step) === step && q % 2 === 0) return Math.sign(v) * q * step / 1e6;
          return snap(v);
        },
        offset: snap,
        x: v => snap(v - ox) + ox,
        y: v => snap(v - oy) + oy,
      };
    }
    /** Gerber 导出参数：ADD 尺寸经 inch 6 位量化（Allegro 套开；KiCad/AD 关）。 */
    this.inchApertureQuantize = !!o.inchApertureQuantize;
    /** Cadence FORMAT 声明的英寸坐标小数位；默认 6。 */
    this.inchCoordDigits = Number.isInteger(o.inchCoordDigits) && o.inchCoordDigits >= 1 && o.inchCoordDigits <= 6
      ? o.inchCoordDigits : 6;
    /** Gerber 导出参数：FreePoly 顶点 snap（mm）；0=关闭。 */
    this.freePolySnapMm =
      typeof o.freePolySnapMm === "number" && Number.isFinite(o.freePolySnapMm) && o.freePolySnapMm > 0
        ? +o.freePolySnapMm
        : 0;

    if (o.unit != null) {
      const unit = String(o.unit).toLowerCase();
      if (unit === "mm" || unit === "metric") {
        this.unit = "mm";
        this.toInch = 1 / 25.4;
      } else if (unit === "inch" || unit === "in" || unit === "imperial") {
        this.unit = "inch";
        this.toInch = 1;
      } else {
        throw new TypeError("createImage: unit must be 'inch' or 'mm'");
      }
    }
    if (typeof o.precision === "number") this.precision = o.precision | 0;

    /**
     * 绘图原点（用户单位）：导出坐标 = 输入坐标 − origin。
     * 用于对齐 KiCad useauxorigin（HQ Y 已相对 KiCad 取负时 originY = −aux_y）。
     */
    this.originX = typeof o.originX === "number" && Number.isFinite(o.originX) ? +o.originX : 0;
    this.originY = typeof o.originY === "number" && Number.isFinite(o.originY) ? +o.originY : 0;

    /** @type {Map<number, Aperture>} */
    this.apertures = new Map();
    /** @type {Net[]} */
    this.nets = [];
    /** current layer polarity */
    this.polarity = Polarity.DARK;

    this.layerColor = rgba(0.85, 0.7, 0.1, 1);
    this.objectColor = rgba(0, 0, 0, 1);
    this.hasObjectColor = false;
    this.netColor = rgba(0, 0, 0, 1);
    this.hasNetColor = false;
    /** @type {import('./color.js').Rgba[]} */
    this.netColors = [];

    this.minX = Infinity;
    this.minY = Infinity;
    this.maxX = -Infinity;
    this.maxY = -Infinity;

    /** @type {Map<number, { x: number, y: number }[]>} */
    this.freePolyMacros = new Map();
    /** @type {Map<string, number>} */
    this.freePolyMacroKeyToId = new Map();
    this.nextFreePolyId = 0;
    /** @type {Map<string, number>} */
    this.multiPolyApertures = new Map();

    /** cached pen (updated in pushNet；避免 ensurePolarity 扫全 nets) */
    this.penX = 0;
    this.penY = 0;

    /**
     * 预格式化的 RS-274X 片段（铜皮多孔等），export 时拼到 nets 之后。
     * 避免每条边一个 JS net 对象导致 OOM。
     * @type {string[]}
     */
    this.rawGerberChunks = [];

    // Dummy first net (gerbv export skips netlist->next from a zero seed)
    this.nets.push({
      interpolation: Interp.LINEAR,
      apertureState: ApertureState.OFF,
      aperture: 0,
      startX: 0,
      startY: 0,
      stopX: 0,
      stopY: 0,
      polarity: Polarity.DARK,
      cirseg: null,
    });
    this.netColors.push(this.effectiveColor());
  }

  /**
   * 规范化到图像单位（mm 或 inch），不再强制换算成 inch。
   * @param {number} v
   */
  convert(v) {
    let x = +v;
    if (this.precision >= 0) {
      const p = Math.min(15, this.precision);
      const s = Math.pow(10, p);
      x = Math.round(x * s) / s;
    }
    return x;
  }

  /** 位置 X：减去 originX 后再精度化（尺寸/线宽仍用 convert）。 */
  convertX(v) {
    return this.convert(+v - (this.originX || 0));
  }

  /** 位置 Y：减去 originY 后再精度化。 */
  convertY(v) {
    return this.convert(+v - (this.originY || 0));
  }

  effectiveColor() {
    if (this.hasNetColor) return this.netColor;
    if (this.hasObjectColor) return this.objectColor;
    return this.layerColor;
  }

  syncNetColors() {
    const c = this.effectiveColor();
    // 共用颜色对象引用（recolorLayerNets 会写成新对象）
    while (this.netColors.length < this.nets.length) {
      this.netColors.push(c);
    }
  }

  /**
   * @param {import('./color.js').Rgba} oldLayer
   */
  recolorLayerNets(oldLayer) {
    for (let i = 0; i < this.netColors.length; i++) {
      if (colorNear(this.netColors[i], oldLayer)) {
        this.netColors[i] = { ...this.layerColor };
      }
    }
    this.syncNetColors();
  }

  /**
   * @param {number} x
   * @param {number} y
   * @param {number} [pad]
   */
  expandBBox(x, y, pad = 0) {
    this.minX = Math.min(this.minX, x - pad);
    this.minY = Math.min(this.minY, y - pad);
    this.maxX = Math.max(this.maxX, x + pad);
    this.maxY = Math.max(this.maxY, y + pad);
  }

  /**
   * @param {string} chunk RS-274X 文本（可含多行）
   * 插入 nets 序列（非文件末尾），避免铺铜 %LPC*% 清掉先画的走线/焊盘。
   */
  appendRawGerber(chunk) {
    if (!chunk) return;
    // 保留数组以兼容旧调用方；导出走 nets 交错，不再把 chunks 统一挂到文件尾。
    this.rawGerberChunks.push(chunk);
    this.nets.push({
      interpolation: Interp.RAW_CHUNK,
      apertureState: ApertureState.OFF,
      aperture: 0,
      startX: this.penX,
      startY: this.penY,
      stopX: this.penX,
      stopY: this.penY,
      polarity: this.polarity,
      cirseg: null,
      rawChunk: chunk,
    });
    // appendRegionLpc 片段以 %LPD*% 收尾
    this.polarity = Polarity.DARK;
  }

  lastPenPosition() {
    return { x: this.penX, y: this.penY };
  }

  /**
   * @param {string} pol
   */
  restoreDarkPolarity() {
    this.ensurePolarity(Polarity.DARK);
  }

  ensurePolarity(pol) {
    if (this.polarity === pol) return;
    const x = this.penX;
    const y = this.penY;
    this.polarity = pol;
    this.nets.push({
      interpolation: Interp.LINEAR,
      apertureState: ApertureState.OFF,
      aperture: 0,
      startX: x,
      startY: y,
      stopX: x,
      stopY: y,
      polarity: pol,
      cirseg: null,
    });
    this.syncNetColors();
  }

  /**
   * Find or create circle aperture by diameter (inch).
   * @param {number} diam
   * @returns {number} aperture index
   */
  apertureCircle(diam) {
    for (const [idx, a] of this.apertures) {
      if (a.type === Aptype.CIRCLE && Math.abs(a.params[0] - diam) < 1e-12) return idx;
    }
    let idx = APERTURE_MIN;
    while (this.apertures.has(idx)) idx++;
    this.apertures.set(idx, { type: Aptype.CIRCLE, params: [diam] });
    return idx;
  }

  /**
   * @param {number} w
   * @param {number} h
   */
  apertureRect(w, h) {
    for (const [idx, a] of this.apertures) {
      if (
        a.type === Aptype.RECTANGLE &&
        Math.abs(a.params[0] - w) < 1e-12 &&
        Math.abs(a.params[1] - h) < 1e-12
      ) {
        return idx;
      }
    }
    let idx = APERTURE_MIN;
    while (this.apertures.has(idx)) idx++;
    this.apertures.set(idx, { type: Aptype.RECTANGLE, params: [w, h] });
    return idx;
  }

  /**
   * KiCad AMHorizOval / Altium OVALD. End centers are aperture-local (already rotated).
   * @param {number} width stroke diameter
   * @param {number} x1
   * @param {number} y1
   * @param {number} x2
   * @param {number} y2
   * @param {boolean} [altium] emit per-aperture %AMOVALD* (21+两端圆) instead of shared HorizOval
   */
  apertureHorizOval(width, x1, y1, x2, y2, altium = false) {
    const near = (a, b) => Math.abs(a - b) < 1e-9;
    const alt = altium ? 1 : 0;
    for (const [idx, a] of this.apertures) {
      if (
        a.type === Aptype.HORIZOVAL &&
        near(a.params[0], width) &&
        near(a.params[1], x1) &&
        near(a.params[2], y1) &&
        near(a.params[3], x2) &&
        near(a.params[4], y2) &&
        (a.params[5] | 0) === alt
      ) {
        return idx;
      }
    }
    let idx = APERTURE_MIN;
    while (this.apertures.has(idx)) idx++;
    this.apertures.set(idx, {
      type: Aptype.HORIZOVAL,
      params: [width, x1, y1, x2, y2, alt],
    });
    return idx;
  }

  /**
   * @param {number} w
   * @param {number} h
   */
  apertureObround(w, h) {
    for (const [idx, a] of this.apertures) {
      if (
        a.type === Aptype.OBROUND &&
        Math.abs(a.params[0] - w) < 1e-12 &&
        Math.abs(a.params[1] - h) < 1e-12
      ) {
        return idx;
      }
    }
    let idx = APERTURE_MIN;
    while (this.apertures.has(idx)) idx++;
    this.apertures.set(idx, { type: Aptype.OBROUND, params: [w, h] });
    return idx;
  }

  /**
   * @param {number} w
   * @param {number} h
   * @param {number} r
   * @param {{ kicadMask?: boolean, axisSwap?: boolean, rotationDeg?: number }} [opts]
   */
  apertureRoundRect(w, h, r, opts = {}) {
    const rr = Math.max(0, Math.min(r, Math.min(w, h) / 2));
    const kicad = opts.kicadMask ? 1 : 0;
    const axisSwap = opts.axisSwap ? 1 : 0;
    const rot = Number.isFinite(opts.rotationDeg) ? opts.rotationDeg : 0;
    const altium = opts.altiumRoundRect ? 1 : 0;
    for (const [idx, a] of this.apertures) {
      if (
        a.type === Aptype.ROUNDRECT &&
        Math.abs(a.params[0] - w) < 1e-12 &&
        Math.abs(a.params[1] - h) < 1e-12 &&
        Math.abs(a.params[2] - rr) < 1e-12 &&
        (a.params[3] | 0) === kicad &&
        (a.params[4] | 0) === axisSwap &&
        Math.abs((a.params[5] || 0) - rot) < 1e-9 &&
        (a.params[6] | 0) === altium
      ) {
        return idx;
      }
    }
    let idx = APERTURE_MIN;
    while (this.apertures.has(idx)) idx++;
    this.apertures.set(idx, {
      type: Aptype.ROUNDRECT,
      params: [w, h, rr, kicad, axisSwap, rot, altium],
    });
    return idx;
  }

  /**
   * KiCad AMRotRect / Altium ROTATEDRECTD: width × height × rotation_deg (CCW).
   * @param {number} w
   * @param {number} h
   * @param {number} rotationDeg
   * @param {boolean} [altium]
   */
  apertureRotRect(w, h, rotationDeg, altium = false) {
    const rot = Number.isFinite(rotationDeg) ? rotationDeg : 0;
    const alt = altium ? 1 : 0;
    for (const [idx, a] of this.apertures) {
      if (
        a.type === Aptype.ROTRECT &&
        Math.abs(a.params[0] - w) < 1e-12 &&
        Math.abs(a.params[1] - h) < 1e-12 &&
        Math.abs(a.params[2] - rot) < 1e-9 &&
        (a.params[3] | 0) === alt
      ) {
        return idx;
      }
    }
    let idx = APERTURE_MIN;
    while (this.apertures.has(idx)) idx++;
    this.apertures.set(idx, { type: Aptype.ROTRECT, params: [w, h, rot, alt] });
    return idx;
  }

  /**
   * Centered rotated-rectangle flash (KiCad AMRotRect / Altium ROTATEDRECTD).
   * @param {number} cx
   * @param {number} cy
   * @param {number} width
   * @param {number} height
   * @param {number} rotationDeg CCW degrees, KiCad gerber space
   * @param {{ altiumRotRect?: boolean }|boolean} [optsOrClear]
   * @param {boolean} [clear]
   */
  addFlashRotRect(cx, cy, width, height, rotationDeg, optsOrClear, clear) {
    let opts = {};
    let clr = clear;
    if (typeof optsOrClear === "boolean" && clear === undefined) {
      clr = optsOrClear;
    } else {
      opts = optsOrClear && typeof optsOrClear === "object" ? optsOrClear : {};
      clr = clear;
    }
    const X = this.convertX(cx);
    const Y = this.convertY(cy);
    const W = this.convert(width);
    const H = this.convert(height);
    if (!(W > 0) || !(H > 0)) return;
    this.ensurePolarity(clr ? Polarity.CLEAR : Polarity.DARK);
    const ap = this.apertureRotRect(W, H, rotationDeg, !!opts.altiumRotRect);
    this.pushNet({
      interpolation: Interp.LINEAR,
      apertureState: ApertureState.FLASH,
      aperture: ap,
      startX: X,
      startY: Y,
      stopX: X,
      stopY: Y,
    });
    this.expandBBox(X, Y, Math.hypot(W, H) / 2);
  }

  /**
   * KiCad AMFreePolyN macro + ADD rotation param (degrees).
   * @param {{ x: number, y: number }[]} pts local mm, pad center origin
   * @param {number} rotationDeg
   */
  apertureFreePoly(pts, rotationDeg) {
    // FreePoly 顶点网格来自 GerberExportProfile.sample.freePolySnapMm
    // （createImage 注入）。0 = 不 snap；KiCad 套 1e-6 对齐金标 6 位小数。
    const snapMm = this.freePolySnapMm;
    const snapCoord = (v) =>
      snapMm > 0 ? Math.round(Number(v) / snapMm) * snapMm : Number(v);
    const clean = (pts || [])
      .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
      .map((p) => ({ x: snapCoord(p.x), y: snapCoord(p.y) }));
    if (clean.length < 3) return 0;
    const key = clean.map((p) => `${p.x.toFixed(6)},${p.y.toFixed(6)}`).join(";");
    let macroId = this.freePolyMacroKeyToId.get(key);
    // KiCad polyCompare 允许各轴 2 nm。同一外形先出现的 AM 留给后续焊盘（0198 225°/90°）。
    if (macroId === undefined && snapMm > 0) {
      for (const [id, existing] of this.freePolyMacros) {
        if (!existing || existing.length !== clean.length) continue;
        let same = true;
        for (let i = 0; i < clean.length; i++) {
          if (
            Math.abs(existing[i].x - clean[i].x) > 2e-6 ||
            Math.abs(existing[i].y - clean[i].y) > 2e-6
          ) {
            same = false;
            break;
          }
        }
        if (same) {
          macroId = id;
          break;
        }
      }
    }
    if (macroId === undefined) {
      macroId = this.nextFreePolyId++;
      this.freePolyMacros.set(macroId, clean);
    }
    this.freePolyMacroKeyToId.set(key, macroId);
    const rot = Number.isFinite(rotationDeg) ? rotationDeg : 0;
    for (const [idx, a] of this.apertures) {
      if (
        a.type === Aptype.FREEPOLY &&
        a.params[0] === macroId &&
        Math.abs(a.params[1] - rot) < 1e-9
      ) {
        return idx;
      }
    }
    let idx = APERTURE_MIN;
    while (this.apertures.has(idx)) idx++;
    this.apertures.set(idx, { type: Aptype.FREEPOLY, params: [macroId, rot] });
    return idx;
  }

  /**
   * Altium 负片平面热焊盘（AM primitive 7）：`7,0,0,OD,ID,gap,rot*`。
   * @param {number} outerDiam 外径（=该层铜盘径 / AMPARAMS XSize）
   * @param {number} innerDiam 内径（=OD−2×RELIEFAIRGAP）
   * @param {number} gapMm 辐条缝宽（=RELIEFCONDUCTORWIDTH；金标 THD gap / AMPARAMS Width）
   * @param {number} [rotationDeg=45]
   */
  apertureThermal(outerDiam, innerDiam, gapMm, rotationDeg) {
    const od = this.convert(outerDiam);
    const id = this.convert(innerDiam);
    const gap = this.convert(gapMm);
    const rot = Number.isFinite(rotationDeg) ? +rotationDeg : 45;
    if (!(od > id) || !(id > 0) || !(gap > 0)) return 0;
    for (const [idx, a] of this.apertures) {
      if (
        a.type === Aptype.THERMAL &&
        Math.abs(a.params[0] - od) < 1e-12 &&
        Math.abs(a.params[1] - id) < 1e-12 &&
        Math.abs(a.params[2] - gap) < 1e-12 &&
        Math.abs(a.params[3] - rot) < 1e-9
      ) {
        return idx;
      }
    }
    let idx = APERTURE_MIN;
    while (this.apertures.has(idx)) idx++;
    this.apertures.set(idx, {
      type: Aptype.THERMAL,
      params: [od, id, gap, rot],
    });
    return idx;
  }

  /**
   * Centered Altium THD thermal flash（CLEAR on negative plane）。
   */
  addFlashThermal(cx, cy, outerDiam, innerDiam, gapMm, rotationDeg, clear) {
    const X = this.convertX(cx);
    const Y = this.convertY(cy);
    const od = Number(outerDiam);
    const id = Number(innerDiam);
    const gap = Number(gapMm);
    if (!(od > id) || !(id > 0) || !(gap > 0)) return;
    const ap = this.apertureThermal(od, id, gap, rotationDeg);
    if (!(ap > 0)) return;
    this.ensurePolarity(clear ? Polarity.CLEAR : Polarity.DARK);
    this.pushNet({
      interpolation: Interp.LINEAR,
      apertureState: ApertureState.FLASH,
      aperture: ap,
      startX: X,
      startY: Y,
      stopX: X,
      stopY: Y,
    });
    this.expandBBox(X, Y, od / 2);
  }

  /**
   * Altium 椭圆热焊盘（%AMTHOVALDn*）：外/内 stadium + 4 条 gap。
   * hubW/hubH = 铜盘外接（So）；airgap 径向收成 Si=So−2×air；conductor = gap 缝宽；rot 数学角。
   */
  apertureThermalOval(hubW, hubH, airgapMm, conductorMm, rotationDeg) {
    const w = this.convert(hubW);
    const h = this.convert(hubH);
    const air = this.convert(airgapMm);
    const cond = this.convert(conductorMm);
    let rot = Number.isFinite(rotationDeg) ? +rotationDeg : 0;
    rot = ((rot % 360) + 360) % 360;
    if (!(w > 0) || !(h > 0) || !(air > 0) || !(cond > 0)) return 0;
    for (const [idx, a] of this.apertures) {
      if (
        a.type === Aptype.THERMAL_OVAL &&
        Math.abs(a.params[0] - w) < 1e-12 &&
        Math.abs(a.params[1] - h) < 1e-12 &&
        Math.abs(a.params[2] - air) < 1e-12 &&
        Math.abs(a.params[3] - cond) < 1e-12 &&
        Math.abs(a.params[4] - rot) < 1e-9
      ) {
        return idx;
      }
    }
    let idx = APERTURE_MIN;
    while (this.apertures.has(idx)) idx++;
    this.apertures.set(idx, {
      type: Aptype.THERMAL_OVAL,
      params: [w, h, air, cond, rot],
    });
    return idx;
  }

  addFlashThermalOval(cx, cy, hubW, hubH, airgapMm, conductorMm, rotationDeg, clear) {
    const X = this.convertX(cx);
    const Y = this.convertY(cy);
    const w = Number(hubW);
    const h = Number(hubH);
    const air = Number(airgapMm);
    const cond = Number(conductorMm);
    if (!(w > 0) || !(h > 0) || !(air > 0) || !(cond > 0)) return;
    const ap = this.apertureThermalOval(w, h, air, cond, rotationDeg);
    if (!(ap > 0)) return;
    this.ensurePolarity(clear ? Polarity.CLEAR : Polarity.DARK);
    this.pushNet({
      interpolation: Interp.LINEAR,
      apertureState: ApertureState.FLASH,
      aperture: ap,
      startX: X,
      startY: Y,
      stopX: X,
      stopY: Y,
    });
    this.expandBBox(X, Y, 0.5 * Math.max(w, h) + air);
  }

  /**
   * One flash with several positive outline primitives. Polarity applies to
   * their union. A malformed ring rejects the entire symbol before publication.
   * @param {number} cx
   * @param {number} cy
   * @param {{x:number,y:number}[][]} rings local coordinates, implicit closure
   * @param {number} rotationDeg
   * @param {boolean} clear
   */
  addFlashMultiPoly(cx, cy, rings, rotationDeg = 0, clear = false) {
    if (![cx, cy, rotationDeg].every(Number.isFinite) || !Array.isArray(rings) || !rings.length)
      throw new TypeError("Invalid multi-outline flash");
    let radius = 0;
    const outlines = rings.map((ring) => {
      if (!Array.isArray(ring)) throw new TypeError("Invalid aperture outline");
      const points = [];
      for (const p of ring) {
        if (!Number.isFinite(p?.x) || !Number.isFinite(p?.y))
          throw new TypeError("Invalid aperture vertex");
        const last = points.at(-1);
        if (last && last.x === p.x && last.y === p.y) continue;
        points.push({ x: p.x, y: p.y });
        radius = Math.max(radius, Math.hypot(p.x, p.y));
      }
      if (points.length && points[0].x === points.at(-1).x && points[0].y === points.at(-1).y)
        points.pop();
      if (points.length < 3 || points.length > 5000)
        throw new RangeError("Invalid outline vertex count");
      return points;
    });
    // Ring boundaries are part of the aperture identity, flash positions are not.
    const key = rotationDeg + ":" + outlines.map(r =>
      r.map(p => p.x + "," + p.y).join(";")).join("|");
    let aperture = this.multiPolyApertures.get(key);
    if (aperture === undefined) {
      aperture = APERTURE_MIN;
      while (this.apertures.has(aperture)) aperture++;
      this.apertures.set(aperture, { type: Aptype.MULTIPOLY, params: [rotationDeg], rings: outlines });
      this.multiPolyApertures.set(key, aperture);
    }
    const x = this.convertX(cx), y = this.convertY(cy);
    this.ensurePolarity(clear ? Polarity.CLEAR : Polarity.DARK);
    this.pushNet({
      interpolation: Interp.LINEAR, apertureState: ApertureState.FLASH,
      aperture, startX: x, startY: y, stopX: x, stopY: y,
    });
    this.expandBBox(x, y, radius);
  }

  /**
   * Centered KiCad FreePoly flash (custom pad mask / copper outline).
   * @param {number} cx
   * @param {number} cy
   * @param {{ x: number, y: number }[]} pts local mm
   * @param {number} [rotationDeg]
   */
  addFlashFreePoly(cx, cy, pts, rotationDeg = 0, clear) {
    const X = this.convertX(cx);
    const Y = this.convertY(cy);
    if (!(pts?.length >= 3)) return;
    const ap = this.apertureFreePoly(pts, rotationDeg);
    if (!(ap > 0)) return;
    this.ensurePolarity(clear ? Polarity.CLEAR : Polarity.DARK);
    this.pushNet({
      interpolation: Interp.LINEAR,
      apertureState: ApertureState.FLASH,
      aperture: ap,
      startX: X,
      startY: Y,
      stopX: X,
      stopY: Y,
    });
    let maxR = 0;
    for (const p of pts) {
      maxR = Math.max(maxR, Math.hypot(p.x, p.y));
    }
    this.expandBBox(X, Y, maxR);
  }

  /** Flash independent, hole-relative polylines and an optional centred baseline label (mm). */
  addFlashDrillPaths(cx, cy, stroke, paths, label) {
    // A film may specify a zero-width NC symbol. Only explicit, unlabelled
    // strokes can carry it. Ordinary drawings and text retain their own rules.
    if (![cx, cy, stroke].every(Number.isFinite) || stroke < 0 || (stroke === 0 && label != null) ||
        !Array.isArray(paths) || (!paths.length && label == null)) return false;
    // Snapshot the input so changes to the caller's vertices cannot change earlier flashes.
    const strokes = [];
    for (const path of paths) {
      if (!Array.isArray(path) || path.length < 2) return false;
      const points = [];
      for (const p of path) {
        if (!Array.isArray(p) || p.length !== 2 || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return false;
        points.push([p[0], p[1]]);
      }
      strokes.push(points);
    }
    if (label != null) {
      const { text, size, x, y } = label;
      if (typeof text !== "string" || !text.length || ![size, x, y].every(Number.isFinite) || size <= 0) return false;
      const font = require("../allegro-stick.json");
      for (let i = 0; i < text.length; i++) {
        const glyph = font.glyphs[text[i]];
        if (!glyph?.s?.length) return false;
        for (const s of glyph.s) {
          strokes.push(Array.from({ length: s.length / 2 }, (_, j) => [
            x + (i - text.length / 2 + s[2 * j] / font.capHeight) * size,
            y + (1 - s[2 * j + 1] / font.capHeight) * size,
          ]));
        }
      }
    }
    // Keep explicit pen lifts in the aperture identity, even for touching endpoints.
    const key = strokes.map(path => path.join(",")).join("|");
    let aperture;
    for (const [id, entry] of this.apertures) {
      if (entry.type === Aptype.DRILL_SYMBOL && entry.params[1] === stroke && entry.pathKey === key) {
        aperture = id;
        break;
      }
    }
    if (aperture === undefined) {
      aperture = APERTURE_MIN;
      while (this.apertures.has(aperture)) aperture++;
      this.apertures.set(aperture, { type: Aptype.DRILL_SYMBOL, params: [0, stroke], paths: strokes, pathKey: key });
    }
    const x = this.convertX(cx), y = this.convertY(cy);
    this.ensurePolarity(Polarity.DARK);
    this.pushNet({ interpolation: Interp.LINEAR, apertureState: ApertureState.FLASH,
      aperture, startX: x, startY: y, stopX: x, stopY: y });
    for (const path of strokes) for (const [dx, dy] of path) this.expandBBox(x + dx, y + dy, stroke / 2);
    return true;
  }

  /** Group a circular stroke and its centred stick character in one aperture. */
  addFlashDrillSymbol(cx, cy, diameter, stroke, letter, grid) {
    const font = require("../allegro-stick.json");
    const glyph = font.glyphs[letter];
    if (!glyph?.s?.length || ![cx, cy, diameter, stroke, grid].every(Number.isFinite) ||
        diameter <= 0 || stroke <= 0 || grid <= 0) return false;
    const params = [diameter, stroke, letter.charCodeAt(0), grid];
    let aperture;
    for (const [id, entry] of this.apertures) {
      if (entry.type === Aptype.DRILL_SYMBOL && params.every((p, i) => p === entry.params[i])) {
        aperture = id;
        break;
      }
    }
    if (aperture === undefined) {
      aperture = APERTURE_MIN;
      while (this.apertures.has(aperture)) aperture++;
      // The NC symbol uses ten-degree vectors and a half-diameter character cell.
      const r = diameter / 2;
      const snap = v => Math.round(v / grid) * grid;
      // The grid describes the lettering. The circle is defined by its
      // diameter, so its vectors keep their precision until film formatting.
      const outline = Array.from({ length: 36 }, (_, i) => {
        const angle = i * Math.PI / 18;
        return [r * Math.cos(angle), -r * Math.sin(angle)];
      });
      outline.push([...outline[0]]);
      const paths = glyph.s.map(s => Array.from({ length: s.length / 2 }, (_, i) => [
        snap((s[2 * i] / font.capHeight - 0.5) * r),
        snap((0.5 - s[2 * i + 1] / font.capHeight) * r),
      ]));
      this.apertures.set(aperture, { type: Aptype.DRILL_SYMBOL, params, paths: [outline, ...paths] });
    }
    const x = this.convertX(cx), y = this.convertY(cy);
    this.ensurePolarity(Polarity.DARK);
    this.pushNet({ interpolation: Interp.LINEAR, apertureState: ApertureState.FLASH,
      aperture, startX: x, startY: y, stopX: x, stopY: y });
    this.expandBBox(x, y, (diameter + stroke) / 2);
    return true;
  }

  /**
   * @param {Partial<Net>} partial
   */
  pushNet(partial) {
    const net = {
      interpolation: Interp.LINEAR,
      apertureState: ApertureState.OFF,
      aperture: 0,
      startX: 0,
      startY: 0,
      stopX: 0,
      stopY: 0,
      polarity: this.polarity,
      cirseg: null,
      ...partial,
    };
    this.nets.push(net);
    if (
      net.interpolation !== Interp.PAREA_START &&
      net.interpolation !== Interp.PAREA_END &&
      net.interpolation !== Interp.RAW_CHUNK
    ) {
      this.penX = net.stopX;
      this.penY = net.stopY;
    }
    this.syncNetColors();
    return net;
  }

  /**
   * @param {number} x1
   * @param {number} y1
   * @param {number} x2
   * @param {number} y2
   * @param {number} width
   * @param {boolean} [clear] 为 true 时用 %LPC*% 清极性（阴文挖空）。
   */
  addLine(x1, y1, x2, y2, width, clear) {
    const X1 = this.convertX(x1);
    const Y1 = this.convertY(y1);
    const X2 = this.convertX(x2);
    const Y2 = this.convertY(y2);
    const W = this.convert(width);
    // Altium 用 C,0 记录零宽笔画。负值和 NaN 仍丢弃。
    if (!Number.isFinite(W) || W < 0) return;
    this.ensurePolarity(clear ? Polarity.CLEAR : Polarity.DARK);
    const ap = this.apertureCircle(W);
    const flash = Math.abs(X1 - X2) < 1e-15 && Math.abs(Y1 - Y2) < 1e-15;
    this.pushNet({
      interpolation: Interp.LINEAR,
      apertureState: flash ? ApertureState.FLASH : ApertureState.ON,
      aperture: ap,
      startX: X1,
      startY: Y1,
      stopX: X2,
      stopY: Y2,
    });
    const pad = W / 2;
    this.expandBBox(X1, Y1, pad);
    this.expandBBox(X2, Y2, pad);
  }

  addFlashCircle(x, y, diam, clear) {
    this.addLine(x, y, x, y, diam, clear);
  }

  /** A concentric aperture with a transparent centre. Both dimensions are diameters. */
  addFlashAnnulus(cx, cy, outer, inner, clear = false) {
    if (![cx, cy, outer, inner].every(Number.isFinite))
      throw new TypeError("Annulus position and diameters must be finite");
    const od = this.convert(outer), id = this.convert(inner);
    if (!(od > id && id > 0 && Number.isFinite(od)))
      throw new RangeError("Annulus requires 0 < inner diameter < outer diameter");
    let aperture;
    for (const [key, a] of this.apertures) {
      if (a.type === Aptype.ANNULUS && a.params[0] === od && a.params[1] === id) {
        aperture = key;
        break;
      }
    }
    if (aperture === undefined) {
      aperture = APERTURE_MIN;
      while (this.apertures.has(aperture)) aperture++;
      this.apertures.set(aperture, { type: Aptype.ANNULUS, params: [od, id] });
    }
    const x = this.convertX(cx), y = this.convertY(cy);
    this.ensurePolarity(clear ? Polarity.CLEAR : Polarity.DARK);
    this.pushNet({ interpolation: Interp.LINEAR, apertureState: ApertureState.FLASH,
      aperture, startX: x, startY: y, stopX: x, stopY: y });
    this.expandBBox(x, y, od / 2);
  }

  /** 标准正多边形。直径使用图像单位，边数和角度不参与长度换算。 */
  addFlashRegularPolygon(cx, cy, diameter, sides, rotationDeg = 0, clear = false) {
    if (![cx, cy, diameter, rotationDeg].every(Number.isFinite)) {
      throw new TypeError("Polygon position, diameter and rotation must be finite");
    }
    if (!Number.isInteger(sides) || sides < 3 || sides > 12) {
      throw new RangeError("A P aperture requires 3 to 12 vertices");
    }
    const d = this.convert(diameter);
    if (!(d > 0) || !Number.isFinite(d)) throw new RangeError("Invalid polygon diameter");
    const x = this.convertX(cx), y = this.convertY(cy);
    const params = [d, sides, rotationDeg % 360];
    let aperture;
    for (const [id, a] of this.apertures) {
      if (a.type === Aptype.REGULAR_POLYGON && params.every((v, i) => v === a.params[i])) {
        aperture = id;
        break;
      }
    }
    if (aperture === undefined) {
      aperture = APERTURE_MIN;
      while (this.apertures.has(aperture)) aperture++;
      const vertices = Array.from({ length: sides }, (_, i) => {
        const angle = (params[2] + 360 * i / sides) * Math.PI / 180;
        return [d / 2 * Math.cos(angle), d / 2 * Math.sin(angle)];
      });
      this.apertures.set(aperture, { type: Aptype.REGULAR_POLYGON, params, vertices });
    }
    this.ensurePolarity(clear ? Polarity.CLEAR : Polarity.DARK);
    this.pushNet({ interpolation: Interp.LINEAR, apertureState: ApertureState.FLASH,
      aperture, startX: x, startY: y, stopX: x, stopY: y });
    for (const [dx, dy] of this.apertures.get(aperture).vertices) this.expandBBox(x + dx, y + dy);
  }

  /**
   * Centered rectangle flash (Gerber R aperture).
   * @param {number} cx
   * @param {number} cy
   * @param {number} width
   * @param {number} height
   */
  addFlashRect(cx, cy, width, height, clear) {
    const X = this.convertX(cx);
    const Y = this.convertY(cy);
    const W = this.convert(width);
    const H = this.convert(height);
    if (!(W > 0) || !(H > 0)) return;
    this.ensurePolarity(clear ? Polarity.CLEAR : Polarity.DARK);
    const ap = this.apertureRect(W, H);
    this.pushNet({
      interpolation: Interp.LINEAR,
      apertureState: ApertureState.FLASH,
      aperture: ap,
      startX: X,
      startY: Y,
      stopX: X,
      stopY: Y,
    });
    this.expandBBox(X, Y, Math.max(W, H) / 2);
  }

  /**
   * Centered obround/oval flash (Gerber O aperture).
   * @param {number} cx
   * @param {number} cy
   * @param {number} width
   * @param {number} height
   */
  addFlashObround(cx, cy, width, height, clear) {
    const X = this.convertX(cx);
    const Y = this.convertY(cy);
    const W = this.convert(width);
    const H = this.convert(height);
    if (!(W > 0) || !(H > 0)) return;
    this.ensurePolarity(clear ? Polarity.CLEAR : Polarity.DARK);
    const ap = this.apertureObround(W, H);
    this.pushNet({
      interpolation: Interp.LINEAR,
      apertureState: ApertureState.FLASH,
      aperture: ap,
      startX: X,
      startY: Y,
      stopX: X,
      stopY: Y,
    });
    this.expandBBox(X, Y, Math.max(W, H) / 2);
  }

  /**
   * Rotated obround flash (KiCad AMHorizOval / Altium OVALD).
   * End centers are offsets from the flash center, in the same unit, already rotated.
   * @param {number} cx
   * @param {number} cy
   * @param {number} width minor-axis diameter
   * @param {number} x1
   * @param {number} y1
   * @param {number} x2
   * @param {number} y2
   * @param {{ altiumOval?: boolean }|boolean} [optsOrClear]
   * @param {boolean} [clear]
   */
  addFlashHorizOval(cx, cy, width, x1, y1, x2, y2, optsOrClear, clear) {
    let opts = {};
    let clr = clear;
    if (typeof optsOrClear === "boolean" && clear === undefined) {
      clr = optsOrClear;
    } else {
      opts = optsOrClear && typeof optsOrClear === "object" ? optsOrClear : {};
      clr = clear;
    }
    const X = this.convertX(cx);
    const Y = this.convertY(cy);
    const W = this.convert(width);
    const X1 = this.convert(x1);
    const Y1 = this.convert(y1);
    const X2 = this.convert(x2);
    const Y2 = this.convert(y2);
    if (!(W > 0)) return;
    this.ensurePolarity(clr ? Polarity.CLEAR : Polarity.DARK);
    const ap = this.apertureHorizOval(W, X1, Y1, X2, Y2, !!opts.altiumOval);
    this.pushNet({
      interpolation: Interp.LINEAR,
      apertureState: ApertureState.FLASH,
      aperture: ap,
      startX: X,
      startY: Y,
      stopX: X,
      stopY: Y,
    });
    const pad = W / 2;
    this.expandBBox(X + X1, Y + Y1, pad);
    this.expandBBox(X + X2, Y + Y2, pad);
  }

  /**
   * Centered rounded-rectangle flash (KiCad AMRoundRect).
   * @param {number} cx
   * @param {number} cy
   * @param {number} width
   * @param {number} height
   * @param {number} radius
   * @param {{ kicadMask?: boolean, axisSwap?: boolean, rotationDeg?: number, altiumRoundRect?: boolean }} [opts]
   */
  addFlashRoundRect(cx, cy, width, height, radius, opts, clear) {
    const X = this.convertX(cx);
    const Y = this.convertY(cy);
    const W = this.convert(width);
    const H = this.convert(height);
    const R = this.convert(radius);
    if (!(W > 0) || !(H > 0)) return;
    this.ensurePolarity(clear ? Polarity.CLEAR : Polarity.DARK);
    const o = opts && typeof opts === "object" ? opts : {};
    const ap = this.apertureRoundRect(W, H, R, o);
    this.pushNet({
      interpolation: Interp.LINEAR,
      apertureState: ApertureState.FLASH,
      aperture: ap,
      startX: X,
      startY: Y,
      stopX: X,
      stopY: Y,
    });
    this.expandBBox(X, Y, Math.max(W, H) / 2);
  }

  addRect(x, y, width, height) {
    const X = this.convertX(x);
    const Y = this.convertY(y);
    const W = this.convert(width);
    const H = this.convert(height);
    this.ensurePolarity(Polarity.DARK);
    const ap = this.apertureRect(W, H);
    const cx = X + W / 2;
    const cy = Y + H / 2;
    this.pushNet({
      interpolation: Interp.LINEAR,
      apertureState: ApertureState.FLASH,
      aperture: ap,
      startX: cx,
      startY: cy,
      stopX: cx,
      stopY: cy,
    });
    this.expandBBox(X, Y);
    this.expandBBox(X + W, Y + H);
  }

  /**
   * @param {number} cx
   * @param {number} cy
   * @param {number} x1
   * @param {number} y1
   * @param {number} x2
   * @param {number} y2
   * @param {number} width
   * @param {boolean} [clockwise]
   */
  addArc(cx, cy, x1, y1, x2, y2, width, clockwise, clear) {
    const CX = this.convertX(cx);
    const CY = this.convertY(cy);
    const X1 = this.convertX(x1);
    const Y1 = this.convertY(y1);
    const X2 = this.convertX(x2);
    const Y2 = this.convertY(y2);
    const W = this.convert(width);
    const cw = !!clockwise;
    const r = Math.hypot(X1 - CX, Y1 - CY);
    if (!(r > 1e-12) || !Number.isFinite(W) || W < 0) return;

    this.ensurePolarity(clear ? Polarity.CLEAR : Polarity.DARK);
    const ap = this.apertureCircle(W);
    const RAD2DEG = 180 / Math.PI;
    const a0 = Math.atan2(Y1 - CY, X1 - CX) * RAD2DEG;
    const a1 = Math.atan2(Y2 - CY, X2 - CX) * RAD2DEG;
    let angleDiff = a1 - a0;
    if (cw) {
      while (angleDiff > 0) angleDiff -= 360;
      if (angleDiff === 0) angleDiff = -360;
    } else {
      while (angleDiff < 0) angleDiff += 360;
      if (angleDiff === 0) angleDiff = 360;
    }

    // KiCad：|Δθ|=360 拆成两段 180°，避免单段整圆在比较器丢墨。
    if (this.splitFullCircles && Math.abs(Math.abs(angleDiff) - 360) < 1e-9) {
      const half = angleDiff / 2;
      const midA = ((a0 + half) * Math.PI) / 180;
      const midX = CX + r * Math.cos(midA);
      const midY = CY + r * Math.sin(midA);
      const pushHalf = (sx, sy, ex, ey, ang0, ang1) => {
        this.pushNet({
          interpolation: cw ? Interp.CW : Interp.CCW,
          apertureState: ApertureState.ON,
          aperture: ap,
          startX: sx,
          startY: sy,
          stopX: ex,
          stopY: ey,
          cirseg: {
            cpX: CX,
            cpY: CY,
            width: r,
            height: r,
            angle1: ang0,
            angle2: ang1,
          },
        });
      };
      pushHalf(X1, Y1, midX, midY, a0, a0 + half);
      pushHalf(midX, midY, X2, Y2, a0 + half, a0 + angleDiff);
      const pad = W / 2;
      const steps = Math.max(2, Math.ceil(Math.abs(angleDiff)));
      for (let i = 0; i <= steps; i++) {
        const a = ((a0 + (angleDiff * i) / steps) * Math.PI) / 180;
        this.expandBBox(CX + r * Math.cos(a), CY + r * Math.sin(a), pad);
      }
      return;
    }

    this.pushNet({
      interpolation: cw ? Interp.CW : Interp.CCW,
      apertureState: ApertureState.ON,
      aperture: ap,
      startX: X1,
      startY: Y1,
      stopX: X2,
      stopY: Y2,
      cirseg: {
        cpX: CX,
        cpY: CY,
        width: r,
        height: r,
        angle1: a0,
        angle2: a0 + angleDiff,
      },
    });
    const pad = W / 2;
    const steps = Math.max(1, Math.ceil(Math.abs(angleDiff)));
    for (let i = 0; i <= steps; i++) {
      const a = ((a0 + (angleDiff * i) / steps) * Math.PI) / 180;
      this.expandBBox(CX + r * Math.cos(a), CY + r * Math.sin(a), pad);
    }
  }

  /**
   * Sample bezier as lines.
   */
  addBezier2(x1, y1, c1x, c1y, x2, y2, width) {
    this._sampleBezier(x1, y1, c1x, c1y, c1x, c1y, x2, y2, width, false, 16);
  }

  addBezier3(x1, y1, c1x, c1y, c2x, c2y, x2, y2, width) {
    this._sampleBezier(x1, y1, c1x, c1y, c2x, c2y, x2, y2, width, true, 20);
  }

  _sampleBezier(x1, y1, c1x, c1y, c2x, c2y, x2, y2, width, cubic, steps) {
    const X0 = this.convertX(x1);
    const Y0 = this.convertY(y1);
    const C1X = this.convertX(c1x);
    const C1Y = this.convertY(c1y);
    const C2X = this.convertX(c2x);
    const C2Y = this.convertY(c2y);
    const X2 = this.convertX(x2);
    const Y2 = this.convertY(y2);
    const W = this.convert(width);
    if (!Number.isFinite(W) || W < 0) return;
    this.ensurePolarity(Polarity.DARK);
    const ap = this.apertureCircle(W);
    const n = Math.max(4, steps);
    let px = X0;
    let py = Y0;
    const pad = W / 2;
    this.expandBBox(X0, Y0, pad);
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const u = 1 - t;
      let x;
      let y;
      if (cubic) {
        x = u * u * u * X0 + 3 * u * u * t * C1X + 3 * u * t * t * C2X + t * t * t * X2;
        y = u * u * u * Y0 + 3 * u * u * t * C1Y + 3 * u * t * t * C2Y + t * t * t * Y2;
      } else {
        x = u * u * X0 + 2 * u * t * C1X + t * t * X2;
        y = u * u * Y0 + 2 * u * t * C1Y + t * t * Y2;
      }
      this.pushNet({
        interpolation: Interp.LINEAR,
        apertureState: ApertureState.ON,
        aperture: ap,
        startX: px,
        startY: py,
        stopX: x,
        stopY: y,
      });
      this.expandBBox(x, y, pad);
      px = x;
      py = y;
    }
  }

  /**
   * @param {boolean} [clear]
   */
  createPolygon(clear) {
    this.ensurePolarity(clear ? Polarity.CLEAR : Polarity.DARK);
    return new PolygonBuilder(this);
  }

  setLayerColor(color) {
    const parsed = parseColor(color);
    if (!parsed.ok) throw new TypeError("setLayerColor: " + parsed.error);
    const old = this.layerColor;
    this.layerColor = parsed.color;
    this.recolorLayerNets(old);
  }

  setObjectColor(color) {
    if (color == null) {
      this.hasObjectColor = false;
      return;
    }
    const parsed = parseColor(color);
    if (!parsed.ok) throw new TypeError("setObjectColor: " + parsed.error);
    this.objectColor = parsed.color;
    this.hasObjectColor = true;
  }

  setNetColor(color) {
    if (color == null) {
      this.hasNetColor = false;
      return;
    }
    const parsed = parseColor(color);
    if (!parsed.ok) throw new TypeError("setNetColor: " + parsed.error);
    this.netColor = parsed.color;
    this.hasNetColor = true;
  }

  bbox() {
    if (
      !Number.isFinite(this.minX) ||
      !Number.isFinite(this.minY) ||
      !Number.isFinite(this.maxX) ||
      !Number.isFinite(this.maxY) ||
      this.maxX <= this.minX ||
      this.maxY <= this.minY
    ) {
      return { minX: 0, minY: 0, maxX: 1, maxY: 1 };
    }
    return {
      minX: this.minX,
      minY: this.minY,
      maxX: this.maxX,
      maxY: this.maxY,
    };
  }
}

class PolygonBuilder {
  /**
   * @param {Image} image
   */
  constructor(image) {
    this.image = image;
    this.hasPoint = false;
    this.finished = false;
    this.curX = 0;
    this.curY = 0;
    this.startX = 0;
    this.startY = 0;
  }

  ensureStart(x, y) {
    if (this.finished) throw new Error("polygon already ended");
    if (this.hasPoint) return;
    const X = this.image.convertX(x);
    const Y = this.image.convertY(y);
    this.image.pushNet({
      interpolation: Interp.PAREA_START,
      apertureState: ApertureState.OFF,
      aperture: 0,
      startX: 0,
      startY: 0,
      stopX: 0,
      stopY: 0,
    });
    this.startX = this.curX = X;
    this.startY = this.curY = Y;
    this.hasPoint = true;
    this.image.pushNet({
      interpolation: Interp.LINEAR,
      apertureState: ApertureState.OFF,
      aperture: 0,
      startX: X,
      startY: Y,
      stopX: X,
      stopY: Y,
    });
  }

  readyForEdge(api) {
    if (!this.hasPoint) throw new Error(api + " needs a start point first");
    if (this.finished) throw new Error("polygon already ended");
  }

  /**
   * @param {number} x2 inch
   * @param {number} y2 inch
   * @param {boolean} penOn
   */
  _appendLineInch(x2, y2, penOn) {
    this.image.pushNet({
      interpolation: Interp.LINEAR,
      apertureState: penOn ? ApertureState.ON : ApertureState.OFF,
      aperture: 0,
      startX: this.curX,
      startY: this.curY,
      stopX: x2,
      stopY: y2,
    });
    if (penOn) this.image.expandBBox(x2, y2);
    this.curX = x2;
    this.curY = y2;
  }

  addPolygonLine(x, y) {
    if (this.finished) throw new Error("polygon already ended");
    if (!this.hasPoint) {
      this.ensureStart(x, y);
      return;
    }
    this._appendLineInch(this.image.convertX(x), this.image.convertY(y), true);
  }

  addPolygonArc(cx, cy, x, y, clockwise) {
    this.readyForEdge("addPolygonArc");
    const CX = this.image.convertX(cx);
    const CY = this.image.convertY(cy);
    const X2 = this.image.convertX(x);
    const Y2 = this.image.convertY(y);
    const cw = !!clockwise;
    const x1 = this.curX;
    const y1 = this.curY;
    const r = Math.hypot(x1 - CX, y1 - CY);
    if (!(r > 1e-12)) {
      this._appendLineInch(X2, Y2, true);
      return;
    }
    const RAD2DEG = 180 / Math.PI;
    const a0 = Math.atan2(y1 - CY, x1 - CX) * RAD2DEG;
    const a1 = Math.atan2(Y2 - CY, X2 - CX) * RAD2DEG;
    let angleDiff = a1 - a0;
    if (cw) {
      while (angleDiff > 0) angleDiff -= 360;
      if (angleDiff === 0) angleDiff = -360;
    } else {
      while (angleDiff < 0) angleDiff += 360;
      if (angleDiff === 0) angleDiff = 360;
    }
    // G36 区孔/外环：保持单段整圆（拆半弧曾使 012 内层挖孔失效、铜面积翻倍）。
    // 丝印描边整圆拆分只在 Image.addArc（splitFullCircles）路径。
    this.image.pushNet({
      interpolation: cw ? Interp.CW : Interp.CCW,
      apertureState: ApertureState.ON,
      aperture: 0,
      startX: x1,
      startY: y1,
      stopX: X2,
      stopY: Y2,
      cirseg: {
        cpX: CX,
        cpY: CY,
        width: r,
        height: r,
        angle1: a0,
        angle2: a1,
      },
    });
    // bbox：端点 + 少量弧上采样（勿按 1° 步进，铜皮上万弧时会爆）
    this.image.expandBBox(x1, y1);
    this.image.expandBBox(X2, Y2);
    const absDiff = Math.abs(angleDiff);
    const bboxSteps = absDiff >= 180 ? 8 : absDiff >= 90 ? 4 : 2;
    for (let i = 1; i < bboxSteps; i++) {
      const a = ((a0 + (angleDiff * i) / bboxSteps) * Math.PI) / 180;
      this.image.expandBBox(CX + r * Math.cos(a), CY + r * Math.sin(a));
    }
    this.curX = X2;
    this.curY = Y2;
  }

  addPolygonBezier2(c1x, c1y, x, y) {
    this.readyForEdge("addPolygonBezier2");
    this._sampleBezier(c1x, c1y, c1x, c1y, x, y, false, 16);
  }

  addPolygonBezier3(c1x, c1y, c2x, c2y, x, y) {
    this.readyForEdge("addPolygonBezier3");
    this._sampleBezier(c1x, c1y, c2x, c2y, x, y, true, 20);
  }

  _sampleBezier(c1x, c1y, c2x, c2y, x2, y2, cubic, steps) {
    const C1X = this.image.convertX(c1x);
    const C1Y = this.image.convertY(c1y);
    const C2X = this.image.convertX(c2x);
    const C2Y = this.image.convertY(c2y);
    const X2 = this.image.convertX(x2);
    const Y2 = this.image.convertY(y2);
    const x0 = this.curX;
    const y0 = this.curY;
    const n = Math.max(4, steps);
    for (let i = 1; i <= n; i++) {
      const t = i / n;
      const u = 1 - t;
      let x;
      let y;
      if (cubic) {
        x = u * u * u * x0 + 3 * u * u * t * C1X + 3 * u * t * t * C2X + t * t * t * X2;
        y = u * u * u * y0 + 3 * u * u * t * C1Y + 3 * u * t * t * C2Y + t * t * t * Y2;
      } else {
        x = u * u * x0 + 2 * u * t * C1X + t * t * X2;
        y = u * u * y0 + 2 * u * t * C1Y + t * t * Y2;
      }
      this._appendLineInch(x, y, true);
    }
  }

  addPolygonContour(x, y) {
    if (this.finished) throw new Error("polygon already ended");
    const X = this.image.convertX(x);
    const Y = this.image.convertY(y);
    // D02 jump to new contour start
    this._appendLineInch(X, Y, false);
  }

  endPolygon() {
    if (this.finished) return;
    if (!this.hasPoint) throw new Error("empty polygon");
    this.image.pushNet({
      interpolation: Interp.PAREA_END,
      apertureState: ApertureState.OFF,
      aperture: 0,
      startX: 0,
      startY: 0,
      stopX: 0,
      stopY: 0,
    });
    this.finished = true;
  }
}

/**
 * Cadence MOIN 坐标字：先换算为 mil，再换算为 inch 和坐标字，半格取偶。
 * @param {number} mm
 * @param {number} digits FORMAT 的小数位数
 * @param {number} [origin] I/J 的原始起点，单位毫米。X/Y 以零为原点。
 * @returns {number} 落在该英寸网格上的毫米坐标
 */
function snapInchGrid(mm, digits, origin = 0) {
  const scale = 10 ** digits;
  // 毫米存储会丢失数据库整数对应的双精度值。按 1/10000 mil 还原该值。
  // 先得到两个未舍入的英寸坐标，再对坐标字取整。I/J 与 X/Y 各自只舍入一次。
  const inch = value => (Math.round(Number(value) / 0.0254 * 1e4) / 1e4) * 0.001;
  const word = (inch(mm) - inch(origin)) * scale;
  const lower = Math.floor(word);
  const rounded = word - lower === 0.5 && lower % 2 === 0 ? lower : Math.round(word);
  return rounded * 25.4 / scale;
}

module.exports = {
  snapInchGrid,
  Image,
  PolygonBuilder,
  Interp,
  ApertureState,
  Polarity,
  Aptype,
  APERTURE_MIN,
};
