import React, { useState } from 'react';
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signInWithPopup,
  updateProfile,
} from 'firebase/auth';
import { HeartHandshake, Languages, Mic, Moon, ShieldCheck, Sun, Users } from 'lucide-react';
import { auth, googleProvider } from '../lib/firebase';
import type { AppLanguage, AppTheme, UserRole } from '../types/medora';

interface AuthScreenProps {
  selectedRole: UserRole;
  onRoleChange: (role: UserRole) => void;
  selectedLanguage: AppLanguage;
  onLanguageChange: (lang: AppLanguage) => void;
  theme: AppTheme;
  onThemeChange: (theme: AppTheme) => void;
  verificationPendingEmail?: string | null;
  onResendVerification?: () => Promise<void>;
  onSignOut?: () => Promise<void>;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  selectedRole,
  onRoleChange,
  selectedLanguage,
  onLanguageChange,
  theme,
  onThemeChange,
  verificationPendingEmail,
  onResendVerification,
  onSignOut,
}) => {
  const [mode, setMode] = useState<'signin' | 'register'>('signin');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');

  async function handleGoogleAuth() {
    setBusy(true);
    setErrorMsg('');
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Google sign-in failed. Please allow popups and try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleEmailSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrorMsg('');
    setInfoMsg('');
    try {
      if (mode === 'register') {
        if (!name.trim()) {
          throw new Error('Please enter your full name.');
        }
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        await updateProfile(cred.user, { displayName: name.trim() });
        await sendEmailVerification(cred.user);
        setInfoMsg('Verification email sent. Please verify your email address to activate cloud sync.');
      } else {
        await signInWithEmailAndPassword(auth, email.trim(), password);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Authentication failed.';
      if (msg.includes('auth/operation-not-allowed')) {
        setErrorMsg(
          'Email/Password sign-in is not yet enabled in Firebase Console. Please use "Continue with Google" below, or enable Email/Password provider in Firebase Authentication settings.',
        );
      } else {
        setErrorMsg(msg);
      }
    } finally {
      setBusy(false);
    }
  }

  const isTa = selectedLanguage === 'ta';
  const isDark = theme === 'dark';

  const backgroundLayer = (
    <div className="fixed inset-0 z-0 pointer-events-none select-none overflow-hidden">
      <img
        src="/src/assets/images/medora_clean_bg_1795712685244.jpg"
        alt=""
        aria-hidden="true"
        className="w-full h-full object-cover object-center"
      />
      <div className="absolute inset-0 bg-[#faf8f4]/80 dark:bg-[#0d1619]/76 transition-colors duration-300" />
    </div>
  );

  if (verificationPendingEmail) {
    return (
      <div className="relative min-h-screen flex items-center justify-center p-6 text-slate-900 dark:text-slate-100">
        {backgroundLayer}
        <div className="relative z-10 max-w-md w-full rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-8 space-y-5 shadow-lg">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-2xl font-display font-semibold">Verify Your Email</h2>
            <button
              type="button"
              onClick={() => onThemeChange(isDark ? 'light' : 'dark')}
              aria-label={isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
              className="min-h-[40px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 bg-white/80 dark:bg-[#0f191d]/80"
            >
              {isDark ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-[#0f6b73]" />}
              <span>{isDark ? 'Light' : 'Dark'}</span>
            </button>
          </div>
          <p className="text-base text-slate-600 dark:text-slate-300">
            We sent a verification link to <strong>{verificationPendingEmail}</strong>. Verify your
            email to protect your care records, then refresh this page.
          </p>
          <div className="flex flex-wrap gap-3">
            {onResendVerification && (
              <button
                type="button"
                onClick={() => void onResendVerification()}
                className="min-h-[48px] px-5 rounded-xl bg-[#0f6b73] text-white font-semibold"
              >
                Resend Verification Email
              </button>
            )}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[48px] px-5 rounded-xl border border-slate-300 dark:border-slate-700 font-semibold"
            >
              I Verified — Continue
            </button>
            {onSignOut && (
              <button
                type="button"
                onClick={() => void onSignOut()}
                className="min-h-[48px] px-4 rounded-xl text-slate-500 hover:underline"
              >
                Sign Out
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative min-h-screen flex flex-col justify-center py-10 px-4 sm:px-6 text-slate-900 dark:text-slate-100">
      {backgroundLayer}
      <div className="relative z-10 max-w-5xl mx-auto w-full grid grid-cols-1 lg:grid-cols-12 gap-8 items-center">
        {/* Left Editorial Hero */}
        <div className="lg:col-span-6 space-y-6">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-bold tracking-widest uppercase text-[#0f6b73] dark:text-teal-300">
              MEDORA AI
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onThemeChange(isDark ? 'light' : 'dark')}
                className="min-h-[44px] px-3.5 rounded-xl border border-slate-300/80 dark:border-slate-700/80 text-sm font-medium inline-flex items-center gap-2 bg-white/90 dark:bg-[#142226]/90 backdrop-blur-md"
              >
                {isDark ? (
                  <Sun className="w-4 h-4 text-amber-400" />
                ) : (
                  <Moon className="w-4 h-4 text-[#0f6b73]" />
                )}
                <span>
                  {isDark ? (isTa ? 'பகல்' : 'Light') : isTa ? 'இரவு' : 'Dark'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => onLanguageChange(isTa ? 'en' : 'ta')}
                className="min-h-[44px] px-3.5 rounded-xl border border-slate-300/80 dark:border-slate-700/80 text-sm font-medium inline-flex items-center gap-2 bg-white/90 dark:bg-[#142226]/90 backdrop-blur-md"
              >
                <Languages className="w-4 h-4 text-[#0f6b73] dark:text-teal-300" />
                {isTa ? 'English' : 'தமிழ்'}
              </button>
            </div>
          </div>

          <h1 className="text-4xl sm:text-5xl font-display font-semibold leading-tight text-slate-900 dark:text-white">
            {isTa
              ? 'தமிழ் குரல்வழி முதியோர் பராமரிப்பு'
              : 'Dignified Elderly Care with Tamil Voice AI'}
          </h1>

          <p className="text-lg text-slate-700 dark:text-slate-200 leading-relaxed">
            {isTa
              ? 'மருந்து நினைவூட்டல்கள், BP மற்றும் சர்க்கரை கண்காணிப்பு, உணவு & தண்ணீர் பதிவுகள், மற்றும் குடும்பத்தினருடன் நேரடி இணைப்பு — எல்லா சாதனங்களிலும்.'
              : 'Speak naturally in Tamil, English, or Tanglish to manage medicines, track meals & hydration, monitor BP and blood sugar, and stay synced with family across every device.'}
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
            <div className="rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-4 flex gap-3">
              <Mic className="w-6 h-6 text-[#0f6b73] shrink-0" />
              <div>
                <h3 className="font-semibold text-sm">
                  {isTa ? 'இயல்பான தமிழ் குரல் AI' : 'Natural Tamil Voice AI'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {isTa
                    ? 'தமிழ், English & Tanglish புரிந்து கொண்டு குரலில் பதிலளிக்கும்'
                    : 'Understands Tamil, English & Tanglish and replies aloud'}
                </p>
              </div>
            </div>
            <div className="rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-4 flex gap-3">
              <Users className="w-6 h-6 text-[#0f6b73] shrink-0" />
              <div>
                <h3 className="font-semibold text-sm">
                  {isTa ? 'பல சாதன குடும்ப இணைப்பு' : 'Multi-Device Family Sync'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {isTa
                    ? 'அழைப்பு குறியீடு மூலம் குடும்பத்தினர் உடனே இணையலாம்'
                    : 'Real-time cloud sync across elder & caregiver phones'}
                </p>
              </div>
            </div>
            <div className="rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-4 flex gap-3">
              <HeartHandshake className="w-6 h-6 text-[#0f6b73] shrink-0" />
              <div>
                <h3 className="font-semibold text-sm">
                  {isTa ? 'மருந்து, உணவு, BP & சர்க்கரை' : 'Meds, Meals & Vitals'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {isTa
                    ? 'தினசரி அட்டவணை & எச்சரிக்கை வரம்புகள்'
                    : 'Configurable thresholds & instant warning alerts'}
                </p>
              </div>
            </div>
            <div className="rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-4 flex gap-3">
              <ShieldCheck className="w-6 h-6 text-[#0f6b73] shrink-0" />
              <div>
                <h3 className="font-semibold text-sm">
                  {isTa ? 'பாதுகாப்பான கிளவுட்' : 'Zero-Trust Cloud Security'}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {isTa
                    ? 'Firebase அங்கீகாரம் & பாதுகாக்கப்பட்ட தரவுகள்'
                    : 'Verified Firebase Auth & strict role-based access'}
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Right Sign-In Card */}
        <div className="lg:col-span-6 rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-6 sm:p-8 shadow-lg space-y-6">
          {/* Role Selection */}
          <div className="space-y-2">
            <label className="block text-sm font-semibold text-slate-700 dark:text-slate-300">
              {isTa ? 'உங்கள் பங்கு (Role)' : 'I am signing in as'}
            </label>
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => onRoleChange('elder')}
                className={`min-h-[52px] px-4 rounded-xl border text-sm font-semibold transition-colors ${
                  selectedRole === 'elder'
                    ? 'border-[#0f6b73] bg-[#0f6b73]/10 text-[#0f6b73] dark:text-teal-300'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                }`}
              >
                {isTa ? 'முதியவர் (Elder)' : 'Elder User'}
              </button>
              <button
                type="button"
                onClick={() => onRoleChange('family')}
                className={`min-h-[52px] px-4 rounded-xl border text-sm font-semibold transition-colors ${
                  selectedRole === 'family'
                    ? 'border-[#0f6b73] bg-[#0f6b73]/10 text-[#0f6b73] dark:text-teal-300'
                    : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                }`}
              >
                {isTa ? 'குடும்ப உறுப்பினர் (Family)' : 'Family Caregiver'}
              </button>
            </div>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleGoogleAuth()}
            className="w-full min-h-[52px] rounded-xl bg-[#0f6b73] hover:bg-[#0c565d] text-white font-semibold text-base flex items-center justify-center gap-3 transition-colors disabled:opacity-50"
          >
            <span>{isTa ? 'Google கணக்குடன் தொடரவும்' : 'Continue with Google'}</span>
          </button>

          <div className="relative flex py-1 items-center">
            <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
            <span className="shrink mx-3 text-xs uppercase text-slate-400">
              {isTa ? 'அல்லது மின்னஞ்சல்' : 'or email'}
            </span>
            <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
          </div>

          <div className="flex gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
            <button
              type="button"
              onClick={() => {
                setMode('signin');
                setErrorMsg('');
              }}
              className={`px-3 py-1.5 text-sm font-semibold rounded-lg ${
                mode === 'signin'
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                  : 'text-slate-500'
              }`}
            >
              {isTa ? 'உள்நுழை' : 'Sign In'}
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setErrorMsg('');
              }}
              className={`px-3 py-1.5 text-sm font-semibold rounded-lg ${
                mode === 'register'
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                  : 'text-slate-500'
              }`}
            >
              {isTa ? 'புதிய கணக்கு' : 'Create Account'}
            </button>
          </div>

          <form onSubmit={(e) => void handleEmailSubmit(e)} className="space-y-4">
            {mode === 'register' && (
              <div>
                <label className="block text-sm font-medium mb-1">
                  {isTa ? 'பெயர்' : 'Full Name'}
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={isTa ? 'எ.கா. லட்சுமி அம்மா' : 'e.g. Lakshmi Devi'}
                  className="w-full min-h-[48px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
                />
              </div>
            )}
            <div>
              <label className="block text-sm font-medium mb-1">
                {isTa ? 'மின்னஞ்சல்' : 'Email Address'}
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@example.com"
                className="w-full min-h-[48px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
              />
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">
                {isTa ? 'கடவுச்சொல்' : 'Password'}
              </label>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full min-h-[48px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
              />
            </div>

            {errorMsg && (
              <p className="text-sm text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 p-3 rounded-xl">
                {errorMsg}
              </p>
            )}
            {infoMsg && (
              <p className="text-sm text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 p-3 rounded-xl">
                {infoMsg}
              </p>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full min-h-[48px] rounded-xl border border-slate-300 dark:border-slate-700 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
            >
              {mode === 'register'
                ? isTa
                  ? 'கணக்கு உருவாக்கு'
                  : 'Register with Email'
                : isTa
                  ? 'மின்னஞ்சல் மூலம் உள்நுழை'
                  : 'Sign In with Email'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
