"""Make a source-indexed first pass over videos directly inside a shared Drive folder."""
import argparse
import json
from pathlib import Path

from drive import list_folder
from montage_segments import SparseRangeReader
from spot_starts import EXTENSIONS
from stream_frames import drive_url, extract


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder")
    parser.add_argument("output", type=Path)
    parser.add_argument("--count", type=int, default=24, help="Overview samples per video")
    args = parser.parse_args()
    output = args.output.resolve()
    media = Path(__file__).resolve().parents[1] / "media"
    if media.resolve() not in output.parents or output.exists() or not 1 <= args.count <= 120:
        parser.error("Choose a new directory within media/ and 1–120 samples")
    catalog = list_folder(args.folder)
    output.mkdir(parents=True)
    records = {key: {"name": name, "status": "pending"} for key, name in catalog
               if Path(name).suffix.lower() in EXTENSIONS}
    index = output / "index.json"
    def save():
        temp = index.with_suffix(".tmp")
        temp.write_text(json.dumps(records, ensure_ascii=False, indent=2))
        temp.replace(index)
    save()
    if not records:
        parser.exit(1, "No listed videos; verify folder access and nested folders.\n")
    for key, row in records.items():
        try:
            manifest = extract(drive_url(key), output / key, count=args.count, reader_factory=SparseRangeReader)
            row.update(status="overview", duration_s=manifest["duration_seconds"],
                       sheet=f"{key}/contact-sheet.jpg", manifest=f"{key}/manifest.json")
        except Exception as error:
            row.update(status="failed", error=str(error))
        save()
    print(index)
    return int(any(row["status"] == "failed" for row in records.values()))


if __name__ == "__main__":
    raise SystemExit(main())
