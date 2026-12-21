#!/usr/bin/env python3
"""Pack the upstream KiCad Newstroke table and preserve its license notices."""

import argparse
import gzip
import json
import re
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="KiCad common/newstroke_font.cpp")
    args = parser.parse_args()
    source = args.source.read_text(encoding="utf-8")
    notice, _, body = source.partition("const char* const newstroke_font[] =")
    if not body:
        parser.error("newstroke_font array not found")
    table = body.split("};", 1)[0]
    table = re.sub(r"/\*.*?\*/", "", table, flags=re.S).strip().removeprefix("{")
    glyphs = []
    for line in table.splitlines():
        if not line.strip():
            continue
        entry = re.fullmatch(r'\s*("(?:[^"\\]|\\["\\])*")\s*,\s*', line)
        if not entry:
            parser.error(f"unexpected glyph initializer: {line}")
        glyph = json.loads(entry[1])
        if len(glyph) < 2 or len(glyph) % 2 or not glyph.isascii():
            parser.error(f"invalid Newstroke coordinate pairs: {line}")
        glyphs.append(glyph)
    if not glyphs or glyphs[0] != "JZ":
        parser.error("the table must begin with the standard U+0020 space glyph")

    lib = Path(__file__).resolve().parents[1] / "lib"
    data = "\n".join(glyphs).encode("ascii")
    (lib / "kicad-newstroke.txt.gz").write_bytes(gzip.compress(data, mtime=0))
    (lib / "kicad-newstroke.NOTICE").write_text(
        notice.split("#include", 1)[0].strip() + "\n", encoding="utf-8"
    )
    print(f"Packed {len(glyphs)} glyphs from U+0020 through U+{len(glyphs) + 31:04X}")


if __name__ == "__main__":
    main()
