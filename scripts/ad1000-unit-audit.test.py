from importlib import import_module
from types import SimpleNamespace
import unittest

audit = import_module("ad1000-unit-audit")


class EdgeTests(unittest.TestCase):
    def test_identical_physical_edges_must_be_distinguished_from_real_offsets(self):
        def layer(unit, x, y, polarity="D"):
            region = SimpleNamespace(contours=[[(x, 0), (x, y)]], polarity=polarity)
            return SimpleNamespace(unit=unit, regions=[region])

        def differences(actual):
            return list(audit.mismatches(layer("inch", 3.625, 1), actual,
                                         (0.635, 0, 100, 30), 2540))

        edge, = differences(layer("mm", 92.075, 25.4))
        self.assertEqual((int(edge["nativePx"]), int(edge["outputPx"])), (9143, 9144))
        self.assertFalse(differences(layer("mm", 92.075001, 25.4)))
        self.assertFalse(differences(layer("mm", 92.075, 25.400001)))
        self.assertFalse(differences(layer("mm", 92.075, 25.4, "C")))
        self.assertFalse(differences(layer("inch", 3.625, 1)))


if __name__ == "__main__":
    unittest.main()
