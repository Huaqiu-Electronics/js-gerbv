"""Compare complete, paired KiCad measurements with the same original board layers."""

from collections import Counter
from datetime import datetime
import json
import math
from pathlib import Path

ROUTES = ("lite", "v5")
CATEGORIES = (("全部", ""), ("铜层", ".Cu"), ("阻焊", " Mask"),
              ("丝印", " Silk"), ("锡膏", " Paste"), ("板框", "Edge"))


def scores(result):
    """Index by exact label. Silkscreen and all other limits are exclusive."""
    if result.get("error"):
        raise ValueError("failed conversion")
    index = {}
    for layer in result["layers"]:
        name, sig = layer["label"], layer["sig"]
        if not name or name in index or layer.get("error") or not math.isfinite(sig) or sig < 0:
            raise ValueError(f"invalid or duplicate layer {name}")
        ok = sig < (1 if name.endswith(" Silk") else 0.05)
        if ok != layer["ok"]:
            raise ValueError(f"unexpected pass threshold for {name}")
        index[name] = (ok, round(sig * 10000))
    if not index or result["pass"] != all(ok for ok, _ in index.values()):
        raise ValueError("inconsistent board verdict")
    return index


def compare_batch(evidence, manifest, paired, *, direct=False):
    """Use the entire measurement, including regressions. Never select by score."""
    if (evidence["dpi"], evidence["minimumConnectedPixels"], evidence["limitsMm2Exclusive"]) != (
            2540, 4, {"silk": 1, "other": 0.05}):
        raise ValueError("different comparison settings")
    before, after = {}, {}
    boards = set()
    for board in evidence["boards"]:
        seq = board["id"]
        source = manifest[seq]
        if seq in boards:
            raise ValueError(f"duplicate board {seq}")
        boards.add(seq)
        if (Path(board["reference"]) != Path(source["包内 Gerber 目录"])
                or board["sourceSha256" if direct else "originalPcbSha256"] != source["源 PCB SHA-256"]):
            raise ValueError(f"different original or Gerber folder for {seq}")
        if not direct and (board["originalPcb"] != source["包内 PCB 路径"]
                           or board["sourceCommit"] != source["固定提交"]):
            raise ValueError(f"different revision for {seq}")
        layer_count = int(source["Gerber 层文件数"])
        references = {}
        for tag in ROUTES:
            output = board["result"][tag]
            values = scores(output)
            old = scores(board["original"][tag]) if direct else None
            if len(values) != layer_count or (direct and old.keys() != values.keys()):
                raise ValueError(f"incomplete {seq} {tag}")
            refs = board["layers"][tag] if direct else {x["label"]: x for x in output["layers"]}
            if set(refs) != set(values):
                raise ValueError(f"missing reference in {seq} {tag}")
            for label, value in values.items():
                key = seq, label
                ref = refs[label]
                identity = ref["ref"], ref["refSha256"]
                if (not all(identity) or references.setdefault(label, identity) != identity
                        or key not in paired or tag not in paired[key]):
                    raise ValueError(f"unpaired reference for {seq} {label}")
                ok, sig = paired[key][tag]
                baseline = (ok, round(sig * 10000))
                if direct and value != baseline:
                    raise ValueError(f"superseded measurement for {seq} {label} {tag}")
                before.setdefault(key, {})[tag] = old[label] if direct else baseline
                after.setdefault(key, {})[tag] = value
        if len(references) != layer_count or len({r[0] for r in references.values()}) != layer_count:
            raise ValueError(f"inconsistent reference layers for {seq}")
    if not boards:
        raise ValueError("empty comparison batch")

    def both(item):
        return all(item[tag][0] for tag in ROUTES)

    categories = []
    for title, suffix in CATEGORIES:
        keys = [k for k in after if k[1].endswith(suffix)]
        if not keys:
            continue
        counts = Counter()
        for k in keys:
            a, b = before[k], after[k]
            counts["before"] += both(a)
            counts["both"] += both(b)
            counts["gained"] += not both(a) and both(b)
            counts["lost"] += both(a) and not both(b)
            counts["changed"] += a != b
            counts["different"] += b["lite"][1] != b["v5"][1]
            for tag in ROUTES:
                counts[tag] += b[tag][0]
                counts[tag + "BeforePixels"] += a[tag][1]
                counts[tag + "Pixels"] += b[tag][1]
        categories.append(dict(title=title, layers=len(keys), **counts))
    # Keep the individual layer deltas even when no layer crosses a threshold.
    changes = []
    for key in sorted(after):
        if before[key] == after[key]:
            continue
        changes.append(dict(seq=key[0], layer=key[1], lost=both(before[key]) and not both(after[key]),
                            beforePixels=[before[key][tag][1] for tag in ROUTES],
                            afterPixels=[after[key][tag][1] for tag in ROUTES]))
    failed = {seq for (seq, _), item in after.items() if not both(item)}
    original_failed = {seq for (seq, _), item in before.items() if not both(item)}
    return dict(boards=sorted(boards), layers=len(after), passed=len(boards - failed),
                originalPassed=len(boards - original_failed), categories=categories, changes=changes)


