#!/usr/bin/env node
/**
 * 将 build 产物打进 prebuilds/<platform>-<arch>/。
 * Windows：拷贝 glib 等 DLL；macOS：拷贝 glib/intl/pcre2 并改写 @loader_path。
 */
"use strict";

const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const root = path.resolve(__dirname, "..");
const platform = process.platform;
const arch = process.env.GERBV_PREBUILD_ARCH || process.arch;
const key = platform + "-" + arch;
const outDir = path.join(root, "prebuilds", key);

const addonCandidates = [
  process.env.GERBV_ADDON_PATH,
  path.join(root, "build", "gerbv_node.node"),
  path.join(root, "build-x86_64", "gerbv_node.node"),
  path.join(root, "build", "Release", "gerbv_node.node"),
  path.join(root, "build", "Debug", "gerbv_node.node"),
].filter(Boolean);

function findAddon() {
  for (const p of addonCandidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function copyFile(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  if (path.resolve(src) === path.resolve(dst)) return;
  try {
    fs.unlinkSync(dst);
  } catch (_) {
    /* ok */
  }
  fs.copyFileSync(src, dst);
  console.log("  +", path.relative(root, dst));
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  if (r.status !== 0) {
    if (opts.allowFail) return r;
    console.error(cmd, args.join(" "), r.stderr || r.stdout);
    process.exit(r.status == null ? 1 : r.status);
  }
  return r;
}

function copyWinRuntimeDlls() {
  const dllNames = [
    // vcpkg-style names
    "glib-2.0-0.dll",
    "gobject-2.0-0.dll",
    "gio-2.0-0.dll",
    "gmodule-2.0-0.dll",
    "intl-8.dll",
    "pcre2-8.dll",
    "iconv-2.dll",
    "ffi-8.dll",
    "zlib1.dll",
    // MSYS2 mingw64 names
    "libglib-2.0-0.dll",
    "libgobject-2.0-0.dll",
    "libgio-2.0-0.dll",
    "libgmodule-2.0-0.dll",
    "libintl-8.dll",
    "libpcre2-8-0.dll",
    "libiconv-2.dll",
    "libffi-8.dll",
    "libstdc++-6.dll",
    "libgcc_s_seh-1.dll",
    "libwinpthread-1.dll",
  ];
  const searchDirs = [];
  if (process.env.VCPKG_ROOT) {
    searchDirs.push(
      path.join(process.env.VCPKG_ROOT, "installed", "x64-windows", "bin"),
      path.join(process.env.VCPKG_ROOT, "installed", "x86-windows", "bin")
    );
  }
  const msys2Root = process.env.MSYS2_ROOT || "C:/msys64";
  searchDirs.push(path.join(msys2Root, "mingw64", "bin"));
  if (process.env.GERBV_RUNTIME_DIR) {
    searchDirs.push(process.env.GERBV_RUNTIME_DIR);
  }
  searchDirs.push(path.join(root, "build"));

  for (const name of dllNames) {
    for (const dir of searchDirs) {
      const p = path.join(dir, name);
      if (fs.existsSync(p)) {
        copyFile(p, path.join(outDir, name));
        break;
      }
    }
  }

  // 递归解析真实依赖，自动覆盖 cairo / pixman / freetype 等新增运行时库。
  const objdump =
    process.env.OBJDUMP ||
    (fs.existsSync(path.join(msys2Root, "mingw64", "bin", "objdump.exe"))
      ? path.join(msys2Root, "mingw64", "bin", "objdump.exe")
      : "objdump");
  const systemDll =
    /^(kernel32|user32|advapi32|shell32|msvcrt|ntdll|ole32|oleaut32|winmm|ws2_32|gdi32|comdlg32|version|imm32|winspool|shlwapi|userenv|crypt32|bcrypt.*|api-ms-win-.*|vcruntime.*|ucrtbase|msvcp.*|msimg32|dwrite|rpcrt4|usp10)\.dll$/i;
  const queue = [path.join(outDir, "gerbv_node.node")];
  const seen = new Set();
  while (queue.length) {
    const file = queue.shift();
    if (!fs.existsSync(file)) continue;
    const r = spawnSync(objdump, ["-p", file], { encoding: "utf8" });
    if (r.status !== 0 || !r.stdout) continue;
    for (const line of r.stdout.split(/\r?\n/)) {
      const m = line.match(/DLL Name:\s*(\S+)/);
      if (!m) continue;
      const name = m[1];
      if (name.toLowerCase() === "node.exe" || systemDll.test(name)) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const bundled = path.join(outDir, name);
      if (fs.existsSync(bundled)) {
        queue.push(bundled);
        continue;
      }
      let found = null;
      for (const dir of searchDirs) {
        const p = path.join(dir, name);
        if (fs.existsSync(p)) {
          found = p;
          break;
        }
      }
      if (found) {
        copyFile(found, bundled);
        queue.push(bundled);
      } else {
        console.warn("  warn: unresolved DLL", name);
      }
    }
  }
}

/**
 * 解析 otool -L 输出中的非系统依赖路径。
 * 对 @loader_path / @rpath 相对引用，尝试按 dylib 所在目录解析。
 */
function otoolDeps(file) {
  const out = run("otool", ["-L", file]).stdout || "";
  const deps = [];
  const baseDir = path.dirname(file);
  for (const line of out.split("\n").slice(1)) {
    const m = line.trim().match(/^(\S+)\s+\(/);
    if (!m) continue;
    let p = m[1];
    if (p.startsWith("/usr/lib/") || p.startsWith("/System/")) continue;
    if (p.startsWith("@executable_path/")) continue;
    if (p.startsWith("@loader_path/") || p.startsWith("@rpath/")) {
      const rel = p.replace(/^@(?:loader_path|rpath)\//, "");
      const searchExtra = (process.env.GERBV_DYLIB_SEARCH || "")
        .split(path.delimiter)
        .filter(Boolean);
      const candidates = [
        path.join(baseDir, rel),
        path.join(baseDir, "..", "lib", rel),
        ...searchExtra.map((d) => path.join(d, path.basename(rel))),
        path.join("/opt/homebrew/lib", path.basename(rel)),
        path.join("/usr/local/lib", path.basename(rel)),
      ];
      let resolved = null;
      for (const c of candidates) {
        if (fs.existsSync(c)) {
          resolved = c;
          break;
        }
      }
      if (!resolved) {
        // brew cellar 模糊查找同名
        const name = path.basename(rel);
        const brew = run(
          "bash",
          ["-lc", `ls /opt/homebrew/Cellar/*/*/lib/${name} 2>/dev/null | head -1`],
          { allowFail: true }
        );
        const hit = (brew.stdout || "").trim();
        if (hit && fs.existsSync(hit)) resolved = hit;
      }
      if (resolved) {
        deps.push(resolved);
      } else {
        console.warn("  warn: unresolved", p, "from", path.basename(file));
      }
      continue;
    }
    if (p.startsWith("@")) continue;
    deps.push(p);
  }
  return deps;
}

/**
 * 打包 macOS 运行时 dylib，并把安装名改成 @loader_path。
 */
function bundleMacDylibs(addonDst) {
  const queue = otoolDeps(addonDst);
  const seen = new Set();
  const bundled = []; // { src, name }

  const seenNames = new Set();
  while (queue.length) {
    const src = queue.shift();
    if (!src || seen.has(src)) continue;
    seen.add(src);
    if (!fs.existsSync(src)) {
      console.warn("  warn: missing dylib", src);
      continue;
    }
    const name = path.basename(src);
    if (name.endsWith(".node")) continue; // 本体已单独拷贝
    // Homebrew 常出现 Cellar/opt 两条路径指向同名 dylib
    if (seenNames.has(name)) continue;
    seenNames.add(name);
    const dst = path.join(outDir, name);
    copyFile(src, dst);
    bundled.push({ src, name, dst });
    for (const d of otoolDeps(src)) {
      if (!seen.has(d)) queue.push(d);
    }
  }

  // 自身 id → @loader_path/name
  for (const b of bundled) {
    run("install_name_tool", ["-id", "@loader_path/" + b.name, b.dst]);
  }

  // 重写 addon 与各 dylib 的依赖引用（-change 对不存在的旧路径会失败，允许忽略）
  const rewriteTargets = [addonDst, ...bundled.map((b) => b.dst)];
  for (const target of rewriteTargets) {
    for (const b of bundled) {
      run(
        "install_name_tool",
        ["-change", b.src, "@loader_path/" + b.name, target],
        { allowFail: true }
      );
      const alt = b.src.replace(/\.(\d+)\.dylib$/, ".dylib");
      if (alt !== b.src) {
        run(
          "install_name_tool",
          ["-change", alt, "@loader_path/" + b.name, target],
          { allowFail: true }
        );
      }
      // 常见 @rpath / @loader_path 引用
      run(
        "install_name_tool",
        ["-change", "@rpath/" + b.name, "@loader_path/" + b.name, target],
        { allowFail: true }
      );
      run(
        "install_name_tool",
        ["-change", "@loader_path/" + b.name, "@loader_path/" + b.name, target],
        { allowFail: true }
      );
      run(
        "install_name_tool",
        ["-change", "@rpath/../lib/" + b.name, "@loader_path/" + b.name, target],
        { allowFail: true }
      );
    }
  }

  // 确保从 .node 所在目录找 dylib（已存在 rpath 时允许失败）
  run("install_name_tool", ["-add_rpath", "@loader_path", addonDst], {
    allowFail: true,
  });

  // 改写装载名后必须重签，否则 SIP/amfid 会直接 SIGKILL（exit 137）
  for (const f of [...bundled.map((b) => b.dst), addonDst]) {
    run("codesign", ["--force", "--sign", "-", f]);
  }

  console.log(
    "  mac runtime:",
    bundled.map((b) => b.name).join(", ") || "(none)"
  );
}

function main() {
  const addon = findAddon();
  if (!addon) {
    console.error("error: gerbv_node.node not found under build/");
    process.exit(1);
  }
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  const addonDst = path.join(outDir, "gerbv_node.node");
  copyFile(addon, addonDst);
  if (platform === "win32") copyWinRuntimeDlls();
  if (platform === "darwin") bundleMacDylibs(addonDst);

  const meta = {
    platform,
    arch,
    key,
    node: process.version,
    modules: process.versions.modules,
    napi: process.versions.napi || null,
    packedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(outDir, "meta.json"), JSON.stringify(meta, null, 2) + "\n");
  console.log("packed prebuilds/" + key);
}

main();
