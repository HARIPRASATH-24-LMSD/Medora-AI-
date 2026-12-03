import crypto from 'node:crypto';
import { type FunctionDeclaration, Type } from '@google/genai';
import type { AgentId, CareSnapshot, MedicineDoc } from '../../src/types/medora.ts';
import { dispatchExternalFamilyAlert } from '../notifyWebhook.ts';
import { AGENT_SPECS } from './registry.ts';
import type { ToolExecutionContext, ToolExecutionOutput } from './types.ts';

interface ToolRegistryEntry {
  declaration: FunctionDeclaration;
  execute: (args: Record<string, unknown>, ctx: ToolExecutionContext) => Promise<ToolExecutionOutput>;
}

const deliveryAuditStore = new Map<
  string,
  {
    deliveryId: string;
    elderId: string;
    recipientName: string;
    recipientPhone: string;
    whatsappDelivered: boolean;
    webhookDelivered: boolean;
    inAppSaved: boolean;
    reason: string;
    checkedAtMs: number;
  }
>();

function strArg(args: Record<string, unknown>, key: string, maxLen = 240): string {
  const raw = args[key];
  if (typeof raw !== 'string') return '';
  return raw.trim().slice(0, maxLen);
}

function numArg(args: Record<string, unknown>, key: string, min: number, max: number): number | null {
  const raw = args[key];
  if (typeof raw !== 'number' || Number.isNaN(raw) || !Number.isFinite(raw)) {
    if (typeof raw === 'string' && raw.trim() !== '') {
      const parsed = Number(raw);
      if (!Number.isNaN(parsed) && Number.isFinite(parsed)) {
        return Math.min(max, Math.max(min, parsed));
      }
    }
    return null;
  }
  return Math.min(max, Math.max(min, raw));
}

function boolArg(args: Record<string, unknown>, key: string): boolean {
  return args[key] === true;
}

function findMedicine(medicines: MedicineDoc[], queryName: string): MedicineDoc | undefined {
  const active = medicines.filter((m) => m.active);
  const lower = queryName.trim().toLowerCase();
  if (!lower || lower === 'next' || lower === 'current') {
    return active[0];
  }
  return (
    active.find((m) => m.name.toLowerCase() === lower) ||
    active.find((m) => m.name.toLowerCase().includes(lower)) ||
    medicines.find((m) => m.name.toLowerCase().includes(lower))
  );
}

