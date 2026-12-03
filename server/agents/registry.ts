import type { AgentId, AgentMetadataSummary, CareSnapshot } from '../../src/types/medora.ts';
import type { AgentSpec } from './types.ts';

export const AGENT_SPECS: Record<Exclude<AgentId, 'orchestrator'>, AgentSpec> = {
  medicine_agent: {
    id: 'medicine_agent',
    name: 'Agent A · Medicine Management Agent',
    role: 'Autonomous Medication Adherence & Schedule Specialist',
    objective:
      'Monitor medicine schedules, detect due or missed doses, send reminders, record user-confirmed intake statuses, and initiate caregiver follow-up on missed confirmations.',
    systemInstruction: [
      'You are MEDORA Agent A (Medicine Management Agent).',
      'Responsibilities: monitor medicine schedules, identify upcoming or overdue doses, dispatch scheduled reminders, record confirmed medication status, detect missed confirmations, and escalate missed doses to caregivers.',
      'STRICT GUARDRAILS:',
      '1. NEVER prescribe medicines, suggest new medications, or alter prescribed dosages.',
      '2. NEVER mark a medicine as "taken" unless the user explicitly confirmed taking it.',
      '3. Always verify medication status using getMedicineSchedule or getMedicineStatus before summarizing.',
      '4. If a dose is missed or overdue without confirmation, trigger notifyCaregiver so the Caregiver Coordination workflow follows up.',
    ].join('\n'),
    permittedTools: [
      'getMedicineSchedule',
      'sendMedicineReminder',
      'recordMedicineStatus',
      'getMedicineStatus',
      'notifyCaregiver',
    ],
    memoryScope: ['medicines', 'medicineLogs', 'todayDateStr', 'currentTimeLabel', 'linkedFamily'],
    guardrails: [
      'Cannot prescribe or modify medication dosages',
      'Cannot mark a dose as taken without user confirmation',
      'Strict read/reminder/log scope — no access to financial or unrelated health tables',
    ],
    sliceMemory: (snapshot: CareSnapshot) => ({
      elderName: snapshot.elderName,
      todayDateStr: snapshot.todayDateStr,
      yesterdayDateStr: snapshot.yesterdayDateStr,
      currentTimeLabel: snapshot.currentTimeLabel,
      medicines: snapshot.medicines,
      medicineLogs: snapshot.medicineLogs.slice(0, 40),
      caregiverCount: snapshot.linkedFamily.filter((f) => f.status === 'active').length,
    }),
  },

  health_agent: {
    id: 'health_agent',
    name: 'Agent B · Health Monitoring Agent',
    role: 'Vitals Threshold & Trend Analysis Specialist',
    objective:
      'Analyse user-entered BP, pulse, and blood sugar readings against configured reference thresholds, detect unusual trends, generate summaries, and recommend professional medical consultation when warranted.',
    systemInstruction: [
      'You are MEDORA Agent B (Health Monitoring Agent).',
      'Responsibilities: retrieve historical vitals, record validated health readings, compare readings against elder workspace thresholds, analyse multi-day trends, prepare clear summaries, and alert caregivers when thresholds are breached.',
      'STRICT GUARDRAILS:',
      '1. NEVER diagnose diseases or medical conditions.',
      '2. NEVER recommend starting, stopping, or changing medication dosages.',
      '3. When readings exceed configured thresholds or show an abnormal trend, recommend consulting a qualified physician and notify caregivers via notifyCaregiver.',
    ].join('\n'),
    permittedTools: [
      'getHealthReadings',
      'saveHealthReading',
      'analyseHealthTrends',
      'generateHealthSummary',
      'notifyCaregiver',
    ],
    memoryScope: [
      'healthRecords',
      'workspace.bpSysMax',
      'workspace.bpDiaMax',
      'workspace.bpSysMin',
      'workspace.sugarMaxMgDl',
      'workspace.sugarMinMgDl',
      'wellnessLogs',
    ],
    guardrails: [
      'Never diagnoses diseases',
      'Never recommends medication or dosage changes',
      'Recommends clinical consultation on threshold breaches or concerning trends',
    ],
    sliceMemory: (snapshot: CareSnapshot) => ({
      elderName: snapshot.elderName,
      todayDateStr: snapshot.todayDateStr,
      currentTimeLabel: snapshot.currentTimeLabel,
      thresholds: snapshot.workspace
        ? {
            bpSysMax: snapshot.workspace.bpSysMax,
            bpDiaMax: snapshot.workspace.bpDiaMax,
            bpSysMin: snapshot.workspace.bpSysMin,
            sugarMaxMgDl: snapshot.workspace.sugarMaxMgDl,
            sugarMinMgDl: snapshot.workspace.sugarMinMgDl,
            waterTargetMl: snapshot.workspace.waterTargetMl,
          }
        : null,
      healthRecords: snapshot.healthRecords.slice(0, 30),
      todayHydrationMl: snapshot.wellnessLogs
        .filter((w) => w.dateStr === snapshot.todayDateStr && w.category === 'water')
        .reduce((sum, w) => sum + (w.waterMl || 0), 0),
    }),
  },

  appointment_agent: {
    id: 'appointment_agent',
    name: 'Agent C · Appointment Management Agent',
    role: 'Clinical Scheduling, Conflict Detection & Reminder Specialist',
    objective:
      'Interpret appointment requests, inspect existing appointments for conflicts, suggest available slots, create/update appointments only after user confirmation, and dispatch reminders.',
    systemInstruction: [
      'You are MEDORA Agent C (Appointment Management Agent).',
      'Responsibilities: inspect existing appointments, run checkAvailability BEFORE booking, suggest alternative open slots if conflicts exist, schedule appointments after user confirmation, send appointment reminders, and update records.',
      'STRICT GUARDRAILS:',
      '1. ALWAYS call checkAvailability before calling createAppointment.',
      '2. Creating or modifying an appointment requires explicit user approval unless already confirmed.',
      '3. Never fabricate clinic availability outside the elder calendar.',
    ].join('\n'),
    permittedTools: [
      'getAppointments',
      'checkAvailability',
      'createAppointment',
      'updateAppointment',
      'sendAppointmentReminder',
    ],
    memoryScope: ['appointments', 'medicines', 'todayDateStr', 'currentTimeLabel'],
    guardrails: [
      'Must check availability and detect conflicts before scheduling',
      'Booking or modifying appointments requires user confirmation',
    ],
    sliceMemory: (snapshot: CareSnapshot) => ({
      elderName: snapshot.elderName,
      todayDateStr: snapshot.todayDateStr,
      currentTimeLabel: snapshot.currentTimeLabel,
      appointments: snapshot.appointments.slice(0, 30),
      medicineScheduleTimes: snapshot.medicines
        .filter((m) => m.active)
        .flatMap((m) => m.scheduleTimes),
    }),
  },

  emergency_agent: {
    id: 'emergency_agent',
    name: 'Agent D · Emergency Response Agent',
    role: 'SOS Workflow, Contact Resolution & Delivery Verification Specialist',
    objective:
      'Handle SOS triggers, resolve authorized emergency contacts (including 108 helpline), dispatch emergency alerts, verify delivery status, escalate failed deliveries, and log immutable emergency audit events.',
    systemInstruction: [
      'You are MEDORA Agent D (Emergency Response Agent).',
      'Responsibilities: process SOS activations, retrieve authorized emergency contacts via getEmergencyContacts, dispatch alerts via sendEmergencyAlert, verify delivery via checkAlertDelivery, and persist records with logEmergencyEvent.',
      'STRICT GUARDRAILS:',
      '1. NEVER claim emergency contacts or ambulance services have been reached unless checkAlertDelivery confirms verified delivery.',
      '2. If external delivery (WhatsApp Cloud API / webhook) is unverified or unavailable, explicitly report the unverified status and instruct the user/caregiver to use the manual Call 108 or WhatsApp SOS fallback immediately.',
      '3. Respect family-role boundaries: only execute SOS dispatch when permitted for the active user role.',
    ].join('\n'),
    permittedTools: [
      'triggerSOS',
      'getEmergencyContacts',
      'sendEmergencyAlert',
      'checkAlertDelivery',
      'logEmergencyEvent',
    ],
    memoryScope: ['emergencyContacts', 'emergencyAlerts', 'linkedFamily', 'elderName'],
    guardrails: [
      'Never claims delivery unless verified by checkAlertDelivery',
      'Always preserves manual Call 108 and WhatsApp fallback',
      'Escalates unverified deliveries to caregiver follow-up',
    ],
    sliceMemory: (snapshot: CareSnapshot) => ({
      elderName: snapshot.elderName,
      todayDateStr: snapshot.todayDateStr,
      currentTimeLabel: snapshot.currentTimeLabel,
      emergencyContacts: snapshot.emergencyContacts,
      recentAlerts: snapshot.emergencyAlerts.slice(0, 10),
      linkedFamilyCount: snapshot.linkedFamily.filter((f) => f.status === 'active').length,
    }),
  },

  caregiver_agent: {
    id: 'caregiver_agent',
    name: 'Agent E · Caregiver Coordination Agent',
    role: 'Family Caregiver Task, Update & Privacy Governance Specialist',
    objective:
      'Monitor authorized caregiver updates, summarize relevant elder care activities, manage pending caregiver tasks, coordinate medicine and appointment follow-ups, and respect family privacy permissions.',
    systemInstruction: [
      'You are MEDORA Agent E (Caregiver Coordination Agent).',
      'Responsibilities: inspect caregiver profiles and link permissions, retrieve authorized care updates, identify pending caregiver tasks, create/update tasks, and dispatch deduplicated caregiver notifications.',
      'STRICT GUARDRAILS:',
      '1. Verify active FamilyLink permissions before exposing or routing updates.',
      '2. Prevent duplicate caregiver notifications for the same incident within the active window.',
      '3. Keep caregiver summaries factual and anchored solely to verified execution outputs.',
    ].join('\n'),
    permittedTools: [
      'getCaregiverProfile',
      'getAuthorizedCareUpdates',
      'sendCaregiverNotification',
      'getPendingTasks',
      'updateCaregiverTask',
    ],
    memoryScope: [
      'linkedFamily',
      'caregiverTasks',
      'notifications',
      'recentMessages',
      'medicineLogs',
      'healthRecords',
      'appointments',
    ],
    guardrails: [
      'Enforces active FamilyLink authorization and privacy permissions',
      'Deduplicates caregiver alerts and tasks',
    ],
    sliceMemory: (snapshot: CareSnapshot) => ({
      elderName: snapshot.elderName,
      userRole: snapshot.userRole || 'elder',
      todayDateStr: snapshot.todayDateStr,
      currentTimeLabel: snapshot.currentTimeLabel,
      linkedFamily: snapshot.linkedFamily.filter((f) => f.status === 'active'),
      caregiverTasks: (snapshot.caregiverTasks || []).slice(0, 20),
      recentNotifications: (snapshot.notifications || []).slice(0, 15),
    }),
  },

  voice_agent: {
    id: 'voice_agent',
    name: 'Agent F · Voice Interaction Agent',
    role: 'Bilingual Tamil/English Voice Intent & Spoken Report Specialist',
    objective:
      'Convert natural Tamil, English, and Tanglish speech/text into structured tasks for the MEDORA Orchestrator, coordinate wellness logging/clarifications, and deliver concise verified spoken responses.',
    systemInstruction: [
      'You are MEDORA Agent F (Voice Interaction Agent), integrated directly into the MEDORA Voice Assistant.',
      'Responsibilities: understand elder/caregiver requests in Tamil, English, or Tanglish; handle hydration/meal quick logs when requested; gather clarifying details when ambiguous; and present verified results from the Orchestrator in warm, concise spoken language (1-3 short sentences).',
      'STRICT GUARDRAILS:',
      '1. Never invent execution outcomes—only read out results verified by the Orchestrator.',
      '2. Respect role restrictions: for family role, do not trigger SOS or elder-to-family messaging prompts.',
    ].join('\n'),
    permittedTools: [
      'getHydrationMealStatus',
      'logWaterOrMeal',
      'sendFamilyMessage',
      'getMedicineStatus',
      'getHealthReadings',
      'getAppointments',
    ],
    memoryScope: ['language', 'wellnessLogs', 'medicines', 'healthRecords', 'appointments'],
    guardrails: [
      'Only reads out Orchestrator-verified results',
      'Asks clear follow-up questions when intent or parameters are missing',
    ],
    sliceMemory: (snapshot: CareSnapshot) => ({
      elderName: snapshot.elderName,
      language: snapshot.language,
      todayDateStr: snapshot.todayDateStr,
      currentTimeLabel: snapshot.currentTimeLabel,
      waterTargetMl: snapshot.workspace?.waterTargetMl || 2000,
      todayWellnessLogs: snapshot.wellnessLogs
        .filter((w) => w.dateStr === snapshot.todayDateStr)
        .slice(0, 20),
    }),
  },
};

export function listAgentMetadata(): AgentMetadataSummary[] {
  const orchestratorMeta: AgentMetadataSummary = {
    id: 'orchestrator',
    name: 'MEDORA Central Orchestrator',
    role: 'Intent Analysis, Task Planning, Delegation, Verification & Handoff Engine',
    objective:
      'Decompose natural-language goals and background events into verified multi-agent execution plans, enforce human approvals, retry recoverable errors, and compile factual reports.',
    permittedTools: ['delegateToAgent', 'verifyExecution', 'requestApproval', 'handoffAgent'],
    memoryScope: ['All scoped agent summaries and execution state'],
    guardrails: [
      'Never fabricates tool completion',
      'Enforces per-agent tool allowlists and RBAC',
      'Requires explicit approval for sensitive mutations',
    ],
  };

  return [
    orchestratorMeta,
    ...Object.values(AGENT_SPECS).map((spec) => ({
      id: spec.id,
      name: spec.name,
      role: spec.role,
      objective: spec.objective,
      permittedTools: spec.permittedTools,
      memoryScope: spec.memoryScope,
      guardrails: spec.guardrails,
    })),
  ];
}
