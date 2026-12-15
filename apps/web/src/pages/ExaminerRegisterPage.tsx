import React, { useState } from 'react';
import { apiRequest } from '../lib/api-client';
import { FileText, LogOut, ShieldCheck } from '../lib/icons';

interface ExaminerRegisterPageProps {
  onBackToLogin: () => void;
}

const SUBJECT_OPTIONS = [
  { code: 'PHY', label: 'Physics (PHY)' },
  { code: 'CHE', label: 'Chemistry (CHE)' },
  { code: 'BOT', label: 'Botany (BOT)' },
  { code: 'ZOO', label: 'Zoology (ZOO)' },
];

export const ExaminerRegisterPage: React.FC<ExaminerRegisterPageProps> = ({ onBackToLogin }) => {
  const [form, setForm] = useState({
    fullName: '',
    email: '',
    password: '',
    phone: '',
    institution: '',
    designation: '',
    degree: '',
    field: '',
    qualInstitution: '',
    year: new Date().getFullYear() - 5,
    yearsExperience: 5,
    selectedSubjects: ['PHY'] as string[],
    priorExperience: '',
    coachingAffiliation: false,
    coachingDetails: '',
    confidentialityUndertakingAccepted: false,
    dataProcessingConsentAccepted: false,
  });
  const [qualPdf, setQualPdf] = useState<File | null>(null);
  const [expPdf, setExpPdf] = useState<File | null>(null);
  const [verifyToken, setVerifyToken] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const toggleSubject = (code: string) => {
    setForm((prev) => {
      const exists = prev.selectedSubjects.includes(code);
      const next = exists
        ? prev.selectedSubjects.filter((s) => s !== code)
        : [...prev.selectedSubjects, code];
      return { ...prev, selectedSubjects: next };
    });
  };

  const uploadPdf = async (
    profileId: string,
    docType: 'QUALIFICATION_PROOF' | 'EXPERIENCE_PROOF',
    file: File,
    uploadToken: string,
  ) => {
    const apiBase = ((import.meta as any).env?.VITE_API_URL || 'http://localhost:3001/api').replace(/\/+$/, '');
    const fd = new FormData();
    fd.append('file', file);
    const resp = await fetch(
      `${apiBase}/examiners/register-documents/${profileId}/${docType}?token=${encodeURIComponent(uploadToken)}`,
      { method: 'POST', body: fd },
    );
    if (!resp.ok) {
      const errJson = await resp.json().catch(() => ({}));
      throw new Error(
        errJson?.message || `Failed to upload ${docType === 'QUALIFICATION_PROOF' ? 'Qualification' : 'Experience'} PDF`,
      );
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (form.selectedSubjects.length === 0) {
      setErrorMsg('Please select at least one subject specialization.');
      return;
    }
    if (qualPdf && qualPdf.type !== 'application/pdf' && !qualPdf.name.toLowerCase().endsWith('.pdf')) {
      setErrorMsg('Qualification certificate must be a PDF file.');
      return;
    }
    if (expPdf && expPdf.type !== 'application/pdf' && !expPdf.name.toLowerCase().endsWith('.pdf')) {
      setErrorMsg('Experience certificate must be a PDF file.');
      return;
    }

    setErrorMsg(null);
    setStatusMsg(null);
    setLoading(true);
    try {
      const res: any = await apiRequest('/examiners/register', {
        method: 'POST',
        body: JSON.stringify({
          fullName: form.fullName,
          email: form.email,
          password: form.password,
          phone: form.phone,
          institution: form.institution,
          designation: form.designation,
          highestQualification: {
            degree: form.degree,
            field: form.field,
            institution: form.qualInstitution,
            year: Number(form.year),
          },
          yearsExperience: Number(form.yearsExperience),
          subjectsOfExpertise: form.selectedSubjects,
          priorExperience: form.priorExperience || undefined,
          coachingAffiliation: form.coachingAffiliation,
          coachingDetails: form.coachingAffiliation ? form.coachingDetails : undefined,
          confidentialityUndertakingAccepted: form.confidentialityUndertakingAccepted,
          confidentialityUndertakingVersion: 'v1.0',
          dataProcessingConsentAccepted: form.dataProcessingConsentAccepted,
          dataProcessingConsentVersion: 'v1.0',
        }),
      });

      const profileId = res.profileId;
      const uploadToken = res.uploadToken;
      if (profileId && uploadToken) {
        if (qualPdf) {
          await uploadPdf(profileId, 'QUALIFICATION_PROOF', qualPdf, uploadToken);
        }
        if (expPdf) {
          await uploadPdf(profileId, 'EXPERIENCE_PROOF', expPdf, uploadToken);
        }
      }

      setStatusMsg(res.message || 'Registration and PDF certificates submitted. You can now sign in with 2FA (123456).');
      if (res._devVerificationToken) {
        setVerifyToken(res._devVerificationToken);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Registration failed');
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyEmail = async () => {
    setErrorMsg(null);
    setLoading(true);
    try {
      await apiRequest('/examiners/verify-email', {
        method: 'POST',
        body: JSON.stringify({ token: verifyToken }),
      });
      setStatusMsg('Email verified! You can now sign in to track your admin approval status.');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Verification failed');
    } finally {
      setLoading(false);
    }
  };

  const inputCls =
    'mt-1 w-full px-3 py-2 text-xs bg-slate-50/70 border border-slate-300 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-red-500/20 focus:border-red-600 transition-colors';

  return (
    <div className="min-h-screen w-full flex flex-col bg-[#f8fafc] text-slate-900">
      {/* Top Header matching other portals: Logo on Left, Exit on Right */}
      <header className="sticky top-0 z-40 w-full border-b border-slate-200 bg-white/95 backdrop-blur-md shadow-xs">
        <div className="w-full px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center space-x-3 shrink-0">
            <img
              src="/logo.png"
              alt="ExamVault Logo"
              className="h-8 sm:h-9 w-auto object-contain"
            />
            <div className="hidden sm:flex items-center space-x-2 border-l border-slate-200 pl-3">
              <span className="text-[11px] px-2 py-0.5 rounded-md bg-red-50 text-red-700 border border-red-200 font-semibold tracking-wide">
                Institutional Core
              </span>
              <span className="text-xs font-medium text-slate-500">Examiner Onboarding</span>
            </div>
          </div>

          <button
            type="button"
            onClick={onBackToLogin}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 hover:text-slate-900 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Exit to Sign In</span>
          </button>
        </div>
      </header>

      {/* Full-Screen Content Area */}
      <main className="flex-1 w-full px-4 sm:px-6 py-4 flex flex-col">
        <form
          onSubmit={handleSubmit}
          className="flex-1 w-full bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-xs flex flex-col justify-between gap-4"
        >
          {/* Title Row */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
            <div>
              <h1 className="text-xl font-bold tracking-tight text-slate-900">
                Examiner Self-Registration
              </h1>
              <p className="text-xs text-slate-500 mt-0.5">
                Submit your academic credentials and PDF certificates. Administrators review and approve examiners before question authoring is enabled.
              </p>
            </div>
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Admin Verification Required</span>
            </span>
          </div>

          {errorMsg && (
            <div className="px-3.5 py-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800" role="alert">
              {errorMsg}
            </div>
          )}
          {statusMsg && (
            <div className="px-3.5 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 flex flex-wrap items-center justify-between gap-2">
              <span>{statusMsg}</span>
              {verifyToken && (
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={verifyToken}
                    onChange={(e) => setVerifyToken(e.target.value)}
                    className="w-56 px-2.5 py-1 border border-emerald-300 rounded-lg text-[11px] font-mono bg-white"
                    aria-label="Email verification token"
                  />
                  <button
                    type="button"
                    onClick={handleVerifyEmail}
                    className="px-3 py-1 bg-slate-900 text-white rounded-lg text-xs font-semibold hover:bg-slate-800"
                  >
                    Verify Email
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Main Grid Sections */}
          <div className="space-y-4 flex-1 flex flex-col justify-center">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-700 uppercase tracking-wider">Full Name *</span>
                <input required placeholder="Dr. Ananya Verma" className={inputCls} value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} />
              </label>
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-700 uppercase tracking-wider">Institutional Email *</span>
                <input required type="email" placeholder="ananya@university.edu" className={inputCls} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              </label>
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-700 uppercase tracking-wider">Password (min 12 chars) *</span>
                <input required minLength={12} type="password" placeholder="••••••••••••" className={inputCls} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
              </label>
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-700 uppercase tracking-wider">Phone Number *</span>
                <input required placeholder="+91-9810012345" className={inputCls} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
              </label>

              <label className="block lg:col-span-2">
                <span className="text-[11px] font-semibold text-slate-700 uppercase tracking-wider">Current Institution / Medical College *</span>
                <input required placeholder="AIIMS New Delhi / University of Delhi" className={inputCls} value={form.institution} onChange={(e) => setForm({ ...form, institution: e.target.value })} />
              </label>
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-700 uppercase tracking-wider">Designation *</span>
                <input required placeholder="Associate Professor" className={inputCls} value={form.designation} onChange={(e) => setForm({ ...form, designation: e.target.value })} />
              </label>
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-700 uppercase tracking-wider">Subject Experience (Years) *</span>
                <input required type="number" min={0} className={inputCls} value={form.yearsExperience} onChange={(e) => setForm({ ...form, yearsExperience: Number(e.target.value) })} />
              </label>

              <label className="block">
                <span className="text-[11px] font-semibold text-slate-700 uppercase tracking-wider">Highest Degree *</span>
                <input required placeholder="Ph.D. / M.D. / M.Sc." className={inputCls} value={form.degree} onChange={(e) => setForm({ ...form, degree: e.target.value })} />
              </label>
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-700 uppercase tracking-wider">Specialization Field *</span>
                <input required placeholder="Organic Chemistry / Physics" className={inputCls} value={form.field} onChange={(e) => setForm({ ...form, field: e.target.value })} />
              </label>
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-700 uppercase tracking-wider">Awarding University *</span>
                <input required placeholder="IIT Delhi / IISc Bengaluru" className={inputCls} value={form.qualInstitution} onChange={(e) => setForm({ ...form, qualInstitution: e.target.value })} />
              </label>
              <label className="block">
                <span className="text-[11px] font-semibold text-slate-700 uppercase tracking-wider">Graduation Year *</span>
                <input required type="number" className={inputCls} value={form.year} onChange={(e) => setForm({ ...form, year: Number(e.target.value) })} />
              </label>
            </div>

            {/* Specialization + PDF Uploads + Prior Experience */}
            <div className="grid grid-cols-1 lg:grid-cols-4 gap-3.5">
              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                <span className="block text-[11px] font-semibold text-slate-700 uppercase tracking-wider mb-2">
                  Subject Specialization *
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {SUBJECT_OPTIONS.map((sub) => {
                    const active = form.selectedSubjects.includes(sub.code);
                    return (
                      <button
                        key={sub.code}
                        type="button"
                        onClick={() => toggleSubject(sub.code)}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-all ${
                          active
                            ? 'bg-red-600 text-white border-red-600 shadow-xs'
                            : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                        }`}
                      >
                        {sub.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <label className="p-3 rounded-xl bg-slate-50 border border-dashed border-slate-300 hover:border-red-400 transition-colors cursor-pointer flex flex-col justify-between">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-slate-700 uppercase tracking-wider">
                    Qualification Certificate (PDF)
                  </span>
                  <FileText className="w-3.5 h-3.5 text-slate-400" />
                </div>
                <input
                  type="file"
                  accept=".pdf,application/pdf"
                  onChange={(e) => setQualPdf(e.target.files?.[0] || null)}
                  className="mt-2 block w-full text-[11px] text-slate-600 file:mr-2.5 file:py-1 file:px-2.5 file:rounded-lg file:border file:border-slate-300 file:text-[11px] file:font-semibold file:bg-white file:text-slate-700 hover:file:bg-slate-100"
                />
                {qualPdf && (
                  <span className="mt-1 inline-flex items-center gap-1 text-[11px] text-emerald-700 font-medium truncate">
                    <FileText className="w-3 h-3 shrink-0" />
                    {qualPdf.name}
                  </span>
                )}
              </label>

              <label className="p-3 rounded-xl bg-slate-50 border border-dashed border-slate-300 hover:border-red-400 transition-colors cursor-pointer flex flex-col justify-between">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-slate-700 uppercase tracking-wider">
                    Experience Certificate (PDF)
                  </span>
                  <FileText className="w-3.5 h-3.5 text-slate-400" />
                </div>
                <input
                  type="file"
                  accept=".pdf,application/pdf"
                  onChange={(e) => setExpPdf(e.target.files?.[0] || null)}
                  className="mt-2 block w-full text-[11px] text-slate-600 file:mr-2.5 file:py-1 file:px-2.5 file:rounded-lg file:border file:border-slate-300 file:text-[11px] file:font-semibold file:bg-white file:text-slate-700 hover:file:bg-slate-100"
                />
                {expPdf && (
                  <span className="mt-1 inline-flex items-center gap-1 text-[11px] text-emerald-700 font-medium truncate">
                    <FileText className="w-3 h-3 shrink-0" />
                    {expPdf.name}
                  </span>
                )}
              </label>

              <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex flex-col justify-between">
                <span className="block text-[11px] font-semibold text-slate-700 uppercase tracking-wider mb-1">
                  Prior Paper-Setting Experience
                </span>
                <input
                  type="text"
                  placeholder="e.g., 4 yrs NEET/JEE moderation"
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-red-500/20 focus:border-red-600"
                  value={form.priorExperience}
                  onChange={(e) => setForm({ ...form, priorExperience: e.target.value })}
                />
              </div>
            </div>
          </div>

          {/* Footer Declarations & Submit */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pt-3 border-t border-slate-200">
            <div className="space-y-1.5 text-xs text-slate-700">
              <div className="flex flex-wrap items-center gap-3">
                <label className="inline-flex items-center gap-2 font-semibold text-slate-800 cursor-pointer">
                  <input type="checkbox" checked={form.coachingAffiliation} onChange={(e) => setForm({ ...form, coachingAffiliation: e.target.checked })} />
                  <span>I have a current or recent coaching-institute affiliation</span>
                </label>
                {form.coachingAffiliation && (
                  <input
                    required
                    type="text"
                    placeholder="Provide coaching affiliation details *"
                    className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg w-72"
                    value={form.coachingDetails}
                    onChange={(e) => setForm({ ...form, coachingDetails: e.target.value })}
                  />
                )}
              </div>
              <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input required type="checkbox" checked={form.confidentialityUndertakingAccepted} onChange={(e) => setForm({ ...form, confidentialityUndertakingAccepted: e.target.checked })} />
                  <span>I accept the Confidentiality Undertaking (v1.0)</span>
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input required type="checkbox" checked={form.dataProcessingConsentAccepted} onChange={(e) => setForm({ ...form, dataProcessingConsentAccepted: e.target.checked })} />
                  <span>I consent to verification data processing</span>
                </label>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="px-7 py-3 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold shadow-sm transition-all disabled:opacity-50 whitespace-nowrap"
            >
              {loading ? 'Submitting Registration...' : 'Submit Registration'}
            </button>
          </div>
        </form>
      </main>
    </div>
  );
};
