import React from 'react';
import {
  Activity,
  Bell,
  Calendar,
  CheckCircle2,
  Droplets,
  Mic,
  Pill,
  ShieldAlert,
  Utensils,
} from 'lucide-react';
import {
  getLocalDateStr,
  markNotificationRead,
  recordMedicineIntake,
} from '../lib/careStore';
import { getTranslations } from '../lib/i18n';
import type {
  AppointmentDoc,
  CareNotificationDoc,
  ElderWorkspace,
  EmergencyAlertDoc,
  HealthRecordDoc,
  MedicineDoc,
  MedicineLogDoc,
  UserProfile,
  WellnessLogDoc,
} from '../types/medora';

interface ElderDashboardViewProps {
  user: UserProfile;
  elderId: string;
  workspace: ElderWorkspace | null;
  medicines: MedicineDoc[];
  medicineLogs: MedicineLogDoc[];
  appointments: AppointmentDoc[];
  healthRecords: HealthRecordDoc[];
  wellnessLogs: WellnessLogDoc[];
  emergencyAlerts: EmergencyAlertDoc[];
  notifications: CareNotificationDoc[];
  onNavigate: (tab: string) => void;
}

export const ElderDashboardView: React.FC<ElderDashboardViewProps> = ({
  user,
  elderId,
  workspace,
  medicines,
  medicineLogs,
  appointments,
  healthRecords,
  wellnessLogs,
  emergencyAlerts,
  notifications,
  onNavigate,
}) => {
  const t = getTranslations(user.language);
  const isTa = user.language === 'ta';
  const elderDisplayName = workspace?.elderName || user.name;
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
  const nextAppt = appointments.find((a) => a.status === 'upcoming');
  const activeAlerts = emergencyAlerts.filter((a) => a.status === 'active');

  return (
    <div className="space-y-6">
      {/* Elder Hero Banner with Voice AI & Emergency SOS Actions */}
      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4 shadow-sm">
        <div className="space-y-1.5">
          <p className="text-xs font-semibold uppercase tracking-wider text-[#0f6b73] dark:text-teal-300">
            {isTa ? 'முதியவர் நல முகப்பு' : 'My Care Dashboard'} · {elderDisplayName} · {todayStr}
          </p>
          <h2 className="text-2xl sm:text-3xl font-display font-semibold">
            {isTa
              ? `வணக்கம் ${user.name}! இன்று நலமாக உள்ளீர்களா?`
              : `Hello ${user.name}, here is your care plan today`}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {isTa
              ? 'தமிழ் குரல் உதவியாளருடன் பேசலாம், மருந்துகளைப் பதிவு செய்யலாம் அல்லது அவசர உதவி (SOS) அனுப்பலாம்.'
              : 'Speak naturally in Tamil, English, or Tanglish, track today’s medicines, or reach emergency help immediately.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('assistant')}
            className="min-h-[54px] px-6 rounded-xl bg-[#0f6b73] hover:bg-[#0c565d] text-white font-semibold inline-flex items-center justify-center gap-2.5 whitespace-nowrap shrink-0 transition-colors"
          >
            <Mic className="w-5 h-5" />
            <span>{isTa ? 'தமிழில் பேசவும் (Voice AI)' : 'Talk to MEDORA'}</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('sos')}
            className="min-h-[54px] px-5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-colors"
          >
            <ShieldAlert className="w-5 h-5" />
            <span>{isTa ? 'அவசர உதவி (SOS)' : 'SOS & Messages'}</span>
          </button>
        </div>
      </div>

      {/* Active Emergency Banner if any */}
      {activeAlerts.length > 0 && (
        <div className="rounded-2xl border border-red-300 dark:border-red-900 bg-red-50/95 dark:bg-red-950/60 backdrop-blur-md p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <ShieldAlert className="w-6 h-6 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
            <div>
              <h3 className="font-semibold text-red-900 dark:text-red-200">
                {isTa
                  ? `${activeAlerts.length} அவசர / சுகாதார எச்சரிக்கை உள்ளது`
                  : `${activeAlerts.length} Active Alert(s) Require Attention`}
              </h3>
              <p className="text-sm text-red-800 dark:text-red-300">{activeAlerts[0].message}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('sos')}
            className="min-h-[44px] px-4 rounded-xl bg-red-600 text-white text-sm font-semibold whitespace-nowrap shrink-0"
          >
            {isTa ? 'பார்க்கவும்' : 'Open SOS'}
          </button>
        </div>
      )}

      {/* Summary Metric Grid */}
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
            {nextAppt ? `${nextAppt.dateStr} · ${nextAppt.timeStr}` : isTa ? 'புதியது சேர்க்கலாம்' : 'Add anytime'}
          </p>
        </button>
      </div>

      {/* Main Split: Today's Medication Schedule + Notifications */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-lg font-display font-semibold">{t.todayMedicines}</h3>
            <button
              type="button"
              onClick={() => onNavigate('medicines')}
              className="text-sm font-semibold text-[#0f6b73] dark:text-teal-300 hover:underline whitespace-nowrap shrink-0"
            >
              {isTa ? 'அனைத்தும் பார்' : 'Manage All'}
            </button>
          </div>

          {scheduleSlots.length === 0 ? (
            <div className="py-8 text-center space-y-3 text-slate-500">
              <p>{isTa ? 'மருந்து அட்டவணை இன்னும் சேர்க்கப்படவில்லை.' : 'No medicines scheduled yet.'}</p>
              <button
                type="button"
                onClick={() => onNavigate('medicines')}
                className="min-h-[44px] px-4 rounded-xl bg-[#0f6b73] text-white text-sm font-semibold"
              >
                {t.addMedicine}
              </button>
            </div>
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
                            elderId,
                            recordedBy: user.uid,
                            medicineId: slot.med.id,
                            medicineName: slot.med.name,
                            scheduledTime: slot.time,
                            status: 'taken',
                          })
                        }
                        className="min-h-[44px] px-4 rounded-xl bg-[#0f6b73] text-white text-sm font-semibold whitespace-nowrap shrink-0"
                      >
                        {t.markTaken}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void recordMedicineIntake({
                            elderId,
                            recordedBy: user.uid,
                            medicineId: slot.med.id,
                            medicineName: slot.med.name,
                            scheduledTime: slot.time,
                            status: 'missed',
                          })
                        }
                        className="min-h-[44px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-medium whitespace-nowrap shrink-0"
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

        <div className="lg:col-span-5 rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-lg font-display font-semibold flex items-center gap-2">
              <Bell className="w-5 h-5 text-[#0f6b73]" />
              <span>{isTa ? 'அறிவிப்புகள்' : 'Care Notifications'}</span>
            </h3>
          </div>

          {notifications.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-500">
              {isTa ? 'புதிய அறிவிப்புகள் இல்லை.' : 'No notifications yet.'}
            </p>
          ) : (
            <div className="space-y-3 max-h-[360px] overflow-y-auto">
              {notifications.slice(0, 8).map((n) => (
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
                        onClick={() => void markNotificationRead(elderId, n.id)}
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
  );
};
