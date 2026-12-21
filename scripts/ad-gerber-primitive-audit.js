#!/usr/bin/env node
/**
 * Compare Altium gold Gerber primitives with all four exported paths.
 * Usage: node scripts/ad-gerber-primitive-audit.js <sample-root> AD046 AD073 ...
 * Counts are exact RS-274X operations, not an image or geometry fallback.
 */
const fs = require('fs');
const path = require('path');

const [root, ...boards] = process.argv.slice(2);
if (!root || !boards.length) {
  console.error('Usage: node scripts/ad-gerber-primitive-audit.js <sample-root> AD046 ...');
  process.exit(2);
}

function counts(file) {
  if (!fs.existsSync(file)) return null;
  const source = fs.readFileSync(file, 'utf8');
  return ['D01', 'D03', 'G36'].map((op) =>
    (source.match(new RegExp(`(?:^|[\\r\\n])[^\\r\\n]*${op}\\*`, 'g')) || []).length);
}

console.log('| Board | Layer | Path | D01 | D03 | G36 |');
console.log('|---|---|---|---:|---:|---:|');
for (const board of boards) {
  const gerber = path.join(root, board, 'Gerber');
  for (const [side, layer] of [['Top', 'F Silk'], ['Bot', 'B Silk']]) {
    const files = [
      ['gold', path.join(gerber, `Board_Legend_${side}.gbr`)],
      ...['lite', 'v5', 'lite_ascii', 'v5_ascii'].map((route) =>
        [route, path.join(gerber, route, side === 'Top' ? 'SilkTop.GTO' : 'SilkBottom.GBO')]),
    ];
    for (const [route, file] of files) {
      const value = counts(file);
      console.log(`| ${board} | ${layer} | ${route} | ${value ? value.join(' | ') : 'missing | missing | missing'} |`);
    }
  }
}
