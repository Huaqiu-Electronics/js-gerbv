#!/usr/bin/env node
/**
 * 跨平台 CMake 配置并编译 gerbv_node。
 * 环境变量：
 *   CMAKE_BUILD_TYPE / GERBV_BUILD_TYPE  — Debug|Release（默认 Release）
 *   CMAKE_PREFIX_PATH / VCPKG_ROOT       — Windows 找 glib
 *   NODE_INC                            — 覆盖 node 头路径
 */
"use strict";

const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");

const root = path.resolve(__dirname, "..");
const buildDir = path.join(root, "build");
const buildType =
  process.env.GERBV_BUILD_TYPE || process.env.CMAKE_BUILD_TYPE || "Release";

function run(cmd, args, opts = {}) {
  console.log("+", cmd, args.join(" "));
  // Do not use shell:true — Windows would split arguments containing spaces
  // (e.g. -DCMAKE_JS_INC=C:\Program Files\nodejs\include\node).
  const r = spawnSync(cmd, args, {
    stdio: "inherit",
    shell: false,
    env: process.env,
    ...opts,
  });
  if (r.status !== 0) {
    process.exit(r.status == null ? 1 : r.status);
  }
}

function which(bin) {
  const r = spawnSync(
    process.platform === "win32" ? "where" : "which",
    [bin],
    { encoding: "utf8", shell: process.platform === "win32" }
  );
  return r.status === 0 ? String(r.stdout).split(/\r?\n/)[0].trim() : "";
}

function nodeInc() {
  if (process.env.NODE_INC) return process.env.NODE_INC;
  try {
    return require("path").dirname(process.execPath) === process.execPath
      ? ""
      : require("child_process")
          .execSync('node -p "require(\'path\').dirname(process.execPath)"', {
            encoding: "utf8",
          })
          .trim();
  } catch (_) {
    return "";
  }
}

function resolveNodeInc() {
  if (process.env.NODE_INC) return process.env.NODE_INC;
  // Prefer headers next to the running node binary (official installers).
  const candidates = [
    path.join(path.dirname(process.execPath), "include", "node"),
    path.join(path.dirname(process.execPath), "..", "include", "node"),
  ];
  // Homebrew node@20 etc.
  if (process.platform === "darwin") {
    candidates.push("/opt/homebrew/include/node");
    candidates.push("/usr/local/include/node");
  }
  if (process.platform === "linux") {
    candidates.push("/usr/include/node");
  }
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, "node_api.h")) || fs.existsSync(path.join(c, "node.h"))) {
      return c;
    }
  }
  // Let CMake fall back to the `node-api-headers` npm package.
  return "";
}

/**
 * Windows without vcpkg: use MSYS2 mingw64 glib (matches the MinGW toolchain).
 * Mutates PATH / pkg-config env and returns extra CMake args.
 */
function setupMsys2() {
  if (process.platform !== "win32" || process.env.VCPKG_ROOT) return [];
  const root = process.env.MSYS2_ROOT || "C:/msys64";
  const mingw = path.join(root, "mingw64");
  const bin = path.join(mingw, "bin");
  if (!fs.existsSync(path.join(bin, "gcc.exe"))) return [];
  process.env.PATH = bin + path.delimiter + (process.env.PATH || "");
  const prefix = process.env.CMAKE_PREFIX_PATH;
  process.env.CMAKE_PREFIX_PATH = prefix ? mingw + path.delimiter + prefix : mingw;
  const pc = path.join(mingw, "lib", "pkgconfig");
  if (fs.existsSync(pc)) {
    const prev = process.env.PKG_CONFIG_PATH;
    process.env.PKG_CONFIG_PATH = prev ? pc + path.delimiter + prev : pc;
  }
  const pkgconf = path.join(bin, "pkg-config.exe");
  if (fs.existsSync(pkgconf)) return ["-DPKG_CONFIG_EXECUTABLE=" + pkgconf];
  return [];
}

/**
 * Windows: link against node.lib so N-API symbols resolve at link time.
 * node-gyp caches it under %LOCALAPPDATA%/node-gyp/Cache/<version>/<arch>/node.lib.
 */
