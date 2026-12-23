"""Run with the gerber_compare Python environment and PYTHONPATH."""

from contextlib import redirect_stdout, redirect_stderr
import io
import json
from pathlib import Path
import runpy
import tempfile
import unittest


compare = runpy.run_path(str(Path(__file__).with_name("compare-kicad-gerber.py")))
hatch = runpy.run_path(str(Path(__file__).with_name("check-kicad-hatch.py")))


class KiCadGerberComparison(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.board = Path(temp.name) / "board.kicad_pcb"
        self.board.touch()
        self.folder = self.board.parent / "Gerber"
        self.folder.mkdir()

    def test_grid_edges_keep_direction_multiplicity_and_polarity(self):
        from collections import Counter
        layer = self.folder / "top.gbr"
        triangle = "G36*\nX0Y0D02*\nX1000000Y0D01*\nX0Y1000000D01*\nX0Y0D01*\nG37*\n"
        layer.write_text("%FSLAX46Y46*%\n%MOMM*%\nG01*\n" + triangle + "%LPC*%\n" + triangle + "M02*\n")
        points = [(0, 0), (1000000, 0), (0, 1000000)]
        source = Counter(hatch["ring_edges"](points))
        self.assertEqual(hatch["matched"](source + source, layer), 3)
        self.assertEqual(hatch["matched"](Counter(hatch["ring_edges"](points[::-1])), layer), 0)

    def test_offset_is_a_difference(self):
        def flash(name, x):
            path = self.folder / name
            path.write_text(
                "%FSLAX46Y46*%\n%MOMM*%\n%ADD10C,1.0*%\nD10*\n"
                f"X{x:010d}Y0001000000D03*\nM02*\n"
            )
            return path

        gold = flash("gold.gbr", 1000000)
        shifted = flash("shifted.gbr", 4000000)
        self.assertEqual(compare["significant_area"](gold, gold), 0)
        self.assertGreater(compare["significant_area"](gold, shifted), 1.5)

    def test_declared_layer_overrides_filename_and_unlisted_files_fail(self):
        reference = self.folder / "A\u030a-B_Cu.gbr"
        reference.touch()
        job = self.folder / "board.gbrjob"
        job.write_text(json.dumps({"FilesAttributes": [
            {"Path": "Å-B_Cu.gbr", "FileFunction": "Copper,L1,Top"}
        ]}))
        layers = compare["reference_layers"](self.board)
        self.assertEqual(layers["CopperTop.GTL"][0].name, reference.name)
        (self.folder / "unlisted.gbr").touch()
        with self.assertRaises(ValueError):
            compare["reference_layers"](self.board)

    def test_identical_shifted_exports_cannot_pass_and_one_error_does_not_hide_v5(self):
        root = self.board.parent / "outputs"
        gold = self.folder / "board.gbr"
        gold.write_text("%FSLAX46Y46*%\n%MOMM*%\n%ADD10C,1.0*%\nD10*\n"
                        "X0001000000Y0001000000D03*\nM02*\n")
        layers = {"CopperTop.GTL": (gold, "Copper,L1,Top")}
        for route in ("lite", "v5"):
            (root / route).mkdir(parents=True)
            (root / route / "CopperTop.GTL").write_text(gold.read_text().replace("X0001", "X0004"))
        with redirect_stdout(io.StringIO()) as output:
            self.assertFalse(compare["compare_both"](layers, root))
        self.assertEqual(output.getvalue().count("FAIL"), 2)
        (root / "lite" / "CopperTop.GTL").unlink()
        (root / "v5" / "CopperTop.GTL").write_bytes(gold.read_bytes())
        with redirect_stderr(io.StringIO()) as err, redirect_stdout(io.StringIO()) as output:
            self.assertFalse(compare["compare_both"](layers, root))
        self.assertIn("lite  ERROR", err.getvalue())
        self.assertIn("v5  PASS", output.getvalue())
        (root / "lite" / "CopperTop.GTL").write_bytes(gold.read_bytes())
        with redirect_stdout(io.StringIO()):
            self.assertTrue(compare["compare_both"](layers, root))


if __name__ == "__main__":
    unittest.main()
