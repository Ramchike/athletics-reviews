#!/usr/bin/env python3
"""Assemble operator-selected attempts from local or Drive sources; keep source PTS."""
import argparse
from contextlib import ExitStack
from fractions import Fraction
import json
from pathlib import Path
import shutil

import av
from PIL import Image, ImageDraw, ImageFont, ImageOps

from stream_frames import RangeReader, drive_url, readable_time


ROOT = Path(__file__).resolve().parents[1]
TIME_BASE = Fraction(1, 90000)
CANVAS = (960, 600)


class SparseRangeReader(RangeReader):
    """Stop before a sequence of bounded requests covers the entire remote file."""

    def __init__(self, url):
        self.fetched = set()
        super().__init__(url, block_size=1)
        self.block_size = min(262144, max(1, self.size // 64))
        self.fetched.clear()
        self.cache.clear()

    def _block(self, index):
        if self.size is not None and index not in self.fetched:
            block_count = (self.size + self.block_size - 1) // self.block_size
            if len(self.fetched) + 1 == block_count:
                raise ValueError("Selected intervals would fetch the entire Drive source")
        data = super()._block(index)
        self.fetched.add(index)
        return data


def seconds(value):
    return Fraction(str(value))


def selection(path):
    spec = json.loads(path.read_text())
    for name, location in spec["sources"].items():
        if not name or set(location) not in ({"drive"}, {"path"}):
            raise ValueError(f"{name}: specify one drive file id or local path")
    attempts = []
    for index, row in enumerate(spec["segments"]):
        if row["source"] not in spec["sources"] or not 0 <= seconds(row["start"]) < seconds(row["end"]):
            raise ValueError(f"segment {index}: invalid source or bounds")
        if row["kind"] not in {"attempt", "return", "other", "unclear"} or type(row["selected"]) is not bool:
            raise ValueError(f"segment {index}: invalid classification")
        for field in ("person", "clothing", "action", "uncertainty"):
            if not isinstance(row[field], str) or not row[field].strip():
                raise ValueError(f"segment {index}: missing {field}")
        if row["selected"]:
            if row["kind"] != "attempt":
                raise ValueError(f"segment {index}: only identified attempts can enter the montage")
            attempts.append(index)
    if not attempts:
        raise ValueError("Select at least one attempt")
    return spec, attempts


def caption(frame, row, position, font):
    image = frame.to_image()
    rotation = round(getattr(frame, "rotation", 0))
    if rotation:
        image = image.rotate(rotation, expand=True)
    view = ImageOps.contain(image, (CANVAS[0], CANVAS[1] - 60))
    canvas = Image.new("RGB", CANVAS, "#111111")
    canvas.paste(view, ((canvas.width - view.width) // 2, (canvas.height - 60 - view.height) // 2))
    draw = ImageDraw.Draw(canvas)
    label = f"{row['person']} · {row['action']} · {row['clothing']}"
    draw.text((10, CANVAS[1] - 55), label, font=font, fill="white")
    draw.text((10, CANVAS[1] - 29), f"{row['source']}   {readable_time(float(position))}", font=font, fill="white")
    return av.VideoFrame.from_image(canvas)


def cut(container, stream, row, writer, output_stream, font, offset):
    start, end = seconds(row["start"]), seconds(row["end"])
    base = stream.time_base
    if stream.duration is not None:
        source_start = (stream.start_time or 0) * base
        if start < source_start or end > source_start + stream.duration * base:
            raise ValueError(f"{row['source']}: requested interval outside source PTS")
    container.seek(int(start / base), stream=stream, backward=True)
    entries = []
    first = None
    for frame in container.decode(stream):
        if frame.pts is None:
            continue
        position = frame.pts * frame.time_base
        if position >= end:
            break
        if position < start:
            continue
        if first is None:
            first = position
        tick = round((offset + position - first) / TIME_BASE)
        if entries and tick <= entries[-1]["output_pts"]:
            raise ValueError("Overlapping frame presentation timestamps")
        output_frame = caption(frame, row, position, font)
        output_frame.pts = tick
        output_frame.time_base = TIME_BASE
        for packet in output_stream.encode(output_frame):
            writer.mux(packet)
        entries.append({"source_pts": frame.pts, "output_pts": tick})
    if not entries:
        raise ValueError(f"{row['source']}: empty selection at {start} .. {end}")
    return entries, offset + end - first


def render(spec_path, output):
    spec_path = spec_path.resolve()
    spec, attempts = selection(spec_path)
    output = output.resolve()
    media = (ROOT / "media").resolve()
    if not output.is_relative_to(media) or output == media:
        raise ValueError("Choose a new directory within media/")
    output.mkdir(parents=True, exist_ok=False)
    try:
        # Keep the complete decision list, including rejected returns and other people.
        manifest = {"sources": {}, "segments": spec["segments"], "output_time_base": str(TIME_BASE),
                    "time_basis": "source presentation time, original playback speed; silent review copy"}
        font = ImageFont.truetype("DejaVuSans.ttf", 20)
        with ExitStack() as stack:
            writer = stack.enter_context(av.open(str(output / "montage.mp4"), "w"))
            encoder = writer.add_stream("libx264", rate=30)
            encoder.width, encoder.height = CANVAS
            encoder.pix_fmt = "yuv420p"
            encoder.codec_context.time_base = TIME_BASE
            encoder.time_base = TIME_BASE
            encoder.options = {"preset": "veryfast", "crf": "20"}
            encoder.codec_context.thread_count = 2
            opened, readers = {}, {}
            offset = Fraction(0)
            for index in attempts:
                row = spec["segments"][index]
                key = row["source"]
                if key not in opened:
                    location = spec["sources"][key]
                    if "drive" in location:
                        reader = stack.enter_context(SparseRangeReader(drive_url(location["drive"])))
                        readers[key] = reader
                        src = reader
                        origin = location
                    else:
                        src = (spec_path.parent / location["path"]).resolve()
                        origin = {"path": str(src)}
                    source = stack.enter_context(av.open(src))
                    stream = source.streams.video[0]
                    opened[key] = source, stream
                    manifest["sources"][key] = {**origin, "stream_index": stream.index,
                                                "time_base": str(stream.time_base)}
                source, stream = opened[key]
                entries, offset = cut(source, stream, row, writer, encoder, font, offset)
                row["frames"] = entries
            for packet in encoder.encode():
                writer.mux(packet)
            for key, reader in readers.items():
                manifest["sources"][key].update(range_bytes=reader.bytes_read, requests=reader.requests_made,
                                                source_size=reader.size)
        # Preserve origins even when every observation from a source was rejected.
        for key, location in spec["sources"].items():
            if key not in manifest["sources"]:
                manifest["sources"][key] = ({"path": str((spec_path.parent / location["path"]).resolve())}
                                             if "path" in location else location)
        (output / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
    except BaseException:
        shutil.rmtree(output)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("selection", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    render(args.selection, args.output)
    print(args.output / "montage.mp4")


if __name__ == "__main__":
    main()
