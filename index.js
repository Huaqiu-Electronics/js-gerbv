/**
 * 加载当前平台的 gerbv_node 原生插件。
 *
 * createPolygon(x,y) / createHole(x,y) / createPolyline(x,y,w)：
 *   起点在 create*；后续 add* 只给下一点 / 终点。
 */
"use strict";

const fs = require("fs");
const path = require("path");

function platformKey() {
  return process.platform + "-" + process.arch;
}

function candidates() {
  const key = platformKey();
  const root = __dirname;
  return [
    path.join(root, "prebuilds", key, "gerbv_node.node"),
    path.join(root, "build", "gerbv_node.node"),
    path.join(root, "build", "Release", "gerbv_node.node"),
    path.join(root, "build", "Debug", "gerbv_node.node"),
  ];
}

function resolveAddon() {
  for (const p of candidates()) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error(
    "gerbv_node.node not found for " +
      platformKey() +
      ".\nTried:\n  - " +
      candidates().join("\n  - ") +
      "\nBuild: npm run build  (see https://github.com/Huaqiu-Electronics/js-gerbv)"
  );
}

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

/** 圆形外环：右点起点 + 两段半圆弧 */
function seedCircleCmds(cx, cy, diam) {
  const r = diam / 2;
  return [
    { t: "L", x: cx + r, y: cy },
    { t: "A", cx, cy, x: cx - r, y: cy, cw: false },
    { t: "A", cx, cy, x: cx + r, y: cy, cw: false },
  ];
}

/**
 * @param {object} native
 * @param {unknown} imageHandle
 * @param {object[]} cmds
 * @param {boolean} clear
 */
function replayContour(native, imageHandle, cmds, clear) {
  if (!cmds.length) return;
  const h = native.createPolygon(imageHandle, !!clear);
  for (const c of cmds) {
    if (c.t === "L") native.addPolygonLine(h, c.x, c.y);
    else if (c.t === "A")
      native.addPolygonArc(h, c.cx, c.cy, c.x, c.y, !!c.cw);
    else if (c.t === "B2")
      native.addPolygonBezier2(h, c.c1x, c.c1y, c.x, c.y);
    else if (c.t === "B3")
      native.addPolygonBezier3(h, c.c1x, c.c1y, c.c2x, c.c2y, c.x, c.y);
  }
  native.endPolygon(h);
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
function wrapRegion(native, imageHandle, seedOuter) {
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
      replayContour(native, imageHandle, outerCmds, false);
      for (const holeCmds of holes) {
        replayContour(native, imageHandle, holeCmds, true);
      }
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
function wrapPolyline(native, imageHandle, x0, y0, width) {
  let curX = x0;
  let curY = y0;
  let finished = false;
  function ensureOpen(api) {
    if (finished) throw new Error(api + ": polyline already ended");
  }
  const pl = {
    addPolylineLine(x, y) {
      ensureOpen("addPolylineLine");
      native.addLine(imageHandle, curX, curY, x, y, width);
      curX = x;
      curY = y;
      return pl;
    },
    addPolylineArc(cx, cy, x, y, clockwise) {
      ensureOpen("addPolylineArc");
      native.addArc(imageHandle, cx, cy, curX, curY, x, y, width, !!clockwise);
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
    endPolyline() {
      finished = true;
    },
  };
  return pl;
}

/**
 * @param {object} native
 * @param {unknown} handle
 */
function wrapImage(native, handle) {
  const img = {
    /** @internal */
    __handle: handle,
    addLine(x1, y1, x2, y2, width) {
      native.addLine(handle, x1, y1, x2, y2, width);
      return img;
    },
    addArc(cx, cy, x1, y1, x2, y2, width, clockwise) {
      native.addArc(handle, cx, cy, x1, y1, x2, y2, width, !!clockwise);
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
    addFlashCircle(x, y, diam) {
      native.addFlashCircle(handle, x, y, diam);
      return img;
    },
    addRect(x, y, width, height) {
      return wrapRegion(native, handle, seedRectCmds(x, y, width, height));
    },
    addCircle(cx, cy, diam) {
      return wrapRegion(native, handle, seedCircleCmds(cx, cy, diam));
    },
    addCircleRing(cx, cy, d, w) {
      const region = wrapRegion(native, handle, seedCircleCmds(cx, cy, d));
      const holeD = d - 2 * w;
      if (w > 0 && holeD > 0) region.addCircleHole(cx, cy, holeD);
      region.endArea();
      return img;
    },
    /** @param {number} x @param {number} y */
    createPolygon(x, y) {
      requireXY("createPolygon", x, y);
      return wrapRegion(native, handle, [{ t: "L", x, y }]);
    },
    /** @param {number} x @param {number} y @param {number} width */
    createPolyline(x, y, width) {
      requireXY("createPolyline", x, y);
      if (typeof width !== "number" || !(width > 0)) {
        throw new Error("createPolyline(x, y, width) requires positive width");
      }
      return wrapPolyline(native, handle, x, y, width);
    },
    exportRs274x() {
      return native.exportRs274x(handle);
    },
    exportDrill() {
      return native.exportDrill(handle);
    },
  };
  return img;
}

const addonPath = resolveAddon();
const native = require(addonPath);

module.exports = {
  backend: native.backend,
  __addonPath: addonPath,
  __platformKey: platformKey(),
  /**
   * @param {{ unit?: 'inch'|'mm'|'in', precision?: number }} [opts]
   */
  createImage(opts) {
    return wrapImage(native, native.createImage(opts || {}));
  },
  /** @deprecated 优先用 img.createPolygon(x, y) */
  createPolygon(image, x, y) {
    requireXY("createPolygon", x, y);
    return wrapRegion(native, unwrap(image), [{ t: "L", x, y }]);
  },
  /** @deprecated */
  addLine(image, x1, y1, x2, y2, width) {
    native.addLine(unwrap(image), x1, y1, x2, y2, width);
  },
  addArc(image, cx, cy, x1, y1, x2, y2, width, clockwise) {
    native.addArc(unwrap(image), cx, cy, x1, y1, x2, y2, width, !!clockwise);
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
};
