"""只读诊断原片和四路输出中十进制相同、像素截断却不同的轴向区域边。"""
import argparse
from decimal import Decimal
from importlib import import_module
import json
from pathlib import Path

compare = import_module("ad1000-compare")
check = import_module("ad1000-report").check


def edges(parser):
    check(parser.unit in ("mm", "inch"), "unknown length unit")
    scale = Decimal("25.4") if parser.unit == "inch" else Decimal(1)

    def mm(value):
        return Decimal(str(value)) * scale

    result = {}
    for region in parser.regions:
        for ring in region.contours:
            for (x, y), (u, v) in zip(ring, ring[1:] + ring[:1]):
                if (x == u) == (y == v):
                    continue
                # 两个端点、方向轴和极性都精确相同才比较。同一边反向遍历不影响匹配。
                axis, pos, a, b = ("x", x, y, v) if x == u else ("y", y, x, u)
                key = (axis, mm(pos), mm(min(a, b)), mm(max(a, b)), region.polarity)
                result[key] = pos * float(scale)
    return result


def mismatches(native, actual, bounds, dpi):
    left, _, _, top = bounds
    ref, out = edges(native), edges(actual)
    for key in sorted(ref.keys() & out.keys()):
        axis, pos, lo, hi, polarity = key
        a, b = [(v - left if axis == "x" else top - v) * (dpi / 25.4)
                for v in (ref[key], out[key])]
        if int(a) != int(b):
            yield dict(axis=axis, positionMm=str(pos), spanMm=[str(lo), str(hi)],
                       polarity=polarity, nativePx=a, outputPx=b)


def audit(folder, boards, board, film):
    check(board in {p.name for p in boards.iterdir() if p.is_dir()}, "invalid board")
    summary = json.loads((folder / "summary.json").read_text())
    check(summary["dpi"] == 2540, "expected 2540 DPI")
    check(summary["comparator"] == compare.digest(Path(compare.viewer.__file__)), "comparator changed")
    records = summary["boards"][board]
    _, path, name = compare.native_layers(boards / board / "Gerber", False)[film]
    viewer = compare.viewer
    ref = viewer.GerberParser(str(path))
    ref.parse()
    hashes = {}
    for route in compare.ROUTES:
        record = records[route]
        values = record["films"][film]
        output = folder / board / route / name
        check(compare.digest(path) == values["native"] and compare.digest(output) == values["out"],
              f"{board}/{film}/{route} file changed")
        meta = record["meta"]["meta"]
        origin = tuple(meta["altium_sheet_" + k + "_mm"] for k in "xy")
        key = (values["out"], origin)
        if key not in hashes:
            out = viewer.GerberParser(str(output))
            out.parse()
            compare.apply_origin(out, *origin)
            boxes = [viewer._bbox_to_mm(p.get_bounding_box(), p.unit) for p in (ref, out)]
            bounds = [fn(seq) for seq, fn in zip(zip(*boxes), (min, min, max, max))]
            hashes[key] = dict(routes=[], boundsMm=bounds,
                               edges=list(mismatches(ref, out, bounds, summary["dpi"])))
        hashes[key]["routes"].append(route)
    return list(hashes.values())


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--boards", type=Path, default=compare.DEFAULT_BOARDS)
    cli.add_argument("folder", type=Path)
    cli.add_argument("board")
    cli.add_argument("films", nargs="+")
    args = cli.parse_args()
    print(json.dumps({k: audit(args.folder, args.boards, args.board, k) for k in args.films}))
