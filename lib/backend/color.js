"use strict";

/**
 * @typedef {{ r: number, g: number, b: number, a: number }} Rgba
 */

/** @returns {Rgba} */
function rgba(r, g, b, a = 1) {
  return { r, g, b, a };
}

function hexNibble(c) {
  if (c >= "0" && c <= "9") return c.charCodeAt(0) - 48;
  const lc = c.toLowerCase();
  if (lc >= "a" && lc <= "f") return lc.charCodeAt(0) - 87;
  return -1;
}

/**
 * @param {string} sIn
 * @returns {Rgba|null}
 */
function parseHexColor(sIn) {
  let s = sIn;
  if (s.startsWith("#")) s = s.slice(1);
  const byteAt = (i) => {
    if (i + 1 >= s.length) return -1;
    const hi = hexNibble(s[i]);
    const lo = hexNibble(s[i + 1]);
    if (hi < 0 || lo < 0) return -1;
    return (hi << 4) | lo;
  };
  if (s.length === 3 || s.length === 4) {
    const r = hexNibble(s[0]);
    const g = hexNibble(s[1]);
    const b = hexNibble(s[2]);
    if (r < 0 || g < 0 || b < 0) return null;
    const out = rgba((r * 16 + r) / 255, (g * 16 + g) / 255, (b * 16 + b) / 255, 1);
    if (s.length === 4) {
      const a = hexNibble(s[3]);
      if (a < 0) return null;
      out.a = (a * 16 + a) / 255;
    }
    return out;
  }
  if (s.length === 6 || s.length === 8) {
    const r = byteAt(0);
    const g = byteAt(2);
    const b = byteAt(4);
    if (r < 0 || g < 0 || b < 0) return null;
    const out = rgba(r / 255, g / 255, b / 255, 1);
    if (s.length === 8) {
      const a = byteAt(6);
      if (a < 0) return null;
      out.a = a / 255;
    }
    return out;
  }
  return null;
}

/**
 * @param {unknown} v
 * @returns {{ ok: true, color: Rgba } | { ok: false, error: string }}
 */
function parseColor(v) {
  if (typeof v === "string") {
    const s = v.toLowerCase();
    if (s === "black") return { ok: true, color: rgba(0, 0, 0, 1) };
    if (s === "white") return { ok: true, color: rgba(1, 1, 1, 1) };
    if (s === "transparent" || s === "none") return { ok: true, color: rgba(0, 0, 0, 0) };
    const hex = parseHexColor(v);
    if (!hex) return { ok: false, error: "invalid color string (use #RRGGBB / #RRGGBBAA)" };
    return { ok: true, color: hex };
  }
  if (v && typeof v === "object") {
    const o = /** @type {Record<string, unknown>} */ (v);
    let r = typeof o.r === "number" ? o.r : 0;
    let g = typeof o.g === "number" ? o.g : 0;
    let b = typeof o.b === "number" ? o.b : 0;
    let a = typeof o.a === "number" ? o.a : 1;
    if (r > 1 || g > 1 || b > 1 || a > 1) {
      r /= 255;
      g /= 255;
      b /= 255;
      if (a > 1) a /= 255;
    }
    return { ok: true, color: rgba(r, g, b, a) };
  }
  return { ok: false, error: "color must be string or {r,g,b,a}" };
}

/**
 * @param {Rgba} a
 * @param {Rgba} b
 * @param {number} [eps]
 */
function colorNear(a, b, eps = 1e-4) {
  return (
    Math.abs(a.r - b.r) <= eps &&
    Math.abs(a.g - b.g) <= eps &&
    Math.abs(a.b - b.b) <= eps &&
    Math.abs(a.a - b.a) <= eps
  );
}

module.exports = {
  rgba,
  parseColor,
  colorNear,
};
