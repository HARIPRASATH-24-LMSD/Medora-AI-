import React, { useState } from 'react';
import { Bot, Pill, Plus, Trash2 } from 'lucide-react';
import {
  addMedicine,
  deleteMedicine,
  dispatchAgentEvent,
  getLocalDateStr,
  recordMedicineIntake,
  toggleMedicineActive,
} from '../lib/careStore';
import { getTranslations } from '../lib/i18n';
import type { CareSnapshot, MedicineDoc, MedicineLogDoc, UserProfile } from '../types/medora';

interface MedicinesViewProps {
  user: UserProfile;
  elderId: string;
  medicines: MedicineDoc[];
  medicineLogs: MedicineLogDoc[];
  snapshot: CareSnapshot;
}

export const MedicinesView: React.FC<MedicinesViewProps> = ({
  user,
  elderId,
  medicines,
  medicineLogs,
  snapshot,
}) => {
  const t = getTranslations(user.language);
  const isTa = user.language === 'ta';

  const [name, setName] = useState('');
  const [dosage, setDosage] = useState('');
  const [timesInput, setTimesInput] = useState('08:00, 20:00');
  const [notes, setNotes] = useState('');
  const [historyFilter, setHistoryFilter] = useState<'all' | 'taken' | 'missed'>('all');
  const [saving, setSaving] = useState(false);
  const [agentStatusMsg, setAgentStatusMsg] = useState('');

  async function handleRunMedicineAgentCheck() {
    setAgentStatusMsg('');
    const res = await dispatchAgentEvent({
      eventType: 'scheduled_medicine_reminder',
      snapshot,
      user,
      elderId,
    });
    setAgentStatusMsg(
      res
        ? `Agent A: ${res.replyText}`
        : isTa
          ? 'Agent A: இன்றைய மருந்து அட்டவணை ஏற்கனவே சரிபார்க்கப்பட்டது.'
          : 'Agent A: Today’s medicine schedule already checked in this window.',
    );
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !dosage.trim()) return;
    setSaving(true);
    try {
      const scheduleTimes = timesInput
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await addMedicine({
        elderId,
        createdBy: user.uid,
        name,
        dosage,
        scheduleTimes: scheduleTimes.length > 0 ? scheduleTimes : ['08:00'],
        notes,
      });
      setName('');
      setDosage('');
      setNotes('');
    } finally {
      setSaving(false);
    }
  }

  const todayStr = getLocalDateStr(0);
  const filteredLogs = medicineLogs.filter((l) =>
    historyFilter === 'all' ? true : l.status === historyFilter,
  );

  return (
    <div className="space-y-6">
      {/* Add Medicine Form */}
      <form
        onSubmit={(e) => void handleAdd(e)}
        className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#142226] p-6 space-y-4"
      >
        <h2 className="text-xl font-display font-semibold flex items-center gap-2">
          <Pill className="w-5 h-5 text-[#0f6b73]" />
          <span>{t.addMedicine}</span>
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className="block text-sm font-medium mb-1">
              {isTa ? 'மருந்து பெயர்' : 'Medicine Name'}
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Metformin / Amlodipine"
              className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">
              {isTa ? 'அளவு (Dosage)' : 'Dosage'}
            </label>
            <input
              type="text"
              required
              value={dosage}
              onChange={(e) => setDosage(e.target.value)}
              placeholder="e.g. 500mg · 1 tablet"
              className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">
              {isTa ? 'நேரங்கள் (comma பிரித்து)' : 'Times (comma separated)'}
            </label>
            <input
              type="text"
              required
              value={timesInput}
              onChange={(e) => setTimesInput(e.target.value)}
              placeholder="08:00, 20:00"
              className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] font-mono-num"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">
              {isTa ? 'குறிப்பு' : 'Instructions'}
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={isTa ? 'உணவுக்குப் பின்' : 'After breakfast & dinner'}
              className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={saving}
          className="min-h-[46px] px-5 rounded-xl bg-[#0f6b73] text-white font-semibold inline-flex items-center gap-2 hover:bg-[#0c565d]"
        >
          <Plus className="w-4 h-4" />
          <span>{t.addMedicine}</span>
        </button>
      </form>

      {/* Active Medicines List */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#142226] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-lg font-display font-semibold">
            {isTa ? 'மருந்துப் பட்டியல்' : 'Prescribed Medicine Schedules'}
          </h3>
          <button
            type="button"
            onClick={() => void handleRunMedicineAgentCheck()}
            className="min-h-[38px] px-3 rounded-xl border border-[#0f6b73]/40 text-[#0f6b73] dark:text-teal-300 text-xs font-semibold inline-flex items-center gap-1.5 hover:bg-[#0f6b73]/10"
          >
            <Bot className="w-3.5 h-3.5" />
            <span>{isTa ? 'Agent A சரிபார்' : 'Run Agent A Check'}</span>
          </button>
        </div>

        {agentStatusMsg && (
          <div className="p-3 rounded-xl border border-[#0f6b73]/30 bg-[#0f6b73]/10 text-xs">
            {agentStatusMsg}
          </div>
        )}

        {medicines.length === 0 ? (
          <p className="text-sm text-slate-500 py-4">
            {isTa ? 'மருந்துகள் எதுவும் இல்லை. மேலே சேர்க்கவும்.' : 'No medicines added yet.'}
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {medicines.map((med) => (
              <div
                key={med.id}
                className="py-4 flex flex-col md:flex-row md:items-center justify-between gap-3"
              >
                <div>
                  <div className="font-semibold text-base">
                    {med.name} <span className="text-sm font-normal text-slate-500">· {med.dosage}</span>
                  </div>
                  <div className="text-sm text-slate-600 dark:text-slate-300 font-mono-num mt-0.5">
                    {med.scheduleTimes.join(' · ')}
                    {med.notes ? ` · ${med.notes}` : ''}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {med.active &&
                    med.scheduleTimes.map((time) => {
                      const alreadyLogged = medicineLogs.some(
                        (l) =>
                          l.medicineId === med.id &&
                          l.dateStr === todayStr &&
                          l.scheduledTime === time,
                      );
                      if (alreadyLogged) return null;
                      return (
                        <button
                          key={time}
                          type="button"
                          onClick={() =>
                            void recordMedicineIntake({
                              elderId,
                              recordedBy: user.uid,
                              medicineId: med.id,
                              medicineName: med.name,
                              scheduledTime: time,
                              status: 'taken',
                            })
                          }
                          className="min-h-[42px] px-3.5 rounded-xl bg-[#0f6b73] text-white text-xs font-semibold"
                        >
                          {t.markTaken} ({time})
                        </button>
                      );
                    })}

                  <button
                    type="button"
                    onClick={() => void toggleMedicineActive(elderId, med.id, !med.active)}
                    className="min-h-[42px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-medium"
                  >
                    {med.active ? (isTa ? 'நிறுத்து' : 'Pause') : isTa ? 'இயக்கு' : 'Resume'}
                  </button>

                  <button
                    type="button"
                    onClick={() => void deleteMedicine(elderId, med.id)}
                    aria-label="Delete medicine"
                    className="min-h-[42px] min-w-[42px] rounded-xl border border-red-200 dark:border-red-900/60 text-red-600 inline-flex items-center justify-center"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Intake History */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#142226] p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-lg font-display font-semibold">
            {isTa ? 'மருந்து எடுத்த வரலாறு' : 'Medication History'}
          </h3>
          <div className="flex gap-2">
            {(['all', 'taken', 'missed'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setHistoryFilter(f)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                  historyFilter === f
                    ? 'bg-[#0f6b73] text-white'
                    : 'border border-slate-200 dark:border-slate-700'
                }`}
              >
                {f.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        {filteredLogs.length === 0 ? (
          <p className="text-sm text-slate-500">
            {isTa ? 'பதிவுகள் எதுவும் இல்லை.' : 'No medication logs recorded yet.'}
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {filteredLogs.slice(0, 20).map((log) => (
              <div key={log.id} className="py-3 flex items-center justify-between text-sm">
                <div>
                  <span className="font-semibold">{log.medicineName}</span>
                  <span className="text-slate-500 ml-2 font-mono-num">
                    {log.dateStr} · {log.scheduledTime}
                  </span>
                </div>
                <span
                  className={`font-semibold ${
                    log.status === 'taken'
                      ? 'text-emerald-700 dark:text-emerald-400'
                      : 'text-red-600 dark:text-red-400'
                  }`}
                >
                  {log.status.toUpperCase()} {log.takenAtLabel ? `(${log.takenAtLabel})` : ''}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
