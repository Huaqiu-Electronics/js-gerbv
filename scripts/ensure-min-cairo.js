#!/usr/bin/env node
/**
 * 构建精简 Cairo（仅 image + png，无 X11/fontconfig/freetype），
 * 静态安装到 vendor/min-cairo-prefix，供 CMake 优先链接，瘦身 prebuild。
 *
 * 环境变量：
 *   MIN_CAIRO_FORCE=1  强制重建
 *   MIN_CAIRO_SKIP=1   跳过（仍可用系统 cairo）
 */
"use strict";

const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");

const root = path.resolve(__dirname, "..");
const vendor = path.join(root, "vendor");
const targetArch = process.env.MIN_CAIRO_ARCH || "";
const prefix =
  process.env.MIN_CAIRO_PREFIX ||
  path.join(
    vendor,
    targetArch === "x86_64" ? "min-cairo-prefix-x86_64" : "min-cairo-prefix"
  );
const stamp = path.join(prefix, ".ok");
const srcRoot = path.join(
  vendor,
  targetArch === "x86_64" ? "min-cairo-src-x86_64" : "min-cairo-src"
);
const crossFile = process.env.MIN_CAIRO_CROSS_FILE || "";

const PIXMAN_VER = process.env.MIN_PIXMAN_VER || "0.46.4";
const CAIRO_VER = process.env.MIN_CAIRO_VER || "1.18.6";
const PIXMAN_URL =
  process.env.MIN_PIXMAN_URL ||
  `https://cairographics.org/releases/pixman-${PIXMAN_VER}.tar.gz`;
const CAIRO_URL =
  process.env.MIN_CAIRO_URL ||
  `https://cairographics.org/releases/cairo-${CAIRO_VER}.tar.xz`;

