import json
import sys
import time
import uuid
import os

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "apps", "paper-selector"))
from selector_model import PaperSelector


def percentile(sorted_vals, p):
    if not sorted_vals:
        return 0.0
    k = (len(sorted_vals) - 1) * (p / 100.0)
    f = int(k)
    c = min(f + 1, len(sorted_vals) - 1)
    if f == c:
        return sorted_vals[f]
    return sorted_vals[f] + (sorted_vals[c] - sorted_vals[f]) * (k - f)


def make_blueprint(cap_percent):
    bp = {
        "examId": str(uuid.uuid4()),
        "name": "Synthetic NEET-style",
        "durationSeconds": 10800,
        "totalQuestions": 180,
        "totalMarks": 720,
        "sections": [
            {
                "code": s,
                "name": s,
                "subjectId": s,
                "allowedQuestionTypes": ["MCQ_SINGLE"],
                "count": 45,
                "totalMarks": 180,
                "topicQuotas": [],
                "difficultyBins": {
                    "EASY": {"min": 12, "max": 18},
                    "MEDIUM": {"min": 18, "max": 24},
                    "HARD": {"min": 6, "max": 12},
                },
                "allowedMarksValues": [4],
            }
            for s in ["PHY", "CHE", "BOT", "ZOO"]
        ],
        "difficulty": {"targetMean": 50, "meanTolerance": 5},
        "time": {"minRatio": 0.85, "maxRatio": 1.0},
        "exposure": {"maxTotalUses": 1000, "cooldownPapers": 0, "overlap": {"recentPapersM": 3, "maxSharedQuestionsPerPaper": 180}},
        "solver": {"timeLimitSeconds": 10, "requireOptimal": False},
    }
    if cap_percent is not None:
        bp["examiner_caps"] = {"section_percent": cap_percent, "paper_percent": cap_percent}
    return bp


def make_bank(num_authors=28, per_author_per_sec=18):
    # 28 * 18 = 504 >= 480 per section
    candidates = []
    for s in ["PHY", "CHE", "BOT", "ZOO"]:
        for a in range(num_authors):
            for k in range(per_author_per_sec):
                diff = 20 if k % 3 == 0 else (50 if k % 3 == 1 else 80)
                candidates.append({
                    "version_id": f"{s}-{a}-{k}",
                    "question_id": f"q-{s}-{a}-{k}",
                    "subject_id": s,
                    "section_code": s,
                    "type": "MCQ_SINGLE",
                    "marks": 4,
                    "final_difficulty": diff,
                    "final_time_seconds": 55,
                    "author_handle": f"author-{a}",
                    "is_eligible": True,
                })
    return candidates


def run_batch(cap_percent, num_papers, candidates):
    bp = make_blueprint(cap_percent)
    by_id = {c["version_id"]: c for c in candidates}
    max_per_paper = []
    times_ms = []
    infeasible = 0

    for i in range(num_papers):
        seed = f"{(i + 1) * (cap_percent or 99):064x}"
        t0 = time.time()
        selector = PaperSelector(bp, candidates, seed)
        status, selected, _ = selector.solve()
        times_ms.append((time.time() - t0) * 1000.0)
        if status not in ("OPTIMAL", "FEASIBLE") or not selected:
            infeasible += 1
            continue
        counts = {}
        for vid in selected:
            ah = by_id[vid]["author_handle"]
            counts[ah] = counts.get(ah, 0) + 1
        max_per_paper.append(max(counts.values()))

    times_sorted = sorted(times_ms)
    max_sorted = sorted(max_per_paper)
    worst = max(max_per_paper) if max_per_paper else 0
    mean_max = sum(max_per_paper) / len(max_per_paper) if max_per_paper else 0.0
    return {
        "cap_percent": cap_percent,
        "papers_requested": num_papers,
        "papers_feasible": len(max_per_paper),
        "infeasible_count": infeasible,
        "infeasibility_rate": round(infeasible / num_papers, 4),
        "max_questions_mean": round(mean_max, 2),
        "max_questions_p50": round(percentile(max_sorted, 50), 2),
        "max_questions_p95": round(percentile(max_sorted, 95), 2),
        "max_questions_worst": worst,
        "worst_exposed_fraction": round(worst / 180.0, 4),
        "mean_exposed_fraction": round(mean_max / 180.0, 4),
        "solver_time_p50_ms": round(percentile(times_sorted, 50), 2),
        "solver_time_p95_ms": round(percentile(times_sorted, 95), 2),
    }


def main():
    n_main = int(sys.argv[1]) if len(sys.argv) > 1 else 500
    n_sweep = int(sys.argv[2]) if len(sys.argv) > 2 else 50
    cands = make_bank()

    caps_on = run_batch(5, n_main, cands)
    caps_off = run_batch(None, n_main, cands)
    sweep = [run_batch(c, n_sweep, cands) for c in [3, 5, 10, 20]]

    print(json.dumps({"caps_on_5pct": caps_on, "caps_off": caps_off, "cap_sweep": sweep}, indent=2))


if __name__ == "__main__":
    main()
