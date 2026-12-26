import unittest

from scripts.check_kicad_copper_reports import copper_files, published_rows, report_rows, values


class CopperReports(unittest.TestCase):
    def setUp(self):
        self.job = {"FilesAttributes": [
            {"FileFunction": "Copper,L2,Bot", "Path": "back.gbr"},
            {"FileFunction": "Copper,L1,Top", "Path": "F1_Cu.gbr"},
            {"FileFunction": "Profile", "Path": "outline.gbr"},
        ]}
        self.files = copper_files(self.job, 2)
        self.text = """| F.Cu | `F1_Cu.gbr` | `CopperTop.GTL` | 50.6873 | 51 | 1 | 1 | FAIL |
| B.Cu | `back.gbr` | `CopperBottom.GBL` | 0.0499 | 0.05 | 1 | 0 | PASS |
| Edge | `outline.gbr` | `BoardOutline.GKO` | 0 | 0 | 0 | 0 | PASS |"""

    def read(self, text):
        return values(report_rows(text), self.files, check_ref=True)

    def test_equal_verdict_does_not_hide_a_stale_score(self):
        old = self.read(self.text)
        new = self.read(self.text.replace("50.6873", "0.4066"))
        self.assertEqual(old["F.Cu"], (506873, False, False))
        self.assertEqual(new["F.Cu"], (4066, False, False))
        self.assertEqual(new["B.Cu"], (499, True, False))

    def test_wrong_file_missing_layer_duplicate_and_threshold(self):
        for invalid in [self.text.replace("F1_Cu.gbr", "back.gbr"), self.text.splitlines()[0],
                        self.text + "\n" + self.text, self.text.replace("0.0499", "0.0500")]:
            with self.subTest(text=invalid), self.assertRaises(ValueError):
                self.read(invalid)

    def test_duplicate_job_mapping(self):
        self.job["FilesAttributes"].append(self.job["FilesAttributes"][0])
        with self.assertRaises(ValueError):
            copper_files(self.job, 2)

    def test_published_table_keeps_routes_separate(self):
        text = """## 逐板结果
| 0078_X | 2 | FAIL | 1 | 2 | 50.6873 | F Silk:2.0000<br>F.Cu:50.6873 | FAIL | 3 | 4 | 0.4066 | F.Cu:0.4066 |
| 0080_X | 2 | PASS | 1 | 2 | 0.0100 |  | PASS | 1 | 2 | 0.0100 |  |"""
        result = published_rows(text)
        self.assertEqual(result["0078_X"], {"lite": {"F.Cu": "50.6873"}, "v5": {"F.Cu": "0.4066"}})
        self.assertEqual(result["0080_X"], {"lite": {}, "v5": {}})
        with self.assertRaises(ValueError):
            published_rows(text + "\n" + text.splitlines()[1])
