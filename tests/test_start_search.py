import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "evals"), str(ROOT / "scripts")]
from check_segments import evaluate


class CutScoringTests(unittest.TestCase):
    def score(self, spans, *, events=(5, 12), required=((4, 5.5), (11.5, 12.5)), person="Рамир"):
        ref = dict(drive="one", events=events, negatives=[8], required_spans=required,
                   max_padding_s=1, person="Рамир")
        spec = {"sources": {"clip": {"drive": "one"}}, "segments": [
            dict(source="clip", selected=True, kind="attempt", person=person, start=a, end=b)
            for a, b in spans]}
        return evaluate(ref, spec)

    def test_reference_and_empty_session(self):
        self.assertTrue(self.score([(3.5, 6), (11, 13)])["pass"])
        self.assertTrue(self.score([], events=[], required=[])["pass"])
        self.assertFalse(self.score([(0, 1)], events=[], required=[])["pass"])

    def test_distinct_failure_modes(self):
        for label, cuts in {
            "cut_at_release": [(5, 5.1), (11, 13)], "end_excludes_step": [(4, 5.5), (11, 13)],
            "duplicate": [(4, 6), (4.1, 6.1), (11, 13)], "merged": [(4, 13)],
            "miss": [(4, 6)], "false_alarm": [(4, 6), (7.9, 8.2), (11, 13)],
            "padding": [(0, 6), (11, 13)]
        }.items():
            with self.subTest(label=label):
                self.assertFalse(self.score(cuts)["pass"])
        self.assertFalse(self.score([(4, 6), (11, 13)], person="другой")["pass"])


class ScanTests(unittest.TestCase):
    def test_same_names_broken_input_and_empty_scene(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name in ("cam1", "cam2"):
                (root / name).mkdir()
            (root / "cam1/start.mp4").write_bytes(b"truncated")
            subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","color=size=64x64:rate=15",
                            "-t","1", str(root / "cam2/start.mp4")],check=True)
            out = root / "index.json"
            proc = subprocess.run([sys.executable,str(ROOT/"scripts/spot_starts.py"),str(root),str(out)],
                                  capture_output=True)
            self.assertEqual(proc.returncode, 1)
            index = json.loads(out.read_bytes())
            self.assertEqual(set(index["sources"]), {"cam1/start.mp4", "cam2/start.mp4"})
            self.assertIn("error", index["coverage"]["cam1/start.mp4"])
            self.assertGreater(index["coverage"]["cam2/start.mp4"]["sample_count"], 1)
            self.assertEqual(index["segments"], [])

    def test_camera_flash_and_timestamp_gap(self):
        from spot_starts import scan
        with tempfile.TemporaryDirectory() as tmp:
            for name, expr in [("flash", "negate=enable='gte(t,0.5)'"),
                               ("gap", "negate=enable='gte(t,0.5)',setpts='if(gte(N,5),PTS+5/TB,PTS)'")]:
                path = Path(tmp) / (name+".mkv")
                subprocess.run(["ffmpeg","-v","error","-f","lavfi","-i","color=size=64x64:rate=10:duration=1",
                                "-vf",expr,"-fps_mode","vfr","-c:v","ffv1",str(path)],check=True)
                windows, coverage = scan(path,[0,0,1,1],10,.008)
                if name == "flash":
                    self.assertTrue(windows)  # False motion candidate, no athlete.
                else:
                    self.assertTrue(coverage["uncompared_gaps"])
                    self.assertFalse(windows)
