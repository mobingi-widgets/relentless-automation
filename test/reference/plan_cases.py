"""Run generated planning cases through the first runner's Python planner (stockpile.py, kept here as the reference).

stdin: a JSON list of cases (test/parity.test.js makes them); stdout: one JSON result per case - the action, the
questions asked on the way (alterable / gatherable / craftable, in order), gathering(), the task path, progress.
Dev only: the shipped app has no Python.
"""
from collections import Counter
from dataclasses import asdict
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from stockpile import Action, Plan  # noqa: E402


def run(case):
    out = {}
    try:
        plan = Plan(case["goals"], case["recipes"])
    except Exception as error:  # noqa: BLE001 - the JS side must refuse the same cases
        return {"error": type(error).__name__}
    stock, usable = Counter(case["stock"]), Counter(case["usable"])
    works = case["works"]
    calls = []

    def alterable(name, after):
        calls.append(["alter", name, after])
        return name in case["alter"] or (after and name in case["alterAfter"])

    def gatherable(name):
        calls.append(["gather", name])
        return name in case["gather"]

    def craftable(name):
        calls.append(["craft", name])
        return name in case["craft"]

    try:
        action = plan.next(stock, usable, works, alterable, gatherable, case["filling"],
                           craftable if case["useCraftable"] else None, case["atColhen"], case["gatheringActive"])
        out["action"] = asdict(action)
    except Exception as error:  # noqa: BLE001
        out["action"] = {"error": type(error).__name__}
        action = None
    out["calls"] = calls
    shortage, modes, powder, spare = plan.gathering(stock, usable, works)
    out["gathering"] = [dict(sorted(shortage.items())), dict(sorted(modes.items())), powder, spare]
    out["progress"] = plan.progress(stock)
    if action is not None and action.kind not in ("done", "stalled"):
        out["path"] = plan.task_path(action, stock, usable, works)
    out["wait"] = plan.task_path(Action("wait"), stock, usable, works)
    return out


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    cases = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    print(json.dumps([run(case) for case in cases], ensure_ascii=False))


if __name__ == "__main__":
    main()
