import React, { useState } from 'react';
import { AlertTriangle, Bot, Calendar, Check, Plus, X } from 'lucide-react';
import { addAppointment, dispatchAgentEvent, getLocalDateStr, updateAppointmentStatus } from '../lib/careStore';
import type { AppointmentDoc, CareSnapshot, UserProfile } from '../types/medora';

interface AppointmentsViewProps {
  user: UserProfile;
  elderId: string;
  appointments: AppointmentDoc[];
  snapshot: CareSnapshot;
}

export const AppointmentsView: React.FC<AppointmentsViewProps> = ({
  user,
  elderId,
  appointments,
  snapshot,
}) => {
  const isTa = user.language === 'ta';
  const [doctorName, setDoctorName] = useState('');
  const [specialty, setSpecialty] = useState('');
  const [dateStr, setDateStr] = useState(getLocalDateStr(1));
  const [timeStr, setTimeStr] = useState('10:00');
  const [location, setLocation] = useState('');
  const [notes, setNotes] = useState('');
  const [agentNotice, setAgentNotice] = useState('');

  const conflictAppt = appointments.find((a) => {
    if (a.status !== 'upcoming' || a.dateStr !== dateStr) return false;
    const [h1, m1] = a.timeStr.split(':').map(Number);
    const [h2, m2] = timeStr.split(':').map(Number);
    if (Number.isNaN(h1) || Number.isNaN(m1) || Number.isNaN(h2) || Number.isNaN(m2)) return false;
    return Math.abs(h1 * 60 + m1 - (h2 * 60 + m2)) < 60;
  });

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!doctorName.trim()) return;
    const savedDoctor = doctorName;
    const savedDate = dateStr;
    const savedTime = timeStr;
    await addAppointment({
      elderId,
      createdBy: user.uid,
      doctorName,
      specialty: specialty || 'General Physician',
      dateStr,
      timeStr,
      location,
      notes,
    });
    void dispatchAgentEvent({
      eventType: 'appointment_created',
      snapshot,
      user,
      elderId,
      payload: { doctorName: savedDoctor, dateStr: savedDate, timeStr: savedTime },
    })
      .then((res) => {
        if (res) {
          setAgentNotice(res.replyText);
        }
      })
      .catch(() => undefined);
    setDoctorName('');
    setSpecialty('');
    setLocation('');
    setNotes('');
  }

  return (
    <div className="space-y-6">
      <form
        onSubmit={(e) => void handleAdd(e)}
        className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#142226] p-6 space-y-4"
      >
        <h2 className="text-xl font-display font-semibold flex items-center gap-2">
          <Calendar className="w-5 h-5 text-[#0f6b73]" />
          <span>{isTa ? 'டாக்டர் சந்திப்பு சேர்' : 'Schedule Doctor Appointment'}</span>
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label className="block text-sm font-medium mb-1">
              {isTa ? 'மருத்துவர் பெயர்' : 'Doctor / Clinic Name'}
            </label>
            <input
              type="text"
              required
              value={doctorName}
              onChange={(e) => setDoctorName(e.target.value)}
              placeholder="e.g. Dr. Ramesh"
              className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">
              {isTa ? 'துறை / காரணம்' : 'Specialty'}
            </label>
            <input
              type="text"
              value={specialty}
              onChange={(e) => setSpecialty(e.target.value)}
              placeholder="Cardiology / General"
              className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">
              {isTa ? 'இடம்' : 'Hospital / Location'}
            </label>
            <input
              type="text"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder="Apollo Clinic, Chennai"
              className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">{isTa ? 'தேதி' : 'Date'}</label>
            <input
              type="date"
              required
              value={dateStr}
              onChange={(e) => setDateStr(e.target.value)}
              className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] font-mono-num"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">{isTa ? 'நேரம்' : 'Time'}</label>
            <input
              type="time"
              required
              value={timeStr}
              onChange={(e) => setTimeStr(e.target.value)}
              className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] font-mono-num"
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">{isTa ? 'குறிப்பு' : 'Notes'}</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={isTa ? 'இரத்தப் பரிசோதனை அறிக்கை எடுத்துச் செல்லவும்' : 'Bring lab reports'}
              className="w-full min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
            />
          </div>
        </div>

        {conflictAppt && (
          <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50/90 dark:bg-amber-950/40 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              {isTa
                ? `நேர மோதல்: ${conflictAppt.doctorName} சந்திப்பு ${conflictAppt.timeStr}-க்கு ஏற்கனவே உள்ளது.`
                : `Agent C Conflict Check: Overlaps with ${conflictAppt.doctorName} on ${conflictAppt.dateStr} at ${conflictAppt.timeStr}.`}
            </span>
          </div>
        )}

        <button
          type="submit"
          className="min-h-[46px] px-5 rounded-xl bg-[#0f6b73] text-white font-semibold inline-flex items-center gap-2"
        >
          <Plus className="w-4 h-4" />
          <span>{isTa ? 'சந்திப்பை சேமி' : 'Save Appointment'}</span>
        </button>

        {agentNotice && (
          <div className="p-3 rounded-xl border border-[#0f6b73]/30 bg-[#0f6b73]/10 text-xs flex items-center gap-2">
            <Bot className="w-4 h-4 text-[#0f6b73] shrink-0" />
            <span>Agent C → Agent E: {agentNotice}</span>
          </div>
        )}
      </form>

      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#142226] p-6 space-y-4">
        <h3 className="text-lg font-display font-semibold">
          {isTa ? 'திட்டமிடப்பட்ட டாக்டர் சந்திப்புகள்' : 'Scheduled Appointments'}
        </h3>
        {appointments.length === 0 ? (
          <p className="text-sm text-slate-500">
            {isTa ? 'டாக்டர் சந்திப்புகள் எதுவும் இல்லை.' : 'No appointments scheduled yet.'}
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {appointments.map((appt) => (
              <div
                key={appt.id}
                className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div>
                  <div className="font-semibold text-base">
                    {appt.doctorName}{' '}
                    <span className="text-sm font-normal text-slate-500">· {appt.specialty}</span>
                  </div>
                  <div className="text-sm text-slate-600 dark:text-slate-300 font-mono-num mt-0.5">
                    {appt.dateStr} · {appt.timeStr}
                    {appt.location ? ` · ${appt.location}` : ''}
                  </div>
                  {appt.notes && <p className="text-xs text-slate-500 mt-1">{appt.notes}</p>}
                </div>

                {appt.status === 'upcoming' ? (
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => void updateAppointmentStatus(elderId, appt.id, 'completed')}
                      className="min-h-[40px] px-3.5 rounded-xl bg-emerald-600 text-white text-xs font-semibold inline-flex items-center gap-1"
                    >
                      <Check className="w-3.5 h-3.5" />
                      {isTa ? 'முடிந்தது' : 'Complete'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void updateAppointmentStatus(elderId, appt.id, 'cancelled')}
                      className="min-h-[40px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-1"
                    >
                      <X className="w-3.5 h-3.5" />
                      {isTa ? 'ரத்து' : 'Cancel'}
                    </button>
                  </div>
                ) : (
                  <span className="text-xs font-semibold uppercase text-slate-500">
                    {appt.status}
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
