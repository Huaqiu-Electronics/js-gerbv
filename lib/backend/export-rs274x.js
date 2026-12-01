"use strict";

const { Interp, ApertureState, Polarity, Aptype } = require("./image.js");

const DEC = 1e6;

/**
 * @param {number} v
 */
function coord(v) {
  const n = Math.round(v * DEC);
  const s = String(Math.abs(n)).padStart(7, "0");
  return (n < 0 ? "-" : "") + s;
}

/**
 * @param {import('./image.js').Image} image
 * @returns {Buffer}
 */
function exportRs274x(image) {
  const metric = image.unit !== "inch";
  const lines = [];
  lines.push("G04 This is an RS-274x file exported by *");
  lines.push("G04 @huaqiu/js-gerbv (pure JS) *");
  lines.push("G04 --End of header info--*");
  lines.push(metric ? "%MOMM*%" : "%MOIN*%");
  lines.push("%FSLAX36Y36*%");
  lines.push("%IPPOS*%");
  if (image.name) lines.push(`%IN${image.name}*%`);

  lines.push("G04 --Define apertures--*");
  // 默认 mm + 6 位小数：2.0 可精确写出；旧 inch 4 位曾把 2.0mm
  // 量化成 0.0787→1.99898，500DPI 对比出现约 1px 橙边。
  const apt = (v) => Number(v).toFixed(6);
  const sorted = [...image.apertures.entries()].sort((a, b) => a[0] - b[0]);
  const needRoundRect = sorted.some(([, ap]) => ap.type === Aptype.ROUNDRECT);
  if (needRoundRect) {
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
  for (const [idx, ap] of sorted) {
    if (ap.type === Aptype.CIRCLE) {
      lines.push(`%ADD${idx}C,${apt(ap.params[0])}*%`);
    } else if (ap.type === Aptype.RECTANGLE) {
      lines.push(`%ADD${idx}R,${apt(ap.params[0])}X${apt(ap.params[1])}*%`);
    } else if (ap.type === Aptype.OBROUND) {
      lines.push(`%ADD${idx}O,${apt(ap.params[0])}X${apt(ap.params[1])}*%`);
    } else if (ap.type === Aptype.ROUNDRECT) {
      const w = ap.params[0];
      const h = ap.params[1];
      const r = Math.max(0, Math.min(ap.params[2], Math.min(w, h) / 2));
      const hx = w / 2 - r;
      const hy = h / 2 - r;
      // 角序与 KiCad 常见写法一致（左下→右下→右上→左上）
      lines.push(
        `%ADD${idx}RoundRect,${apt(r)}X${apt(-hx)}X${apt(-hy)}X${apt(hx)}X${apt(-hy)}X${apt(hx)}X${apt(hy)}X${apt(-hx)}X${apt(hy)}X0*%`
      );
    }
  }

  lines.push("G04 --Start main section--*");
  let currentAperture = 0;
  let oldPolarity = Polarity.DARK;
  let insidePolygon = false;

  // Skip first dummy net (index 0), matching gerbv export
  for (let i = 1; i < image.nets.length; i++) {
    const net = image.nets[i];

    if (net.interpolation === Interp.RAW_CHUNK) {
      const trimmed = String(net.rawChunk || "").replace(/\n+$/, "");
      if (trimmed) lines.push(trimmed);
      // 片段自带 %LPD%/%LPC*%；随后 nets 按 DARK 续写
      oldPolarity = Polarity.DARK;
      insidePolygon = false;
      continue;
    }

    if (net.polarity !== oldPolarity) {
      if (net.polarity === Polarity.CLEAR) lines.push("%LPC*%");
      else lines.push("%LPD*%");
      oldPolarity = net.polarity;
    }

    if (
      net.aperture !== currentAperture &&
      net.aperture > 0 &&
      image.apertures.has(net.aperture)
    ) {
      lines.push(`G54D${String(net.aperture).padStart(2, "0")}*`);
      currentAperture = net.aperture;
    }

    if (net.interpolation === Interp.PAREA_START) {
      lines.push("G36*");
      insidePolygon = true;
      continue;
    }
    if (net.interpolation === Interp.PAREA_END) {
      lines.push("G37*");
      insidePolygon = false;
      continue;
    }

    if (net.interpolation === Interp.CW || net.interpolation === Interp.CCW) {
      if (!insidePolygon && net.apertureState === ApertureState.ON) {
        lines.push(`G01X${coord(net.startX)}Y${coord(net.startY)}D02*`);
      }
      const centerX = Math.round((net.cirseg.cpX - net.startX) * DEC);
      const centerY = Math.round((net.cirseg.cpY - net.startY) * DEC);
      const endX = coord(net.stopX);
      const endY = coord(net.stopY);
      lines.push("G75*");
      const g = net.interpolation === Interp.CW ? "G02" : "G03";
      let body;
      if (net.apertureState === ApertureState.ON) {
        const iAbs = String(Math.abs(centerX)).padStart(7, "0");
        const jAbs = String(Math.abs(centerY)).padStart(7, "0");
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
      continue;
    }

    // linear
    if (!insidePolygon && net.apertureState === ApertureState.ON) {
      lines.push(`G01X${coord(net.startX)}Y${coord(net.startY)}D02*`);
    }
    let line = `G01X${coord(net.stopX)}Y${coord(net.stopY)}`;
    if (net.apertureState === ApertureState.OFF) line += "D02*";
    else if (net.apertureState === ApertureState.ON) line += "D01*";
    else line += "D03*";
    lines.push(line);
  }

  // raw 片段已按调用顺序插入 nets（Interp.RAW_CHUNK）；勿再挂到文件尾，
  // 否则 %LPC*% 会清掉先画的走线/焊盘。

  lines.push("M02*");
  return Buffer.from(lines.join("\n") + "\n", "utf8");
}

module.exports = { exportRs274x };
