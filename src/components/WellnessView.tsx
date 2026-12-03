import React, { useState } from 'react';
import { BellPlus, CheckCircle2, Droplets, Utensils } from 'lucide-react';
import {
  addWellnessLog,
  getLocalDateStr,
  toggleWellnessReminder,
  updateElderWorkspaceSettings,
} from '../lib/careStore';
import type { ElderWorkspace, UserProfile, WellnessLogDoc } from '../types/medora';

interface WellnessViewProps {
  user: UserProfile;
  elderId: string;
  workspace: ElderWorkspace | null;
  wellnessLogs: WellnessLogDoc[];
}

export const WellnessView: React.FC<WellnessViewProps> = ({
  user,
  elderId,
  workspace,
  wellnessLogs,
}) => {
  const isTa = user.language === 'ta';
  const todayStr = getLocalDateStr(0);

  const [mealType, setMealType] = useState<'breakfast' | 'lunch' | 'dinner' | 'snack'>('breakfast');
  const [mealDesc, setMealDesc] = useState('');
  const [reminderDesc, setReminderDesc] = useState('');
  const [reminderTime, setReminderTime] = useState('16:00');
  const [waterTargetInput, setWaterTargetInput] = useState(
    String(workspace?.waterTargetMl || 2000),
  );

  const todayLogs = wellnessLogs.filter((w) => w.dateStr === todayStr);
  const waterTotal = todayLogs
    .filter((w) => w.category === 'water')
    .reduce((sum, w) => sum + (w.waterMl || 0), 0);
  const targetMl = workspace?.waterTargetMl || 2000;
  const pct = Math.min(100, Math.round((waterTotal / targetMl) * 100));

  const mealsToday = todayLogs.filter((w) => w.category === 'meal');
  const reminders = wellnessLogs.filter((w) => w.category === 'reminder');

  async function logWater(ml: number) {
    await addWellnessLog({
      elderId,
      recordedBy: user.uid,
      category: 'water',
      waterMl: ml,
      mealType: 'none',
      description: `Drank ${ml} ml water`,
      completed: true,
    });
  }

  async function handleAddMeal(e: React.FormEvent) {
    e.preventDefault();
    if (!mealDesc.trim()) return;
    await addWellnessLog({
      elderId,
      recordedBy: user.uid,
      category: 'meal',
      waterMl: 0,
      mealType,
      description: mealDesc,
      completed: true,
    });
    setMealDesc('');
  }

  async function handleAddReminder(e: React.FormEvent) {
    e.preventDefault();
    if (!reminderDesc.trim()) return;
    await addWellnessLog({
      elderId,
      recordedBy: user.uid,
      category: 'reminder',
      waterMl: 0,
      mealType: 'none',
      description: reminderDesc,
      reminderTime,
      completed: false,
    });
    setReminderDesc('');
  }

  return (
    <div className="space-y-6">
      {/* Hydration Tracker */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#142226] p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-display font-semibold flex items-center gap-2">
              <Droplets className="w-5 h-5 text-sky-600" />
              <span>{isTa ? 'தண்ணீர் குடித்த அளவு' : 'Daily Hydration Tracker'}</span>
            </h2>
            <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
              {isTa
                ? 'குடும்ப உறுப்பினர்களுக்கும் இந்த தினசரி முன்னேற்றம் உடனே தெரியும்.'
                : 'Synced in real time with linked family caregivers.'}
            </p>
          </div>
          <div className="text-2xl font-bold font-mono-num">
            {waterTotal} <span className="text-sm font-normal text-slate-500">/ {targetMl} ml ({pct}%)</span>
          </div>
        </div>

        <div className="h-3.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
          <div className="h-full bg-sky-600 transition-all" style={{ width: `${pct}%` }} />
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void logWater(250)}
            className="min-h-[48px] px-5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-semibold"
          >
            + 250 ml ({isTa ? '1 கிளாஸ்' : '1 Glass'})
          </button>
          <button
            type="button"
            onClick={() => void logWater(500)}
            className="min-h-[48px] px-5 rounded-xl border border-sky-600 text-sky-700 dark:text-sky-300 font-semibold"
          >
            + 500 ml ({isTa ? '1 பாட்டில்' : '1 Bottle'})
          </button>

          <div className="flex items-center gap-2 ml-auto">
            <label className="text-xs text-slate-500">{isTa ? 'இலக்கு (ml):' : 'Target (ml):'}</label>
            <input
              type="number"
              min={250}
              max={6000}
              step={250}
              value={waterTargetInput}
              onChange={(e) => setWaterTargetInput(e.target.value)}
              className="w-24 min-h-[40px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] font-mono-num text-sm"
            />
            <button
              type="button"
              onClick={() =>
                void updateElderWorkspaceSettings(elderId, {
                  waterTargetMl: Math.max(250, Math.min(6000, Number(waterTargetInput) || 2000)),
                })
              }
              className="min-h-[40px] px-3 rounded-lg bg-slate-900 dark:bg-white text-white dark:text-slate-900 text-xs font-semibold"
            >
              {isTa ? 'சேமி' : 'Save'}
            </button>
          </div>
        </div>
      </div>

      {/* Meal Logging & Reminders Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Meals */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#142226] p-6 space-y-4">
          <h3 className="text-lg font-display font-semibold flex items-center gap-2">
            <Utensils className="w-5 h-5 text-[#0f6b73]" />
            <span>{isTa ? 'உணவு பதிவுகள்' : 'Meal Log'}</span>
          </h3>

          <form onSubmit={(e) => void handleAddMeal(e)} className="space-y-3">
            <div className="flex gap-2">
              <select
                value={mealType}
                onChange={(e) =>
                  setMealType(e.target.value as 'breakfast' | 'lunch' | 'dinner' | 'snack')
                }
                className="min-h-[46px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
              >
                <option value="breakfast">{isTa ? 'காலை உணவு' : 'Breakfast'}</option>
                <option value="lunch">{isTa ? 'மதிய உணவு' : 'Lunch'}</option>
                <option value="dinner">{isTa ? 'இரவு உணவு' : 'Dinner'}</option>
                <option value="snack">{isTa ? 'சிற்றுண்டி' : 'Snack'}</option>
              </select>
              <input
                type="text"
                required
                value={mealDesc}
                onChange={(e) => setMealDesc(e.target.value)}
                placeholder={isTa ? 'எ.கா. இட்லி & சாம்பார்' : 'e.g. Idli & warm milk'}
                className="flex-1 min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
              />
            </div>
            <button
              type="submit"
              className="min-h-[44px] px-4 rounded-xl bg-[#0f6b73] text-white text-sm font-semibold"
            >
              {isTa ? 'உணவை பதிவு செய்' : 'Log Meal'}
            </button>
          </form>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {mealsToday.length === 0 ? (
              <p className="text-sm text-slate-500 py-3">
                {isTa ? 'இன்று உணவு இன்னும் பதிவு செய்யப்படவில்லை.' : 'No meals logged today yet.'}
              </p>
            ) : (
              mealsToday.map((m) => (
                <div key={m.id} className="py-2.5 flex items-center justify-between text-sm">
                  <div>
                    <span className="font-semibold capitalize">{m.mealType}</span>
                    <span className="text-slate-600 dark:text-slate-300 ml-2">{m.description}</span>
                  </div>
                  <span className="text-xs font-mono-num text-slate-500">{m.reminderTime}</span>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Reminders */}
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#142226] p-6 space-y-4">
          <h3 className="text-lg font-display font-semibold flex items-center gap-2">
            <BellPlus className="w-5 h-5 text-amber-600" />
            <span>{isTa ? 'உணவு & தண்ணீர் நினைவூட்டல்கள்' : 'Food & Water Reminders'}</span>
          </h3>

          <form onSubmit={(e) => void handleAddReminder(e)} className="flex flex-col sm:flex-row gap-2">
            <input
              type="time"
              value={reminderTime}
              onChange={(e) => setReminderTime(e.target.value)}
              className="min-h-[46px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] font-mono-num"
            />
            <input
              type="text"
              required
              value={reminderDesc}
              onChange={(e) => setReminderDesc(e.target.value)}
              placeholder={isTa ? 'எ.கா. மாலை தண்ணீர் குடிக்க' : 'e.g. Drink 1 glass warm water'}
              className="flex-1 min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
            />
            <button
              type="submit"
              className="min-h-[46px] px-4 rounded-xl bg-amber-600 text-white text-sm font-semibold"
            >
              {isTa ? 'சேர்' : 'Add'}
            </button>
          </form>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {reminders.length === 0 ? (
              <p className="text-sm text-slate-500 py-3">
                {isTa ? 'நினைவூட்டல்கள் இல்லை.' : 'No food or water reminders set yet.'}
              </p>
            ) : (
              reminders.map((r) => (
                <div key={r.id} className="py-3 flex items-center justify-between gap-2 text-sm">
                  <div>
                    <span className="font-mono-num font-semibold mr-2">{r.reminderTime}</span>
                    <span className={r.completed ? 'line-through text-slate-400' : ''}>
                      {r.description}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void toggleWellnessReminder(elderId, r.id, !r.completed)}
                    className={`min-h-[38px] px-3 rounded-lg text-xs font-semibold inline-flex items-center gap-1 ${
                      r.completed
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'bg-[#0f6b73] text-white'
                    }`}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {r.completed ? (isTa ? 'முடிந்தது' : 'Done') : isTa ? 'முடி' : 'Complete'}
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
