import React, { useEffect, useState } from 'react';
import { apiRequest } from '../lib/api-client';
import { LoadingState } from '../components/LoadingState';
import { Activity, AlertTriangle, RefreshCw } from '../lib/icons';

export const AdminAiPage: React.FC = () => {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [health, setHealth] = useState<any>(null);
  const [exams, setExams] = useState<any[]>([]);
  const [calibrations, setCalibrations] = useState<any[]>([]);
  const [submittedQuestions, setSubmittedQuestions] = useState<any[]>([]);
  const [selectedExamId, setSelectedExamId] = useState('');
  const [importJson, setImportJson] = useState('');

  // Kill switch
  const [killReason, setKillReason] = useState('');
  const [killTotp, setKillTotp] = useState('');

  const loadAll = async () => {
    setLoading(true);
    setError(null);
    try {
      const [h, ex, cal, subQ] = await Promise.all([
        apiRequest<any>('/ai/health').catch(() => ({ data: null })),
        apiRequest<any>('/syllabus/exams').catch(() => ({ data: [] })),
        apiRequest<any>('/ai/calibration').catch(() => ({ data: [] })),
        apiRequest<any>('/ai/submitted-questions?limit=50').catch(() => ({ data: [] })),
      ]);
      setHealth(h.data);
      const examList = ex.data || ex || [];
      setExams(examList);
      if (examList.length > 0 && !selectedExamId) {
        setSelectedExamId(examList[0].id);
      }
      setCalibrations(cal.data || []);
      setSubmittedQuestions(subQ.data || []);
    } catch (err: any) {
      setError(err.message || 'Failed to load AI governance status');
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

  const handleKillSwitch = async (active: boolean) => {
    setError(null);
    setSuccessMsg(null);
    try {
      await apiRequest('/ai/kill-switch', {
        method: 'POST',
        body: JSON.stringify({
          examId: null,
          active,
          reason: killReason || (active ? 'Emergency intake halt' : 'Resuming intake'),
          totpToken: killTotp,
        }),
      });
      setKillTotp('');
      setKillReason('');
      setSuccessMsg(`AI Kill Switch ${active ? 'ACTIVATED' : 'DEACTIVATED'}.`);
      await loadAll();
    } catch (err: any) {
      setError(err.message || 'Failed to toggle kill switch');
    }
  };

  const handleImportCalibration = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);
    try {
      const parsed = JSON.parse(importJson);
      await apiRequest('/ai/calibration/import', {
        method: 'POST',
        body: JSON.stringify({
          examId: selectedExamId,
          modelId: parsed.modelId,
          modelDigest: parsed.modelDigest,
          promptTemplateVersion: parsed.promptTemplateVersion || 'v1.0.0',
          measuredWrongKeyDetectionRate: parsed.measuredWrongKeyDetectionRate,
          measuredFalseRejectRate: parsed.measuredFalseRejectRate,
          reportMarkdown: parsed.reportMarkdown || '# Imported Calibration Report',
          reportJson: parsed,
          isDemo: Boolean(parsed.isSyntheticDemo ?? parsed.isDemo),
        }),
      });
      setImportJson('');
      setSuccessMsg('Calibration report imported. Second admin approval required to open gate.');
      await loadAll();
    } catch (err: any) {
      setError(err.message || 'Invalid JSON or calibration import failed');
    }
  };

  const handleApproveCalibration = async (id: string, decision: 'APPROVE' | 'REJECT') => {
    setError(null);
    setSuccessMsg(null);
    try {
      await apiRequest(`/ai/calibration/${id}/approve`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      setSuccessMsg(`Calibration report ${decision === 'APPROVE' ? 'approved — gate updated' : 'rejected'}.`);
      await loadAll();
    } catch (err: any) {
      setError(err.message || 'Calibration approval failed');
    }
  };

  if (loading) return <LoadingState title="Loading AI gateway & calibration status..." />;

  const localModel = health?.localOllama;
  const pendingInQueue = submittedQuestions.filter((q: any) =>
    ['SUBMITTED', 'SCREENING', 'AI_REVIEW'].includes(q.status),
  );
  const oldestPendingAgeMin = pendingInQueue.length > 0
    ? Math.max(
        0,
        Math.round(
          (Date.now() - Math.min(...pendingInQueue.map((q: any) => new Date(q.createdAt).getTime()))) / 60000,
        ),
      )
    : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 bg-white p-6 rounded-2xl border border-slate-200 shadow-xs">
        <div>
          <h1 className="text-xl font-bold text-slate-900">AI Intake &amp; Calibration Settings</h1>
          <p className="text-xs text-slate-600 mt-1">
            Local-only AI intake status, calibration gate, queue health, and emergency kill switch.
          </p>
        </div>
        <button
          type="button"
          onClick={loadAll}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white hover:bg-slate-50"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800" role="alert">
          {error}
        </div>
      )}
      {successMsg && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
          {successMsg}
        </div>
      )}

      {/* Model Status + Queue + Kill Switch */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5 text-xs">
          <div className="font-bold text-slate-900 flex items-center gap-1.5">
            <Activity className="w-4 h-4 text-red-600" />
            <span>Pinned Model &amp; Gateway</span>
          </div>
          <div>Gateway: <span className="font-mono font-semibold">{health?.gateway?.ok ? 'ONLINE' : 'OFFLINE / MOCK'}</span></div>
          <div>Model ID: <span className="font-mono">{localModel?.modelId || 'mock-deterministic-v1'}</span></div>
          <div>Digest / Version: <span className="font-mono">{localModel?.modelVersion || '2026-12-01'}</span></div>
          <div>Prompt Template: <span className="font-mono">v1.0.0</span></div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-1.5 text-xs">
          <div className="font-bold text-slate-900">AI Intake Queue</div>
          <div className="text-2xl font-extrabold text-slate-900">{pendingInQueue.length}</div>
          <div className="text-slate-600">
            Versions in SUBMITTED / SCREENING / AI_REVIEW
          </div>
          <div className="text-slate-600">
            Oldest item age: <span className="font-mono font-semibold">{oldestPendingAgeMin} min</span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2 text-xs">
          <div className="font-bold text-slate-900 flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-amber-600" />
            <span>Kill Switch: {globalKillActive ? 'ACTIVE (HELD)' : 'INACTIVE'}</span>
          </div>
          <input
            type="text"
            placeholder="Reason (min 5 chars)"
            value={killReason}
            onChange={(e) => setKillReason(e.target.value)}
            className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg"
          />
          <div className="flex gap-2">
            <input
              type="text"
              placeholder="6-digit TOTP"
              value={killTotp}
              onChange={(e) => setKillTotp(e.target.value)}
              className="flex-1 px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono"
            />
            <button
              type="button"
              onClick={() => handleKillSwitch(!globalKillActive)}
              className={`px-3 py-1.5 rounded-lg font-semibold text-white ${
                globalKillActive ? 'bg-emerald-700 hover:bg-emerald-800' : 'bg-red-700 hover:bg-red-800'
              }`}
            >
              {globalKillActive ? 'Resume AI' : 'Hold All AI'}
            </button>
          </div>
        </div>
      </div>

      {/* Calibration Gate per Exam */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 text-xs">
        <h2 className="text-sm font-bold text-slate-900">Calibration Gate &amp; Reports (Two-Admin Approval)</h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {exams.map((ex: any) => (
            <div key={ex.id} className="p-3 rounded-lg border border-slate-200 bg-slate-50 flex items-center justify-between">
              <div>
                <div className="font-semibold text-slate-900">{ex.name}</div>
                <div className="text-slate-500 font-mono text-[11px]">{ex.id}</div>
              </div>
              <span
                className={`px-2.5 py-1 rounded-full font-bold text-[11px] ${
                  ex.aiIntakeStatus === 'OPEN'
                    ? 'bg-emerald-100 text-emerald-800'
                    : ex.aiIntakeStatus === 'CLOSED'
                    ? 'bg-red-100 text-red-800'
                    : 'bg-amber-100 text-amber-800'
                }`}
              >
                {ex.aiIntakeStatus || 'NOT_CALIBRATED'}
              </span>
            </div>
          ))}
        </div>

        <form onSubmit={handleImportCalibration} className="space-y-3 pt-2 border-t border-slate-200">
          <div className="flex flex-wrap gap-3 items-center">
            <label className="font-semibold text-slate-700">Exam:</label>
            <select
              value={selectedExamId}
              onChange={(e) => setSelectedExamId(e.target.value)}
              className="px-3 py-1.5 border border-slate-300 rounded-lg bg-white"
            >
              {exams.map((ex: any) => (
                <option key={ex.id} value={ex.id}>{ex.name}</option>
              ))}
            </select>
          </div>
          <textarea
            required
            rows={4}
            placeholder="Paste docs/calibration-report.json contents here..."
            value={importJson}
            onChange={(e) => setImportJson(e.target.value)}
            className="w-full p-2.5 border border-slate-300 rounded-lg font-mono text-[11px]"
          />
          <button
            type="submit"
            className="px-4 py-2 bg-slate-900 text-white rounded-lg font-semibold hover:bg-slate-800"
          >
            Import Calibration Report (Admin 1)
          </button>
        </form>

        <div className="space-y-2 pt-2 border-t border-slate-200">
          <div className="font-semibold text-slate-800">Calibration Reports ({calibrations.length})</div>
          {calibrations.length === 0 ? (
            <div className="text-slate-500">No calibration reports imported yet.</div>
          ) : (
            calibrations.map((c: any) => (
              <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-lg border border-slate-200">
                <div>
                  <span className="font-mono font-semibold">{c.modelId}@{c.modelDigest}</span>
                  {c.isDemo && <span className="ml-2 px-1.5 py-0.5 bg-amber-100 text-amber-800 rounded text-[10px] font-bold">DEMO</span>}
                  <div className="text-slate-600 mt-0.5">
                    Wrong-Key Det: {(c.measuredWrongKeyDetectionRate * 100).toFixed(1)}% (min {(c.minWrongKeyDetectionRate * 100).toFixed(0)}%) ·
                    False Reject: {(c.measuredFalseRejectRate * 100).toFixed(1)}% (max {(c.maxFalseRejectRate * 100).toFixed(0)}%) ·
                    Status: <span className="font-bold">{c.status}</span>
                  </div>
                </div>
                {c.status === 'PENDING' && (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => handleApproveCalibration(c.id, 'APPROVE')}
                      className="px-3 py-1 bg-emerald-700 text-white rounded font-semibold"
                    >
                      Approve &amp; Open Gate (Admin 2)
                    </button>
                    <button
                      type="button"
                      onClick={() => handleApproveCalibration(c.id, 'REJECT')}
                      className="px-3 py-1 bg-red-700 text-white rounded font-semibold"
                    >
                      Reject
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
