"""Native integration for the independent Lite and V5 KiCad imports."""

import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import tempfile
import unittest
import warnings
from zipfile import ZipFile
from unittest.mock import patch


def archive_project(*args, **kwargs):
    return runpy.run_path(str(Path(__file__).with_name("import-kicad-zones.py")))["archive_project"](*args, **kwargs)


class RefillPair(unittest.TestCase):
    def setUp(self):
        self.check = runpy.run_path(str(Path(__file__).with_name("import-kicad-zones.py")))["verify_refill_pair"]
        self.board = b".kicad_pcb SHA-256 " + b"a" * 64 + b"\n"
        self.project = b".kicad_pro SHA-256 " + b"b" * 64 + b"\n"
        self.rules = b".kicad_dru SHA-256 " + b"c" * 64 + b"\n"
        self.filled = b"Filled PCB SHA-256 " + b"d" * 64 + b"\n"
        self.route = self.board + self.project + self.rules + self.filled

    def test_each_refill_must_use_the_requested_plot_date(self):
        day = "2024-02-29"
        dated = self.route.replace(self.filled, b"KiCad plot date 2024-02-29\n" + self.filled)
        self.check(dated * 2, day)
        for log in (dated + self.route, dated * 2 + b"KiCad plot date 2024-02-29\n",
                    dated + dated.replace(b"02-29", b"02-28")):
            with self.assertRaises(ValueError):
                self.check(log, day)
        with self.assertRaisesRegex(ValueError, "plot date"):
            self.check(dated * 2)

    def test_matching_inputs_allow_legacy_project_and_optional_rules(self):
        self.check(self.route + b"KiCad diagnostics\r\n" + self.route.replace(b"\n", b"\r\n"))
        legacy = self.board + self.project.replace(b".kicad_pro", b".pro") + self.filled
        self.check(legacy * 2)

    def test_changed_fill_or_input_is_not_a_pair(self):
        for entry in (self.board, self.project, self.rules, self.filled):
            with self.subTest(entry=entry):
                changed = entry[:-2] + b"0\n"
                with self.assertRaisesRegex(ValueError, "digests differ"):
                    self.check(self.route + self.route.replace(entry, changed))
        with self.assertRaisesRegex(ValueError, "digests differ"):
            self.check(self.route + self.route.replace(self.rules, b""))

    def test_incomplete_duplicate_and_malformed_digests(self):
        for bad in (b"", self.route, self.route * 3, self.board + self.route * 2,
                    (self.board + self.filled) * 2, self.route + self.route[:-3],
                    self.route * 2 + self.board):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                self.check(bad)

    def test_successful_exports_with_different_fills_are_not_published(self):
        module = runpy.run_path(str(Path(__file__).with_name("import-kicad-zones.py")))
        mismatch = self.route + self.route.replace(self.filled, self.filled[:-2] + b"0\n")
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "published"
            board = Path(tmp) / "board.kicad_pcb"
            board.write_bytes(b"source")
            argv = ["import-kicad-zones.py", str(board), str(output)]
            successful = subprocess.CompletedProcess([], 0, stderr=mismatch)
            with patch("sys.argv", argv), patch("sys.stderr") as err, \
                    patch("subprocess.run", return_value=successful), self.assertRaises(SystemExit) as exit_code:
                module["main"]()
            self.assertEqual(exit_code.exception.code, 2)
            self.assertIn("digests differ for Filled PCB", str(err.write.call_args_list))
            self.assertFalse(output.exists())


