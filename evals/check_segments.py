"""Score selected intervals against reviewed events at original source timestamps."""
import argparse
from fractions import Fraction
import json
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path, help="JSON with source id, event times and negative times")
    parser.add_argument("selection", type=Path, help="montage_segments.py selection or manifest")
    args = parser.parse_args()
    ref = json.loads(args.reference.read_text())
    spec = json.loads(args.selection.read_text())
    sources = {key for key, source in spec["sources"].items() if source.get("drive") == ref["drive"]}
    if not sources:
        parser.error("Reference and selection do not share the same Drive ID")
    cuts = [(Fraction(str(row["start"])), Fraction(str(row["end"])))
            for row in spec["segments"] if row["source"] in sources and row["selected"]]
    def hits(point):
        return [i for i, (start, end) in enumerate(cuts) if start <= Fraction(str(point)) < end]
    matched = [hits(t) for t in ref["events"]]
    negatives = [t for t in ref["negatives"] if hits(t)]
    counts = [sum(i in ids for ids in matched) for i in range(len(cuts))]
    passed = all(len(ids) == 1 for ids in matched) and all(n == 1 for n in counts) and not negatives
    print(json.dumps({"pass": passed, "reviewed_events": len(matched), "matched": sum(bool(ids) for ids in matched),
                      "matches_per_cut": counts, "included_negative_times": negatives}, indent=2))
    raise SystemExit(0 if passed else 1)


if __name__ == "__main__":
    main()
