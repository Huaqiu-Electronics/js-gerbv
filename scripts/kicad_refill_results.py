"""Keep complete, verified KiCad refill runs together across report publications."""
from collections import Counter
import hashlib
import json
from pathlib import Path
import unicodedata

if __package__:
    from .kicad_layer_progress import ROUTES, scores, remaining_copper
else:
    from kicad_layer_progress import ROUTES, scores, remaining_copper


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def label_for(function, copper):
    labels = {"Profile": "Edge", "Copper,L1,Top": "F.Cu", f"Copper,L{copper},Bot": "B.Cu"}
    labels.update({f"Copper,L{i},Inr": f"In{i-1}.Cu" for i in range(2, copper)})
    for kind, name in (("SolderPaste", "Paste"), ("SolderMask", "Mask"), ("Legend", "Silk")):
        for side, prefix in (("Top", "F"), ("Bot", "B")):
            labels[f"{kind},{side}"] = f"{prefix} {name}"
    return labels[function]


def references(root, source):
    pcb = root / source["包内 PCB 路径"]
    ref = root / source["包内 Gerber 目录"]
    if ref != pcb.parent / "Gerber" or digest(pcb) != source["源 PCB SHA-256"]:
        raise ValueError(f"wrong source or reference directory for {pcb}")
    job, = ref.glob("*.gbrjob")
    files = json.loads(job.read_text(encoding="utf-8-sig"))["FilesAttributes"]
    layers = {}
    for item in files:
        name = unicodedata.normalize("NFC", item["Path"])
        if name != Path(name).name or name in layers:
            raise ValueError(f"invalid or duplicate layer {name}")
        layers[name] = (label_for(item["FileFunction"], int(source["铜层数"])), digest(ref / name))
    if (len(layers) != int(source["Gerber 层文件数"]) or
            layers.keys() != {unicodedata.normalize("NFC", f.name) for f in ref.glob("*.gbr")}):
        raise ValueError(f"incomplete reference set for {pcb}")
    return layers


def validate(source, record, refs):
    """A receipt must cover the entire same-revision board in both routes, including losses."""
    if (record["pcbSha256"] != source["源 PCB SHA-256"] or record["commit"] != source["固定提交"]
            or record["mode"] not in ("project", "standalone") or not record["evidence"]):
        raise ValueError("wrong source revision or refill mode")
    # Overlapping islands can leave the rendered Gerber unchanged. When a
    # receipt includes HQPCBX readback, require the entire paired audit.
    if "geometry" in record:
        geometry = record["geometry"]
        if (not isinstance(geometry, dict) or not isinstance(geometry.get("lite"), dict)
                or not geometry["lite"] or geometry["lite"] != geometry.get("v5")):
            raise ValueError("incomplete or mismatched refill geometry")
    for tag in ROUTES:
        result = record[tag]
        if len(scores(result)) != len(refs):
            raise ValueError(f"incomplete {tag} result")
        seen = set()
        for layer in result["layers"]:
            ref = unicodedata.normalize("NFC", layer["ref"])
            if ref in seen or refs.get(ref) != (layer["label"], layer["refSha256"]):
                raise ValueError(f"wrong {tag} reference {ref}")
            seen.add(ref)
            if layer["missingExport"] != (not layer["exportSha256"]):
                raise ValueError(f"inconsistent export {ref}")


def details(name, tag, measurement):
    """Do not borrow timings, raw pixel counts or region counts from a different run."""
    mode = "工程重铺" if measurement["mode"] == "project" else "独立板重铺"
    evidence = measurement["evidence"]
    row = measurement[tag]
    def seconds(field):
        value = row.get(field)
        return "—" if value is None else f"{value:.3f} 秒"

    lines = [f"# {name} Gerber 正确性对比报告", "",
             f"{tag} · {mode} · 2540 DPI · [实测记录](../../{evidence})", "",
             f"- KiCad → HQPCBX 用时 {seconds('convertSeconds')}",
             f"- HQPCBX → Gerber 用时 {seconds('gerberSeconds')}", "",
             "按原板同目录 Gerber 比较。至少 4 个相连差异像素计入显著差。"
             "丝印严格小于 1 mm²，其他层严格小于 0.05 mm²。未记录的指标显示为 —。", "",
             "| 层 | 参考 | export | 显著差 | 总差 | 区数 | >0.1mm² | 结果 |",
             "|---|---|---|---:|---:|---:|---:|---|"]
    for layer in row["layers"]:
        export = "（未生成，按空层比较）" if layer["missingExport"] else f"`{layer['exp']}`"
        total = "—" if layer.get("tot") is None else f"{layer['tot']:.4f}"
        lines.append(f"| {layer['label']} | `{layer['ref']}` | {export} | {layer['sig']:.4f} | "
                     f"{total} | {layer.get('nreg', '—')} | {layer.get('big', '—')} | "
                     f"{'PASS' if layer['ok'] else 'FAIL'} |")
    lines += ["", "**" + ("通过" if row["pass"] else "未通过") + "**", ""]
    return "\n".join(lines)


