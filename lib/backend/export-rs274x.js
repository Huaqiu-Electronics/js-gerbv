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
  const lines = [];
  lines.push("G04 This is an RS-274x file exported by *");
  lines.push("G04 @huaqiu/js-gerbv (pure JS) *");
  lines.push("G04 --End of header info--*");
  lines.push("%MOIN*%");
  lines.push("%FSLAX36Y36*%");
  lines.push("%IPPOS*%");
  if (image.name) lines.push(`%IN${image.name}*%`);

  lines.push("G04 --Define apertures--*");
  const sorted = [...image.apertures.entries()].sort((a, b) => a[0] - b[0]);
  for (const [idx, ap] of sorted) {
    if (ap.type === Aptype.CIRCLE) {
      lines.push(`%ADD${idx}C,${ap.params[0].toFixed(4)}*%`);
    } else if (ap.type === Aptype.RECTANGLE) {
      lines.push(
        `%ADD${idx}R,${ap.params[0].toFixed(4)}X${ap.params[1].toFixed(4)}*%`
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

  // 铜皮等预渲染片段（已含 polarity / G36）
  const extras = image.rawGerberChunks;
  if (extras && extras.length) {
    for (const chunk of extras) {
      if (!chunk) continue;
      const trimmed = String(chunk).replace(/\n+$/, "");
      if (trimmed) lines.push(trimmed);
    }
  }

  lines.push("M02*");
  return Buffer.from(lines.join("\n") + "\n", "utf8");
}

module.exports = { exportRs274x };
