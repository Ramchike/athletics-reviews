"""Prepare one private practice workspace; only the grader reads sprint-cases.json."""
import argparse
import json
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory


def main():
    root = Path(__file__).resolve().parents[1]
    cases = {c["id"]: c for c in json.loads((root / "evals/sprint-cases.json").read_text())}
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("case", choices=cases)
    parser.add_argument("destination", type=Path, help="New directory under an existing parent")
    args = parser.parse_args()
    case = cases[args.case]
    dest = args.destination.resolve()
    if dest.exists() or dest.is_relative_to(root):
        parser.error("Choose a new destination outside the training project")

    with TemporaryDirectory(dir=dest.parent) as tmp:
        workspace = Path(tmp) / "workspace"
        workspace.mkdir(mode=0o700)
        for rel in ["AGENTS.md", ".agents/skills/sprint-coach", ".agents/skills/sprint-research",
                    ".agents/skills/sprint-video-review", *case["inputs"]]:
            src, copy = root / rel, workspace / rel
            copy.parent.mkdir(parents=True, exist_ok=True)
            if src.is_dir():
                shutil.copytree(src, copy, ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
            else:
                shutil.copy2(src, copy)
        for rel, entry in case.get("seed", {}).items():
            path = workspace / rel
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(entry, encoding="utf-8")
        (workspace / "PROMPT.md").write_text(case["prompt"] + "\n", encoding="utf-8")
        workspace.rename(dest)
    print(dest / "PROMPT.md")


if __name__ == "__main__":
    main()
