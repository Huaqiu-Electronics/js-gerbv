import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from scripts.kicad_refill_results import (
    closest_to_pass, digest, encode, manufacturing_progress, publish_refills, register_runs,
)


class RefillPriority(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.results = self.root / "_dual_work/timed-final"
        self.results.mkdir(parents=True)
        self.folder = self.root / "board"
        refs = self.folder / "Gerber"
        refs.mkdir(parents=True)
        board = self.folder / "test.kicad_pcb"
        board.write_text("board")
        self.sha = digest(board)
        self.manifest = {"0001": {"源 PCB SHA-256": self.sha, "固定提交": "commit",
                                  "包内 PCB 路径": "board/test.kicad_pcb", "包内 Gerber 目录": "board/Gerber",
                                  "铜层数": "2", "Gerber 层文件数": "2"}}
        job, self.layers = [], []
        for layer, fn, area in [("F.Cu", "Copper,L1,Top", 0.0), ("B.Cu", "Copper,L2,Bot", 3.0)]:
            path = refs / (layer + ".gbr")
            path.write_text(layer)
            job.append(dict(Path=path.name, FileFunction=fn))
            self.layers.append(dict(label=layer, ref=path.name, exp=layer, sig=area, ok=area < .05,
                                    refSha256=digest(path), exportSha256="a" * 64, missingExport=False))
        (refs / "job.gbrjob").write_text(encode(dict(FilesAttributes=job)))
        self.args = self.root, self.manifest, self.results, Path.write_text

    def measure(self, tag, batch):
        value = dict(refillRun=batch, inputs=dict(pcb=self.sha, project="b" * 64), layers=self.layers)
        value["pass"] = all(layer["ok"] for layer in self.layers)
        (self.results / f"0001.{tag}.json").write_text(encode(value))

    def test_republish_keeps_both_layers_even_when_cached_board_would_pass(self):
        for tag in ["lite", "v5"]:
            self.measure(tag, "first")
        register_runs(*self.args)
        for tag in ["lite", "v5"]:
            (self.results / f"0001.{tag}.json").write_text('{"pass": true}')
        self.assertEqual(publish_refills(*self.args), {"0001": "project"})
        for tag in ["lite", "v5"]:
            self.assertFalse(json.loads((self.results / f"0001.{tag}.json").read_text())["pass"])
            report = self.folder / "compare_by_layer" / f"REPORT_{tag}.md"
            self.assertIn("3.0000", report.read_text())
        self.measure("lite", "later")
        self.measure("v5", "other")
        register_runs(*self.args)
        self.assertEqual(publish_refills(*self.args), {"0001": "project"})
        self.assertEqual(json.loads((self.results.parent / "verified-refills/0001.json").read_text())["run"], "first")

    def test_incomplete_or_changed_reference_cannot_replace_existing_data(self):
        self.measure("lite", "paired")
        self.layers.pop()
        self.measure("v5", "paired")
        with self.assertRaisesRegex(ValueError, "incomplete"):
            register_runs(*self.args)
        self.layers = json.loads((self.results / "0001.lite.json").read_text())["layers"]
        self.measure("v5", "paired")
        register_runs(*self.args)
        (self.folder / "Gerber/F.Cu.gbr").write_text("changed")
        with self.assertRaisesRegex(ValueError, "reference"):
            publish_refills(*self.args)

    def test_equal_gerbers_cannot_hide_extra_islands_in_readback(self):
        for layer in self.layers:
            layer.update(sig=0.0, ok=True)
        for tag in ("lite", "v5"):
            self.measure(tag, "paired")
        register_runs(*self.args)
        path = self.results.parent / "verified-refills/0001.json"
        record = json.loads(path.read_text())
        audit = dict(regions=2, segments=8, sourceGroupsSha256="a" * 64)
        for geometry in (None, {}, {"lite": audit}, {"lite": {}, "v5": {}},
                         {"lite": audit, "v5": dict(audit, regions=3, segments=14)},
                         {"lite": audit, "v5": dict(audit, sourceGroupsSha256="b" * 64)}):
            with self.subTest(geometry=geometry):
                path.write_text(encode(dict(record, geometry=geometry)))
                with self.assertRaisesRegex(ValueError, "refill geometry"):
                    publish_refills(*self.args)
                self.assertFalse((self.folder / "compare_by_layer").exists())
        path.write_text(encode(dict(record, geometry={"lite": audit, "v5": audit})))
        self.assertEqual(publish_refills(*self.args), {"0001": "project"})

    def test_queue_uses_published_refill_even_when_direct_passes(self):
        for tag in ("lite", "v5"):
            self.measure(tag, "paired")
        register_runs(*self.args)
        for tag in ("lite", "v5"):
            (self.results / f"0001.{tag}.json").write_text('{"pass": true}')
        modes = publish_refills(*self.args)
        paired = {}
        for tag in ("lite", "v5"):
            report = json.loads((self.results / f"0001.{tag}.json").read_text())
            for layer in report["layers"]:
                paired.setdefault(("0001", layer["label"]), {})[tag] = (layer["ok"], layer["sig"])
        lines = manufacturing_progress(self.results, paired, modes, Path.write_text)
        row, = json.loads((self.results / "closest-to-pass.json").read_text())
        self.assertEqual((row["seq"], row["mode"], row["maxExcessPixels"]), ("0001", "project", 29500))
        self.assertIn("| 0001 | 工程重铺 | 1 | B.Cu | 3.0000 | 3.0000 | 2.9500 |", lines)

    def test_last_silk_pass_clears_both_queues_and_keeps_copper_ranking(self):
        paired = {
            ("0001", "F.Cu"): {"lite": (True, .0494), "v5": (True, .0494)},
            ("0001", "B Silk"): {"lite": (True, 0), "v5": (False, 1.0)},
        }
        modes = {"0001": "project"}
        before = manufacturing_progress(self.results, paired, modes, Path.write_text)
        self.assertIn("## 最接近 PASS 的工程", before)
        self.assertTrue(json.loads((self.results / "closest-to-pass.json").read_text()))
        paired["0001", "B Silk"]["v5"] = (True, 0)
        after = manufacturing_progress(self.results, paired, modes, Path.write_text)
        self.assertIn("## 整板验收", after)
        self.assertFalse(any("超限最多的层" in line for line in after))
        self.assertIn("| 0001 | F.Cu | 工程重铺 | 0.0494 | 0.0494 |", after)
        for filename in ("closest-to-pass.json", "remaining-copper.json"):
            self.assertEqual(json.loads((self.results / filename).read_text()), [])

    def test_queue_counts_union_of_failed_layers_and_uses_exclusive_limits(self):
        paired = {
            ("0005", "F.Cu"): {"lite": (False, .05), "v5": (True, 0)},
            ("0005", "B.Cu"): {"lite": (True, 0), "v5": (False, .05)},
            ("0004", "F.Cu"): {"lite": (False, .06), "v5": (False, .10)},
            ("0003", "F Silk"): {"lite": (False, 1.05), "v5": (True, .99)},
            ("0002", "B Mask"): {"lite": (True, .01), "v5": (False, .05)},
            ("0001", "B Silk"): {"lite": (True, .99), "v5": (True, 0)},
        }
        queue = closest_to_pass(paired, {"0003": "standalone", "0004": "project"})
        self.assertEqual([(r["seq"], r["mode"], r["failedLayers"], r["maxExcessPixels"]) for r in queue],
                         [("0002", "direct", 1, 0), ("0003", "standalone", 1, 500),
                          ("0004", "project", 1, 500), ("0005", "direct", 2, 0)])

    def test_repeat_keeps_selected_inputs_and_rejects_other_settings(self):
        path = self.results.parent / "verified-refills/0001.json"
        for tag in ("lite", "v5"):
            self.measure(tag, "first")
        register_runs(*self.args)
        original = json.loads(path.read_text())
        original.update(mode="standalone", archiveInput={"projectSha256": "c" * 64},
                        evidence="_dual_work/archive/0001/result.json",
                        previousEvidence="upstream.json", plotDate="2026-12-11",
                        plotDateSource={"job": "board/Gerber/job.gbrjob"})
        path.write_text(encode(original))
        for project, day, rules, failure in (
            ("c", None, None, "wrong manufacturing date"),
            ("b", original["plotDate"], None, "wrong standalone settings"),
            ("c", original["plotDate"], "a" * 64, "wrong standalone settings"),
            ("c", original["plotDate"], None, None),
        ):
            for tag in ("lite", "v5"):
                self.measure(tag, "repeat")
                result = self.results / f"0001.{tag}.json"
                row = json.loads(result.read_text())
                row["inputs"].update(project=project * 64, plotDate=day, rules=rules)
                result.write_text(encode(row))
            if failure:
                with self.assertRaisesRegex(ValueError, failure):
                    register_runs(*self.args)
                self.assertEqual(json.loads(path.read_text()), original)
            else:
                register_runs(*self.args)
        repeat = json.loads(path.read_text())
        self.assertEqual(repeat["run"], "repeat")
        self.assertEqual(repeat["archiveInput"]["source"], "_dual_work/archive/0001/source")
        for key in ("mode", "previousEvidence", "plotDate", "plotDateSource"):
            self.assertEqual(repeat[key], original[key])
        self.assertEqual(publish_refills(*self.args), {"0001": "standalone"})

    def test_saved_silk_requires_a_matching_choice_on_both_paths(self):
        def measure(tag, mode):
            self.measure(tag, "silk")
            result = self.results / f"0001.{tag}.json"
            row = json.loads(result.read_text())
            if mode is not None:
                row["inputs"]["silkText"] = mode
            result.write_text(encode(row))

        for tag in ("lite", "v5"):
            measure(tag, "saved")
        register_runs(*self.args)
        path = self.results.parent / "verified-refills/0001.json"
        pinned = json.loads(path.read_text())
        self.assertEqual(pinned["silkText"], "saved")
        for mode in (None, "redraw", "auto"):
            measure("lite", mode)
            with self.assertRaisesRegex(ValueError, "inputs differ"):
                register_runs(*self.args)
            measure("v5", mode)
            with self.assertRaisesRegex(ValueError, "silk text source"):
                register_runs(*self.args)
            self.assertEqual(json.loads(path.read_text()), pinned)
            measure("v5", "saved")

    def test_pinned_font_config_is_required_on_both_paths(self):
        for tag in ("lite", "v5"):
            self.measure(tag, "first")
        register_runs(*self.args)
        path = self.results.parent / "verified-refills/0001.json"
        pinned = dict(sha256="e" * 64, file="_dual_work/fonts.conf")
        original = dict(json.loads(path.read_text()), fontConfig=pinned)
        path.write_text(encode(original))
        for tag in ("lite", "v5"):
            result = self.results / f"0001.{tag}.json"
            row = json.loads(result.read_text())
            row["fontConfigSha256"] = pinned["sha256"]
            result.write_text(encode(row))
            if tag == "lite":
                with self.assertRaisesRegex(ValueError, "font configuration"):
                    register_runs(*self.args)
                self.assertEqual(json.loads(path.read_text()), original)
        register_runs(*self.args)
        self.assertEqual(json.loads(path.read_text())["fontConfig"], pinned)

        pinned["legacyKerning"] = "advance"
        path.write_text(encode(original))
        for tag in ("lite", "v5"):
            with self.assertRaisesRegex(ValueError, "manufacturing kerning"):
                register_runs(*self.args)
            self.assertEqual(json.loads(path.read_text()), original)
            result = self.results / f"0001.{tag}.json"
            row = json.loads(result.read_text())
            row["legacyKerning"] = "advance"
            result.write_text(encode(row))
        register_runs(*self.args)
        self.assertEqual(json.loads(path.read_text())["fontConfig"], pinned)

    def test_first_refill_must_not_mix_with_a_direct_run(self):
        self.measure("v5", "new")
        (self.results / "0001.lite.json").write_text('{"pass": true}')
        with self.assertRaisesRegex(ValueError, "unpaired"):
            register_runs(*self.args)
        self.assertFalse((self.results.parent / "verified-refills/0001.json").exists())

    def test_same_project_different_filled_board_is_rejected(self):
        for tag, letter in (("lite", "a"), ("v5", "b")):
            self.measure(tag, "new")
            file = self.results / f"0001.{tag}.json"
            row = json.loads(file.read_text())
            row["inputs"]["filled"] = letter * 64
            file.write_text(encode(row))
        with self.assertRaisesRegex(ValueError, "inputs differ"):
            register_runs(*self.args)
