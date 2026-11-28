#!/usr/bin/env node
/**
 * 确保 vendor/gerbv 存在（浅克隆 efa/gerbv）。
 * 可用 GERBV_SRC 指向已有源码树以跳过克隆。
 */
"use strict";

const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const dest = process.env.GERBV_SRC
  ? path.resolve(process.env.GERBV_SRC)
  : path.join(root, "vendor", "gerbv");
const header = path.join(dest, "src", "gerbv.h");

function main() {
  if (fs.existsSync(header)) {
    console.log("gerbv ok", dest);
    return;
  }
  if (process.env.GERBV_SRC) {
    console.error("error: GERBV_SRC set but missing", header);
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  console.log("[gerbv] cloning https://github.com/efa/gerbv …");
  const r = spawnSync(
    "git",
    ["clone", "--depth", "1", "https://github.com/efa/gerbv.git", dest],
    { stdio: "inherit" }
  );
  if (r.status !== 0) process.exit(r.status == null ? 1 : r.status);
  if (!fs.existsSync(header)) {
    console.error("error: clone finished but missing", header);
    process.exit(1);
  }
  console.log("gerbv ok", dest);
}

main();
