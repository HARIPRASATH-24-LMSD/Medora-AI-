import React, { useState } from 'react';
import { Activity, AlertTriangle, Bot, Settings2 } from 'lucide-react';
import { addHealthRecord, dispatchAgentEvent, updateElderWorkspaceSettings } from '../lib/careStore';
import type { CareSnapshot, ElderWorkspace, HealthRecordDoc, UserProfile } from '../types/medora';

interface HealthViewProps {
  user: UserProfile;
  elderId: string;
  workspace: ElderWorkspace | null;
  healthRecords: HealthRecordDoc[];
  snapshot: CareSnapshot;
}

export const HealthView: React.FC<HealthViewProps> = ({
  user,
  elderId,
  workspace,
  healthRecords,
  snapshot,
}) => {
  const isTa = user.language === 'ta';

  const [recordType, setRecordType] = useState<'bp' | 'sugar'>('bp');
  const [systolic, setSystolic] = useState('120');
  const [diastolic, setDiastolic] = useState('80');
  const [pulse, setPulse] = useState('72');
  const [sugarMgDl, setSugarMgDl] = useState('110');
  const [mealContext, setMealContext] = useState<'fasting' | 'post_meal' | 'random'>('fasting');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const [bpSysMax, setBpSysMax] = useState(String(workspace?.bpSysMax ?? 140));
  const [bpDiaMax, setBpDiaMax] = useState(String(workspace?.bpDiaMax ?? 90));
  const [sugarMax, setSugarMax] = useState(String(workspace?.sugarMaxMgDl ?? 180));
  const [thresholdSaved, setThresholdSaved] = useState(false);
  const [agentAnalysis, setAgentAnalysis] = useState<{
    summary: string;
    handoffs: string;
    isAlert: boolean;
  } | null>(null);

  async function handleSaveRecord(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const saved = await addHealthRecord({
        elderId,
        elderName: workspace?.elderName || user.name,
        recordedBy: user.uid,
        recordedByName: user.name,
        workspace,
        type: recordType,
        systolic: recordType === 'bp' ? Number(systolic) : 0,
        diastolic: recordType === 'bp' ? Number(diastolic) : 0,
        pulse: recordType === 'bp' ? Number(pulse) : 0,
        sugarMgDl: recordType === 'sugar' ? Number(sugarMgDl) : 0,
        mealContext: recordType === 'sugar' ? mealContext : 'none',
        notes,
      });

      const optimisticRecord: HealthRecordDoc = {
        id: saved.id,
        elderId,
        type: recordType,
        systolic: recordType === 'bp' ? Number(systolic) : 0,
        diastolic: recordType === 'bp' ? Number(diastolic) : 0,
        pulse: recordType === 'bp' ? Number(pulse) : 0,
        sugarMgDl: recordType === 'sugar' ? Number(sugarMgDl) : 0,
        mealContext: recordType === 'sugar' ? mealContext : 'none',
        isAlert: saved.isAlert,
        alertReason: saved.alertReason,
        recordedAtLabel: 'Just now',
        notes,
        recordedBy: user.uid,
        createdAtMs: Date.now(),
      };

      void dispatchAgentEvent({
        eventType: 'health_reading_submitted',
        snapshot: {
          ...snapshot,
          healthRecords: [optimisticRecord, ...snapshot.healthRecords],
        },
        user,
        elderId,
        payload: { type: recordType },
      })
        .then((res) => {
          if (!res) return;
          setAgentAnalysis({
            summary: res.replyText,
            handoffs: res.handoffs.map((h) => `${h.fromAgent} → ${h.toAgent}`).join(' · '),
            isAlert: saved.isAlert,
          });
        })
        .catch(() => undefined);

      setNotes('');
    } finally {
      setSaving(false);
    }
  }

  async function handleSaveThresholds(e: React.FormEvent) {
    e.preventDefault();
    await updateElderWorkspaceSettings(elderId, {
      bpSysMax: Math.max(100, Math.min(260, Number(bpSysMax) || 140)),
      bpDiaMax: Math.max(60, Math.min(160, Number(bpDiaMax) || 90)),
      sugarMaxMgDl: Math.max(100, Math.min(600, Number(sugarMax) || 180)),
    });
    setThresholdSaved(true);
    setTimeout(() => setThresholdSaved(false), 2500);
  }

  const bpPoints = [...healthRecords]
    .filter((r) => r.type === 'bp')
    .slice(0, 10)
    .reverse();
  const sugarPoints = [...healthRecords]
    .filter((r) => r.type === 'sugar')
    .slice(0, 10)
    .reverse();

  return (
    <div className="space-y-6">
      {/* Add Reading + Threshold Config */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <form
          onSubmit={(e) => void handleSaveRecord(e)}
          className="lg:col-span-7 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#142226] p-6 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-display font-semibold flex items-center gap-2">
              <Activity className="w-5 h-5 text-[#0f6b73]" />
              <span>{isTa ? 'BP & சர்க்கரை பதிவு செய்' : 'Record BP or Blood Sugar'}</span>
            </h2>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setRecordType('bp')}
                className={`px-3.5 py-2 rounded-xl text-sm font-semibold ${
                  recordType === 'bp'
                    ? 'bg-[#0f6b73] text-white'
                    : 'border border-slate-200 dark:border-slate-700'
                }`}
              >
                BP
              </button>
              <button
                type="button"
                onClick={() => setRecordType('sugar')}
                className={`px-3.5 py-2 rounded-xl text-sm font-semibold ${
                  recordType === 'sugar'
                    ? 'bg-[#0f6b73] text-white'
                    : 'border border-slate-200 dark:border-slate-700'
                }`}
              >
                {isTa ? 'சர்க்கரை' : 'Sugar'}
              </button>
            </div>
          </div>

          {recordType === 'bp' ? (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-sm font-medium mb-1">Systolic (mmHg)</label>
                <input
                  type="number"
                  required
                  min={50}
                  max={300}
                  value={systolic}
                  onChange={(e) => setSystolic(e.target.value)}
                  className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] font-mono-num"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Diastolic (mmHg)</label>
                <input
                  type="number"
                  required
                  min={30}
                  max={200}
                  value={diastolic}
                  onChange={(e) => setDiastolic(e.target.value)}
                  className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] font-mono-num"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Pulse (bpm)</label>
                <input
                  type="number"
                  min={30}
                  max={220}
                  value={pulse}
                  onChange={(e) => setPulse(e.target.value)}
                  className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] font-mono-num"
                />
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium mb-1">
                  {isTa ? 'சர்க்கரை அளவு (mg/dL)' : 'Blood Sugar (mg/dL)'}
                </label>
                <input
                  type="number"
                  required
                  min={20}
                  max={700}
                  value={sugarMgDl}
                  onChange={(e) => setSugarMgDl(e.target.value)}
                  className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] font-mono-num"
                />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">
                  {isTa ? 'நேரம்' : 'Meal Context'}
                </label>
                <select
                  value={mealContext}
                  onChange={(e) =>
                    setMealContext(e.target.value as 'fasting' | 'post_meal' | 'random')
                  }
                  className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
                >
                  <option value="fasting">{isTa ? 'வெறும் வயிறு (Fasting)' : 'Fasting'}</option>
                  <option value="post_meal">{isTa ? 'உணவுக்குப் பின்' : 'Post-Meal'}</option>
                  <option value="random">{isTa ? 'சாதாரண நேரம்' : 'Random'}</option>
                </select>
              </div>
            </div>
          )}

          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={isTa ? 'குறிப்பு (விருப்பம்)' : 'Optional note'}
            className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
          />

          <button
            type="submit"
            disabled={saving}
            className="min-h-[46px] px-5 rounded-xl bg-[#0f6b73] text-white font-semibold"
          >
            {isTa ? 'பதிவு சேமி' : 'Save Measurement'}
          </button>

          {agentAnalysis && (
            <div
              className={`p-3.5 rounded-xl border text-xs space-y-1 ${
                agentAnalysis.isAlert
                  ? 'border-red-300 dark:border-red-800 bg-red-50/90 dark:bg-red-950/40 text-red-800 dark:text-red-200'
                  : 'border-[#0f6b73]/30 bg-[#0f6b73]/10 text-slate-800 dark:text-slate-100'
              }`}
            >
              <div className="font-semibold flex items-center gap-1.5">
                <Bot className="w-4 h-4 shrink-0" />
                <span>
                  {isTa
                    ? 'Agent B · உடல்நல ஆய்வு முடிவு'
                    : 'Agent B · Health Monitoring Agent Analysis'}
                </span>
              </div>
              <p>{agentAnalysis.summary}</p>
              {agentAnalysis.handoffs && (
                <p className="font-mono-num opacity-80">Handoff: {agentAnalysis.handoffs}</p>
              )}
            </div>
          )}
        </form>

        {/* Configurable Warning Thresholds */}
        <form
          onSubmit={(e) => void handleSaveThresholds(e)}
          className="lg:col-span-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#142226] p-6 space-y-4"
        >
          <h3 className="text-lg font-display font-semibold flex items-center gap-2">
            <Settings2 className="w-5 h-5 text-amber-600" />
            <span>{isTa ? 'எச்சரிக்கை வரம்புகள்' : 'Doctor-Configured Alert Thresholds'}</span>
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {isTa
              ? 'இந்த வரம்பை தாண்டினால் குடும்பத்தினருக்கு உடனே எச்சரிக்கை அனுப்பப்படும்.'
              : 'Exceeding these customizable thresholds automatically notifies linked family caregivers.'}
          </p>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1">BP Sys Max</label>
              <input
                type="number"
                value={bpSysMax}
                onChange={(e) => setBpSysMax(e.target.value)}
                className="w-full min-h-[42px] px-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] font-mono-num text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">BP Dia Max</label>
              <input
                type="number"
                value={bpDiaMax}
                onChange={(e) => setBpDiaMax(e.target.value)}
                className="w-full min-h-[42px] px-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] font-mono-num text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Sugar Max</label>
              <input
                type="number"
                value={sugarMax}
                onChange={(e) => setSugarMax(e.target.value)}
                className="w-full min-h-[42px] px-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] font-mono-num text-sm"
              />
            </div>
          </div>

          <button
            type="submit"
            className="min-h-[42px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-semibold"
          >
            {thresholdSaved
              ? isTa
                ? 'சேமிக்கப்பட்டது!'
                : 'Thresholds Saved'
              : isTa
                ? 'வரம்புகளை புதுப்பி'
                : 'Update Thresholds'}
          </button>
        </form>
      </div>

      {/* Trend Graphs (SVG) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#142226] p-6 space-y-3">
          <h3 className="font-display font-semibold">
            {isTa ? 'BP போக்கு வரைபடம்' : 'Blood Pressure Trend'}
          </h3>
          {bpPoints.length < 2 ? (
            <p className="text-sm text-slate-500 py-8 text-center">
              {isTa
                ? 'வரைபடம் பார்க்க குறைந்தது 2 BP பதிவுகள் சேர்க்கவும்.'
                : 'Add at least 2 BP readings to see the trend graph.'}
            </p>
          ) : (
            <svg viewBox="0 0 360 120" className="w-full h-36 overflow-visible">
              <polyline
                fill="none"
                stroke="#0f6b73"
                strokeWidth="3"
                points={bpPoints
                  .map((p, i) => {
                    const x = (i / (bpPoints.length - 1)) * 340 + 10;
                    const y = 110 - Math.min(100, Math.max(0, ((p.systolic - 60) / 160) * 100));
                    return `${x},${y}`;
                  })
                  .join(' ')}
              />
              <polyline
                fill="none"
                stroke="#c77a1a"
                strokeWidth="2.5"
                strokeDasharray="4 4"
                points={bpPoints
                  .map((p, i) => {
                    const x = (i / (bpPoints.length - 1)) * 340 + 10;
                    const y = 110 - Math.min(100, Math.max(0, ((p.diastolic - 40) / 120) * 100));
                    return `${x},${y}`;
                  })
                  .join(' ')}
              />
            </svg>
          )}
        </div>

        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#142226] p-6 space-y-3">
          <h3 className="font-display font-semibold">
            {isTa ? 'சர்க்கரை போக்கு வரைபடம்' : 'Blood Sugar Trend'}
          </h3>
          {sugarPoints.length < 2 ? (
            <p className="text-sm text-slate-500 py-8 text-center">
              {isTa
                ? 'வரைபடம் பார்க்க குறைந்தது 2 சர்க்கரை பதிவுகள் சேர்க்கவும்.'
                : 'Add at least 2 blood sugar readings to see the trend graph.'}
            </p>
          ) : (
            <svg viewBox="0 0 360 120" className="w-full h-36 overflow-visible">
              <polyline
                fill="none"
                stroke="#c83e37"
                strokeWidth="3"
                points={sugarPoints
                  .map((p, i) => {
                    const x = (i / (sugarPoints.length - 1)) * 340 + 10;
                    const y = 110 - Math.min(100, Math.max(0, ((p.sugarMgDl - 50) / 250) * 100));
                    return `${x},${y}`;
                  })
                  .join(' ')}
              />
            </svg>
          )}
        </div>
      </div>

      {/* Records Table */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#142226] p-6 space-y-4">
        <h3 className="text-lg font-display font-semibold">
          {isTa ? 'சமீபத்திய BP & சர்க்கரை பதிவுகள்' : 'Measurement History'}
        </h3>
        {healthRecords.length === 0 ? (
          <p className="text-sm text-slate-500">
            {isTa ? 'இன்னும் பதிவுகள் இல்லை.' : 'No health measurements recorded yet.'}
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {healthRecords.slice(0, 20).map((rec) => (
              <div
                key={rec.id}
                className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm"
              >
                <div>
                  <span className="font-semibold font-mono-num">
                    {rec.type === 'bp'
                      ? `BP ${rec.systolic}/${rec.diastolic} mmHg` +
                        (rec.pulse ? ` · Pulse ${rec.pulse}` : '')
                      : `Sugar ${rec.sugarMgDl} mg/dL (${rec.mealContext})`}
                  </span>
                  <span className="text-slate-500 ml-2 font-mono-num">{rec.recordedAtLabel}</span>
                  {rec.notes && <p className="text-xs text-slate-500 mt-0.5">{rec.notes}</p>}
                </div>

                {rec.isAlert && (
                  <span className="text-xs font-semibold text-red-600 dark:text-red-400 inline-flex items-center gap-1">
                    <AlertTriangle className="w-4 h-4" />
                    {rec.alertReason}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
