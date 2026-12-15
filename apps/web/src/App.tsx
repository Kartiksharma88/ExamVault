import React, { useState, useEffect } from 'react';
import {
  QueryClient,
  QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider,
  useAuth } from './context/AuthContext';
import { Header } from './components/Header';
import { LoginPage } from './pages/LoginPage';
import { ExaminerDashboard } from './pages/ExaminerDashboard';
import { QuestionEditorPage } from './pages/QuestionEditorPage';
import { AdminPage } from './pages/AdminPage';
import { AuditorPage } from './pages/AuditorPage';
import { ImportPage } from './pages/ImportPage';
import { StatsPage } from './pages/StatsPage';
import { AdminPoliciesPage } from './pages/AdminPoliciesPage';
import { AdminGenerationPage } from './pages/AdminGenerationPage';
import { AdminCorpusPage } from './pages/AdminCorpusPage';
import { AdminAiPage } from './pages/AdminAiPage';
import { VersionHistoryModal } from './components/VersionHistoryModal';
import { AuthorFeedbackModal } from './components/AuthorFeedbackModal';
import { Lock,
} from './lib/icons';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      staleTime: 60 * 1000, // 1 minute in-memory cache
      gcTime: 5 * 60 * 1000,
      retry: 1,
    },
  },
});

const getDefaultTabForRole = (role?: string): string => {
  switch (role) {
    case 'ADMIN':
      return 'admin-generation';
    case 'AUDITOR':
      return 'audit';
    case 'EXAMINER':
    default:
      return 'dashboard';
  }
};

const isTabAllowedForRole = (tab: string, role?: string): boolean => {
  if (tab === 'stats') return true;
  switch (role) {
    case 'ADMIN':
      return [
        'admin-generation',
        'admin-users',
        'admin-syllabus',
        'admin-workflow',
        'admin-policies',
        'admin-corpus',
        'admin-ai',
        'admin-examiners',
        'audit',
        'stats',
      ].includes(tab);
    case 'AUDITOR':
      return ['audit', 'stats'].includes(tab);
    case 'EXAMINER':
      return ['dashboard', 'editor', 'import', 'stats'].includes(tab);
    default:
      return false;
  }
};

