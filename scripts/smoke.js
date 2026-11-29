#!/usr/bin/env node
/** 冒烟：create*(x,y) 起点；polyline；addCircleHole / addCircleRing。 */
"use strict";

const gerbv = require("../index.js");

{
  const img = gerbv.createImage();
  const pl = img.createPolyline(0, 0, 0.01);
  pl.addPolylineLine(0.5, 0).addPolylineLine(0.5, 0.2);
  pl.endPolyline();
  const buf = img.exportRs274x();
  if (!buf || buf.length < 32) {
    console.error("inch polyline failed");
    process.exit(1);
  }
}

const img = gerbv.createImage({ unit: "mm", precision: 6 });

const pl = img.createPolyline(0, 0, 0.25);
pl.addPolylineLine(12.7, 0);
pl.addPolylineArc(6.35, 0, 6.35, 6.35, false);
pl.endPolyline();

const poly = img.createPolygon(0, 0);
poly.addPolygonLine(12.7, 0);
poly.addPolygonLine(12.7, 10);
poly.addPolygonLine(0, 10);

const hole = poly.createHole(2.5, 2.5);
hole.addPolygonArc(3.8, 3.8, 5.0, 2.5, false);
hole.addPolygonBezier2(4.5, 5.5, 2.5, 5.0);
hole.endHole();

poly.addCircleHole(9, 6, 2);
poly.endArea();

img.addRect(15, 0, 10, 8).addCircleHole(20, 4, 2.5).endArea();
img.addCircle(30, 4, 6).endArea();
img.addCircleRing(40, 4, 8, 1.5);

const buf = img.exportRs274x();
if (!buf || buf.length < 32) {
  console.error("export too small", buf && buf.length);
  process.exit(1);
}
const text = buf.toString("utf8");
if (!text.includes("G36") || !text.includes("LPC") || !text.includes("MOIN")) {
  console.error("missing G36/LPC/MOIN");
  process.exit(2);
}
try {
  img.createPolygon();
  console.error("createPolygon without point should throw");
  process.exit(3);
} catch (_) {
  /* ok */
}
try {
  poly.createHole();
  console.error("createHole without point should throw");
  process.exit(4);
} catch (_) {
  /* ok */
}
console.log(
  "smoke ok backend=",
  gerbv.backend,
  "path=",
  gerbv.__addonPath,
  "bytes=",
  buf.length
);
