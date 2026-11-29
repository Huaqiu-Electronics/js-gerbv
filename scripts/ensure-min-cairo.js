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
const prefix = path.join(vendor, "min-cairo-prefix");
const stamp = path.join(prefix, ".ok");
const srcRoot = path.join(vendor, "min-cairo-src");

const PIXMAN_VER = process.env.MIN_PIXMAN_VER || "0.46.4";
const CAIRO_VER = process.env.MIN_CAIRO_VER || "1.18.6";
const PIXMAN_URL =
  process.env.MIN_PIXMAN_URL ||
  `https://cairographics.org/releases/pixman-${PIXMAN_VER}.tar.gz`;
const CAIRO_URL =
  process.env.MIN_CAIRO_URL ||
  `https://cairographics.org/releases/cairo-${CAIRO_VER}.tar.xz`;

function run(cmd, args, opts = {}) {
  console.log("+", cmd, args.join(" "));
  const r = spawnSync(cmd, args, {
    stdio: "inherit",
    shell: false,
    env: { ...process.env, ...opts.env },
    cwd: opts.cwd || root,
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

function findMeson() {
  if (process.env.MESON) return process.env.MESON;
  const w = which("meson");
  if (w) return w;
  const candidates = [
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
  try {
    for (const ent of fs.readdirSync(cache)) {
      if (ent.includes(nameVer) && /\.(tar\.(gz|xz|bz2))$/.test(ent)) {
        out.push(path.join(cache, ent));
      }
    }
    const dl = path.join(cache, "downloads");
    if (fs.existsSync(dl)) {
      for (const ent of fs.readdirSync(dl)) {
        if (ent.includes(nameVer) && /\.(tar\.(gz|xz|bz2))$/.test(ent)) {
          out.push(path.join(dl, ent));
        }
      }
    }
  } catch (_) {
    /* ignore */
  }
  return out;
}

function resolveArchive(kind, ver, preferredName, url) {
  const dest = path.join(srcRoot, preferredName);
  if (fs.existsSync(dest) && fs.statSync(dest).size > 10000) {
    console.log("cached", path.relative(root, dest));
    return dest;
  }
  for (const c of brewCacheCandidates(kind + "-" + ver)) {
    try {
      const real = fs.realpathSync(c);
      if (fs.statSync(real).size > 10000) {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(real, dest);
        console.log("from brew cache", path.basename(real), "->", path.relative(root, dest));
        return dest;
      }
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
        if (fs.statSync(real).size > 10000) {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.copyFileSync(real, dest);
          console.log("from brew cache", path.basename(real));
          return dest;
        }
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
  if (archive.endsWith(".tar.xz")) {
    run("tar", ["-xJf", archive, "-C", destDir]);
  } else {
    run("tar", ["-xzf", archive, "-C", destDir]);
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

  if (process.platform === "win32") {
    console.warn(
      "warn: min-cairo static build not automated on Windows; using system cairo"
    );
    return;
  }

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

  const { cmd: mesonBin, prefix: mesonPrefix } = mesonCmd(meson);
  const jobs = String(Math.max(2, (os.cpus() || []).length || 2));

  // --- pixman static ---
  const pixmanBuild = path.join(srcRoot, "pixman-build");
  fs.rmSync(pixmanBuild, { recursive: true, force: true });
  run(mesonBin, [
    ...mesonPrefix,
    "setup",
    pixmanBuild,
    pixmanSrc,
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

  let pcPath = path.join(prefix, "lib", "pkgconfig");
  if (which("brew")) {
    const pngRoot = spawnSync("brew", ["--prefix", "libpng"], {
      encoding: "utf8",
    })
      .stdout.trim();
    if (pngRoot) {
      const pngPc = path.join(pngRoot, "lib", "pkgconfig");
      if (fs.existsSync(pngPc)) pcPath = pcPath + path.delimiter + pngPc;
    }
  }
  // system /usr paths often already on PKG_CONFIG_PATH
  process.env.PKG_CONFIG_PATH = pkgConfigPathJoin(pcPath);

  // --- cairo static, image+png only ---
  const cairoBuild = path.join(srcRoot, "cairo-build");
  fs.rmSync(cairoBuild, { recursive: true, force: true });
  const cairoOpts = [
    "setup",
    cairoBuild,
    cairoSrc,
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
  // macOS: quartz uses system frameworks (no extra dylibs in prebuild)
  if (process.platform === "darwin") {
    cairoOpts.push("-Dquartz=enabled");
  } else {
    cairoOpts.push("-Dquartz=disabled");
  }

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
  run(ninja, ["-C", cairoBuild, "-j", jobs], { env: cairoEnv });
  run(mesonBin, [...mesonPrefix, "install", "-C", cairoBuild], {
    env: cairoEnv,
  });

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
