import React, { useState } from 'react';
import {
  Activity,
  Bell,
  Calendar,
  CheckCircle2,
  Droplets,
  Link2,
  Mic,
  Pill,
  Plus,
  Users,
  Utensils,
} from 'lucide-react';
import {
  getLocalDateStr,
  markNotificationRead,
  recordMedicineIntake,
  redeemInviteCode,
  updateUserProfileSettings,
} from '../lib/careStore';
import { getTranslations } from '../lib/i18n';
import type {
  AppointmentDoc,
  CareNotificationDoc,
  ElderWorkspace,
  FamilyLinkDoc,
  HealthRecordDoc,
  MedicineDoc,
  MedicineLogDoc,
  UserProfile,
  WellnessLogDoc,
} from '../types/medora';

interface FamilyDashboardViewProps {
  user: UserProfile;
  activeElderId: string;
  workspace: ElderWorkspace | null;
  linkedElders: FamilyLinkDoc[];
  medicines: MedicineDoc[];
  medicineLogs: MedicineLogDoc[];
  appointments: AppointmentDoc[];
  healthRecords: HealthRecordDoc[];
  wellnessLogs: WellnessLogDoc[];
  notifications: CareNotificationDoc[];
  onNavigate: (tab: string) => void;
}

export const FamilyDashboardView: React.FC<FamilyDashboardViewProps> = ({
  user,
  activeElderId,
  workspace,
  linkedElders,
  medicines,
  medicineLogs,
  appointments,
  healthRecords,
  wellnessLogs,
  notifications,
  onNavigate,
}) => {
  const t = getTranslations(user.language);
  const isTa = user.language === 'ta';

  const [showLinkForm, setShowLinkForm] = useState(false);
  const [inviteInput, setInviteInput] = useState('');
  const [relationship, setRelationship] = useState('Daughter');
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState('');
  const [linkSuccess, setLinkSuccess] = useState('');

  async function handleRedeem(e: React.FormEvent) {
    e.preventDefault();
    setLinkBusy(true);
    setLinkError('');
    setLinkSuccess('');
    try {
      const res = await redeemInviteCode({
        rawCode: inviteInput,
        familyUser: user,
        relationship,
      });
      setInviteInput('');
      setShowLinkForm(false);
      setLinkSuccess(
        isTa
          ? `${res.elderName} கணக்கு வெற்றிகரமாக இணைக்கப்பட்டது!`
          : `Successfully linked to ${res.elderName}!`,
      );
    } catch (err) {
      let msg = err instanceof Error ? err.message : 'Unable to link with invite code.';
      if (msg.startsWith('{')) {
        try {
          const parsed = JSON.parse(msg) as { error?: string };
          if (parsed.error) msg = parsed.error;
        } catch {
          // keep original message
        }
      }
      setLinkError(msg);
    } finally {
      setLinkBusy(false);
    }
  }

  const todayStr = getLocalDateStr(0);
  const todayLogs = medicineLogs.filter((l) => l.dateStr === todayStr);
  const scheduleSlots = medicines
    .filter((m) => m.active)
    .flatMap((med) =>
      med.scheduleTimes.map((time) => {
        const log = todayLogs.find((l) => l.medicineId === med.id && l.scheduledTime === time);
        return {
          med,
          time,
          status: log?.status || 'pending',
          takenAtLabel: log?.takenAtLabel || '',
        };
      }),
    )
    .sort((a, b) => a.time.localeCompare(b.time));

  const takenCount = scheduleSlots.filter((s) => s.status === 'taken').length;
  const pendingCount = scheduleSlots.filter((s) => s.status === 'pending').length;
  const missedCount = scheduleSlots.filter((s) => s.status === 'missed').length;

  const waterTodayMl = wellnessLogs
    .filter((w) => w.dateStr === todayStr && w.category === 'water')
    .reduce((sum, w) => sum + (w.waterMl || 0), 0);
  const mealsToday = wellnessLogs.filter(
    (w) => w.dateStr === todayStr && w.category === 'meal',
  );
  const waterTargetMl = workspace?.waterTargetMl || 2000;
  const waterPct = Math.min(100, Math.round((waterTodayMl / waterTargetMl) * 100));

  const latestBp = healthRecords.find((r) => r.type === 'bp');
  const latestSugar = healthRecords.find((r) => r.type === 'sugar');
  const upcomingAppts = appointments.filter((a) => a.status === 'upcoming');
  const nextAppt = upcomingAppts[0];
  const visibleNotifications = notifications.filter(
    (n) => n.category !== 'sos' && n.category !== 'family',
  );

  const elderDisplayName = workspace?.elderName || '';
  const mustShowLinkCard = !activeElderId || !workspace || showLinkForm;

  return (
    <div className="space-y-6">
      {/* Caregiver Dashboard Header */}
      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 shadow-sm">
        <div className="space-y-1.5">
          <p className="text-xs font-semibold uppercase tracking-wider text-[#0f6b73] dark:text-teal-300">
            {isTa ? 'குடும்பப் பராமரிப்பாளர் டாஷ்போர்டு' : 'Family Caregiver Dashboard'} · {user.name} · {todayStr}
          </p>
          <h2 className="text-2xl sm:text-3xl font-display font-semibold">
            {elderDisplayName
              ? isTa
                ? `${elderDisplayName} அவர்களின் நலக் கண்காணிப்பு`
                : `${elderDisplayName}’s Live Care Overview`
              : isTa
                ? 'முதியவர் கணக்கை இணைத்து கண்காணிக்கவும்'
                : 'Connect to an Elder’s Care Workspace'}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {elderDisplayName
              ? isTa
                ? 'மருந்துகள், உணவு, தண்ணீர், BP, சர்க்கரை மற்றும் மருத்துவர் சந்திப்புகள் நேரலையில் ஒத்திசைக்கப்படுகின்றன.'
                : 'Track and assist with medicines, meals, hydration, BP, blood sugar, and doctor appointments in real time.'
              : isTa
                ? 'முதியவரின் சுயவிவரத்தில் உள்ள அழைப்பு குறியீட்டைப் பயன்படுத்தி நேரலை தரவைப் பார்க்கலாம்.'
                : 'Enter the elder’s invitation code below to access medicines, wellness, vitals, appointments, and Voice AI.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {activeElderId && workspace && (
            <button
              type="button"
              onClick={() => onNavigate('assistant')}
              className="min-h-[48px] px-5 rounded-xl bg-[#0f6b73] hover:bg-[#0c565d] text-white font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-colors"
            >
              <Mic className="w-4 h-4" />
              <span>{isTa ? 'குரல் AI' : 'Voice AI'}</span>
            </button>
          )}

          {activeElderId && workspace && (
            <button
              type="button"
              onClick={() => setShowLinkForm((prev) => !prev)}
              className="min-h-[48px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition-colors"
            >
              <Plus className="w-4 h-4 text-[#0f6b73]" />
              <span>{isTa ? 'வேறு முதியவர் இணை' : 'Link Elder Code'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Linked Elders Switcher (when 1+ elders are connected) */}
      {linkedElders.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1.5 mr-2">
            <Users className="w-4 h-4 text-[#0f6b73]" />
            <span>{isTa ? 'முதியவர் தேர்வு:' : 'Monitoring:'}</span>
          </span>
          {linkedElders.map((link) => (
            <button
              key={link.id}
              type="button"
              onClick={() =>
                void updateUserProfileSettings(user.uid, { activeElderId: link.elderId })
              }
              className={`min-h-[42px] px-4 rounded-xl text-sm font-semibold whitespace-nowrap shrink-0 transition-colors ${
                activeElderId === link.elderId
                  ? 'bg-[#0f6b73] text-white'
                  : 'border border-slate-300 dark:border-slate-700 bg-white/90 dark:bg-[#142226]/90 backdrop-blur-md hover:border-[#0f6b73]'
              }`}
            >
              {link.elderName} · {link.relationship}
            </button>
          ))}
        </div>
      )}

      {linkSuccess && (
        <p className="text-sm text-emerald-700 dark:text-emerald-300 bg-emerald-50/95 dark:bg-emerald-950/50 border border-emerald-200 dark:border-emerald-900 p-3.5 rounded-xl">
          {linkSuccess}
        </p>
      )}

      {/* Link Elder via Invite Code Card */}
      {mustShowLinkCard && (
        <form
          onSubmit={(e) => void handleRedeem(e)}
          className="rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-6 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-xl font-display font-semibold flex items-center gap-2">
              <Link2 className="w-5 h-5 text-[#0f6b73]" />
              <span>{t.linkElder}</span>
            </h3>
            {activeElderId && workspace && (
              <button
                type="button"
                onClick={() => setShowLinkForm(false)}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
              >
                {isTa ? 'மூடு' : 'Close'}
              </button>
            )}
          </div>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {isTa
              ? 'முதியவரின் சுயவிவரத்தில் உருவாக்கப்பட்ட அழைப்பு குறியீட்டை (எ.கா. MDR4K9P2) உள்ளிட்டு இணையலாம்.'
              : 'Enter the invitation code generated in the elder’s Profile settings (e.g., MDR4K9P2).'}
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input
              type="text"
              required
              value={inviteInput}
              onChange={(e) => setInviteInput(e.target.value.toUpperCase())}
              placeholder="MDRXXXXXX"
              className="min-h-[48px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] font-mono-num uppercase tracking-wider"
            />
            <input
              type="text"
              required
              value={relationship}
              onChange={(e) => setRelationship(e.target.value)}
              placeholder={isTa ? 'உறவு (மகள் / மகன்)' : 'Relationship (Daughter / Son)'}
              className="min-h-[48px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
            />
            <button
              type="submit"
              disabled={linkBusy}
              className="min-h-[48px] px-5 rounded-xl bg-[#0f6b73] text-white font-semibold disabled:opacity-50"
            >
              {linkBusy ? (isTa ? 'இணைக்கிறது...' : 'Linking...') : t.linkElder}
            </button>
          </div>

          {linkError && (
            <p className="text-sm text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/40 p-3 rounded-xl">
              {linkError}
            </p>
          )}
        </form>
      )}

      {/* Caregiver Summary KPIs & Live Panels */}
      {activeElderId && workspace && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <button
              type="button"
              onClick={() => onNavigate('medicines')}
              className="text-left rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-5 space-y-2 hover:border-[#0f6b73] transition-colors"
            >
              <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                <span className="text-sm font-medium">{t.todayMedicines}</span>
                <Pill className="w-5 h-5 text-[#0f6b73]" />
              </div>
              <div className="text-3xl font-bold font-mono-num">
                {takenCount}/{scheduleSlots.length}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {pendingCount} {t.pending} · {missedCount} {t.missed}
              </p>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('wellness')}
              className="text-left rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-5 space-y-2 hover:border-[#0f6b73] transition-colors"
            >
              <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                <span className="text-sm font-medium">{t.hydrationToday}</span>
                <Droplets className="w-5 h-5 text-sky-600" />
              </div>
              <div className="text-3xl font-bold font-mono-num">
                {waterTodayMl} <span className="text-base font-normal">/ {waterTargetMl} ml</span>
              </div>
              <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                <div className="h-full bg-sky-600" style={{ width: `${waterPct}%` }} />
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-1">
                <Utensils className="w-3.5 h-3.5 text-emerald-600" />
                <span>
                  {isTa
                    ? `இன்றைய உணவுப் பதிவுகள்: ${mealsToday.length}`
                    : `Meals logged today: ${mealsToday.length}`}
                </span>
              </p>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('health')}
              className="text-left rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-5 space-y-2 hover:border-[#0f6b73] transition-colors"
            >
              <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                <span className="text-sm font-medium">{t.latestVitals}</span>
                <Activity className="w-5 h-5 text-amber-600" />
              </div>
              <div className="text-xl font-bold font-mono-num">
                {latestBp ? `${latestBp.systolic}/${latestBp.diastolic} mmHg` : '--/-- mmHg'}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-mono-num">
                {isTa ? 'சர்க்கரை: ' : 'Sugar: '}
                {latestSugar ? `${latestSugar.sugarMgDl} mg/dL` : '--'}
              </p>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('appointments')}
              className="text-left rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-5 space-y-2 hover:border-[#0f6b73] transition-colors"
            >
              <div className="flex items-center justify-between text-slate-500 dark:text-slate-400">
                <span className="text-sm font-medium">{t.nextAppointment}</span>
                <Calendar className="w-5 h-5 text-[#0f6b73]" />
              </div>
              <div className="text-base font-semibold truncate">
                {nextAppt ? nextAppt.doctorName : isTa ? 'பதிவு இல்லை' : 'None scheduled'}
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-mono-num">
                {nextAppt
                  ? `${nextAppt.dateStr} · ${nextAppt.timeStr}`
                  : isTa
                    ? 'சந்திப்பு சேர்க்கலாம்'
                    : 'Schedule anytime'}
              </p>
            </button>
          </div>

          {/* Detailed Two-Column Caregiver Monitoring Workspace */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left Column: Medication Tracking & Meals */}
            <div className="lg:col-span-7 space-y-6">
              <div className="rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-display font-semibold">{t.todayMedicines}</h3>
                  <button
                    type="button"
                    onClick={() => onNavigate('medicines')}
                    className="text-sm font-semibold text-[#0f6b73] dark:text-teal-300 hover:underline whitespace-nowrap shrink-0"
                  >
                    {isTa ? 'மருந்துகளை நிர்வகி' : 'Manage Medicines'}
                  </button>
                </div>

                {scheduleSlots.length === 0 ? (
                  <p className="py-6 text-center text-sm text-slate-500">
                    {isTa ? 'மருந்து அட்டவணை இன்னும் சேர்க்கப்படவில்லை.' : 'No medicines scheduled yet.'}
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {scheduleSlots.map((slot) => (
                      <div
                        key={`${slot.med.id}_${slot.time}`}
                        className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div>
                          <div className="font-semibold text-base">
                            {slot.med.name}{' '}
                            <span className="text-sm font-normal text-slate-500">· {slot.med.dosage}</span>
                          </div>
                          <div className="text-xs text-slate-500 font-mono-num mt-0.5">
                            {slot.time}
                            {slot.med.notes ? ` · ${slot.med.notes}` : ''}
                          </div>
                        </div>

                        {slot.status === 'pending' ? (
                          <div className="flex gap-2">
                            <button
                              type="button"
                              onClick={() =>
                                void recordMedicineIntake({
                                  elderId: activeElderId,
                                  recordedBy: user.uid,
                                  medicineId: slot.med.id,
                                  medicineName: slot.med.name,
                                  scheduledTime: slot.time,
                                  status: 'taken',
                                })
                              }
                              className="min-h-[40px] px-3.5 rounded-xl bg-[#0f6b73] text-white text-xs font-semibold whitespace-nowrap shrink-0"
                            >
                              {t.markTaken}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void recordMedicineIntake({
                                  elderId: activeElderId,
                                  recordedBy: user.uid,
                                  medicineId: slot.med.id,
                                  medicineName: slot.med.name,
                                  scheduledTime: slot.time,
                                  status: 'missed',
                                })
                              }
                              className="min-h-[40px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-medium whitespace-nowrap shrink-0"
                            >
                              {t.markMissed}
                            </button>
                          </div>
                        ) : (
                          <span
                            className={`text-sm font-semibold inline-flex items-center gap-1.5 ${
                              slot.status === 'taken'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-red-600 dark:text-red-400'
                            }`}
                          >
                            <CheckCircle2 className="w-4 h-4" />
                            {slot.status === 'taken' ? t.taken : t.missed}
                            {slot.takenAtLabel ? ` (${slot.takenAtLabel})` : ''}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-6 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-display font-semibold flex items-center gap-2">
                    <Utensils className="w-5 h-5 text-emerald-600" />
                    <span>{isTa ? 'இன்றைய உணவுப் பதிவுகள்' : 'Today’s Meals & Nutrition'}</span>
                  </h3>
                  <button
                    type="button"
                    onClick={() => onNavigate('wellness')}
                    className="text-sm font-semibold text-[#0f6b73] dark:text-teal-300 hover:underline whitespace-nowrap shrink-0"
                  >
                    {isTa ? 'உணவு & நீர்' : 'Open Food & Water'}
                  </button>
                </div>

                {mealsToday.length === 0 ? (
                  <p className="text-sm text-slate-500">
                    {isTa ? 'இன்னும் உணவு பதிவு செய்யப்படவில்லை.' : 'No meals logged yet today.'}
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {mealsToday.slice(0, 5).map((m) => (
                      <div key={m.id} className="py-2.5 text-sm flex items-center justify-between gap-2">
                        <span className="truncate">{m.description || m.mealType || 'Meal logged'}</span>
                        <span className="text-xs text-slate-500 font-mono-num capitalize shrink-0">
                          {m.mealType !== 'none' ? m.mealType : m.reminderTime || m.dateStr}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Right Column: Upcoming Appointments & Care Notifications */}
            <div className="lg:col-span-5 space-y-6">
              <div className="rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-6 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-display font-semibold flex items-center gap-2">
                    <Calendar className="w-5 h-5 text-[#0f6b73]" />
                    <span>{isTa ? 'வரவிருக்கும் சந்திப்புகள்' : 'Upcoming Appointments'}</span>
                  </h3>
                  <button
                    type="button"
                    onClick={() => onNavigate('appointments')}
                    className="text-sm font-semibold text-[#0f6b73] dark:text-teal-300 hover:underline whitespace-nowrap shrink-0"
                  >
                    {isTa ? 'அனைத்தும்' : 'Manage'}
                  </button>
                </div>

                {upcomingAppts.length === 0 ? (
                  <p className="text-sm text-slate-500">
                    {isTa ? 'சந்திப்புகள் எதுவும் இல்லை.' : 'No upcoming doctor appointments.'}
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {upcomingAppts.slice(0, 4).map((appt) => (
                      <div key={appt.id} className="py-2.5 text-sm flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-semibold truncate">{appt.doctorName}</div>
                          {appt.specialty && (
                            <div className="text-xs text-slate-500 truncate">{appt.specialty}</div>
                          )}
                        </div>
                        <span className="text-xs text-slate-500 font-mono-num shrink-0">
                          {appt.dateStr} · {appt.timeStr}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-display font-semibold flex items-center gap-2">
                    <Bell className="w-5 h-5 text-[#0f6b73]" />
                    <span>{isTa ? 'நல அறிவிப்புகள்' : 'Care Updates'}</span>
                  </h3>
                </div>

                {visibleNotifications.length === 0 ? (
                  <p className="py-6 text-center text-sm text-slate-500">
                    {isTa ? 'புதிய அறிவிப்புகள் இல்லை.' : 'No care updates yet.'}
                  </p>
                ) : (
                  <div className="space-y-3 max-h-[300px] overflow-y-auto">
                    {visibleNotifications.slice(0, 8).map((n) => (
                      <div
                        key={n.id}
                        className={`p-3.5 rounded-xl border text-sm ${
                          n.isRead
                            ? 'border-slate-200 dark:border-slate-800 opacity-70'
                            : 'border-[#0f6b73]/40 bg-[#0f6b73]/5'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="font-semibold">{n.title}</span>
                          {!n.isRead && (
                            <button
                              type="button"
                              onClick={() => void markNotificationRead(activeElderId, n.id)}
                              className="text-xs text-[#0f6b73] hover:underline shrink-0"
                            >
                              {isTa ? 'படித்தேன்' : 'Mark read'}
                            </button>
                          )}
                        </div>
                        <p className="text-slate-600 dark:text-slate-300 mt-1">{n.body}</p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
