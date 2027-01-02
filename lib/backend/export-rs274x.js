"use strict";

const { Interp, ApertureState, Polarity, Aptype, snapInchGrid } = require("./image.js");
const { isMinorArc } = require("./region-gerber.js");

const DEC = 1e6;

/**
 * Cadence MOIN 6 位 ↔ mm。Allegro 金标与比较器 format5 按此量化对齐；
 * 否则 G36 顶点差 1e-5 mm 会在 2540DPI 多 1px 边条。
 * @param {number} mm
 */
function quantizeMmViaInch6(mm) {
  const inch = Number((Number(mm) / 25.4).toFixed(6));
  return inch * 25.4;
}

/**
 * Round-trip an absolute coordinate through a leading-zero-suppressed
 * MOIN word. FS encodes one scaled integer. Splitting the digits and adding
 * the two parts introduces a second rounding at metric half steps.
 * ADD parameters are decimal literals and do not use the FS word format.
 */
function filmCoordMm(mm) {
  const word = Math.round(Math.abs(mm) * DEC / 25.4);
  const inches = word / DEC;
  return Number((Math.sign(mm) * inches * 25.4).toFixed(5));
}

/**
 * @param {number} v
 * @param {{ quantizeInch?: boolean, minDigits?: number }} [opts]
 * KiCad 金标用双精度×1e6；勿套 Math.fround（会把焊盘/笔画整体偏 1–2nm，
 * 091/008 等 Paste/Mask/Cu 在 2540DPI 上成片失败）。Altium float32 对齐另开路径。
 *
 * quantizeInch：先按 Cadence MOIN 6 位还原 mm，再落到比较器 format5（5 位）栅格，
 * 避免 4.533875 vs 4.5338746 在 toFixed(5) 分到两侧 → 2540DPI 差 1px。
 */
function coord(v, opts) {
  let x = Number(v);
  if (opts && opts.quantizeInch) {
    x = filmCoordMm(x);
  }
  const n = Math.round(x * DEC);
  const minDigits = (opts && opts.minDigits) || 7;
  const s = String(Math.abs(n)).padStart(minDigits, "0");
  return (n < 0 ? "-" : "") + s;
}

/**
 * FS 整数位：按图中最大 |坐标| 升位。硬编码 X36 时 |x|≥1000mm（常见 Altium
 * 绝对 ORIGIN 坐标）会被比较器按「前 3 位整数 + 余下当小数」误读
 * （X1023877780 → 105.87778），AD008 铜差上千 mm²。
 * @param {import('./image.js').Image} image
 * @param {boolean} inchQ
 */
function fsIntegerDigits(image, inchQ) {
  let maxAbs = 0;
  const consider = (v) => {
    let x = Number(v);
    if (!Number.isFinite(x)) return;
    if (inchQ) x = filmCoordMm(x);
    const a = Math.abs(x);
    if (a > maxAbs) maxAbs = a;
  };
  for (let i = 1; i < image.nets.length; i++) {
    const net = image.nets[i];
    if (!net || net.interpolation === Interp.RAW_CHUNK) continue;
    consider(net.startX);
    consider(net.startY);
    consider(net.stopX);
    consider(net.stopY);
    if (net.cirseg) {
      consider(net.cirseg.cpX);
      consider(net.cirseg.cpY);
    }
  }
  for (const pts of image.freePolyMacros.values()) {
    for (const p of pts || []) {
      consider(p.x);
      consider(p.y);
    }
  }
  // G36 走 RAW_CHUNK，nets 只有落笔位；region-gerber 已 expandBBox。
  // 漏扫时纯区域层（如 min_width 阻焊）会停在 X36，|coord|≥1000 被比较器截位。
  consider(image.minX);
  consider(image.minY);
  consider(image.maxX);
  consider(image.maxY);
  // 量化后若坐标越过十进制边界，FS 的整数位数必须容纳实际输出字。
  if (image.plotGrid) {
    for (const x of [image.minX, image.maxX]) consider(image.plotGrid.x(x));
    for (const y of [image.minY, image.maxY]) consider(image.plotGrid.y(y));
  }
  // 3..6；maxAbs≥10^d 则需要 d+1 位整数（Ucamco FS）。
  let d = 3;
  while (d < 6 && maxAbs >= 10 ** d - 1e-12) d++;
  return d;
}

