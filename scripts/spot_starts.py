"""Find motion windows for visual review in a batch of local training videos."""
import argparse
import json
from pathlib import Path

import av
import numpy as np

EXTENSIONS = {".mov", ".mp4", ".m4v", ".mkv", ".webm", ".avi"}


def scan(path, roi, sample_hz, min_change):
    """Sample by presentation time. Return motion proposals, never athlete labels."""
    windows = []
    previous = None
    samples = skipped = 0
    last_sample = first = end = None
    max_gap = 0
    gaps = []
    with av.open(str(path)) as video:
        stream = video.streams.video[0]
        if stream.duration is not None:
            end = float(((stream.start_time or 0) + stream.duration) * stream.time_base)
        last_pts = None
        for frame in video.decode(stream):
            if frame.pts is None:
                skipped += 1
                continue
            t = float(frame.pts * frame.time_base)
            if first is None:
                first = t
            if last_pts is not None and t < last_pts:
                raise ValueError("Nonmonotonic presentation timestamps")
            last_pts = t
            if last_sample is not None and t - last_sample + 1e-8 < 1 / sample_hz:
                continue
            thumb = frame.reformat(width=160, height=96, format="gray").to_image()
            rotation = round(getattr(frame, "rotation", 0))
            if rotation:
                thumb = thumb.rotate(rotation, expand=True)
            crop = tuple(round(v * d) for v, d in zip(roi, thumb.size * 2))
            if crop[0] >= crop[2] or crop[1] >= crop[3]:
                raise ValueError("ROI too small at analysis resolution")
            pixels = np.asarray(thumb.crop(crop), dtype=np.int16)
            if previous is not None:
                max_gap = max(max_gap, t - last_sample)
                if t - last_sample > max(.5, 3 / sample_hz):
                    gaps.append([last_sample, t])
                elif pixels.shape != previous.shape:
                    gaps.append([last_sample, t])
                elif np.mean(np.abs(pixels - previous) >= 18) >= min_change:
                    start = max(first, last_sample - 1.0)
                    stop = t + 0.8
                    if windows and start <= windows[-1][1]:
                        windows[-1][1] = stop
                    else:
                        windows.append([start, stop])
            previous, last_sample = pixels, t
            samples += 1
        if samples < 2:
            raise ValueError("Too few frames with distinct timestamps to compare")
        if end is None:
            end = last_pts + float(frame.duration or 0) * float(frame.time_base)
    return [[start, min(stop, end)] for start, stop in windows], {
        "sample_count": samples, "missing_pts": skipped, "max_sample_gap_s": max_gap,
        "uncompared_gaps": gaps, "first_pts_s": first, "last_pts_s": last_pts,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, help="Local clip or directory (recursive)")
    parser.add_argument("output", type=Path, help="New private JSON file")
    parser.add_argument("--roi", nargs=4, type=float, default=[0, 0, 1, 1], metavar=("X1","Y1","X2","Y2"))
    parser.add_argument("--hz", type=float, default=10)
    parser.add_argument("--min-change", type=float, default=.008, help="Fraction of changed ROI pixels")
    args = parser.parse_args()
    x, y, u, v = args.roi
    if not (0 <= x < u <= 1 and 0 <= y < v <= 1 and 0 < args.hz <= 120 and 0 < args.min_change <= 1):
        parser.error("Invalid ROI, sampling rate or changed fraction")
    root = args.input.resolve()
    paths = [root]
    if root.is_dir():
        paths = sorted(p for p in root.rglob("*")
                       if p.is_file() and p.suffix.lower() in EXTENSIONS)
    if not paths or args.output.exists():
        parser.error("Supply videos and a new output file")
    result = {"sources": {}, "segments": [], "coverage": {}, "roi": args.roi,
              "sample_hz": args.hz, "min_change": args.min_change}
    failed = False
    for path in paths:
        key = str(path.relative_to(root)) if root.is_dir() else path.name
        result["sources"][key] = {"path": str(path)}
        try:
            windows, result["coverage"][key] = scan(path, args.roi, args.hz, args.min_change)
        except (ValueError, OSError, IndexError, av.error.FFmpegError) as error:
            result["coverage"][key] = {"error": str(error)}
            failed = True
            continue
        for start, end in windows:
            result["segments"].append({"source": key, "start": start, "end": end, "kind": "unclear",
                "selected": False, "person": "уточнить", "clothing": "уточнить", "action": "движение",
                "uncertainty": "Проверить человека, выход, границы и возможные повторные старты."})
    with args.output.open("x") as out:
        json.dump(result, out, ensure_ascii=False, indent=2)
        out.write("\n")
    print(f"{len(paths)} sources, {len(result['segments'])} windows; {args.output}")
    return int(failed)


if __name__ == "__main__":
    raise SystemExit(main())
