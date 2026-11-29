#!/usr/bin/env node
/**
 * 在 Apple Silicon 上交叉编译 darwin-x64 prebuild（Rosetta 非必须）。
 *
 * 产出：prebuilds/darwin-x64/{gerbv_node.node, libglib-*.dylib, ...}
 *
 * 依赖：cmake ninja meson pkg-config clang；源码走 brew cache / 下载。
 * 环境变量：
 *   DARWIN_X64_FORCE=1  强制重建依赖前缀
 */
"use strict";

const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");

const root = path.resolve(__dirname, "..");
const vendor = path.join(root, "vendor");
const depsPrefix = path.join(vendor, "darwin-x64-deps");
const cairoPrefix = path.join(vendor, "min-cairo-prefix-x86_64");
const srcRoot = path.join(vendor, "darwin-x64-src");
const crossFile = path.join(srcRoot, "cross-x86_64.ini");
const buildDir = path.join(root, "build-x86_64");

const PCRE2_VER = process.env.PCRE2_VER || "10.49";
const GETTEXT_VER = process.env.GETTEXT_VER || "0.22.5";
const LIBICONV_VER = process.env.LIBICONV_VER || "1.17";
const GLIB_VER = process.env.GLIB_VER || "2.90.2";

function run(cmd, args, opts = {}) {
  console.log("+", cmd, args.join(" "));
  const r = spawnSync(cmd, args, {
    stdio: "inherit",
    shell: false,
    env: { ...process.env, ...(opts.env || {}) },
    cwd: opts.cwd || root,
  });
  if (r.status !== 0) {
    process.exit(r.status == null ? 1 : r.status);
  }
  return r;
}

function which(bin) {
  const r = spawnSync("which", [bin], { encoding: "utf8" });
  return r.status === 0 ? String(r.stdout).split(/\r?\n/)[0].trim() : "";
}

