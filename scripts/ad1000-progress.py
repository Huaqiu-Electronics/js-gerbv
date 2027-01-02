"""按 EXTREP 重算四路 2540 DPI 累计覆盖，逐板区分单轮全层和跨轮记录。"""
import argparse
from collections import Counter, defaultdict
import csv
from importlib import import_module
import json
import math
from pathlib import Path

report = import_module("ad1000-report")
compare, check = report.compare, report.check
SILK = {"GTO", "GBO"}
REPORTS = Path(__file__).resolve().parents[1] / "reports"


def batches(folder, through):
    # 首轮额外的 pre 是旧导出快照，不属于四条导入通路。
    first = folder / "ad1000-layers.json"
    paths = {1: first}
    for path in folder.glob("ad1000-round[0-9]*.json"):
        number = int(path.stem.split("round")[1])
        check(number not in paths, f"duplicate round {number}")
        paths[number] = path
    comparator = compare.digest(Path(compare.viewer.__file__))
    for number, path in sorted(paths.items()):
        if number > through:
            break
        data = json.loads(path.read_text())
        check(data["comparator"] == comparator, f"{path} comparator mismatch")
        if number == 1:
            check(data["dpi"] == 2540, f"{path} dpi mismatch")
            yield number, {i: x["routes"] for i, x in data["boards"].items()}
            continue
        check(data["limits2540"] == report.LIMITS, f"{path} threshold mismatch")
        for scope, group in report.measurements(data):
            if scope != "triage508":
                yield number, group


def history(boards, folder, through):
    # 以整个板层的四路为单位，按轮次覆盖。保留最后一次同批次测齐所有层的轮号。
    latest = defaultdict(dict)
    full = {}
    inputs, natives = {}, {}
    for n, batch in batches(folder, through):
        for board, group in batch.items():
            path = boards / board
            if board not in natives:
                natives[board] = compare.native_layers(path / "Gerber", False)
                inputs[board] = {a: compare.digest(path / (board + a + ".PcbDoc")) for a in ("", "_ASCII")}
            keys = set(group["lite"]["films"])
            check(keys and keys <= natives[board].keys(), f"R{n} {board} unexpected film")
            if keys == natives[board].keys():
                full[board] = n
            for route in compare.ROUTES:
                run = group[route]
                meta = run["meta"]
                label = f"R{n} {board}/{route}"
                check(meta["id"] == board and meta["route"] == route and not meta["bad"], label)
                check(meta["input"] == inputs[board]["_ASCII" if route.endswith("_ascii") else ""],
                      label + " input changed")
                check(keys == run["films"].keys() and "error" not in run, label + " film set")
            for key in keys:
                films = {r: group[r]["films"][key] for r in compare.ROUTES}
                for film in films.values():
                    check("error" not in film and math.isfinite(film["sig"]) and film["sig"] >= 0
                          and (film["out"] or film.get("empty")), f"R{n} {board}/{key} invalid")
                old = latest[board].get(key)
                native = old[1]["lite"]["native"] if old else compare.digest(natives[board][key][1])
                check(all(f["native"] == native for f in films.values()), f"R{n} {board}/{key} changed")
                check(not old or old[0] < n or old[1] == films, f"R{n} {board}/{key} ambiguous")
                latest[board][key] = n, films
    return latest, full


def collect(boards, latest, full):
    ids = sorted(p.name for p in boards.glob("AD[0-9][0-9][0-9][0-9]") if p.is_dir())
    check(latest.keys() <= set(ids), "board missing from sample tree")
    for board in ids:
        expected = set(compare.native_layers(boards / board / "Gerber", False))
        records = latest.get(board, {})
        over, missing = [], []
        for key, (_, films) in sorted(records.items()):
            limit = report.LIMITS.get(key, report.LIMITS["others"])
            if any(f["sig"] > limit for f in films.values()):
                over.append(key)
            if any(not f["out"] for f in films.values()):
                missing.append(key)

        def status(required):
            if not required <= records.keys():
                return "incomplete"
            return "over" if required.intersection(over) else "within"

        rounds = sorted({n for n, _ in records.values()})
        yield dict(board=board, expected=len(expected), measured=len(records),
                   latest_round=max(rounds, default=""), last_full_round=full.get(board, ""),
                   silk=status(SILK), all_layers=status(expected), over="|".join(over),
                   missing_empty="|".join(missing), unmeasured="|".join(sorted(expected - records.keys())),
                   film_rounds="|".join(f"{k}={records[k][0]}" for k in sorted(records)))


