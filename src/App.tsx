import { useEffect, useState } from 'react';
import {
  onAuthStateChanged,
  sendEmailVerification,
  signOut,
  type User as FirebaseUser,
} from 'firebase/auth';
import { doc, onSnapshot } from 'firebase/firestore';
import {
  Activity,
  Calendar,
  Droplets,
  Home,
  Languages,
  LogOut,
  Mic,
  Moon,
  Pill,
  ShieldAlert,
  Sun,
  User,
} from 'lucide-react';
import { AppointmentsView } from './components/AppointmentsView';
import { AuthScreen } from './components/AuthScreen';
import { ElderDashboardView } from './components/ElderDashboardView';
import { FamilyDashboardView } from './components/FamilyDashboardView';
import { HealthView } from './components/HealthView';
import { MedicinesView } from './components/MedicinesView';
import { ProfileView } from './components/ProfileView';
import { SosMessagesView } from './components/SosMessagesView';
import { VoiceAssistantView } from './components/VoiceAssistantView';
import { WellnessView } from './components/WellnessView';
import { useMedoraSync } from './hooks/useMedoraSync';
import { ensureUserProfile, updateUserProfileSettings } from './lib/careStore';
import {
  OperationType,
  auth,
  db,
  handleFirestoreError,
  testFirestoreConnection,
} from './lib/firebase';
import { getTranslations } from './lib/i18n';
import type { AppLanguage, AppTheme, UserProfile, UserRole } from './types/medora';

