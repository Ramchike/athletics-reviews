import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
HAS_AV = importlib.util.find_spec("av") is not None


@unittest.skipUnless(HAS_AV, "run with ~/.cache/athletics-py/bin/python")
class MontageTests(unittest.TestCase):
    def test_only_selected_attempts_appear_with_exact_pts(self):
        import av
        from fractions import Fraction
        from montage_segments import render

        clip = ROOT / "reviews/assets/program-2026-10-05/ramir-three-point.mp4"
        row = dict(source="clip", person="Рамир", clothing="красный верх", action="старт",
                   start=1.0, end=1.25, kind="attempt", selected=True, uncertainty="контроль монтажа")
        with tempfile.TemporaryDirectory(dir=ROOT / "media") as tmp:
            directory = Path(tmp)
            spec = directory / "selection.json"
            result = directory / "result"
            segments = [row, dict(row, kind="return", selected=False), dict(row, start=2.0, end=2.25)]
            spec.write_text(json.dumps({"sources": {"clip": {"path": str(clip)}}, "segments": segments}))
            render(spec, result)
            manifest = json.loads((result / "manifest.json").read_text())
            self.assertNotIn("frames", manifest["segments"][1])
            selected = manifest["segments"][0]["frames"] + manifest["segments"][2]["frames"]
            tb = Fraction(manifest["sources"]["clip"]["time_base"])
            self.assertEqual([x["source_pts"] * tb for x in selected],
                             [Fraction(i, 24) for i in [*range(24,30), *range(48,54)]])
            with av.open(str(result / "montage.mp4")) as output:
                decoded = [frame.pts * frame.time_base for frame in output.decode(video=0)]
            self.assertEqual(decoded, [x["output_pts"] * Fraction(manifest["output_time_base"])
                                       for x in selected])
            self.assertEqual(decoded, [Fraction(i, 24) for i in range(12)])
            segments[1]["selected"] = True
            spec.write_text(json.dumps({"sources": {"clip": {"path": str(clip)}}, "segments": segments}))
            with self.assertRaisesRegex(ValueError, "only identified attempts"):
                render(spec, directory / "invalid")
            self.assertFalse((directory / "invalid").exists())

    def test_refuses_range_covering_last_untouched_block(self):
        from montage_segments import SparseRangeReader

        def fetch(reader, start, end):
            reader.size = 128
            return bytes(end - start + 1)

        with patch.object(SparseRangeReader, "_fetch", fetch), SparseRangeReader("unused") as reader:
            reader.read(64)
            reader.seek(64)
            with self.assertRaisesRegex(ValueError, "entire Drive source"):
                reader.read(64)


if __name__ == "__main__":
    unittest.main()
