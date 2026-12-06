"""Score a blind attempt list against the independently generated two-video edit."""
import argparse
import json
from pathlib import Path


def score(key, answer):
    if set(answer) != set(key):
        raise ValueError("Answer needs exactly one list per source")
    rows = []
    extras = []
    for name, sequence in key.items():
        cuts = answer[name]
        for start, end in cuts:
            if not 0 <= start < end:
                raise ValueError("Invalid interval")
        expected = [r for r in sequence if isinstance(r["label"], int)]
        matches = []
        for i, cut in enumerate(cuts):
            for j, r in enumerate(expected):
                start, end = cut
                overlap = max(0, min(end,r["end"]) - max(start,r["start"]))
                if overlap:
                    iou = overlap / (max(end,r["end"]) - min(start,r["start"]))
                    matches.append((iou,i,j))
        used = set()
        found = {}
        for iou,i,j in sorted(matches,reverse=True):
            if iou >= .5 and i not in used and j not in found:
                used.add(i)
                found[j] = iou
        extras.extend((name, cuts[i]) for i in range(len(cuts)) if i not in used)
        rows.extend({"video":name,"attempt":r["label"]+1,"tIoU":round(found.get(j,0),4)}
                    for j,r in enumerate(expected))
    return {"events":rows, "extra_cuts":extras, "matched":sum(r["tIoU"]>0 for r in rows),
            "pass":bool(rows) and not extras and all(r["tIoU"]>=.8 for r in rows)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("key",type=Path)
    parser.add_argument("answer",type=Path)
    args = parser.parse_args()
    result = score(json.loads(args.key.read_bytes()),json.loads(args.answer.read_bytes()))
    print(json.dumps(result,indent=2))
    raise SystemExit(0 if result["pass"] else 1)
