"use strict";

const fs = require("fs");
const path = require("path");

const BG = "#102a43";
const DPI = 1500;

/**
 * @typedef {{
 *   title: string,
 *   expect: string[],
 *   checks?: {
 *     g36?: number|{min?:number,max?:number},
 *     noLpc?: boolean,
 *     mustInclude?: string[],
 *     mustExclude?: string[],
 *     addCount?: number|{min?:number,max?:number},
 *     pngMagic?: boolean,
 *     drillTools?: boolean,
 *   }
 * }} ExpectedSpec
 */

/**
 * @param {string} gbr
 * @param {ExpectedSpec} spec
 */
function verifyGbr(gbr, spec) {
  /** @type {{ok:boolean, name:string, detail?:string}[]} */
  const results = [];
  const c = spec.checks || {};

  if (c.g36 != null) {
    const n = (gbr.match(/G36\*/g) || []).length;
    if (typeof c.g36 === "number") {
      results.push({
        ok: n === c.g36,
        name: "g36",
        detail: `expected ${c.g36}, got ${n}`,
      });
    } else {
      const min = c.g36.min != null ? c.g36.min : 0;
      const max = c.g36.max != null ? c.g36.max : Infinity;
      results.push({
        ok: n >= min && n <= max,
        name: "g36",
        detail: `expected [${min},${max}], got ${n}`,
      });
    }
  }

  if (c.noLpc) {
    const has = gbr.includes("%LPC*%");
    results.push({
      ok: !has,
      name: "noLpc",
      detail: has ? "found %LPC*%" : "ok",
    });
  }

  if (c.mustInclude) {
    for (const s of c.mustInclude) {
      results.push({
        ok: gbr.includes(s),
        name: "mustInclude:" + s,
        detail: gbr.includes(s) ? "ok" : "missing",
      });
    }
  }

  if (c.mustExclude) {
    for (const s of c.mustExclude) {
      results.push({
        ok: !gbr.includes(s),
        name: "mustExclude:" + s,
        detail: gbr.includes(s) ? "present" : "ok",
      });
    }
  }

  if (c.addCount != null) {
    const n = (gbr.match(/%ADD\d+/g) || []).length;
    if (typeof c.addCount === "number") {
      results.push({
        ok: n === c.addCount,
        name: "addCount",
        detail: `expected ${c.addCount}, got ${n}`,
      });
    } else {
      const min = c.addCount.min != null ? c.addCount.min : 0;
      const max = c.addCount.max != null ? c.addCount.max : Infinity;
      results.push({
        ok: n >= min && n <= max,
        name: "addCount",
        detail: `expected [${min},${max}], got ${n}`,
      });
    }
  }

  if (c.drillTools) {
    results.push({
      ok: /T\d+C/.test(gbr) || /T\d+\n/.test(gbr),
      name: "drillTools",
      detail: "Excellon tool defs",
    });
  }

  return results;
}

/**
 * @param {Buffer} pngBuf
 * @param {ExpectedSpec} spec
 */
function verifyPng(pngBuf, spec) {
  /** @type {{ok:boolean, name:string, detail?:string}[]} */
  const results = [];
  const c = spec.checks || {};
  if (c.pngMagic !== false) {
    const ok =
      Buffer.isBuffer(pngBuf) &&
      pngBuf.length >= 8 &&
      pngBuf[0] === 0x89 &&
      pngBuf[1] === 0x50;
    results.push({
      ok,
      name: "pngMagic",
      detail: ok ? "PNG" : "not PNG",
    });
  }
  return results;
}

/**
 * @param {string} outRoot
 */