/**
 * 长圆热槽的正式轮廓以 nm 保存半跨距、两个半径和半辐宽。
 * 1 AU = 127/50 nm，大于 1 nm，所以每个半尺寸至多有一个整数 AU 原像。
 * 只有四个值都能逐项正向还原时才使用 AU。其他尺寸保留通用毫米路径。
 */
function slotHalfSizesAu(w, h, air, width) {
  const dbu = [w, h, air, width].map(v => Math.round(v * DEC));
  if (![w, h, air, width].every((v, i) => v === dbu[i] / DEC)) return;
  const outer = Math.min(dbu[0], dbu[1]) / 2;
  const sizes = [Math.abs(dbu[0] - dbu[1]) / 2, outer, outer - dbu[2], dbu[3] / 2];
  const au = sizes.map(n => Math.round(n * 50 / 127));
  if (!au.every((n, i) => n > 0 && Math.floor((n * 127 + 25) / 50) === sizes[i])) return;
  // 网格不能使端圆重合、内外径相同或辐条消失。
  const [half, ro, ri, spoke] = au;
  if (!slotTicks(half) || !slotTicks(ri) || !slotTicks(spoke) ||
      slotTicks(2 * ro) <= slotTicks(2 * ri)) return;
  return { half, ro, ri, spoke };
}

// 先在旋转后的局部坐标上取整 AU，再按有理数换算 X45。负半格远离零。
function slotTicks(au) {
  return Math.sign(au) * Math.floor((Math.round(Math.abs(au)) * 127 + 250) / 500);
}

/**
 * @param {import('./image.js').Image} image
 * @returns {Buffer}
 */
