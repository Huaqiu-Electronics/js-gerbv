"""汇总四路回归，重新核对样例文件摘要并区分专项与全层结果。"""
import argparse
from collections import Counter
import csv
from importlib import import_module
import json
from pathlib import Path

compare = import_module("ad1000-compare")
ROUTES = compare.ROUTES
LIMITS = {"GTO": 1, "GBO": 1, "others": 0.05}


def check(condition, message):
    if not condition:
        raise ValueError(message)


def scope_of(run):
    keys = run.get("requestedFilms", [])
    if run["dpi"] == 508 and not keys:
        return "triage508"
    check(run["dpi"] == 2540, "expected all copper at 508 or manufacturing films at 2540")
    return "full2540" if not keys else "_".join(sorted(keys)) + "_2540"


def merge(boards, paths, rechecks):
    comparator = compare.digest(Path(compare.viewer.__file__))
    data = dict(units="mm²", comparator=comparator, routes=ROUTES, limits2540=LIMITS, totals={})
    checked, replacements = {}, {}
    # 复测必须整板四路替换，保留旧数据及失败原因，不按面积择优。
    for path in rechecks:
        run = json.loads(path.read_text())
        for board in run["boards"]:
            key = (scope_of(run), board)
            check(key not in replacements, f"{board} duplicate recheck")
            replacements[key] = path, set(run.get("requestedFilms", []))
    for path in paths:
        run = json.loads(path.read_text())
        scope = scope_of(run)
        check(run["comparator"] == comparator, f"{path} comparator changed")
        films = set(run.get("requestedFilms", []))
        dest = data.setdefault(scope, {})
        for board, group in run["boards"].items():
            check(set(group) == set(ROUTES), f"{board} missing route")
            # 整板复测覆盖旧的高精度专项。部分层只能替换同范围或严格子集，不能覆盖全层或初筛。
            full = replacements.get(("full2540", board)) if run["dpi"] == 2540 else None
            covering = [full[0]] if full else [
                target for (other, name), (target, keys) in replacements.items()
                if name == board and (scope == other or (films and films < keys))]
            check(len(covering) <= 1, f"{board} ambiguous covering rechecks")
            retry = covering[0] if covering else None
            if retry and retry != path:
                data.setdefault("beforeRecheck", {}).setdefault(scope, {}).setdefault(board, []).append(group)
                continue
            native = compare.native_layers(boards / board / "Gerber", run["dpi"] == 508)
            golden = {k: compare.digest(p) for k, (_, p, _) in native.items() if not films or k in films}
            for route, record in group.items():
                label = f"{board}/{route}"
                check("error" not in record, f"{label} {record.get('error')}")
                meta = record["meta"]
                source = boards / board / (board + ("_ASCII" if route.endswith("_ascii") else "") + ".PcbDoc")
                if source not in checked:
                    checked[source] = compare.digest(source)
                check(meta["input"] == checked[source] and not meta["bad"], label + " input or field audit")
                check(meta["id"] == board and meta["route"] == route, label + " wrong metadata")
                check(set(record["films"]) == set(golden) and golden, label + " layer set")
                for key, row in record["films"].items():
                    check(row["native"] == golden[key], f"{label} {key} reference changed")
                    check("error" not in row and (row["out"] or row.get("empty")),
                          f"{label} {key} {row.get('error', 'missing export')}")
                # 交集板只有在每张输出片及原点相同的情况下才可合并。
                if board in dest:
                    prior = dest[board][route]
                    check(prior["films"] == record["films"] and prior["meta"]["meta"] == meta["meta"],
                          label + " inconsistent repeated run")
            dest[board] = group
    for scope, board in replacements:
        final = "full2540" if scope.endswith("_2540") and ("full2540", board) in replacements else scope
        check(board in data[final], f"{board} missing recheck")
    # 所有高精度批次都要与初筛核对实际交集，防止出片范围改变某个铜层的字体或轮廓。
    low_boards = data.get("triage508", {})
    for scope, high_boards in measurements(data):
        if scope == "triage508":
            continue
        for board in high_boards.keys() & low_boards.keys():
            for route, record in high_boards[board].items():
                low = low_boards[board][route]
                shared = low["films"].keys() & record["films"].keys()
                if not shared:
                    continue
                check(record["meta"]["meta"] == low["meta"]["meta"], f"{board}/{route} origin mismatch")
                for key in shared:
                    check(low["films"][key]["out"] == record["films"][key]["out"],
                          f"{board}/{route}/{key} export mismatch")
    return data


