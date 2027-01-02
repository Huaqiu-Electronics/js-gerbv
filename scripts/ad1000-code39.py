"""离线审计反白 Code 39 的轴对齐区域。仅读取 Gerber，不向导入器传递内容。"""
import argparse
from collections import defaultdict
from importlib import import_module
import json
from pathlib import Path

compare = import_module("ad1000-compare")
ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%*"
# ISO/IEC 16388。每个符号从高位到低位依次为九根条、空的宽窄标志。
PATTERNS = (
    0x034, 0x121, 0x061, 0x160, 0x031, 0x130, 0x070, 0x025, 0x124, 0x064,
    0x109, 0x049, 0x148, 0x019, 0x118, 0x058, 0x00D, 0x10C, 0x04C, 0x01C,
    0x103, 0x043, 0x142, 0x013, 0x112, 0x052, 0x007, 0x106, 0x046, 0x016,
    0x181, 0x0C1, 0x1C0, 0x091, 0x190, 0x0D0, 0x085, 0x184, 0x0C4, 0x0A8,
    0x0A2, 0x08A, 0x02A, 0x094,
)
SYMBOLS = {format(k, "09b"): ch for k, ch in zip(PATTERNS, ALPHABET)}


def decode(edges, mirrored, grid_nm):
    """输入有序的整数纳米边界。仅接受完整、宽窄比为 2 的符号串。"""
    if len(edges) < 30 or len(edges) % 10:
        return
    units = 13 * (len(edges) // 10) - 1
    span = edges[-1] - edges[0]
    if span <= 0:
        return
    bits = ""
    # 两个相邻端点各有一格的量化范围。宽窄解必须唯一，不能舍弃无法解释的边。
    for a, b in zip(edges, edges[1:]):
        choices = [w for w in (1, 2) if abs((b-a)*units - w*span) <= 2*grid_nm*units]
        if b <= a or len(choices) != 1:
            return
        bits += str(choices[0]-1)
    if mirrored:
        bits = bits[::-1]
    if "1" in bits[9::10]:
        return
    try:
        text = "".join(SYMBOLS[bits[i:i+9]] for i in range(0, len(bits), 10))
    except KeyError:
        return
    if text[0] == text[-1] == "*" and "*" not in text[1:-1]:
        return dict(symbols=text, bars=len(edges)//2, modules=units)


def audit(path, mirrored, grid_nm):
    parser = compare.viewer.GerberParser(str(path))
    parser.parse()
    scale = 25400000 if parser.unit == "inch" else 1000000
    rows = defaultdict(list)
    for region in parser.regions:
        if len(region.contours) != 1:
            continue
        ring = [(round(x*scale), round(y*scale)) for x, y in region.contours[0]]
        if len(ring) > 1 and ring[0] == ring[-1]:
            ring.pop()
        if len(ring) != 4 or len(set(ring)) != 4:
            continue
        x, y = zip(*ring)
        if len(set(x)) != 2 or len(set(y)) != 2:
            continue
        if any(a != c and b != d for (a, b), (c, d) in zip(ring, ring[1:] + ring[:1])):
            continue
        rows[min(y), max(y), region.polarity].extend((min(x), max(x)))
    for (lo, hi, pol), values in rows.items():
        # 原片可直接清除条，导出的正片也可绘制条之间的空。后者首尾各留一段底色。
        edges = sorted(values)
        if pol == "D":
            edges = edges[1:-1]
        item = decode(edges, mirrored, grid_nm)
        if item:
            yield dict(**item, y_nm=[lo, hi], polarity=pol)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--mirrored", action="store_true")
    cli.add_argument("--grid-nm", type=int, default=254)
    cli.add_argument("files", type=Path, nargs="+")
    args = cli.parse_args()
    if args.grid_nm <= 0:
        cli.error("grid must be positive")
    for file in args.files:
        print(json.dumps(dict(file=file.name, sha256=compare.digest(file),
                              groups=list(audit(file, args.mirrored, args.grid_nm)))))
