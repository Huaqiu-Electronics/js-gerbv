from collections import Counter
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from scripts.check_kicad_copper_edges import boundary_delta, ranked_layers, reference_delta, region_edges


class RegionEdges(unittest.TestCase):
    header = b"%FSLAX46Y46*%\n%MOMM*%\n"
    start = b"G36*X0Y0D02*G01*X1Y0D01*X1Y-1D01*"

    def test_one_nm_and_exact_closure(self):
        expected = Counter([((0, 0), (1, 0)), ((1, 0), (1, -1)), ((1, -1), (0, 0))])
        for end in (b"G37*", b"X0Y0D01*G37*"):
            self.assertEqual(region_edges(self.header + self.start + end), (1, expected))

    def test_region_codes_in_pin_names_and_comments_are_not_commands(self):
        drawing = self.header + self.start + b"G37*"
        metadata = b"%TO.P,J1,G36*%\r\nG04 pin G37*\n%TO.P,J1,G37*%\n"
        self.assertEqual(region_edges(self.header + metadata + self.start + b"G37*"),
                         region_edges(drawing))
        with self.assertRaises(ValueError):
            region_edges(self.header + self.start + b"%TO.P,J1,G37*%")

    def test_bridge_direction_and_multiplicity(self):
        shape = self.start + b"G01X1Y0D01*X0Y1D01*G37*"
        count, edges = region_edges(self.header + shape + shape)
        self.assertEqual(count, 2)
        self.assertEqual(edges[((1, 0), (1, -1))], 2)
        self.assertEqual(edges[((1, -1), (1, 0))], 2)
        self.assertEqual(edges[((1, 0), (0, 0))], 0)

    def test_reverse_preserves_endpoints_but_changes_signed_boundary(self):
        a, b = (5, 1), (1, 8)
        self.assertEqual(boundary_delta(Counter([(a, b)]), Counter([(b, a)])),
                         dict(missingUndirected=0, extraUndirected=0, sameSignedBoundary=False))

    def test_reference_counts_each_direction_and_duplicate_even_when_exports_match(self):
        a, b = (5, 1), (1, 8)
        reference = Counter([(a, b), (a, b)])
        plot = Counter([(a, b), (b, a), (b, a)])
        self.assertEqual(reference_delta(reference, plot), dict(missingVsReference=1, extraVsReference=2))
        self.assertEqual(reference_delta(plot, plot), dict(missingVsReference=0, extraVsReference=0))

    def test_bridge_and_collinear_split_cancel_but_one_nm_kink_does_not(self):
        a, b, c, h = (0, 4), (2, 2), (4, 0), (1, 2)
        full = Counter([(a, c)])
        split = Counter([(a, b), (b, h), (h, b), (b, c)])
        self.assertTrue(boundary_delta(full, split)["sameSignedBoundary"])
        self.assertFalse(boundary_delta(full, Counter([(a, h), (h, c)]))["sameSignedBoundary"])
        self.assertFalse(boundary_delta(full, split + split)["sameSignedBoundary"])

    def test_reject_unsupported_region_or_coordinates(self):
        for invalid in (self.start, self.start + b"G03*X0Y0D01*G37*",
                        self.start + b"X4Y4D02*G37*", self.start + b"X4D01*G37*"):
            with self.assertRaises(ValueError):
                region_edges(self.header + invalid)
        with self.assertRaises(ValueError):
            region_edges(self.header.replace(b"MOMM", b"MOIN") + self.start + b"G37*")

    def test_rank_each_physical_layer_by_larger_route_score(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp)
            final = root / "_dual_work" / "timed-final"
            final.mkdir(parents=True)
            for tag, top in (("lite", 2.0), ("v5", 4.0)):
                layers = [dict(label="F.Cu", sig=top), dict(label="B.Cu", sig=3.0),
                          dict(label="F Mask", sig=20.0)]
                path = final / f"0001.{tag}.json"
                path.write_text(json.dumps(dict(layers=layers)))
            self.assertEqual(ranked_layers(root, ["0001"]), [
                (("0001", "F.Cu"), dict(lite=20000, v5=40000)),
                (("0001", "B.Cu"), dict(lite=30000, v5=30000)),
            ])
            path.write_text(json.dumps(dict(layers=layers[1:])))
            with self.assertRaises(ValueError):
                ranked_layers(root, ["0001"])