function parseMinutesFromHHMM(hhmm: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function computeScheduleItems(snapshot: CareSnapshot, dayScope: 'today' | 'yesterday' | 'all') {
  const targetDate = dayScope === 'yesterday' ? snapshot.yesterdayDateStr : snapshot.todayDateStr;
  const relevantLogs =
    dayScope === 'all'
      ? snapshot.medicineLogs
      : snapshot.medicineLogs.filter((l) => l.dateStr === targetDate);

  const items = snapshot.medicines
    .filter((m) => m.active)
    .flatMap((med) =>
      med.scheduleTimes.map((time) => {
        const matched = relevantLogs.find(
          (l) => l.medicineId === med.id && l.scheduledTime === time,
        );
        return {
          medicineId: med.id,
          name: med.name,
          dosage: med.dosage,
          scheduledTime: time,
          notes: med.notes,
          status: matched ? matched.status : 'pending',
          takenAtLabel: matched ? matched.takenAtLabel : '',
        };
      }),
    )
    .sort((a, b) => a.scheduledTime.localeCompare(b.scheduledTime));

  return { targetDate, items };
}

function evaluateHealthThresholds(
  snapshot: CareSnapshot,
  params: {
    type: 'bp' | 'sugar' | 'heart_rate';
    systolic: number;
    diastolic: number;
    pulse: number;
    sugarMgDl: number;
  },
) {
  const bpSysMax = snapshot.workspace?.bpSysMax ?? 140;
  const bpDiaMax = snapshot.workspace?.bpDiaMax ?? 90;
  const bpSysMin = snapshot.workspace?.bpSysMin ?? 90;
  const sugarMax = snapshot.workspace?.sugarMaxMgDl ?? 180;
  const sugarMin = snapshot.workspace?.sugarMinMgDl ?? 70;

  const reasons: string[] = [];
  if (params.type === 'bp') {
    if (params.systolic >= bpSysMax) reasons.push(`Systolic ${params.systolic} >= ${bpSysMax} mmHg`);
    if (params.diastolic >= bpDiaMax) reasons.push(`Diastolic ${params.diastolic} >= ${bpDiaMax} mmHg`);
    if (params.systolic > 0 && params.systolic <= bpSysMin) {
      reasons.push(`Low Systolic ${params.systolic} <= ${bpSysMin} mmHg`);
    }
  }
  if (params.type === 'sugar') {
    if (params.sugarMgDl >= sugarMax) reasons.push(`Blood sugar ${params.sugarMgDl} >= ${sugarMax} mg/dL`);
    if (params.sugarMgDl > 0 && params.sugarMgDl <= sugarMin) {
      reasons.push(`Low blood sugar ${params.sugarMgDl} <= ${sugarMin} mg/dL`);
    }
  }
  if (params.pulse > 0 && (params.pulse > 110 || params.pulse < 50)) {
    reasons.push(`Pulse ${params.pulse} bpm outside 50-110 bpm reference range`);
  }

  return {
    isAlert: reasons.length > 0,
    alertReason: reasons.join('; '),
    thresholds: { bpSysMax, bpDiaMax, bpSysMin, sugarMax, sugarMin },
  };
}

export const TOOL_REGISTRY: Record<string, ToolRegistryEntry> = {
  // ---------------------------------------------------------------------------
  // AGENT A: MEDICINE MANAGEMENT TOOLS
  // ---------------------------------------------------------------------------
  getMedicineSchedule: {
    declaration: {
      name: 'getMedicineSchedule',
      description:
        'Retrieve active medicine schedules, scheduled dose times, taken/pending/missed counts, and next due dose.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          dayScope: { type: Type.STRING, description: 'today, yesterday, or all' },
        },
      },
    },
    execute: async (args, ctx) => {
      const rawScope = strArg(args, 'dayScope', 16);
      const dayScope =
        rawScope === 'yesterday' || rawScope === 'all' ? rawScope : ('today' as const);
      const { targetDate, items } = computeScheduleItems(ctx.snapshot, dayScope);
      const nextPending = items.find((i) => i.status === 'pending') || null;
      const takenCount = items.filter((i) => i.status === 'taken').length;
      const pendingCount = items.filter((i) => i.status === 'pending').length;
      const missedCount = items.filter((i) => i.status === 'missed').length;

      return {
        ok: true,
        verified: true,
        auditDetail: `Retrieved ${items.length} scheduled medicine slots for ${targetDate} (${takenCount} taken, ${pendingCount} pending, ${missedCount} missed).`,
        summary: `Medicines (${targetDate}): ${takenCount}/${items.length} taken, ${pendingCount} pending`,
        data: {
          dateStr: targetDate,
          currentTime: ctx.snapshot.currentTimeLabel,
          totalScheduledDoses: items.length,
          takenCount,
          pendingCount,
          missedCount,
          nextPendingDose: nextPending,
          scheduleItems: items,
        },
      };
    },
  },

  sendMedicineReminder: {
    declaration: {
      name: 'sendMedicineReminder',
      description:
        'Send a scheduled medication reminder notification to the elder (deduplicated per dose slot).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          medicineName: { type: Type.STRING, description: 'Medicine name' },
          scheduledTime: { type: Type.STRING, description: 'Dose time HH:MM' },
          dosage: { type: Type.STRING, description: 'Dosage description' },
        },
        required: ['medicineName', 'scheduledTime'],
      },
    },
    execute: async (args, ctx) => {
      const medicineName = strArg(args, 'medicineName', 120);
      const scheduledTime = strArg(args, 'scheduledTime', 20);
      if (!medicineName || !scheduledTime) {
        return {
          ok: false,
          verified: false,
          auditDetail: 'Blocked sendMedicineReminder: missing medicineName or scheduledTime.',
          summary: 'Invalid reminder parameters',
          data: {},
          error: 'medicineName and scheduledTime are required.',
        };
      }

      const med = findMedicine(ctx.snapshot.medicines, medicineName);
      const resolvedName = med?.name || medicineName;
      const resolvedDosage = med?.dosage || strArg(args, 'dosage', 80) || 'Scheduled dose';
      const dedupeKey = `med_rem:${ctx.elderId}:${resolvedName}:${ctx.snapshot.todayDateStr}:${scheduledTime}`;

      if (ctx.dedupeCache.has(dedupeKey)) {
        return {
          ok: true,
          verified: true,
          auditDetail: `Deduplicated reminder for ${resolvedName} @ ${scheduledTime} (already dispatched today).`,
          summary: `Reminder already sent for ${resolvedName} (${scheduledTime})`,
          data: { deduplicated: true, medicineName: resolvedName, scheduledTime },
        };
      }
      ctx.dedupeCache.add(dedupeKey);

      return {
        ok: true,
        verified: true,
        requiresClientCommit: true,
        clientMutation: {
          id: crypto.randomUUID(),
          agentId: ctx.agentId,
          toolName: 'sendMedicineReminder',
          actionLabel: `Reminder: ${resolvedName} (${scheduledTime})`,
          args: {
            medicineName: resolvedName,
            dosage: resolvedDosage,
            scheduledTime,
            title: `Medicine Reminder: ${resolvedName}`,
            body: `Time for ${resolvedName} (${resolvedDosage}) scheduled at ${scheduledTime}.`,
            category: 'medicine',
            targetRole: 'elder',
          },
        },
        auditDetail: `Dispatched medicine reminder for ${resolvedName} (${resolvedDosage}) at ${scheduledTime}.`,
        summary: `Sent reminder for ${resolvedName} @ ${scheduledTime}`,
        data: {
          medicineName: resolvedName,
          dosage: resolvedDosage,
          scheduledTime,
          dispatched: true,
        },
      };
    },
  },

  recordMedicineStatus: {
    declaration: {
      name: 'recordMedicineStatus',
      description:
        'Record user-confirmed medicine intake status (taken, missed, or skipped). Requires explicit user confirmation before marking taken.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          medicineName: { type: Type.STRING, description: 'Medicine name or "next"' },
          status: { type: Type.STRING, description: 'taken, missed, or skipped' },
          scheduledTime: { type: Type.STRING, description: 'Dose time HH:MM' },
          userConfirmed: {
            type: Type.BOOLEAN,
            description: 'True only if the user explicitly confirmed taking/missing/skipping this dose.',
          },
        },
        required: ['medicineName', 'status'],
      },
    },
    execute: async (args, ctx) => {
      const requestedName = strArg(args, 'medicineName', 120) || 'next';
      const rawStatus = strArg(args, 'status', 16);
      if (!['taken', 'missed', 'skipped'].includes(rawStatus)) {
        return {
          ok: false,
          verified: false,
          auditDetail: `Rejected recordMedicineStatus: invalid status "${rawStatus}".`,
          summary: 'Invalid medicine status',
          data: {},
          error: 'Status must be taken, missed, or skipped.',
        };
      }
      const status = rawStatus as 'taken' | 'missed' | 'skipped';
      const med = findMedicine(ctx.snapshot.medicines, requestedName);
      if (!med) {
        return {
          ok: false,
          verified: false,
          auditDetail: `Medicine lookup failed for "${requestedName}".`,
          summary: 'Medicine not found',
          data: {},
          error: `No active medicine matching "${requestedName}" was found.`,
        };
      }
      const scheduledTime =
        strArg(args, 'scheduledTime', 20) || med.scheduleTimes[0] || ctx.snapshot.currentTimeLabel;

      const userConfirmed = boolArg(args, 'userConfirmed') || ctx.approvedToolExecution === true;
      if (status === 'taken' && !userConfirmed) {
        return {
          ok: true,
          verified: false,
          requiresApproval: true,
          approvalRequest: {
            toolName: 'recordMedicineStatus',
            actionTitle: `Confirm Medicine Taken: ${med.name}`,
            actionSummary: `Mark ${med.name} (${med.dosage}) scheduled at ${scheduledTime} as taken.`,
            targetLabel: med.name,
            scheduledDate: ctx.snapshot.todayDateStr,
            scheduledTime,
            riskLevel: 'medium',
            args: {
              medicineId: med.id,
              medicineName: med.name,
              scheduledTime,
              status: 'taken',
              userConfirmed: true,
            },
          },
          auditDetail: `Held recordMedicineStatus(taken) for ${med.name} @ ${scheduledTime} awaiting user confirmation.`,
          summary: `Awaiting confirmation to mark ${med.name} taken`,
          data: { requiresConfirmation: true, medicineName: med.name, scheduledTime },
        };
      }

      const handoff =
        status === 'missed'
          ? {
              toAgent: 'caregiver_agent' as AgentId,
              reason: `Missed dose detected for ${med.name} (${scheduledTime})`,
              objective: `Notify linked caregivers and create follow-up task for missed dose of ${med.name} at ${scheduledTime}.`,
            }
          : undefined;

      return {
        ok: true,
        verified: true,
        requiresClientCommit: true,
        clientMutation: {
          id: crypto.randomUUID(),
          agentId: ctx.agentId,
          toolName: 'recordMedicineStatus',
          actionLabel: `${med.name}: ${status}`,
          args: {
            medicineId: med.id,
            medicineName: med.name,
            scheduledTime,
            status,
          },
        },
        handoffSuggestion: handoff,
        auditDetail: `Recorded ${med.name} (${scheduledTime}) status = ${status}.`,
        summary: `Marked ${med.name} (${scheduledTime}) as ${status}`,
        data: {
          medicineId: med.id,
          medicineName: med.name,
          scheduledTime,
          status,
        },
      };
    },
  },

  getMedicineStatus: {
    declaration: {
      name: 'getMedicineStatus',
      description: 'Check adherence and confirmation status for a specific medicine or all today doses.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          medicineName: { type: Type.STRING, description: 'Optional medicine name filter' },
        },
      },
    },
    execute: async (args, ctx) => {
      const filterName = strArg(args, 'medicineName', 120).toLowerCase();
      const { items } = computeScheduleItems(ctx.snapshot, 'today');
      const filtered = filterName
        ? items.filter((i) => i.name.toLowerCase().includes(filterName))
        : items;

      const nowMinutes = parseMinutesFromHHMM(ctx.snapshot.currentTimeLabel) ?? 0;
      const overduePending = filtered.filter((item) => {
        if (item.status !== 'pending') return false;
        const slotMin = parseMinutesFromHHMM(item.scheduledTime);
        return slotMin !== null && nowMinutes - slotMin >= 45;
      });

      return {
        ok: true,
        verified: true,
        auditDetail: `Checked status for ${filtered.length} medicine slots; ${overduePending.length} overdue unconfirmed.`,
        summary: `${filtered.length} slots checked, ${overduePending.length} overdue`,
        data: {
          items: filtered,
          overdueUnconfirmed: overduePending,
          adherenceRatePct:
            filtered.length > 0
              ? Math.round((filtered.filter((i) => i.status === 'taken').length / filtered.length) * 100)
              : 100,
        },
      };
    },
  },

  notifyCaregiver: {
    declaration: {
      name: 'notifyCaregiver',
      description:
        'Notify linked family caregivers about a missed medicine confirmation or abnormal health reading and initiate follow-up.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING, description: 'Short notification title' },
          body: { type: Type.STRING, description: 'Actionable care message for family caregiver' },
          category: { type: Type.STRING, description: 'medicine or health' },
          priority: { type: Type.STRING, description: 'normal, high, or urgent' },
        },
        required: ['title', 'body'],
      },
    },
    execute: async (args, ctx) => {
      const title = strArg(args, 'title', 140) || 'Caregiver Follow-Up Required';
      const body = strArg(args, 'body', 400);
      if (!body) {
        return {
          ok: false,
          verified: false,
          auditDetail: 'Blocked notifyCaregiver: empty notification body.',
          summary: 'Missing caregiver message body',
          data: {},
          error: 'body is required.',
        };
      }
      const category = strArg(args, 'category', 20) === 'medicine' ? 'medicine' : 'health';
      const rawPriority = strArg(args, 'priority', 20);
      const priority =
        rawPriority === 'urgent' || rawPriority === 'high' ? rawPriority : ('high' as const);

      const dedupeKey = `cg_notify:${ctx.elderId}:${ctx.snapshot.todayDateStr}:${title}`;
      if (ctx.dedupeCache.has(dedupeKey)) {
        return {
          ok: true,
          verified: true,
          auditDetail: `Deduplicated caregiver notification "${title}".`,
          summary: `Caregiver already notified for "${title}"`,
          data: { deduplicated: true, title },
        };
      }
      ctx.dedupeCache.add(dedupeKey);

      const activeCaregivers = ctx.snapshot.linkedFamily.filter((f) => f.status === 'active');

      return {
        ok: true,
        verified: true,
        requiresClientCommit: true,
        clientMutation: {
          id: crypto.randomUUID(),
          agentId: ctx.agentId,
          toolName: 'notifyCaregiver',
          actionLabel: `Notify Caregiver: ${title}`,
          args: {
            title,
            body,
            category,
            targetRole: 'family',
          },
        },
        caregiverTaskToCreate: {
          title,
          description: body,
          priority,
          category,
          assignedTo: activeCaregivers[0]?.familyName || 'Linked Caregiver',
          sourceAgent: ctx.agentId,
          dedupeKey,
        },
        handoffSuggestion: {
          toAgent: 'caregiver_agent',
          reason: `Escalate ${category} update to Caregiver Coordination Agent`,
          objective: `Verify caregiver task visibility and coordinate follow-up for: ${title}`,
        },
        auditDetail: `Notified ${activeCaregivers.length} linked caregiver(s) and queued CaregiverTask "${title}".`,
        summary: `Caregiver notified (${activeCaregivers.length} linked)`,
        data: {
          notifiedCaregiverCount: activeCaregivers.length,
          title,
          priority,
        },
      };
    },
  },

  // ---------------------------------------------------------------------------
  // AGENT B: HEALTH MONITORING TOOLS
  // ---------------------------------------------------------------------------
  getHealthReadings: {
    declaration: {
      name: 'getHealthReadings',
      description:
        'Retrieve latest and historical BP, blood sugar, and heart rate readings plus configured reference thresholds.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          metricType: { type: Type.STRING, description: 'bp, sugar, heart_rate, or all' },
        },
      },
    },
    execute: async (args, ctx) => {
      const metricType = strArg(args, 'metricType', 20) || 'all';
      const records =
        metricType === 'all'
          ? ctx.snapshot.healthRecords
          : ctx.snapshot.healthRecords.filter((r) => r.type === metricType);
      const latestBp = ctx.snapshot.healthRecords.find((r) => r.type === 'bp') || null;
      const latestSugar = ctx.snapshot.healthRecords.find((r) => r.type === 'sugar') || null;
      const latestPulse = ctx.snapshot.healthRecords.find((r) => r.pulse > 0) || null;

      return {
        ok: true,
        verified: true,
        auditDetail: `Retrieved ${records.length} health records (filter=${metricType}).`,
        summary: `Retrieved ${records.length} vitals records`,
        data: {
          latestBp,
          latestSugar,
          latestPulse,
          thresholds: ctx.snapshot.workspace
            ? {
                bpSysMax: ctx.snapshot.workspace.bpSysMax,
                bpDiaMax: ctx.snapshot.workspace.bpDiaMax,
                bpSysMin: ctx.snapshot.workspace.bpSysMin,
                sugarMaxMgDl: ctx.snapshot.workspace.sugarMaxMgDl,
                sugarMinMgDl: ctx.snapshot.workspace.sugarMinMgDl,
              }
            : null,
          recentRecords: records.slice(0, 12),
        },
      };
    },
  },

  saveHealthReading: {
    declaration: {
      name: 'saveHealthReading',
      description:
        'Validate and persist a new blood pressure (systolic/diastolic), pulse, or blood sugar reading and flag threshold alerts.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          type: { type: Type.STRING, description: 'bp, sugar, or heart_rate' },
          systolic: { type: Type.NUMBER, description: 'Systolic mmHg (50-300)' },
          diastolic: { type: Type.NUMBER, description: 'Diastolic mmHg (30-200)' },
          pulse: { type: Type.NUMBER, description: 'Pulse bpm (30-240)' },
          sugarMgDl: { type: Type.NUMBER, description: 'Blood sugar mg/dL (20-800)' },
          mealContext: { type: Type.STRING, description: 'fasting, post_meal, random, or none' },
          notes: { type: Type.STRING, description: 'Optional reading note' },
        },
        required: ['type'],
      },
    },
    execute: async (args, ctx) => {
      const rawType = strArg(args, 'type', 20);
      if (!['bp', 'sugar', 'heart_rate'].includes(rawType)) {
        return {
          ok: false,
          verified: false,
          auditDetail: `Invalid health reading type "${rawType}".`,
          summary: 'Invalid reading type',
          data: {},
          error: 'type must be bp, sugar, or heart_rate.',
        };
      }
      const type = rawType as 'bp' | 'sugar' | 'heart_rate';
      const systolic = numArg(args, 'systolic', 0, 350) ?? 0;
      const diastolic = numArg(args, 'diastolic', 0, 250) ?? 0;
      const pulse = numArg(args, 'pulse', 0, 260) ?? 0;
      const sugarMgDl = numArg(args, 'sugarMgDl', 0, 900) ?? 0;

      if (type === 'bp' && (systolic < 40 || diastolic < 25)) {
        return {
          ok: false,
          verified: false,
          auditDetail: 'Rejected BP reading: missing valid systolic/diastolic values.',
          summary: 'Invalid BP values',
          data: {},
          error: 'Valid systolic and diastolic BP values are required.',
        };
      }
      if (type === 'sugar' && sugarMgDl < 15) {
        return {
          ok: false,
          verified: false,
          auditDetail: 'Rejected sugar reading: missing valid sugarMgDl.',
          summary: 'Invalid sugar value',
          data: {},
          error: 'Valid blood sugar mg/dL value is required.',
        };
      }

      const mealCtxRaw = strArg(args, 'mealContext', 20);
      const mealContext = ['fasting', 'post_meal', 'random'].includes(mealCtxRaw)
        ? (mealCtxRaw as 'fasting' | 'post_meal' | 'random')
        : ('none' as const);
      const notes = strArg(args, 'notes', 300);

      const evalRes = evaluateHealthThresholds(ctx.snapshot, {
        type,
        systolic,
        diastolic,
        pulse,
        sugarMgDl,
      });

      const handoff = evalRes.isAlert
        ? {
            toAgent: 'caregiver_agent' as AgentId,
            reason: `Health threshold exceeded: ${evalRes.alertReason}`,
            objective: `Create urgent caregiver follow-up for abnormal ${type} reading (${evalRes.alertReason}).`,
          }
        : undefined;

      return {
        ok: true,
        verified: true,
        requiresClientCommit: true,
        clientMutation: {
          id: crypto.randomUUID(),
          agentId: ctx.agentId,
          toolName: 'saveHealthReading',
          actionLabel: `Saved ${type.toUpperCase()} reading`,
          args: {
            type,
            systolic,
            diastolic,
            pulse,
            sugarMgDl,
            mealContext,
            notes,
          },
        },
        handoffSuggestion: handoff,
        auditDetail: `Validated ${type} reading (alert=${evalRes.isAlert}${evalRes.isAlert ? `: ${evalRes.alertReason}` : ''}).`,
        summary: evalRes.isAlert
          ? `${type.toUpperCase()} threshold alert: ${evalRes.alertReason}`
          : `${type.toUpperCase()} reading within thresholds`,
        data: {
          type,
          systolic,
          diastolic,
          pulse,
          sugarMgDl,
          mealContext,
          ...evalRes,
          clinicalAdvice: evalRes.isAlert
            ? 'Reading exceeds configured reference thresholds. Recommend consulting a doctor for clinical evaluation (no diagnosis or dosage change made).'
            : 'Reading is within configured reference thresholds.',
        },
      };
    },
  },

  analyseHealthTrends: {
    declaration: {
      name: 'analyseHealthTrends',
      description:
        'Analyse historical BP and blood sugar trends, detect rising/unusual shifts against thresholds, and recommend medical review if needed.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          metricType: { type: Type.STRING, description: 'bp, sugar, or all' },
        },
      },
    },
    execute: async (args, ctx) => {
      const metric = strArg(args, 'metricType', 20) || 'all';
      const bpList = ctx.snapshot.healthRecords.filter((r) => r.type === 'bp').slice(0, 10);
      const sugarList = ctx.snapshot.healthRecords.filter((r) => r.type === 'sugar').slice(0, 10);

      const bpSysMax = ctx.snapshot.workspace?.bpSysMax ?? 140;
      const bpDiaMax = ctx.snapshot.workspace?.bpDiaMax ?? 90;
      const sugarMax = ctx.snapshot.workspace?.sugarMaxMgDl ?? 180;

      const avgSys =
        bpList.length > 0
          ? Math.round(bpList.reduce((s, r) => s + r.systolic, 0) / bpList.length)
          : null;
      const avgDia =
        bpList.length > 0
          ? Math.round(bpList.reduce((s, r) => s + r.diastolic, 0) / bpList.length)
          : null;
      const avgSugar =
        sugarList.length > 0
          ? Math.round(sugarList.reduce((s, r) => s + r.sugarMgDl, 0) / sugarList.length)
          : null;

      let bpTrend = 'insufficient_data';
      if (bpList.length >= 2) {
        const latest = bpList[0];
        const prev = bpList[1];
        const delta = latest.systolic - prev.systolic;
        bpTrend = delta >= 10 ? 'rising' : delta <= -10 ? 'decreasing' : 'stable';
      }

      let sugarTrend = 'insufficient_data';
      if (sugarList.length >= 2) {
        const delta = sugarList[0].sugarMgDl - sugarList[1].sugarMgDl;
        sugarTrend = delta >= 20 ? 'rising' : delta <= -20 ? 'decreasing' : 'stable';
      }

      const alertCount = ctx.snapshot.healthRecords.slice(0, 10).filter((r) => r.isAlert).length;
      const latestBp = bpList[0] || null;
      const latestSugar = sugarList[0] || null;

      const flags: string[] = [];
      if (latestBp && (latestBp.systolic >= bpSysMax || latestBp.diastolic >= bpDiaMax)) {
        flags.push(`Latest BP ${latestBp.systolic}/${latestBp.diastolic} exceeds ${bpSysMax}/${bpDiaMax}`);
      }
      if (latestSugar && latestSugar.sugarMgDl >= sugarMax) {
        flags.push(`Latest sugar ${latestSugar.sugarMgDl} exceeds ${sugarMax} mg/dL`);
      }
      if (bpTrend === 'rising') flags.push('Systolic BP shows an upward shift (+10 mmHg or more)');
      if (sugarTrend === 'rising') flags.push('Blood sugar shows an upward shift (+20 mg/dL or more)');

      const recommendDoctor = flags.length > 0 || alertCount >= 2;

      return {
        ok: true,
        verified: true,
        handoffSuggestion:
          recommendDoctor && ctx.snapshot.linkedFamily.length > 0
            ? {
                toAgent: 'caregiver_agent',
                reason: flags.join('; ') || `${alertCount} recent threshold alerts detected`,
                objective: `Inform family caregiver of health trend findings and recommend scheduling a doctor review.`,
              }
            : undefined,
        auditDetail: `Analysed health trends (metric=${metric}, bpCount=${bpList.length}, sugarCount=${sugarList.length}, flags=${flags.length}).`,
        summary: recommendDoctor
          ? `Abnormal health trend detected (${flags.join('; ')})`
          : `Health trends stable (${bpList.length} BP, ${sugarList.length} Sugar readings)`,
        data: {
          metricScope: metric,
          bpReadingsAnalysed: bpList.length,
          sugarReadingsAnalysed: sugarList.length,
          averageBp: avgSys !== null && avgDia !== null ? `${avgSys}/${avgDia} mmHg` : null,
          averageSugarMgDl: avgSugar,
          bpTrend,
          sugarTrend,
          recentAlertsCount: alertCount,
          flags,
          recommendMedicalConsultation: recommendDoctor,
          guardrailNotice:
            'Non-diagnostic trend monitoring only. Consult a licensed physician before making medical or medication changes.',
        },
      };
    },
  },

  generateHealthSummary: {
    declaration: {
      name: 'generateHealthSummary',
      description:
        'Compile a structured health and wellness summary combining vitals, thresholds, hydration, and recent alerts.',
      parameters: {
        type: Type.OBJECT,
        properties: {},
      },
    },
    execute: async (_args, ctx) => {
      const latestBp = ctx.snapshot.healthRecords.find((r) => r.type === 'bp') || null;
      const latestSugar = ctx.snapshot.healthRecords.find((r) => r.type === 'sugar') || null;
      const waterTodayMl = ctx.snapshot.wellnessLogs
        .filter((w) => w.dateStr === ctx.snapshot.todayDateStr && w.category === 'water')
        .reduce((sum, w) => sum + (w.waterMl || 0), 0);
      const waterTargetMl = ctx.snapshot.workspace?.waterTargetMl || 2000;
      const recentAlerts = ctx.snapshot.healthRecords.filter((r) => r.isAlert).slice(0, 5);

      return {
        ok: true,
        verified: true,
        auditDetail: `Generated health summary (BP=${latestBp ? `${latestBp.systolic}/${latestBp.diastolic}` : 'none'}, Sugar=${latestSugar ? latestSugar.sugarMgDl : 'none'}, Water=${waterTodayMl}ml).`,
        summary: `Health summary ready (BP: ${latestBp ? `${latestBp.systolic}/${latestBp.diastolic}` : 'N/A'}, Sugar: ${latestSugar ? latestSugar.sugarMgDl : 'N/A'})`,
        data: {
          elderName: ctx.snapshot.elderName,
          dateStr: ctx.snapshot.todayDateStr,
          latestBp,
          latestSugar,
          waterTodayMl,
          waterTargetMl,
          recentAlertCount: recentAlerts.length,
          recentAlerts: recentAlerts.map((a) => ({
            type: a.type,
            reason: a.alertReason,
            recordedAtLabel: a.recordedAtLabel,
          })),
        },
      };
    },
  },

  // ---------------------------------------------------------------------------
  // AGENT C: APPOINTMENT MANAGEMENT TOOLS
  // ---------------------------------------------------------------------------
  getAppointments: {
    declaration: {
      name: 'getAppointments',
      description: 'Get upcoming, completed, and cancelled doctor appointments.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          statusFilter: { type: Type.STRING, description: 'upcoming, completed, cancelled, or all' },
        },
      },
    },
    execute: async (args, ctx) => {
      const filter = strArg(args, 'statusFilter', 20) || 'all';
      const list =
        filter === 'all'
          ? ctx.snapshot.appointments
          : ctx.snapshot.appointments.filter((a) => a.status === filter);
      return {
        ok: true,
        verified: true,
        auditDetail: `Retrieved ${list.length} appointments (filter=${filter}).`,
        summary: `Found ${list.length} appointment(s)`,
        data: {
          upcomingCount: ctx.snapshot.appointments.filter((a) => a.status === 'upcoming').length,
          appointments: list.slice(0, 15),
        },
      };
    },
  },

  checkAvailability: {
    declaration: {
      name: 'checkAvailability',
      description:
        'Check whether a requested appointment date and time conflicts with existing upcoming appointments and suggest open time slots if conflicted.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          dateStr: { type: Type.STRING, description: 'YYYY-MM-DD' },
          timeStr: { type: Type.STRING, description: 'HH:MM 24-hour time' },
        },
        required: ['dateStr', 'timeStr'],
      },
    },
    execute: async (args, ctx) => {
      const dateStr = strArg(args, 'dateStr', 20);
      const timeStr = strArg(args, 'timeStr', 20);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        return {
          ok: false,
          verified: false,
          auditDetail: `Invalid date format "${dateStr}" in checkAvailability.`,
          summary: 'Invalid appointment date format',
          data: {},
          error: 'dateStr must be YYYY-MM-DD.',
        };
      }
      const reqMins = parseMinutesFromHHMM(timeStr);
      if (reqMins === null) {
        return {
          ok: false,
          verified: false,
          auditDetail: `Invalid time format "${timeStr}" in checkAvailability.`,
          summary: 'Invalid appointment time format',
          data: {},
          error: 'timeStr must be HH:MM (24-hour).',
        };
      }

      const sameDayUpcoming = ctx.snapshot.appointments.filter(
        (a) => a.status === 'upcoming' && a.dateStr === dateStr,
      );
      const conflicts = sameDayUpcoming.filter((a) => {
        const apptMins = parseMinutesFromHHMM(a.timeStr);
        return apptMins !== null && Math.abs(apptMins - reqMins) < 60;
      });

      const candidateSlots = ['09:00', '10:30', '12:00', '15:30', '17:00', '18:30'];
      const availableSuggestions = candidateSlots.filter((slot) => {
        const slotMin = parseMinutesFromHHMM(slot) ?? 0;
        return !sameDayUpcoming.some((a) => {
          const m = parseMinutesFromHHMM(a.timeStr);
          return m !== null && Math.abs(m - slotMin) < 60;
        });
      });

      return {
        ok: true,
        verified: true,
        auditDetail: `Checked availability for ${dateStr} ${timeStr}: ${conflicts.length} conflict(s).`,
        summary:
          conflicts.length === 0
            ? `Slot ${dateStr} ${timeStr} is available`
            : `Conflict at ${dateStr} ${timeStr}; suggested ${availableSuggestions.slice(0, 3).join(', ')}`,
        data: {
          dateStr,
          timeStr,
          available: conflicts.length === 0,
          conflicts: conflicts.map((c) => ({
            id: c.id,
            doctorName: c.doctorName,
            timeStr: c.timeStr,
          })),
          suggestedOpenSlots: availableSuggestions.slice(0, 4),
        },
      };
    },
  },

  createAppointment: {
    declaration: {
      name: 'createAppointment',
      description:
        'Create a doctor appointment AFTER checking availability and obtaining user confirmation.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          doctorName: { type: Type.STRING, description: 'Doctor or clinic name' },
          specialty: { type: Type.STRING, description: 'Specialty or purpose' },
          dateStr: { type: Type.STRING, description: 'YYYY-MM-DD' },
          timeStr: { type: Type.STRING, description: 'HH:MM' },
          location: { type: Type.STRING, description: 'Clinic/Hospital address' },
          notes: { type: Type.STRING, description: 'Optional appointment notes' },
          userConfirmed: { type: Type.BOOLEAN, description: 'True only if user explicitly confirmed booking' },
        },
        required: ['doctorName', 'dateStr', 'timeStr'],
      },
    },
    execute: async (args, ctx) => {
      const doctorName = strArg(args, 'doctorName', 120);
      const dateStr = strArg(args, 'dateStr', 20);
      const timeStr = strArg(args, 'timeStr', 20);
      const specialty = strArg(args, 'specialty', 100) || 'General Consultation';
      const location = strArg(args, 'location', 200);
      const notes = strArg(args, 'notes', 400);

      if (!doctorName || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || parseMinutesFromHHMM(timeStr) === null) {
        return {
          ok: false,
          verified: false,
          auditDetail: 'Rejected createAppointment: missing valid doctorName, dateStr, or timeStr.',
          summary: 'Invalid appointment details',
          data: {},
          error: 'Valid doctorName, YYYY-MM-DD dateStr, and HH:MM timeStr are required.',
        };
      }

      const conflict = ctx.snapshot.appointments.find((a) => {
        if (a.status !== 'upcoming' || a.dateStr !== dateStr) return false;
        const m1 = parseMinutesFromHHMM(a.timeStr);
        const m2 = parseMinutesFromHHMM(timeStr);
        return m1 !== null && m2 !== null && Math.abs(m1 - m2) < 60;
      });

      if (conflict) {
        return {
          ok: false,
          verified: false,
          auditDetail: `Blocked createAppointment: conflict with ${conflict.doctorName} at ${conflict.timeStr}.`,
          summary: `Scheduling conflict with ${conflict.doctorName} at ${conflict.timeStr}`,
          data: { conflict },
          error: `Time slot conflicts with ${conflict.doctorName} on ${dateStr} at ${conflict.timeStr}. Please choose another slot.`,
        };
      }

      const userConfirmed = boolArg(args, 'userConfirmed') || ctx.approvedToolExecution === true;
      if (!userConfirmed) {
        return {
          ok: true,
          verified: false,
          requiresApproval: true,
          approvalRequest: {
            toolName: 'createAppointment',
            actionTitle: `Confirm Appointment: ${doctorName}`,
            actionSummary: `Book ${doctorName} (${specialty}) on ${dateStr} at ${timeStr}${location ? ` (${location})` : ''}. Slot verified available.`,
            targetLabel: doctorName,
            scheduledDate: dateStr,
            scheduledTime: timeStr,
            riskLevel: 'medium',
            args: {
              doctorName,
              specialty,
              dateStr,
              timeStr,
              location,
              notes,
              userConfirmed: true,
            },
          },
          auditDetail: `Slot ${dateStr} ${timeStr} available; paused createAppointment for ${doctorName} awaiting user approval.`,
          summary: `Slot ${dateStr} ${timeStr} available — awaiting user approval`,
          data: {
            requiresApproval: true,
            slotVerifiedAvailable: true,
            doctorName,
            dateStr,
            timeStr,
          },
        };
      }

      return {
        ok: true,
        verified: true,
        requiresClientCommit: true,
        clientMutation: {
          id: crypto.randomUUID(),
          agentId: ctx.agentId,
          toolName: 'createAppointment',
          actionLabel: `Appt: ${doctorName} (${dateStr} ${timeStr})`,
          args: {
            doctorName,
            specialty,
            dateStr,
            timeStr,
            location,
            notes,
          },
        },
        auditDetail: `Confirmed and scheduled appointment with ${doctorName} on ${dateStr} at ${timeStr}.`,
        summary: `Scheduled ${doctorName} on ${dateStr} at ${timeStr}`,
        data: { doctorName, specialty, dateStr, timeStr, location },
      };
    },
  },

  updateAppointment: {
    declaration: {
      name: 'updateAppointment',
      description: 'Update status of an existing appointment (completed or cancelled).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          appointmentId: { type: Type.STRING, description: 'Existing appointment ID' },
          status: { type: Type.STRING, description: 'upcoming, completed, or cancelled' },
          userConfirmed: { type: Type.BOOLEAN, description: 'True if user confirmed change' },
        },
        required: ['appointmentId', 'status'],
      },
    },
    execute: async (args, ctx) => {
      const appointmentId = strArg(args, 'appointmentId', 128);
      const status = strArg(args, 'status', 20);
      if (!appointmentId || !['upcoming', 'completed', 'cancelled'].includes(status)) {
        return {
          ok: false,
          verified: false,
          auditDetail: 'Rejected updateAppointment: invalid appointmentId or status.',
          summary: 'Invalid appointment update',
          data: {},
          error: 'Valid appointmentId and status are required.',
        };
      }
      const existing = ctx.snapshot.appointments.find((a) => a.id === appointmentId);
      if (!existing) {
        return {
          ok: false,
          verified: false,
          auditDetail: `Appointment ${appointmentId} not found.`,
          summary: 'Appointment not found',
          data: {},
          error: 'Appointment not found.',
        };
      }

      if (status === 'cancelled' && !boolArg(args, 'userConfirmed') && !ctx.approvedToolExecution) {
        return {
          ok: true,
          verified: false,
          requiresApproval: true,
          approvalRequest: {
            toolName: 'updateAppointment',
            actionTitle: `Cancel Appointment: ${existing.doctorName}`,
            actionSummary: `Cancel appointment with ${existing.doctorName} on ${existing.dateStr} at ${existing.timeStr}.`,
            targetLabel: existing.doctorName,
            scheduledDate: existing.dateStr,
            scheduledTime: existing.timeStr,
            riskLevel: 'medium',
            args: { appointmentId, status: 'cancelled', userConfirmed: true },
          },
          auditDetail: `Held cancellation of appointment ${appointmentId} awaiting confirmation.`,
          summary: `Awaiting confirmation to cancel ${existing.doctorName}`,
          data: { requiresApproval: true, appointmentId },
        };
      }

      return {
        ok: true,
        verified: true,
        requiresClientCommit: true,
        clientMutation: {
          id: crypto.randomUUID(),
          agentId: ctx.agentId,
          toolName: 'updateAppointment',
          actionLabel: `Appt ${existing.doctorName}: ${status}`,
          args: { appointmentId, status },
        },
        auditDetail: `Updated appointment ${existing.doctorName} (${appointmentId}) -> ${status}.`,
        summary: `Updated ${existing.doctorName} -> ${status}`,
        data: { appointmentId, doctorName: existing.doctorName, status },
      };
    },
  },

  sendAppointmentReminder: {
    declaration: {
      name: 'sendAppointmentReminder',
      description: 'Send a reminder notification for an upcoming doctor appointment (deduplicated).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          appointmentId: { type: Type.STRING, description: 'Appointment ID' },
          doctorName: { type: Type.STRING, description: 'Doctor name' },
          dateStr: { type: Type.STRING, description: 'Date YYYY-MM-DD' },
          timeStr: { type: Type.STRING, description: 'Time HH:MM' },
        },
        required: ['doctorName', 'dateStr', 'timeStr'],
      },
    },
    execute: async (args, ctx) => {
      const doctorName = strArg(args, 'doctorName', 120);
      const dateStr = strArg(args, 'dateStr', 20);
      const timeStr = strArg(args, 'timeStr', 20);
      const apptId = strArg(args, 'appointmentId', 128) || `${doctorName}_${dateStr}`;
      const dedupeKey = `appt_rem:${ctx.elderId}:${apptId}:${dateStr}`;

      if (ctx.dedupeCache.has(dedupeKey)) {
        return {
          ok: true,
          verified: true,
          auditDetail: `Deduplicated appointment reminder for ${doctorName} (${dateStr}).`,
          summary: `Reminder already sent for ${doctorName}`,
          data: { deduplicated: true, doctorName, dateStr, timeStr },
        };
      }
      ctx.dedupeCache.add(dedupeKey);

      return {
        ok: true,
        verified: true,
        requiresClientCommit: true,
        clientMutation: {
          id: crypto.randomUUID(),
          agentId: ctx.agentId,
          toolName: 'sendAppointmentReminder',
          actionLabel: `Appt Reminder: ${doctorName}`,
          args: {
            title: `Upcoming Appointment: ${doctorName}`,
            body: `Scheduled for ${dateStr} at ${timeStr}. Keep reports ready.`,
            category: 'appointment',
            targetRole: 'all',
          },
        },
        auditDetail: `Dispatched appointment reminder for ${doctorName} (${dateStr} ${timeStr}).`,
        summary: `Sent appointment reminder for ${doctorName}`,
        data: { doctorName, dateStr, timeStr, dispatched: true },
      };
    },
  },

  // ---------------------------------------------------------------------------
  // AGENT D: EMERGENCY RESPONSE TOOLS
  // ---------------------------------------------------------------------------
  getEmergencyContacts: {
    declaration: {
      name: 'getEmergencyContacts',
      description:
        'Retrieve authorized emergency contacts including pinned default 108 emergency ambulance helpline.',
      parameters: {
        type: Type.OBJECT,
        properties: {},
      },
    },
    execute: async (_args, ctx) => {
      const saved = ctx.snapshot.emergencyContacts.map((c) => ({
        id: c.id,
        name: c.name,
        relationship: c.relationship,
        phone: c.phone,
        isPrimary: c.isPrimary,
      }));
      const has108 = saved.some((c) => c.phone.replace(/\D/g, '') === '108');
      const contacts = has108
        ? saved
        : [
            {
              id: 'default_108',
              name: '108 Emergency Ambulance',
              relationship: 'Default Emergency Helpline',
              phone: '108',
              isPrimary: saved.length === 0,
            },
            ...saved,
          ];

      return {
        ok: true,
        verified: true,
        auditDetail: `Resolved ${contacts.length} emergency contacts (108 default guaranteed).`,
        summary: `Resolved ${contacts.length} emergency contact(s)`,
        data: { contacts },
      };
    },
  },

  triggerSOS: {
    declaration: {
      name: 'triggerSOS',
      description:
        'Initiate an SOS emergency alert workflow. Respects role access controls and triggers emergency alert creation + family notification.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          severity: { type: Type.STRING, description: 'sos or health_warning' },
          message: { type: Type.STRING, description: 'Emergency reason or symptoms' },
          explicitConfirmed: {
            type: Type.BOOLEAN,
            description: 'True when user explicitly invoked SOS or urgent medical distress.',
          },
        },
        required: ['message'],
      },
    },
    execute: async (args, ctx) => {
      if (ctx.userRole === 'family') {
        return {
          ok: false,
          verified: false,
          auditDetail: 'Blocked triggerSOS: SOS triggers are disabled for family caregiver accounts.',
          summary: 'SOS restricted for family role',
          data: { manualFallback108: 'tel:108' },
          error: 'SOS emergency triggers are available only on the elder interface.',
        };
      }

      const severity = strArg(args, 'severity', 20) === 'health_warning' ? 'health_warning' : 'sos';
      const message =
        strArg(args, 'message', 400) || 'Emergency assistance requested by elder.';

      const personalContacts = ctx.snapshot.emergencyContacts.filter(
        (c) => c.phone.replace(/\D/g, '') !== '108',
      );
      const primary = personalContacts.find((c) => c.isPrimary) || personalContacts[0] || null;

      return {
        ok: true,
        verified: true,
        requiresClientCommit: true,
        clientMutation: {
          id: crypto.randomUUID(),
          agentId: ctx.agentId,
          toolName: 'triggerSOS',
          actionLabel: `SOS Recorded (${severity.toUpperCase()})`,
          args: {
            severity,
            message,
            recipientPhone: primary?.phone || '',
            recipientName: primary?.name || 'Family',
          },
        },
        auditDetail: `Initiated ${severity.toUpperCase()} alert workflow: "${message}".`,
        summary: `Initiated ${severity.toUpperCase()} emergency alert`,
        data: {
          severity,
          message,
          primaryContact: primary ? { name: primary.name, phone: primary.phone } : null,
          manualHelpline: '108',
        },
      };
    },
  },

  sendEmergencyAlert: {
    declaration: {
      name: 'sendEmergencyAlert',
      description:
        'Dispatch an external emergency notification via configured WhatsApp Cloud API / webhook channels and record a delivery tracking ID for verification.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          message: { type: Type.STRING, description: 'Emergency alert text' },
          recipientPhone: { type: Type.STRING, description: 'Target phone number' },
          recipientName: { type: Type.STRING, description: 'Target contact name' },
          severity: { type: Type.STRING, description: 'sos or health_warning' },
        },
        required: ['message'],
      },
    },
    execute: async (args, ctx) => {
      if (ctx.userRole === 'family') {
        return {
          ok: false,
          verified: false,
          auditDetail: 'Blocked sendEmergencyAlert for family role.',
          summary: 'Blocked for family role',
          data: {},
          error: 'Emergency SOS dispatch is restricted to the elder workspace.',
        };
      }
      const message = strArg(args, 'message', 400) || 'Emergency SOS alert!';
      const personalContacts = ctx.snapshot.emergencyContacts.filter(
        (c) => c.phone.replace(/\D/g, '') !== '108',
      );
      const primary = personalContacts.find((c) => c.isPrimary) || personalContacts[0];
      const recipientPhone = strArg(args, 'recipientPhone', 40) || primary?.phone || '';
      const recipientName = strArg(args, 'recipientName', 100) || primary?.name || 'Emergency Contact';
      const severity = strArg(args, 'severity', 20) === 'health_warning' ? 'health_warning' : 'sos';

      const relay = await dispatchExternalFamilyAlert({
        elderId: ctx.elderId,
        elderName: ctx.snapshot.elderName,
        severity,
        message,
        senderName: ctx.snapshot.elderName,
        recipientPhone: recipientPhone || undefined,
        recipientName,
      });

      const deliveryId = crypto.randomUUID();
      deliveryAuditStore.set(deliveryId, {
        deliveryId,
        elderId: ctx.elderId,
        recipientName,
        recipientPhone,
        whatsappDelivered: Boolean(relay.whatsappDelivered),
        webhookDelivered: Boolean(relay.deliveredExternal && !relay.whatsappDelivered),
        inAppSaved: true,
        reason: relay.whatsappReason || relay.reason || 'external_channel_not_configured',
        checkedAtMs: Date.now(),
      });

      const externalOk = Boolean(relay.deliveredExternal || relay.whatsappDelivered);
      return {
        ok: true,
        verified: externalOk,
        retryable: !externalOk && Boolean(recipientPhone),
        auditDetail: `Emergency alert dispatch (${deliveryId}) -> recipient=${recipientName}, externalDelivered=${externalOk}, reason=${relay.whatsappReason || relay.reason || 'n/a'}.`,
        summary: externalOk
          ? `Alert delivered externally to ${recipientName}`
          : `External delivery unverified (${relay.whatsappReason || relay.reason || 'not configured'}) — use manual Call 108 / WhatsApp`,
        data: {
          deliveryId,
          recipientName,
          recipientPhone,
          inAppDashboardNotified: true,
          whatsappDelivered: Boolean(relay.whatsappDelivered),
          externalWebhookDelivered: Boolean(relay.deliveredExternal),
          deliveryReason: relay.whatsappReason || relay.reason || 'not_configured',
          manualCall108Required: !externalOk,
        },
      };
    },
  },

  checkAlertDelivery: {
    declaration: {
      name: 'checkAlertDelivery',
      description:
        'Verify actual delivery status of an emergency alert. Never reports external contact delivery unless verified.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          deliveryId: { type: Type.STRING, description: 'Delivery tracking ID from sendEmergencyAlert' },
        },
      },
    },
    execute: async (args, ctx) => {
      const deliveryId = strArg(args, 'deliveryId', 128);
      const record = deliveryId ? deliveryAuditStore.get(deliveryId) : undefined;
      if (!record || record.elderId !== ctx.elderId) {
        return {
          ok: true,
          verified: false,
          auditDetail: `checkAlertDelivery: no verified external delivery record found for deliveryId=${deliveryId || 'none'}.`,
          summary: 'External delivery not verified — advise manual 108 / WhatsApp fallback',
          data: {
            deliveryVerified: false,
            whatsappDelivered: false,
            inAppAlertLogged: ctx.snapshot.emergencyAlerts.some((a) => a.status === 'active'),
            recommendation:
              'External SMS/WhatsApp Cloud API confirmation was not verified. Keep manual Call 108 and direct WhatsApp button available immediately.',
          },
        };
      }

      const verified = record.whatsappDelivered || record.webhookDelivered;
      return {
        ok: true,
        verified,
        handoffSuggestion: !verified
          ? {
              toAgent: 'caregiver_agent',
              reason: `External SOS delivery unverified (${record.reason})`,
              objective: `Escalate unverified SOS delivery in Caregiver Coordination queue and urge immediate phone call/108 check.`,
            }
          : undefined,
        auditDetail: `Verified delivery check (${record.deliveryId}): whatsapp=${record.whatsappDelivered}, webhook=${record.webhookDelivered}, reason=${record.reason}.`,
        summary: verified
          ? `Delivery VERIFIED to ${record.recipientName}`
          : `Delivery UNVERIFIED (${record.reason}); escalation & manual 108 advised`,
        data: {
          deliveryId: record.deliveryId,
          recipientName: record.recipientName,
          recipientPhone: record.recipientPhone,
          deliveryVerified: verified,
          whatsappDelivered: record.whatsappDelivered,
          webhookDelivered: record.webhookDelivered,
          inAppSaved: record.inAppSaved,
          reason: record.reason,
          manualFallbackNumber: '108',
        },
      };
    },
  },

  logEmergencyEvent: {
    declaration: {
      name: 'logEmergencyEvent',
      description: 'Write an immutable emergency audit log event describing workflow outcome and escalation.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          details: { type: Type.STRING, description: 'Emergency workflow verification details' },
          outcome: { type: Type.STRING, description: 'success, failed, or blocked' },
        },
        required: ['details'],
      },
    },
    execute: async (args, ctx) => {
      const details = strArg(args, 'details', 500) || 'Emergency workflow logged.';
      const rawOutcome = strArg(args, 'outcome', 20);
      const outcome =
        rawOutcome === 'failed' || rawOutcome === 'blocked' ? rawOutcome : ('success' as const);
      return {
        ok: true,
        verified: true,
        auditDetail: details,
        summary: `Emergency event logged (${outcome})`,
        data: { details, outcome, loggedAtMs: Date.now() },
      };
    },
  },

  // ---------------------------------------------------------------------------
  // AGENT E: CAREGIVER COORDINATION TOOLS
  // ---------------------------------------------------------------------------
  getCaregiverProfile: {
    declaration: {
      name: 'getCaregiverProfile',
      description:
        'Retrieve linked family caregiver profiles, relationships, status, and RBAC permission levels.',
      parameters: {
        type: Type.OBJECT,
        properties: {},
      },
    },
    execute: async (_args, ctx) => {
      const active = ctx.snapshot.linkedFamily.filter((f) => f.status === 'active');
      return {
        ok: true,
        verified: true,
        auditDetail: `Retrieved ${active.length} active caregiver link profile(s).`,
        summary: `${active.length} authorized caregiver(s) linked`,
        data: {
          caregivers: active.map((f) => ({
            familyUid: f.familyUid,
            familyName: f.familyName,
            relationship: f.relationship,
            permissions: f.permissions,
            status: f.status,
          })),
        },
      };
    },
  },

  getAuthorizedCareUpdates: {
    declaration: {
      name: 'getAuthorizedCareUpdates',
      description:
        'Summarize authorized elder care activities (medicines, vitals, appointments, notifications) respecting family privacy permissions.',
      parameters: {
        type: Type.OBJECT,
        properties: {},
      },
    },
    execute: async (_args, ctx) => {
      const { items } = computeScheduleItems(ctx.snapshot, 'today');
      const takenCount = items.filter((i) => i.status === 'taken').length;
      const missedCount = items.filter((i) => i.status === 'missed').length;
      const latestBp = ctx.snapshot.healthRecords.find((r) => r.type === 'bp') || null;
      const latestSugar = ctx.snapshot.healthRecords.find((r) => r.type === 'sugar') || null;
      const upcomingAppts = ctx.snapshot.appointments.filter((a) => a.status === 'upcoming');
      const filteredNotifications = (ctx.snapshot.notifications || []).filter((n) =>
        ctx.userRole === 'family' ? n.category !== 'sos' && n.category !== 'family' : true,
      );

      return {
        ok: true,
        verified: true,
        auditDetail: `Compiled authorized care updates (role=${ctx.userRole}, doses=${takenCount}/${items.length}, appts=${upcomingAppts.length}).`,
        summary: `Updates compiled (${takenCount}/${items.length} meds taken, ${upcomingAppts.length} upcoming appts)`,
        data: {
          elderName: ctx.snapshot.elderName,
          medicineProgress: { total: items.length, takenCount, missedCount },
          latestBp: latestBp ? `${latestBp.systolic}/${latestBp.diastolic} mmHg` : null,
          latestSugar: latestSugar ? `${latestSugar.sugarMgDl} mg/dL` : null,
          upcomingAppointments: upcomingAppts.slice(0, 5),
          recentNotifications: filteredNotifications.slice(0, 8),
        },
      };
    },
  },

  sendCaregiverNotification: {
    declaration: {
      name: 'sendCaregiverNotification',
      description: 'Send a deduplicated notification to authorized linked family caregivers.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING, description: 'Notification title' },
          body: { type: Type.STRING, description: 'Notification message' },
          category: { type: Type.STRING, description: 'medicine, health, appointment, or family' },
        },
        required: ['title', 'body'],
      },
    },
    execute: async (args, ctx) => {
      const title = strArg(args, 'title', 140);
      const body = strArg(args, 'body', 400);
      if (!title || !body) {
        return {
          ok: false,
          verified: false,
          auditDetail: 'Blocked sendCaregiverNotification: title and body required.',
          summary: 'Missing title or body',
          data: {},
          error: 'title and body are required.',
        };
      }
      const rawCat = strArg(args, 'category', 20);
      const category =
        rawCat === 'medicine' || rawCat === 'health' || rawCat === 'appointment'
          ? rawCat
          : ('caregiver' as const);
      const notifCat = category === 'caregiver' ? 'family' : category;

      const dedupeKey = `cg_notif:${ctx.elderId}:${ctx.snapshot.todayDateStr}:${title}`;
      if (ctx.dedupeCache.has(dedupeKey)) {
        return {
          ok: true,
          verified: true,
          auditDetail: `Deduplicated caregiver notification "${title}".`,
          summary: `Notification already sent ("${title}")`,
          data: { deduplicated: true, title },
        };
      }
      ctx.dedupeCache.add(dedupeKey);

      return {
        ok: true,
        verified: true,
        requiresClientCommit: true,
        clientMutation: {
          id: crypto.randomUUID(),
          agentId: ctx.agentId,
          toolName: 'sendCaregiverNotification',
          actionLabel: `Caregiver Update: ${title}`,
          args: {
            title,
            body,
            category: notifCat,
            targetRole: 'family',
          },
        },
        auditDetail: `Sent caregiver notification "${title}" (${notifCat}).`,
        summary: `Notified caregivers: ${title}`,
        data: { title, category: notifCat },
      };
    },
  },

  getPendingTasks: {
    declaration: {
      name: 'getPendingTasks',
      description: 'Get pending and in-progress caregiver follow-up tasks.',
      parameters: {
        type: Type.OBJECT,
        properties: {},
      },
    },
    execute: async (_args, ctx) => {
      const tasks = (ctx.snapshot.caregiverTasks || []).filter((t) => t.status !== 'completed');
      return {
        ok: true,
        verified: true,
        auditDetail: `Retrieved ${tasks.length} open caregiver task(s).`,
        summary: `${tasks.length} pending caregiver task(s)`,
        data: { pendingTasks: tasks.slice(0, 15) },
      };
    },
  },

  updateCaregiverTask: {
    declaration: {
      name: 'updateCaregiverTask',
      description: 'Create a new caregiver follow-up task or update an existing task status.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          taskId: { type: Type.STRING, description: 'Existing caregiver task ID if updating' },
          title: { type: Type.STRING, description: 'Task title if creating new task' },
          description: { type: Type.STRING, description: 'Task instructions/details' },
          priority: { type: Type.STRING, description: 'normal, high, or urgent' },
          category: { type: Type.STRING, description: 'medicine, health, appointment, or caregiver' },
          status: { type: Type.STRING, description: 'pending, in_progress, or completed' },
        },
      },
    },
    execute: async (args, ctx) => {
      const existingTaskId = strArg(args, 'taskId', 128);
      const rawStatus = strArg(args, 'status', 20) || 'pending';
      const status =
        rawStatus === 'in_progress' || rawStatus === 'completed' ? rawStatus : ('pending' as const);

      if (existingTaskId) {
        return {
          ok: true,
          verified: true,
          requiresClientCommit: true,
          clientMutation: {
            id: crypto.randomUUID(),
            agentId: ctx.agentId,
            toolName: 'updateCaregiverTask',
            actionLabel: `Caregiver Task -> ${status}`,
            args: {
              taskId: existingTaskId,
              status,
              description: strArg(args, 'description', 400),
            },
          },
          auditDetail: `Updated caregiver task ${existingTaskId} -> ${status}.`,
          summary: `Updated caregiver task (${status})`,
          data: { taskId: existingTaskId, status },
        };
      }

      const title = strArg(args, 'title', 140);
      if (!title) {
        return {
          ok: false,
          verified: false,
          auditDetail: 'Rejected updateCaregiverTask: taskId or title is required.',
          summary: 'Missing taskId or title',
          data: {},
          error: 'Provide taskId to update or title to create a caregiver task.',
        };
      }
      const rawPriority = strArg(args, 'priority', 20);
      const priority =
        rawPriority === 'urgent' || rawPriority === 'high' ? rawPriority : ('normal' as const);
      const rawCat = strArg(args, 'category', 20);
      const category =
        rawCat === 'medicine' || rawCat === 'health' || rawCat === 'appointment'
          ? rawCat
          : ('caregiver' as const);
      const assignedTo =
        ctx.snapshot.linkedFamily.find((f) => f.status === 'active')?.familyName || 'Caregiver';
      const dedupeKey = `cg_task:${ctx.elderId}:${ctx.snapshot.todayDateStr}:${title}`;

      return {
        ok: true,
        verified: true,
        caregiverTaskToCreate: {
          title,
          description: strArg(args, 'description', 400),
          priority,
          category,
          assignedTo,
          sourceAgent: ctx.agentId,
          dedupeKey,
        },
        auditDetail: `Queued caregiver follow-up task "${title}" (${priority}).`,
        summary: `Created caregiver task "${title}"`,
        data: { title, priority, category, assignedTo },
      };
    },
  },

  // ---------------------------------------------------------------------------
  // SUPPORTING VOICE / WELLNESS TOOLS (Agent F)
  // ---------------------------------------------------------------------------
  getHydrationMealStatus: {
    declaration: {
      name: 'getHydrationMealStatus',
      description: 'Get today water intake (ml), target (ml), logged meals, and active reminders.',
      parameters: { type: Type.OBJECT, properties: {} },
    },
    execute: async (_args, ctx) => {
      const todayLogs = ctx.snapshot.wellnessLogs.filter(
        (w) => w.dateStr === ctx.snapshot.todayDateStr,
      );
      const waterDrunkMl = todayLogs
        .filter((w) => w.category === 'water')
        .reduce((sum, w) => sum + (w.waterMl || 0), 0);
      const targetMl = ctx.snapshot.workspace?.waterTargetMl || 2000;
      const mealsToday = todayLogs.filter((w) => w.category === 'meal');
      return {
        ok: true,
        verified: true,
        auditDetail: `Checked hydration (${waterDrunkMl}/${targetMl} ml) and ${mealsToday.length} meals.`,
        summary: `Water: ${waterDrunkMl}/${targetMl} ml · Meals: ${mealsToday.length}`,
        data: {
          dateStr: ctx.snapshot.todayDateStr,
          waterTargetMl: targetMl,
          waterDrunkMl,
          remainingWaterMl: Math.max(0, targetMl - waterDrunkMl),
          mealsLoggedToday: mealsToday,
        },
      };
    },
  },

  logWaterOrMeal: {
    declaration: {
      name: 'logWaterOrMeal',
      description: 'Record drinking water (ml) or having a meal.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          category: { type: Type.STRING, description: 'water or meal' },
          waterMl: { type: Type.NUMBER, description: 'Water ml (default 250)' },
          mealType: { type: Type.STRING, description: 'breakfast, lunch, dinner, snack, or none' },
          description: { type: Type.STRING, description: 'Description' },
        },
        required: ['category'],
      },
    },
    execute: async (args, ctx) => {
      const category = strArg(args, 'category', 20) === 'meal' ? 'meal' : 'water';
      const waterMl = category === 'water' ? (numArg(args, 'waterMl', 50, 2000) ?? 250) : 0;
      const rawMeal = strArg(args, 'mealType', 20);
      const mealType = ['breakfast', 'lunch', 'dinner', 'snack'].includes(rawMeal)
        ? rawMeal
        : 'none';
      const description =
        strArg(args, 'description', 240) ||
        (category === 'water' ? `Drank ${waterMl} ml water` : `Meal (${mealType})`);

      return {
        ok: true,
        verified: true,
        requiresClientCommit: true,
        clientMutation: {
          id: crypto.randomUUID(),
          agentId: ctx.agentId,
          toolName: 'logWaterOrMeal',
          actionLabel: category === 'water' ? `+${waterMl}ml water` : `Logged ${mealType}`,
          args: { category, waterMl, mealType, description },
        },
        auditDetail: `Logged wellness entry: ${description}.`,
        summary: description,
        data: { category, waterMl, mealType, description },
      };
    },
  },

  sendFamilyMessage: {
    declaration: {
      name: 'sendFamilyMessage',
      description: 'Send a message from the elder to linked family members (not used for family role).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          recipientLabel: { type: Type.STRING, description: 'Daughter, Son, or Family' },
          text: { type: Type.STRING, description: 'Message content' },
        },
        required: ['text'],
      },
    },
    execute: async (args, ctx) => {
      if (ctx.userRole === 'family') {
        return {
          ok: false,
          verified: false,
          auditDetail: 'Blocked sendFamilyMessage for family role.',
          summary: 'Family messaging restricted on family role',
          data: {},
          error: 'Elder-to-family messaging shortcuts are hidden on the family dashboard.',
        };
      }
      const text = strArg(args, 'text', 1000);
      if (!text) {
        return {
          ok: false,
          verified: false,
          auditDetail: 'Blocked sendFamilyMessage: empty text.',
          summary: 'Message text required',
          data: {},
          error: 'text is required.',
        };
      }
      const recipientLabel = strArg(args, 'recipientLabel', 100) || 'Family';
      const primaryPhone =
        ctx.snapshot.emergencyContacts.find((c) => c.isPrimary)?.phone ||
        ctx.snapshot.emergencyContacts[0]?.phone ||
        '';

      return {
        ok: true,
        verified: true,
        requiresClientCommit: true,
        clientMutation: {
          id: crypto.randomUUID(),
          agentId: ctx.agentId,
          toolName: 'sendFamilyMessage',
          actionLabel: `Messaged ${recipientLabel}`,
          args: { recipientLabel, text, recipientPhone: primaryPhone },
        },
        auditDetail: `Queued family message to ${recipientLabel}.`,
        summary: `Sent message to ${recipientLabel}`,
        data: {
          recipientLabel,
          linkedFamilyCount: ctx.snapshot.linkedFamily.length,
        },
      };
    },
  },
};

