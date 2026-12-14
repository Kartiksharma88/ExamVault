import unittest
import uuid
from selector_model import PaperSelector


def make_blueprint():
    return {
        "examId": str(uuid.uuid4()),
        "name": "Synthetic NEET-style",
        "durationSeconds": 10800,
        "totalQuestions": 180,
        "totalMarks": 720,
        "examiner_caps": {"section_percent": 5, "paper_percent": 5},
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
        "exposure": {"maxTotalUses": 10, "cooldownPapers": 0, "overlap": {"recentPapersM": 3, "maxSharedQuestionsPerPaper": 180}},
        "solver": {"timeLimitSeconds": 10, "requireOptimal": False},
    }


def make_candidates(num_authors=28, per_author_per_sec=18):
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
                    "author_handle": f"handle-{a}",
                    "is_eligible": True,
                })
    return candidates


class TestAuthorCaps(unittest.TestCase):
    def test_100_papers_respect_section_and_paper_caps(self):
        bp = make_blueprint()
        cands = make_candidates()
        by_id = {c["version_id"]: c for c in cands}
        # limit_section = floor(5*45/100) = 2, limit_paper = floor(5*180/100) = 9
        for i in range(100):
            seed = f"{i:064x}"
            selector = PaperSelector(bp, cands, seed)
            status, selected, _ = selector.solve()
            self.assertIn(status, ("OPTIMAL", "FEASIBLE"))
            self.assertEqual(len(selected), 180)
            paper_counts = {}
            sec_counts = {}
            for vid in selected:
                c = by_id[vid]
                ah = c["author_handle"]
                paper_counts[ah] = paper_counts.get(ah, 0) + 1
                sec_key = (c["section_code"], ah)
                sec_counts[sec_key] = sec_counts.get(sec_key, 0) + 1
            self.assertLessEqual(max(paper_counts.values()), 9)
            self.assertLessEqual(max(sec_counts.values()), 2)

    def test_infeasible_reports_author_diversity(self):
        bp = make_blueprint()
        # Only 10 authors, limit_section = 2 -> 10*2 = 20 < 45 -> INFEASIBLE
        cands = make_candidates(num_authors=10, per_author_per_sec=10)
        selector = PaperSelector(bp, cands, "0" * 64)
        status, _, _ = selector.solve()
        self.assertEqual(status, "INFEASIBLE")
        diag = selector.diagnose_infeasibility()
        self.assertIn("AUTHOR_DIVERSITY", diag["binding_constraint_groups"])
        self.assertTrue(len(diag["author_diversity_check"]) > 0)


if __name__ == "__main__":
    unittest.main()