function findMeson() {
  if (process.env.MESON) return process.env.MESON;
  const w = which("meson");
  if (w) return w;
  const candidates = [
    path.join(os.homedir(), "Library/Python/3.9/bin/meson"),
    path.join(os.homedir(), "Library/Python/3.12/bin/meson"),
    path.join(os.homedir(), ".local/bin/meson"),
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return "";
}

function brewCacheCopy(kind, ver, destName) {
  const dest = path.join(srcRoot, destName);
  if (fs.existsSync(dest) && fs.statSync(dest).size > 10000) return dest;
  const brew = which("brew");
  if (!brew) return "";
  spawnSync(brew, ["fetch", "--build-from-source", kind], { stdio: "inherit" });
  const cache = spawnSync(brew, ["--cache"], { encoding: "utf8" }).stdout.trim();
  const hits = [];
  function consider(ent, dir) {
    if (ent.includes("bottle") || ent.includes("manifest")) return;
    if (!/\.tar\.(gz|xz|bz2)$/.test(ent)) return;
    if (!(ent.includes(kind) && (ent.includes(ver) || ent.includes(`${kind}-`)))) return;
    hits.push(path.join(dir, ent));
  }
  for (const dir of [cache, path.join(cache, "downloads")]) {
    if (!fs.existsSync(dir)) continue;
    for (const ent of fs.readdirSync(dir)) consider(ent, dir);
  }
  for (const h of hits) {
    try {
      const real = fs.realpathSync(h);
      if (fs.statSync(real).size > 10000) {
        fs.mkdirSync(srcRoot, { recursive: true });
        fs.copyFileSync(real, dest);
        console.log("from brew cache", path.basename(real), "->", destName);
        return dest;
      }
    } catch (_) {}
  }
  return "";
}

function download(url, dest) {
  if (fs.existsSync(dest) && fs.statSync(dest).size > 10000) return dest;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  run("curl", ["-fsSL", "--retry", "3", "-o", dest + ".part", url]);
  fs.renameSync(dest + ".part", dest);
  return dest;
}

function extract(archive, into) {
  fs.mkdirSync(into, { recursive: true });
  // brew cache 常把 .tar.bz2 拷成 .tar.gz 文件名，用 file(1) 判断
  const kind = spawnSync("file", ["-b", archive], { encoding: "utf8" }).stdout || "";
  if (/XZ|xz/.test(kind) || archive.endsWith(".tar.xz")) {
    run("tar", ["-xJf", archive, "-C", into]);
  } else if (/bzip2|bz2/i.test(kind) || archive.endsWith(".tar.bz2")) {
    run("tar", ["-xjf", archive, "-C", into]);
  } else {
    run("tar", ["-xzf", archive, "-C", into]);
  }
}

function findSrcDir(parent, exactName, pkgPrefix) {
  const exact = path.join(parent, exactName);
  if (
    fs.existsSync(path.join(exact, "meson.build")) ||
    fs.existsSync(path.join(exact, "CMakeLists.txt")) ||
    fs.existsSync(path.join(exact, "configure"))
  ) {
    return exact;
  }
  const prefix = pkgPrefix || exactName.split("-")[0];
  // 优先 exactName；否则同包名最新目录（brew 源码版本常漂）
  const candidates = fs
    .readdirSync(parent)
    .filter((n) => n === exactName || n.startsWith(prefix + "-"))
    .filter((n) => !n.includes("build"))
    .sort();
  for (let i = candidates.length - 1; i >= 0; i--) {
    const p = path.join(parent, candidates[i]);
    if (
      fs.existsSync(path.join(p, "meson.build")) ||
      fs.existsSync(path.join(p, "CMakeLists.txt")) ||
      fs.existsSync(path.join(p, "configure"))
    ) {
      return p;
    }
  }
  return exact;
}

function writeCrossFile() {
  fs.mkdirSync(srcRoot, { recursive: true });
  const clang = which("clang") || "clang";
  const clangxx = which("clang++") || "clang++";
  const pkg = which("pkg-config") || "pkg-config";
  fs.writeFileSync(
    crossFile,
    `[binaries]
c = ['${clang}', '-arch', 'x86_64']
cpp = ['${clangxx}', '-arch', 'x86_64']
objc = ['${clang}', '-arch', 'x86_64']
ar = 'ar'
strip = 'strip'
pkg-config = '${pkg}'

[built-in options]
c_args = ['-arch', 'x86_64', '-I${depsPrefix}/include']
cpp_args = ['-arch', 'x86_64', '-I${depsPrefix}/include']
objc_args = ['-arch', 'x86_64', '-I${depsPrefix}/include']
# 优先交叉前缀里的 x86_64 libiconv，避开 /usr/local 错误 arch
c_link_args = ['-arch', 'x86_64', '-L${depsPrefix}/lib', '-L/usr/lib']
cpp_link_args = ['-arch', 'x86_64', '-L${depsPrefix}/lib', '-L/usr/lib']
objc_link_args = ['-arch', 'x86_64', '-L${depsPrefix}/lib', '-L/usr/lib']

[host_machine]
system = 'darwin'
subsystem = 'macos'
cpu_family = 'x86_64'
cpu = 'x86_64'
endian = 'little'
`
  );
}

function mesonSetup(meson, buildDirPath, srcDir, prefix, extra = []) {
  fs.rmSync(buildDirPath, { recursive: true, force: true });
  if (!fs.existsSync(path.join(srcDir, "meson.build"))) {
    console.error("error: meson.build missing in", srcDir);
    process.exit(1);
  }
  // 在源码目录内 setup，避免 meson 参数顺序歧义
  run(
    meson,
    [
      "setup",
      buildDirPath,
      "--cross-file",
      crossFile,
      "--prefix=" + prefix,
      "--libdir=lib",
      "--buildtype=release",
      "--default-library=shared",
      ...extra,
    ],
    {
      cwd: srcDir,
      env: {
        ...process.env,
        PKG_CONFIG_PATH: path.join(prefix, "lib", "pkgconfig"),
        PKG_CONFIG_LIBDIR: path.join(prefix, "lib", "pkgconfig"),
        // 防止 meson 找到 /usr/local 的错误 arch 库
        LIBRARY_PATH: path.join(prefix, "lib") + ":/usr/lib",
        CPATH: path.join(prefix, "include"),
        C_INCLUDE_PATH: path.join(prefix, "include"),
        PATH: process.env.PATH,
      },
    }
  );
}

function mesonBuildInstall(meson, ninja, buildDirPath, jobs) {
  run(ninja, ["-C", buildDirPath, "-j", jobs]);
  run(meson, ["install", "-C", buildDirPath]);
}

function ensureDeps(meson, ninja, jobs) {
  const stamp = path.join(depsPrefix, ".ok");
  if (
    process.env.DARWIN_X64_FORCE !== "1" &&
    fs.existsSync(stamp) &&
    fs.existsSync(path.join(depsPrefix, "lib"))
  ) {
    console.log("darwin-x64 deps ready:", depsPrefix);
    return;
  }

  writeCrossFile();
  fs.mkdirSync(depsPrefix, { recursive: true });

  // --- pcre2 ---
  const pcreDone = fs
    .readdirSync(path.join(depsPrefix, "lib"))
    .some((n) => n.startsWith("libpcre2-8") && n.endsWith(".dylib"));
  if (pcreDone && process.env.DARWIN_X64_FORCE !== "1") {
    console.log("skip pcre2 (already installed)");
  } else {
    let pcreTar =
      brewCacheCopy("pcre2", PCRE2_VER, `pcre2-${PCRE2_VER}.tar.bz2`) ||
      download(
        `https://github.com/PCRE2Project/pcre2/releases/download/pcre2-${PCRE2_VER}/pcre2-${PCRE2_VER}.tar.bz2`,
        path.join(srcRoot, `pcre2-${PCRE2_VER}.tar.bz2`)
      );
    let pcreSrc = findSrcDir(srcRoot, `pcre2-${PCRE2_VER}`);
    if (
      !fs.existsSync(path.join(pcreSrc, "meson.build")) &&
      !fs.existsSync(path.join(pcreSrc, "CMakeLists.txt"))
    ) {
      extract(pcreTar, srcRoot);
      pcreSrc = findSrcDir(srcRoot, `pcre2-${PCRE2_VER}`);
    }
    const b = path.join(srcRoot, "pcre2-build");
    fs.rmSync(b, { recursive: true, force: true });
    run("cmake", [
      "-S",
      pcreSrc,
      "-B",
      b,
      "-G",
      "Ninja",
      "-DCMAKE_BUILD_TYPE=Release",
      "-DCMAKE_INSTALL_PREFIX=" + depsPrefix,
      "-DCMAKE_OSX_ARCHITECTURES=x86_64",
      "-DBUILD_SHARED_LIBS=ON",
      "-DPCRE2_BUILD_TESTS=OFF",
      "-DPCRE2_BUILD_PCRE2GREP=OFF",
    ]);
    run(ninja, ["-C", b, "-j", jobs]);
    run("cmake", ["--install", b]);
  }

  // --- GNU libiconv（glib 需要 _libiconv_*；系统 libc 是 _iconv_*）---
  const iconvDone = fs.existsSync(path.join(depsPrefix, "lib", "libiconv.2.dylib"));
  if (iconvDone && process.env.DARWIN_X64_FORCE !== "1") {
    console.log("skip libiconv (already installed)");
  } else {
    const iconvTar = download(
      `https://ftp.gnu.org/gnu/libiconv/libiconv-${LIBICONV_VER}.tar.gz`,
      path.join(srcRoot, `libiconv-${LIBICONV_VER}.tar.gz`)
    );
    let iconvSrc = findSrcDir(srcRoot, `libiconv-${LIBICONV_VER}`, "libiconv");
    if (!fs.existsSync(path.join(iconvSrc, "configure"))) {
      extract(iconvTar, srcRoot);
      iconvSrc = findSrcDir(srcRoot, `libiconv-${LIBICONV_VER}`, "libiconv");
    }
    run(
      "./configure",
      [
        "--prefix=" + depsPrefix,
        "--enable-shared",
        "--disable-static",
        "--disable-dependency-tracking",
        "CC=clang -arch x86_64",
        "CFLAGS=-arch x86_64 -O2",
        "LDFLAGS=-arch x86_64",
      ],
      { cwd: iconvSrc }
    );
    run("make", ["-j", jobs], { cwd: iconvSrc });
    run("make", ["install"], { cwd: iconvSrc });
  }

  // --- gettext-runtime only (libintl)；勿用 brew 的 gettext-1.0 元包 ---
  const intlDone = fs.existsSync(path.join(depsPrefix, "lib", "libintl.8.dylib"));
  if (intlDone && process.env.DARWIN_X64_FORCE !== "1") {
    console.log("skip gettext (libintl already installed)");
  } else {
    const gettextTar = download(
      `https://ftp.gnu.org/gnu/gettext/gettext-${GETTEXT_VER}.tar.gz`,
      path.join(srcRoot, `gettext-${GETTEXT_VER}.tar.gz`)
    );
    let gettextSrc = findSrcDir(srcRoot, `gettext-${GETTEXT_VER}`, "gettext");
    if (!fs.existsSync(path.join(gettextSrc, "configure"))) {
      extract(gettextTar, srcRoot);
      gettextSrc = findSrcDir(srcRoot, `gettext-${GETTEXT_VER}`, "gettext");
    }
    const gettextRt = path.join(gettextSrc, "gettext-runtime");
    if (!fs.existsSync(path.join(gettextRt, "configure"))) {
      console.error("error: gettext-runtime missing in", gettextSrc);
      process.exit(1);
    }
    run(
      "./configure",
      [
        "--prefix=" + depsPrefix,
        "--disable-silent-rules",
        "--disable-java",
        "--disable-csharp",
        "--disable-c++",
        "--disable-libasprintf",
        "--disable-dependency-tracking",
        "--enable-shared",
        "--disable-static",
        "CC=clang -arch x86_64",
        "CXX=clang++ -arch x86_64",
        "CFLAGS=-arch x86_64 -O2",
        "LDFLAGS=-arch x86_64",
      ],
      { cwd: gettextRt }
    );
    run("make", ["-j", jobs], { cwd: gettextRt });
    run("make", ["install"], { cwd: gettextRt });
  }

  // --- glib ---
  let glibTar =
    brewCacheCopy("glib", GLIB_VER, `glib-${GLIB_VER}.tar.xz`) ||
    download(
      `https://download.gnome.org/sources/glib/${GLIB_VER.split(".").slice(0, 2).join(".")}/glib-${GLIB_VER}.tar.xz`,
      path.join(srcRoot, `glib-${GLIB_VER}.tar.xz`)
    );
  let glibSrc = findSrcDir(srcRoot, `glib-${GLIB_VER}`);
  if (!fs.existsSync(path.join(glibSrc, "meson.build"))) {
    extract(glibTar, srcRoot);
    glibSrc = findSrcDir(srcRoot, `glib-${GLIB_VER}`);
  }
  const glibBuild = path.join(srcRoot, "glib-build");
  mesonSetup(meson, glibBuild, glibSrc, depsPrefix, [
    "-Dtests=false",
    "-Dintrospection=disabled",
    "-Dman-pages=disabled",
    "-Dnls=disabled",
    "-Dlibmount=disabled",
    "-Dselinux=disabled",
    "-Dxattr=false",
    "-Dglib_debug=disabled",
  ]);
  mesonBuildInstall(meson, ninja, glibBuild, jobs);

  fs.writeFileSync(
    stamp,
    JSON.stringify(
      {
        pcre2: PCRE2_VER,
        gettext: GETTEXT_VER,
        libiconv: LIBICONV_VER,
        glib: GLIB_VER,
      },
      null,
      2
    ) + "\n"
  );
}

function ensureMinCairoX64(meson, ninja, jobs) {
  process.env.MIN_CAIRO_FORCE = process.env.DARWIN_X64_FORCE === "1" ? "1" : process.env.MIN_CAIRO_FORCE;
  // reuse ensure-min-cairo with arch override via env consumed below by spawning a patched flow
  const stamp = path.join(cairoPrefix, ".ok");
  if (
    process.env.DARWIN_X64_FORCE !== "1" &&
    fs.existsSync(stamp) &&
    fs.existsSync(path.join(cairoPrefix, "lib", "libcairo.a"))
  ) {
    console.log("min-cairo x86_64 ready");
    return;
  }

  // Call ensure-min-cairo logic inline with cross + alternate prefix
  run(process.execPath, [path.join(__dirname, "ensure-min-cairo.js")], {
    env: {
      ...process.env,
      MIN_CAIRO_PREFIX: cairoPrefix,
      MIN_CAIRO_CROSS_FILE: crossFile,
      MIN_CAIRO_ARCH: "x86_64",
      MIN_CAIRO_FORCE: "1",
      PKG_CONFIG_PATH: path.join(depsPrefix, "lib", "pkgconfig"),
    },
  });
}

function cmakeBuildX64() {
  fs.rmSync(buildDir, { recursive: true, force: true });
  const nodeInc =
    process.env.NODE_INC ||
    [
      path.join(path.dirname(process.execPath), "include", "node"),
      path.join(path.dirname(process.execPath), "..", "include", "node"),
      "/opt/homebrew/include/node",
    ].find((p) => fs.existsSync(path.join(p, "node_api.h")) || fs.existsSync(path.join(p, "node.h"))) ||
    "";

  const args = [
    "-S",
    root,
    "-B",
    buildDir,
    "-G",
    "Ninja",
    "-DCMAKE_BUILD_TYPE=Release",
    "-DCMAKE_OSX_ARCHITECTURES=x86_64",
    "-DCMAKE_PREFIX_PATH=" + depsPrefix,
    "-DMIN_CAIRO_PREFIX=" + cairoPrefix,
  ];
  if (nodeInc) args.push("-DCMAKE_JS_INC=" + nodeInc);

  const pcDir = path.join(depsPrefix, "lib", "pkgconfig");
  run("cmake", args, {
    env: {
      ...process.env,
      // 只认交叉前缀，避免链到 arm64 brew glib
      PKG_CONFIG_PATH: pcDir,
      PKG_CONFIG_LIBDIR: pcDir,
      PATH: path.join(depsPrefix, "bin") + path.delimiter + process.env.PATH,
    },
  });
  const jobs = String(Math.max(2, (os.cpus() || []).length));
  run("cmake", ["--build", buildDir, "--parallel", jobs]);
}

function packX64() {
  run(process.execPath, [path.join(__dirname, "pack-prebuild.js")], {
    env: {
      ...process.env,
      GERBV_PREBUILD_ARCH: "x64",
      GERBV_ADDON_PATH: path.join(buildDir, "gerbv_node.node"),
      GERBV_RUNTIME_DIR: path.join(depsPrefix, "lib"),
      // help otool resolve from deps prefix
      GERBV_DYLIB_SEARCH: [
        path.join(depsPrefix, "lib"),
        "/usr/local/lib",
        "/opt/homebrew/lib",
      ].join(path.delimiter),
    },
  });
}

function main() {
  if (process.platform !== "darwin") {
    console.error("build-darwin-x64.js is macOS-only");
    process.exit(1);
  }
  const meson = findMeson();
  const ninja = which("ninja");
  if (!meson || !ninja) {
    console.error("need meson + ninja");
    process.exit(1);
  }
  // ensure gerbv sources
  run(process.execPath, [path.join(__dirname, "ensure-gerbv.js")]);

  const jobs = String(Math.max(2, (os.cpus() || []).length));
  writeCrossFile();
  ensureDeps(meson, ninja, jobs);
  ensureMinCairoX64(meson, ninja, jobs);
  cmakeBuildX64();
  packX64();

  const out = path.join(root, "prebuilds", "darwin-x64", "gerbv_node.node");
  if (!fs.existsSync(out)) {
    console.error("missing", out);
    process.exit(1);
  }
  run("file", [out]);
  console.log("ok prebuilds/darwin-x64");
}

main();
