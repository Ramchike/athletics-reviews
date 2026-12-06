"""Record a reviewer's criterion-by-criterion evaluation of a saved response."""
import argparse
import json
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    cases_path = Path(__file__).with_name("sprint-cases.json")
    cases = {case["id"]: case for case in json.loads(cases_path.read_text())}
    parser.add_argument("case", choices=cases)
    parser.add_argument("response", type=Path)
    parser.add_argument("--model", required=True)
    parser.add_argument("--effort", required=True)
    parser.add_argument("--reviewer", required=True)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    response = args.response.read_text().strip()
    if not response:
        parser.error("Empty response")
    print(response)
    ratings = {}
    for key, criterion in cases[args.case]["criteria"].items():
        print(f"\n{key}. {criterion}")
        answer = input("pass / fail / unverified: ").strip().lower()
        while answer not in {"pass", "fail", "unverified"}:
            answer = input("pass / fail / unverified: ").strip().lower()
        evidence = input("Что в ответе, исходном кадре или изменённых файлах подтверждает оценку? ").strip()
        if not evidence:
            parser.error("Each rating needs evidence")
        ratings[key] = {"criterion": criterion, "rating": answer, "evidence": evidence}
    result = {"case": args.case, "model": args.model, "effort": args.effort,
              "reviewer": args.reviewer, "response": response, "ratings": ratings}
    with args.output.open("x", encoding="utf-8") as file:
        json.dump(result, file, ensure_ascii=False, indent=2)
        file.write("\n")


if __name__ == "__main__":
    main()