function resolveNodeLib() {
  if (process.env.CMAKE_JS_LIB) return process.env.CMAKE_JS_LIB;
  const candidates = [path.join(path.dirname(process.execPath), "node.lib")];
  const local =
    process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  candidates.push(
    path.join(
      local,
      "node-gyp",
      "Cache",
      process.versions.node,
      process.arch,
      "node.lib"
    )
  );
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  // N-API 是 ABI 稳定的；任意已缓存版本的 node.lib 都可用于链接。
  const cacheRoot = path.join(local, "node-gyp", "Cache");
  if (fs.existsSync(cacheRoot)) {
    for (const ver of fs.readdirSync(cacheRoot)) {
      const lib = path.join(cacheRoot, ver, process.arch, "node.lib");
      if (fs.existsSync(lib)) return lib;
    }
  }
  return "";
}

function cmakeGeneratorArgs() {
  if (process.platform !== "win32") return [];
  // Prefer Ninja if present; else VS 2022.
  if (which("ninja")) {
    return ["-G", "Ninja"];
  }
  return ["-G", "Visual Studio 17 2022", "-A", "x64"];
}

function cmakePrefixArgs() {
  const args = [];
  const prefixes = [];
  if (process.env.CMAKE_PREFIX_PATH) {
    prefixes.push(process.env.CMAKE_PREFIX_PATH);
  }
  if (process.env.VCPKG_ROOT) {
    const triplet = process.env.VCPKG_DEFAULT_TRIPLET || "x64-windows";
    const installed = path.join(process.env.VCPKG_ROOT, "installed", triplet);
    prefixes.push(installed);
    args.push(
      "-DCMAKE_TOOLCHAIN_FILE=" +
        path.join(process.env.VCPKG_ROOT, "scripts", "buildsystems", "vcpkg.cmake")
    );
    // 让 PkgConfig 能找到 vcpkg 的 glib .pc
    const pc = path.join(installed, "lib", "pkgconfig");
    if (fs.existsSync(pc)) {
      const prev = process.env.PKG_CONFIG_PATH || "";
      process.env.PKG_CONFIG_PATH = prev ? pc + path.delimiter + prev : pc;
    }
    const pkgconfBin = path.join(installed, "tools", "pkgconf");
    if (fs.existsSync(pkgconfBin)) {
      process.env.PATH = pkgconfBin + path.delimiter + (process.env.PATH || "");
    }
  }
  if (prefixes.length) {
    args.push("-DCMAKE_PREFIX_PATH=" + prefixes.join(";"));
  }
  return args;
}

function main() {
  const msys2Args = setupMsys2();
  const cmake = which("cmake");
  if (!cmake) {
    console.error("error: cmake not found in PATH");
    process.exit(1);
  }
  fs.mkdirSync(buildDir, { recursive: true });

  const nodeIncPath = resolveNodeInc();
  const configure = [
    "-S",
    root,
    "-B",
    buildDir,
    "-DCMAKE_BUILD_TYPE=" + buildType,
    ...cmakeGeneratorArgs(),
    ...cmakePrefixArgs(),
    ...msys2Args,
  ];
  if (nodeIncPath) {
    configure.push("-DCMAKE_JS_INC=" + nodeIncPath);
  }
  if (process.platform === "win32") {
    const nodeLib = resolveNodeLib();
    if (nodeLib) configure.push("-DCMAKE_JS_LIB=" + nodeLib);
  }

  run(cmake, configure);

  const buildArgs = ["--build", buildDir, "--config", buildType];
  // Parallel
  const jobs = Math.max(2, (os.cpus() || []).length || 2);
  if (process.platform === "win32") {
    buildArgs.push("--parallel", String(jobs));
  } else {
    buildArgs.push("--parallel", String(jobs));
  }
  run(cmake, buildArgs);

  // Normalize: ensure build/gerbv_node.node exists (VS puts it under Release/)
  const flat = path.join(buildDir, "gerbv_node.node");
  if (!fs.existsSync(flat)) {
    for (const sub of ["Release", "Debug", "RelWithDebInfo"]) {
      const p = path.join(buildDir, sub, "gerbv_node.node");
      if (fs.existsSync(p)) {
        fs.copyFileSync(p, flat);
        console.log("normalized", p, "->", flat);
        break;
      }
    }
  }
  if (!fs.existsSync(flat)) {
    console.error("error: gerbv_node.node missing after build");
    process.exit(1);
  }
  console.log("built", flat);
}

main();
