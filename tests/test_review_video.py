import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from prepare_video import extract_interval
from review_pose import count_visible_frames


class VideoReviewTests(unittest.TestCase):
    def test_partial_or_missing_landmarks_do_not_count_as_visible(self):
        with tempfile.TemporaryDirectory() as tmp:
            table = Path(tmp) / "pose.trc"
            table.write_text("header\n" * 5 + "0\t1\t\t\t0\n1\t2\tnan\t3\t0\n2\t3\t0\t2\t0\n")
            self.assertEqual(count_visible_frames(table),
                             {"frames": 3, "frames_with_any_landmark": 1})

    @unittest.skipUnless(shutil.which("ffmpeg"), "ffmpeg required")
    def test_interval_preserves_vfr_pts_and_excludes_endpoint(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            video = root / "variable.mkv"
            subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i",
                            "testsrc=size=32x32:rate=10:duration=1",
                            "-vf", r"select=not(eq(n\,4))", "-fps_mode", "vfr",
                            "-c:v", "ffv1", str(video)], check=True)
            frames = extract_interval(video, root, .3, .7)
            self.assertEqual([frame["decoded_frame_pts_seconds"] for frame in frames], [.3, .5, .6])


if __name__ == "__main__":
    unittest.main()
