"use strict";

// 离线核对未声明启用的全板阻焊规则的二进制工程。另一种格式只作证据，不能用于补值。
const fs = require("node:fs");
const path = require("node:path");

function audit() {
  const v5 = path.resolve(__dirname, "../../PCB_V5");
  const root = process.argv[2] || path.join(v5, "temp-samples/Altium_PCB_Gerber_1000/Altium_1000/boards");
  const dist = process.env.AD1000_DIST || path.join(v5, "lite/dist");
  const { AltiumCfb } = require(path.resolve(dist, "src/altium/cfb"));
  const { parseAltiumRules, fillAltiumRuleFromProps } = require(path.resolve(dist, "src/altium/ruleScan"));
  const { parseProps } = require(path.resolve(dist, "src/altium/util"));
  const ids = fs.readdirSync(root).filter(id => /^AD\d{4}$/.test(id)).sort();
  const missing = {}, different = [];
  for (const id of ids) {
    const file = path.join(root, id, id);
    const doc = new AltiumCfb();
    doc.open(file + ".PcbDoc");
    const rules = [];
    parseAltiumRules(doc.stream("Rules6/Data"), rules, null);
    const masks = rules.filter(r => r.kind.toUpperCase() === "SOLDERMASKEXPANSION");
    if (masks.some(r => r.enabled && r.scopeAll)) continue;
    const header = doc.stream("Rules6/Header");
    const binary = masks.map(({ name, scope1, enabled, gapMm }) => ({ name, scope1, enabled, gapMm }));
    // ASCII 同时有 Rule 和 DXPRule，只计保留正式作用域的 DXPRule。
    const text = fs.readFileSync(file + "_ASCII.PcbDoc", "latin1");
    let ascii = 0;
    const enabled = [];
    for (const [line] of text.matchAll(/^\|?RECORD=DXPRule\|[^\r\n]*/gm)) {
      ascii++;
      const props = parseProps(line), rule = {};
      if (fillAltiumRuleFromProps(props, rule) && rule.kind.toUpperCase() === "SOLDERMASKEXPANSION"
          && rule.enabled && rule.scopeAll) {
        enabled.push([rule.name, props.get("UNIQUEID"), props.get("EXPANSION")]);
      }
    }
    missing[id] = { rules6: header.length >= 4 ? header.readUInt32LE(0) : 0, binary, ascii, enabled };
    if (enabled.length) different.push(id);
  }
  console.log(JSON.stringify({ scanned: ids.length, missing, different }));
}

if (require.main === module) audit();
