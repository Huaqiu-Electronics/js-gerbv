"use strict";

// The probe supplies FreeType paths in device pixels with a leading null.
// Keep that convention and cache only the unscaled, unrotated outline.
const outlines = new WeakMap();

// Each TrueType off-curve point produces a Q command. Consecutive controls
// share an implied endpoint. Use the font flags to distinguish that point
// from an explicit vertex which happens to lie at the midpoint.
function impliedEnds(points) {
  const ends = [];
  let start = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const next = points[p.lastPointOfContour ? start : i + 1];
    if (!p.onCurve) ends.push(!!next && !next.onCurve);
    if (p.lastPointOfContour) start = i + 1;
  }
  return ends;
}

// The Altium plot path uses a cubic (start, start, control, end).
// Evaluate at sixteenths, then convert 28.4 fixed point to whole pixels.
function pixel(v) {
  return Math.round(Math.round(v * 16) / 16);
}

function altiumDeviceOutline(commands, points) {
  if (!points?.length) return commands;
  const cached = outlines.get(commands);
  if (cached) return cached;
  if (commands.some(c => c?.type === "C")) return commands;
  const implied = impliedEnds(points);
  const out = [null];
  let ax, ay, q = 0;

  // Remove duplicates and forward collinear segments within this contour.
  // A reversal at a cusp must survive, even if all three points are collinear.
  function line(x, y) {
    const b = out.at(-1);
    if (b.x === x && b.y === -y) return;
    const a = out.at(-2);
    if (a && b.type === "L") {
      const dx = b.x - a.x, dy = b.y - a.y;
      const ux = x - b.x, uy = -y - b.y;
      if (dx * uy === dy * ux && dx * ux + dy * uy > 0) out.pop();
    }
    out.push({ type: "L", x, y: -y });
  }

  // Integer parts are taken before interpolation, in the native Y-up
  // system. FreeType has already expanded the implied quadratic endpoints.
  for (let i = 1; i < commands.length; i++) {
    const c = commands[i];
    if (!c) continue;
    let x = Math.trunc(c.x), y = Math.trunc(-c.y);
    if (c.type === "M") {
      out.push({ type: "M", x, y: -y });
    } else if (c.type === "Q") {
      const cx = Math.trunc(c.x1), cy = Math.trunc(-c.y1);
      const next = commands[i + 1];
      if (implied[q++] && next?.type === "Q") {
        x = Math.trunc((cx + Math.trunc(next.x1)) / 2);
        y = Math.trunc((cy + Math.trunc(-next.y1)) / 2);
      }
      for (let k = 1; k <= 16; k++) {
        const t = k / 16;
        const w = t * t * t, v = 3 * t * t * (1 - t), u = 1 - v - w;
        line(pixel(u * ax + v * cx + w * x), pixel(u * ay + v * cy + w * y));
      }
    } else {
      line(x, y);
    }
    ax = x;
    ay = y;
  }
  outlines.set(commands, out);
  return out;
}

module.exports = { altiumDeviceOutline };
