"use strict";

/**
 * Pure-JS backend matching the former N-API surface of gerbv_node.node.
 */

const { Image, PolygonBuilder } = require("./image.js");
const { exportRs274x } = require("./export-rs274x.js");
const { appendRegionLpc } = require("./region-gerber.js");
const { exportDrill } = require("./export-drill.js");
const { renderLayersToPng, parsePngOpts } = require("./export-png.js");
const { parseColor } = require("./color.js");

/** @type {WeakMap<object, Image>} */
const imageByHandle = new WeakMap();
/** @type {WeakMap<object, PolygonBuilder>} */
const polyByHandle = new WeakMap();

function makeHandle(tag) {
  return { __jsGerbv: tag };
}

function unwrapImage(handle) {
  const img = imageByHandle.get(handle);
  if (!img) throw new Error("invalid image");
  return img;
}

function unwrapPoly(handle) {
  const p = polyByHandle.get(handle);
  if (!p) throw new Error("invalid polygon");
  return p;
}

function createImage(opts) {
  const img = new Image(opts || {});
  const handle = makeHandle("image");
  imageByHandle.set(handle, img);
  return handle;
}

function addLine(image, x1, y1, x2, y2, width, clear) {
  unwrapImage(image).addLine(x1, y1, x2, y2, width, !!clear);
}

function addArc(image, cx, cy, x1, y1, x2, y2, width, clockwise, clear) {
  unwrapImage(image).addArc(cx, cy, x1, y1, x2, y2, width, !!clockwise, !!clear);
}

function addBezier2(image, x1, y1, c1x, c1y, x2, y2, width) {
  unwrapImage(image).addBezier2(x1, y1, c1x, c1y, x2, y2, width);
}

function addBezier3(image, x1, y1, c1x, c1y, c2x, c2y, x2, y2, width) {
  unwrapImage(image).addBezier3(x1, y1, c1x, c1y, c2x, c2y, x2, y2, width);
}

function addFlashCircle(image, x, y, diam, clear) {
  unwrapImage(image).addFlashCircle(x, y, diam, clear);
}

function addFlashRect(image, x, y, width, height, clear) {
  unwrapImage(image).addFlashRect(x, y, width, height, clear);
}

function addFlashObround(image, x, y, width, height, clear) {
  unwrapImage(image).addFlashObround(x, y, width, height, clear);
}

