"""Check montage cuts against reviewed points and optional required phase spans."""
import argparse
from fractions import Fraction
import json
from pathlib import Path


def time(value):
    return Fraction(str(value))


def evaluate(ref, spec):
    sources = {key for key, source in spec["sources"].items() if source.get("drive") == ref["drive"]}
    if not sources:
        raise ValueError("Reference and selection do not share the same Drive ID")
    selected = [row for row in spec["segments"] if row["source"] in sources and row["selected"]]
    cuts = [(time(row["start"]), time(row["end"])) for row in selected]
    wrong_labels = [i for i, row in enumerate(selected)
                    if row.get("kind") != "attempt" or ("person" in ref and row.get("person") != ref["person"])]
    if any(start >= end for start, end in cuts):
        raise ValueError("Invalid selected interval")

    def hits(point):
        return [i for i, (start, end) in enumerate(cuts) if start <= time(point) < end]

    events = ref["events"]
    matches = [hits(t) for t in events]
    negatives = [t for t in ref["negatives"] if hits(t)]
    counts = [sum(i in ids for ids in matches) for i in range(len(cuts))]
    unique = sum(len(ids) == 1 and counts[ids[0]] == 1 for ids in matches)
    clipped = []
    oversized = []
    spans = ref.get("required_spans", [])
    if "required_spans" in ref and len(spans) != len(events):
        raise ValueError("One required span per reviewed event")
    for event, span, ids in zip(events, spans, matches):
        left, right = map(time, span)
        if not left <= time(event) <= right:
            raise ValueError("Event outside required phase span")
        if len(ids) == 1 and "max_padding_s" in ref:
            a, b = cuts[ids[0]]
            if max(left - a, b - right) > time(ref["max_padding_s"]):
                oversized.append(ids[0])
        if not any(cuts[i][0] <= left and right < cuts[i][1] for i in ids):
            clipped.append(span)
    return {"pass": unique == len(events) == len(cuts) and not any((negatives, clipped, oversized, wrong_labels)),
            "reviewed_events": len(events), "matched": sum(bool(ids) for ids in matches),
            "one_to_one": unique, "matches_per_cut": counts, "included_negative_times": negatives,
            "wrong_labels": wrong_labels, "oversized_cuts": oversized, "spans_checked": len(spans), "missing_required_spans": clipped}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("selection", type=Path)
    args = parser.parse_args()
    try:
        result = evaluate(json.loads(args.reference.read_text()), json.loads(args.selection.read_text()))
    except ValueError as error:
        parser.error(str(error))
    print(json.dumps(result, indent=2))
    raise SystemExit(0 if result["pass"] else 1)


if __name__ == "__main__":
    main()