def format_batch(title, info, link, timestamp, direct):
    count = len(info["boards"])
    base = "复跑前" if direct else "同板直导"
    change = (f"双路整板达标维持 {info['passed']}/{count}。"
              if info["originalPassed"] == info["passed"] else
              f"双路整板达标从 {info['originalPassed']}/{count} 变为 {info['passed']}/{count}。")
    rows = ["", f"### {title}", "",
            f"[{timestamp} 的逐层记录]({link})覆盖 {count} 块原板、{info['layers']} 个参考层。"
            + change]
    if direct:
        rows.append("本批直导包含数值未变的板，面积变化按 2540 DPI 的整数像素核对。")
        if count <= 30:
            rows.append("板号为 " + "、".join(info["boards"]) + "。")
    else:
        rows.append("逐层对照同一批原板当前直导结果。整板使用复验的全部图层，回退照计，单列于千板直导之外。")
    rows += ["", f"| 范围 | {base}双路达标 | Lite 达标 | V5 达标 | 双路达标 | 新增 | 回退 | 面积变化层 | 两路面积不同 |",
             "|---|---:|---:|---:|---:|---:|---:|---:|---:|"]
    for x in info["categories"]:
        rows.append("| {title} | {before}/{layers} | {lite}/{layers} | {v5}/{layers} | {both}/{layers} | "
                    "{gained} | {lost} | {changed} | {different} |".format(**x))
    # A large area reduction may still leave a failing layer. Sum integer pixels separately per route.
    copper = next((x for x in info["categories"] if x["title"] == "铜层"), None)
    if copper:
        areas = [f"{tag} {copper[tag + 'BeforePixels'] / 10000:.4f} → {copper[tag + 'Pixels'] / 10000:.4f}"
                 for tag in ROUTES]
        rows += ["", f"铜层显著差合计（{base} → 本次，mm²） " + "，".join(areas) + "。"]
    detail = [x for x in info["changes"] if direct or x["lost"]]
    if detail:
        label = "直导显著差变化" if direct else "相对同板直导的回退"
        rows += ["", f"{label}（mm²）", "", "| 原板 | 层 | Lite 前后值 | V5 前后值 |",
                 "|---|---|---:|---:|"]
        for x in detail:
            cells = [f"{a / 10000:.4f} → {b / 10000:.4f}"
                     for a, b in zip(x["beforePixels"], x["afterPixels"])]
            rows.append(f"| {x['seq']} | {x['layer']} | {cells[0]} | {cells[1]} |")
    return rows


def remaining_copper(paired, verified):
    """Rank each unverified board once by the largest measured failing copper area."""
    worst = {}
    for (seq, layer), pair in paired.items():
        if seq in verified or not layer.endswith(".Cu") or all(pair[k][0] for k in ROUTES):
            continue
        pixels = [round(pair[k][1] * 10000) for k in ROUTES]
        # Use the same physical layer for both values, even if their peaks differ.
        key = (-max(pixels), layer)
        if seq not in worst or key < worst[seq][0]:
            worst[seq] = key, dict(seq=seq, layer=layer, litePixels=pixels[0], v5Pixels=pixels[1])
    return [row for _, row in sorted(worst.values(), key=lambda x: (x[0][0], x[1]["seq"]))]


def copper_summary(paired, project, *, detail=None):
    """Rank physical layers independently for direct import and validated project refills."""
    direct = {key: tuple(round(pair[t][1] * 10000) for t in ROUTES)
              for key, pair in paired.items() if key[1].endswith(".Cu")}
    if not direct:
        return []
    refilled, failed = {}, {}
    if project:
        for board in project["boards"]:
            routes = [scores(board["result"][t]) for t in ROUTES]
            for label in routes[0]:
                if label.endswith(".Cu"):
                    key = board["id"], label
                    refilled[key] = tuple(route[label][1] for route in routes)
                    if not all(route[label][0] for route in routes):
                        failed[key] = refilled[key]

    def ranking(values):
        return sorted(values, key=lambda key: (-max(values[key]), key))[:5]

    def cells(pair):
        return " | ".join(f"{v / 10000:.4f}" for v in pair)

    top = ranking(direct)
    lines = ["", "## 铜层显著差前五", "",
             "按同一板层 Lite、V5 对同目录 Gerber 的较大显著差降序排列，单位为 mm²。"
             "同板可有多层入榜。工程重铺结果单列，不改变千板直导成绩。", ""]
    if detail:
        lines += [f"[四板复查明细、网格边与工程文件]({detail})", ""]
    lines += ["### 原板直导前五与同提交工程重铺对照", ""]
    if project:
        measured = set(top).intersection(refilled)
        lines += [f"直导前 {len(top)} 层涉及 {len({k[0] for k in top})} 块板，"
                  f"已复验 {len(measured)} 层，重铺后两路均达标 {len(measured.difference(failed))} 层。", ""]
    lines += ["| 样板序号 | 铜层 | 直导 Lite | 直导 V5 | 重铺 Lite | 重铺 V5 | 重铺判定 |",
              "|---|---|---:|---:|---:|---:|---|"]
    for key in top:
        result = "— | — | 未复验"
        if key in refilled:
            verdict = "双路达标" if key not in failed else "未达标"
            result = f"{cells(refilled[key])} | {verdict}"
        lines.append(f"| {key[0]} | {key[1]} | {cells(direct[key])} | {result} |")
    if project:
        lines += ["", "### 同提交工程重铺后仍未达标的铜层前五", "",
                  f"已复验 {len(project['boards'])} 板、{len(refilled)} 个铜层，其中 {len(failed)} 层至少一路未达标。"
                  "未复验的板和独立板不参与此排名。"]
        if failed:
            lines += ["", "| 样板序号 | 铜层 | 重铺 Lite | 重铺 V5 |", "|---|---|---:|---:|"]
            for key in ranking(failed):
                lines.append(f"| {key[0]} | {key[1]} | {cells(failed[key])} |")
    return lines