function addFlashHorizOval(
  image,
  cx,
  cy,
  width,
  x1,
  y1,
  x2,
  y2,
  optsOrClear,
  clear,
) {
  unwrapImage(image).addFlashHorizOval(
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
}

function addFlashRoundRect(image, x, y, width, height, radius, opts, clear) {
  unwrapImage(image).addFlashRoundRect(x, y, width, height, radius, opts, clear);
}

function addFlashRotRect(image, x, y, width, height, rotationDeg, optsOrClear, clear) {
  unwrapImage(image).addFlashRotRect(
    x,
    y,
    width,
    height,
    rotationDeg,
    optsOrClear,
    clear,
  );
}

function addFlashAnnulus(image, x, y, outer, inner, clear) {
  unwrapImage(image).addFlashAnnulus(x, y, outer, inner, clear);
}

function addFlashRegularPolygon(image, x, y, diameter, sides, rotationDeg, clear) {
  unwrapImage(image).addFlashRegularPolygon(x, y, diameter, sides, rotationDeg, clear);
}

function addFlashFreePoly(image, x, y, pts, rotationDeg, clear) {
  unwrapImage(image).addFlashFreePoly(x, y, pts, rotationDeg, clear);
}

function addFlashMultiPoly(image, x, y, rings, rotationDeg, clear) {
  unwrapImage(image).addFlashMultiPoly(x, y, rings, rotationDeg, clear);
}

function addFlashThermal(
  image,
  x,
  y,
  outerDiam,
  innerDiam,
  gapMm,
  rotationDeg,
  clear,
) {
  unwrapImage(image).addFlashThermal(
    x,
    y,
    outerDiam,
    innerDiam,
    gapMm,
    rotationDeg,
    clear,
  );
}

function addFlashThermalOval(
  image,
  x,
  y,
  hubW,
  hubH,
  airgapMm,
  conductorMm,
  rotationDeg,
  clear,
) {
  unwrapImage(image).addFlashThermalOval(
    x,
    y,
    hubW,
    hubH,
    airgapMm,
    conductorMm,
    rotationDeg,
    clear,
  );
}

function restoreDarkPolarity(image) {
  unwrapImage(image).restoreDarkPolarity();
}

function addRect(image, x, y, width, height) {
  unwrapImage(image).addRect(x, y, width, height);
}

function createPolygon(image, clear) {
  const poly = unwrapImage(image).createPolygon(!!clear);
  const handle = makeHandle("polygon");
  polyByHandle.set(handle, poly);
  return handle;
}

function addPolygonLine(polygon, x, y) {
  unwrapPoly(polygon).addPolygonLine(x, y);
}

function addPolygonArc(polygon, cx, cy, x, y, clockwise) {
  unwrapPoly(polygon).addPolygonArc(cx, cy, x, y, !!clockwise);
}

function addPolygonBezier2(polygon, c1x, c1y, x, y) {
  unwrapPoly(polygon).addPolygonBezier2(c1x, c1y, x, y);
}

function addPolygonBezier3(polygon, c1x, c1y, c2x, c2y, x, y) {
  unwrapPoly(polygon).addPolygonBezier3(c1x, c1y, c2x, c2y, x, y);
}

function addPolygonContour(polygon, x, y) {
  unwrapPoly(polygon).addPolygonContour(x, y);
}

function endPolygon(polygon) {
  unwrapPoly(polygon).endPolygon();
}

function setLayerColor(image, color) {
  unwrapImage(image).setLayerColor(color);
}

function setObjectColor(image, color) {
  unwrapImage(image).setObjectColor(color == null ? null : color);
}

function setNetColor(image, color) {
  unwrapImage(image).setNetColor(color == null ? null : color);
}

function exportRs274xBuf(image) {
  return exportRs274x(unwrapImage(image));
}

/**
 * @param {unknown} image
 * @param {object[]} outerCmds
 * @param {object[][]} holeCmdsList
 * @param {{ collapseNearCircle?: boolean }} [opts]
 */
function appendRegionLpcBuf(image, outerCmds, holeCmdsList, opts) {
  appendRegionLpc(unwrapImage(image), outerCmds, holeCmdsList || [], opts);
}

function exportDrillBuf(image) {
  return exportDrill(unwrapImage(image));
}

/**
 * @param {object} handle
 * @param {object} [userOpts]
 */
function exportPng(handle, userOpts) {
  const img = unwrapImage(handle);
  const o = userOpts || {};
  const opts = parsePngOpts(o, img);
  let netColors = img.netColors;
  let defaultFg = img.layerColor;
  if (o.foreground != null) {
    const p = parseColor(o.foreground);
    if (!p.ok) throw new TypeError("exportPng foreground: " + p.error);
    defaultFg = p.color;
    netColors = img.nets.map(() => ({ ...p.color }));
  }
  return renderLayersToPng(
    [{ image: img, netColors, defaultFg, zIndex: 0 }],
    opts,
    img
  );
}

/**
 * @param {Array<object|{image:object,zIndex?:number}>} packed
 * @param {object} [userOpts]
 */
function exportPngLayers(packed, userOpts) {
  if (!Array.isArray(packed) || packed.length === 0) {
    throw new Error("exportPngLayers: empty layers");
  }
  /** @type {import('./export-png.js').LayerInput[]} */
  const layers = [];
  let unitRef = null;
  for (let i = 0; i < packed.length; i++) {
    const item = packed[i];
    let handle = item;
    let zIndex = i;
    if (item && typeof item === "object" && "image" in item) {
      handle = item.image;
      if (typeof item.zIndex === "number") zIndex = item.zIndex;
    } else if (item && typeof item === "object" && typeof item.zIndex === "number") {
      zIndex = item.zIndex;
    }
    const img = unwrapImage(handle);
    if (!unitRef) unitRef = img;
    layers.push({
      image: img,
      netColors: img.netColors,
      defaultFg: img.layerColor,
      zIndex,
    });
  }
  const opts = parsePngOpts(userOpts || {}, unitRef);
  return renderLayersToPng(layers, opts, unitRef);
}

module.exports = {
  backend: "pure-js",
  createImage,
  addLine,
  addArc,
  addBezier2,
  addBezier3,
  addFlashCircle,
  addFlashRect,
  addFlashObround,
  addFlashHorizOval,
  addFlashRoundRect,
  addFlashRotRect,
  addFlashFreePoly,
  addFlashRegularPolygon,
  addFlashAnnulus,
  addFlashDrillSymbol(image, ...args) {
    return unwrapImage(image).addFlashDrillSymbol(...args);
  },
  addFlashDrillPaths(image, ...args) {
    return unwrapImage(image).addFlashDrillPaths(...args);
  },
  addFlashMultiPoly,
  addFlashThermal,
  addFlashThermalOval,
  restoreDarkPolarity,
  addRect,
  createPolygon,
  addPolygonLine,
  addPolygonArc,
  addPolygonBezier2,
  addPolygonBezier3,
  addPolygonContour,
  endPolygon,
  setLayerColor,
  setObjectColor,
  setNetColor,
  exportRs274x: exportRs274xBuf,
  exportDrill: exportDrillBuf,
  exportPng,
  exportPngLayers,
  appendRegionLpc: appendRegionLpcBuf,
};
