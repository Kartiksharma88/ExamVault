import React, { useState, useEffect } from 'react';
import {
  apiRequest } from '../lib/api-client';
import { formatDate } from '../lib/utils';
import { LoadingState } from '../components/LoadingState';
import { ModalPortal } from '../components/ModalPortal';
import {
  PlusCircle,
  Search,
  Filter,
  FileText,
  Clock,
  History,
  CheckCircle,
  RotateCcw,
  Sparkles,
  ChevronRight,
  Send,
  MessageSquare,
  RefreshCw,
  Lock,
} from '../lib/icons';

interface QuestionItem {
  id: string;
  humanId: string;
  authorId: string;
  status: 'DRAFT' | 'SUBMITTED' | 'WITHDRAWN';
  isLocked?: boolean;
  lockReason?: string;
  currentVersion: number;
  type?: string;
  difficulty?: number;
  cognitiveLevel?: string;
  marks?: number;
  negativeMarks?: number;
  estimatedTime?: number;
  language?: string;
  metadata?: {
    subjectId: string;
    topicId?: string;
    type: string;
    difficulty: number;
    cognitiveLevel: string;
    marks: number;
    negativeMarks: number;
    estimatedTimeSeconds: number;
    language: string;
  };
  createdAt: string;
  updatedAt: string;
}

interface ExaminerDashboardProps {
  onEditQuestion: (questionId: string) => void;
  onCreateNew: () => void;
  onViewHistory: (questionId: string) => void;
  onViewFeedback?: (questionId: string) => void;
}