type TabId =
  | 'dashboard'
  | 'assistant'
  | 'medicines'
  | 'wellness'
  | 'health'
  | 'appointments'
  | 'sos'
  | 'profile';

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [fbUser, setFbUser] = useState<FirebaseUser | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [selectedRole, setSelectedRole] = useState<UserRole>('elder');
  const [selectedLanguage, setSelectedLanguage] = useState<AppLanguage>('ta');
  const [theme, setTheme] = useState<AppTheme>(() => {
    try {
      return localStorage.getItem('medora_theme') === 'dark' ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  const [activeTab, setActiveTab] = useState<TabId>('assistant');

  useEffect(() => {
    void testFirestoreConnection();
  }, []);

  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, async (user) => {
      setFbUser(user);
      if (!user) {
        setUserProfile(null);
        setAuthReady(true);
        return;
      }

      if (!user.emailVerified) {
        setUserProfile(null);
        setAuthReady(true);
        return;
      }

      try {
        const profile = await ensureUserProfile({
          uid: user.uid,
          name: user.displayName || user.email?.split('@')[0] || 'Care User',
          email: user.email || '',
          role: selectedRole,
          language: selectedLanguage,
        });
        setUserProfile(profile);
        setActiveTab(profile.role === 'family' ? 'dashboard' : 'assistant');
      } finally {
        setAuthReady(true);
      }
    });

    return () => unsubAuth();
  }, []);

  // Keep userProfile synced in real time across devices
  useEffect(() => {
    if (!fbUser || !fbUser.emailVerified) return;
    const unsub = onSnapshot(
      doc(db, 'users', fbUser.uid),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() as UserProfile;
          setUserProfile(data);
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, `users/${fbUser.uid}`),
    );
    return () => unsub();
  }, [fbUser?.uid, fbUser?.emailVerified]);

  // Sync local theme state when signed-in profile loads or changes on another device
  useEffect(() => {
    if (userProfile?.theme) {
      setTheme(userProfile.theme);
      try {
        localStorage.setItem('medora_theme', userProfile.theme);
      } catch {
        // ignore storage restrictions
      }
    }
  }, [userProfile?.theme]);

  // Apply dark mode class cleanly
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [theme]);

  function handleThemeChange(nextTheme: AppTheme) {
    setTheme(nextTheme);
    try {
      localStorage.setItem('medora_theme', nextTheme);
    } catch {
      // ignore storage restrictions
    }
    if (userProfile) {
      void updateUserProfileSettings(userProfile.uid, { theme: nextTheme });
    }
  }

  // Keep active tab valid when switching between Elder and Family roles
  useEffect(() => {
    if (!userProfile) return;
    if (userProfile.role === 'family' && activeTab === 'sos') {
      setActiveTab('dashboard');
    }
  }, [userProfile?.role, activeTab]);

  const sync = useMedoraSync(userProfile);

  if (!authReady) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#faf8f4] dark:bg-[#0d1619]">
        <div className="text-lg font-display font-semibold text-[#0f6b73]">
          Loading MEDORA AI...
        </div>
      </div>
    );
  }

  if (!fbUser) {
    return (
      <AuthScreen
        selectedRole={selectedRole}
        onRoleChange={setSelectedRole}
        selectedLanguage={selectedLanguage}
        onLanguageChange={setSelectedLanguage}
        theme={theme}
        onThemeChange={handleThemeChange}
      />
    );
  }

  if (!fbUser.emailVerified) {
    return (
      <AuthScreen
        selectedRole={selectedRole}
        onRoleChange={setSelectedRole}
        selectedLanguage={selectedLanguage}
        onLanguageChange={setSelectedLanguage}
        theme={theme}
        onThemeChange={handleThemeChange}
        verificationPendingEmail={fbUser.email}
        onResendVerification={() => sendEmailVerification(fbUser)}
        onSignOut={() => signOut(auth)}
      />
    );
  }

  if (!userProfile) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#faf8f4] dark:bg-[#0d1619]">
        <div className="text-lg font-display font-semibold text-[#0f6b73]">
          Syncing your care workspace...
        </div>
      </div>
    );
  }

  const t = getTranslations(userProfile.language);
  const isTa = userProfile.language === 'ta';
  const isDark = theme === 'dark';
  const effectiveElderId = sync.activeElderId;

  const isFamily = userProfile.role === 'family';

  const navItems: Array<{ id: TabId; label: string; icon: React.ComponentType<{ className?: string }> }> =
    isFamily
      ? [
          {
            id: 'dashboard',
            label: isTa ? 'குடும்ப டாஷ்போர்டு' : 'Family Dashboard',
            icon: Home,
          },
          { id: 'assistant', label: t.navAssistant, icon: Mic },
          { id: 'medicines', label: t.navMedicines, icon: Pill },
          { id: 'wellness', label: t.navWellness, icon: Droplets },
          { id: 'health', label: t.navHealth, icon: Activity },
          { id: 'appointments', label: t.navAppointments, icon: Calendar },
          { id: 'profile', label: t.navProfile, icon: User },
        ]
      : [
          { id: 'assistant', label: t.navAssistant, icon: Mic },
          { id: 'dashboard', label: t.navDashboard, icon: Home },
          { id: 'medicines', label: t.navMedicines, icon: Pill },
          { id: 'wellness', label: t.navWellness, icon: Droplets },
          { id: 'health', label: t.navHealth, icon: Activity },
          { id: 'appointments', label: t.navAppointments, icon: Calendar },
          { id: 'sos', label: t.navSos, icon: ShieldAlert },
          { id: 'profile', label: t.navProfile, icon: User },
        ];

  const needsElderLink = isFamily && !effectiveElderId;
  let currentTab: TabId = activeTab;
  if (isFamily && currentTab === 'sos') {
    currentTab = 'dashboard';
  }
  if (needsElderLink && currentTab !== 'dashboard' && currentTab !== 'profile') {
    currentTab = 'dashboard';
  }

  return (
    <div className="relative min-h-screen text-slate-900 dark:text-slate-100 flex flex-col lg:flex-row">
      {/* Clean Background Photo Layer (no text/wordings) */}
      <div className="fixed inset-0 z-0 pointer-events-none select-none overflow-hidden">
        <img
          src="/src/assets/images/medora_clean_bg_1795712685244.jpg"
          alt=""
          aria-hidden="true"
          className="w-full h-full object-cover object-center"
        />
        <div className="absolute inset-0 bg-[#faf8f4]/80 dark:bg-[#0d1619]/76 transition-colors duration-300" />
      </div>

      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 z-20 border-r border-slate-200/80 dark:border-slate-800/80 bg-white/90 dark:bg-[#142226]/90 backdrop-blur-md p-4">
        <div className="px-3 py-3 border-b border-slate-100 dark:border-slate-800 mb-3">
          <div className="text-lg font-display font-bold text-[#0f6b73] dark:text-teal-400">
            MEDORA AI
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
            {userProfile.name} · {userProfile.role === 'elder' ? t.elderRole : t.familyRole}
          </div>
        </div>

        <nav className="flex-1 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = currentTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full min-h-[46px] px-3.5 rounded-xl flex items-center gap-3 text-sm font-semibold transition-colors ${
                  active
                    ? 'bg-[#0f6b73] text-white'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100/80 dark:hover:bg-slate-800/80'
                }`}
              >
                <Icon className="w-5 h-5 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
          <button
            type="button"
            onClick={() => handleThemeChange(isDark ? 'light' : 'dark')}
            className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium flex items-center gap-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/60"
          >
            {isDark ? (
              <Sun className="w-4 h-4 text-amber-400" />
            ) : (
              <Moon className="w-4 h-4 text-[#0f6b73]" />
            )}
            <span>
              {isDark
                ? isTa
                  ? 'பகல் முறை (Light)'
                  : 'Light Mode'
                : isTa
                  ? 'இரவு முறை (Dark)'
                  : 'Dark Mode'}
            </span>
          </button>

          <button
            type="button"
            onClick={() =>
              void updateUserProfileSettings(userProfile.uid, {
                language: userProfile.language === 'ta' ? 'en' : 'ta',
              })
            }
            className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 text-sm font-medium flex items-center gap-2.5 hover:bg-slate-50 dark:hover:bg-slate-800/60"
          >
            <Languages className="w-4 h-4 text-[#0f6b73]" />
            <span>{userProfile.language === 'ta' ? 'Switch to English' : 'தமிழில் மாற்று'}</span>
          </button>

          <button
            type="button"
            onClick={() => void signOut(auth)}
            className="w-full min-h-[44px] px-3.5 rounded-xl text-sm font-medium text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40 flex items-center gap-2.5"
          >
            <LogOut className="w-4 h-4" />
            <span>{t.signOut}</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="relative z-10 flex-1 lg:pl-64 flex flex-col min-h-screen">
        {/* Compact Mobile Top Bar */}
        <header className="lg:hidden sticky top-0 z-30 h-14 px-4 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/90 dark:bg-[#142226]/90 backdrop-blur-md flex items-center justify-between gap-2">
          <span className="font-display font-bold text-[#0f6b73] dark:text-teal-400">
            MEDORA AI
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleThemeChange(isDark ? 'light' : 'dark')}
              aria-label={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              className="min-h-[38px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-1"
            >
              {isDark ? (
                <Sun className="w-3.5 h-3.5 text-amber-400" />
              ) : (
                <Moon className="w-3.5 h-3.5 text-[#0f6b73]" />
              )}
              <span>{isDark ? 'Light' : 'Dark'}</span>
            </button>
            <button
              type="button"
              onClick={() =>
                void updateUserProfileSettings(userProfile.uid, {
                  language: userProfile.language === 'ta' ? 'en' : 'ta',
                })
              }
              className="min-h-[38px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold"
            >
              {userProfile.language === 'ta' ? 'EN' : 'தமிழ்'}
            </button>
            <button
              type="button"
              onClick={() => void signOut(auth)}
              aria-label={t.signOut}
              className="min-h-[38px] px-2.5 rounded-lg text-red-600"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Scrollable Mobile Section Strip for Secondary Tabs */}
        <div className="lg:hidden px-4 pt-3 flex gap-2 overflow-x-auto no-scrollbar">
          {navItems.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`shrink-0 min-h-[40px] px-3.5 rounded-xl text-xs font-semibold ${
                currentTab === item.id
                  ? 'bg-[#0f6b73] text-white'
                  : 'border border-slate-200/80 dark:border-slate-800/80 bg-white/90 dark:bg-[#142226]/90 backdrop-blur-md'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <main className="flex-1 max-w-6xl w-full mx-auto p-4 sm:p-6 pb-24 lg:pb-10">
          {currentTab === 'assistant' && effectiveElderId && (
            <VoiceAssistantView
              user={userProfile}
              elderId={effectiveElderId}
              snapshot={sync.snapshot}
              chatHistory={sync.chatHistory}
            />
          )}

          {currentTab === 'dashboard' && !isFamily && effectiveElderId && (
            <ElderDashboardView
              user={userProfile}
              elderId={effectiveElderId}
              workspace={sync.workspace}
              medicines={sync.medicines}
              medicineLogs={sync.medicineLogs}
              appointments={sync.appointments}
              healthRecords={sync.healthRecords}
              wellnessLogs={sync.wellnessLogs}
              emergencyAlerts={sync.emergencyAlerts}
              notifications={sync.notifications}
              onNavigate={(tab) => setActiveTab(tab as TabId)}
            />
          )}

          {currentTab === 'dashboard' && isFamily && (
            <FamilyDashboardView
              user={userProfile}
              activeElderId={effectiveElderId}
              workspace={sync.workspace}
              linkedElders={sync.linkedElders}
              medicines={sync.medicines}
              medicineLogs={sync.medicineLogs}
              appointments={sync.appointments}
              healthRecords={sync.healthRecords}
              wellnessLogs={sync.wellnessLogs}
              notifications={sync.notifications}
              onNavigate={(tab) => setActiveTab(tab as TabId)}
            />
          )}

          {currentTab === 'medicines' && effectiveElderId && (
            <MedicinesView
              user={userProfile}
              elderId={effectiveElderId}
              medicines={sync.medicines}
              medicineLogs={sync.medicineLogs}
            />
          )}

          {currentTab === 'wellness' && effectiveElderId && (
            <WellnessView
              user={userProfile}
              elderId={effectiveElderId}
              workspace={sync.workspace}
              wellnessLogs={sync.wellnessLogs}
            />
          )}

          {currentTab === 'health' && effectiveElderId && (
            <HealthView
              user={userProfile}
              elderId={effectiveElderId}
              workspace={sync.workspace}
              healthRecords={sync.healthRecords}
            />
          )}

          {currentTab === 'appointments' && effectiveElderId && (
            <AppointmentsView
              user={userProfile}
              elderId={effectiveElderId}
              appointments={sync.appointments}
            />
          )}

          {currentTab === 'sos' && !isFamily && effectiveElderId && (
            <SosMessagesView
              user={userProfile}
              elderId={effectiveElderId}
              workspace={sync.workspace}
              emergencyContacts={sync.emergencyContacts}
              emergencyAlerts={sync.emergencyAlerts}
              messages={sync.messages}
            />
          )}

          {currentTab === 'profile' && (
            <ProfileView
              user={userProfile}
              invites={sync.invites}
              linkedFamily={sync.linkedFamily}
            />
          )}
        </main>

        {/* Compact Floating SOS Shortcut Button (Elder Only, Bottom-Right) */}
        {!isFamily && effectiveElderId && currentTab !== 'sos' && (
          <button
            type="button"
            onClick={() => setActiveTab('sos')}
            aria-label={t.navSos}
            title={t.navSos}
            className="fixed bottom-20 right-4 lg:bottom-6 lg:right-6 z-40 w-14 h-14 rounded-full bg-red-600 hover:bg-red-700 active:scale-95 text-white shadow-lg ring-2 ring-white/90 dark:ring-[#0d1619]/90 flex flex-col items-center justify-center gap-0.5 transition-transform focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-red-300"
          >
            <ShieldAlert className="w-5 h-5 shrink-0" />
            <span className="text-[10px] font-bold leading-none tracking-wide">SOS</span>
          </button>
        )}

        {/* Mobile Bottom Tab Bar (Thumb Zone Anchor) */}
        <nav className="lg:hidden fixed bottom-0 left-0 right-0 z-40 h-16 bg-white/95 dark:bg-[#142226]/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 grid grid-cols-5 items-center">
          {(isFamily
            ? ([
                {
                  id: 'dashboard',
                  label: isTa ? 'முகப்பு' : 'Dashboard',
                  icon: Home,
                },
                { id: 'assistant', label: t.navAssistant, icon: Mic },
                { id: 'medicines', label: t.navMedicines, icon: Pill },
                { id: 'wellness', label: t.navWellness, icon: Droplets },
                { id: 'health', label: t.navHealth, icon: Activity },
              ] as const)
            : ([
                { id: 'assistant', label: t.navAssistant, icon: Mic },
                { id: 'dashboard', label: t.navDashboard, icon: Home },
                { id: 'medicines', label: t.navMedicines, icon: Pill },
                { id: 'health', label: t.navHealth, icon: Activity },
                { id: 'sos', label: 'SOS', icon: ShieldAlert },
              ] as const)
          ).map((tab) => {
            const Icon = tab.icon;
            const active = currentTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`h-full flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold ${
                  active ? 'text-[#0f6b73] dark:text-teal-400' : 'text-slate-500'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="truncate max-w-[64px]">{tab.label}</span>
              </button>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
