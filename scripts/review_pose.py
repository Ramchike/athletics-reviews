#!/usr/bin/env python3
"""Run the project's optional Sports2D pass on one athlete in a local clip."""
import argparse
import csv
import json
import math
import os
from pathlib import Path
import subprocess

from prepare_video import digest


def count_visible_frames(path):
    """Count rows with at least one finite 2D landmark pair, ignoring padded Z."""
    with path.open() as trc:
        rows = csv.reader(trc, delimiter="\t")
        for _ in range(5):
            next(rows)
        visible = total = 0
        for row in rows:
            if not row:
                continue
            total += 1
            for x, y in zip(row[2::3], row[3::3]):
                if x and y and math.isfinite(float(x)) and math.isfinite(float(y)):
                    visible += 1
                    break
    return {"frames": total, "frames_with_any_landmark": visible}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, required=True)
    parser.add_argument("--interval", nargs=2, type=float, required=True, metavar=("START", "END"))
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--sports2d", type=Path,
                        default=Path.home() / ".cache/athletics-vision/sports2d/bin/sports2d")
    args = parser.parse_args()
    source = args.input.resolve()
    start, end = args.interval
    if not source.is_file() or not (math.isfinite(end) and 0 <= start < end):
        parser.error("Choose an existing clip and a finite interval 0 <= START < END")
    if not args.sports2d.is_file():
        parser.error("Sports2D is missing. See sprint-video-review/references/tools.md")
    media = Path(__file__).resolve().parents[1] / "media"
    output = args.out.resolve()
    if media.resolve() not in output.parents or output.exists():
        parser.error("--out must be a new directory within media/")

    command = [
        str(args.sports2d.resolve()), "--video_input", str(source),
        "--time_range", str(start), str(end), "--result_dir", str(output),
        "--backend", "onnxruntime", "--device", "cpu", "--mode", "lightweight",
        "--pose_model", "body_with_feet", "--nb_persons_to_detect", "1",
        "--person_ordering_method", "largest_size", "--det_frequency", "1",
        "--save_img", "false", "--show_realtime_results", "false",
        "--show_graphs", "false", "--save_graphs", "false",
        "--interpolate", "false", "--reject_outliers", "false", "--filter", "false",
        "--to_meters", "false", "--do_augmentation", "false", "--do_ik", "false",
        "--correct_segment_angles_with_floor_angle", "false",
    ]
    source_hash = digest(source)
    output.mkdir(parents=True)
    manifest = output / "manifest.json"
    record = {"source_sha256": source_hash, "command": command, "status": "in_progress",
              "time_basis": "Sports2D time uses file FPS. Check events on original PTS."}
    def save():
        manifest.write_text(json.dumps(record, indent=2, ensure_ascii=False) + "\n")

    save()
    env = dict(os.environ, OPENBLAS_NUM_THREADS="1", OMP_NUM_THREADS="1",
               MPLBACKEND="Agg", QT_QPA_PLATFORM="offscreen")
    try:
        with (output / "run.log").open("w") as log:
            subprocess.run(command, cwd=output, env=env, stdout=log,
                           stderr=subprocess.STDOUT, check=True)
        tables = list(output.glob("*/*_px_person*.trc"))
        record["coverage"] = {str(p.relative_to(output)): count_visible_frames(p) for p in tables}
        if not any(row["frames_with_any_landmark"] for row in record["coverage"].values()):
            raise ValueError("No visible landmarks. Inspect clean frames and run.log")
        if digest(source) != source_hash:
            raise RuntimeError("Input changed during processing")
        record["status"] = "complete"
    except Exception as error:
        record.update(status="failed", error=str(error))
        raise
    finally:
        save()
    print(manifest)


if __name__ == "__main__":
    main()