def encode(value):
    return json.dumps(value, ensure_ascii=False, indent=2) + "\n"


def register_runs(root, manifest, results, write):
    """Accept a new dual run only as a pair. Failed conversions never become measurements."""
    directory = results.parent / "verified-refills"
    for seq, source in manifest.items():
        paths = [results / f"{seq}.{tag}.json" for tag in ROUTES]
        rows = [json.loads(p.read_text(encoding="utf-8")) if p.is_file() else {} for p in paths]
        if not any(row.get("refillRun") for row in rows):
            continue
        path = directory / f"{seq}.json"
        run = rows[0].get("refillRun")
        if not run or any(r.get("refillRun") != run or r.get("error") for r in rows):
            if path.is_file():
                continue  # publish_refills will restore the existing pair.
            raise ValueError(f"unpaired refill for {seq}, rerun both paths together")
        if rows[0]["inputs"] != rows[1]["inputs"]:
            raise ValueError(f"refill inputs differ for {seq}")
        inputs = rows[0]["inputs"]
        if inputs["pcb"] != source["源 PCB SHA-256"] or not inputs["project"]:
            raise ValueError(f"wrong refill input for {seq}")
        record = dict(id=seq, board=source["包内 PCB 路径"], mode="project",
                      pcbSha256=inputs["pcb"], commit=source["固定提交"], inputs=inputs,
                      evidence=str(path.relative_to(root)), run=run)
        if "silkText" in inputs:
            if inputs["silkText"] not in ("saved", "redraw"):
                raise ValueError(f"invalid silk text source for {seq}")
            record["silkText"] = inputs["silkText"]
        if path.is_file():
            prior = json.loads(path.read_text(encoding="utf-8"))
            # A timed run must reproduce the selected manufacturing input.
            # Keep its provenance, but never copy scores or audits from an older output.
            if any(k in prior for k in ("archiveInput", "plotDate", "fontConfig", "silkText")):
                if any(prior[k] != record[k] for k in ("id", "board", "commit", "pcbSha256")):
                    raise ValueError(f"selected source changed for {seq}")
                if inputs.get("plotDate") != prior.get("plotDate"):
                    raise ValueError(f"wrong manufacturing date for {seq}")
                if inputs.get("silkText", "redraw") != prior.get("silkText", "redraw"):
                    raise ValueError(f"wrong silk text source for {seq}")
                if "fontConfig" in prior:
                    if any(row.get("fontConfigSha256") != prior["fontConfig"]["sha256"] for row in rows):
                        raise ValueError(f"wrong manufacturing font configuration for {seq}")
                    kerning = prior["fontConfig"].get("legacyKerning", "native")
                    if kerning not in ("native", "advance") or any(
                            row.get("legacyKerning", "native") != kerning for row in rows):
                        raise ValueError(f"wrong manufacturing kerning for {seq}")
                    record["fontConfig"] = prior["fontConfig"]
                if "archiveInput" in prior:
                    archive = prior["archiveInput"].copy()
                    if (prior["mode"] != "standalone" or inputs.get("rules")
                            or inputs["project"] != archive["projectSha256"]):
                        raise ValueError(f"wrong standalone settings for {seq}")
                    archive.setdefault("source", str(Path(prior["evidence"]).parent / "source"))
                    record.update(mode="standalone", archiveInput=archive)
                for field in ("plotDate", "plotDateSource", "previousEvidence"):
                    if field in prior:
                        record[field] = prior[field]
                if inputs.get("filled"):
                    record["filledPcbSha256"] = inputs["filled"]
        for tag, row in zip(ROUTES, rows):
            row.pop("refillRun")
            record[tag] = row
        validate(source, record, references(root, source))
        directory.mkdir(exist_ok=True)
        write(path, encode(record))