def batch_progress(work, results, manifest_rows, paired, write, receipt=None):
    """Persist an explicit complete direct rerun, independent of changes in scores."""
    sources = {r["序号"].zfill(4): r for r in manifest_rows}
    record = results / "last-direct-run.json"
    if receipt is not None:
        evidence = json.loads(Path(receipt).read_text(encoding="utf-8"))
        compare_batch(evidence, sources, paired, direct=True)
        payload = dict(updated=datetime.now().astimezone().isoformat(timespec="seconds"), evidence=evidence)
        write(record, json.dumps(payload, ensure_ascii=False, indent=2) + "\n")

    lines, summary = [], {}
    if record.is_file():
        saved = json.loads(record.read_text(encoding="utf-8"))
        try:
            info = compare_batch(saved["evidence"], sources, paired, direct=True)
        except (ValueError, KeyError, TypeError):
            lines += ["", "已登记的直导复跑与当前主表不一致，未沿用其分层统计。"]
        else:
            summary["direct"] = info
            lines += format_batch("已登记的原板直导复跑", info, "_dual_work/timed-final/last-direct-run.json",
                                  saved["updated"], True)
    project = None
    for name, file, title in (("project", "kicad-max-project-fill-20261222.json", "同一批原板按工程规则复验"),
                              ("standalone", "kicad-max-standalone-fill-20261222.json", "独立原板按 KiCad 本板设置复验")):
        path = work / file
        if not path.is_file():
            continue
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            info = compare_batch(data, sources, paired)
        except (ValueError, KeyError, TypeError) as error:
            lines += ["", f"### {title}", "", f"复验数据未通过核对，未计入本节。{error}"]
            continue
        summary[name] = info
        if name == "project":
            project = data
        lines += format_batch(title, info, "_dual_work/" + file, data["updated"], False)
        # A repeated board keeps its original batch. Mark the measurement itself so
        # replacements appear in the latest run without adding a second board.
        if name == "project" and data.get("latestRun"):
            latest = [b for b in data["boards"] if b.get("runId") == data["latestRun"]]
            if latest:
                subset = compare_batch(dict(data, boards=latest), sources, paired)
                summary["latestProject"] = subset
                lines += format_batch("最近一批工程复验（已计入工程表）", subset,
                                      "REPORT_Kicad1000_PROJECT.md", data["updated"], False)
                lines += ["", "本批板号为 " + "、".join(subset["boards"]) + "。"]
        # This is a subset of the latest project runs. Never add its counts twice.
        hatch = [row for row in data["boards"] if row.get("hatchAudit")]
        if name == "project" and hatch:
            subset = compare_batch(dict(data, boards=hatch), sources, paired)
            summary["hatch"] = subset
            lines += format_batch("网格铜工程复验（已计入工程表）", subset,
                                  "REPORT_Kicad1000_HATCH.md", data["updated"], False)
    write(results / "layer-batches.json", json.dumps(summary, ensure_ascii=False, indent=2) + "\n")
    if "project" in summary and "standalone" in summary:
        verified = set(summary["project"]["boards"]) | set(summary["standalone"]["boards"])
        queue = remaining_copper(paired, verified)
        write(results / "remaining-copper.json", json.dumps(queue, indent=2) + "\n")
        lines += ["", "### 尚未复验的原板铜差", "",
                  f"工程规则和独立板合计已复验 {len(verified)}/{len(sources)} 板。"
                  f"剩余原板中有 [{len(queue)} 板铜层未达标](./_dual_work/timed-final/remaining-copper.json)。"
                  "按两路中最大的单层显著差降序排列，每板只列一次。明细以像素计，每像素 0.0001 mm²。"]
        if queue:
            lines += ["", "| 原板 | 层 | Lite mm² | V5 mm² |", "|---|---|---:|---:|"]
            for row in queue[:5]:
                lines.append(f"| {row['seq']} | {row['layer']} | {row['litePixels']/10000:.4f} | "
                             f"{row['v5Pixels']/10000:.4f} |")
    detail = work.parent / "REPORT_Kicad1000_TOP5.md"
    lines.extend(copper_summary(paired, project, detail=detail.name if detail.is_file() else None))
    return lines