export function getAgentToolDeclarations(agentId: Exclude<AgentId, 'orchestrator'>): FunctionDeclaration[] {
  const spec = AGENT_SPECS[agentId];
  return spec.permittedTools
    .map((toolName) => TOOL_REGISTRY[toolName]?.declaration)
    .filter((d): d is FunctionDeclaration => Boolean(d));
}

export async function executeAgentTool(params: {
  agentId: Exclude<AgentId, 'orchestrator'>;
  toolName: string;
  args: Record<string, unknown>;
  ctx: ToolExecutionContext;
}): Promise<ToolExecutionOutput> {
  const spec = AGENT_SPECS[params.agentId];
  if (!spec.permittedTools.includes(params.toolName)) {
    return {
      ok: false,
      verified: false,
      auditDetail: `RBAC BLOCKED: ${params.agentId} attempted unauthorized tool "${params.toolName}".`,
      summary: `Unauthorized tool "${params.toolName}" blocked`,
      data: {},
      error: `Agent ${params.agentId} is not permitted to invoke ${params.toolName}.`,
    };
  }

  const entry = TOOL_REGISTRY[params.toolName];
  if (!entry) {
    return {
      ok: false,
      verified: false,
      auditDetail: `Unknown tool "${params.toolName}".`,
      summary: `Unknown tool "${params.toolName}"`,
      data: {},
      error: `Tool "${params.toolName}" is not registered.`,
    };
  }

  return entry.execute(params.args || {}, params.ctx);
}
