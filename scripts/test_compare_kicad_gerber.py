"""Run with the gerber_compare Python environment and PYTHONPATH."""

import json
from pathlib import Path
import runpy
import tempfile
import unittest


compare = runpy.run_path(str(Path(__file__).with_name("compare-kicad-gerber.py")))


class KiCadGerberComparison(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.board = Path(temp.name) / "board.kicad_pcb"
        self.board.touch()
        self.folder = self.board.parent / "Gerber"
        self.folder.mkdir()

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


if __name__ == "__main__":
    unittest.main()
