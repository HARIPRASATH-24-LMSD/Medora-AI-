import React, { useState } from 'react';
import { Check, Copy, KeyRound, Moon, Sun, Trash2, User } from 'lucide-react';
import {
  generateInviteCode,
  removeFamilyLink,
  revokeInviteCode,
  updateElderWorkspaceSettings,
  updateUserProfileSettings,
} from '../lib/careStore';
import { getTranslations } from '../lib/i18n';
import type {
  AppLanguage,
  FamilyLinkDoc,
  InviteCodeDoc,
  TtsVoice,
  UserProfile,
} from '../types/medora';

interface ProfileViewProps {
  user: UserProfile;
  invites: InviteCodeDoc[];
  linkedFamily: FamilyLinkDoc[];
}

export const ProfileView: React.FC<ProfileViewProps> = ({ user, invites, linkedFamily }) => {
  const t = getTranslations(user.language);
  const isTa = user.language === 'ta';

  const [nameInput, setNameInput] = useState(user.name);
  const [savedFlag, setSavedFlag] = useState(false);
  const [generatingCode, setGeneratingCode] = useState(false);
  const [copiedCode, setCopiedCode] = useState('');

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!nameInput.trim()) return;
    await updateUserProfileSettings(user.uid, { name: nameInput.trim() });
    if (user.role === 'elder') {
      await updateElderWorkspaceSettings(user.uid, { elderName: nameInput.trim() });
    }
    setSavedFlag(true);
    setTimeout(() => setSavedFlag(false), 2000);
  }

  async function handleGenerateInvite() {
    setGeneratingCode(true);
    try {
      await generateInviteCode(user.uid, user.name);
    } finally {
      setGeneratingCode(false);
    }
  }

  async function handleCopy(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      setTimeout(() => setCopiedCode(''), 2000);
    } catch {
      // Clipboard fallback ignored
    }
  }

  return (
    <div className="space-y-6">
      {/* Account & Preferences */}
      <form
        onSubmit={(e) => void handleSaveProfile(e)}
        className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#142226] p-6 space-y-5"
      >
        <h2 className="text-xl font-display font-semibold flex items-center gap-2">
          <User className="w-5 h-5 text-[#0f6b73]" />
          <span>{isTa ? 'சுயவிவரம் & விருப்பங்கள்' : 'Profile & Accessibility Settings'}</span>
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label className="block text-sm font-medium mb-1">{isTa ? 'பெயர்' : 'Display Name'}</label>
            <input
              type="text"
              required
              value={nameInput}
              onChange={(e) => setNameInput(e.target.value)}
              className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
            />
          </div>

          <div>
            <label className="block text-sm font-medium mb-1">{isTa ? 'மொழி' : 'Language'}</label>
            <select
              value={user.language}
              onChange={(e) => {
                const lang = e.target.value as AppLanguage;
                void updateUserProfileSettings(user.uid, { language: lang });
              }}
              className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
            >
              <option value="ta">தமிழ் (Tamil)</option>
              <option value="en">English</option>
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium mb-1">
              {isTa ? 'குரல் தேர்வு (TTS)' : 'Assistant Voice'}
            </label>
            <select
              value={user.ttsVoice}
              onChange={(e) =>
                void updateUserProfileSettings(user.uid, { ttsVoice: e.target.value as TtsVoice })
              }
              className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
            >
              <option value="Kore">Kore (Warm)</option>
              <option value="Zephyr">Zephyr (Gentle)</option>
              <option value="Puck">Puck (Clear)</option>
              <option value="Charon">Charon (Deep)</option>
              <option value="Fenrir">Fenrir (Steady)</option>
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="submit"
            className="min-h-[46px] px-5 rounded-xl bg-[#0f6b73] text-white font-semibold"
          >
            {savedFlag ? (isTa ? 'சேமிக்கப்பட்டது!' : 'Saved!') : isTa ? 'பெயரை சேமி' : 'Save Name'}
          </button>

          <button
            type="button"
            onClick={() =>
              void updateUserProfileSettings(user.uid, {
                theme: user.theme === 'dark' ? 'light' : 'dark',
              })
            }
            className="min-h-[46px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-semibold inline-flex items-center gap-2"
          >
            {user.theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            <span>{user.theme === 'dark' ? 'Light Theme' : 'Dark Theme'}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              void updateUserProfileSettings(user.uid, {
                role: user.role === 'elder' ? 'family' : 'elder',
              })
            }
            className="min-h-[46px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-medium"
          >
            {isTa
              ? `பங்கு மாற்று (தற்போது: ${user.role})`
              : `Switch Role (Current: ${user.role})`}
          </button>
        </div>
      </form>

      {/* Elder Invite Code Management */}
      {user.role === 'elder' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#142226] p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-lg font-display font-semibold flex items-center gap-2">
                <KeyRound className="w-5 h-5 text-[#0f6b73]" />
                <span>{t.inviteCodeTitle}</span>
              </h3>
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-0.5">
                {isTa
                  ? 'ஒவ்வொரு குடும்ப உறுப்பினருக்கும் தனிப்பட்ட அழைப்பு குறியீட்டை உருவாக்கிப் பகிரவும் (7 நாட்கள் செல்லுபடியாகும்).'
                  : 'Generate a secure single-use invitation code (valid 7 days) to link a family member on any device.'}
              </p>
            </div>
            <button
              type="button"
              disabled={generatingCode}
              onClick={() => void handleGenerateInvite()}
              className="min-h-[48px] px-5 rounded-xl bg-[#0f6b73] text-white font-semibold shrink-0 disabled:opacity-50"
            >
              {t.generateInvite}
            </button>
          </div>

          {invites.length > 0 && (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {invites.slice(0, 8).map((inv) => (
                <div
                  key={inv.id}
                  className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm"
                >
                  <div className="flex items-center gap-3">
                    <span className="font-mono-num font-bold text-base tracking-wider">
                      {inv.code}
                    </span>
                    <span className="text-xs text-slate-500">
                      {inv.status === 'active'
                        ? 'Active'
                        : inv.status === 'used'
                          ? `Used by ${inv.usedByName}`
                          : 'Revoked'}
                    </span>
                  </div>

                  {inv.status === 'active' && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => void handleCopy(inv.code)}
                        className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-1"
                      >
                        {copiedCode === inv.code ? (
                          <>
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                            Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" />
                            Copy
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void revokeInviteCode(inv.code)}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold text-red-600 border border-red-200 dark:border-red-900"
                      >
                        Revoke
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Authorized Family Members */}
          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
            <h4 className="font-semibold text-sm uppercase tracking-wider text-slate-500">
              {isTa ? 'இணைக்கப்பட்ட குடும்ப உறுப்பினர்கள்' : 'Linked Family Caregivers'}
            </h4>
            {linkedFamily.length === 0 ? (
              <p className="text-sm text-slate-500">
                {isTa ? 'இன்னும் குடும்ப உறுப்பினர்கள் இணையவில்லை.' : 'No family members linked yet.'}
              </p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {linkedFamily.map((member) => (
                  <div key={member.id} className="py-3 flex items-center justify-between text-sm">
                    <div>
                      <span className="font-semibold">{member.familyName}</span>
                      <span className="text-slate-500 ml-2">
                        · {member.relationship} ({member.familyEmail})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void removeFamilyLink(member.id)}
                      className="px-3 py-1.5 rounded-lg text-xs font-semibold text-red-600 border border-red-200 dark:border-red-900 inline-flex items-center gap-1"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      {isTa ? 'நீக்கு' : 'Remove'}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
