#!/usr/bin/env python3
"""调用 examples/example.js，生成全部示例输出。

用法：
  python3 examples/example.py [outDir]
"""

from __future__ import annotations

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
    script = ROOT / "examples" / "example.js"
    out = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else ROOT / "examples" / "out"
    r = subprocess.run([node, str(script), str(out)], cwd=str(ROOT))
    return r.returncode


if __name__ == "__main__":
    raise SystemExit(main())
