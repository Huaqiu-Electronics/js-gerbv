"""合并 AD1000 各轮 508 DPI 铜层实测，逐板核对当前样例输入和 EXTREP 原片。"""
import argparse
from collections import Counter
import csv
from importlib import import_module
import json
from pathlib import Path

compare = import_module("ad1000-compare")


def check(ok, detail):
    if not ok:
        raise ValueError(detail)


def collect(boards, reports):
    # 参数按轮次从早到晚提供。后一次整板覆盖，禁止选取单条通路或单层的较小值。
    latest = {}
    for report in reports:
        data = json.loads(report.read_text())
        check(data["comparator"] == compare.digest(Path(compare.viewer.__file__)), report)
        for board, runs in data["triage508"].items():
            latest[board] = report.stem, runs
    expected = {p.name for p in boards.glob("AD[0-9][0-9][0-9][0-9]") if p.is_dir()}
    check(expected and set(latest) == expected, sorted(set(latest) ^ expected))
    for board, (report, runs) in sorted(latest.items()):
        folder = boards / board
        check(set(runs) == set(compare.ROUTES), board)
        inputs = {asc: compare.digest(folder / (board + ("_ASCII" if asc else "") + ".PcbDoc"))
                  for asc in (True, False)}
        layers = compare.native_layers(folder / "Gerber", True)
        for route, run in runs.items():
            meta = run["meta"]
            label = f"{report}/{board}/{route}"
            check(meta["id"] == board and meta["route"] == route and not meta["bad"], label)
            check(meta["input"] == inputs[route.endswith("_ascii")], label + " input changed")
            check(set(run["films"]) == set(layers), label + " layer set changed")
        for layer, (_, native, _) in layers.items():
            digest = compare.digest(native)
            scores, no_output = [], []
            for route in compare.ROUTES:
                film = runs[route]["films"][layer]
                check(film["native"] == digest and "error" not in film, f"{board}/{layer}/{route}")
                if not film.get("out"):
                    check(film.get("empty"), f"{board}/{layer}/{route} missing nonempty film")
                    no_output.append(route)
                    scores.append("")
                else:
                    scores.append(film["xor"])
            yield [board, report, layer, *scores, "|".join(no_output), digest]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--boards", type=Path, default=compare.DEFAULT_BOARDS)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("reports", nargs="+", type=Path, help="chronological, earliest first")
    args = parser.parse_args()
    check(args.boards.resolve() not in args.output.resolve().parents, "output in sample tree")
    rows = list(collect(args.boards, args.reports))
    with args.output.open("w", newline="", encoding="utf-8") as stream:
        out = csv.writer(stream, lineterminator="\n")
        out.writerow(["board", "report", "film", *[r + "_xor_mm2" for r in compare.ROUTES],
                      "missing_empty_routes", "native_sha256"])
        out.writerows(rows)
    counts = Counter(dict((r[0], r[1]) for r in rows).values())
    print(json.dumps(dict(boards=sum(counts.values()), layers=len(rows), lastReport=counts,
                          missingEmptyLayers=sum(bool(r[-2]) for r in rows))))


if __name__ == "__main__":
    main()