function exportRs274x(image) {
  const metric = image.unit !== "inch";
  // Gerber 导出参数 image.inchApertureQuantize（仅 Allegro 套）：光圈+坐标
  // 经 inch 6 位量化。KiCad/Altium 保持精确 mm。
  const inchQ = !!(metric && image.inchApertureQuantize);
  const intDigits = fsIntegerDigits(image, inchQ);
  const minCoordDigits = intDigits + 6;
  const lines = [];
  lines.push("G04 This is an RS-274x file exported by *");
  lines.push("G04 @huaqiu/js-gerbv (pure JS) *");
  lines.push("G04 --End of header info--*");
  lines.push(metric ? "%MOMM*%" : "%MOIN*%");
  lines.push(`%FSLAX${intDigits}6Y${intDigits}6*%`);
  lines.push("%IPPOS*%");
  if (image.name) lines.push(`%IN${image.name}*%`);

  lines.push("G04 --Define apertures--*");
  // 默认 mm + 6 位小数：2.0 可精确写出；旧 inch 4 位曾把 2.0mm
  // 量化成 0.0787→1.99898，500DPI 对比出现约 1px 橙边。
  // inchQ：光圈线性尺寸按 Cadence MOIN 6 位量化再写回 mm；结果用 7 位写出，
  // 避免 0.1999996 再 toFixed(6) 四舍五入回 0.200000。
  const plot = image.plotGrid;
  // 光圈长度与坐标用同一步长，旋转角和边数均为无量纲数值。
  const rotation = v => plot ? Number(v).toFixed(6) : apt(v);
  const apt = (v) => {
    if (plot) return plot.length(v).toFixed(6);
    const n = Number(v);
    if (inchQ) return quantizeMmViaInch6(n).toFixed(7);
    return n.toFixed(6);
  };
  // I/J 是相对起点的偏移。圆弧端点须和圆心使用同一英寸网格，
  // 提前将端点舍入到五位毫米会平移圆心。相邻直线复用相同的端点。
  // 按轴保持同一坐标字的精度。否则垂直线只有一端接圆弧时，
  // 两端的 X 会分别舍入到六位和五位，原本的直线会倾斜。
  const arcX = new Set(), arcY = new Set();
  const grid = inchQ && image.inchCoordDigits && image.inchCoordDigits < 6
    ? v => snapInchGrid(v, image.inchCoordDigits) : v => v;
  const inchWord = v => Math.round(Math.abs(grid(v)) * DEC / 25.4) * Math.sign(grid(v));
  if (inchQ) {
    const remember = (x, y) => {
      arcX.add(inchWord(x));
      arcY.add(inchWord(y));
    };
    for (const net of image.nets) {
      if (net && (net.interpolation === Interp.CW || net.interpolation === Interp.CCW)) {
        remember(net.startX, net.startY);
        remember(net.stopX, net.stopY);
      }
    }
  }
  const axis = (raw, words) => {
    const v = grid(raw);
    const arc = inchQ && words.has(inchWord(v));
    return coord(arc ? quantizeMmViaInch6(v) : v,
      { quantizeInch: inchQ && !arc, minDigits: minCoordDigits });
  };
  const XY = (x, y) => plot
    ? [axis(plot.x(x), arcX), axis(plot.y(y), arcY)]
    : [axis(x, arcX), axis(y, arcY)];
  const sorted = [...image.apertures.entries()].sort((a, b) => a[0] - b[0]);
  const freePolyIds = new Set();
  for (const [, ap] of sorted) {
    if (ap.type === Aptype.FREEPOLY) freePolyIds.add(ap.params[0] | 0);
  }
  for (const id of [...freePolyIds].sort((a, b) => a - b)) {
    const pts = image.freePolyMacros.get(id);
    if (!pts?.length) continue;
    // 保持导入侧点序/绕向。强制 CCW 曾让 028 HSOF 与 KiCad CW FreePoly
    // 在比较器上差 ~0.18 mm²（顶点几乎重合）；KiCad 金标为 CW。
    let ring = pts.map((p) => ({ x: p.x, y: p.y }));
    if (
      ring.length >= 2 &&
      Math.hypot(
        ring[0].x - ring[ring.length - 1].x,
        ring[0].y - ring[ring.length - 1].y,
      ) <= 1e-9
    ) {
      ring = ring.slice(0, -1);
    }
    let area2 = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      area2 += a.x * b.y - b.x * a.y;
    }
    // KiCad AM FreePoly 为 CW（shoelace<0）；与金标绕向对齐。
    if (area2 > 0) ring.reverse();
    const a0 = ring[0];
    ring.push({ x: a0.x, y: a0.y });
    // KiCad APER_MACRO_FREEPOLY::Format：FlashPadCustom 已闭合，N=闭合点数，
    // 再绕回首点多写一对。0198/0970 LPS4018 金标 N=11 且末点重复。
    const kicadFreePoly = image.freePolySnapMm > 0;
    if (kicadFreePoly) ring.push({ x: a0.x, y: a0.y });
    const body = [
      `4,1,${ring.length - 1}`,
      ...ring.flatMap((p) => [apt(p.x), apt(p.y)]),
      "$1*",
    ].join(",");
    lines.push(`%AMFreePoly${id}*`);
    lines.push(body);
    lines.push("%");
  }

  const needKicadRoundRect = sorted.some(
    ([, ap]) => ap.type === Aptype.ROUNDRECT && !(ap.params[6] | 0)
  );
  if (needKicadRoundRect) {
    // 与 KiCad AMRoundRect 同构：圆角半径 + 四角圆心
    lines.push("%AMRoundRect*");
    lines.push("0 Rectangle with rounded corners*");
    lines.push("0 $1 Rounding radius*");
    lines.push("0 $2 $3 $4 $5 $6 $7 $8 $9 X,Y pos of 4 corners*");
    lines.push("4,1,4,$2,$3,$4,$5,$6,$7,$8,$9,$2,$3,0*");
    lines.push("1,1,$1+$1,$2,$3*");
    lines.push("1,1,$1+$1,$4,$5*");
    lines.push("1,1,$1+$1,$6,$7*");
    lines.push("1,1,$1+$1,$8,$9*");
    lines.push("20,1,$1+$1,$2,$3,$4,$5,0*");
    lines.push("20,1,$1+$1,$4,$5,$6,$7,0*");
    lines.push("20,1,$1+$1,$6,$7,$8,$9,0*");
    lines.push("20,1,$1+$1,$8,$9,$2,$3,0*");
    lines.push("%");
  }
  // KiCad 共享 AMRotRect；Altium ROTATEDRECTD 每孔径独立 AM，不写此模板。
  const needRotRect = sorted.some(
    ([, ap]) => ap.type === Aptype.ROTRECT && !(ap.params[3] | 0),
  );
  if (needRotRect) {
    // 与 KiCad AMRotRect 同构：primitive 21 Center Line（矩形）+ 旋转
    lines.push("%AMRotRect*");
    lines.push("0 Rectangle, with rotation*");
    lines.push("0 The origin of the aperture is its center*");
    lines.push("0 $1 length*");
    lines.push("0 $2 width*");
    lines.push("0 $3 Rotation angle, in degrees counterclockwise*");
    lines.push("0 Add horizontal line*");
    lines.push("21,1,$1,$2,0,0,$3*");
    lines.push("%");
  }
  // KiCad 共享 AMHorizOval；Altium OVALD 每孔径独立 AM，不写此模板。
  const needHorizOval = sorted.some(
    ([, ap]) => ap.type === Aptype.HORIZOVAL && !(ap.params[5] | 0),
  );
  if (needHorizOval) {
    // 与 KiCad AMHorizOval 同构：primitive 20 中线 + 两端圆。旋转烤进端点。
    lines.push("%AMHorizOval*");
    lines.push("0 Thick line with rounded ends*");
    lines.push("0 $1 width*");
    lines.push("0 $2 $3 position (X,Y) of the first rounded end (center of the circle)*");
    lines.push("0 $4 $5 position (X,Y) of the second rounded end (center of the circle)*");
    lines.push("0 Add line between two ends*");
    lines.push("20,1,$1,$2,$3,$4,$5,0*");
    lines.push("0 Add two circle primitives to create the rounded ends*");
    lines.push("1,1,$1,$2,$3*");
    lines.push("1,1,$1,$4,$5*");
    lines.push("%");
  }
  for (const [idx, ap] of sorted) {
    if (ap.type === Aptype.CIRCLE) {
      lines.push(`%ADD${idx}C,${apt(ap.params[0])}*%`);
    } else if (ap.type === Aptype.RECTANGLE) {
      lines.push(`%ADD${idx}R,${apt(ap.params[0])}X${apt(ap.params[1])}*%`);
    } else if (ap.type === Aptype.ANNULUS) {
      const [outer, inner] = ap.params.map(apt);
      if (!(Number(outer) > Number(inner) && Number(inner) > 0))
        throw new RangeError("Annulus collapses on the aperture grid");
      // Exposure zero subtracts only from this aperture. An LPC flash would erase prior copper.
      const name = "Annulus" + idx;
      lines.push(`%AM${name}*`, `1,1,${outer},0,0*`, `1,0,${inner},0,0*`, "%", `%ADD${idx}${name}*%`);
    } else if (ap.type === Aptype.REGULAR_POLYGON) {
      const [diameter, sides, angle] = ap.params;
      // 即使 ADD 长度量化为英寸，边数和旋转角也仍为原值。
      lines.push(`%ADD${idx}P,${apt(diameter)}X${sides}X${angle.toFixed(6)}*%`);
    } else if (ap.type === Aptype.OBROUND) {
      lines.push(`%ADD${idx}O,${apt(ap.params[0])}X${apt(ap.params[1])}*%`);
    } else if (ap.type === Aptype.HORIZOVAL) {
      const stroke = ap.params[0];
      const x1 = ap.params[1];
      const y1 = ap.params[2];
      const x2 = ap.params[3];
      const y2 = ap.params[4];
      const altium = (ap.params[5] | 0) === 1;
      // Cadence 的居中长圆由中间矩形和两端圆组成。矩形长度取自原始
      // 长轴，不能从分别量化过的端圆坐标反推。偏心长圆仍用矢量线。
      const centeredInch = inchQ && x1 === -x2 && y1 === -y2;
      if (altium || centeredInch) {
        const name = `OVALD${idx}`;
        const len = Math.hypot(x2 - x1, y2 - y1);
        let rot = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
        // 金标 OVALD 用 [0,360)（135.0 / 225.0）；负角与 +360 同轴。
        rot = ((rot % 360) + 360) % 360;
        if (Math.abs(rot) < 1e-9 || Math.abs(rot - 360) < 1e-9) rot = 0;
        lines.push(`%AM${name}*`);
        // 角度是度数，不能套用英寸长度量化。中心矩形以半周为周期。
        const angle = centeredInch ? (rot % 180).toFixed(7) : rotation(rot);
        lines.push(`21,1,${apt(len)},${apt(stroke)},0.00000,0.00000,${angle}*`);
        lines.push(`1,1,${apt(stroke)},${apt(x1)},${apt(y1)}*`);
        lines.push(`1,1,${apt(stroke)},${apt(x2)},${apt(y2)}*`);
        lines.push("%");
        lines.push(`%ADD${idx}${name}*%`);
      } else {
        lines.push(
          `%ADD${idx}HorizOval,${apt(stroke)}X${apt(x1)}X${apt(y1)}X${apt(x2)}X${apt(y2)}X0*%`
        );
      }
    } else if (ap.type === Aptype.ROUNDRECT) {
      const w = ap.params[0];
      const h = ap.params[1];
      const r = Math.max(0, Math.min(ap.params[2], Math.min(w, h) / 2));
      const rot = ap.params[5] || 0;
      const altium = (ap.params[6] | 0) === 1;
      if (altium) {
        // Altium 金标：每孔径独立 AM，primitive 21 十字矩形 + 1 圆角（AD003）。
        const name = `ROUNDEDRECTD${idx}`;
        const hx = w / 2 - r;
        const hy = h / 2 - r;
        const rad = (rot * Math.PI) / 180;
        const c0 = Math.cos(rad);
        const s0 = Math.sin(rad);
        const rotPt = (x, y) => [x * c0 - y * s0, x * s0 + y * c0];
        // 0° 角序与金标一致：右下→左下→左上→右上
        let corners = [
          [hx, -hy],
          [-hx, -hy],
          [-hx, hy],
          [hx, hy],
        ];
        if (Math.abs(rot) > 1e-9) {
          corners = corners.map(([x, y]) => rotPt(x, y));
        }
        lines.push(`%AM${name}*`);
        lines.push(`21,1,${apt(w)},${apt(Math.max(0, h - 2 * r))},0,0,${rotation(rot)}*`);
        lines.push(`21,1,${apt(Math.max(0, w - 2 * r))},${apt(h)},0,0,${rotation(rot)}*`);
        for (const [cx, cy] of corners) {
          lines.push(`1,1,${apt(2 * r)},${apt(cx)},${apt(cy)}*`);
        }
        lines.push("%");
        lines.push(`%ADD${idx}${name}*%`);
      } else {
        // KiCad 对 obround（r≈min/2）用 ±1e-5 代替 0，避免角点退化成线。
        const EPS = 1e-5;
        let hx = w / 2 - r;
        let hy = h / 2 - r;
        if (Math.abs(hx) < EPS) hx = EPS;
        if (Math.abs(hy) < EPS) hy = EPS;
        // params[3]=kicadMask：阻焊开窗用 Pcbnew 恒序 LB→RB→RT→LT（024 Mask 角碎边）。
        // 锡膏/铜仍走横竖分序——改成恒序会让 011 F Paste 从 PASS 回退到 ~0.55。
        const kicadMask = (ap.params[3] | 0) === 1;
        let corners = kicadMask
          ? [
              [-hx, -hy],
              [hx, -hy],
              [hx, hy],
              [-hx, hy],
            ]
          : h > w + 1e-12
            ? [
                [hx, -hy],
                [hx, hy],
                [-hx, hy],
                [-hx, -hy],
              ]
            : [
                [hx, hy],
                [-hx, hy],
                [-hx, -hy],
                [hx, -hy],
              ];
        if (Math.abs(rot) > 1e-9) {
          const rad = (rot * Math.PI) / 180;
          const c0 = Math.cos(rad);
          const s0 = Math.sin(rad);
          corners = corners.map(([x, y]) => [x * c0 - y * s0, x * s0 + y * c0]);
        }
        const c = corners.flat();
        lines.push(
          `%ADD${idx}RoundRect,${apt(r)}X${apt(c[0])}X${apt(c[1])}X${apt(c[2])}X${apt(c[3])}X${apt(c[4])}X${apt(c[5])}X${apt(c[6])}X${apt(c[7])}X0*%`
        );
      }
    } else if (ap.type === Aptype.ROTRECT) {
      const w = ap.params[0];
      const h = ap.params[1];
      const rot = ap.params[2] || 0;
      const altium = (ap.params[3] | 0) === 1;
      if (altium && w === h) {
        // Altium 的旋转正方形使用四边形光圈。只量化一次外接圆直径，
        // 避免逐个取整宏顶点后边长和角度随旋转发生变化。
        const angle = ((rot + 45) % 90 + 90) % 90;
        lines.push(`%ADD${idx}P,${apt(w * Math.SQRT2)}X4X${angle.toFixed(6)}*%`);
      } else if (altium) {
        // Altium 金标：每孔径独立 AM，primitive 4 Outline（角点预旋转；AD046）。
        const name = `ROTATEDRECTD${idx}`;
        const hx = w / 2;
        const hy = h / 2;
        const rad = (rot * Math.PI) / 180;
        const c0 = Math.cos(rad);
        const s0 = Math.sin(rad);
        const rotPt = (x, y) => [x * c0 - y * s0, x * s0 + y * c0];
        // 与 ROUNDEDRECT 同角序：右下→左下→左上→右上
        let corners = [
          [hx, -hy],
          [-hx, -hy],
          [-hx, hy],
          [hx, hy],
        ];
        if (Math.abs(rot) > 1e-9) {
          corners = corners.map(([x, y]) => rotPt(x, y));
        }
        lines.push(`%AM${name}*`);
        const coords = corners.flatMap(([x, y]) => [apt(x), apt(y)]);
        coords.push(apt(corners[0][0]), apt(corners[0][1]));
        lines.push(`4,1,4,${coords.join(",")},0*`);
        lines.push("%");
        lines.push(`%ADD${idx}${name}*%`);
      } else {
        lines.push(
          `%ADD${idx}RotRect,${apt(w)}X${apt(h)}X${rotation(rot)}*%`
        );
      }
    } else if (ap.type === Aptype.MULTIPOLY) {
      // Each primitive closes itself. The angle is in degrees, never inch-quantized.
      const name = "MultiPoly" + idx;
      const angle = ap.params[0].toFixed(7);
      lines.push(`%AM${name}*`);
      for (const ring of ap.rings) {
        const coords = ring.flatMap(p => [apt(p.x), apt(p.y)]);
        coords.push(coords[0], coords[1]);
        lines.push(`4,1,${ring.length},${coords.join(",")},${angle}*`);
      }
      lines.push("%", `%ADD${idx}${name}*%`);
    } else if (ap.type === Aptype.DRILL_SYMBOL) {
      const name = `Drill${idx}`;
      const width = apt(ap.params[1]);
      lines.push(`%AM${name}*`);
      for (const path of ap.paths) {
        let prev;
        for (const [x, y] of path) {
          const p = `${apt(x)},${apt(y)}`;
          if (prev) lines.push(`20,1,${width},${prev},${p},0*`);
          lines.push(`1,1,${width},${p}*`);
          prev = p;
        }
      }
      lines.push("%", `%ADD${idx}${name}*%`);
    } else if (ap.type === Aptype.FREEPOLY) {
      const macroId = ap.params[0] | 0;
      const rot = ap.params[1];
      lines.push(`%ADD${idx}FreePoly${macroId},${rotation(rot)}*%`);
    } else if (ap.type === Aptype.THERMAL) {
      // Altium 金标：%AMTHDn* + primitive 7（中心 0,0；AD009/013/074 InP）。
      const od = ap.params[0];
      const id = ap.params[1];
      const gap = ap.params[2];
      let rot = ap.params[3] || 0;
      rot = ((rot % 360) + 360) % 360;
      if (Math.abs(rot) < 1e-9 || Math.abs(rot - 360) < 1e-9) rot = 0;
      const name = `THD${idx}`;
      lines.push(`%AM${name}*`);
      lines.push(
        `7,0,0,${apt(od)},${apt(id)},${apt(gap)},${rotation(rot)}*`,
      );
      lines.push("%");
      lines.push(`%ADD${idx}${name}*%`);
    } else if (ap.type === Aptype.THERMAL_OVAL) {
      // Altium 金标 %AMTHOVALDn*：外/内 stadium（21+端圆）+ 4 条 45° gap Outline。
      // 金标构造（AD013/019/022/074）：gap 矩形 = (So/2)×conductor，边沿世界对角；
      // 自 stadium 两端各沿 ±45°（相对长轴）外伸 So/2。
      const hubW = ap.params[0];
      const hubH = ap.params[1];
      const air = ap.params[2];
      const cond = ap.params[3];
      let rot = ap.params[4] || 0;
      rot = ((rot % 360) + 360) % 360;
      if (Math.abs(rot) < 1e-9 || Math.abs(rot - 360) < 1e-9) rot = 0;
      // hubW/H = 铜盘外接（金标 So）；Si = So − 2×RELIEFAIRGAP（AD013 THOVALD46 1.6002→1.2446）。
      // 端圆、矩形和四个辐条共享局部单位。角度和闪光中心不参与长度换算。
      const slot = metric && !inchQ && !plot && slotHalfSizesAu(hubW, hubH, air, cond);
      const length = slot ? v => (slotTicks(v) / 1e5).toFixed(5) : apt;
      const strokeOut = slot ? 2 * slot.ro : Math.min(hubW, hubH);
      const len = slot ? 2 * slot.half : Math.abs(hubW - hubH);
      const strokeIn = slot ? 2 * slot.ri : strokeOut - 2 * air;
      if (!(strokeIn > 0)) continue;
      const half = 0.5 * len;
      const rad = (rot * Math.PI) / 180;
      const c0 = Math.cos(rad);
      const s0 = Math.sin(rad);
      const e1x = half * c0;
      const e1y = half * s0;
      const e2x = -half * c0;
      const e2y = -half * s0;
      // 局部长轴沿 +X 的 45° UV 框，再旋到 rot。
      const inv = Math.SQRT1_2;
      const hU = half * inv;
      const ext = 0.5 * strokeOut; // So/2
      const ch = slot ? slot.spoke : 0.5 * cond;
      const s2 = Math.SQRT2;
      const gapRanges = [
        // +X 端 → +u (45°)
        { u0: hU, u1: hU + ext, v0: hU - ch, v1: hU + ch },
        // +X 端 → +v (-45°)
        { u0: hU - ch, u1: hU + ch, v0: hU, v1: hU + ext },
        // -X 端 → -u
        { u0: -hU - ext, u1: -hU, v0: -hU - ch, v1: -hU + ch },
        // -X 端 → -v
        { u0: -hU - ch, u1: -hU + ch, v0: -hU - ext, v1: -hU },
      ];
      const gapPolys = gapRanges.map(({ u0, u1, v0, v1 }) => {
        const corners = [
          [u0, v0],
          [u1, v0],
          [u1, v1],
          [u0, v1],
        ];
        return corners.map(([u, v]) => {
          // UV → 局部 XY（长轴 +X）：x=(u+v)/√2, y=(u-v)/√2
          const lx = (u + v) / s2;
          const ly = (u - v) / s2;
          // 再按 rot 旋到宏坐标
          return [lx * c0 - ly * s0, lx * s0 + ly * c0];
        });
      });
      const name = `THOVALD${idx}`;
      lines.push(`%AM${name}*`);
      lines.push(
        `21,1,${length(len)},${length(strokeOut)},0,0,${rotation(rot)}*`,
      );
      lines.push(`1,1,${length(strokeOut)},${length(e1x)},${length(e1y)}*`);
      lines.push(`1,1,${length(strokeOut)},${length(e2x)},${length(e2y)}*`);
      lines.push(
        `21,0,${length(len)},${length(strokeIn)},0,0,${rotation(rot)}*`,
      );
      lines.push(`1,0,${length(strokeIn)},${length(e1x)},${length(e1y)}*`);
      lines.push(`1,0,${length(strokeIn)},${length(e2x)},${length(e2y)}*`);
      for (const pts of gapPolys) {
        const flat = [];
        for (const [x, y] of pts) {
          flat.push(length(x), length(y));
        }
        flat.push(length(pts[0][0]), length(pts[0][1]));
        lines.push(`4,0,4,${flat.join(",")},0*`);
      }
      lines.push("%");
      lines.push(`%ADD${idx}${name}*%`);
    }
  }

  lines.push("G04 --Start main section--*");
  let currentAperture = 0;
  let oldPolarity = Polarity.DARK;
  let insidePolygon = false;
  // 连续描边：同孔径且起点=上一段终点时跳过 D02（对齐 KiCad 多段 D01）。
  let penX = null;
  let penY = null;
  let penOn = false;

  // Skip first dummy net (index 0), matching gerbv export
  for (let i = 1; i < image.nets.length; i++) {
    const net = image.nets[i];

    if (net.interpolation === Interp.RAW_CHUNK) {
      const trimmed = String(net.rawChunk || "").replace(/\n+$/, "");
      if (trimmed) lines.push(trimmed);
      // 片段自带 %LPD%/%LPC*%；随后 nets 按 DARK 续写
      oldPolarity = Polarity.DARK;
      insidePolygon = false;
      penOn = false;
      continue;
    }

    if (net.polarity !== oldPolarity) {
      if (net.polarity === Polarity.CLEAR) lines.push("%LPC*%");
      else lines.push("%LPD*%");
      oldPolarity = net.polarity;
      penOn = false; // 极性切换后须重新定位
    }

    if (
      net.aperture !== currentAperture &&
      net.aperture > 0 &&
      image.apertures.has(net.aperture)
    ) {
      lines.push(`G54D${String(net.aperture).padStart(2, "0")}*`);
      currentAperture = net.aperture;
      penOn = false; // 换孔径后勿沿用旧笔位
    }

    if (net.interpolation === Interp.PAREA_START) {
      lines.push("G36*");
      insidePolygon = true;
      penOn = false;
      continue;
    }
    if (net.interpolation === Interp.PAREA_END) {
      lines.push("G37*");
      insidePolygon = false;
      penOn = false;
      continue;
    }

    if (net.interpolation === Interp.CW || net.interpolation === Interp.CCW) {
      const [endX, endY] = XY(net.stopX, net.stopY);
      if (net.apertureState === ApertureState.ON) {
        const [startX, startY] = XY(net.startX, net.startY);
        // 在发出抬笔或 G75 之前检查最终坐标字，原始扫向区分短弧和大弧。
        if (inchQ && startX === endX && startY === endY &&
            isMinorArc(net.startX, net.startY, net.stopX, net.stopY,
              net.cirseg.cpX, net.cirseg.cpY, net.interpolation === Interp.CW)) continue;
        const same = penOn && penX === startX && penY === startY;
        if (!insidePolygon && !same) {
          lines.push(`G01X${startX}Y${startY}D02*`);
        }
      }
      const sx = inchQ ? quantizeMmViaInch6(grid(net.startX)) : Number(net.startX);
      const sy = inchQ ? quantizeMmViaInch6(grid(net.startY)) : Number(net.startY);
      const cpx = inchQ ? quantizeMmViaInch6(grid(net.cirseg.cpX)) : Number(net.cirseg.cpX);
      const cpy = inchQ ? quantizeMmViaInch6(grid(net.cirseg.cpY)) : Number(net.cirseg.cpY);
      // I/J 是相对于起点的有向长度，不带图纸原点。
      const centerX = Math.round((plot ? plot.offset(cpx - sx) : cpx - sx) * DEC);
      const centerY = Math.round((plot ? plot.offset(cpy - sy) : cpy - sy) * DEC);
      lines.push("G75*");
      const g = net.interpolation === Interp.CW ? "G02" : "G03";
      let body;
      if (net.apertureState === ApertureState.ON) {
        const iAbs = String(Math.abs(centerX)).padStart(minCoordDigits, "0");
        const jAbs = String(Math.abs(centerY)).padStart(minCoordDigits, "0");
        const iStr = (centerX < 0 ? "-" : "") + iAbs;
        const jStr = (centerY < 0 ? "-" : "") + jAbs;
        body = `${g}X${endX}Y${endY}I${iStr}J${jStr}`;
      } else {
        body = `${g}X${endX}Y${endY}`;
      }
      if (net.apertureState === ApertureState.OFF) body += "D02*";
      else if (net.apertureState === ApertureState.ON) body += "D01*";
      else body += "D03*";
      lines.push(body);
      penX = endX;
      penY = endY;
      penOn = net.apertureState === ApertureState.ON;
      continue;
    }

    // linear：相连 ON 段合并为连续 D01，避免每段抬笔。
    const [stopXC, stopYC] = XY(net.stopX, net.stopY);
    if (!insidePolygon && net.apertureState === ApertureState.ON) {
      const [startXC, startYC] = XY(net.startX, net.startY);
      const same = penOn && penX === startXC && penY === startYC;
      if (!same) {
        lines.push(`G01X${startXC}Y${startYC}D02*`);
      }
    }
    let line = `G01X${stopXC}Y${stopYC}`;
    if (net.apertureState === ApertureState.OFF) line += "D02*";
    else if (net.apertureState === ApertureState.ON) line += "D01*";
    else line += "D03*";
    lines.push(line);
    penX = stopXC;
    penY = stopYC;
    penOn = net.apertureState === ApertureState.ON;
  }

  // raw 片段已按调用顺序插入 nets（Interp.RAW_CHUNK）；勿再挂到文件尾，
  // 否则 %LPC*% 会清掉先画的走线/焊盘。

  lines.push("M02*");
  return Buffer.from(lines.join("\n") + "\n", "utf8");
}

module.exports = { exportRs274x };
