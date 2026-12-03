import type {
  AgentOrchestrationResponse,
  CareSnapshot,
} from '../../src/types/medora.ts';
import {
  bufferBackgroundEvent,
  runDeterministicEventWorkflow,
  updateSchedulerStats,
} from './orchestrator.ts';

export type CareEventType =
  | 'scheduled_medicine_reminder'
  | 'missed_medicine_confirmation'
  | 'health_reading_submitted'
  | 'appointment_created'
  | 'upcoming_appointment'
  | 'sos_activated'
  | 'caregiver_update';

interface RegisteredWorkspace {
  elderId: string;
  uid: string;
  snapshot: CareSnapshot;
  registeredAtMs: number;
}

const monitoredWorkspaces = new Map<string, RegisteredWorkspace>();
let schedulerTimer: ReturnType<typeof setInterval> | null = null;
let schedulerRunning = false;
let lastTickMs = 0;
let eventsTriggeredCount = 0;

function parseMinutesFromHHMM(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function getLocalClockSnapshot(snapshot: CareSnapshot): { todayDateStr: string; nowMinutes: number; tomorrowDateStr: string } {
  // Prefer server clock formatted in local workspace time or snapshot values if provided in tests
  if (snapshot.todayDateStr && snapshot.currentTimeLabel && /^\d{1,2}:\d{2}$/.test(snapshot.currentTimeLabel)) {
    const base = new Date(`${snapshot.todayDateStr}T00:00:00Z`);
    if (!Number.isNaN(base.getTime())) {
      const tomorrow = new Date(base.getTime() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      const mins = parseMinutesFromHHMM(snapshot.currentTimeLabel);
      if (mins !== null) {
        return { todayDateStr: snapshot.todayDateStr, nowMinutes: mins, tomorrowDateStr: tomorrow };
      }
    }
  }
  const now = new Date();
  const todayDateStr = now.toISOString().slice(0, 10);
  const tomorrowDateStr = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return {
    todayDateStr,
    nowMinutes: now.getHours() * 60 + now.getMinutes(),
    tomorrowDateStr,
  };
}

export async function dispatchCareEvent(params: {
  uid: string;
  elderId: string;
  eventType: CareEventType;
  snapshot: CareSnapshot;
  payload?: Record<string, unknown>;
}): Promise<AgentOrchestrationResponse | null> {
  const payload = params.payload || {};
  const today = params.snapshot.todayDateStr;

  switch (params.eventType) {
    case 'scheduled_medicine_reminder': {
      const medicineName = typeof payload.medicineName === 'string' ? payload.medicineName : '';
      const scheduledTime = typeof payload.scheduledTime === 'string' ? payload.scheduledTime : '';
      const dosage = typeof payload.dosage === 'string' ? payload.dosage : '';
      if (!medicineName || !scheduledTime) {
        return runDeterministicEventWorkflow({
          uid: params.uid,
          elderId: params.elderId,
          snapshot: params.snapshot,
          triggerSource: 'event_medicine',
          objective: 'Check due medicine schedule and prepare reminder',
          dedupeKey: `evt_med_check:${params.elderId}:${today}:${params.snapshot.currentTimeLabel}`,
          steps: [
            {
              agentId: 'medicine_agent',
              toolName: 'getMedicineSchedule',
              args: { dayScope: 'today' },
            },
          ],
        });
      }
      return runDeterministicEventWorkflow({
        uid: params.uid,
        elderId: params.elderId,
        snapshot: params.snapshot,
        triggerSource: 'event_medicine',
        objective: `Send scheduled medicine reminder for ${medicineName} (${scheduledTime})`,
        dedupeKey: `evt_med_rem:${params.elderId}:${today}:${medicineName}:${scheduledTime}`,
        steps: [
          {
            agentId: 'medicine_agent',
            toolName: 'sendMedicineReminder',
            args: { medicineName, scheduledTime, dosage },
          },
          {
            agentId: 'medicine_agent',
            toolName: 'getMedicineStatus',
            args: { medicineName },
          },
        ],
      });
    }

    case 'missed_medicine_confirmation': {
      const medicineName = typeof payload.medicineName === 'string' ? payload.medicineName : 'Scheduled dose';
      const scheduledTime = typeof payload.scheduledTime === 'string' ? payload.scheduledTime : '';
      return runDeterministicEventWorkflow({
        uid: params.uid,
        elderId: params.elderId,
        snapshot: params.snapshot,
        triggerSource: 'event_medicine',
        objective: `Detect missed confirmation for ${medicineName} (${scheduledTime}) and initiate caregiver follow-up`,
        dedupeKey: `evt_med_miss:${params.elderId}:${today}:${medicineName}:${scheduledTime}`,
        steps: [
          {
            agentId: 'medicine_agent',
            toolName: 'getMedicineStatus',
            args: { medicineName },
          },
          {
            agentId: 'medicine_agent',
            toolName: 'notifyCaregiver',
            args: {
              title: `Missed Dose Confirmation: ${medicineName}`,
              body: `${params.snapshot.elderName} has not confirmed taking ${medicineName} scheduled at ${scheduledTime}. Please follow up gently.`,
              category: 'medicine',
              priority: 'high',
            },
            handoffReason: 'Unconfirmed overdue medicine requires caregiver follow-up',
          },
        ],
      });
    }

    case 'health_reading_submitted': {
      const metricType = typeof payload.type === 'string' ? payload.type : 'all';
      return runDeterministicEventWorkflow({
        uid: params.uid,
        elderId: params.elderId,
        snapshot: params.snapshot,
        triggerSource: 'event_health',
        objective: `Analyse newly submitted ${metricType} health reading and evaluate thresholds/trends`,
        dedupeKey: `evt_health:${params.elderId}:${Date.now()}`,
        steps: [
          {
            agentId: 'health_agent',
            toolName: 'getHealthReadings',
            args: { metricType },
          },
          {
            agentId: 'health_agent',
            toolName: 'analyseHealthTrends',
            args: { metricType },
          },
          {
            agentId: 'health_agent',
            toolName: 'generateHealthSummary',
            args: {},
          },
        ],
      });
    }

    case 'appointment_created': {
      const doctorName = typeof payload.doctorName === 'string' ? payload.doctorName : 'Doctor';
      const dateStr = typeof payload.dateStr === 'string' ? payload.dateStr : today;
      const timeStr = typeof payload.timeStr === 'string' ? payload.timeStr : '10:00';
      return runDeterministicEventWorkflow({
        uid: params.uid,
        elderId: params.elderId,
        snapshot: params.snapshot,
        triggerSource: 'event_appointment',
        objective: `Coordinate newly created appointment with ${doctorName} on ${dateStr} at ${timeStr}`,
        dedupeKey: `evt_appt_created:${params.elderId}:${doctorName}:${dateStr}:${timeStr}`,
        steps: [
          {
            agentId: 'appointment_agent',
            toolName: 'getAppointments',
            args: { statusFilter: 'upcoming' },
          },
          {
            agentId: 'caregiver_agent',
            toolName: 'sendCaregiverNotification',
            args: {
              title: `Appointment Scheduled: ${doctorName}`,
              body: `${params.snapshot.elderName} has a confirmed appointment with ${doctorName} on ${dateStr} at ${timeStr}.`,
              category: 'appointment',
            },
            handoffReason: 'Inform linked caregivers of newly scheduled clinical appointment',
          },
        ],
      });
    }

    case 'upcoming_appointment': {
      const appointmentId = typeof payload.appointmentId === 'string' ? payload.appointmentId : '';
      const doctorName = typeof payload.doctorName === 'string' ? payload.doctorName : 'Doctor';
      const dateStr = typeof payload.dateStr === 'string' ? payload.dateStr : today;
      return runDeterministicEventWorkflow({
        uid: params.uid,
        elderId: params.elderId,
        snapshot: params.snapshot,
        triggerSource: 'event_appointment',
        objective: `Send upcoming appointment reminder for ${doctorName} on ${dateStr}`,
        dedupeKey: `evt_appt_rem:${params.elderId}:${appointmentId || doctorName}:${dateStr}`,
        steps: [
          {
            agentId: 'appointment_agent',
            toolName: 'sendAppointmentReminder',
            args: { appointmentId, doctorName },
          },
        ],
      });
    }

    case 'sos_activated': {
      const message =
        typeof payload.message === 'string' && payload.message.trim()
          ? payload.message.trim()
          : 'Emergency SOS triggered by elder.';
      const severity = payload.severity === 'health_warning' ? 'health_warning' : 'sos';
      const skipClientTriggerMutation = payload.skipClientTriggerMutation === true;

      const steps: Array<{
        agentId: 'emergency_agent';
        toolName: string;
        args: Record<string, unknown>;
      }> = [
        {
          agentId: 'emergency_agent',
          toolName: 'getEmergencyContacts',
          args: {},
        },
      ];
      if (!skipClientTriggerMutation) {
        steps.push({
          agentId: 'emergency_agent',
          toolName: 'triggerSOS',
          args: { severity, message, explicitConfirmed: true },
        });
      }
      steps.push(
        {
          agentId: 'emergency_agent',
          toolName: 'sendEmergencyAlert',
          args: { severity, message },
        },
        {
          agentId: 'emergency_agent',
          toolName: 'checkAlertDelivery',
          args: {},
        },
        {
          agentId: 'emergency_agent',
          toolName: 'logEmergencyEvent',
          args: {
            details: `SOS workflow executed (${severity}): ${message}. Delivery verification & caregiver fallback recorded.`,
            outcome: 'success',
          },
        },
      );

      return runDeterministicEventWorkflow({
        uid: params.uid,
        elderId: params.elderId,
        snapshot: params.snapshot,
        triggerSource: 'event_sos',
        objective: `Execute Emergency Response workflow (${severity.toUpperCase()}): ${message}`,
        dedupeKey: `evt_sos:${params.elderId}:${Date.now()}`,
        steps,
      });
    }

    case 'caregiver_update': {
      return runDeterministicEventWorkflow({
        uid: params.uid,
        elderId: params.elderId,
        snapshot: params.snapshot,
        triggerSource: 'event_caregiver',
        objective: 'Synchronize caregiver permissions, pending tasks, and authorized care summary',
        dedupeKey: `evt_cg_upd:${params.elderId}:${today}:${Math.floor(Date.now() / 60000)}`,
        steps: [
          {
            agentId: 'caregiver_agent',
            toolName: 'getCaregiverProfile',
            args: {},
          },
          {
            agentId: 'caregiver_agent',
            toolName: 'getAuthorizedCareUpdates',
            args: {},
          },
          {
            agentId: 'caregiver_agent',
            toolName: 'getPendingTasks',
            args: {},
          },
        ],
      });
    }
  }
}

export function registerWorkspaceForMonitoring(
  elderId: string,
  uid: string,
  snapshot: CareSnapshot,
): void {
  if (!elderId) return;
  monitoredWorkspaces.set(elderId, {
    elderId,
    uid,
    snapshot,
    registeredAtMs: Date.now(),
  });
  updateSchedulerStats({
    running: schedulerRunning,
    lastTickMs,
    monitoredWorkspaces: monitoredWorkspaces.size,
    eventsTriggeredCount,
  });
}

export async function runSchedulerTickForWorkspace(
  ws: RegisteredWorkspace,
): Promise<AgentOrchestrationResponse[]> {
  const { elderId, uid, snapshot } = ws;
  const { todayDateStr, nowMinutes, tomorrowDateStr } = getLocalClockSnapshot(snapshot);
  const triggered: AgentOrchestrationResponse[] = [];

  // 1. Check due and overdue medicine doses
  for (const med of snapshot.medicines) {
    if (!med.active) continue;
    for (const scheduledTime of med.scheduleTimes) {
      const slotMinutes = parseMinutesFromHHMM(scheduledTime);
      if (slotMinutes === null) continue;

      const matchedLog = snapshot.medicineLogs.find(
        (l) =>
          l.dateStr === todayDateStr &&
          l.medicineId === med.id &&
          l.scheduledTime === scheduledTime,
      );
      if (matchedLog) continue;

      const diffMinutes = nowMinutes - slotMinutes;

      // Due window: [-5 min, +15 min] -> sendMedicineReminder
      if (diffMinutes >= -5 && diffMinutes <= 15) {
        const res = await dispatchCareEvent({
          uid,
          elderId,
          eventType: 'scheduled_medicine_reminder',
          snapshot,
          payload: {
            medicineName: med.name,
            scheduledTime,
            dosage: med.dosage,
          },
        });
        if (res) {
          eventsTriggeredCount++;
          bufferBackgroundEvent(elderId, 'scheduler', res);
          triggered.push(res);
        }
      }

      // Overdue window: >= 45 min without confirmation -> missed_medicine_confirmation + caregiver escalation
      if (diffMinutes >= 45 && diffMinutes <= 360) {
        const res = await dispatchCareEvent({
          uid,
          elderId,
          eventType: 'missed_medicine_confirmation',
          snapshot,
          payload: {
            medicineName: med.name,
            scheduledTime,
          },
        });
        if (res) {
          eventsTriggeredCount++;
          bufferBackgroundEvent(elderId, 'scheduler', res);
          triggered.push(res);
        }
      }
    }
  }

  // 2. Check upcoming appointments within next 24h (today or tomorrow)
  for (const appt of snapshot.appointments) {
    if (appt.status !== 'upcoming') continue;
    if (appt.dateStr === todayDateStr || appt.dateStr === tomorrowDateStr) {
      const res = await dispatchCareEvent({
        uid,
        elderId,
        eventType: 'upcoming_appointment',
        snapshot,
        payload: {
          appointmentId: appt.id,
          doctorName: appt.doctorName,
          dateStr: appt.dateStr,
        },
      });
      if (res) {
        eventsTriggeredCount++;
        bufferBackgroundEvent(elderId, 'scheduler', res);
        triggered.push(res);
      }
    }
  }

  return triggered;
}

export async function runSchedulerTick(): Promise<void> {
  lastTickMs = Date.now();
  const staleCutoff = Date.now() - 30 * 60 * 1000;

  for (const [elderId, ws] of monitoredWorkspaces.entries()) {
    if (ws.registeredAtMs < staleCutoff) {
      monitoredWorkspaces.delete(elderId);
      continue;
    }
    try {
      await runSchedulerTickForWorkspace(ws);
    } catch (err) {
      console.error(`Scheduler tick error for elder ${elderId}:`, err);
    }
  }

  updateSchedulerStats({
    running: schedulerRunning,
    lastTickMs,
    monitoredWorkspaces: monitoredWorkspaces.size,
    eventsTriggeredCount,
  });
}

export function startCareScheduler(intervalMs = 30_000): void {
  if (schedulerTimer) return;
  schedulerRunning = true;
  updateSchedulerStats({
    running: true,
    lastTickMs,
    monitoredWorkspaces: monitoredWorkspaces.size,
    eventsTriggeredCount,
  });
  schedulerTimer = setInterval(() => {
    void runSchedulerTick();
  }, intervalMs);
  // Prevent timer from keeping one-shot test processes alive unnecessarily
  if (typeof schedulerTimer.unref === 'function') {
    schedulerTimer.unref();
  }
}

export function stopCareScheduler(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
  schedulerRunning = false;
  updateSchedulerStats({
    running: false,
    lastTickMs,
    monitoredWorkspaces: monitoredWorkspaces.size,
    eventsTriggeredCount,
  });
}
