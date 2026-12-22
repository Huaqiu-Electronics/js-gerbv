import json
from pathlib import Path
import tempfile
import unittest

from scripts.kicad_layer_progress import batch_progress, compare_batch, format_batch, remaining_copper


def result(copper, silk):
    layers = [dict(label=name, sig=sig, ok=sig < limit, ref=name + ".gbr", refSha256=name)
              for name, sig, limit in (("F.Cu", copper, 0.05), ("F Silk", silk, 1.0))]
    return {"pass": all(x["ok"] for x in layers), "layers": layers}


class LayerProgress(unittest.TestCase):
    def setUp(self):
        self.manifest = {"0001": {"序号": "1", "包内 Gerber 目录": "a/Gerber/", "源 PCB SHA-256": "a",
                                  "包内 PCB 路径": "a/board.kicad_pcb", "固定提交": "rev", "Gerber 层文件数": "2"}}
        self.paired = {("0001", "F.Cu"): {k: (False, 0.05) for k in ("lite", "v5")},
                       ("0001", "F Silk"): {k: (True, 0.5) for k in ("lite", "v5")}}
        self.board = dict(id="0001", reference="a/Gerber", originalPcb="a/board.kicad_pcb",
                          sourceCommit="rev", originalPcbSha256="a", sourceSha256="a",
                          result={k: result(0, 1) for k in ("lite", "v5")})
        self.batch = dict(dpi=2540, minimumConnectedPixels=4, limitsMm2Exclusive={"silk": 1, "other": .05},
                          boards=[self.board])

    def test_queue_excludes_verified_boards_and_pairs_the_same_copper_layer(self):
        def pair(a, b):
            return {"lite": (a < .05, a), "v5": (b < .05, b)}
        measured = {("0001", "F.Cu"): pair(8, 2), ("0001", "B.Cu"): pair(.02, 9),
                    ("0002", "F Silk"): pair(10, 11), ("0002", "F.Cu"): pair(.04, .04),
                    ("0003", "F.Cu"): pair(20, 20), ("0004", "In1.Cu"): pair(.05, 0)}
        rows = remaining_copper(measured, {"0003"})
        self.assertEqual([x["seq"] for x in rows], ["0001", "0004"])
        self.assertEqual(rows[0], dict(seq="0001", layer="B.Cu", litePixels=200, v5Pixels=90000))

    def test_paired_gains_and_losses_do_not_cancel_or_change_direct(self):
        self.board["result"]["v5"]["layers"].reverse()
        info = compare_batch(self.batch, self.manifest, self.paired)
        all_layers, copper, silk = info["categories"]
        self.assertEqual((all_layers["gained"], all_layers["lost"]), (1, 1))
        self.assertEqual((copper["both"], silk["both"], info["passed"]), (1, 0, 0))
        self.assertEqual([x["layer"] for x in info["changes"] if x["lost"]], ["F Silk"])
        self.assertEqual(self.paired["0001", "F.Cu"]["lite"], (False, 0.05))

    def test_small_area_change_counted_even_when_board_stays_failed(self):
        for route in ("lite", "v5"):
            self.board["result"][route] = result(.0501, .5)
        info = compare_batch(self.batch, self.manifest, self.paired)
        self.assertEqual(info["categories"][0]["changed"], 1)
        self.assertEqual(info["changes"][0]["beforePixels"], [500, 500])
        self.assertEqual(info["changes"][0]["afterPixels"], [501, 501])
        self.assertEqual(info["passed"], info["originalPassed"])

    def test_incomplete_or_mismatched_evidence_fails(self):
        self.board["result"]["v5"]["layers"][0]["refSha256"] = "other"
        with self.assertRaises(ValueError):
            compare_batch(self.batch, self.manifest, self.paired)
        self.board["result"]["v5"]["layers"].pop(0)
        with self.assertRaises(ValueError):
            compare_batch(self.batch, self.manifest, self.paired)

    def test_copper_areas_are_separate_by_route_and_exclude_silk(self):
        self.board["result"]["lite"] = result(0.0812, .8)
        self.board["result"]["v5"] = result(0.0901, .7)
        info = compare_batch(self.batch, self.manifest, self.paired)
        rows = format_batch("复验", info, "data.json", "today", False)
        self.assertIn("lite 0.0500 → 0.0812，v5 0.0500 → 0.0901", "\n".join(rows))

    def test_unchanged_rerun_survives_publish_only_and_stale_record_is_flagged(self):
        self.board["original"] = {k: result(.05, .5) for k in ("lite", "v5")}
        self.board["result"] = self.board["original"]
        self.board["layers"] = {k: {x["label"]: x for x in row["layers"]}
                                for k, row in self.board["result"].items()}
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            batch = work / "batch.json"
            batch.write_text(json.dumps(self.batch))
            args = work, work, self.manifest.values(), self.paired, lambda f, s: f.write_text(s)
            first = batch_progress(*args, receipt=batch)
            self.assertEqual(first, batch_progress(*args))
            data = json.loads((work / "layer-batches.json").read_text())["direct"]
            self.assertEqual((data["layers"], data["categories"][0]["changed"]), (2, 0))
            self.paired["0001", "F.Cu"]["lite"] = (False, 0.06)
            self.assertIn("不一致", "".join(batch_progress(*args)))
            self.assertNotIn("direct", json.loads((work / "layer-batches.json").read_text()))
