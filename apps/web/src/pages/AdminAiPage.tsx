import React, { useEffect, useState } from 'react';
import { apiRequest } from '../lib/api-client';
import { LoadingState } from '../components/LoadingState';
import { Activity, AlertTriangle, Loader2, RefreshCw } from '../lib/icons';

export const AdminAiPage: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [health, setHealth] = useState<any>(null);
  const [batches, setBatches] = useState<any[]>([]);
  const [submittedQuestions, setSubmittedQuestions] = useState<any[]>([]);
  const [exams, setExams] = useState<any[]>([]);
  const [subjects, setSubjects] = useState<any[]>([]);
  const [topics, setTopics] = useState<any[]>([]);

  // Simple AI Workflow Controls
  const [useAiReviewer, setUseAiReviewer] = useState(false);
  const [requireHumanAfterAi, setRequireHumanAfterAi] = useState(true);
  const [reviewingSubmitted, setReviewingSubmitted] = useState(false);
  const [generating, setGenerating] = useState(false);

  // Simple Generate Similar Questions
  const [bExamId, setBExamId] = useState('');
  const [bSubjectId, setBSubjectId] = useState('');
  const [bTopicId, setBTopicId] = useState('');
  const [bSourceQuestionId, setBSourceQuestionId] = useState('');
  const [bType, setBType] = useState<'MCQ_SINGLE' | 'MCQ_MULTI' | 'INTEGER'>('MCQ_SINGLE');
  const [bCount, setBCount] = useState(2);
  const [bSeedConcept, setBSeedConcept] = useState('');

  // Kill switch
  const [killReason, setKillReason] = useState('');
  const [killTotp, setKillTotp] = useState('');

  const loadAll = async () => {
    setLoading(true);
    setError(null);
    try {
      const [h, b, ex, pol, subQ] = await Promise.all([
        apiRequest<any>('/ai/health').catch(() => ({ data: null })),
        apiRequest<any>('/ai/batches').catch(() => ({ data: [] })),
        apiRequest<any>('/syllabus/exams').catch(() => ({ data: [] })),
        apiRequest<any>('/policies').catch(() => ({ data: [] })),
        apiRequest<any>('/ai/submitted-questions?limit=50').catch(() => ({ data: [] })),
      ]);
      setHealth(h.data);
      setBatches(b.data || []);
      setSubmittedQuestions(subQ.data || []);
      const examList = ex.data || ex || [];
      setExams(examList);

      const activePol = (pol.data || []).find((x: any) => x.isActive);
      if (activePol) {
        setUseAiReviewer(activePol.aiReviewMode !== 'HUMAN_ONLY');
        setRequireHumanAfterAi(activePol.aiReviewMode !== 'AI_ONLY');
      }

      if (examList.length > 0 && !bExamId) {
        setBExamId(examList[0].id);
        const subjs = examList[0].subjects || [];
        setSubjects(subjs);
        if (subjs.length > 0) {
          setBSubjectId(subjs[0].id);
          setTopics(subjs[0].topics || []);
        }
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const globalKillActive = Boolean(
    health?.killSwitches?.find((k: any) => k.examId === null && k.isActive),
  );

  const handleSaveSimpleWorkflow = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    const aiReviewMode = !useAiReviewer
      ? 'HUMAN_ONLY'
      : requireHumanAfterAi
        ? 'AI_THEN_HUMAN'
        : 'AI_ONLY';

    try {
      await apiRequest('/policies/propose', {
        method: 'POST',
        body: JSON.stringify({
          requiredReviewers: aiReviewMode === 'AI_ONLY' ? 0 : 2,
          aiReviewMode,
          aiGeneratedHumanReviewers: requireHumanAfterAi ? 2 : 0,
        }),
      });
      setSuccessMsg(
        `AI workflow saved (${aiReviewMode}). A second ADMIN can approve it in Policies & Corpus.`,
      );
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setGenerating(false);
    }
  };

  const handleGenerateSimilar = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    setGenerating(true);
    try {
      const res = await apiRequest<any>('/ai/batches', {
        method: 'POST',
        body: JSON.stringify({
          examId: bExamId,
          subjectId: bSubjectId,
          topicId: bTopicId || undefined,
          sourceQuestionId: bSourceQuestionId || undefined,
          questionType: bType,
          targetDifficulty: 50,
          cognitiveLevel: 'APPLY',
          language: 'EN',
          count: Number(bCount),
          seedConcept: bSeedConcept.trim() || undefined,
        }),
      });
      setBSeedConcept('');
      setBSourceQuestionId('');
      setSuccessMsg(
        `Generated ${res.data.generatedCount} question(s) via Local Ollama: ${res.data.approvedCount} approved, ${res.data.flaggedCount} in review/moderation, ${res.data.rejectedCount} rejected.`,
      );
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setGenerating(false);
    }
  };

  const handleReviewSubmittedNow = async () => {
    setError(null);
    setSuccessMsg(null);
    setReviewingSubmitted(true);
    try {
      const res = await apiRequest<any>('/ai/review-submitted', {
        method: 'POST',
        body: JSON.stringify({ limit: 2 }),
      });
      const d = res.data;
      setSuccessMsg(
        `Local Ollama reviewed ${d.processed} submitted question(s): ${d.succeeded} completed, ${d.failed} failed.`,
      );
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setReviewingSubmitted(false);
    }
  };

  const handleTestConnection = async () => {
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await apiRequest<any>('/ai/test-connection', { method: 'POST' });
      if (res.data?.ok) {
        setSuccessMsg(`AI Connection OK (${res.data.modelId} @ ${res.data.latencyMs}ms).`);
      } else {
        setError(`AI Connection failed: ${res.data?.message || res.data?.error}`);
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setGenerating(false);
    }
  };

  const handleToggleKillSwitch = async () => {
    setError(null);
    setSuccessMsg(null);
    try {
      await apiRequest('/ai/kill-switch', {
        method: 'POST',
        body: JSON.stringify({
          isActive: !globalKillActive,
          reason:
            killReason || (globalKillActive ? 'Re-enabling AI operations' : 'Emergency AI halt'),
          totpToken: killTotp,
        }),
      });
      setKillTotp('');
      setKillReason('');
      setSuccessMsg(`Global AI kill switch ${!globalKillActive ? 'ACTIVATED' : 'DEACTIVATED'}.`);
      await loadAll();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setGenerating(false);
    }
  };

  const inputClass =
    'w-full px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-red-500/20 focus:border-red-600';
  const labelClass = 'block text-[11px] font-semibold uppercase tracking-wide text-slate-600 mb-1';

  return (
    <div className="w-full space-y-6">
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <span className="inline-block text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded bg-red-50 text-red-700 border border-red-200 mb-2">
            AI Controls
          </span>
          <h1 className="text-2xl font-bold text-slate-900">
            AI Reviewer & Question Generation (Local Ollama)
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            All AI review and question generation run locally via Ollama (
            <code>{health?.localOllama?.modelId || 'qwen2.5:3b'}</code> @{' '}
            <code>{health?.localOllama?.baseUrl || 'http://localhost:11434'}</code>
            ) — questions never leave your system.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={handleTestConnection}
            className="inline-flex items-center gap-2 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-200 bg-white hover:bg-slate-50"
          >
            <Activity className="w-4 h-4 text-red-600" /> Test AI Connection
          </button>
          <button
            onClick={loadAll}
            className="inline-flex items-center gap-2 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-200 bg-white hover:bg-slate-50"
          >
            <RefreshCw className="w-4 h-4" /> Refresh
          </button>
        </div>
      </div>

      {loading ? (
        <LoadingState
          title="Loading AI Governance..."
          description="Fetching AI gateway status, active review workflow policy, and recent generation batches"
        />
      ) : (
        <>
          {/* Compact Kill Switch */}
      <div
        className={`rounded-xl border p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 ${
          globalKillActive
            ? 'bg-red-50 border-red-300 text-red-900'
            : 'bg-white border-slate-200 text-slate-800'
        }`}
      >
        <div className="flex items-center gap-3">
          <AlertTriangle
            className={`w-5 h-5 ${globalKillActive ? 'text-red-600' : 'text-amber-600'}`}
          />
          <div>
            <div className="font-semibold text-sm">
              AI Kill Switch: {globalKillActive ? 'ACTIVE (All AI Stopped)' : 'INACTIVE'}
            </div>
            <div className="text-xs opacity-75">
              Gateway: {health?.gateway?.status || 'OFFLINE'}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            placeholder="Reason (min 5 chars)"
            value={killReason}
            onChange={(e) => setKillReason(e.target.value)}
            className="px-3 py-1.5 text-xs rounded-lg border border-slate-300 bg-white"
          />
          <input
            type="text"
            placeholder="6-digit TOTP"
            maxLength={6}
            value={killTotp}
            onChange={(e) => setKillTotp(e.target.value)}
            className="w-28 px-3 py-1.5 text-xs rounded-lg border border-slate-300 bg-white"
          />
          <button
            onClick={handleToggleKillSwitch}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg text-white ${
              globalKillActive ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-red-600 hover:bg-red-700'
            }`}
          >
            {globalKillActive ? 'Turn AI Back On' : 'Stop All AI'}
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm">
          {error}
        </div>
      )}
      {successMsg && (
        <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm">
          {successMsg}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Card 1: Simple AI Reviewer & Human Review Toggles */}
        <form
          onSubmit={handleSaveSimpleWorkflow}
          className="bg-white rounded-xl border border-slate-200 p-6 space-y-5"
        >
          <div>
            <h2 className="font-bold text-base text-slate-900">Review Workflow Settings</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Choose whether questions go through an AI reviewer and whether human reviewers check them afterward.
            </p>
          </div>

          <div className="space-y-3">
            <label className="flex items-start gap-3 p-3.5 rounded-xl border border-slate-200 cursor-pointer hover:bg-slate-50">
              <input
                type="checkbox"
                checked={useAiReviewer}
                onChange={(e) => setUseAiReviewer(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-red-600"
              />
              <div>
                <div className="text-sm font-semibold text-slate-900">Use AI Reviewer</div>
                <div className="text-xs text-slate-500">
                  When enabled, AI automatically checks answers, clarity, and difficulty before human review.
                </div>
              </div>
            </label>

            <label
              className={`flex items-start gap-3 p-3.5 rounded-xl border border-slate-200 cursor-pointer hover:bg-slate-50 ${
                !useAiReviewer ? 'opacity-60' : ''
              }`}
            >
              <input
                type="checkbox"
                checked={!useAiReviewer ? true : requireHumanAfterAi}
                disabled={!useAiReviewer}
                onChange={(e) => setRequireHumanAfterAi(e.target.checked)}
                className="mt-0.5 h-4 w-4 accent-red-600"
              />
              <div>
                <div className="text-sm font-semibold text-slate-900">
                  Require Human Review After AI Review
                </div>
                <div className="text-xs text-slate-500">
                  Turn ON for AI + Human review. Turn OFF for AI-only review (flagged questions still go to a human moderator).
                </div>
              </div>
            </label>
          </div>

          <button
            type="submit"
            className="w-full py-2.5 text-xs font-semibold rounded-lg bg-slate-900 text-white hover:bg-slate-800"
          >
            Save Review Settings
          </button>

          <div className="pt-4 border-t border-slate-200 space-y-2">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-800">
                Review Already-Submitted Questions
              </span>
              <span className="text-slate-500">
                {submittedQuestions.filter((q) => !q.hasAiReport).length} pending AI review
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Run local Ollama blind-solve and quality checks on up to 2 already-submitted questions that do not have an AI report yet.
            </p>
            <button
              type="button"
              onClick={handleReviewSubmittedNow}
              disabled={reviewingSubmitted}
              className="w-full py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-slate-50 text-slate-900 hover:bg-slate-100 disabled:opacity-50"
            >
              {reviewingSubmitted
                ? 'Running Local Ollama Review...'
                : 'Run Local Ollama Review on Submitted Questions'}
            </button>
          </div>
        </form>

        {/* Card 2: Simple Generate Similar Questions */}
        <form
          onSubmit={handleGenerateSimilar}
          className="bg-white rounded-xl border border-slate-200 p-6 space-y-4"
        >
          <div>
            <h2 className="font-bold text-base text-slate-900">
              Generate Questions Related to Submitted Questions
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Pick a submitted question (or auto-pick from the subject) to generate original related questions locally via Ollama.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Exam</label>
              <select
                value={bExamId}
                onChange={(e) => {
                  setBExamId(e.target.value);
                  const found = exams.find((x) => x.id === e.target.value);
                  const subjs = found?.subjects || [];
                  setSubjects(subjs);
                  setBTopicId('');
                  if (subjs[0]) {
                    setBSubjectId(subjs[0].id);
                    setTopics(subjs[0].topics || []);
                  } else {
                    setTopics([]);
                  }
                }}
                className={inputClass}
              >
                {exams.length === 0 ? (
                  <option value="">No exams found</option>
                ) : (
                  exams.map((ex) => (
                    <option key={ex.id} value={ex.id}>
                      {ex.name}
                    </option>
                  ))
                )}
              </select>
            </div>
            <div>
              <label className={labelClass}>Subject</label>
              <select
                value={bSubjectId}
                onChange={(e) => {
                  setBSubjectId(e.target.value);
                  const foundSubj = subjects.find((s) => s.id === e.target.value);
                  setTopics(foundSubj?.topics || []);
                  setBTopicId('');
                  setBSourceQuestionId('');
                }}
                className={inputClass}
              >
                {subjects.length === 0 ? (
                  <option value="">No subjects found</option>
                ) : (
                  subjects.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.code})
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          <div>
            <label className={labelClass}>Topic (Optional — Random Examiner Topic if Blank)</label>
            <select
              value={bTopicId}
              onChange={(e) => setBTopicId(e.target.value)}
              className={inputClass}
            >
              <option value="">Any Random Topic (Pick from Examiner Questions)</option>
              {topics.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className={labelClass}>
              Related Submitted Question (Optional — Auto-picks Submitted Question if Blank)
            </label>
            <select
              value={bSourceQuestionId}
              onChange={(e) => setBSourceQuestionId(e.target.value)}
              className={inputClass}
            >
              <option value="">Auto-pick random submitted question from subject/topic</option>
              {submittedQuestions
                .filter(
                  (q) =>
                    (!bSubjectId || q.subjectId === bSubjectId) &&
                    (!bTopicId || q.topicId === bTopicId),
                )
                .map((q) => (
                  <option key={q.versionId} value={q.questionId}>
                    {q.humanId} — {q.topicName || q.subjectName} • {q.type} ({q.status})
                  </option>
                ))}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Question Type</label>
              <select
                value={bType}
                onChange={(e) => setBType(e.target.value as any)}
                className={inputClass}
              >
                <option value="MCQ_SINGLE">MCQ (Single Answer)</option>
                <option value="MCQ_MULTI">MCQ (Multiple Answers)</option>
                <option value="INTEGER">Integer / Numerical</option>
              </select>
            </div>
            <div>
              <label className={labelClass}>How Many Questions (1–10)</label>
              <input
                type="number"
                min={1}
                max={10}
                value={bCount}
                onChange={(e) => setBCount(Number(e.target.value))}
                className={inputClass}
              />
            </div>
          </div>

          <div>
            <label className={labelClass}>Similar To / Seed Concept (Optional)</label>
            <textarea
              rows={2}
              placeholder="e.g., Conservation of angular momentum on a rotating disc..."
              value={bSeedConcept}
              onChange={(e) => setBSeedConcept(e.target.value)}
              className={inputClass}
            />
          </div>

          {generating && (
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-700 flex items-center gap-2.5">
              <Loader2 className="w-4 h-4 animate-spin text-red-600 shrink-0" />
              <span>
                Generating questions via Local Ollama, running originality screening, and verifying answers... Please wait.
              </span>
            </div>
          )}

          <button
            type="submit"
            disabled={generating}
            className="w-full py-2.5 text-xs font-semibold rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:opacity-60 flex items-center justify-center gap-2"
          >
            {generating ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Generating Questions...</span>
              </>
            ) : (
              'Generate Questions'
            )}
          </button>
        </form>

        {/* Recent Generation Batches */}
        <div className="lg:col-span-2 bg-white rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 font-semibold text-sm text-slate-900">
            Recent AI Generation Batches (Counts Only)
          </div>
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="p-3">Batch</th>
                <th className="p-3">Type</th>
                <th className="p-3">Requested</th>
                <th className="p-3">Generated</th>
                <th className="p-3">Approved</th>
                <th className="p-3">In Review / Flagged</th>
                <th className="p-3">Rejected</th>
                <th className="p-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {batches.map((b) => (
                <tr key={b.id}>
                  <td className="p-3 font-mono">{b.id.slice(0, 8)}</td>
                  <td className="p-3">{b.questionType}</td>
                  <td className="p-3">{b.requestedCount}</td>
                  <td className="p-3">{b.generatedCount}</td>
                  <td className="p-3 text-emerald-700 font-semibold">{b.approvedCount}</td>
                  <td className="p-3 text-amber-700">{b.flaggedCount}</td>
                  <td className="p-3 text-red-700">{b.rejectedCount}</td>
                  <td className="p-3">{b.status}</td>
                </tr>
              ))}
              {batches.length === 0 && (
                <tr>
                  <td colSpan={8} className="p-4 text-center text-slate-400">
                    No generation batches yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
        </>
      )}
    </div>
  );
};
