"""Build two silent challenge recordings and a separate key from a reviewed montage."""
import argparse
from fractions import Fraction
import json
from pathlib import Path

import av
from PIL import Image, ImageOps


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("montage", type=Path, help="Directory with six checked cuts and manifest.json")
    parser.add_argument("output", type=Path, help="New directory, keep key.json away from reviewer")
    parser.add_argument("--continuous", action="store_true", help="Same track background, aborted setup and jitter")
    args = parser.parse_args()
    manifest = json.loads((args.montage / "manifest.json").read_text())
    rows = [s for s in manifest["segments"] if s["selected"]]
    if len(rows) != 6:
        parser.error("Expected the six December cuts")
    args.output.mkdir(mode=0o700, parents=True, exist_ok=False)
    videos = args.output / "input"
    videos.mkdir()
    with av.open(str(args.montage / "montage.mp4")) as source:
        decoded = source.decode(video=0)
        attempts = []
        for row in rows:
            frames = []
            for entry in row["frames"]:
                frame = next(decoded)
                if frame.pts * frame.time_base != entry["output_pts"] * Fraction(manifest["output_time_base"]):
                    raise ValueError("Frame/manifest mismatch")
                if not frames or frame.time >= next_time:
                    picture = frame.to_image()
                    frames.append(picture.crop((0, 0, picture.width, picture.height - 60)).resize((480,270)))
                    next_time = frame.time + .075
            attempts.append(frames)
    key = {}
    sequences = {"A": [2, 0, "wall", 5], "B": ["wall", 1, "replay", 4, 3]}
    if args.continuous:
        sequences = {"C": ["abort", 2, 5, "abort"], "D": [1, "backwards", "replay", 4]}
    for name, sequence in sequences.items():
        with av.open(str(videos / (name + ".mp4")), "w") as out:
            encoder = out.add_stream("libx264", rate=12)
            encoder.width, encoder.height, encoder.pix_fmt = 480, 270, "yuv420p"
            cursor = 0
            records = []
            def put(image):
                nonlocal cursor
                frame = av.VideoFrame.from_image(image)
                frame.pts = cursor
                frame.time_base = Fraction(1,12)
                for packet in encoder.encode(frame):
                    out.mux(packet)
                cursor += 1
            background = Image.new("RGB",(480,270),"#303332")
            if args.continuous:
                background = attempts[0][-1]
            for item in sequence:
                for j in range(84):
                    if args.continuous and j % 19 == 0:
                        put(background.transform(background.size, Image.Transform.AFFINE, (1,0,2,0,1,0)))
                    else:
                        put(background)
                start = cursor / 12
                if item == "wall":
                    gym = Path(__file__).resolve().parents[1] / "reviews/assets/program-2026-10-05/ramir-wall.mp4"
                    with av.open(str(gym)) as scene:
                        for frame in scene.decode(video=0):
                            put(frame.to_image().resize((480,270)))
                elif item == "abort":
                    setup = attempts[0][:len(attempts[0]) // 2]
                    for picture in setup + setup[::-1]:
                        put(picture)
                elif item == "backwards":
                    for picture in reversed(attempts[1]):
                        put(picture)
                else:
                    frames = attempts[1 if item == "replay" else item]
                    for picture in frames:
                        put(ImageOps.mirror(picture) if name in ("B","D") else picture)
                        if item == "replay":
                            put(ImageOps.mirror(picture))
                records.append({"label":item,"start":start,"end":cursor/12})
            for packet in encoder.encode():
                out.mux(packet)
        key[name] = records
    (args.output / "key.json").write_text(json.dumps(key,indent=2))


if __name__ == "__main__":
    main()
