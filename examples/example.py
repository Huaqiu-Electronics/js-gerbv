#!/usr/bin/env python3
"""js-gerbv 简易示例（更完整的 Python 演示在 hqpcb-lite：samples/demo_gerbv_png.py）。

用法：
  python3 examples/example.py
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    node = shutil.which("node")
    if not node:
        print("error: node not found", file=sys.stderr)
        return 1
    out_dir = Path(__file__).with_name("out")
    out_dir.mkdir(parents=True, exist_ok=True)
    index_js = ROOT / "index.js"
    wrapper = f"""
const fs = require("fs");
const path = require("path");
const gerbv = require({json.dumps(str(index_js))});
const outDir = {json.dumps(str(out_dir.resolve()))};
const img = gerbv.createImage({{ unit: "mm", precision: 6 }});
img.setLayerColor("#c9a227");
img.createPolyline(0, 0, 0.3).addPolylineLine(20, 0).endPolyline();
img.setNetColor("#40c463");
img.addFlashCircle(10, 5, 2);
img.setNetColor(null);
fs.mkdirSync(outDir, {{ recursive: true }});
fs.writeFileSync(path.join(outDir, "demo.png"), img.exportPng({{
  dpi: 120,
  region: {{ x: -1, y: -1, width: 22, height: 10 }},
  padding: 16,
  background: "#102a43",
}}));
console.log("wrote", path.join(outDir, "demo.png"));
"""
    r = subprocess.run([node, "-e", wrapper], cwd=str(ROOT), capture_output=True, text=True)
    if r.returncode != 0:
        sys.stderr.write(r.stderr or r.stdout or "failed\n")
        return r.returncode or 1
    sys.stdout.write(r.stdout)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