function createCtx(outRoot) {
  fs.mkdirSync(outRoot, { recursive: true });
  /** @type {string[]} */
  const wrote = [];
  /** @type {object[]} */
  const expectedIndex = [];
  let failedChecks = 0;

  /**
   * @param {string} category
   * @param {string} name
   * @param {Buffer|string} buf
   */
  function save(category, name, buf) {
    const dir = path.join(outRoot, category);
    fs.mkdirSync(dir, { recursive: true });
    const p = path.join(dir, name);
    fs.writeFileSync(p, buf);
    wrote.push(p);
    return p;
  }

  /**
   * @param {*} img
   * @param {object} region
   * @param {number} [dpi]
   */
  function png(img, region, dpi = DPI) {
    return img.exportPng({
      dpi,
      region,
      padding: 200,
      background: BG,
    });
  }

  /**
   * 写出 .gbr + .png + .expected.json（含预期说明与校验结果）
   * @param {string} category
   * @param {string} stem
   * @param {*} img
   * @param {object} region
   * @param {ExpectedSpec} expected
   */
  function savePair(category, stem, img, region, expected) {
    if (!expected || !expected.title) {
      throw new Error(`savePair(${category}/${stem}): expected spec required`);
    }
    const gbrBuf = img.exportRs274x();
    const pngBuf = png(img, region);
    const gbrText = gbrBuf.toString("utf8");

    save(category, stem + ".gbr", gbrBuf);
    save(category, stem + ".png", pngBuf);

    const checkResults = [
      ...verifyGbr(gbrText, expected),
      ...verifyPng(pngBuf, expected),
    ];
    const allOk = checkResults.every((r) => r.ok);
    if (!allOk) failedChecks += checkResults.filter((r) => !r.ok).length;

    const payload = {
      category,
      stem,
      title: expected.title,
      expect: expected.expect,
      checks: expected.checks || {},
      files: {
        gbr: stem + ".gbr",
        png: stem + ".png",
      },
      verify: {
        ok: allOk,
        results: checkResults,
      },
    };
    save(
      category,
      stem + ".expected.json",
      Buffer.from(JSON.stringify(payload, null, 2) + "\n", "utf8")
    );
    expectedIndex.push(payload);
    return payload;
  }

  /**
   * 非 gbr+png 对（如 drill / layers）也写预期。
   * @param {string} category
   * @param {string} stem
   * @param {ExpectedSpec} expected
   * @param {{ gbrText?: string, pngBuf?: Buffer, extraFiles?: string[] }} artifacts
   */
  function saveExpected(category, stem, expected, artifacts) {
    const arts = artifacts || {};
    /** @type {{ok:boolean, name:string, detail?:string}[]} */
    const checkResults = [];
    if (arts.gbrText) checkResults.push(...verifyGbr(arts.gbrText, expected));
    if (arts.pngBuf) checkResults.push(...verifyPng(arts.pngBuf, expected));
    const allOk = checkResults.length === 0 || checkResults.every((r) => r.ok);
    if (!allOk) failedChecks += checkResults.filter((r) => !r.ok).length;

    const payload = {
      category,
      stem,
      title: expected.title,
      expect: expected.expect,
      checks: expected.checks || {},
      files: {
        extra: arts.extraFiles || [],
      },
      verify: {
        ok: allOk,
        results: checkResults,
      },
    };
    save(
      category,
      stem + ".expected.json",
      Buffer.from(JSON.stringify(payload, null, 2) + "\n", "utf8")
    );
    expectedIndex.push(payload);
    return payload;
  }

  function writeIndex() {
    const md = [];
    md.push("# 示例预期索引");
    md.push("");
    md.push("由 `node examples/example.js` 生成。每个用例旁有 `.expected.json`。");
    md.push("");
    let cur = "";
    for (const e of expectedIndex) {
      if (e.category !== cur) {
        cur = e.category;
        md.push(`## ${cur}`);
        md.push("");
      }
      const mark = e.verify && e.verify.ok ? "PASS" : "FAIL";
      md.push(`### ${e.stem} — ${e.title} [${mark}]`);
      md.push("");
      for (const line of e.expect) md.push(`- ${line}`);
      md.push("");
    }
    const mdPath = path.join(outRoot, "EXPECTED.md");
    fs.writeFileSync(mdPath, md.join("\n"));
    wrote.push(mdPath);
    const idxPath = path.join(outRoot, "expected-index.json");
    fs.writeFileSync(idxPath, JSON.stringify(expectedIndex, null, 2) + "\n");
    wrote.push(idxPath);
  }

  return {
    outRoot,
    wrote,
    expectedIndex,
    get failedChecks() {
      return failedChecks;
    },
    save,
    png,
    savePair,
    saveExpected,
    writeIndex,
    BG,
    DPI,
  };
}

module.exports = { createCtx, BG, DPI, verifyGbr, verifyPng };