def publish_refills(root, manifest, results, write):
    """A direct rerun cannot replace a verified refill. Both route files derive from one receipt."""
    directory = results.parent / "verified-refills"
    if not directory.is_dir():
        return {}
    records = {}
    for path in sorted(directory.glob("????.json")):
        seq = path.stem
        record = json.loads(path.read_text(encoding="utf-8"))
        source = manifest[seq]
        if record["id"] != seq:
            raise ValueError(f"wrong board in {path}")
        if record["board"] != source["包内 PCB 路径"]:
            raise ValueError(f"source changed for {seq}")
        validate(source, record, references(root, source))
        records[seq] = record
    for seq, record in records.items():
        folder = (root / record["board"]).parent / "compare_by_layer"
        folder.mkdir(exist_ok=True)
        for tag in ROUTES:
            row = record[tag]
            files = {results / f"{seq}.{tag}.json": encode(row),
                     folder / f"REPORT_{tag}.md": details(Path(record["board"]).stem, tag, record),
                     folder / f"result_{tag}.json": encode(dict(fail=not row["pass"], rows=row["layers"],
                                                                 dpi=2540, tag=tag, mode=record["mode"],
                                                                 evidence=record["evidence"]))}
            for file, content in files.items():
                if not file.is_file() or file.read_text(encoding="utf-8") != content:
                    write(file, content)
    return {seq: record["mode"] for seq, record in records.items()}


def closest_to_pass(paired, modes):
    """Rank the published measurements, counting each failing physical layer once."""
    boards = {}
    for (seq, layer), pair in paired.items():
        if all(pair[tag][0] for tag in ROUTES):
            continue
        # At 2540 DPI a pixel is 0.0001 mm². Equality with either limit fails.
        limit = 10000 if layer.endswith(" Silk") else 500
        lite, v5 = (round(pair[tag][1] * 10000) for tag in ROUTES)
        boards.setdefault(seq, []).append(dict(layer=layer, litePixels=lite, v5Pixels=v5,
                                               limitPixels=limit, excessPixels=max(lite, v5) - limit))
    queue = []
    for seq, layers in boards.items():
        layers.sort(key=lambda row: (-row["excessPixels"], row["layer"]))
        queue.append(dict(seq=seq, mode=modes.get(seq, "direct"), failedLayers=len(layers),
                          maxExcessPixels=layers[0]["excessPixels"], layers=layers))
    return sorted(queue, key=lambda row: (row["failedLayers"], row["maxExcessPixels"], row["seq"]))


def manufacturing_progress(results, paired, modes, write):
    """Rank the chosen manufacturing results only. Include every failing refill."""
    queue = remaining_copper(paired, set())
    nearest = closest_to_pass(paired, modes)
    write(results / "closest-to-pass.json", encode(nearest))
    write(results / "remaining-copper.json", encode(queue))
    write(results / "layer-batches.json", encode(dict(refill=modes, remainingCopperBoards=len(queue))))
    names = {"project": "工程重铺", "standalone": "独立板重铺", None: "原板缓存"}
    copper = [(seq, layer, *(round(pair[t][1] * 10000) for t in ROUTES))
              for (seq, layer), pair in paired.items() if layer.endswith(".Cu")]
    copper.sort(key=lambda x: (-max(x[2:]), x[0], x[1]))
    counts = Counter(modes.values())
    if nearest:
        lines = ["", "## 最接近 PASS 的工程", "",
                 f"[全部 {len(nearest)} 块未达标工程](_dual_work/timed-final/closest-to-pass.json)"
                 "按两路未达标层的并集数量、最大超限面积、板号升序排列。"
                 "整板沿用主表选定的重铺或原板结果。等于门槛也未通过。", "",
                 "| 板号 | 采用数据 | 未达标层数 | 超限最多的层 | Lite mm² | V5 mm² | 超限 mm² |",
                 "|---|---|---:|---|---:|---:|---:|"]
    else:
        lines = ["", "## 整板验收", "",
                 "本次已比对的层中，[未达标工程清单](_dual_work/timed-final/closest-to-pass.json)为空。"
                 "达标按显著差阈值判定，仍可能存在零散像素或轮廓差异。"]
    for row in nearest[:10]:
        seq, worst = row["seq"], row["layers"][0]
        lines.append(f"| {seq} | {names[modes.get(seq)]} | {row['failedLayers']} | {worst['layer']} | "
                     f"{worst['litePixels']/10000:.4f} | {worst['v5Pixels']/10000:.4f} | "
                     f"{row['maxExcessPixels']/10000:.4f} |")
    copper_status = (f"目前有 [{len(queue)} 板铜层未达标](_dual_work/timed-final/remaining-copper.json)。"
                     if queue else "[未达标铜层清单](_dual_work/timed-final/remaining-copper.json)为空。")
    lines += ["", "## 铜层显著差前五", "",
             f"工程重铺 {counts['project']} 板，独立板重铺 {counts['standalone']} 板。"
             f"{copper_status}"
             "以下按两路对同目录 Gerber 的较大显著差降序排列，同板可有多层。", "",
             "| 板号 | 层 | 采用数据 | Lite mm² | V5 mm² |", "|---|---|---|---:|---:|"]
    for seq, layer, lite, v5 in copper[:5]:
        lines.append(f"| {seq} | {layer} | {names[modes.get(seq)]} | {lite/10000:.4f} | {v5/10000:.4f} |")
    return lines