function run(cmd, args, opts = {}) {
  // MSYS2 原生工具（tar/meson）会把反斜杠当转义符，统一成正斜杠
  args = args.map((a) => (typeof a === "string" ? a.replace(/\\/g, "/") : a));
  console.log("+", cmd, args.join(" "));
  const r = spawnSync(cmd, args, {
    stdio: "inherit",
    shell: false,
    env: { ...process.env, ...opts.env },
    cwd: opts.cwd || root,
  });
  if (r.status !== 0 && !opts.allowFail) {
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

function findMeson() {
  if (process.env.MESON) return process.env.MESON;
  const w = which("meson");
  if (w) return w;
  const candidates = [
    path.join(process.env.MSYS2_ROOT || "C:/msys64", "mingw64", "bin", "meson.exe"),
    path.join(os.homedir(), "Library/Python/3.9/bin/meson"),
    path.join(os.homedir(), "Library/Python/3.10/bin/meson"),
    path.join(os.homedir(), "Library/Python/3.11/bin/meson"),
    path.join(os.homedir(), "Library/Python/3.12/bin/meson"),
    path.join(os.homedir(), ".local/bin/meson"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  // python -m mesonbuild.mesonmain
  const py = which("python3") || which("python");
  if (py) {
    const r = spawnSync(py, ["-c", "import mesonbuild"], { encoding: "utf8" });
    if (r.status === 0) return py + "||-m||mesonbuild.mesonmain";
  }
  return "";
}

function brewCacheCandidates(nameVer) {
  /** @type {string[]} */
  const out = [];
  const brew = which("brew");
  if (!brew) return out;
  const cache = spawnSync(brew, ["--cache"], { encoding: "utf8" }).stdout.trim();
  if (!cache) return out;
  // e.g. cairo--1.18.6.tar.xz symlink, downloads/*cairo-1.18.6.tar.xz
  function consider(ent, dir) {
    // bottle / manifest 不是源码
    if (ent.includes("bottle") || ent.includes("manifest")) return;
    if (!ent.includes(nameVer) || !/\.(tar\.(gz|xz|bz2))$/.test(ent)) return;
    out.push(path.join(dir, ent));
  }
  try {
    for (const ent of fs.readdirSync(cache)) consider(ent, cache);
    const dl = path.join(cache, "downloads");
    if (fs.existsSync(dl)) {
      for (const ent of fs.readdirSync(dl)) consider(ent, dl);
    }
  } catch (_) {
    /* ignore */
  }
  return out;
}

function looksLikeSourceTarball(filePath) {
  const kind = spawnSync("file", ["-b", filePath], { encoding: "utf8" }).stdout || "";
  // bottle 常被误命名为 .tar.xz，实为 gzip bottle
  if (/bottle/i.test(kind) || /bottle/i.test(path.basename(filePath))) return false;
  if (filePath.endsWith(".tar.xz") && /gzip compressed/i.test(kind)) return false;
  return fs.statSync(filePath).size > 10000;
}

function resolveArchive(kind, ver, preferredName, url) {
  const dest = path.join(srcRoot, preferredName);
  if (fs.existsSync(dest) && looksLikeSourceTarball(dest)) {
    console.log("cached", path.relative(root, dest));
    return dest;
  }
  if (fs.existsSync(dest)) {
    console.log("discard bad cache", path.relative(root, dest));
    fs.unlinkSync(dest);
  }
  for (const c of brewCacheCandidates(kind + "-" + ver)) {
    try {
      const real = fs.realpathSync(c);
      if (!looksLikeSourceTarball(real)) continue;
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(real, dest);
      console.log("from brew cache", path.basename(real), "->", path.relative(root, dest));
      return dest;
    } catch (_) {
      /* try next */
    }
  }
  // brew fetch --build-from-source
  const brew = which("brew");
  if (brew) {
    console.log("brew fetch --build-from-source", kind);
    spawnSync(brew, ["fetch", "--build-from-source", kind], {
      stdio: "inherit",
    });
    for (const c of brewCacheCandidates(kind + "-" + ver)) {
      try {
        const real = fs.realpathSync(c);
        if (!looksLikeSourceTarball(real)) continue;
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(real, dest);
        console.log("from brew cache", path.basename(real));
        return dest;
      } catch (_) {
        /* try next */
      }
    }
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = dest + ".part";
  console.log("download", url);
  const curl = which("curl");
  if (!curl) {
    console.error("error: curl required to download", url);
    process.exit(1);
  }
  run(curl, ["-fsSL", "--retry", "3", "-o", tmp, url]);
  fs.renameSync(tmp, dest);
  return dest;
}

function extract(archive, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  // Windows 盘符里的冒号会被 GNU tar 当成远程主机，必须 --force-local
  const forceLocal = process.platform === "win32" ? ["--force-local"] : [];
  // Windows 无法建符号链接（CI 配置里的软链），忽略这类 tar 报错即可。
  const opts = process.platform === "win32" ? { allowFail: true } : {};
  if (archive.endsWith(".tar.xz")) {
    run("tar", [...forceLocal, "-xJf", archive, "-C", destDir], opts);
  } else {
    run("tar", [...forceLocal, "-xzf", archive, "-C", destDir], opts);
  }
}

function mesonCmd(meson) {
  if (meson.includes("||-m||")) {
    const [py, , mod] = meson.split("||");
    return { cmd: py, prefix: ["-m", mod] };
  }
  return { cmd: meson, prefix: [] };
}

function pkgConfigPathJoin(dir) {
  const prev = process.env.PKG_CONFIG_PATH || "";
  return prev ? dir + path.delimiter + prev : dir;
}

/** Windows: 把 MSYS2 mingw64 工具链放到 PATH/PKG_CONFIG_PATH 前面。 */
function setupWindowsEnv() {
  if (process.platform !== "win32") return;
  const msys2 = process.env.MSYS2_ROOT || "C:/msys64";
  const bins = [
    path.join(msys2, "mingw64", "bin"),
    path.join(msys2, "usr", "bin"),
  ];
  process.env.PATH = bins.concat([process.env.PATH || ""]).join(path.delimiter);
  const pc = path.join(msys2, "mingw64", "lib", "pkgconfig");
  if (fs.existsSync(pc)) {
    process.env.PKG_CONFIG_PATH = pkgConfigPathJoin(pc);
  }
}

function main() {
  if (process.env.MIN_CAIRO_SKIP === "1") {
    console.log("MIN_CAIRO_SKIP=1 — skip min cairo");
    return;
  }
  if (
    process.env.MIN_CAIRO_FORCE !== "1" &&
    fs.existsSync(stamp) &&
    fs.existsSync(path.join(prefix, "lib", "libcairo.a"))
  ) {
    console.log("min-cairo ready:", path.relative(root, prefix));
    return;
  }

  setupWindowsEnv();

  const meson = findMeson();
  const ninja = which("ninja");
  const pkgconfig = which("pkg-config");
  if (!meson) {
    console.error(
      "error: meson not found. Install: brew install meson  OR  pip3 install --user meson"
    );
    process.exit(1);
  }
  if (!ninja) {
    console.error("error: ninja not found (brew install ninja)");
    process.exit(1);
  }
  if (!pkgconfig) {
    console.error("error: pkg-config not found");
    process.exit(1);
  }

  fs.mkdirSync(srcRoot, { recursive: true });
  fs.mkdirSync(prefix, { recursive: true });

  const pixmanTar = resolveArchive(
    "pixman",
    PIXMAN_VER,
    `pixman-${PIXMAN_VER}.tar.gz`,
    PIXMAN_URL
  );
  const cairoTar = resolveArchive(
    "cairo",
    CAIRO_VER,
    `cairo-${CAIRO_VER}.tar.xz`,
    CAIRO_URL
  );

  const pixmanSrc = path.join(srcRoot, `pixman-${PIXMAN_VER}`);
  const cairoSrc = path.join(srcRoot, `cairo-${CAIRO_VER}`);
  if (!fs.existsSync(path.join(pixmanSrc, "meson.build"))) {
    extract(pixmanTar, srcRoot);
  }
  if (!fs.existsSync(path.join(cairoSrc, "meson.build"))) {
    extract(cairoTar, srcRoot);
  }
  for (const src of [pixmanSrc, cairoSrc]) {
    if (!fs.existsSync(path.join(src, "meson.build"))) {
      console.error("error: source extraction failed:", src);
      process.exit(1);
    }
  }

  const { cmd: mesonBin, prefix: mesonPrefix } = mesonCmd(meson);
  const jobs = String(Math.max(2, (os.cpus() || []).length || 2));

  const crossArgs =
    crossFile && fs.existsSync(crossFile) ? ["--cross-file", crossFile] : [];
  if (targetArch === "x86_64" && !crossArgs.length) {
    console.error(
      "error: MIN_CAIRO_ARCH=x86_64 requires MIN_CAIRO_CROSS_FILE pointing to a meson cross file"
    );
    process.exit(1);
  }

  // --- pixman static ---
  const pixmanBuild = path.join(srcRoot, "pixman-build");
  fs.rmSync(pixmanBuild, { recursive: true, force: true });
  run(mesonBin, [
    ...mesonPrefix,
    "setup",
    pixmanBuild,
    pixmanSrc,
    ...crossArgs,
    "--prefix=" + prefix,
    "--libdir=lib",
    "--buildtype=release",
    "--default-library=static",
    "-Dgtk=disabled",
    "-Dtests=disabled",
    "-Ddemos=disabled",
  ]);
  run(ninja, ["-C", pixmanBuild, "-j", jobs]);
  run(mesonBin, [...mesonPrefix, "install", "-C", pixmanBuild]);

  // 交叉时不能用宿主 brew 的 arm64 libpng.a：编一份静态 png 进 prefix
  let pcPath = path.join(prefix, "lib", "pkgconfig");
  if (targetArch === "x86_64") {
    const pngVer = "1.6.47";
    const pngTar = resolveArchive(
      "libpng",
      pngVer,
      `libpng-${pngVer}.tar.gz`,
      `https://github.com/pnggroup/libpng/archive/refs/tags/v${pngVer}.tar.gz`
    );
    if (!fs.existsSync(path.join(srcRoot, `libpng-${pngVer}`, "CMakeLists.txt"))) {
      extract(pngTar, srcRoot);
    }
    let pngSrc = path.join(srcRoot, `libpng-${pngVer}`);
    if (!fs.existsSync(path.join(pngSrc, "CMakeLists.txt"))) {
      const hit = fs
        .readdirSync(srcRoot)
        .find(
          (n) =>
            n.startsWith("libpng") &&
            fs.existsSync(path.join(srcRoot, n, "CMakeLists.txt"))
        );
      if (hit) pngSrc = path.join(srcRoot, hit);
    }
    if (!fs.existsSync(path.join(pngSrc, "CMakeLists.txt"))) {
      console.error("error: libpng sources not found for x86_64");
      process.exit(1);
    }
    const pngBuild = path.join(srcRoot, "libpng-build");
    fs.rmSync(pngBuild, { recursive: true, force: true });
    run("cmake", [
      "-S",
      pngSrc,
      "-B",
      pngBuild,
      "-G",
      "Ninja",
      "-DCMAKE_BUILD_TYPE=Release",
      "-DCMAKE_INSTALL_PREFIX=" + prefix,
      "-DCMAKE_OSX_ARCHITECTURES=x86_64",
      "-DPNG_SHARED=OFF",
      "-DPNG_STATIC=ON",
      "-DPNG_TESTS=OFF",
      "-DPNG_TOOLS=OFF",
    ]);
    run(ninja, ["-C", pngBuild, "-j", jobs]);
    run("cmake", ["--install", pngBuild]);
  } else if (which("brew")) {
    const pngRoot = spawnSync("brew", ["--prefix", "libpng"], {
      encoding: "utf8",
    }).stdout.trim();
    if (pngRoot) {
      const pngPc = path.join(pngRoot, "lib", "pkgconfig");
      if (fs.existsSync(pngPc)) pcPath = pcPath + path.delimiter + pngPc;
    }
  }
  process.env.PKG_CONFIG_PATH = pkgConfigPathJoin(pcPath);

  // --- cairo static, image+png only ---
  const cairoBuild = path.join(srcRoot, "cairo-build");
  fs.rmSync(cairoBuild, { recursive: true, force: true });
  const cairoOpts = [
    "setup",
    cairoBuild,
    cairoSrc,
    ...crossArgs,
    "--prefix=" + prefix,
    "--libdir=lib",
    "--buildtype=release",
    "--default-library=static",
    "-Dfontconfig=disabled",
    "-Dfreetype=disabled",
    "-Dxlib=disabled",
    "-Dxcb=disabled",
    "-Dtee=disabled",
    "-Dtests=disabled",
    "-Dgtk2-utils=disabled",
    "-Dpng=enabled",
    "-Dzlib=enabled",
    "-Dspectre=disabled",
    "-Dsymbol-lookup=disabled",
    "-Dglib=disabled",
  ];
  // macOS: quartz uses system frameworks（x86_64 交叉同样可用）
  if (process.platform === "darwin") {
    cairoOpts.push("-Dquartz=enabled");
  } else {
    cairoOpts.push("-Dquartz=disabled");
  }
  // Windows 的 win32/dwrite 后端随平台自动启用；dwrite 是系统 DLL，无需打包。

  // lzo.pc often adds -I.../include/lzo，但头文件是 <lzo/lzoconf.h>，需父目录
  const lzoIncCandidates = [
    "/opt/homebrew/include",
    "/usr/local/include",
    "/opt/homebrew/Cellar/lzo/2.10/include",
  ];
  let cInclude = process.env.C_INCLUDE_PATH || "";
  for (const d of lzoIncCandidates) {
    if (fs.existsSync(path.join(d, "lzo", "lzoconf.h"))) {
      cInclude = cInclude ? d + path.delimiter + cInclude : d;
      break;
    }
  }
  const cairoEnv = {
    ...process.env,
    PKG_CONFIG_PATH: process.env.PKG_CONFIG_PATH,
    C_INCLUDE_PATH: cInclude,
  };
  run(mesonBin, [...mesonPrefix, ...cairoOpts], { env: cairoEnv });
  // 交叉时 util/cairo-script 会链宿主 arm64 lzo，只编我们需要的静态库
  if (targetArch === "x86_64") {
    run(ninja, ["-C", cairoBuild, "-j", jobs, "src/libcairo.a"], {
      env: cairoEnv,
    });
    const libOut = path.join(prefix, "lib");
    const incOut = path.join(prefix, "include", "cairo");
    const pcOut = path.join(prefix, "lib", "pkgconfig");
    fs.mkdirSync(libOut, { recursive: true });
    fs.mkdirSync(incOut, { recursive: true });
    fs.mkdirSync(pcOut, { recursive: true });
    fs.copyFileSync(
      path.join(cairoBuild, "src", "libcairo.a"),
      path.join(libOut, "libcairo.a")
    );
    const hdrSrc = path.join(cairoSrc, "src");
    for (const ent of fs.readdirSync(hdrSrc)) {
      if (!ent.endsWith(".h") || ent.includes("private") || ent.includes("inline")) {
        continue;
      }
      fs.copyFileSync(path.join(hdrSrc, ent), path.join(incOut, ent));
    }
    // generated features / version
    for (const gen of ["cairo-features.h", "cairo-version.h"]) {
      const p = path.join(cairoBuild, "src", gen);
      if (fs.existsSync(p)) fs.copyFileSync(p, path.join(incOut, gen));
    }
    const pc = path.join(cairoBuild, "meson-private", "cairo.pc");
    if (fs.existsSync(pc)) fs.copyFileSync(pc, path.join(pcOut, "cairo.pc"));
  } else {
    run(ninja, ["-C", cairoBuild, "-j", jobs], { env: cairoEnv });
    run(mesonBin, [...mesonPrefix, "install", "-C", cairoBuild], {
      env: cairoEnv,
    });
  }

  if (!fs.existsSync(path.join(prefix, "lib", "libcairo.a"))) {
    console.error("error: libcairo.a missing after install");
    process.exit(1);
  }
  fs.writeFileSync(
    stamp,
    JSON.stringify(
      {
        pixman: PIXMAN_VER,
        cairo: CAIRO_VER,
        builtAt: new Date().toISOString(),
        platform: process.platform,
        arch: process.arch,
      },
      null,
      2
    ) + "\n"
  );
  console.log("min-cairo installed ->", path.relative(root, prefix));
}

try {
  main();
} catch (e) {
  console.error(e);
  process.exit(1);
}
