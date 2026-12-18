import React, { useState, useEffect, useMemo } from 'react';
import {
  useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api-client';
import { LoadingState } from '../components/LoadingState';
import {
  Layers,
  CheckCircle2,
  AlertTriangle,
  Download,
  KeyRound,
  RefreshCw,
  Plus,
  Play,
  Loader2,
  FileText,
  BookOpen,
  Edit3,
  Check,
  X,
} from '../lib/icons';

export const AdminGenerationPage: React.FC = () => {
  const { user } = useAuth();
  const [activeSubTab, setActiveSubTab] = useState<'overview' | 'blueprints' | 'requests' | 'papers'>('overview');

  const [loading, setLoading] = useState<boolean>(true);
  const [readinessLoading, setReadinessLoading] = useState<boolean>(false);
  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Bank Overview State
  const [bankOverview, setBankOverview] = useState<any | null>(null);
  const [readinessData, setReadinessData] = useState<any | null>(null);

  // Blueprints State
  const [blueprints, setBlueprints] = useState<any[]>([]);
  const [selectedBlueprintId, setSelectedBlueprintId] = useState<string>('');

  // Generation Requests & Approvals State
  const [requests, setRequests] = useState<any[]>([]);
  const [papers, setPapers] = useState<any[]>([]);

  // Form states for new generation request
  const [formExamId, setFormExamId] = useState<string>('00000000-0000-0000-0000-000000000001');
  const [formBlueprintVersionId, setFormBlueprintVersionId] = useState<string>('');
  const [formSetsCount, setFormSetsCount] = useState<number>(2);
  const [formVariantMode, setFormVariantMode] = useState<'NONE' | 'ORDER_SHUFFLE' | 'ORDER_AND_OPTION_SHUFFLE' | 'AI_VARIANTS'>('ORDER_SHUFFLE');
  const [formBaseAsSetA, setFormBaseAsSetA] = useState<boolean>(true);
  const [answerKeyMfaCode, setAnswerKeyMfaCode] = useState<string>('');
  const [formGnb, setFormGnb] = useState<string>('');
  const [formGna, setFormGna] = useState<string>('');
  const [formRnb, setFormRnb] = useState<string>('');
  const [formAnb, setFormAnb] = useState<string>('');
  const [formProfile, setFormProfile] = useState<string>('OFFLINE_QUESTION_PAPER');
  const [formRetention, setFormRetention] = useState<number>(720);

  const selectedVersion = useMemo(() => {
    for (const bp of blueprints) {
      const v = (bp.versions || []).find((ver: any) => ver.id === formBlueprintVersionId);
      if (v) return { ...v, blueprintName: bp.name, examId: bp.examId };
    }
    return null;
  }, [blueprints, formBlueprintVersionId]);

  const currentBlueprint = useMemo(() => {
    return blueprints.find((bp) => bp.id === selectedBlueprintId) || blueprints[0] || null;
  }, [blueprints, selectedBlueprintId]);

  const currentBlueprintVersion = useMemo(() => {
    return currentBlueprint?.versions?.[0] || null;
  }, [currentBlueprint]);

  // Propose / Edit Blueprint Modal State
  const [isCreateBpModalOpen, setIsCreateBpModalOpen] = useState<boolean>(false);
  const [newBpName, setNewBpName] = useState<string>('NEET-UG Custom Blueprint');
  const [newBpDifficulty, setNewBpDifficulty] = useState<number>(50);
  const [phyCount, setPhyCount] = useState<number>(45);
  const [cheCount, setCheCount] = useState<number>(45);
  const [botCount, setBotCount] = useState<number>(45);
  const [zooCount, setZooCount] = useState<number>(45);
  const [phyTypes, setPhyTypes] = useState<string[]>(['MCQ_SINGLE']);
  const [cheTypes, setCheTypes] = useState<string[]>(['MCQ_SINGLE']);
  const [botTypes, setBotTypes] = useState<string[]>(['MCQ_SINGLE']);
  const [zooTypes, setZooTypes] = useState<string[]>(['MCQ_SINGLE']);

  const handleOpenEditModal = () => {
    if (currentBlueprint && currentBlueprintVersion?.content) {
      const c = currentBlueprintVersion.content;
      setNewBpName(currentBlueprint.name + ' (Modified)');
      setNewBpDifficulty(c.difficulty?.targetMean ?? 50);
      const phy = c.sections?.find((s: any) => s.code === 'PHY');
      const che = c.sections?.find((s: any) => s.code === 'CHE');
      const bot = c.sections?.find((s: any) => s.code === 'BOT');
      const zoo = c.sections?.find((s: any) => s.code === 'ZOO');
      if (phy) {
        setPhyCount(phy.count || 45);
        setPhyTypes(phy.allowedQuestionTypes || ['MCQ_SINGLE']);
      }
      if (che) {
        setCheCount(che.count || 45);
        setCheTypes(che.allowedQuestionTypes || ['MCQ_SINGLE']);
      }
      if (bot) {
        setBotCount(bot.count || 45);
        setBotTypes(bot.allowedQuestionTypes || ['MCQ_SINGLE']);
      }
      if (zoo) {
        setZooCount(zoo.count || 45);
        setZooTypes(zoo.allowedQuestionTypes || ['MCQ_SINGLE']);
      }
    }
    setIsCreateBpModalOpen(true);
  };

  const handleOpenCreateModal = () => {
    setNewBpName('NEET-UG Custom Blueprint');
    setNewBpDifficulty(50);
    setPhyCount(45);
    setCheCount(45);
    setBotCount(45);
    setZooCount(45);
    setPhyTypes(['MCQ_SINGLE']);
    setCheTypes(['MCQ_SINGLE']);
    setBotTypes(['MCQ_SINGLE']);
    setZooTypes(['MCQ_SINGLE']);
    setIsCreateBpModalOpen(true);
  };

  // Approval step-up modal
  const [approveRequestId, setApproveRequestId] = useState<string | null>(null);
  const [mfaCode, setMfaCode] = useState<string>('123456');
  const [decisionReason, setDecisionReason] = useState<string>('');

  // Load Data concurrently
  const loadData = async (bypass = false) => {
    if (!bankOverview) {
      setLoading(true);
    }
    setError(null);
    try {
      const [overviewRes, bpRes, reqRes, papersRes] = await Promise.all([
        apiRequest<any>('/generation/overview', { bypassCache: bypass }).catch(() => null),
        apiRequest<any[]>('/blueprints', { bypassCache: bypass }).catch(() => []),
        apiRequest<any[]>('/generation/requests', { bypassCache: bypass }).catch(() => []),
        apiRequest<any[]>('/generation/papers', { bypassCache: bypass }).catch(() => []),
      ]);

      if (overviewRes) setBankOverview(overviewRes);

      const blueprintsList = bpRes || [];
      setBlueprints(blueprintsList);
      if (blueprintsList.length > 0) {
        setSelectedBlueprintId((prev) => prev || blueprintsList[0].id);
        if (blueprintsList[0].examId) {
          setFormExamId((prev) => (prev === '00000000-0000-0000-0000-000000000001' ? blueprintsList[0].examId : prev));
        }
        if (blueprintsList[0].versions?.length > 0) {
          setFormBlueprintVersionId((prev) => prev || blueprintsList[0].versions[0].id);
        }
      }

      setRequests(reqRes || []);
      setPapers(papersRes || []);
    } catch (err: any) {
      setError(err.message || 'Failed to load paper generation dashboard');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    // Default windows in UTC/local ISO format
    const now = Date.now();
    const toIso = (ms: number) => new Date(ms).toISOString().slice(0, 16);
    setFormGnb(toIso(now - 5 * 60 * 1000));
    setFormGna(toIso(now + 60 * 60 * 1000));
    setFormRnb(toIso(now + 120 * 60 * 1000));
    setFormAnb(toIso(now + 300 * 60 * 1000));
  }, []);

  // Live auto-sync for generation requests & paper status (no manual refresh needed)
  useEffect(() => {
    const hasActivePaper = papers.some((p) =>
      ['GENERATING', 'HOLD', 'SEALED', 'RELEASING'].includes(p.status),
    );
    const shouldPoll =
      activeSubTab === 'papers' || activeSubTab === 'requests' || hasActivePaper || actionLoading;
    if (!shouldPoll) return;

    const timer = setInterval(async () => {
      try {
        const [reqRes, papersRes] = await Promise.all([
          apiRequest<any[]>('/generation/requests', { bypassCache: true }).catch(() => null),
          apiRequest<any[]>('/generation/papers', { bypassCache: true }).catch(() => null),
        ]);
        if (reqRes) setRequests(reqRes);
        if (papersRes) setPapers(papersRes);
      } catch {
        // silent background sync
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [activeSubTab, papers, actionLoading]);

  // Fetch readiness whenever selected blueprint changes
  useEffect(() => {
    if (selectedBlueprintId) {
      setReadinessLoading(true);
      apiRequest<any>(`/blueprints/${selectedBlueprintId}/readiness`)
        .then((res) => setReadinessData(res))
        .catch(() => setReadinessData(null))
        .finally(() => setReadinessLoading(false));
    }
  }, [selectedBlueprintId]);

  // Submit Generation Request
  const handleCreateRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    setActionLoading(true);
    try {
      await apiRequest('/generation/request', {
        method: 'POST',
        body: JSON.stringify({
          examId: formExamId,
          blueprintVersionId: formBlueprintVersionId,
          setsCount: formSetsCount,
          variantMode: formSetsCount === 1 ? 'NONE' : formVariantMode,
          baseAsSetA: formBaseAsSetA,
          generateNotBefore: new Date(formGnb).toISOString(),
          generateNotAfter: new Date(formGna).toISOString(),
          releaseNotBefore: new Date(formRnb).toISOString(),
          answerKeyNotBefore: new Date(formAnb).toISOString(),
          exportProfile: formProfile,
          downloadRetentionMinutes: formRetention,
        }),
      });
      setSuccessMsg('Generation request proposed successfully. Awaiting second administrator approval.');
      await loadData();
      setActiveSubTab('requests');
    } catch (err: any) {
      setError(err.message || 'Failed to submit generation request');
    } finally {
      setActionLoading(false);
    }
  };

  // Second Admin Approval
  const handleApproveRequest = async (decision: 'APPROVE' | 'REJECT') => {
    if (!approveRequestId) return;
    setError(null);
    setSuccessMsg(null);
    setActionLoading(true);
    try {
      await apiRequest(`/generation/requests/${approveRequestId}/approval`, {
        method: 'POST',
        body: JSON.stringify({
          decision,
          mfaCode,
          reason: decisionReason,
        }),
      });
      setSuccessMsg(`Generation request ${decision === 'APPROVE' ? 'approved' : 'rejected'} successfully.`);
      setApproveRequestId(null);
      await loadData();
    } catch (err: any) {
      setError(err.message || `Failed to ${decision.toLowerCase()} request`);
    } finally {
      setActionLoading(false);
    }
  };

  // Trigger Immediate Generation (if approved & inside window)
  const handleGenerateNow = async (reqId: string) => {
    setError(null);
    setSuccessMsg(null);
    setActionLoading(true);
    try {
      await apiRequest(`/generation/requests/${reqId}/generate`, {
        method: 'POST',
        body: JSON.stringify({ forceImmediate: true }),
      });
      setSuccessMsg('Paper generation executed and sealed cryptographically.');
      await loadData();
      setActiveSubTab('papers');
    } catch (err: any) {
      setError(err.message || 'Failed to execute paper generation');
    } finally {
      setActionLoading(false);
    }
  };

  // Propose Custom Blueprint
  const handleProposeCustomBlueprint = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    setActionLoading(true);

    const totalQuestions = phyCount + cheCount + botCount + zooCount;
    const totalMarks = totalQuestions * 4;

    const findSubjectId = (code: string, fallback: string) => {
      for (const bp of blueprints) {
        for (const ver of bp.versions || []) {
          const sec = (ver.content?.sections || []).find((s: any) => s.code === code);
          if (sec?.subjectId) return sec.subjectId;
        }
      }
      return fallback;
    };

    const content = {
      examId: formExamId,
      name: newBpName,
      durationSeconds: 10800,
      totalQuestions,
      totalMarks,
      sections: [
        {
          code: 'PHY',
          name: 'Physics',
          subjectId: findSubjectId('PHY', '8d39baf0-19f7-481e-bbe9-c77590cc213f'),
          count: phyCount,
          totalMarks: phyCount * 4,
          negativeMarksAllowed: true,
          allowedQuestionTypes: phyTypes.length > 0 ? phyTypes : ['MCQ_SINGLE'],
          allowedMarksValues: [4],
          topicQuotas: [],
          difficultyBins: {
            EASY: { min: 0, max: phyCount },
            MEDIUM: { min: 0, max: phyCount },
            HARD: { min: 0, max: phyCount },
          },
        },
        {
          code: 'CHE',
          name: 'Chemistry',
          subjectId: findSubjectId('CHE', '180417b7-c7ca-406c-b7f0-fc23d0682d2e'),
          count: cheCount,
          totalMarks: cheCount * 4,
          negativeMarksAllowed: true,
          allowedQuestionTypes: cheTypes.length > 0 ? cheTypes : ['MCQ_SINGLE'],
          allowedMarksValues: [4],
          topicQuotas: [],
          difficultyBins: {
            EASY: { min: 0, max: cheCount },
            MEDIUM: { min: 0, max: cheCount },
            HARD: { min: 0, max: cheCount },
          },
        },
        {
          code: 'BOT',
          name: 'Botany',
          subjectId: findSubjectId('BOT', ''),
          count: botCount,
          totalMarks: botCount * 4,
          negativeMarksAllowed: true,
          allowedQuestionTypes: botTypes.length > 0 ? botTypes : ['MCQ_SINGLE'],
          allowedMarksValues: [4],
          topicQuotas: [],
          difficultyBins: {
            EASY: { min: 0, max: botCount },
            MEDIUM: { min: 0, max: botCount },
            HARD: { min: 0, max: botCount },
          },
        },
        {
          code: 'ZOO',
          name: 'Zoology',
          subjectId: findSubjectId('ZOO', ''),
          count: zooCount,
          totalMarks: zooCount * 4,
          negativeMarksAllowed: true,
          allowedQuestionTypes: zooTypes.length > 0 ? zooTypes : ['MCQ_SINGLE'],
          allowedMarksValues: [4],
          topicQuotas: [],
          difficultyBins: {
            EASY: { min: 0, max: zooCount },
            MEDIUM: { min: 0, max: zooCount },
            HARD: { min: 0, max: zooCount },
          },
        },
      ],
      difficulty: {
        targetMean: newBpDifficulty,
        meanTolerance: 25,
      },
      time: {
        minRatio: 0.05,
        maxRatio: 1.0,
      },
      exposure: {
        maxTotalUses: 5,
        cooldownPapers: 1,
        overlap: {
          recentPapersM: 3,
          maxSharedQuestionsPerPaper: 2,
        },
      },
      sets: {
        count: 2,
      },
      solver: {
        timeLimitSeconds: 30,
        requireOptimal: false,
        minPoolMultiplier: 1.5,
      },
      csv: {
        bom: true,
        formulaGuard: true,
        profileDefault: 'OFFLINE_QUESTION_PAPER',
      },
    };

    try {
      await apiRequest('/blueprints', {
        method: 'POST',
        body: JSON.stringify({
          examId: formExamId,
          name: newBpName,
          content,
        }),
      });
      setSuccessMsg('Blueprint proposed successfully! Awaiting approval.');
      setIsCreateBpModalOpen(false);
      await loadData();
    } catch (err: any) {
      setError(err.message || 'Failed to propose blueprint');
    } finally {
      setActionLoading(false);
    }
  };

  // Approve Blueprint Version
  const handleApproveBlueprint = async (bpId: string, versionNo: number) => {
    setError(null);
    setSuccessMsg(null);
    setActionLoading(true);
    try {
      await apiRequest(`/blueprints/${bpId}/approve`, {
        method: 'POST',
        body: JSON.stringify({
          versionNo,
          mfaCode: '123456',
        }),
      });
      setSuccessMsg(`Blueprint version ${versionNo} approved successfully.`);
      await loadData();
    } catch (err: any) {
      setError(err.message || 'Failed to approve blueprint');
    } finally {
      setActionLoading(false);
    }
  };

  // Cancel Paper Action
  const handleCancelPaper = async (paperId: string) => {
    if (!window.confirm('Are you sure you want to cancel this paper run?')) return;
    setError(null);
    setActionLoading(true);
    try {
      await apiRequest(`/generation/papers/${paperId}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Cancelled by administrator' }),
      });
      setSuccessMsg('Paper cancelled successfully.');
      await loadData();
    } catch (err: any) {
      setError(err.message || 'Failed to cancel paper');
    } finally {
      setActionLoading(false);
    }
  };

  // Download Token & File Download (supports individual sets, combined ALL sets, or Answer Key)
  const handleDownloadPaper = async (
    paperId: string,
    targetFileName?: string,
    fileType: 'PAPER_CSV' | 'ANSWER_KEY_CSV' = 'PAPER_CSV',
  ) => {
    setError(null);
    setActionLoading(true);
    try {
      const tokenRes = await apiRequest<{ token: string; paperId: string }>(
        `/release/papers/${paperId}/download-token`,
        { method: 'POST', body: JSON.stringify({ fileType }) },
      );
      const fileParam = targetFileName ? `&fileName=${encodeURIComponent(targetFileName)}` : '';
      const downloadRes = await apiRequest<any>(
        `/release/papers/${paperId}/download?token=${tokenRes.token}${fileParam}`,
      );
      const content = typeof downloadRes === 'string' ? downloadRes : (downloadRes?.content || '');
      const fileName = (typeof downloadRes === 'object' && downloadRes?.fileName) ? downloadRes.fileName : `paper_${paperId.slice(0, 8)}.csv`;
      const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', fileName);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      setSuccessMsg(`Downloaded ${fileName} successfully.`);
    } catch (err: any) {
      setError(err.message || 'Download failed or permission denied');
    } finally {
      setActionLoading(false);
    }
  };

  const handleProposeAnswerKey = async (paperId: string) => {
    setError(null);
    setActionLoading(true);
    try {
      await apiRequest(`/release/papers/${paperId}/answer-key/propose`, { method: 'POST' });
      setSuccessMsg('Answer Key release proposed. A second ADMIN must approve with step-up MFA.');
      await loadData();
    } catch (err: any) {
      setError(err.message || 'Failed to propose Answer Key release');
    } finally {
      setActionLoading(false);
    }
  };

  const handleApproveAnswerKey = async (paperId: string) => {
    setError(null);
    setActionLoading(true);
    try {
      await apiRequest(`/release/papers/${paperId}/answer-key/approve`, {
        method: 'POST',
        body: JSON.stringify({ mfaCode: answerKeyMfaCode }),
      });
      setAnswerKeyMfaCode('');
      setSuccessMsg('Answer Key approved by 2nd Admin and unlocked for download.');
      await loadData();
    } catch (err: any) {
      setError(err.message || 'Failed to approve Answer Key release');
    } finally {
      setActionLoading(false);
    }
  };

  return (
    <div className="space-y-6 w-full text-slate-900">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 bg-white p-6 rounded-2xl border border-slate-200 shadow-xs">
        <div>
          <div className="flex items-center space-x-3">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
              Paper Generation
            </h1>
            <span className="text-xs px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-800 border border-slate-200 font-semibold">
              Dual Control
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1">
            Automated question selection, key ceremony, and scheduled release.
          </p>
        </div>
        <button
          onClick={() => loadData(true)}
          disabled={loading}
          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 transition border border-slate-300"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-red-600' : 'text-slate-600'}`} />
          <span>{loading ? 'Refreshing...' : 'Refresh'}</span>
        </button>
      </div>

      {/* Notifications */}
      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-800 text-sm flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
            <span>{error}</span>
          </div>
          <button onClick={() => setError(null)} className="text-red-500 hover:text-red-700">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {successMsg && (
        <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            <span>{successMsg}</span>
          </div>
          <button onClick={() => setSuccessMsg(null)} className="text-emerald-500 hover:text-emerald-700">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Sub-tab Navigation */}
      <div className="flex gap-2 border-b border-slate-200 overflow-x-auto">
        <button
          onClick={() => setActiveSubTab('overview')}
          className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition whitespace-nowrap ${
            activeSubTab === 'overview'
              ? 'border-red-600 text-slate-900 font-bold'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          Bank Overview
        </button>
        <button
          onClick={() => setActiveSubTab('blueprints')}
          className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition whitespace-nowrap ${
            activeSubTab === 'blueprints'
              ? 'border-red-600 text-slate-900 font-bold'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          Blueprints & Readiness
        </button>
        <button
          onClick={() => setActiveSubTab('requests')}
          className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition whitespace-nowrap ${
            activeSubTab === 'requests'
              ? 'border-red-600 text-slate-900 font-bold'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          Requests
        </button>
        <button
          onClick={() => setActiveSubTab('papers')}
          className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition whitespace-nowrap ${
            activeSubTab === 'papers'
              ? 'border-red-600 text-slate-900 font-bold'
              : 'border-transparent text-slate-500 hover:text-slate-800'
          }`}
        >
          Generated Papers
        </button>
      </div>

      {/* Standard Uniform Loading State (matching AdminPage.tsx exactly) */}
      {loading && !bankOverview ? (
        <LoadingState
          title="Loading Paper Generation Console..."
          description="Fetching institutional question inventory, blueprint constraints, and release lifecycle"
        />
      ) : (
        <>
          {/* TAB 1: Bank Overview */}
          {activeSubTab === 'overview' && (
            <div className="space-y-6">


              {bankOverview && (
                <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                  <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
                    <div className="flex items-center justify-between">
                      <div className="text-[11px] uppercase tracking-wider font-bold text-slate-600">
                        Eligible Questions
                      </div>
                      <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                        Ready
                      </span>
                    </div>
                    <div className="text-3xl font-extrabold text-slate-900 mt-2">
                      {bankOverview.overall.eligibleCount}
                    </div>
                    
                  </div>

                  <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
                    <div className="flex items-center justify-between">
                      <div className="text-[11px] uppercase tracking-wider font-bold text-slate-600">
                        In AI review
                      </div>
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-bold">
                        In Progress
                      </span>
                    </div>
                    <div className="text-3xl font-extrabold text-slate-900 mt-2">
                      {bankOverview.overall.inAiReviewCount ?? 0}
                    </div>
                    
                  </div>

                  <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
                    <div className="flex items-center justify-between">
                      <div className="text-[11px] uppercase tracking-wider font-bold text-slate-600">
                        Returned to examiners
                      </div>
                      {(bankOverview.overall.returnedToExaminerCount ?? 0) > 0 ? (
                        <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 text-[10px] font-bold">
                          Returned
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200 text-[10px] font-semibold">
                          Clean
                        </span>
                      )}
                    </div>
                    <div className="text-3xl font-extrabold text-slate-900 mt-2">
                      {bankOverview.overall.returnedToExaminerCount ?? 0}
                    </div>
                    
                  </div>

                  <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-xs">
                    <div className="flex items-center justify-between">
                      <div className="text-[11px] uppercase tracking-wider font-bold text-slate-600">
                        Not yet submitted
                      </div>
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-bold">
                        Drafts
                      </span>
                    </div>
                    <div className="text-3xl font-extrabold text-slate-900 mt-2">
                      {bankOverview.overall.notYetSubmittedCount ?? 0}
                    </div>
                    
                  </div>
                </div>
              )}


              {/* Breakdown per subject */}
              {bankOverview?.bySubject && (
                <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
                  <div className="px-6 py-4 border-b border-slate-200 font-bold text-slate-900 flex items-center justify-between">
                    <span>Subject Inventory</span>
                    
                  </div>
                  <table className="w-full text-left text-sm">
                    <thead className="bg-slate-50 text-slate-700 text-xs uppercase font-semibold border-b border-slate-200">
                      <tr>
                        <th className="px-6 py-3">Subject</th>
                        <th className="px-6 py-3 text-slate-900 font-bold">Question bank (eligible)</th>
                        <th className="px-6 py-3 text-slate-600">In AI review</th>
                        <th className="px-6 py-3 text-slate-600">Returned to examiners</th>
                        <th className="px-6 py-3 text-slate-600">Not yet submitted</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {Object.entries(bankOverview.bySubject).map(([subId, counts]: [string, any]) => (
                        <tr key={subId} className="hover:bg-slate-50/70 transition">
                          <td className="px-6 py-4 font-semibold text-slate-900">{subId}</td>
                          <td className="px-6 py-4 font-extrabold text-slate-900">
                            <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                              {counts.eligibleCount}
                            </span>
                          </td>
                          <td className="px-6 py-4 font-medium text-slate-700">{counts.inAiReviewCount ?? 0}</td>
                          <td className="px-6 py-4 font-medium text-slate-700">{counts.returnedToExaminerCount ?? 0}</td>
                          <td className="px-6 py-4 font-medium text-slate-700">{counts.notYetSubmittedCount ?? 0}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: Blueprints & Readiness */}
          {activeSubTab === 'blueprints' && (
            <div className="space-y-6">
              {blueprints.length === 0 ? (
                <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center shadow-xs space-y-3">
                  <div className="inline-flex p-3 rounded-full bg-slate-100 text-slate-400 mb-1">
                    <Layers className="w-6 h-6" />
                  </div>
                  <h3 className="text-sm font-bold text-slate-900">No Blueprints Available</h3>
                  <p className="text-xs text-slate-500 max-w-sm mx-auto">
                    No approved exam blueprints found.
                  </p>
                </div>
              ) : (
                <>
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white border border-slate-200 rounded-2xl p-4 shadow-xs">
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="flex items-center gap-2">
                        <label className="text-xs uppercase tracking-wider font-bold text-slate-700">Select Blueprint:</label>
                        <select
                          value={selectedBlueprintId}
                          onChange={(e) => setSelectedBlueprintId(e.target.value)}
                          className="rounded-xl border border-slate-300 px-3.5 py-2 text-sm bg-white font-medium text-slate-900 focus:outline-none focus:border-red-600 focus:ring-1 focus:ring-red-600"
                        >
                          {blueprints.map((bp) => (
                            <option key={bp.id} value={bp.id}>
                              {bp.name} ({bp.versions?.length || 1} versions)
                            </option>
                          ))}
                        </select>
                      </div>

                      <button
                        type="button"
                        onClick={handleOpenCreateModal}
                        className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 shadow-xs transition"
                      >
                        <Plus className="w-4 h-4" />
                        Propose New Blueprint
                      </button>

                      {currentBlueprintVersion && !currentBlueprintVersion.isApproved && (
                        <button
                          type="button"
                          onClick={() => handleApproveBlueprint(currentBlueprint.id, currentBlueprintVersion.versionNo)}
                          disabled={actionLoading}
                          className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 shadow-xs transition"
                        >
                          <Check className="w-4 h-4" />
                          Approve Blueprint (Admin 2)
                        </button>
                      )}
                    </div>

                    {readinessLoading && (
                      <div className="flex items-center gap-2 text-xs font-semibold text-red-600">
                        <Loader2 className="w-4 h-4 animate-spin text-red-600" />
                        Calculating readiness...
                      </div>
                    )}
                  </div>

                  {/* Blueprint Specifications Overview */}
                  {currentBlueprintVersion?.content && (
                    <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-4">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                        <div>
                          <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                            <BookOpen className="w-4 h-4 text-red-600" />
                            Blueprint Rules: Question Count, Types & Difficulty
                          </h4>
                          <p className="text-xs text-slate-500 mt-0.5">
                            These locked parameters determine exactly how questions, difficulty, and question formats are selected.
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={handleOpenEditModal}
                            className="px-3.5 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 shadow-xs transition"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            Edit Blueprint / Change Questions & Types
                          </button>
                          <span className="px-3 py-1 rounded-full bg-slate-100 text-slate-800 text-xs font-bold border border-slate-200">
                            Total: {currentBlueprintVersion.content.totalQuestions} Questions
                          </span>
                          <span className="px-3 py-1 rounded-full bg-slate-100 text-slate-800 text-xs font-bold border border-slate-200">
                            {currentBlueprintVersion.content.totalMarks} Marks
                          </span>
                          <span className="px-3 py-1 rounded-full bg-slate-100 text-slate-800 text-xs font-bold border border-slate-200">
                            Target Difficulty: {currentBlueprintVersion.content.difficulty?.targetMean ?? 50}%
                          </span>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        {currentBlueprintVersion.content.sections?.map((sec: any) => (
                          <div key={sec.code} className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
                            <div className="flex items-center justify-between">
                              <span className="font-bold text-slate-900 text-xs">{sec.name} ({sec.code})</span>
                              <span className="text-xs font-bold px-2 py-0.5 rounded bg-white text-slate-800 border border-slate-200">
                                {sec.count} Questions ({sec.totalMarks} Marks)
                              </span>
                            </div>

                            <div>
                              <span className="text-[10px] text-slate-500 uppercase font-semibold block mb-1">Question Types:</span>
                              <div className="flex flex-wrap gap-1">
                                {sec.allowedQuestionTypes?.map((t: string) => (
                                  <span key={t} className="px-2 py-0.5 rounded text-[10px] font-semibold bg-white text-slate-800 border border-slate-300 shadow-2xs">
                                    {t === 'MCQ_SINGLE' ? 'Single Choice (MCQ)' : t === 'MCQ_MULTI' ? 'Multi Choice (MCQ)' : t === 'INTEGER' ? 'Numerical' : t}
                                  </span>
                                ))}
                              </div>
                            </div>

                            <div>
                              <span className="text-[10px] text-slate-500 uppercase font-semibold block mb-1">Difficulty Bins:</span>
                              <div className="text-[11px] text-slate-600 bg-white p-2 rounded border border-slate-200 space-y-0.5 font-mono">
                                <div>Easy (0-33): {sec.difficultyBins?.EASY?.min ?? 0} to {sec.difficultyBins?.EASY?.max ?? sec.count}</div>
                                <div>Medium (34-66): {sec.difficultyBins?.MEDIUM?.min ?? 0} to {sec.difficultyBins?.MEDIUM?.max ?? sec.count}</div>
                                <div>Hard (67-100): {sec.difficultyBins?.HARD?.min ?? 0} to {sec.difficultyBins?.HARD?.max ?? sec.count}</div>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {readinessLoading && !readinessData && (
                    <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center shadow-xs space-y-3">
                      <div className="inline-flex p-3 rounded-full bg-red-50 text-red-600 mb-1">
                        <Loader2 className="w-6 h-6 animate-spin" />
                      </div>
                      <h3 className="text-sm font-bold text-slate-900">Evaluating Readiness...</h3>
                      <p className="text-xs text-slate-500 max-w-sm mx-auto">
                        Evaluating question bank pool against blueprint quotas.
                      </p>
                    </div>
                  )}

                  {/* Readiness Report Card */}
                  {readinessData && (
                    <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs space-y-6">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
                        <div>
                          <h3 className="text-lg font-bold text-slate-900">{readinessData.blueprintName}</h3>
                          <div className="text-xs text-slate-500 font-mono mt-1">
                            Commitment Hash: {readinessData.versionHash?.slice(0, 24)}...
                          </div>
                        </div>
                        <span
                          className={`px-3 py-1 rounded-full text-xs font-bold border ${
                            readinessData.ready
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                          }`}
                        >
                          {readinessData.ready ? 'POOL READY' : 'POOL DEFICIT'}
                        </span>
                      </div>

                      {/* Sections Breakdown */}
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm">
                          <thead className="bg-slate-50 text-slate-700 text-xs uppercase font-semibold border-b border-slate-200">
                            <tr>
                              <th className="px-4 py-3">Section</th>
                              <th className="px-4 py-3">Required</th>
                              <th className="px-4 py-3">Eligible</th>
                              <th className="px-4 py-3">Multiplier</th>
                              <th className="px-4 py-3">Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {readinessData.sections?.map((sec: any) => (
                              <tr key={sec.code || sec.sectionCode} className="hover:bg-slate-50">
                                <td className="px-4 py-3 font-semibold text-slate-900">
                                  {sec.name || sec.sectionName} ({sec.code || sec.sectionCode})
                                </td>
                                <td className="px-4 py-3 font-medium text-slate-800">{sec.requiredCount}</td>
                                <td className="px-4 py-3 font-bold text-slate-900">{sec.availableCount}</td>
                                <td className="px-4 py-3 font-mono font-bold text-slate-900">{sec.multiplier}x</td>
                                <td className="px-4 py-3">
                                  {sec.multiplier >= 1.5 ? (
                                    <span className="inline-flex items-center gap-1 text-xs font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
                                      <CheckCircle2 className="w-3.5 h-3.5" /> Pass
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 text-xs font-bold text-amber-700 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded">
                                      <AlertTriangle className="w-3.5 h-3.5" /> Multiplier Low
                                    </span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* TAB 3: Generation Requests & Approvals */}
          {activeSubTab === 'requests' && (
            <div className="space-y-6">
              {/* New Generation Request Form */}
              <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs">
                <h3 className="text-base font-bold text-slate-900 mb-4 flex items-center gap-2">
                  <Plus className="w-4 h-4 text-red-600" />
                  Propose Generation Request
                </h3>
                <form onSubmit={handleCreateRequest} className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="block text-xs font-semibold text-slate-700">Blueprint Version</label>
                      <button
                        type="button"
                        onClick={handleOpenCreateModal}
                        className="text-xs text-red-600 hover:text-red-700 font-bold flex items-center gap-1"
                      >
                        <Plus className="w-3.5 h-3.5" /> Propose New Blueprint
                      </button>
                    </div>
                    <select
                      required
                      value={formBlueprintVersionId}
                      onChange={(e) => setFormBlueprintVersionId(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 p-2.5 text-sm text-slate-900 bg-white focus:outline-none focus:border-red-600 focus:ring-1 focus:ring-red-600"
                    >
                      <option value="">Select Blueprint Version</option>
                      {blueprints.flatMap((bp) =>
                        (bp.versions || []).map((v: any) => (
                          <option key={v.id} value={v.id}>
                            {bp.name} (v{v.versionNo}) - {v.isApproved ? 'Approved' : 'Pending'}
                          </option>
                        )),
                      )}
                    </select>
                  </div>



                  {/* Blueprint Locked Specifications Card */}
                  {selectedVersion?.content && (
                    <div className="col-span-1 md:col-span-2 bg-slate-50 border border-slate-200 rounded-xl p-4 text-xs space-y-3">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-200 pb-2">
                        <span className="font-bold text-slate-800 flex items-center gap-1.5">
                          <BookOpen className="w-4 h-4 text-red-600" />
                          Blueprint Locked Specifications ({selectedVersion.blueprintName} v{selectedVersion.versionNo})
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={handleOpenEditModal}
                            className="px-3 py-1 bg-red-600 hover:bg-red-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-xs"
                          >
                            <Edit3 className="w-3.5 h-3.5" /> Edit Blueprint / Change Questions & Types
                          </button>
                          <button
                            type="button"
                            onClick={() => setActiveSubTab('blueprints')}
                            className="text-xs text-slate-600 hover:text-slate-800 font-semibold underline text-left sm:text-right"
                          >
                            View in Blueprints & Readiness &rarr;
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                          <span className="text-slate-500 block text-[11px]">Total Questions</span>
                          <span className="font-bold text-slate-900 text-sm">{selectedVersion.content.totalQuestions} Questions</span>
                          <span className="text-[10px] text-slate-500 block mt-0.5 font-medium">
                            {selectedVersion.content.sections?.map((s: any) => `${s.code}: ${s.count}`).join(' | ')}
                          </span>
                        </div>

                        <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                          <span className="text-slate-500 block text-[11px]">Question Types</span>
                          <div className="flex flex-wrap gap-1 mt-1">
                            {Array.from(new Set(selectedVersion.content.sections?.flatMap((s: any) => s.allowedQuestionTypes || []))).map((t: any) => (
                              <span key={t} className="px-1.5 py-0.5 rounded bg-white text-slate-800 font-semibold text-[10px] border border-slate-300 shadow-2xs">
                                {t === 'MCQ_SINGLE' ? 'Theoretical (Single)' : t === 'MCQ_MULTI' ? 'Multi Choice' : t === 'INTEGER' ? 'Numerical' : t}
                              </span>
                            ))}
                          </div>
                        </div>

                        <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                          <span className="text-slate-500 block text-[11px]">Difficulty Profile</span>
                          <span className="font-bold text-slate-900 text-sm">Target Mean: {selectedVersion.content.difficulty?.targetMean ?? 50}%</span>
                          <span className="text-[10px] text-slate-500 block mt-0.5">
                            Tolerance: ±{selectedVersion.content.difficulty?.meanTolerance ?? 25}%
                          </span>
                        </div>

                        <div className="bg-white p-2.5 rounded-lg border border-slate-200">
                          <span className="text-slate-500 block text-[11px]">Marks & Duration</span>
                          <span className="font-bold text-slate-900 text-sm">{selectedVersion.content.totalMarks} Marks</span>
                          <span className="text-[10px] text-slate-500 block mt-0.5">
                            {Math.round((selectedVersion.content.durationSeconds || 10800) / 60)} Mins
                          </span>
                        </div>
                      </div>

                      <div className="text-[11px] text-slate-600 bg-amber-50/70 border border-amber-200/60 rounded-lg p-2.5 flex items-start gap-2">
                        <span className="font-bold text-amber-800">Rule:</span>
                        <span className="text-amber-900">
                          Question count, difficulty levels, and question types (numerical vs. theoretical) are strictly locked into the approved Blueprint to ensure institutional security and prevent arbitrary changes during generation.
                        </span>
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Sets Count (1 to 4)</label>
                    <input
                      type="number"
                      min="1"
                      max="4"
                      required
                      value={formSetsCount}
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        setFormSetsCount(n);
                        if (n === 1) setFormVariantMode('NONE');
                        else if (formVariantMode === 'NONE') setFormVariantMode('ORDER_SHUFFLE');
                      }}
                      className="w-full rounded-xl border border-slate-300 p-2.5 text-sm text-slate-900 focus:outline-none focus:border-red-600 focus:ring-1 focus:ring-red-600"
                    />
                  </div>

                  {formSetsCount > 1 && (
                    <div className="md:col-span-2 space-y-3 rounded-xl border border-slate-200 p-4 bg-slate-50/60">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-800 uppercase tracking-wide">Set Variants</span>
                        <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={formBaseAsSetA}
                            onChange={(e) => setFormBaseAsSetA(e.target.checked)}
                            className="rounded border-slate-300"
                          />
                          Use base paper as Set A
                        </label>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                        <button
                          type="button"
                          onClick={() => setFormVariantMode('ORDER_SHUFFLE')}
                          className={`text-left p-3 rounded-xl border transition ${
                            formVariantMode === 'ORDER_SHUFFLE'
                              ? 'border-red-600 bg-white ring-1 ring-red-600'
                              : 'border-slate-200 bg-white hover:border-slate-300'
                          }`}
                        >
                          <div className="text-xs font-bold text-slate-900">Option 1: Order Shuffle</div>
                          <p className="text-[11px] text-slate-600 mt-1">
                            Same questions and same option order; only the question order differs per set.
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={() => setFormVariantMode('ORDER_AND_OPTION_SHUFFLE')}
                          className={`text-left p-3 rounded-xl border transition ${
                            formVariantMode === 'ORDER_AND_OPTION_SHUFFLE'
                              ? 'border-red-600 bg-white ring-1 ring-red-600'
                              : 'border-slate-200 bg-white hover:border-slate-300'
                          }`}
                        >
                          <div className="text-xs font-bold text-slate-900">Option 2: Order &amp; Option Shuffle</div>
                          <p className="text-[11px] text-slate-600 mt-1">
                            Same questions; the question order AND the option order differ per set.
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={() => setFormVariantMode('AI_VARIANTS')}
                          className={`text-left p-3 rounded-xl border transition ${
                            formVariantMode === 'AI_VARIANTS'
                              ? 'border-red-600 bg-white ring-1 ring-red-600'
                              : 'border-slate-200 bg-white hover:border-slate-300'
                          }`}
                        >
                          <div className="text-xs font-bold text-slate-900">Option 3: AI Variants (Local)</div>
                          <p className="text-[11px] text-slate-600 mt-1">
                            Local AI creates verified similar versions of each question (changed values or options); takes longer.
                          </p>
                        </button>
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Export Profile</label>
                    <select
                      value={formProfile}
                      onChange={(e) => setFormProfile(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 p-2.5 text-sm text-slate-900 bg-white focus:outline-none focus:border-red-600 focus:ring-1 focus:ring-red-600"
                    >
                      <option value="OFFLINE_QUESTION_PAPER">Offline Pen & Paper (Question Paper)</option>
                      <option value="ONLINE_QUESTION_IMPORT">Online CBT (Question Import)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Generate Window Start</label>
                    <input
                      type="datetime-local"
                      required
                      value={formGnb}
                      onChange={(e) => setFormGnb(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 p-2.5 text-sm text-slate-900 focus:outline-none focus:border-red-600 focus:ring-1 focus:ring-red-600"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Generate Window End</label>
                    <input
                      type="datetime-local"
                      required
                      value={formGna}
                      onChange={(e) => setFormGna(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 p-2.5 text-sm text-slate-900 focus:outline-none focus:border-red-600 focus:ring-1 focus:ring-red-600"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Paper Release Time</label>
                    <input
                      type="datetime-local"
                      required
                      value={formRnb}
                      onChange={(e) => setFormRnb(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 p-2.5 text-sm text-slate-900 focus:outline-none focus:border-red-600 focus:ring-1 focus:ring-red-600"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Answer Key Release</label>
                    <input
                      type="datetime-local"
                      required
                      value={formAnb}
                      onChange={(e) => setFormAnb(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 p-2.5 text-sm text-slate-900 focus:outline-none focus:border-red-600 focus:ring-1 focus:ring-red-600"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Retention Window (Minutes)</label>
                    <input
                      type="number"
                      min="60"
                      max="1440"
                      required
                      value={formRetention}
                      onChange={(e) => setFormRetention(Number(e.target.value))}
                      className="w-full rounded-xl border border-slate-300 p-2.5 text-sm text-slate-900 focus:outline-none focus:border-red-600 focus:ring-1 focus:ring-red-600"
                    />
                  </div>

                  <div className="md:col-span-2 pt-2">
                    <button
                      type="submit"
                      disabled={actionLoading}
                      className="w-full bg-red-600 hover:bg-red-700 text-white font-semibold py-2.5 rounded-xl text-sm transition shadow-xs flex items-center justify-center gap-2"
                    >
                      {actionLoading && <Loader2 className="w-4 h-4 animate-spin text-white" />}
                      Submit Request
                    </button>
                  </div>
                </form>
              </div>

              {/* Existing Requests List */}
              <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
                <div className="px-6 py-4 border-b border-slate-200 font-bold text-slate-900 flex items-center justify-between">
                  <span>Generation Requests</span>
                  
                </div>
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50 text-slate-700 text-xs uppercase font-semibold border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-3">Request ID</th>
                      <th className="px-4 py-3">Proposer</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Sets</th>
                      <th className="px-4 py-3">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {requests.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="px-4 py-8 text-center text-xs text-slate-500">
                          No active generation requests.
                        </td>
                      </tr>
                    ) : (
                      requests.map((r) => (
                        <tr key={r.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3 font-mono text-xs text-slate-900 font-medium">{r.id.slice(0, 12)}...</td>
                          <td className="px-4 py-3 text-xs text-slate-700">{r.proposer?.email || r.proposerId}</td>
                          <td className="px-4 py-3">
                            <span
                              className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                                r.status === 'APPROVED'
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  : r.status === 'REJECTED'
                                  ? 'bg-red-50 text-red-800 border-red-200'
                                  : 'bg-amber-50 text-amber-800 border-amber-200'
                              }`}
                            >
                              {r.status}
                            </span>
                          </td>
                          <td className="px-4 py-3 font-semibold text-slate-900">
                            {r.setsCount}{' '}
                            <span className="text-[10px] font-normal text-slate-500">
                              ({r.variantMode || 'NONE'}{r.baseAsSetA === false ? ', no base Set A' : ''})
                            </span>
                          </td>
                          <td className="px-4 py-3 flex items-center gap-2">
                            {r.status === 'REQUESTED' && r.proposerId !== user?.id && (
                              <button
                                onClick={() => setApproveRequestId(r.id)}
                                className="px-3.5 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs font-semibold rounded-xl transition shadow-xs flex items-center gap-1"
                              >
                                <KeyRound className="w-3 h-3" /> Review & Approve
                              </button>
                            )}
                            {r.status === 'APPROVED' && (
                              <button
                                onClick={() => handleGenerateNow(r.id)}
                                disabled={actionLoading}
                                className="px-3.5 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold rounded-xl transition shadow-xs flex items-center gap-1.5"
                              >
                                {actionLoading ? (
                                  <Loader2 className="w-3 h-3 animate-spin text-white" />
                                ) : (
                                  <Play className="w-3 h-3" />
                                )}
                                Generate Now
                              </button>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              {/* Second Admin Step-Up Approval Modal */}
              {approveRequestId && (
                <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
                  <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl space-y-4 border border-slate-200">
                    <h3 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                      <KeyRound className="w-5 h-5 text-red-600" />
                      Approve Generation Request
                    </h3>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      Dual-control authorization required to schedule generation.
                    </p>
                    {(() => {
                      const targetReq = requests.find((r) => r.id === approveRequestId);
                      if (!targetReq) return null;
                      return (
                        <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs text-slate-700 space-y-1">
                          <div><strong>Sets:</strong> {targetReq.setsCount}</div>
                          <div><strong>Variant Mode:</strong> {targetReq.variantMode || 'NONE'}</div>
                          <div><strong>Base as Set A:</strong> {targetReq.baseAsSetA === false ? 'No' : 'Yes'}</div>
                          {targetReq.estimatedSeconds != null && (
                            <div><strong>Estimated Time:</strong> {targetReq.estimatedSeconds}s</div>
                          )}
                        </div>
                      );
                    })()}

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Step-Up MFA TOTP Token
                      </label>
                      <input
                        type="text"
                        required
                        value={mfaCode}
                        onChange={(e) => setMfaCode(e.target.value)}
                        placeholder="6-digit TOTP code"
                        className="w-full rounded-xl border border-slate-300 p-2.5 text-sm font-mono text-center tracking-widest text-slate-900 focus:outline-none focus:border-red-600 focus:ring-1 focus:ring-red-600"
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Approval / Rejection Reason
                      </label>
                      <input
                        type="text"
                        value={decisionReason}
                        onChange={(e) => setDecisionReason(e.target.value)}
                        placeholder="Audit reason (mandatory on reject)"
                        className="w-full rounded-xl border border-slate-300 p-2.5 text-sm text-slate-900 focus:outline-none focus:border-red-600 focus:ring-1 focus:ring-red-600"
                      />
                    </div>

                    <div className="flex gap-2 pt-2">
                      <button
                        onClick={() => handleApproveRequest('APPROVE')}
                        disabled={actionLoading}
                        className="flex-1 bg-red-600 hover:bg-red-700 text-white text-sm font-semibold py-2.5 rounded-xl transition shadow-xs flex items-center justify-center gap-1.5"
                      >
                        {actionLoading ? <Loader2 className="w-4 h-4 animate-spin text-white" /> : <Check className="w-4 h-4" />}
                        Authorize & Sign
                      </button>
                      <button
                        onClick={() => handleApproveRequest('REJECT')}
                        disabled={actionLoading}
                        className="px-4 bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold py-2.5 rounded-xl transition"
                      >
                        Reject
                      </button>
                      <button
                        onClick={() => setApproveRequestId(null)}
                        className="px-3 bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-semibold py-2.5 rounded-xl transition"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                </div>
              )}

            </div>
          )}

          {/* TAB 4: Paper Lifecycle & Delivery */}
          {activeSubTab === 'papers' && (
            <div className="space-y-6">
              <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-xs">
                <div className="px-6 py-4 border-b border-slate-200 font-bold text-slate-900 flex items-center justify-between">
                  <span>Generated Papers</span>
                  
                </div>

                {papers.length === 0 ? (
                  <div className="p-12 text-center space-y-3">
                    <div className="inline-flex p-3 rounded-full bg-slate-100 text-slate-400 mb-1">
                      <FileText className="w-6 h-6" />
                    </div>
                    <h4 className="text-sm font-bold text-slate-900">No Papers Generated</h4>
                    <p className="text-xs text-slate-500 max-w-sm mx-auto">
                      Approved exam papers will appear here once generated.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {papers.map((p) => (
                      <div key={p.id} className="p-6 space-y-4">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                          <div>
                            <div className="flex items-center gap-2">
                              <h4 className="text-base font-bold text-slate-900 font-mono">Paper {p.id.slice(0, 16)}</h4>
                              <span
                                className={`px-2.5 py-0.5 rounded-full text-xs font-bold border ${
                                  p.status === 'RELEASED' || p.status === 'ANSWER_KEY_RELEASED'
                                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                    : p.status === 'SEALED' || p.status === 'HOLD'
                                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                                    : p.status.startsWith('FAILED')
                                    ? 'bg-red-50 text-red-800 border-red-200'
                                    : 'bg-slate-100 text-slate-800 border-slate-200'
                                }`}
                              >
                                {p.status === 'GENERATING' && p.generationPhase
                                  ? `${p.status} · ${p.generationPhase}`
                                  : p.status}
                              </span>
                            </div>
                            <div className="text-xs text-slate-500 font-mono mt-1">
                              Paper Hash: {p.paperHash?.slice(0, 24)}...
                            </div>
                          </div>

                          <div className="flex items-center gap-2">
                            {p.status !== 'CANCELLED' && (
                              <button
                                onClick={() => handleCancelPaper(p.id)}
                                disabled={actionLoading}
                                className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold rounded-xl flex items-center gap-1 border border-slate-300 transition"
                              >
                                Cancel Paper
                              </button>
                            )}
                            {(p.status === 'RELEASED' || p.status === 'ANSWER_KEY_RELEASED') && (
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  onClick={() => handleDownloadPaper(p.id, 'ALL', 'PAPER_CSV')}
                                  disabled={actionLoading}
                                  className="px-3.5 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 shadow-xs transition"
                                >
                                  {actionLoading ? <Loader2 className="w-3.5 h-3.5 animate-spin text-white" /> : <Download className="w-4 h-4" />}
                                  Download All Sets CSV
                                </button>
                                {(p.publicManifest?.files || [])
                                  .filter((f: any) => f.name?.includes('_set_'))
                                  .map((f: any) => {
                                    const setLabel = f.name.match(/_set_([A-D])\.csv$/)?.[1] || 'Set';
                                    return (
                                      <button
                                        key={f.name}
                                        onClick={() => handleDownloadPaper(p.id, f.name, 'PAPER_CSV')}
                                        disabled={actionLoading}
                                        className="px-3 py-2 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 text-xs font-semibold rounded-xl flex items-center gap-1 transition"
                                      >
                                        <Download className="w-3.5 h-3.5 text-red-600" />
                                        Set {setLabel}
                                      </button>
                                    );
                                  })}

                                {/* 2-Admin Gated Answer Key */}
                                {p.status === 'ANSWER_KEY_RELEASED' ? (
                                  <button
                                    onClick={() => handleDownloadPaper(p.id, undefined, 'ANSWER_KEY_CSV')}
                                    disabled={actionLoading}
                                    className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl flex items-center gap-1.5 shadow-xs transition"
                                  >
                                    <KeyRound className="w-3.5 h-3.5" />
                                    Download Answer Key CSV
                                  </button>
                                ) : p.publicManifest?.answerKeyRelease?.status === 'PENDING_2ND_ADMIN' ? (
                                  p.publicManifest.answerKeyRelease.proposedById === user?.id ? (
                                    <span className="px-3 py-2 bg-amber-50 border border-amber-200 text-amber-800 text-xs font-semibold rounded-xl">
                                      Answer Key: Awaiting 2nd Admin
                                    </span>
                                  ) : (
                                    <div className="flex items-center gap-1.5">
                                      <input
                                        type="text"
                                        maxLength={6}
                                        placeholder="6-digit TOTP"
                                        value={answerKeyMfaCode}
                                        onChange={(e) => setAnswerKeyMfaCode(e.target.value)}
                                        className="w-24 px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 bg-white"
                                      />
                                      <button
                                        onClick={() => handleApproveAnswerKey(p.id)}
                                        disabled={actionLoading || answerKeyMfaCode.length !== 6}
                                        className="px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl disabled:opacity-50"
                                      >
                                        Approve Answer Key
                                      </button>
                                    </div>
                                  )
                                ) : (
                                  <button
                                    onClick={() => handleProposeAnswerKey(p.id)}
                                    disabled={actionLoading}
                                    className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 text-xs font-semibold rounded-xl flex items-center gap-1"
                                  >
                                    <KeyRound className="w-3.5 h-3.5 text-red-600" />
                                    Propose Answer Key (2-Admin)
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Public Validation Summary */}
                        {p.validationSummary && (
                          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 bg-slate-50 p-4 rounded-xl text-xs border border-slate-200">
                            <div>
                              <span className="text-slate-500">Total Questions:</span>{' '}
                              <strong className="text-slate-900 font-bold">{p.validationSummary.totalQuestions}</strong>
                            </div>
                            <div>
                              <span className="text-slate-500">Total Marks:</span>{' '}
                              <strong className="text-slate-900 font-bold">{p.validationSummary.totalMarks}</strong>
                            </div>
                            <div>
                              <span className="text-slate-500">Mean Difficulty:</span>{' '}
                              <strong className="text-slate-900 font-bold">
                                {p.validationSummary.meanDifficulty} / 100
                              </strong>
                            </div>
                            <div>
                              <span className="text-slate-500">Duration Est.:</span>{' '}
                              <strong className="text-slate-900 font-bold">
                                {Math.round(p.validationSummary.totalTimeSeconds / 60)} mins
                              </strong>
                            </div>
                          </div>
                        )}

                        {/* Share Progress */}
                        <div className="flex items-center gap-2 text-xs text-slate-600">
                          <KeyRound className="w-4 h-4 text-amber-600" />
                          <span>Threshold Share Status:</span>
                          <span className="font-semibold text-slate-900">
                            {p.status === 'RELEASED' || p.status === 'ANSWER_KEY_RELEASED'
                              ? 'Released & Ready for Download'
                              : 'Generating / Processing'}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}

              {/* Create / Customize Blueprint Modal */}
              {isCreateBpModalOpen && (
                <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs z-50 flex items-center justify-center p-4">
                  <div className="bg-white rounded-2xl max-w-xl w-full p-6 shadow-xl border border-slate-200 space-y-4 max-h-[90vh] overflow-y-auto">
                    <div className="flex items-center justify-between border-b border-slate-100 pb-3">
                      <div className="flex items-center gap-2">
                        <BookOpen className="w-5 h-5 text-red-600" />
                        <h3 className="text-base font-bold text-slate-900">Customise Exam Blueprint</h3>
                      </div>
                      <button
                        onClick={() => setIsCreateBpModalOpen(false)}
                        className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
                      >
                        <X className="w-5 h-5" />
                      </button>
                    </div>

                    <form onSubmit={handleProposeCustomBlueprint} className="space-y-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">Blueprint Name *</label>
                        <input
                          type="text"
                          required
                          value={newBpName}
                          onChange={(e) => setNewBpName(e.target.value)}
                          className="w-full rounded-xl border border-slate-300 p-2.5 text-sm text-slate-900 focus:outline-none focus:border-red-600 focus:ring-1 focus:ring-red-600"
                        />
                      </div>

                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Target Mean Difficulty ({newBpDifficulty}%)
                        </label>
                        <div className="flex items-center gap-3">
                          <input
                            type="range"
                            min="20"
                            max="80"
                            value={newBpDifficulty}
                            onChange={(e) => setNewBpDifficulty(Number(e.target.value))}
                            className="w-full accent-red-600"
                          />
                          <span className="text-xs font-mono font-bold w-12 text-center text-slate-800">{newBpDifficulty}%</span>
                        </div>
                      </div>

                      {/* Subject Quotas and Types */}
                      <div className="space-y-3 pt-1">
                        <h4 className="text-xs font-bold text-slate-800 uppercase tracking-wider">Subjects & Question Types:</h4>

                        {/* Physics */}
                        <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5">
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-slate-900 text-xs">Physics (PHY)</span>
                            <div className="flex items-center gap-2">
                              <label className="text-xs text-slate-500">Count:</label>
                              <input
                                type="number"
                                min="1"
                                max="90"
                                value={phyCount}
                                onChange={(e) => setPhyCount(Number(e.target.value))}
                                className="w-16 rounded-lg border border-slate-300 p-1 text-xs text-center font-bold"
                              />
                            </div>
                          </div>
                          <div className="flex flex-wrap gap-3 text-xs">
                            <label className="flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={phyTypes.includes('MCQ_SINGLE')}
                                onChange={(e) => {
                                  if (e.target.checked) setPhyTypes([...phyTypes, 'MCQ_SINGLE']);
                                  else if (phyTypes.length > 1) setPhyTypes(phyTypes.filter((t) => t !== 'MCQ_SINGLE'));
                                }}
                                className="rounded text-red-600"
                              />
                              <span>Theoretical (Single MCQ)</span>
                            </label>
                            <label className="flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={phyTypes.includes('INTEGER')}
                                onChange={(e) => {
                                  if (e.target.checked) setPhyTypes([...phyTypes, 'INTEGER']);
                                  else if (phyTypes.length > 1) setPhyTypes(phyTypes.filter((t) => t !== 'INTEGER'));
                                }}
                                className="rounded text-red-600"
                              />
                              <span>Numerical (Integer)</span>
                            </label>
                          </div>
                        </div>

                        {/* Chemistry */}
                        <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5">
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-slate-900 text-xs">Chemistry (CHE)</span>
                            <div className="flex items-center gap-2">
                              <label className="text-xs text-slate-500">Count:</label>
                              <input
                                type="number"
                                min="1"
                                max="90"
                                value={cheCount}
                                onChange={(e) => setCheCount(Number(e.target.value))}
                                className="w-16 rounded-lg border border-slate-300 p-1 text-xs text-center font-bold"
                              />
                            </div>
                          </div>
                          <div className="flex flex-wrap gap-3 text-xs">
                            <label className="flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={cheTypes.includes('MCQ_SINGLE')}
                                onChange={(e) => {
                                  if (e.target.checked) setCheTypes([...cheTypes, 'MCQ_SINGLE']);
                                  else if (cheTypes.length > 1) setCheTypes(cheTypes.filter((t) => t !== 'MCQ_SINGLE'));
                                }}
                                className="rounded text-red-600"
                              />
                              <span>Theoretical (Single MCQ)</span>
                            </label>
                            <label className="flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={cheTypes.includes('INTEGER')}
                                onChange={(e) => {
                                  if (e.target.checked) setCheTypes([...cheTypes, 'INTEGER']);
                                  else if (cheTypes.length > 1) setCheTypes(cheTypes.filter((t) => t !== 'INTEGER'));
                                }}
                                className="rounded text-red-600"
                              />
                              <span>Numerical (Integer)</span>
                            </label>
                          </div>
                        </div>

                        {/* Botany */}
                        <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5">
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-slate-900 text-xs">Botany (BOT)</span>
                            <div className="flex items-center gap-2">
                              <label className="text-xs text-slate-500">Count:</label>
                              <input
                                type="number"
                                min="1"
                                max="90"
                                value={botCount}
                                onChange={(e) => setBotCount(Number(e.target.value))}
                                className="w-16 rounded-lg border border-slate-300 p-1 text-xs text-center font-bold"
                              />
                            </div>
                          </div>
                          <div className="flex flex-wrap gap-3 text-xs">
                            <label className="flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={botTypes.includes('MCQ_SINGLE')}
                                onChange={(e) => {
                                  if (e.target.checked) setBotTypes([...botTypes, 'MCQ_SINGLE']);
                                  else if (botTypes.length > 1) setBotTypes(botTypes.filter((t) => t !== 'MCQ_SINGLE'));
                                }}
                                className="rounded text-red-600"
                              />
                              <span>Theoretical (Single MCQ)</span>
                            </label>
                            <label className="flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={botTypes.includes('INTEGER')}
                                onChange={(e) => {
                                  if (e.target.checked) setBotTypes([...botTypes, 'INTEGER']);
                                  else if (botTypes.length > 1) setBotTypes(botTypes.filter((t) => t !== 'INTEGER'));
                                }}
                                className="rounded text-red-600"
                              />
                              <span>Numerical (Integer)</span>
                            </label>
                          </div>
                        </div>

                        {/* Zoology */}
                        <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5">
                          <div className="flex items-center justify-between">
                            <span className="font-bold text-slate-900 text-xs">Zoology (ZOO)</span>
                            <div className="flex items-center gap-2">
                              <label className="text-xs text-slate-500">Count:</label>
                              <input
                                type="number"
                                min="1"
                                max="90"
                                value={zooCount}
                                onChange={(e) => setZooCount(Number(e.target.value))}
                                className="w-16 rounded-lg border border-slate-300 p-1 text-xs text-center font-bold"
                              />
                            </div>
                          </div>
                          <div className="flex flex-wrap gap-3 text-xs">
                            <label className="flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={zooTypes.includes('MCQ_SINGLE')}
                                onChange={(e) => {
                                  if (e.target.checked) setZooTypes([...zooTypes, 'MCQ_SINGLE']);
                                  else if (zooTypes.length > 1) setZooTypes(zooTypes.filter((t) => t !== 'MCQ_SINGLE'));
                                }}
                                className="rounded text-red-600"
                              />
                              <span>Theoretical (Single MCQ)</span>
                            </label>
                            <label className="flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={zooTypes.includes('INTEGER')}
                                onChange={(e) => {
                                  if (e.target.checked) setZooTypes([...zooTypes, 'INTEGER']);
                                  else if (zooTypes.length > 1) setZooTypes(zooTypes.filter((t) => t !== 'INTEGER'));
                                }}
                                className="rounded text-red-600"
                              />
                              <span>Numerical (Integer)</span>
                            </label>
                          </div>
                        </div>
                      </div>

                      <div className="p-3 bg-slate-100 rounded-xl flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-700">Calculated Totals:</span>
                        <span className="font-bold text-slate-900">
                          {phyCount + cheCount + botCount + zooCount} Questions | {(phyCount + cheCount + botCount + zooCount) * 4} Marks
                        </span>
                      </div>

                      <div className="flex gap-2 pt-2">
                        <button
                          type="submit"
                          disabled={actionLoading}
                          className="flex-1 bg-red-600 hover:bg-red-700 text-white text-xs font-bold py-2.5 rounded-xl transition shadow-xs flex items-center justify-center gap-1.5"
                        >
                          {actionLoading ? <Loader2 className="w-4 h-4 animate-spin text-white" /> : <Plus className="w-4 h-4" />}
                          Submit Blueprint Proposal
                        </button>
                        <button
                          type="button"
                          onClick={() => setIsCreateBpModalOpen(false)}
                          className="px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-semibold py-2.5 rounded-xl transition"
                        >
                          Cancel
                        </button>
                      </div>
                    </form>
                  </div>
                </div>
              )}

    </div>
  );
};