def markdown(rows, through, csv_name):
    """与 CSV 共用经四路校验的记录，面积和出片完整性分别计数。"""
    measured = sum(int(r["measured"]) for r in rows)
    total = sum(int(r["expected"]) for r in rows)
    coverage = measured / total if total else 0
    full = sum(bool(r["last_full_round"]) for r in rows)
    strict = sum(r["all_layers"] == "within" and not r["missing_empty"] for r in rows)
    silk = sum(r["silk"] == "within" and not SILK.intersection(r["missing_empty"].split("|")) for r in rows)
    lines = [
        "# AD1000 千板整体进度", "",
        f"截至第 {through} 轮，四路已测 **{measured} / {total} 个制造板层（{coverage:.2%}）**。"
        f"{len(rows)} 块板中，**{strict} 块全层面积达标且无缺片**。", "",
        f"[第 {through} 轮回归报告](../REPORT_AD1000_{through}.md) · "
        f"[逐层比较数据](ad1000-round{through}.csv) · [原始进度 CSV]({csv_name})", "",
        "## 四路累计结果", "",
        "| 范围 | 测齐 | 面积达标 | 达标且无缺片 | 测齐但超限 | 缺测 |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    for title, field, count in [("全部制造层", "all_layers", strict), ("双面丝印", "silk", silk)]:
        c = Counter(r[field] for r in rows)
        lines.append(f"| {title} | {c['within'] + c['over']} | {c['within']} | {count} | {c['over']} | {c['incomplete']} |")
    lines.extend([
        "", f"每个板层取最近一次四路测齐的记录。{full} 块板曾在同一批次测齐全部制造层，其他板的累计结果可能来自多个轮次。", "",
        "四路分别为 Lite 二进制、Lite ASCII、V5 二进制和 V5 ASCII。以样例目录的 Gerber 原片为基准，"
        f"按 2540 DPI 计算显著异或面积。丝印限值为 {report.LIMITS['GTO']} mm²，"
        f"其余制造层为 {report.LIMITS['others']} mm²。任一路超限，该层即超限。", "",
        "## 尚未测齐的板", "",
    ])
    incomplete = [r for r in rows if r["unmeasured"]]
    if incomplete:
        lines.extend(["| 板号 | 已测 / 应测 | 缺测层 |", "|---|---:|---|"])
        for r in incomplete:
            lines.append(f"| {r['board']} | {r['measured']} / {r['expected']} | {r['unmeasured'].replace('|', '、')} |")
    else:
        lines.append("全部测齐。")
    lines.extend([
        "", "## 逐板明细", "",
        "“丝印”和“全层”显示面积判定。“缺空片”表示原片为空且至少一路未输出，单独列出。"
        "“缺测”表示还没有完整四路记录，已测层中超限的层仍列在“超限层”。", "",
        "“最近 / 全测”依次为最近有测量的轮次和最近一次同批测齐全层的轮次。R 表示回归轮次，— 表示无对应记录。", "",
    ])
    sections = {}
    for start in range(0, len(rows), 100):
        batch = rows[start:start + 100]
        sections[batch[0]["board"] + "-" + batch[-1]["board"]] = batch
    links = [f"[{name}](#{name.lower()})" for name in sections]
    for start in range(0, len(links), 5):
        lines.extend([" · ".join(links[start:start + 5]), ""])
    status = {"within": "达标", "over": "超限", "incomplete": "缺测"}
    for title, batch in sections.items():
        lines.extend([f"## {title}", "",
                      "| 板号 | 已测 / 应测 | 丝印 | 全层 | 超限层 | 缺空片 | 缺测 | 最近 / 全测 | 已测层对应轮次 |",
                      "|---|---:|---|---|---|---|---|---|---|"])
        for r in batch:
            rounds = defaultdict(list)
            for pair in filter(None, r["film_rounds"].split("|")):
                film, number = pair.split("=")
                rounds[int(number)].append(film)
            groups = "<br>".join(f"R{n}（{'、'.join(rounds[n])}）" for n in sorted(rounds, reverse=True))
            fields = [r["board"], f"{r['measured']} / {r['expected']}", status[r["silk"]], status[r["all_layers"]]]
            fields.extend(r[k].replace("|", "、") or "—" for k in ("over", "missing_empty", "unmeasured"))
            fields.extend([f"{r['latest_round'] or '—'} / {r['last_full_round'] or '—'}", groups or "—"])
            lines.append("| " + " | ".join(fields) + " |")
        lines.extend(["", "[返回逐板索引](#逐板明细)", ""])
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--boards", type=Path, default=compare.DEFAULT_BOARDS)
    parser.add_argument("--reports", type=Path, default=REPORTS)
    parser.add_argument("--through", type=int, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--markdown", type=Path, help="also write the board index alongside the CSV")
    args = parser.parse_args()
    check(args.boards.resolve() not in args.output.resolve().parents, "output in sample tree")
    if args.markdown:
        check(args.markdown.resolve().parent == args.output.resolve().parent and
              args.markdown.resolve() != args.output.resolve(), "Markdown must be a separate file beside CSV")
    rows = list(collect(args.boards, *history(args.boards, args.reports, args.through)))
    with args.output.open("w", newline="", encoding="utf-8") as dest:
        writer = csv.DictWriter(dest, fieldnames=list(rows[0]), lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)
    if args.markdown:
        args.markdown.write_text(markdown(rows, args.through, args.output.name), encoding="utf-8")
    print(json.dumps(dict(boards=len(rows), measured=sum(bool(r["measured"]) for r in rows),
                          layers=sum(r["measured"] for r in rows), expected=sum(r["expected"] for r in rows),
                          singleBatchFull=sum(bool(r["last_full_round"]) for r in rows),
                          silk=Counter(r["silk"] for r in rows), allLayers=Counter(r["all_layers"] for r in rows))))


if __name__ == "__main__":
    main()
