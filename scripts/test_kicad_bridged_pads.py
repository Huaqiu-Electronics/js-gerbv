import unittest

from kicad_bridged_pads import flashes


def sample(coords, angle="0", pos="X1Y2D03*"):
    body = ",".join(f"{x},{y}" for x, y in coords + coords[:1])
    return (f"%MOMM*%\n%FSLAX46Y46*%\n%AMFreePoly2*\n4,1,{len(coords)},{body},$1*\n%\n"
            f"%ADD15FreePoly2,{angle}*%\nG54D15*\n{pos}\n")


class BridgedPadTest(unittest.TestCase):
    ring = [(0, 0), (0, 2), (1, 2), (1, 1), (2, 1), (2, 2), (1, 2),
            (0, 2), (0, 3), (3, 3), (3, 0)]

    def test_coordinate_and_angle_are_exact(self):
        a = flashes(sample(self.ring))
        self.assertEqual(sum(a.values()), 1)
        shifted = self.ring[3:] + self.ring[:3]
        self.assertEqual(a, flashes(sample(shifted[::-1], "0.000000", "G01X001Y002D03*")))
        self.assertEqual(a, flashes(sample(self.ring[:1] + self.ring)))
        self.assertNotEqual(a, flashes(sample(self.ring, "0.000001")))
        self.assertNotEqual(a, flashes(sample(self.ring, pos="X1Y3D03*")))
        self.assertNotEqual(a, flashes(sample([(0, "0.000001")] + self.ring[1:])))

    def test_repeated_centres_and_aperture_change(self):
        counts = flashes(sample(self.ring) + "X1Y2D03*\nD10*\nX1Y2D03*\n")
        self.assertEqual(list(counts.values()), [2])
        self.assertFalse(flashes(sample([(0, 0), (1, 0), (1, 1), (0, 1)])))

    def test_reject_unsupported_input(self):
        with self.assertRaises(ValueError):
            flashes(sample(self.ring).replace("MOMM", "MOIN"))
        with self.assertRaises(ValueError):
            flashes(sample(self.ring).replace("4,1,11,", "4,1,12,"))


if __name__ == "__main__":
    unittest.main()