export const ExaminerDashboard: React.FC<ExaminerDashboardProps> = ({
  onEditQuestion,
  onCreateNew,
  onViewHistory,
  onViewFeedback,
}) => {
  const [questions, setQuestions] = useState<QuestionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [aiPromptQuestionId, setAiPromptQuestionId] = useState<string | null>(null);
  const [aiCheckLoading, setAiCheckLoading] = useState(false);
  const [aiCheckResult, setAiCheckResult] = useState<any>(null);
  const [aiCheckError, setAiCheckError] = useState<string | null>(null);
  const [examinerStatus, setExaminerStatus] = useState<{
    registered: boolean;
    status: 'EMAIL_UNVERIFIED' | 'SUBMITTED' | 'VERIFIED' | 'REJECTED' | null;
    rejectionReason?: string | null;
    quarantined?: boolean;
    canAuthorQuestions?: boolean;
    activeAssignments?: { id: string; subject: { id: string; code: string; name: string } }[];
  } | null>(null);

  const fetchExaminerStatus = async () => {
    try {
      const res = await apiRequest<{ success: boolean; data: any }>('/examiners/me/status', {
        bypassCache: true,
      });
      setExaminerStatus(res.data || null);
    } catch {
      // Non-blocking fallback
    }
  };

  const fetchQuestions = async (bypass = false) => {
    if (!questions.length) {
      setLoading(true);
    }
    try {
      const params: Record<string, string> = { limit: '100' };
      if (statusFilter !== 'ALL') {
        params.status = statusFilter;
      }
      const res = await apiRequest<{ success: boolean; data: { items: QuestionItem[] } }>(
        '/questions',
        { params, bypassCache: bypass },
      );
      setQuestions(res.data?.items || []);
    } catch (err) {
      console.error('Failed to load questions:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchQuestions();
    fetchExaminerStatus();
  }, [statusFilter]);

  const handleSubmitQuestion = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm('Are you sure you want to submit this question? Once submitted, it becomes immutable and ready for review.')) {
      return;
    }
    setActionLoading(id);
    try {
      await apiRequest(`/questions/${id}/submit`, { method: 'PATCH' });
      await fetchQuestions();
      setAiPromptQuestionId(id);
      setAiCheckResult(null);
      setAiCheckError(null);
    } catch (err: any) {
      alert(err.message || 'Submission failed');
    } finally {
      setActionLoading(null);
    }
  };

  const handleWithdrawQuestion = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm('Are you sure you want to withdraw this submitted question?')) {
      return;
    }
    setActionLoading(id);
    try {
      await apiRequest(`/questions/${id}/withdraw`, { method: 'PATCH' });
      await fetchQuestions();
    } catch (err: any) {
      alert(err.message || 'Withdrawal failed');
    } finally {
      setActionLoading(null);
    }
  };

  // Filtered by search
  const filteredQuestions = questions.filter((q) => {
    if (!searchQuery) return true;
    const qStr = searchQuery.toLowerCase().trim().replace(/^#/, '');
    const type = q.metadata?.type || q.type || '';
    const cog = q.metadata?.cognitiveLevel || q.cognitiveLevel || '';
    return (
      q.id.toLowerCase().includes(qStr) ||
      q.humanId.toLowerCase().includes(qStr) ||
      cog.toLowerCase().includes(qStr) ||
      type.toLowerCase().includes(qStr)
    );
  });

  const draftCount = questions.filter((q) => q.status === 'DRAFT').length;
  const submittedCount = questions.filter((q) => q.status === 'SUBMITTED').length;
  const withdrawnCount = questions.filter((q) => q.status === 'WITHDRAWN').length;

  return (
    <div className="space-y-6">
      {/* Top Welcome & Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-6 rounded-2xl border border-slate-200 shadow-xs">
        <div>
          <div className="flex items-center space-x-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Authoring Portal
            </h1>
            <span className="text-xs px-2.5 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-200 font-medium">
              Encrypted Authoring
            </span>
          </div>
          <p className="text-sm text-slate-600 mt-1">
            Create, edit, and submit examination questions.
          </p>
        </div>

        <div className="flex items-center space-x-2">
          <button
            onClick={() => fetchQuestions(true)}
            disabled={loading}
            className="inline-flex items-center space-x-1.5 px-3.5 py-2.5 rounded-xl text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 transition-all disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-red-600' : ''}`} />
            <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
          </button>
          <button
            onClick={onCreateNew}
            disabled={examinerStatus ? !examinerStatus.canAuthorQuestions : false}
            title={
              examinerStatus && !examinerStatus.canAuthorQuestions
                ? 'Only admin-approved and subject-assigned examiners can add questions'
                : undefined
            }
            className="inline-flex items-center justify-center space-x-2 px-4 py-2.5 rounded-xl font-semibold text-sm text-white bg-red-600 hover:bg-red-700 shadow-sm hover:shadow transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <PlusCircle className="w-4 h-4" />
            <span>New Question</span>
          </button>
        </div>
      </div>

      {/* Admin Approval & Selection Status Banner */}
      {examinerStatus && (
        <div
          className={`rounded-2xl p-4 border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
            examinerStatus.quarantined || examinerStatus.status === 'REJECTED'
              ? 'bg-red-50 border-red-200 text-red-900'
              : examinerStatus.canAuthorQuestions
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}
        >
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wider">
                {examinerStatus.quarantined
                  ? 'Account Quarantined by Admin'
                  : examinerStatus.status === 'REJECTED'
                  ? 'Rejected by Admin'
                  : examinerStatus.canAuthorQuestions
                  ? 'Approved by Admin'
                  : 'Approval In Progress'}
              </span>
              {examinerStatus.status && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-white/80 border border-current/20">
                  {examinerStatus.status}
                </span>
              )}
            </div>
            <p className="text-xs opacity-90">
              {examinerStatus.quarantined
                ? 'Your authoring privileges have been suspended by administration.'
                : examinerStatus.status === 'REJECTED'
                ? `Your examiner application was rejected by administration.${
                    examinerStatus.rejectionReason ? ` Reason: ${examinerStatus.rejectionReason}` : ''
                  }`
                : examinerStatus.canAuthorQuestions
                ? 'You are approved and selected to author and submit questions for your assigned subjects.'
                : examinerStatus.status === 'EMAIL_UNVERIFIED'
                ? 'Your registration is in progress. Please verify your email so administrators can review your profile.'
                : examinerStatus.status === 'SUBMITTED'
                ? 'Your application is in progress and under admin review. You can add questions once approved and assigned subjects.'
                : 'Your profile is verified and awaiting admin subject selection before you can add questions.'}
            </p>
          </div>
          {examinerStatus.activeAssignments && examinerStatus.activeAssignments.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {examinerStatus.activeAssignments.map((a) => (
                <span
                  key={a.id}
                  className="px-2.5 py-1 rounded-lg text-[11px] font-mono font-semibold bg-white text-emerald-800 border border-emerald-200"
                >
                  {a.subject.code} — {a.subject.name}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Metrics Row */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl p-4 border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total</span>
            <FileText className="w-4 h-4 text-slate-700" />
          </div>
          <div className="text-2xl font-bold text-slate-900 mt-2">{questions.length}</div>
        </div>

        <div className="bg-white rounded-xl p-4 border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-amber-700 uppercase tracking-wider">Drafts</span>
            <Clock className="w-4 h-4 text-amber-600" />
          </div>
          <div className="text-2xl font-bold text-amber-600 mt-2">{draftCount}</div>
        </div>

        <div className="bg-white rounded-xl p-4 border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-emerald-700 uppercase tracking-wider">Submitted</span>
            <CheckCircle className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="text-2xl font-bold text-emerald-600 mt-2">{submittedCount}</div>
        </div>

        <div className="bg-white rounded-xl p-4 border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Withdrawn</span>
            <RotateCcw className="w-4 h-4 text-slate-400" />
          </div>
          <div className="text-2xl font-bold text-slate-500 mt-2">{withdrawnCount}</div>
        </div>
      </div>

      {/* Search and Filters */}
      <div className="bg-white rounded-xl p-4 border border-slate-200 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search by ID, type, or cognitive level..."
            className="w-full pl-10 pr-4 py-2 bg-slate-50 border border-slate-300 rounded-lg text-sm text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-red-500/20 focus:border-red-600"
          />
        </div>

        <div className="flex items-center space-x-2">
          <Filter className="w-4 h-4 text-slate-400" />
          <span className="text-xs text-slate-500 font-medium">Status:</span>
          {(['ALL', 'DRAFT', 'SUBMITTED', 'WITHDRAWN'] as const).map((st) => (
            <button
              key={st}
              onClick={() => setStatusFilter(st)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all ${
                statusFilter === st
                  ? 'bg-slate-900 text-white shadow-xs'
                  : 'bg-slate-50 text-slate-600 hover:text-slate-900 hover:bg-slate-100 border border-slate-200'
              }`}
            >
              {st}
            </button>
          ))}
        </div>
      </div>

      {/* Question List */}
      {loading ? (
        <LoadingState
          title="Loading Question Bank..."
          description="Retrieving encrypted question bank records, draft status, and evaluation history"
        />
      ) : filteredQuestions.length === 0 ? (
        <div className="bg-white rounded-2xl p-12 text-center border border-dashed border-slate-300 shadow-xs">
          <div className="w-12 h-12 bg-red-50 rounded-full flex items-center justify-center mx-auto mb-3">
            <Sparkles className="w-6 h-6 text-red-600" />
          </div>
          <h3 className="text-base font-bold text-slate-900">No questions found</h3>
          <p className="text-sm text-slate-500 mt-1 max-w-sm mx-auto">
            {searchQuery
              ? 'Try modifying your search keywords or filter criteria.'
              : 'No questions authored yet.'}
          </p>
          <button
            onClick={onCreateNew}
            className="mt-5 inline-flex items-center space-x-2 px-4 py-2 rounded-xl text-sm font-semibold bg-red-600 hover:bg-red-700 text-white shadow-sm transition-colors"
          >
            <PlusCircle className="w-4 h-4" />
            <span>New Question</span>
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredQuestions.map((q) => {
            const isDraft = q.status === 'DRAFT';
            const isSubmitted = q.status === 'SUBMITTED';

            return (
              <div
                key={q.id}
                onClick={() => {
                  if (q.isLocked) {
                    alert(`Question ${q.humanId} workflow is currently LOCKED / SUSPENDED by administration (${q.lockReason || 'Administrative freeze'}). Editing is temporarily disabled.`);
                    return;
                  }
                  onEditQuestion(q.id);
                }}
                className={`rounded-xl p-4 border transition-all flex flex-col md:flex-row md:items-center justify-between gap-4 group ${
                  q.isLocked
                    ? 'border-rose-200 bg-rose-50/25 cursor-not-allowed'
                    : 'bg-white border-slate-200 hover:border-slate-300 hover:shadow-md cursor-pointer'
                }`}
              >
                {/* Left meta info */}
                <div className="space-y-2 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-sm font-bold text-slate-900 group-hover:text-red-600 transition-colors">
                      {q.humanId}
                    </span>
                    <span
                      title={`Opaque Question Reference ID: ${q.id} (Zero-knowledge ledger tracking)`}
                      className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-blue-50 text-blue-700 border border-blue-200"
                    >
                      Ref #{q.id.slice(0, 8)}
                    </span>
                    {q.isLocked ? (
                      <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-300 flex items-center space-x-1">
                        <Lock className="w-2.5 h-2.5" />
                        <span>WORKFLOW SUSPENDED</span>
                      </span>
                    ) : (
                      <span
                        className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                          isDraft
                            ? 'bg-amber-50 text-amber-800 border border-amber-200'
                            : isSubmitted
                            ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                            : 'bg-slate-100 text-slate-700 border border-slate-200'
                        }`}
                      >
                        {q.status}
                      </span>
                    )}
                    <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-slate-50 text-slate-700 border border-slate-200">
                      {q.metadata?.type || q.type}
                    </span>
                    <span className="text-[11px] font-mono px-2 py-0.5 rounded-md bg-slate-100 text-slate-800 border border-slate-200">
                      v{q.currentVersion}
                    </span>
                    <span className="text-[11px] px-2 py-0.5 rounded-md bg-slate-50 text-slate-700 border border-slate-200">
                      Bloom: {q.metadata?.cognitiveLevel || q.cognitiveLevel}
                    </span>
                    <span className="text-[11px] px-2 py-0.5 rounded-md bg-slate-50 text-slate-700 border border-slate-200">
                      {q.metadata?.language || q.language}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                    <span>
                      Difficulty:{' '}
                      <strong className="text-slate-800 font-mono">
                        {(q.metadata?.difficulty ?? q.difficulty ?? 0.5).toFixed(2)}
                      </strong>
                    </span>
                    <span>
                      Marks:{' '}
                      <strong className="text-emerald-700 font-mono">+{(q.metadata?.marks ?? q.marks ?? 1)}</strong> /{' '}
                      <strong className="text-red-600 font-mono">-{(q.metadata?.negativeMarks ?? q.negativeMarks ?? 0)}</strong>
                    </span>
                    <span>
                      Est. Time:{' '}
                      <strong className="text-slate-800 font-mono">
                        {Math.round((q.metadata?.estimatedTimeSeconds ?? q.estimatedTime ?? 120) / 60)} min
                      </strong>
                    </span>
                    <span>Created: {formatDate(q.createdAt)}</span>
                  </div>
                </div>

                {/* Right actions */}
                <div className="flex items-center space-x-2 pt-2 md:pt-0 border-t md:border-t-0 border-slate-100">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onViewHistory(q.id);
                    }}
                    title="View Version History & Cryptographic Commitment"
                    className="p-2 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-50 border border-slate-200 transition-colors text-xs flex items-center space-x-1"
                  >
                    <History className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Versions</span>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onViewFeedback?.(q.id);
                    }}
                    title="View Peer Review Feedback"
                    className="p-2 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-50 border border-slate-200 transition-colors text-xs flex items-center space-x-1"
                  >
                    <MessageSquare className="w-3.5 h-3.5 text-blue-600" />
                    <span className="hidden sm:inline">Feedback</span>
                  </button>

                  {isDraft && (
                    <button
                      type="button"
                      disabled={actionLoading === q.id}
                      onClick={(e) => handleSubmitQuestion(q.id, e)}
                      title="Submit Question (Makes version immutable)"
                      className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs transition-colors flex items-center space-x-1"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>Submit</span>
                    </button>
                  )}

                  {isSubmitted && (
                    <>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setAiPromptQuestionId(q.id);
                          setAiCheckResult(null);
                          setAiCheckError(null);
                        }}
                        title="Verify question & answer key with AI"
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white transition-colors flex items-center space-x-1"
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>Check with AI</span>
                      </button>
                      <button
                        type="button"
                        disabled={actionLoading === q.id}
                        onClick={(e) => handleWithdrawQuestion(q.id, e)}
                        title="Withdraw Question"
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-white hover:bg-red-50 text-red-700 border border-red-200 transition-colors flex items-center space-x-1"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Withdraw</span>
                      </button>
                    </>
                  )}

                  <div className="text-slate-400 group-hover:text-slate-700 p-1">
                    <ChevronRight className="w-4 h-4" />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {aiPromptQuestionId && (
        <ModalPortal>
          <div className="fixed inset-0 z-[100] flex items-center justify-center p-4 bg-black/65 backdrop-blur-sm">
          <div className="bg-white rounded-2xl w-full max-w-md p-6 border border-slate-200 shadow-2xl space-y-4">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">AI Question Verification</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Would you like to check this question &amp; answer key with AI?
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAiPromptQuestionId(null)}
                className="text-slate-400 hover:text-slate-700 text-xs font-semibold px-2 py-1"
              >
                ✕
              </button>
            </div>

            {aiCheckError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800">
                {aiCheckError}
              </div>
            )}

            {aiCheckResult ? (
              <div
                className={`p-4 rounded-xl border text-xs space-y-2 ${
                  aiCheckResult.isCorrect
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold text-sm">
                    {aiCheckResult.isCorrect ? 'AI Verdict: Looks Correct' : 'AI Verdict: Needs Attention'}
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-mono bg-white/80 border border-current/20">
                    {aiCheckResult.source === 'LOCAL_AI' ? aiCheckResult.modelId || 'Local AI' : 'Structural Check'}
                  </span>
                </div>
                <p className="leading-relaxed">{aiCheckResult.explanation}</p>
                {aiCheckResult.suggestedAnswer && (
                  <p className="font-semibold">Suggested Answer: {aiCheckResult.suggestedAnswer}</p>
                )}
                {aiCheckResult.issues && aiCheckResult.issues.length > 0 && (
                  <ul className="list-disc pl-4 space-y-0.5">
                    {aiCheckResult.issues.map((iss: string, i: number) => (
                      <li key={i}>{iss}</li>
                    ))}
                  </ul>
                )}
              </div>
            ) : (
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
                Click <strong>Check with AI</strong> to verify scientific accuracy, option clarity, and the answer key.
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setAiPromptQuestionId(null)}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700"
              >
                {aiCheckResult ? 'Close' : 'No, Thanks'}
              </button>
              {!aiCheckResult && (
                <button
                  type="button"
                  disabled={aiCheckLoading}
                  onClick={async () => {
                    setAiCheckLoading(true);
                    setAiCheckError(null);
                    try {
                      const res = await apiRequest<{ success: boolean; data: any }>(
                        `/ai/check-question/${aiPromptQuestionId}`,
                        { method: 'POST' },
                      );
                      setAiCheckResult(res.data);
                    } catch (err: any) {
                      setAiCheckError(err?.message || 'AI check failed');
                    } finally {
                      setAiCheckLoading(false);
                    }
                  }}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-red-600 hover:bg-red-700 text-white shadow-xs disabled:opacity-50"
                >
                  {aiCheckLoading ? 'Checking with AI...' : 'Check with AI'}
                </button>
              )}
            </div>
          </div>
          </div>
        </ModalPortal>
      )}
    </div>
  );
};
