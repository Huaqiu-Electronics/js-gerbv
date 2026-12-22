"""核对 KiCad1000 分板报告所引用的带往返切口 FreePoly 闪绘。只读，独立于转换和打分。"""

import argparse
import json
import re
from collections import Counter
from decimal import Decimal
from pathlib import Path


def bridged_outline(body):
    # 仅接受 KiCad 与 js-gerbv 的单条 outline 宏，保留每条非零边。
    fields = re.sub(r"\s+", "", body).removesuffix("*").split(",")
    if fields[:2] != ["4", "1"] or fields[-1] != "$1" or len(fields) != 2 * int(fields[2]) + 6:
        raise ValueError("不支持的 FreePoly 格式")
    points = list(zip(map(Decimal, fields[3:-1:2]), map(Decimal, fields[4:-1:2])))
    if points[0] != points[-1]:
        raise ValueError("未闭合的 FreePoly")
    ring = [p for i, p in enumerate(points) if p != points[i - 1]]
    edges = set(zip(ring, ring[1:] + ring[:1]))
    if not any((b, a) in edges for a, b in edges):
        return None

    def canonical(seq):
        first = min(seq)
        return min(tuple(seq[i:] + seq[:i]) for i, p in enumerate(seq) if p == first)

    return min(canonical(ring), canonical(ring[::-1]))


def flashes(text):
    """仅处理两种导出器产生的毫米制、绝对坐标、六位小数 Gerber。"""
    if "%MOMM*%" not in text or not re.search(r"%FSLAX\d6Y\d6\*%", text):
        raise ValueError("坐标格式不符")
    macros = {name: bridged_outline(body) for name, body in
              re.findall(r"%AM(FreePoly\d+)\*([^%]*)%", text)}
    tools = {}
    definitions = re.findall(r"%ADD(\d+)(FreePoly\d+),([^*]+)\*%", text)
    for code, name, angle in definitions:
        if macros[name]:
            tools[code] = (Decimal(angle), macros[name])
    if (text.count("%AMFreePoly") != len(macros)
            or len(re.findall(r"%ADD\d+FreePoly", text)) != len(definitions)):
        raise ValueError("无法完整解析 FreePoly")
    counts = Counter()
    tool = None
    for line in text.splitlines():
        select = re.fullmatch(r"(?:G54)?D([1-9]\d+)\*", line)
        if select:
            tool = select[1]
        if line.endswith("D03*") and tool is None:
            raise ValueError("闪绘前未找到光圈选择命令")
        if tool in tools and line.endswith("D03*"):
            pos = re.fullmatch(r"(?:G01)?X(-?\d+)Y(-?\d+)D03\*", line)
            if not pos:
                raise ValueError("无法解析闪绘位置 " + line)
            counts[int(pos[1]), int(pos[2]), tools[tool]] += 1
    return counts


def audit(root, seq):
    board, = root.glob(seq + "_*")
    results = {}
    for tag in ("lite", "v5"):
        data = json.loads((board / "compare_by_layer" / f"result_{tag}.json").read_text())
        rows = [r for r in data["rows"] if r["label"].endswith(".Cu")]
        results[tag] = {r["label"]: r for r in rows}
        if not rows or len(results[tag]) != len(rows):
            raise ValueError(f"{seq} {tag} 铜层缺失或重复")
    if results["lite"].keys() != results["v5"].keys():
        raise ValueError(f"{seq} 两路铜层不同")
    for layer, row in results["lite"].items():
        ref = row["ref"]
        gold = flashes((board / "Gerber" / ref).read_text())
        matches = {}
        for tag, layers in results.items():
            item = layers[layer]
            if item["ref"] != ref or item.get("error") or item.get("missingExport"):
                raise ValueError(f"{seq} {layer} {tag} 参考不一致或导出失败")
            path = root / "_dual_work" / board.name / ("gerber_" + tag) / item["exp"]
            out = flashes(path.read_text())
            matches[tag] = (sum((gold & out).values()), sum((out - gold).values()))
        if gold or any(extra for _, extra in matches.values()):
            yield seq, layer, sum(gold.values()), matches


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("boards", nargs="+")
    args = parser.parse_args()
    total = 0
    ok = True
    print("板号 层 参考 Lite匹配 Lite多出 V5匹配 V5多出")
    for seq in args.boards:
        for _, layer, n, matches in audit(args.root, seq):
            print(seq, layer, n, *matches["lite"], *matches["v5"])
            total += n
            ok &= all(pair == (n, 0) for pair in matches.values())
    if not total:
        raise SystemExit("没有可核对的参考闪绘")
    print(f"合计 {total} 个带切口闪绘")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
