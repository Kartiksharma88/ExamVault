import React, { useState } from 'react';
import { apiRequest } from '../lib/api-client';

interface ExaminerRegisterPageProps {
  onBackToLogin: () => void;
}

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
    subjectsOfExpertise: 'PHY',
    priorExperience: '',
    coachingAffiliation: false,
    coachingDetails: '',
    confidentialityUndertakingAccepted: false,
    dataProcessingConsentAccepted: false,
  });
  const [verifyToken, setVerifyToken] = useState('');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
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
          subjectsOfExpertise: form.subjectsOfExpertise.split(',').map((s) => s.trim()).filter(Boolean),
          priorExperience: form.priorExperience || undefined,
          coachingAffiliation: form.coachingAffiliation,
          coachingDetails: form.coachingAffiliation ? form.coachingDetails : undefined,
          confidentialityUndertakingAccepted: form.confidentialityUndertakingAccepted,
          confidentialityUndertakingVersion: 'v1.0',
          dataProcessingConsentAccepted: form.dataProcessingConsentAccepted,
          dataProcessingConsentVersion: 'v1.0-needs-legal-review',
        }),
      });
      setStatusMsg(res.message || 'Registration submitted. Please verify your email.');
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
      setStatusMsg('Email verified! You can now sign in to upload your qualification and identity proofs and track verification.');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Verification failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 py-10 px-4">
      <div className="max-w-2xl mx-auto bg-white border border-slate-200 rounded-xl p-6 shadow-xs space-y-6">
        <div className="flex items-center justify-between border-b border-slate-200 pb-4">
          <div>
            <h1 className="text-xl font-bold text-slate-900">Examiner Self-Registration</h1>
            <p className="text-xs text-slate-600">Applicants are reviewed and verified by administrators before selection.</p>
          </div>
          <button
            type="button"
            onClick={onBackToLogin}
            className="px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-100"
          >
            Back to Sign In
          </button>
        </div>

        {errorMsg && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800" role="alert">
            {errorMsg}
          </div>
        )}
        {statusMsg && (
          <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 space-y-2">
            <p>{statusMsg}</p>
            {verifyToken && (
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={verifyToken}
                  onChange={(e) => setVerifyToken(e.target.value)}
                  className="flex-1 px-2 py-1 border border-emerald-300 rounded text-xs font-mono"
                  aria-label="Email verification token"
                />
                <button
                  type="button"
                  onClick={handleVerifyEmail}
                  className="px-3 py-1 bg-slate-900 text-white rounded text-xs font-semibold"
                >
                  Verify Email
                </button>
              </div>
            )}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 text-sm">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block">
              <span className="text-xs font-semibold text-slate-700">Full Name</span>
              <input required className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg" value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} />
            </label>
            <label className="block">
              <span className="text-xs font-semibold text-slate-700">Email</span>
              <input required type="email" className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </label>
            <label className="block">
              <span className="text-xs font-semibold text-slate-700">Password (min 12 chars)</span>
              <input required minLength={12} type="password" className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            </label>
            <label className="block">
              <span className="text-xs font-semibold text-slate-700">Phone</span>
              <input required className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            </label>
            <label className="block">
              <span className="text-xs font-semibold text-slate-700">Institution / Affiliation</span>
              <input required className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg" value={form.institution} onChange={(e) => setForm({ ...form, institution: e.target.value })} />
            </label>
            <label className="block">
              <span className="text-xs font-semibold text-slate-700">Designation</span>
              <input required className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg" value={form.designation} onChange={(e) => setForm({ ...form, designation: e.target.value })} />
            </label>
            <label className="block">
              <span className="text-xs font-semibold text-slate-700">Highest Degree</span>
              <input required className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg" value={form.degree} onChange={(e) => setForm({ ...form, degree: e.target.value })} />
            </label>
            <label className="block">
              <span className="text-xs font-semibold text-slate-700">Field</span>
              <input required className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg" value={form.field} onChange={(e) => setForm({ ...form, field: e.target.value })} />
            </label>
            <label className="block">
              <span className="text-xs font-semibold text-slate-700">Qualification Institution</span>
              <input required className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg" value={form.qualInstitution} onChange={(e) => setForm({ ...form, qualInstitution: e.target.value })} />
            </label>
            <label className="block">
              <span className="text-xs font-semibold text-slate-700">Qualification Year</span>
              <input required type="number" className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg" value={form.year} onChange={(e) => setForm({ ...form, year: Number(e.target.value) })} />
            </label>
            <label className="block">
              <span className="text-xs font-semibold text-slate-700">Years of Subject Experience</span>
              <input required type="number" min={0} className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg" value={form.yearsExperience} onChange={(e) => setForm({ ...form, yearsExperience: Number(e.target.value) })} />
            </label>
            <label className="block">
              <span className="text-xs font-semibold text-slate-700">Subjects (comma-separated codes)</span>
              <input required className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg" value={form.subjectsOfExpertise} onChange={(e) => setForm({ ...form, subjectsOfExpertise: e.target.value })} />
            </label>
          </div>

          <label className="block">
            <span className="text-xs font-semibold text-slate-700">Prior Paper-Setting Experience (optional)</span>
            <textarea rows={2} className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-lg" value={form.priorExperience} onChange={(e) => setForm({ ...form, priorExperience: e.target.value })} />
          </label>

          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
            <label className="flex items-center gap-2 text-xs font-semibold text-slate-800">
              <input type="checkbox" checked={form.coachingAffiliation} onChange={(e) => setForm({ ...form, coachingAffiliation: e.target.checked })} />
              <span>I have a current or recent coaching-institute affiliation</span>
            </label>
            {form.coachingAffiliation && (
              <textarea required placeholder="Provide coaching affiliation details" rows={2} className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs" value={form.coachingDetails} onChange={(e) => setForm({ ...form, coachingDetails: e.target.value })} />
            )}
          </div>

          <div className="space-y-2 text-xs text-slate-700">
            <label className="flex items-start gap-2">
              <input required type="checkbox" checked={form.confidentialityUndertakingAccepted} onChange={(e) => setForm({ ...form, confidentialityUndertakingAccepted: e.target.checked })} />
              <span>I accept the Confidentiality Undertaking (v1.0) and agree not to disclose any examination content.</span>
            </label>
            <label className="flex items-start gap-2">
              <input required type="checkbox" checked={form.dataProcessingConsentAccepted} onChange={(e) => setForm({ ...form, dataProcessingConsentAccepted: e.target.checked })} />
              <span>I consent to data processing of my profile and verification documents (v1.0 — [NEEDS LEGAL REVIEW]).</span>
            </label>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 bg-slate-900 text-white rounded-lg font-semibold hover:bg-slate-800 disabled:opacity-50"
          >
            {loading ? 'Submitting...' : 'Submit Registration'}
          </button>
        </form>
      </div>
    </div>
  );
};