const MainLayout: React.FC = () => {
  const { user, loading } = useAuth();
  const [currentTab, setCurrentTab] = useState<string>('dashboard');
  const [editingQuestionId, setEditingQuestionId] = useState<string | null>(null);
  const [historyQuestionId, setHistoryQuestionId] = useState<string | null>(null);
  const [feedbackQuestionId, setFeedbackQuestionId] = useState<string | null>(null);

  // Automatically reset tab and modals whenever authenticated user changes
  useEffect(() => {
    if (user) {
      setCurrentTab(getDefaultTabForRole(user.role));
      setEditingQuestionId(null);
      setHistoryQuestionId(null);
      setFeedbackQuestionId(null);
    }
  }, [user?.id, user?.role]);

  // Disable copy, paste, cut, and insert (keyboard + mouse) across the Examiner Portal
  useEffect(() => {
    if (user?.role !== 'EXAMINER') return;

    const blockClipboardEvent = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
    };

    const blockBeforeInput = (e: InputEvent) => {
      if (
        e.inputType === 'insertFromPaste' ||
        e.inputType === 'insertFromDrop' ||
        e.inputType === 'insertFromYank'
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const blockMiddleMousePaste = (e: MouseEvent) => {
      if (e.button === 1) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const blockClipboardShortcuts = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const hasCtrlOrMeta = e.ctrlKey || e.metaKey;
      const isCopyPasteCut = hasCtrlOrMeta && (key === 'c' || key === 'v' || key === 'x');
      const isCtrlInsert = e.ctrlKey && e.key === 'Insert';
      const isShiftInsert = e.shiftKey && e.key === 'Insert';
      const isShiftDelete = e.shiftKey && e.key === 'Delete';

      if (isCopyPasteCut || isCtrlInsert || isShiftInsert || isShiftDelete) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    document.addEventListener('copy', blockClipboardEvent, true);
    document.addEventListener('cut', blockClipboardEvent, true);
    document.addEventListener('paste', blockClipboardEvent, true);
    document.addEventListener('drop', blockClipboardEvent, true);
    document.addEventListener('dragstart', blockClipboardEvent, true);
    document.addEventListener('contextmenu', blockClipboardEvent, true);
    document.addEventListener('beforeinput', blockBeforeInput as EventListener, true);
    document.addEventListener('auxclick', blockMiddleMousePaste, true);
    document.addEventListener('keydown', blockClipboardShortcuts, true);

    return () => {
      document.removeEventListener('copy', blockClipboardEvent, true);
      document.removeEventListener('cut', blockClipboardEvent, true);
      document.removeEventListener('paste', blockClipboardEvent, true);
      document.removeEventListener('drop', blockClipboardEvent, true);
      document.removeEventListener('dragstart', blockClipboardEvent, true);
      document.removeEventListener('contextmenu', blockClipboardEvent, true);
      document.removeEventListener('beforeinput', blockBeforeInput as EventListener, true);
      document.removeEventListener('auxclick', blockMiddleMousePaste, true);
      document.removeEventListener('keydown', blockClipboardShortcuts, true);
    };
  }, [user?.role]);

  if (loading) {
    return (
      <div className="min-h-screen bg-[#f8fafc] flex flex-col items-center justify-center space-y-4">
        <div className="animate-pulse">
          <img src="/logo.png" alt="ExamVault Logo" className="h-16 w-auto object-contain" />
        </div>
        <p className="text-sm text-slate-500 font-mono tracking-wide">Initializing secure cryptographic session...</p>
      </div>
    );
  }

  if (!user) {
    return <LoginPage />;
  }

  // Ensure resolvedTab is strictly authorized and appropriate for user's current role
  const resolvedTab = isTabAllowedForRole(currentTab, user.role)
    ? currentTab === 'dashboard' && user.role !== 'EXAMINER'
      ? getDefaultTabForRole(user.role)
      : currentTab
    : getDefaultTabForRole(user.role);

  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-900 flex flex-col selection:bg-red-600 selection:text-white">
      <Header currentTab={resolvedTab} onSelectTab={setCurrentTab} />

      <main className="flex-1 w-full px-4 sm:px-6 py-6">
        {/* Examiner Tabs */}
        {resolvedTab === 'dashboard' && (
          <ExaminerDashboard
            onEditQuestion={(id) => {
              setEditingQuestionId(id);
              setCurrentTab('editor');
            }}
            onCreateNew={() => {
              setEditingQuestionId(null);
              setCurrentTab('editor');
            }}
            onViewHistory={(id) => setHistoryQuestionId(id)}
            onViewFeedback={(id) => setFeedbackQuestionId(id)}
          />
        )}

        {resolvedTab === 'editor' && (
          <QuestionEditorPage
            questionId={editingQuestionId}
            onBack={() => {
              setEditingQuestionId(null);
              setCurrentTab('dashboard');
            }}
            onSaved={() => {
              setEditingQuestionId(null);
              setCurrentTab('dashboard');
            }}
          />
        )}

        {resolvedTab === 'import' && (
          <ImportPage onSuccess={() => setCurrentTab('dashboard')} />
        )}

        {/* Reviewer Workspace */}
        {/* Admin Tabs */}
        {(resolvedTab === 'admin-users' ||
          resolvedTab === 'admin-examiners' ||
          resolvedTab === 'admin-syllabus' ||
          resolvedTab === 'admin-workflow') && (
          <AdminPage
            activeSubTab={
              resolvedTab === 'admin-examiners'
                ? 'examiners'
                : resolvedTab === 'admin-syllabus'
                ? 'syllabus'
                : resolvedTab === 'admin-workflow'
                ? 'workflow'
                : 'users'
            }
            onSubTabChange={(subTab) => {
              setCurrentTab(
                subTab === 'examiners'
                  ? 'admin-examiners'
                  : subTab === 'syllabus'
                  ? 'admin-syllabus'
                  : subTab === 'workflow'
                  ? 'admin-workflow'
                  : 'admin-users',
              );
            }}
          />
        )}
        {resolvedTab === 'admin-generation' && <AdminGenerationPage />}
        {resolvedTab === 'admin-policies' && <AdminPoliciesPage />}
        {resolvedTab === 'admin-corpus' && <AdminCorpusPage />}
        {resolvedTab === 'admin-ai' && <AdminAiPage />}


        {/* Auditor Tab */}
        {resolvedTab === 'audit' && <AuditorPage />}

        {/* Global Statistics Tab */}
        {resolvedTab === 'stats' && <StatsPage />}
      </main>

      {/* Version History Modal */}
      {historyQuestionId && (
        <VersionHistoryModal
          questionId={historyQuestionId}
          onClose={() => setHistoryQuestionId(null)}
        />
      )}

      {/* Author Feedback Modal */}
      {feedbackQuestionId && (
        <AuthorFeedbackModal
          questionId={feedbackQuestionId}
          onClose={() => setFeedbackQuestionId(null)}
          onCreateNewVersion={(id) => {
            setFeedbackQuestionId(null);
            setEditingQuestionId(id);
            setCurrentTab('editor');
          }}
        />
      )}

      {/* Institutional Enterprise Footer */}
      <footer className="border-t border-slate-200 bg-white py-4 mt-auto">
        <div className="w-full px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between text-xs text-slate-500 gap-3">
          <div className="flex items-center space-x-2">
            <span className="flex items-center text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded font-medium">
              <Lock className="w-3 h-3 mr-1" />
              End-to-End Encrypted
            </span>
            <span>Institutional Examination Security & Tamper-Evident Ledger</span>
          </div>
          <div className="flex items-center space-x-2">
            <img src="/logo.png" alt="ExamVault" className="h-4 w-auto object-contain" />
            <span className="font-medium text-slate-600">ExamVault Institutional Core</span>
          </div>
        </div>
      </footer>
    </div>
  );
};

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <MainLayout />
      </AuthProvider>
    </QueryClientProvider>
  );
}

export default App;