def measurements(data):
    for scope, group in data.items():
        if scope in ("triage508", "full2540") or scope.endswith("_2540"):
            yield scope, group


def collect(data, baseline):
    # 依据相同 DPI、板号、通路、层名匹配。上轮专项也可作为本轮的基线。
    prior = {}
    for scope, boards in measurements(baseline):
        for board, group in boards.items():
            for route, record in group.items():
                for key, film in record.get("films", {}).items():
                    index = (scope == "triage508", board, route, key)
                    check(index not in prior or prior[index] == film, f"ambiguous baseline {index}")
                    prior[index] = film
    rows = []
    for scope, boards in measurements(data):
        copper = scope == "triage508"
        dpi = 508 if copper else 2540
        field = "xor" if copper else "sig"
        counts = Counter(boards=len(boards))
        for board, group in sorted(boards.items()):
            for key in sorted(group[ROUTES[0]]["films"]):
                limit = None if copper else LIMITS.get(key, LIMITS["others"])
                states = []
                for route in ROUTES:
                    film = group[route]["films"][key]
                    old = prior.get((copper, board, route, key), {})
                    if old:
                        check(old.get("native") == film["native"], f"{board}/{key} baseline reference changed")
                    before = old.get(field)
                    if film.get("empty"):
                        status = "missing-empty" if film.get("missing") else "empty"
                    elif copper:
                        status = "measured"
                    else:
                        status = "over" if film["sig"] > limit else "within"
                    counts[status] += 1
                    states.append(status)
                    diff = None if before is None else round(film[field] - before, 4)
                    if diff is not None:
                        counts["increased" if diff > 0 else "decreased" if diff < 0 else "unchanged"] += 1
                    rows.append([board, route, dpi, scope, key, film["xor"], film["sig"], limit, status,
                                 field, before, diff, film["native"], film.get("out")])
                counts["layers"] += 1
                if all(s == "within" for s in states):
                    counts["allWithin"] += 1
                if "over" in states:
                    counts["anyOver"] += 1
        data["totals"][scope] = dict(counts)
    return rows


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--boards", type=Path, default=compare.DEFAULT_BOARDS)
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--recheck", action="append", type=Path, default=[],
                        help="replace earlier boards in the same scope, retaining previous measurements")
    parser.add_argument("--output", type=Path, required=True, help="output file stem")
    parser.add_argument("summaries", type=Path, nargs="+")
    args = parser.parse_args()
    data = merge(args.boards, args.summaries + args.recheck, args.recheck)
    baseline = json.loads(args.baseline.read_text()) if args.baseline else {}
    if baseline:
        check(baseline["comparator"] == data["comparator"] and baseline["limits2540"] == LIMITS,
              "incompatible baseline")
        data["baseline"] = dict(file=args.baseline.name, sha256=compare.digest(args.baseline))
    rows = collect(data, baseline)
    dest = args.output.resolve()
    check(args.boards.resolve() not in dest.parents, "output must be outside sample tree")
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.with_suffix(".json").write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n")
    with dest.with_suffix(".csv").open("w", newline="", encoding="utf-8") as output:
        writer = csv.writer(output, lineterminator="\n")
        writer.writerow(["board", "route", "dpi", "scope", "film", "xor_mm2", "sig_mm2", "limit_mm2",
                         "status", "metric", "previous_mm2", "change_mm2", "native_sha256", "output_sha256"])
        writer.writerows(rows)
    print(json.dumps(data["totals"], indent=2))


if __name__ == "__main__":
    main()
