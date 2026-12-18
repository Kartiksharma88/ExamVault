import React, { useEffect, useState } from 'react';
import { apiRequest } from '../lib/api-client';

export const AdminExaminersPage: React.FC = () => {
  const [profiles, setProfiles] = useState<any[]>([]);
  const [assignments, setAssignments] = useState<any[]>([]);
  const [proposals, setProposals] = useState<any[]>([]);
  const [quarantines, setQuarantines] = useState<any[]>([]);
  const [exams, setExams] = useState<any[]>([]);
  const [selExamId, setSelExamId] = useState('');
  const [selSubjectId, setSelSubjectId] = useState('');
  const [selExaminerId, setSelExaminerId] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [subjectFilter, setSubjectFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : '';
      const [pRes, aRes, prRes, qRes, exRes]: any[] = await Promise.all([
        apiRequest(`/examiners/profiles${qs}`),
        apiRequest('/examiners/assignments'),
        apiRequest('/examiners/assignments/proposals'),
        apiRequest('/examiners/quarantine'),
        apiRequest('/syllabus/exams').catch(() => ({ data: [] })),
      ]);
      setProfiles(pRes.data || []);
      setAssignments(aRes.data || []);
      setProposals(prRes.data || []);
      setQuarantines(qRes.data || []);
      const exList = exRes.data || exRes || [];
      setExams(exList);
      if (exList.length > 0 && !selExamId) {
        setSelExamId(exList[0].id);
        if (exList[0].subjects?.length > 0) setSelSubjectId(exList[0].subjects[0].id);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load examiner management data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [statusFilter]);

  const handleVerify = async (profileId: string, decision: 'VERIFY' | 'REJECT') => {
    const reason = window.prompt(`Enter mandatory reason for ${decision}:`);
    if (!reason) return;
    try {
      await apiRequest(`/examiners/profiles/${profileId}/verify`, {
        method: 'POST',
        body: JSON.stringify({ decision, reason }),
      });
      setActionMsg(`Applicant ${decision === 'VERIFY' ? 'verified' : 'rejected'}.`);
      loadData();
    } catch (err: any) {
      setError(err?.message || 'Action failed');
    }
  };

  const handleViewDoc = async (docId: string) => {
    try {
      const tokRes: any = await apiRequest(`/examiners/documents/${docId}/token`);
      const url = `${(import.meta as any).env?.VITE_API_URL || 'http://localhost:3001'}/examiners/documents/${docId}/download?token=${encodeURIComponent(tokRes.data.token)}`;
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err: any) {
      setError(err?.message || 'Unable to open document');
    }
  };

  const handleQuarantine = async (examinerId: string, currentlyQuarantined: boolean) => {
    const action = currentlyQuarantined ? 'UNQUARANTINE' : 'QUARANTINE';
    const reason = window.prompt(`Enter reason for ${action}:`);
    if (!reason) return;
    try {
      const res: any = await apiRequest('/examiners/quarantine/propose', {
        method: 'POST',
        body: JSON.stringify({ examinerId, action, reason }),
      });
      setActionMsg(`Quarantine proposal created (sealed papers affected: ${res.data?.sealedPaperCount ?? 0}). Second admin approval required.`);
      loadData();
    } catch (err: any) {
      setError(err?.message || 'Quarantine proposal failed');
    }
  };

  const handleProposeSelection = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setActionMsg(null);
    try {
      const validFrom = new Date(Date.now() - 60_000).toISOString();
      const validTo = new Date(Date.now() + 180 * 86400_000).toISOString();
      const res: any = await apiRequest('/examiners/assignments/propose', {
        method: 'POST',
        body: JSON.stringify({
          examId: selExamId,
          subjectId: selSubjectId,
          examinerId: selExaminerId,
          validFrom,
          validTo,
        }),
      });
      setActionMsg(
        res.data?.twoAdminRequired
          ? 'Selection proposed. A second admin must approve it below.'
          : 'Examiner assignment activated.',
      );
      loadData();
    } catch (err: any) {
      setError(err?.message || 'Failed to propose selection');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Examiner Management</h1>
          <p className="text-xs text-slate-600">Verification queue, document inspection, two-admin selection, and quarantine.</p>
        </div>
        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
        >
          <option value="">All statuses</option>
          <option value="EMAIL_UNVERIFIED">EMAIL_UNVERIFIED</option>
          <option value="SUBMITTED">SUBMITTED</option>
          <option value="VERIFIED">VERIFIED</option>
          <option value="REJECTED">REJECTED</option>
        </select>
      </div>

      {error && <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800">{error}</div>}
      {actionMsg && <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">{actionMsg}</div>}

      {/* Subject-wise Filter Tabs */}
      <div className="flex flex-wrap items-center gap-2">
        {[
          { code: '', label: 'All Subjects' },
          { code: 'PHY', label: 'Physics Examiners' },
          { code: 'CHE', label: 'Chemistry Examiners' },
          { code: 'BOT', label: 'Botany Examiners' },
          { code: 'ZOO', label: 'Zoology Examiners' },
        ].map((tab) => (
          <button
            key={tab.code || 'ALL'}
            type="button"
            onClick={() => setSubjectFilter(tab.code)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
              subjectFilter === tab.code
                ? 'bg-red-600 text-white border-red-600'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="p-6 text-center text-xs text-slate-500">Loading examiners...</div>
      ) : profiles.length === 0 ? (
        <div className="p-6 text-center text-xs text-slate-500 bg-white border border-slate-200 rounded-xl">No examiner profiles found.</div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
              <tr>
                <th className="p-3">Name & Institution</th>
                <th className="p-3">Subject</th>
                <th className="p-3">Qualification & Exp</th>
                <th className="p-3">Submitted Questions</th>
                <th className="p-3">Conflict Flag</th>
                <th className="p-3">Status</th>
                <th className="p-3">Documents</th>
                <th className="p-3">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {[...profiles]
                .filter((p) => {
                  if (!subjectFilter) return true;
                  const specs: string[] = Array.isArray(p.subjectsOfExpertise) ? p.subjectsOfExpertise : [];
                  return specs.some((s) => s.toUpperCase() === subjectFilter);
                })
                .sort((a, b) => {
                  const sa = (Array.isArray(a.subjectsOfExpertise) ? a.subjectsOfExpertise[0] : '') || '';
                  const sb = (Array.isArray(b.subjectsOfExpertise) ? b.subjectsOfExpertise[0] : '') || '';
                  return sa.localeCompare(sb) || (a.fullName || '').localeCompare(b.fullName || '');
                })
                .map((p) => (
                <tr key={p.id}>
                  <td className="p-3">
                    <div className="font-semibold text-slate-900">{p.fullName}</div>
                    <div className="text-slate-500">{p.designation}, {p.institution}</div>
                  </td>
                  <td className="p-3">
                    <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-800 font-mono font-bold text-[11px]">
                      {Array.isArray(p.subjectsOfExpertise) && p.subjectsOfExpertise.length > 0
                        ? p.subjectsOfExpertise.join(', ')
                        : '—'}
                    </span>
                  </td>
                  <td className="p-3">
                    <div>{p.highestDegree} ({p.highestField})</div>
                    <div className="text-slate-500">{p.yearsExperience} yrs</div>
                  </td>
                  <td className="p-3">
                    <div className="font-semibold text-slate-900">
                      {p.submittedQuestionsTotal ?? 0} total
                    </div>
                    {Array.isArray(p.submittedQuestionsBySubject) && p.submittedQuestionsBySubject.length > 0 ? (
                      <div className="flex flex-wrap gap-1 mt-1">
                        {p.submittedQuestionsBySubject.map((s: any) => (
                          <span
                            key={s.subjectId}
                            className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[10px]"
                            title={s.name}
                          >
                            {s.code}: {s.count}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <div className="text-[10px] text-slate-400">No submissions</div>
                    )}
                  </td>
                  <td className="p-3">
                    {p.coachingAffiliation ? (
                      <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">COACHING AFFILIATION</span>
                    ) : (
                      <span className="text-slate-500">None</span>
                    )}
                  </td>
                  <td className="p-3 font-mono">{p.status}{p.quarantined ? ' (QUARANTINED)' : ''}</td>
                  <td className="p-3 space-x-1">
                    {(p.documents || []).map((d: any) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => handleViewDoc(d.id)}
                        className="px-2 py-1 rounded border border-slate-300 hover:bg-slate-100"
                      >
                        {d.docType === 'QUALIFICATION_PROOF'
                          ? 'Qualification PDF'
                          : d.docType === 'EXPERIENCE_PROOF'
                          ? 'Experience PDF'
                          : 'ID Proof'}
                      </button>
                    ))}
                  </td>
                  <td className="p-3 space-x-1">
                    {p.status === 'SUBMITTED' && (
                      <>
                        <button type="button" onClick={() => handleVerify(p.id, 'VERIFY')} className="px-2 py-1 rounded bg-emerald-700 text-white font-semibold">Verify</button>
                        <button type="button" onClick={() => handleVerify(p.id, 'REJECT')} className="px-2 py-1 rounded bg-red-700 text-white font-semibold">Reject</button>
                      </>
                    )}
                    {p.status === 'VERIFIED' && (
                      <button type="button" onClick={() => handleQuarantine(p.userId, p.quarantined)} className="px-2 py-1 rounded border border-red-300 text-red-700 font-semibold">
                        {p.quarantined ? 'Propose Unquarantine' : 'Propose Quarantine'}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <h2 className="font-bold text-slate-900 mb-2">Pending Selection Proposals ({proposals.filter((x) => x.status === 'PENDING').length})</h2>
          {proposals.filter((x) => x.status === 'PENDING').map((pr) => (
            <div key={pr.id} className="flex items-center justify-between py-1.5 border-b border-slate-100">
              <span className="font-mono">{pr.examinerId.slice(0, 8)}</span>
              <button
                type="button"
                onClick={() => apiRequest(`/examiners/assignments/proposals/${pr.id}/approve`, { method: 'POST', body: JSON.stringify({ decision: 'APPROVE' }) }).then(loadData)}
                className="px-2 py-1 bg-slate-900 text-white rounded font-semibold"
              >
                Approve (Admin 2)
              </button>
            </div>
          ))}
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-4">
          <h2 className="font-bold text-slate-900 mb-2">Pending Quarantine Actions ({quarantines.filter((x) => x.status === 'PENDING').length})</h2>
          {quarantines.filter((x) => x.status === 'PENDING').map((q) => (
            <div key={q.id} className="flex items-center justify-between py-1.5 border-b border-slate-100">
              <span>{q.action} (sealed papers: {q.sealedPaperCount})</span>
              <button
                type="button"
                onClick={() => apiRequest(`/examiners/quarantine/${q.id}/approve`, { method: 'POST', body: JSON.stringify({ decision: 'APPROVE' }) }).then(loadData)}
                className="px-2 py-1 bg-red-700 text-white rounded font-semibold"
              >
                Approve (Admin 2)
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-4 text-xs space-y-3">
        <h2 className="font-bold text-slate-900">Select Verified Examiner for Exam &amp; Subject</h2>
        <form onSubmit={handleProposeSelection} className="grid grid-cols-1 sm:grid-cols-4 gap-2">
          <select
            required
            value={selExamId}
            onChange={(e) => {
              setSelExamId(e.target.value);
              const ex = exams.find((x: any) => x.id === e.target.value);
              setSelSubjectId(ex?.subjects?.[0]?.id || '');
            }}
            className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
          >
            <option value="">-- Exam --</option>
            {exams.map((ex: any) => (
              <option key={ex.id} value={ex.id}>{ex.name}</option>
            ))}
          </select>
          <select
            required
            value={selSubjectId}
            onChange={(e) => setSelSubjectId(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
          >
            <option value="">-- Subject --</option>
            {(exams.find((x: any) => x.id === selExamId)?.subjects || []).map((s: any) => (
              <option key={s.id} value={s.id}>{s.name} ({s.code})</option>
            ))}
          </select>
          <select
            required
            value={selExaminerId}
            onChange={(e) => setSelExaminerId(e.target.value)}
            className="px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white"
          >
            <option value="">-- Verified Examiner --</option>
            {profiles.filter((p) => p.status === 'VERIFIED' && !p.quarantined).map((p) => (
              <option key={p.userId} value={p.userId}>{p.fullName}</option>
            ))}
          </select>
          <button type="submit" className="px-3 py-1.5 bg-slate-900 text-white rounded-lg font-semibold">
            Propose Selection
          </button>
        </form>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-4 text-xs">
        <h2 className="font-bold text-slate-900 mb-2">Active Assignments ({assignments.length})</h2>
        <div className="space-y-1">
          {assignments.slice(0, 20).map((a) => (
            <div key={a.id} className="flex items-center justify-between py-1 border-b border-slate-100">
              <span className="font-mono">{a.examinerId.slice(0, 8)} — {a.status}</span>
              {a.status === 'ACTIVE' && (
                <button
                  type="button"
                  onClick={() => apiRequest(`/examiners/assignments/${a.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: 'SUSPENDED', reason: 'Admin suspension' }) }).then(loadData)}
                  className="px-2 py-0.5 border border-slate-300 rounded"
                >
                  Suspend
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