class ProjectArchive(unittest.TestCase):
    def test_standalone_rejects_existing_settings_before_loading(self):
        create = runpy.run_path(str(Path(__file__).with_name("import-kicad-zones.py")))["standalone_project"]
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for suffix in (".kicad_pro", ".pro", ".kicad_dru"):
                board = root / (suffix[1:] + ".kicad_pcb")
                board.write_bytes(b"source")
                board.with_suffix(suffix).write_bytes(b"settings")
                with self.assertRaisesRegex(ValueError, "cannot ignore"):
                    create(board, root / "private", "unused-python")

    def test_standalone_archive_requires_one_exact_unaccompanied_board(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            folder = root / "isolated"
            folder.mkdir()
            board = root / "local.kicad_pcb"
            board.write_bytes(b"source")
            archive = root / "unit.zip"
            entry = "factory/part.kicad_pcb"
            location = f"{archive}!/{entry}"
            for extra in ("part.kicad_pro", "part.pro", "part.kicad_dru",
                          "kicad-source/part.sources.json", "part.kicad_pcb", None):
                with self.subTest(extra=extra), warnings.catch_warnings():
                    warnings.filterwarnings("ignore", message="Duplicate name")
                    with ZipFile(archive, "w") as z:
                        z.writestr(entry, b"source" if extra else b"different")
                        if extra:
                            z.writestr("factory/" + extra, b"settings")
                    with self.assertRaisesRegex(ValueError, "Cannot ignore|duplicate PCB|SHA-256"):
                        archive_project(board, location, folder, standalone=True)
                    self.assertEqual(list(folder.iterdir()), [])

    def test_verified_siblings_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pcb = root / "local.kicad_pcb"
            pcb.write_bytes(b"source")
            archive = root / "test.zip"
            with ZipFile(archive, "w") as z:
                z.writestr("unit/part.kicad_pcb", b"source")
                z.writestr("part.kicad_pro", b"wrong folder")
                z.writestr("unit/part.pro", b"legacy")
                z.writestr("unit/part.kicad_pro", b"current")
                z.writestr("unit/part.kicad_dru", b"custom rules")
                z.writestr("unit/other.kicad_dru", b"other")
            project = archive_project(pcb, f"{archive}!/unit/part.kicad_pcb", root)
            self.assertEqual(project.read_bytes(), b"current")
            self.assertEqual(project.with_suffix(".kicad_dru").read_bytes(), b"custom rules")
            self.assertFalse(project.with_suffix(".pro").exists())
            self.assertEqual(pcb.read_bytes(), b"source")

    def test_no_guess_for_missing_duplicate_or_changed_source(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            pcb = root / "a.kicad_pcb"
            pcb.write_bytes(b"source")
            archive = root / "test.zip"
            location = f"{archive}!/a.kicad_pcb"
            with ZipFile(archive, "w") as z:
                z.writestr("a.kicad_pcb", b"source")
                z.writestr("other/a.kicad_pro", b"not a sibling")
            with self.assertRaisesRegex(ValueError, "Missing project"):
                archive_project(pcb, location, root)
            with warnings.catch_warnings(), ZipFile(archive, "a") as z:
                warnings.filterwarnings("ignore", message="Duplicate name")
                z.writestr("a.pro", b"first")
                z.writestr("a.pro", b"second")
            with self.assertRaisesRegex(ValueError, "ambiguous"):
                archive_project(pcb, location, root)
            pcb.write_bytes(b"different revision")
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                archive_project(pcb, location, root)
            self.assertFalse(pcb.with_suffix(".pro").exists())


@unittest.skipUnless(os.environ.get("KICAD_PYTHON"), "Set KICAD_PYTHON for both native imports")
class ManufacturingImport(unittest.TestCase):
    # Only the front layer has a keepout and an SMD pad. A pad override
    # must have the same effect as the corresponding explicit zone rule.
    source = b"""(kicad_pcb (version 20241229) (generator "pcbnew")
 (general (thickness 1.6))
 (layers (0 "F.Cu" signal) (2 "B.Cu" signal) (25 "Edge.Cuts" user))
 (setup (pad_to_mask_clearance 0))
 (net 0 "") (net 1 "GND")
 (gr_rect (start 0 0) (end 20 10) (stroke (width 0.05) (type solid)) (fill no) (layer "Edge.Cuts"))
 (footprint "Test" (layer "F.Cu") (at 5 5)
  (pad "1" smd rect (at 0 0) (size 2 2) (layers "F.Cu") (net 1 "GND")))
 (zone (net 0) (net_name "") (layer "F.Cu") (uuid "14c27af2-3074-4ad0-a696-c22787b24ede")
  (hatch edge 0.5) (connect_pads (clearance 0)) (min_thickness 0.15)
  (keepout (tracks allowed) (vias allowed) (pads allowed) (copperpour not_allowed) (footprints allowed))
  (fill (thermal_gap 0.5) (thermal_bridge_width 0.5))
  (polygon (pts (xy 9 0) (xy 11 0) (xy 11 10) (xy 9 10))))
 (zone (net 1) (net_name "GND") (layers "F.Cu" "B.Cu") (uuid "749a69cd-ffc3-48a4-9b09-4447d292ab6c")
  (hatch edge 0.5) (connect_pads (clearance 0.2)) (min_thickness 0.15)
  (filled_areas_thickness no)
  (fill yes (thermal_gap 0.5) (thermal_bridge_width 0.5) (island_removal_mode 1))
  (polygon (pts (xy 1 1) (xy 19 1) (xy 19 9) (xy 1 9)))))
"""

    def test_plot_date_used_before_copper_clearance_and_export(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            board = root / "date.kicad_pcb"
            project = board.with_suffix(".kicad_pro")
            text = b'(gr_text "${CURRENT_DATE} ${BUILD}" (at 10 5) (layer "B.Cu")' \
                   b' (effects (font (size 0.5 0.5) (thickness 0.1))))'
            data = self.source.replace(b"(gr_rect", text + b" (gr_rect")
            settings = b'{"text_variables":{"BUILD":"rev-${CURRENT_DATE}"}}'
            board.write_bytes(data)
            project.write_bytes(settings)
            command = [os.environ["KICAD_PYTHON"], Path(__file__).with_name("import-kicad-zones.py"), board]
            for options in (["--plot-date", "2023-02-29"], ["--direct", "--plot-date", "2024-02-29"]):
                denied = subprocess.run([*command, root / "invalid", *options], capture_output=True)
                self.assertNotEqual(denied.returncode, 0)
                self.assertFalse((root / "invalid").exists())
            subprocess.run([*command, root / "dated", "--plot-date", "2024-02-29"], check=True)
            self.assertEqual(board.read_bytes(), data)
            self.assertEqual(project.read_bytes(), settings)
            # An independent run with literal text must generate the same voids and strokes.
            board.write_bytes(data.replace(b"${CURRENT_DATE} ${BUILD}", b"2024-02-29 rev-2024-02-29"))
            subprocess.run([*command, root / "literal"], check=True)
            expected = (root / "literal/lite/CopperBottom.GBL").read_bytes()
            self.assertGreater(expected.count(b"D01*"), 100)
            for route in ("lite", "v5"):
                self.assertEqual((root / "dated" / route / "CopperBottom.GBL").read_bytes(), expected)

    def test_detached_hatch_project(self):
        # A stale solid cache cannot supply the holes of the new two-layer grid.
        data = self.source.replace(
            b"(fill yes (thermal_gap", b"(fill yes (mode hatch) (hatch_thickness 0.3)"
            b" (hatch_gap 0.8) (hatch_orientation 45) (thermal_gap")
        data = data.rstrip()[:-2] + b"""
 (filled_polygon (layer "F.Cu") (pts (xy 1 1) (xy 19 1) (xy 19 9) (xy 1 9)))))"""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            board = root / "a.b.kicad_pcb"
            board.write_bytes(data)
            folder = root / "kicad-source"
            folder.mkdir()
            project = folder / "a.b.kicad_pro"
            project.write_bytes(b'{"meta":{"version":1}}')
            rules = project.with_suffix(".kicad_dru")
            rules.write_bytes(b"(version 1)")
            hashes = {f.name: hashlib.sha256(f.read_bytes()).hexdigest() for f in (board, project, rules)}
            index = project.with_suffix(".sources.json")
            index.write_text(json.dumps({"commit": "a" * 40, "sha256": hashes}))
            cmd = [os.environ["KICAD_PYTHON"], Path(__file__).with_name("import-kicad-zones.py"), board]
            cached = root / "cached"
            subprocess.run([*cmd, cached, "--direct"], check=True, stdout=subprocess.DEVNULL)
            out = root / "grid"
            subprocess.run([*cmd, out], check=True, stdout=subprocess.DEVNULL)
            self.assertEqual(board.read_bytes(), data)
            audit = json.loads(subprocess.check_output([
                "node", Path(__file__).with_name("check-kicad-copper.js"), out / "lite.hqpcbx",
                out / "v5.hqpcbx", board, "--refill-zones"]))
            self.assertEqual(audit["lite"]["sourceGroupsSha256"], audit["v5"]["sourceGroupsSha256"])
            explicit = root / "explicit"
            subprocess.run([*cmd, explicit, "--project", project], check=True, stdout=subprocess.DEVNULL)
            for name in ("CopperTop.GTL", "CopperBottom.GBL"):
                expected = (explicit / "lite" / name).read_bytes()
                self.assertGreater(expected.count(b"D01*"), 100)
                for route in ("lite", "v5"):
                    self.assertEqual((out / route / name).read_bytes(), expected)
            for route in ("lite", "v5"):
                self.assertNotEqual((cached / route / "CopperTop.GTL").read_bytes(),
                                    (out / route / "CopperTop.GTL").read_bytes())

            def reject(message, *args):
                failed = root / "failed"
                p = subprocess.run([*cmd, failed, *args], capture_output=True)
                self.assertNotEqual(p.returncode, 0)
                self.assertIn(message, p.stderr)
                self.assertFalse(failed.exists())

            reject(b"cannot ignore", "--standalone")
            reject(b"--direct cannot be combined", "--direct", "--project", project)
            reject(b"external rules", "--rules", rules)
            for f in (board, project, rules):
                original = f.read_bytes()
                f.write_bytes(original + b" ")
                reject(b"SHA-256 mismatch")
                f.write_bytes(original)
            rules.unlink()
            reject(b"unexpected input set")
            project.with_suffix(".pro").write_bytes(b"")
            reject(b"one detached project")

    def test_explicit_standalone_import_preserves_source_directory(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            source = root / "source"
            source.mkdir()
            board = source / "independent board.kicad_pcb"
            board.write_bytes(self.source)
            out = root / "result"
            cmd = [os.environ["KICAD_PYTHON"], Path(__file__).with_name("import-kicad-zones.py"),
                   board, out]
            missing = subprocess.run(cmd, capture_output=True)
            self.assertNotEqual(missing.returncode, 0)
            self.assertIn(b".kicad_pro", missing.stderr)
            self.assertFalse(out.exists())
            subprocess.run([*cmd, "--standalone"], check=True, stdout=subprocess.DEVNULL)
            self.assertEqual(list(source.iterdir()), [board])
            # A local checkout can contain settings acquired after the original ZIP.
            index = source / "kicad-source" / board.with_suffix(".sources.json").name
            index.parent.mkdir()
            index.write_bytes(b"other project")
            archive = root / "factory.zip"
            with ZipFile(archive, "w") as z:
                z.writestr("hw/original.kicad_pcb", self.source)
                z.writestr("other/original.kicad_pro", b"unrelated")
            isolated = root / "from-archive"
            selected = [*cmd[:-1], isolated, "--standalone"]
            denied = subprocess.run(selected, capture_output=True)
            self.assertNotEqual(denied.returncode, 0)
            self.assertIn(b"cannot ignore", denied.stderr)
            subprocess.run([*selected, "--archive-board", f"{archive}!/hw/original.kicad_pcb"],
                           check=True, stdout=subprocess.DEVNULL)
            self.assertEqual(index.read_bytes(), b"other project")
            self.assertCountEqual(source.iterdir(), [board, index.parent])
            self.assertEqual(board.read_bytes(), self.source)
            for name, count in (("CopperTop.GTL", 2), ("CopperBottom.GBL", 1)):
                layer = (out / "lite" / name).read_bytes()
                self.assertEqual(layer.count(b"G36*"), count)
                self.assertEqual(layer, (out / "v5" / name).read_bytes())
                for tag in ("lite", "v5"):
                    self.assertEqual(layer, (isolated / tag / name).read_bytes())

    def test_dotted_beziers_use_board_and_footprint_coordinates(self):
        board_curve = b'''(gr_curve (pts (xy 2 2) (xy 2.25 2) (xy 2.75 2) (xy 3 2))
            (stroke (width 0.1) (type dot)) (layer "F.SilkS"))'''
        local_curve = b'''(fp_curve (pts (xy 0 0) (xy 0.25 0) (xy 0.75 0) (xy 1 0))
            (stroke (width 0.1) (type dot)) (layer "F.SilkS"))'''
        source = self.source.replace(b'(25 "Edge.Cuts" user)', b'(5 "F.SilkS" user) (25 "Edge.Cuts" user)')
        source = source.replace(b'(gr_rect', board_curve + b' (gr_rect')
        source = source.replace(b'(pad "1"', local_curve + b' (pad "1"')
        with tempfile.TemporaryDirectory() as tmp:
            board = Path(tmp) / "marks.kicad_pcb"
            board.write_bytes(source)
            out = Path(tmp) / "out"
            subprocess.run([os.environ["KICAD_PYTHON"], Path(__file__).with_name("import-kicad-zones.py"),
                            board, out, "--standalone"], check=True, stdout=subprocess.DEVNULL)
            # 0.02 mm ink + 0.4 mm gap, restarting for each distinct curve.
            for tag in ("lite", "v5"):
                layer = (out / tag / "SilkTop.GTO").read_bytes()
                marks = re.findall(rb'X(-?\d+)Y(-?\d+)D0[12]\*', layer)
                expected = [(base + delta + end, -base) for base in (2000000, 5000000)
                            for delta in (0, 420000, 840000) for end in (0, 20000)]
                self.assertCountEqual([(int(x), int(y)) for x, y in marks], expected)
            self.assertEqual(board.read_bytes(), source)

    def test_refill_refreshes_pad_and_via_zone_connections(self):
        # The pad opts out of zones. The via has no matching zone on In2.
        # Their source caches still claim those inner rings should flash.
        source = self.source.replace(b'(2 "B.Cu" signal)',
                                     b'(4 "In1.Cu" signal) (6 "In2.Cu" signal) (2 "B.Cu" signal)')
        source = source.replace(b'(layers "F.Cu" "B.Cu")', b'(layer "In1.Cu")')
        source = source.replace(b'smd rect (at 0 0) (size 2 2) (layers "F.Cu") (net 1 "GND")',
                                b'thru_hole circle (at 0 0) (size 2 2) (drill 1) (layers "*.Cu")'
                                b' (remove_unused_layers yes) (keep_end_layers yes)'
                                b' (zone_layer_connections "In1.Cu") (net 1 "GND") (zone_connect 0)'
                                b' (uuid "30175953-b4fa-4fcd-be4c-6e35dd3e32d1")')
        source = source.rstrip()[:-1] + b"""
 (via (at 15 5) (size 1.2) (drill 0.5) (layers "F.Cu" "B.Cu")
   (remove_unused_layers yes) (keep_end_layers yes) (zone_layer_connections "In2.Cu")
   (net 1) (uuid "8cfb7fc0-dd06-4a1f-a6e1-1b7d14f6be97")))"""
        with tempfile.TemporaryDirectory() as tmp:
            board = Path(tmp) / "rings.kicad_pcb"
            board.write_bytes(source)
            board.with_suffix(".kicad_pro").write_bytes(b'{"meta":{"version":1}}')
            out = board.parent / "result"
            subprocess.run([os.environ["KICAD_PYTHON"], Path(__file__).with_name("import-kicad-zones.py"),
                            board, out], check=True, stdout=subprocess.DEVNULL)
            self.assertEqual(board.read_bytes(), source)
            for route in ("lite", "v5"):
                inner = (out / route / "CopperConductor2.G1").read_bytes()
                # Accept padded and leading-zero-suppressed Gerber coordinates.
                self.assertNotRegex(inner, rb'X0*5000000Y-0*5000000D0?3\*')
                self.assertRegex(inner, rb'X0*15000000Y-0*5000000D0?3\*')
                empty = out / route / "CopperConductor3.G2"
                if empty.exists():
                    self.assertNotRegex(empty.read_bytes(), rb'D0?3\*')

    def test_connections_and_islands(self):
        with tempfile.TemporaryDirectory() as tmp:
            board = Path(tmp) / "z.kicad_pcb"
            project = board.with_suffix(".kicad_pro")
            project.write_bytes(b'{"meta":{"filename":"z.kicad_pro","version":1}}')

            def run(mode, pad=b""):
                output = Path(tmp) / ((mode + pad).decode() or "thermal")
                data = self.source.replace(b"(connect_pads (clearance 0.2)",
                                           b"(connect_pads " + mode + b" (clearance 0.2)")
                data = data.replace(b'(net 1 "GND")))', b'(net 1 "GND")' + pad + b'))')
                board.write_bytes(data)
                subprocess.run([os.environ["KICAD_PYTHON"], Path(__file__).with_name("import-kicad-zones.py"),
                                board, output], check=True, stdout=subprocess.DEVNULL)
                self.assertEqual(board.read_bytes(), data)
                # 两路结果相同仍可能一起漏岛。按本次源规则独立核验所有实际边和分组。
                check = ["node", Path(__file__).with_name("check-kicad-copper.js"),
                         output / "lite.hqpcbx", output / "v5.hqpcbx", board, "--project", project]
                audit = json.loads(subprocess.check_output(check))
                self.assertEqual(audit["lite"]["sourceGroupsSha256"], audit["v5"]["sourceGroupsSha256"])
                if mode == b"no":
                    # 两份已保存的全连接工程彼此一致，但都不符合当前的禁连规则。
                    check[2:4] = [Path(tmp) / "yes" / f"{route}.hqpcbx" for route in ("lite", "v5")]
                    stale = subprocess.run(check, capture_output=True)
                    self.assertNotEqual(stale.returncode, 0)
                    self.assertIn("源区与正式 ACTUAL", stale.stderr.decode())
                layers = []
                for name, count in (("CopperTop.GTL", 2), ("CopperBottom.GBL", 1)):
                    gerber = (output / "lite" / name).read_bytes()
                    self.assertEqual(gerber, (output / "v5" / name).read_bytes())
                    self.assertEqual(gerber.count(b"G36*"), count)
                    layers.append(gerber)
                return layers

            # An empty mode selects KiCad's thermal connection default.
            full = run(b"yes")
            thermal = run(b"")
            isolated = run(b"no")
            self.assertEqual(run(b"thru_hole_only"), full)
            self.assertEqual(run(b"yes", b"(zone_connect 1)"), thermal)
            self.assertEqual(len({full[0], thermal[0], isolated[0]}), 3)
            self.assertEqual(full[1], thermal[1])
            self.assertEqual(full[1], isolated[1])

    def test_legacy_physical_fill_and_silk_hatch(self):
        # The two inputs describe the same design. The flag concerns only the
        # stored cache and must not change fresh physical boundaries.
        source = self.source.replace(b'(25 "Edge.Cuts"', b'(5 "F.SilkS" user) (25 "Edge.Cuts"')
        source = source.rstrip()[:-1] + b"""
 (zone (net 0) (net_name "") (layer "F.SilkS") (tstamp 33ad7af4-5f27-449b-b2fd-04716ceb119a)
  (hatch edge 0.5) (connect_pads (clearance 0.2)) (min_thickness 0.15)
  (fill yes (mode hatch) (thermal_gap 0.5) (thermal_bridge_width 0.5)
    (hatch_thickness 0.3) (hatch_gap 0.8) (hatch_orientation 45))
  (polygon (pts (xy 2 2) (xy 8 2) (xy 8 8) (xy 2 8)))))
"""
        with tempfile.TemporaryDirectory() as tmp:
            board = Path(tmp) / "hatch.kicad_pcb"
            board.with_suffix(".kicad_pro").write_bytes(b'{"meta":{"version":1}}')
            expected = {}
            for name, flag in (("physical", b"(filled_areas_thickness no)"), ("legacy", b"")):
                data = source.replace(b"(filled_areas_thickness no)", flag)
                board.write_bytes(data)
                out = board.parent / name
                subprocess.run([os.environ["KICAD_PYTHON"], Path(__file__).with_name("import-kicad-zones.py"),
                                board, out], check=True, stdout=subprocess.DEVNULL)
                self.assertEqual(board.read_bytes(), data)
                for file in ("CopperTop.GTL", "CopperBottom.GBL", "SilkTop.GTO"):
                    for route in ("lite", "v5"):
                        gerber = (out / route / file).read_bytes()
                        self.assertIn(b"G36*", gerber)
                        self.assertEqual(gerber, expected.setdefault(file, gerber))

    def test_inner_flashes_follow_refilled_connections(self):
        # Both islands on In1 have a via. Only one via also touches an
        # In2 track. The second via has a stale In2 override in the input.
        prefix, copper = self.source.split(b' (zone (net 1)', 1)
        prefix = prefix.replace(b'(2 "B.Cu"', b'(4 "In1.Cu" signal) (6 "In2.Cu" signal) (2 "B.Cu"')
        prefix = prefix.replace(b'(layer "F.Cu") (uuid "14c27', b'(layer "In1.Cu") (uuid "14c27')
        copper = copper.replace(b'(layers "F.Cu" "B.Cu")', b'(layer "In1.Cu")')
        vias = b"""
 (via (at 4 5) (size 0.8) (drill 0.4) (layers "F.Cu" "B.Cu")
  (remove_unused_layers yes) (keep_end_layers yes) (net 1)
  (uuid "c785adcd-92fc-42dc-b024-60c1b09aac7e"))
 (via (at 16 5) (size 0.8) (drill 0.4) (layers "F.Cu" "B.Cu")
  (remove_unused_layers yes) (keep_end_layers yes) (zone_layer_connections "In2.Cu")
  (net 1) (uuid "df31db3e-35ae-4373-907f-3f4f3fc84454"))
 (segment (start 4 5) (end 7 5) (width 0.2) (layer "In2.Cu") (net 1))
"""
        data = prefix + vias + b' (zone (net 1)' + copper
        with tempfile.TemporaryDirectory() as tmp:
            board = Path(tmp) / "contacts.kicad_pcb"
            board.write_bytes(data)
            board.with_suffix(".kicad_pro").write_bytes(b'{"meta":{"version":1}}')
            out = board.parent / "out"
            subprocess.run([os.environ["KICAD_PYTHON"], Path(__file__).with_name("import-kicad-zones.py"),
                            board, out], check=True, stdout=subprocess.DEVNULL)
            self.assertEqual(board.read_bytes(), data)
            for route in ("lite", "v5"):
                for layer, xs in ((1, [4, 16]), (2, [4])):
                    film = (out / route / f"CopperConductor{layer + 1}.G{layer}").read_bytes()
                    flashes = re.findall(rb"X(-?\d+)Y(-?\d+)D03\*", film)
                    self.assertEqual(sorted((int(x), int(y)) for x, y in flashes),
                                     [(x * 1000000, -5000000) for x in xs], (route, layer))
                    self.assertEqual(film.count(b"G36*"), 2 if layer == 1 else 0)

    def test_mask_and_paste_islands_without_a_saved_fill(self):
        source = self.source.replace(b'(25 "Edge.Cuts"', b'(1 "F.Mask" user) (13 "F.Paste" user) (25 "Edge.Cuts"')
        # A cached footprint island outside the board-level opening must not
        # be plotted. The board zone below still needs its own native refill.
        source = source.replace(b'(pad "1"', b"""
 (zone (net 0) (net_name "") (layer "F.Paste") (tstamp 03030303)
  (hatch edge 0.5) (connect_pads (clearance 0)) (min_thickness 0.15)
  (fill yes (thermal_gap 0.5) (thermal_bridge_width 0.5))
  (polygon (pts (xy 12 2) (xy 18 2) (xy 18 8) (xy 12 8)))
  (filled_polygon (layer "F.Paste") (pts (xy 12 2) (xy 18 2) (xy 18 8) (xy 12 8))))
 (pad "1" """)
        source = source.rstrip()[:-1]
        for key, layer in ((b'01010101', b'F.Mask'), (b'02020202', b'F.Paste')):
            source += b"""
 (zone (net 0) (net_name "") (layer "%s") (tstamp %s)
  (hatch edge 0.5) (connect_pads (clearance 0.2)) (min_thickness 0.15)
  (fill yes (thermal_gap 0.5) (thermal_bridge_width 0.5))
  (polygon (pts (xy 2 2) (xy 8 2) (xy 8 8) (xy 2 8))))""" % (layer, key)
        with tempfile.TemporaryDirectory() as tmp:
            board = Path(tmp) / "openings.kicad_pcb"
            board.write_bytes(source + b')')
            board.with_suffix(".kicad_pro").write_bytes(b'{"meta":{"version":1}}')
            out = board.parent / "out"
            subprocess.run([os.environ["KICAD_PYTHON"], Path(__file__).with_name("import-kicad-zones.py"),
                            board, out], check=True, stdout=subprocess.DEVNULL)
            self.assertEqual(board.read_bytes(), source + b')')
            for name in ("Soldermask_Top.GBR", "Pastemask_Top.GBR"):
                layer = (out / "lite" / name).read_bytes()
                self.assertEqual(layer.count(b"G36*"), 1)
                self.assertNotIn(b"X18000000", layer)
                self.assertEqual(layer, (out / "v5" / name).read_bytes())

    def test_legacy_project_and_repeated_timestamps(self):
        # Two different copper layers share the old zero timestamp. Only
        # the front one crosses the keepout, so their island counts differ.
        prefix, copper = self.source.split(b' (zone (net 1)', 1)
        copper = b' (zone (net 1)' + copper.rstrip()[:-1]
        copper = copper.replace(b'(uuid "749a69cd-ffc3-48a4-9b09-4447d292ab6c")', b'(tstamp 0)')
        source = prefix + b''.join(copper.replace(b'(layers "F.Cu" "B.Cu")', layer)
                                  for layer in (b'(layer "B.Cu")', b'(layer "F.Cu")')) + b')'
        # Older projects can declare the version only in the PCB editor group.
        pro = b'last_client=pcbnew\r\n[pcbnew]\r\nversion=1\r\n'
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            board = root / "legacy.kicad_pcb"
            project = board.with_suffix(".pro")
            board.write_bytes(source)
            project.write_bytes(pro)
            out = root / "out"
            subprocess.run([os.environ["KICAD_PYTHON"], Path(__file__).with_name("import-kicad-zones.py"),
                            board, out], check=True, stdout=subprocess.DEVNULL)
            self.assertEqual(project.read_bytes(), pro)
            self.assertEqual(board.read_bytes(), source)
            self.assertFalse(board.with_suffix(".kicad_pro").exists())
            for name, count in (("CopperTop.GTL", 2), ("CopperBottom.GBL", 1)):
                layer = (out / "lite" / name).read_bytes()
                self.assertEqual(layer.count(b"G36*"), count)
                self.assertEqual(layer, (out / "v5" / name).read_bytes())

    def test_legacy_same_stamp_on_one_layer_from_archive(self):
        # Two front zones share a timestamp and a net. The keepout only
        # cuts the wide zone. Each actual island must be plotted once.
        prefix, copper = self.source.split(b' (zone (net 1)', 1)
        copper = b' (zone (net 1)' + copper.rstrip()[:-1]
        copper = copper.replace(b'(uuid "749a69cd-ffc3-48a4-9b09-4447d292ab6c")', b'(tstamp 0)')
        copper = copper.replace(b'(layers "F.Cu" "B.Cu")', b'(layer "F.Cu")')
        wide = copper.replace(b'(xy 19 ', b'(xy 14 ')
        narrow = copper.replace(b'(xy 1 ', b'(xy 16 ')
        source = prefix + narrow + wide + b')'
        with tempfile.TemporaryDirectory() as tmp:
            board = Path(tmp) / "source.kicad_pcb"
            board.write_bytes(source)
            out = board.parent / "result"
            archive = board.parent / "project.zip"
            with ZipFile(archive, "w") as z:
                z.writestr("hw/source.kicad_pcb", source)
                z.writestr("hw/source.pro", b'[pcbnew]\nversion=1\n')
            subprocess.run([os.environ["KICAD_PYTHON"], Path(__file__).with_name("import-kicad-zones.py"),
                            board, out, "--archive-board", f"{archive}!/hw/source.kicad_pcb"],
                           check=True, stdout=subprocess.DEVNULL)
            self.assertEqual(board.read_bytes(), source)
            self.assertFalse(board.with_suffix(".pro").exists())
            for route in ("lite", "v5"):
                self.assertEqual((out / route / "CopperTop.GTL").read_bytes().count(b"G36*"), 3)
