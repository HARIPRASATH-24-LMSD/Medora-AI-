import crypto from 'node:crypto';
import { type Content, type Part, ThinkingLevel, Type } from '@google/genai';
import type {
  AgentHandoffTrace,
  AgentId,
  AgentOrchestrationResponse,
  AgentPipelineStage,
  AgentToolTraceItem,
  AgentTriggerSource,
  AppLanguage,
  AuditLogDoc,
  CareSnapshot,
  PendingApprovalRequest,
  PendingClientMutation,
  UserRole,
} from '../../src/types/medora.ts';
import {
  callWithModelFallback,
  detectLanguageFromText,
  getGeminiClient,
  hasConfiguredGeminiKey,
} from './geminiClient.ts';
import { AGENT_SPECS, listAgentMetadata } from './registry.ts';
import { executeAgentTool, getAgentToolDeclarations } from './toolRegistry.ts';
import type {
  AgentExecutionStatus,
  BufferedAgentEvent,
  MonitorSnapshotPayload,
  OrchestratorPlan,
  SubtaskPlan,
  TrackedAgentRuntime,
  TrackedTaskRuntime,
} from './types.ts';

type SpecializedAgentId = Exclude<AgentId, 'orchestrator'>;

interface StoredApprovalRecord {
  approval: PendingApprovalRequest;
  elderId: string;
  language: AppLanguage;
  objective: string;
  createdAtMs: number;
}

interface StoredCommitSession {
  uid: string;
  elderId: string;
  taskId: string;
  response: AgentOrchestrationResponse;
  createdAtMs: number;
}

interface ElderRuntimeStore {
  tasks: TrackedTaskRuntime[];
  auditEntries: MonitorSnapshotPayload['recentAuditEntries'];
  bufferedEvents: BufferedAgentEvent[];
  dedupeCache: Set<string>;
  agentStatuses: Record<AgentId, TrackedAgentRuntime>;
}

const VALID_SPECIALIZED_AGENTS: readonly SpecializedAgentId[] = [
  'medicine_agent',
  'health_agent',
  'appointment_agent',
  'emergency_agent',
  'caregiver_agent',
  'voice_agent',
];

const elderStores = new Map<string, ElderRuntimeStore>();
const pendingApprovalsStore = new Map<string, StoredApprovalRecord>();
const pendingCommitSessions = new Map<string, StoredCommitSession>();
const sseSubscribers = new Map<string, Set<(payload: MonitorSnapshotPayload) => void>>();

let schedulerStatsRef: MonitorSnapshotPayload['schedulerStats'] = {
  running: false,
  lastTickMs: 0,
  monitoredWorkspaces: 0,
  eventsTriggeredCount: 0,
};

export function updateSchedulerStats(stats: MonitorSnapshotPayload['schedulerStats']): void {
  schedulerStatsRef = stats;
}

function createInitialAgentStatuses(): Record<AgentId, TrackedAgentRuntime> {
  const now = Date.now();
  const base: Record<string, TrackedAgentRuntime> = {
    orchestrator: {
      agentId: 'orchestrator',
      name: 'MEDORA Central Orchestrator',
      status: 'idle',
      currentTaskId: '',
      currentObjective: 'Monitoring care requests & background triggers',
      lastUpdatedMs: now,
    },
  };
  for (const agentId of VALID_SPECIALIZED_AGENTS) {
    base[agentId] = {
      agentId,
      name: AGENT_SPECS[agentId].name,
      status: 'idle',
      currentTaskId: '',
      currentObjective: 'Ready',
      lastUpdatedMs: now,
    };
  }
  return base as Record<AgentId, TrackedAgentRuntime>;
}

function getOrCreateElderStore(elderId: string): ElderRuntimeStore {
  const existing = elderStores.get(elderId);
  if (existing) return existing;
  const created: ElderRuntimeStore = {
    tasks: [],
    auditEntries: [],
    bufferedEvents: [],
    dedupeCache: new Set<string>(),
    agentStatuses: createInitialAgentStatuses(),
  };
  elderStores.set(elderId, created);
  return created;
}

function pruneTransientStores(): void {
  const cutoff = Date.now() - 15 * 60 * 1000;
  for (const [id, rec] of pendingApprovalsStore.entries()) {
    if (rec.createdAtMs < cutoff) {
      pendingApprovalsStore.delete(id);
    }
  }
  for (const [id, sess] of pendingCommitSessions.entries()) {
    if (sess.createdAtMs < cutoff) {
      pendingCommitSessions.delete(id);
    }
  }
}

function notifySseSubscribers(elderId: string): void {
  const subs = sseSubscribers.get(elderId);
  if (!subs || subs.size === 0) return;
  const payload = getMonitorSnapshot(elderId);
  for (const cb of subs) {
    try {
      cb(payload);
    } catch {
      // Ignore closed subscriber callback
    }
  }
}

export function subscribeToMonitorStream(
  elderId: string,
  listener: (payload: MonitorSnapshotPayload) => void,
): () => void {
  let set = sseSubscribers.get(elderId);
  if (!set) {
    set = new Set();
    sseSubscribers.set(elderId, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
    if (set && set.size === 0) {
      sseSubscribers.delete(elderId);
    }
  };
}

function setAgentRuntimeState(
  store: ElderRuntimeStore,
  elderId: string,
  agentId: AgentId,
  status: AgentExecutionStatus,
  taskId: string,
  objective: string,
): void {
  const existing = store.agentStatuses[agentId];
  store.agentStatuses[agentId] = {
    agentId,
    name: existing?.name || agentId,
    status,
    currentTaskId: taskId,
    currentObjective: objective.slice(0, 140),
    lastUpdatedMs: Date.now(),
  };
  notifySseSubscribers(elderId);
}

function upsertTrackedTask(store: ElderRuntimeStore, elderId: string, task: TrackedTaskRuntime): void {
  const idx = store.tasks.findIndex((t) => t.taskId === task.taskId);
  if (idx >= 0) {
    store.tasks[idx] = { ...task, updatedAtMs: Date.now() };
  } else {
    store.tasks.unshift({ ...task, updatedAtMs: Date.now() });
    if (store.tasks.length > 40) {
      store.tasks.length = 40;
    }
  }
  notifySseSubscribers(elderId);
}

function pushRuntimeAudit(
  store: ElderRuntimeStore,
  elderId: string,
  entry: {
    taskId: string;
    agentId: string;
    actionType: AuditLogDoc['actionType'];
    toolName: string;
    outcome: AuditLogDoc['outcome'];
    details: string;
  },
): void {
  store.auditEntries.unshift({
    id: crypto.randomUUID(),
    elderId,
    ...entry,
    timestampMs: Date.now(),
  });
  if (store.auditEntries.length > 80) {
    store.auditEntries.length = 80;
  }
}

export function getMonitorSnapshot(elderId: string): MonitorSnapshotPayload {
  const store = getOrCreateElderStore(elderId);
  const allMetadata = listAgentMetadata();
  const agents = allMetadata.map((meta) => {
    const rt = store.agentStatuses[meta.id];
    return {
      ...meta,
      runtimeStatus: rt?.status || 'idle',
      currentObjective: rt?.currentObjective || 'Ready',
    };
  });

  const pendingApprovals = Array.from(pendingApprovalsStore.values())
    .filter((rec) => rec.elderId === elderId)
    .map((rec) => rec.approval);

  const activeTasks = store.tasks.filter(
    (t) => t.status === 'planning' || t.status === 'executing' || t.status === 'awaiting_approval',
  );

  return {
    agents,
    activeTasks,
    recentTasks: store.tasks.slice(0, 20),
    pendingApprovals,
    recentAuditEntries: store.auditEntries.slice(0, 40),
    bufferedEvents: store.bufferedEvents.filter((e) => !e.acknowledgedByClient),
    schedulerStats: schedulerStatsRef,
  };
}

export function markBufferedEventsAcked(elderId: string, eventIds: string[]): void {
  const store = getOrCreateElderStore(elderId);
  const idSet = new Set(eventIds);
  store.bufferedEvents = store.bufferedEvents.filter((e) => !idSet.has(e.eventId));
  notifySseSubscribers(elderId);
}

export function bufferBackgroundEvent(
  elderId: string,
  triggerSource: AgentTriggerSource,
  response: AgentOrchestrationResponse,
): BufferedAgentEvent {
  const store = getOrCreateElderStore(elderId);
  const event: BufferedAgentEvent = {
    eventId: crypto.randomUUID(),
    elderId,
    triggerSource,
    response,
    createdAtMs: Date.now(),
    acknowledgedByClient: false,
  };
  store.bufferedEvents.push(event);
  if (store.bufferedEvents.length > 25) {
    store.bufferedEvents.shift();
  }
  notifySseSubscribers(elderId);
  return event;
}

function getElderId(snapshot: CareSnapshot, fallbackUid: string): string {
  return snapshot.elderId || snapshot.workspace?.elderId || fallbackUid;
}

function normalizeAgentId(raw: unknown): SpecializedAgentId {
  if (typeof raw === 'string' && (VALID_SPECIALIZED_AGENTS as readonly string[]).includes(raw)) {
    return raw as SpecializedAgentId;
  }
  return 'voice_agent';
}

function buildPlannerSchema() {
  return {
    type: Type.OBJECT,
    properties: {
      normalizedObjective: {
        type: Type.STRING,
        description: 'Concise factual summary of the user goal.',
      },
      language: {
        type: Type.STRING,
        description: 'ta for Tamil/Tanglish, en for English.',
      },
      requiresClarification: {
        type: Type.BOOLEAN,
        description:
          'True ONLY if essential information is genuinely missing (e.g., wanting to book an appointment without any date/time/doctor hint AND not asking to view slots).',
      },
      clarificationQuestion: {
        type: Type.STRING,
        description: 'Polite short clarifying question in the detected language when requiresClarification is true.',
      },
      subtasks: {
        type: Type.ARRAY,
        description:
          'Ordered list of 1 to 4 specialized agent subtasks needed to accomplish the goal.',
        items: {
          type: Type.OBJECT,
          properties: {
            subtaskId: { type: Type.STRING },
            agentId: {
              type: Type.STRING,
              description:
                'One of: medicine_agent, health_agent, appointment_agent, emergency_agent, caregiver_agent, voice_agent',
            },
            objective: {
              type: Type.STRING,
              description: 'Specific concrete objective for this specialized agent.',
            },
            dependsOn: {
              type: Type.STRING,
              description: 'Optional subtaskId this step depends on.',
            },
            handoffReason: {
              type: Type.STRING,
              description: 'Why control is handed off to this agent.',
            },
          },
          required: ['subtaskId', 'agentId', 'objective'],
        },
      },
    },
    required: ['normalizedObjective', 'language', 'requiresClarification', 'subtasks'],
  };
}

async function analyzeIntentAndPlan(params: {
  userMessage: string;
  snapshot: CareSnapshot;
  preferredLanguage: AppLanguage;
  userRole: UserRole;
}): Promise<OrchestratorPlan> {
  const ai = getGeminiClient();
  const detectedLang = detectLanguageFromText(params.userMessage, params.preferredLanguage);

  const plannerPrompt = [
    'You are the MEDORA Central Orchestrator Planner.',
    'Analyze the user request, identify the real objective, and decompose it into 1-4 specialized agent subtasks.',
    '',
    'AVAILABLE AGENTS:',
    '- medicine_agent: medicine schedule summary, dose status/adherence, reminders, recording user-confirmed taken/missed/skipped doses, notifying caregivers about missed medicines.',
    '- health_agent: BP/pulse/sugar readings, saving new vitals, threshold comparison, historical trend analysis, health summary, notifying caregivers about abnormal readings.',
    '- appointment_agent: checking existing appointments, checkAvailability for conflicts & open slots, booking/updating appointments (requires confirmation), sending appointment reminders.',
    '- emergency_agent: SOS activation, emergency contacts (108 + family), dispatching & verifying emergency alert delivery. (RESTRICTED: NEVER assign emergency_agent if userRole is "family").',
    '- caregiver_agent: linked caregiver profiles, authorized care updates, pending caregiver tasks, creating/updating caregiver tasks, caregiver notifications.',
    '- voice_agent: water intake/meal hydration logs, elder-to-family casual messages (restricted for family role), or simple conversational clarification.',
    '',
    'RULES:',
    `- Active userRole is "${params.userRole}".`,
    params.userRole === 'family'
      ? '- Family role CANNOT use emergency_agent SOS triggers or sendFamilyMessage.'
      : '- Elder role can access all appropriate agents.',
    `- Current date: ${params.snapshot.todayDateStr}, current time: ${params.snapshot.currentTimeLabel}, elderName: ${params.snapshot.elderName}.`,
    '- For multi-domain requests (e.g., high BP + missed medicine + inform family, or check medicine + schedule doctor appointment + notify caregiver), plan multiple ordered subtasks with dependsOn and handoffReason.',
    '- Only set requiresClarification=true if the user request is genuinely ambiguous and no read/lookup tool can answer it.',
    `- Preferred language hint: ${detectedLang}.`,
    '',
    `USER REQUEST: "${params.userMessage}"`,
  ].join('\n');

  const response = await callWithModelFallback(
    ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
    (model) =>
      ai.models.generateContent({
        model,
        contents: plannerPrompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: buildPlannerSchema(),
          ...(model === 'gemini-4-hydrogen'
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }),
        },
      }),
  );

  const rawText = (response.text || '').trim();
  const parsed = JSON.parse(rawText) as {
    normalizedObjective?: string;
    language?: string;
    requiresClarification?: boolean;
    clarificationQuestion?: string;
    subtasks?: Array<{
      subtaskId?: string;
      agentId?: string;
      objective?: string;
      dependsOn?: string;
      handoffReason?: string;
    }>;
  };

  const lang: AppLanguage = parsed.language === 'en' ? 'en' : 'ta';
  const rawSubtasks = Array.isArray(parsed.subtasks) ? parsed.subtasks : [];
  const subtasks: SubtaskPlan[] = rawSubtasks.slice(0, 4).map((st, idx) => {
    let agentId = normalizeAgentId(st.agentId);
    if (params.userRole === 'family' && agentId === 'emergency_agent') {
      agentId = 'caregiver_agent';
    }
    return {
      subtaskId: st.subtaskId || `step_${idx + 1}`,
      agentId,
      objective: (st.objective || params.userMessage).slice(0, 400),
      dependsOn: st.dependsOn,
      handoffReason: st.handoffReason,
    };
  });

  if (subtasks.length === 0 && !parsed.requiresClarification) {
    subtasks.push({
      subtaskId: 'step_1',
      agentId: 'voice_agent',
      objective: params.userMessage,
    });
  }

  return {
    normalizedObjective: parsed.normalizedObjective || params.userMessage,
    language: lang,
    subtasks,
    requiresClarification: Boolean(parsed.requiresClarification && parsed.clarificationQuestion),
    clarificationQuestion: parsed.clarificationQuestion,
  };
}

interface SubtaskExecutionOutcome {
  agentId: SpecializedAgentId;
  summaryText: string;
  toolTraces: AgentToolTraceItem[];
  pendingMutations: PendingClientMutation[];
  pendingApprovals: PendingApprovalRequest[];
  caregiverTasksToCreate: AgentOrchestrationResponse['caregiverTasksToCreate'];
  auditEntries: AgentOrchestrationResponse['auditEntries'];
  handoffSuggestions: Array<{
    fromAgent: SpecializedAgentId;
    toAgent: SpecializedAgentId;
    reason: string;
    objective: string;
  }>;
  structuredResults: Array<{ toolName: string; summary: string; data: Record<string, unknown> }>;
  failedError?: string;
}

async function runSpecializedAgentWithGemini(params: {
  agentId: SpecializedAgentId;
  objective: string;
  uid: string;
  elderId: string;
  userRole: UserRole;
  language: AppLanguage;
  taskId: string;
  snapshot: CareSnapshot;
  dedupeCache: Set<string>;
  upstreamFindings: string[];
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  store: ElderRuntimeStore;
}): Promise<SubtaskExecutionOutcome> {
  const spec = AGENT_SPECS[params.agentId];
  const ai = getGeminiClient();

  let declarations = getAgentToolDeclarations(params.agentId);
  if (params.userRole === 'family') {
    declarations = declarations.filter(
      (d) =>
        d.name !== 'triggerSOS' &&
        d.name !== 'sendEmergencyAlert' &&
        d.name !== 'sendFamilyMessage',
    );
  }

  const scopedMemory = spec.sliceMemory(params.snapshot);
  const systemPrompt = [
    spec.systemInstruction,
    '',
    `AGENT OBJECTIVE FOR THIS TASK: ${params.objective}`,
    `RESPONSE LANGUAGE: ${params.language === 'ta' ? 'Tamil (தமிழ் - warm, clear, respectful)' : 'English (clear, concise, warm)'}`,
    `ACTIVE USER ROLE: ${params.userRole}`,
    '',
    'SCOPED AGENT MEMORY (JSON):',
    JSON.stringify(scopedMemory),
    params.upstreamFindings.length > 0
      ? `\nVERIFIED UPSTREAM AGENT FINDINGS:\n${params.upstreamFindings.join('\n')}`
      : '',
    '',
    'EXECUTION RULES:',
    '- Use your permitted tools to inspect real state and perform actions.',
    '- NEVER invent tool outcomes, dosages, or claim an action succeeded if a tool returned requiresApproval or error.',
    '- For appointments, ALWAYS call checkAvailability BEFORE createAppointment.',
    '- Return a factual, concise summary grounded ONLY in observed tool outputs.',
  ]
    .filter(Boolean)
    .join('\n');

  const contents: Content[] = [];
  if (params.history && params.history.length > 0) {
    for (const item of params.history.slice(-4)) {
      contents.push({
        role: item.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: item.text.slice(0, 500) }],
      });
    }
  }
  contents.push({
    role: 'user',
    parts: [{ text: params.objective }],
  });

  const toolTraces: AgentToolTraceItem[] = [];
  const pendingMutations: PendingClientMutation[] = [];
  const pendingApprovals: PendingApprovalRequest[] = [];
  const caregiverTasksToCreate: AgentOrchestrationResponse['caregiverTasksToCreate'] = [];
  const auditEntries: AgentOrchestrationResponse['auditEntries'] = [];
  const handoffSuggestions: SubtaskExecutionOutcome['handoffSuggestions'] = [];
  const structuredResults: SubtaskExecutionOutcome['structuredResults'] = [];

  let finalText = '';
  const MAX_TURNS = 4;

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const response = await callWithModelFallback(
      ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
      (model) =>
        ai.models.generateContent({
          model,
          contents,
          config: {
            systemInstruction: systemPrompt,
            tools: declarations.length > 0 ? [{ functionDeclarations: declarations }] : undefined,
            ...(model === 'gemini-4-hydrogen'
              ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
              : { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } }),
          },
        }),
    );

    const functionCalls = response.functionCalls;
    if (!functionCalls || functionCalls.length === 0) {
      finalText = (response.text || '').trim();
      break;
    }

    const modelParts: Part[] = [];
    const candidateParts = response.candidates?.[0]?.content?.parts || [];
    for (const part of candidateParts) {
      if (part.functionCall || part.text) {
        modelParts.push(part);
      }
    }
    if (modelParts.length === 0) {
      for (const fc of functionCalls) {
        modelParts.push({ functionCall: fc });
      }
    }
    contents.push({ role: 'model', parts: modelParts });

    const responseParts: Part[] = [];

    for (const fc of functionCalls) {
      const toolName = fc.name || '';
      const rawArgs = (fc.args && typeof fc.args === 'object' ? fc.args : {}) as Record<
        string,
        unknown
      >;

      let attempts = 1;
      let out = await executeAgentTool({
        agentId: params.agentId,
        toolName,
        args: rawArgs,
        ctx: {
          uid: params.uid,
          elderId: params.elderId,
          userRole: params.userRole,
          language: params.language,
          taskId: params.taskId,
          agentId: params.agentId,
          snapshot: params.snapshot,
          dedupeCache: params.dedupeCache,
        },
      });

      // Safe retry for recoverable / external delivery failures
      if ((!out.ok || !out.verified) && out.retryable && !out.requiresApproval) {
        attempts = 2;
        const retryAudit = {
          agentId: params.agentId,
          actionType: 'retry' as const,
          toolName,
          outcome: 'retried' as const,
          details: `Retrying recoverable tool "${toolName}" after attempt 1 (${out.summary}).`,
        };
        auditEntries.push(retryAudit);
        pushRuntimeAudit(params.store, params.elderId, { taskId: params.taskId, ...retryAudit });

        out = await executeAgentTool({
          agentId: params.agentId,
          toolName,
          args: rawArgs,
          ctx: {
            uid: params.uid,
            elderId: params.elderId,
            userRole: params.userRole,
            language: params.language,
            taskId: params.taskId,
            agentId: params.agentId,
            snapshot: params.snapshot,
            dedupeCache: params.dedupeCache,
          },
        });
      }

      let traceStatus: AgentToolTraceItem['status'] = 'executed';
      let auditOutcome: AuditLogDoc['outcome'] = 'success';

      if (out.requiresApproval && out.approvalRequest) {
        traceStatus = 'awaiting_approval';
        auditOutcome = 'pending_approval';
        const approval: PendingApprovalRequest = {
          approvalId: crypto.randomUUID(),
          taskId: params.taskId,
          agentId: params.agentId,
          ...out.approvalRequest,
        };
        pendingApprovals.push(approval);
        pendingApprovalsStore.set(approval.approvalId, {
          approval,
          elderId: params.elderId,
          language: params.language,
          objective: params.objective,
          createdAtMs: Date.now(),
        });
      } else if (!out.ok) {
        traceStatus = out.auditDetail.startsWith('RBAC BLOCKED') ? 'blocked' : 'failed';
        auditOutcome = traceStatus === 'blocked' ? 'blocked' : 'failed';
      } else if (attempts > 1) {
        traceStatus = 'retried';
        auditOutcome = out.verified ? 'success' : 'failed';
      }

      toolTraces.push({
        id: fc.id || crypto.randomUUID(),
        agentId: params.agentId,
        toolName,
        args: rawArgs,
        status: traceStatus,
        attempts,
        verified: out.verified,
        summary: out.summary,
        timestampMs: Date.now(),
      });

      const toolAudit = {
        agentId: params.agentId,
        actionType: 'tool_call' as const,
        toolName,
        outcome: auditOutcome,
        details: out.auditDetail,
      };
      auditEntries.push(toolAudit);
      pushRuntimeAudit(params.store, params.elderId, { taskId: params.taskId, ...toolAudit });

      if (out.requiresClientCommit && out.clientMutation) {
        pendingMutations.push(out.clientMutation);
      }
      if (out.caregiverTaskToCreate) {
        caregiverTasksToCreate.push(out.caregiverTaskToCreate);
      }
      if (out.handoffSuggestion && out.handoffSuggestion.toAgent !== 'orchestrator') {
        handoffSuggestions.push({
          fromAgent: params.agentId,
          toAgent: out.handoffSuggestion.toAgent as SpecializedAgentId,
          reason: out.handoffSuggestion.reason,
          objective: out.handoffSuggestion.objective,
        });
      }
      structuredResults.push({
        toolName,
        summary: out.summary,
        data: out.data,
      });

      responseParts.push({
        functionResponse: {
          id: fc.id,
          name: toolName,
          response: out.ok
            ? {
                verified: out.verified,
                requiresApproval: Boolean(out.requiresApproval),
                summary: out.summary,
                result: out.data,
              }
            : {
                error: out.error || out.summary,
                verified: false,
              },
        },
      });
    }

    contents.push({ role: 'user', parts: responseParts });
  }

  if (!finalText) {
    finalText =
      structuredResults.map((r) => r.summary).join(' · ') ||
      (params.language === 'ta'
        ? 'செயல்பாடு சரிபார்க்கப்பட்டது.'
        : 'Agent subtask completed and verified.');
  }

  return {
    agentId: params.agentId,
    summaryText: finalText,
    toolTraces,
    pendingMutations,
    pendingApprovals,
    caregiverTasksToCreate,
    auditEntries,
    handoffSuggestions,
    structuredResults,
  };
}

async function synthesizeMultiAgentReport(params: {
  objective: string;
  language: AppLanguage;
  outcomes: SubtaskExecutionOutcome[];
  handoffs: AgentHandoffTrace[];
  pendingApprovals: PendingApprovalRequest[];
}): Promise<string> {
  if (params.outcomes.length === 1 && params.handoffs.length === 0) {
    return params.outcomes[0].summaryText;
  }

  const ai = getGeminiClient();
  const reportFacts = {
    objective: params.objective,
    language: params.language,
    agentReports: params.outcomes.map((o) => ({
      agent: AGENT_SPECS[o.agentId].name,
      summary: o.summaryText,
      tools: o.toolTraces.map((t) => ({
        tool: t.toolName,
        status: t.status,
        verified: t.verified,
        summary: t.summary,
      })),
    })),
    handoffs: params.handoffs.map((h) => `${h.fromAgent} -> ${h.toAgent}: ${h.reason}`),
    pendingApprovals: params.pendingApprovals.map((a) => a.actionSummary),
  };

  const prompt = [
    'You are the MEDORA Central Orchestrator compiling a single verified final response from specialized agent results.',
    `Write a clear, warm, accurate response in ${params.language === 'ta' ? 'Tamil (தமிழ்)' : 'English'}.`,
    'RULES:',
    '- State ONLY facts present in the verified agentReports and tools below.',
    '- If any action has pendingApprovals, clearly tell the user it is awaiting their confirmation/approval.',
    '- If emergency delivery was NOT verified externally, explicitly advise using manual 108 / WhatsApp.',
    '- Keep it concise (2-5 clear sentences), readable for an elderly user or caregiver.',
    '',
    JSON.stringify(reportFacts),
  ].join('\n');

  const res = await callWithModelFallback(
    ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'],
    (model) =>
      ai.models.generateContent({
        model,
        contents: prompt,
        config:
          model === 'gemini-4-hydrogen'
            ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
            : { thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL } },
      }),
  );

  return (
    (res.text || '').trim() ||
    params.outcomes.map((o) => o.summaryText).join(' ')
  );
}

export async function orchestrateUserRequest(params: {
  uid: string;
  userMessage: string;
  snapshot: CareSnapshot;
  preferredLanguage?: AppLanguage;
  triggerSource?: AgentTriggerSource;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
}): Promise<AgentOrchestrationResponse> {
  pruneTransientStores();
  const elderId = getElderId(params.snapshot, params.uid);
  const userRole: UserRole = params.snapshot.userRole === 'family' ? 'family' : 'elder';
  const language: AppLanguage =
    params.preferredLanguage || params.snapshot.language || detectLanguageFromText(params.userMessage, 'ta');

  const store = getOrCreateElderStore(elderId);
  const taskId = crypto.randomUUID();
  const triggerSource: AgentTriggerSource = params.triggerSource || 'user_request';

  const trackedTask: TrackedTaskRuntime = {
    taskId,
    elderId,
    objective: params.userMessage.slice(0, 300),
    triggerSource,
    status: 'planning',
    currentStep: 'intent_analysis',
    primaryAgent: 'orchestrator',
    involvedAgents: ['orchestrator'],
    toolTraces: [],
    handoffs: [],
    pendingApprovals: [],
    resultSummary: '',
    errorMessage: '',
    dedupeKey: `req:${elderId}:${taskId}`,
    createdBy: params.uid,
    createdAtMs: Date.now(),
    updatedAtMs: Date.now(),
  };

  upsertTrackedTask(store, elderId, trackedTask);
  setAgentRuntimeState(store, elderId, 'orchestrator', 'planning', taskId, params.userMessage);

  const auditEntries: AgentOrchestrationResponse['auditEntries'] = [];

  try {
    // Stage 1 & 2: Intent Analysis & Task Planning
    const plan = await analyzeIntentAndPlan({
      userMessage: params.userMessage,
      snapshot: params.snapshot,
      preferredLanguage: language,
      userRole,
    });

    const intentAudit = {
      agentId: 'orchestrator',
      actionType: 'intent_analysis' as const,
      toolName: 'analyzeIntentAndPlan',
      outcome: 'success' as const,
      details: `Objective="${plan.normalizedObjective}", subtasks=${plan.subtasks.map((s) => s.agentId).join(' -> ')}`,
    };
    auditEntries.push(intentAudit);
    pushRuntimeAudit(store, elderId, { taskId, ...intentAudit });

    if (plan.requiresClarification && plan.clarificationQuestion) {
      trackedTask.status = 'completed';
      trackedTask.currentStep = 'final_response';
      trackedTask.resultSummary = plan.clarificationQuestion;
      upsertTrackedTask(store, elderId, trackedTask);
      setAgentRuntimeState(store, elderId, 'orchestrator', 'idle', '', 'Ready');

      return {
        taskId,
        status: 'completed',
        objective: plan.normalizedObjective,
        triggerSource,
        currentStep: 'final_response',
        primaryAgent: 'voice_agent',
        involvedAgents: ['orchestrator', 'voice_agent'],
        replyText: plan.clarificationQuestion,
        language: plan.language,
        pendingMutations: [],
        pendingApprovals: [],
        toolTraces: [],
        handoffs: [],
        caregiverTasksToCreate: [],
        auditEntries,
        dedupeKey: trackedTask.dedupeKey,
        verified: true,
      };
    }

    const planAudit = {
      agentId: 'orchestrator',
      actionType: 'task_plan' as const,
      toolName: 'orchestratorPlanner',
      outcome: 'success' as const,
      details: `Planned ${plan.subtasks.length} subtask(s): ${plan.subtasks.map((s) => `${s.agentId}(${s.objective.slice(0, 60)})`).join('; ')}`,
    };
    auditEntries.push(planAudit);
    pushRuntimeAudit(store, elderId, { taskId, ...planAudit });

    const primaryAgent: AgentId = plan.subtasks[0]?.agentId || 'voice_agent';
    trackedTask.primaryAgent = primaryAgent;
    trackedTask.status = 'executing';
    trackedTask.currentStep = 'agent_selection';
    upsertTrackedTask(store, elderId, trackedTask);

    const outcomes: SubtaskExecutionOutcome[] = [];
    const handoffs: AgentHandoffTrace[] = [];
    const upstreamFindings: string[] = [];
    const executedAgentObjectives = new Set<string>();

    // Execute planned subtasks
    for (let idx = 0; idx < plan.subtasks.length; idx++) {
      const subtask = plan.subtasks[idx];
      if (!trackedTask.involvedAgents.includes(subtask.agentId)) {
        trackedTask.involvedAgents.push(subtask.agentId);
      }

      if (idx > 0) {
        const prevAgent = plan.subtasks[idx - 1].agentId;
        const handoffTrace: AgentHandoffTrace = {
          fromAgent: prevAgent,
          toAgent: subtask.agentId,
          reason: subtask.handoffReason || `Multi-step coordination after ${prevAgent}`,
          payloadSummary: upstreamFindings[upstreamFindings.length - 1] || 'Upstream results passed',
          timestampMs: Date.now(),
        };
        handoffs.push(handoffTrace);
        trackedTask.handoffs.push(handoffTrace);
        trackedTask.currentStep = 'handoff';
        const handoffAudit = {
          agentId: 'orchestrator',
          actionType: 'handoff' as const,
          toolName: 'handoffAgent',
          outcome: 'success' as const,
          details: `Handoff ${handoffTrace.fromAgent} -> ${handoffTrace.toAgent}: ${handoffTrace.reason}`,
        };
        auditEntries.push(handoffAudit);
        pushRuntimeAudit(store, elderId, { taskId, ...handoffAudit });
      }

      trackedTask.currentStep = 'tool_execution';
      upsertTrackedTask(store, elderId, trackedTask);
      setAgentRuntimeState(store, elderId, subtask.agentId, 'executing', taskId, subtask.objective);

      executedAgentObjectives.add(`${subtask.agentId}:${subtask.objective.slice(0, 60)}`);

      const outcome = await runSpecializedAgentWithGemini({
        agentId: subtask.agentId,
        objective: subtask.objective,
        uid: params.uid,
        elderId,
        userRole,
        language: plan.language,
        taskId,
        snapshot: params.snapshot,
        dedupeCache: store.dedupeCache,
        upstreamFindings,
        history: idx === 0 ? params.history : undefined,
        store,
      });

      outcomes.push(outcome);
      trackedTask.toolTraces.push(...outcome.toolTraces);
      trackedTask.pendingApprovals.push(...outcome.pendingApprovals);
      auditEntries.push(...outcome.auditEntries);
      upstreamFindings.push(
        `[${AGENT_SPECS[subtask.agentId].name}] ${outcome.structuredResults.map((r) => `${r.toolName}: ${r.summary}`).join(' | ')}`,
      );

      setAgentRuntimeState(
        store,
        elderId,
        subtask.agentId,
        outcome.pendingApprovals.length > 0 ? 'awaiting_approval' : 'completed',
        taskId,
        outcome.summaryText.slice(0, 120),
      );
    }

    // Dynamic Agent Handoffs triggered by tool outputs (e.g. abnormal health -> caregiver_agent)
    const queuedHandoffs = outcomes.flatMap((o) => o.handoffSuggestions);
    for (const h of queuedHandoffs.slice(0, 2)) {
      const alreadyCovered = outcomes.some((o) => o.agentId === h.toAgent);
      if (alreadyCovered) continue;
      if (userRole === 'family' && h.toAgent === 'emergency_agent') continue;

      const handoffTrace: AgentHandoffTrace = {
        fromAgent: h.fromAgent,
        toAgent: h.toAgent,
        reason: h.reason,
        payloadSummary: upstreamFindings[upstreamFindings.length - 1] || h.objective,
        timestampMs: Date.now(),
      };
      handoffs.push(handoffTrace);
      trackedTask.handoffs.push(handoffTrace);
      if (!trackedTask.involvedAgents.includes(h.toAgent)) {
        trackedTask.involvedAgents.push(h.toAgent);
      }

      const handoffAudit = {
        agentId: 'orchestrator',
        actionType: 'handoff' as const,
        toolName: 'handoffAgent',
        outcome: 'success' as const,
        details: `Dynamic handoff ${h.fromAgent} -> ${h.toAgent}: ${h.reason}`,
      };
      auditEntries.push(handoffAudit);
      pushRuntimeAudit(store, elderId, { taskId, ...handoffAudit });

      setAgentRuntimeState(store, elderId, h.toAgent, 'executing', taskId, h.objective);
      const handoffOutcome = await runSpecializedAgentWithGemini({
        agentId: h.toAgent,
        objective: h.objective,
        uid: params.uid,
        elderId,
        userRole,
        language: plan.language,
        taskId,
        snapshot: params.snapshot,
        dedupeCache: store.dedupeCache,
        upstreamFindings,
        store,
      });
      outcomes.push(handoffOutcome);
      trackedTask.toolTraces.push(...handoffOutcome.toolTraces);
      trackedTask.pendingApprovals.push(...handoffOutcome.pendingApprovals);
      auditEntries.push(...handoffOutcome.auditEntries);
      upstreamFindings.push(
        `[${AGENT_SPECS[h.toAgent].name}] ${handoffOutcome.structuredResults.map((r) => `${r.toolName}: ${r.summary}`).join(' | ')}`,
      );
      setAgentRuntimeState(store, elderId, h.toAgent, 'completed', taskId, handoffOutcome.summaryText.slice(0, 120));
    }

    // Verification & Final Report
    trackedTask.currentStep = 'verification';
    upsertTrackedTask(store, elderId, trackedTask);

    const allPendingMutations = outcomes.flatMap((o) => o.pendingMutations);
    const allPendingApprovals = outcomes.flatMap((o) => o.pendingApprovals);
    const allCaregiverTasks = deduplicateCaregiverTasks(
      outcomes.flatMap((o) => o.caregiverTasksToCreate),
    );
    const allToolTraces = outcomes.flatMap((o) => o.toolTraces);

    const replyText = await synthesizeMultiAgentReport({
      objective: plan.normalizedObjective,
      language: plan.language,
      outcomes,
      handoffs,
      pendingApprovals: allPendingApprovals,
    });

    const verificationAudit = {
      agentId: 'orchestrator',
      actionType: 'verification' as const,
      toolName: 'verifyExecution',
      outcome: (allPendingApprovals.length > 0 ? 'pending_approval' : 'success') as AuditLogDoc['outcome'],
      details: `Verified ${allToolTraces.length} tool call(s), ${handoffs.length} handoff(s), ${allPendingMutations.length} client mutation(s), ${allPendingApprovals.length} pending approval(s).`,
    };
    auditEntries.push(verificationAudit);
    pushRuntimeAudit(store, elderId, { taskId, ...verificationAudit });

    const finalStatus: AgentOrchestrationResponse['status'] =
      allPendingApprovals.length > 0
        ? 'awaiting_approval'
        : allPendingMutations.length > 0
          ? 'requires_client_commit'
          : 'completed';

    trackedTask.status =
      allPendingApprovals.length > 0 ? 'awaiting_approval' : 'completed';
    trackedTask.currentStep = 'final_response';
    trackedTask.resultSummary = replyText.slice(0, 400);
    upsertTrackedTask(store, elderId, trackedTask);
    setAgentRuntimeState(store, elderId, 'orchestrator', 'idle', '', 'Ready');

    const sessionTurnId =
      allPendingMutations.length > 0 ? crypto.randomUUID() : undefined;

    const responsePayload: AgentOrchestrationResponse = {
      taskId,
      status: finalStatus,
      objective: plan.normalizedObjective,
      triggerSource,
      currentStep: 'final_response',
      primaryAgent,
      involvedAgents: trackedTask.involvedAgents,
      replyText,
      language: plan.language,
      sessionTurnId,
      pendingMutations: allPendingMutations,
      pendingApprovals: allPendingApprovals,
      toolTraces: allToolTraces,
      handoffs,
      caregiverTasksToCreate: allCaregiverTasks,
      auditEntries,
      dedupeKey: trackedTask.dedupeKey,
      verified: allPendingApprovals.length === 0,
    };

    if (sessionTurnId) {
      pendingCommitSessions.set(sessionTurnId, {
        uid: params.uid,
        elderId,
        taskId,
        response: responsePayload,
        createdAtMs: Date.now(),
      });
    }

    return responsePayload;
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : 'Orchestration failed.';
    trackedTask.status = 'failed';
    trackedTask.currentStep = 'final_response';
    trackedTask.errorMessage = errMsg;
    const errorAudit = {
      agentId: 'orchestrator',
      actionType: 'error' as const,
      toolName: 'orchestrateUserRequest',
      outcome: 'failed' as const,
      details: errMsg,
    };
    auditEntries.push(errorAudit);
    pushRuntimeAudit(store, elderId, { taskId, ...errorAudit });
    upsertTrackedTask(store, elderId, trackedTask);
    setAgentRuntimeState(store, elderId, 'orchestrator', 'failed', taskId, errMsg);
    throw err;
  }
}

export async function runDeterministicEventWorkflow(params: {
  uid: string;
  elderId: string;
  snapshot: CareSnapshot;
  triggerSource: AgentTriggerSource;
  objective: string;
  dedupeKey: string;
  steps: Array<{
    agentId: SpecializedAgentId;
    toolName: string;
    args: Record<string, unknown>;
    handoffReason?: string;
  }>;
}): Promise<AgentOrchestrationResponse | null> {
  const store = getOrCreateElderStore(params.elderId);
  if (params.dedupeKey && store.dedupeCache.has(params.dedupeKey)) {
    return null;
  }
  if (params.dedupeKey) {
    store.dedupeCache.add(params.dedupeKey);
  }

  const taskId = crypto.randomUUID();
  const userRole: UserRole = params.snapshot.userRole === 'family' ? 'family' : 'elder';
  const language: AppLanguage = params.snapshot.language || 'ta';

  const trackedTask: TrackedTaskRuntime = {
    taskId,
    elderId: params.elderId,
    objective: params.objective.slice(0, 300),
    triggerSource: params.triggerSource,
    status: 'executing',
    currentStep: 'agent_selection',
    primaryAgent: params.steps[0]?.agentId || 'orchestrator',
    involvedAgents: ['orchestrator'],
    toolTraces: [],
    handoffs: [],
    pendingApprovals: [],
    resultSummary: '',
    errorMessage: '',
    dedupeKey: params.dedupeKey || `evt:${params.elderId}:${taskId}`,
    createdBy: params.uid,
    createdAtMs: Date.now(),
    updatedAtMs: Date.now(),
  };

  upsertTrackedTask(store, params.elderId, trackedTask);
  setAgentRuntimeState(store, params.elderId, 'orchestrator', 'executing', taskId, params.objective);

  const auditEntries: AgentOrchestrationResponse['auditEntries'] = [
    {
      agentId: 'orchestrator',
      actionType: 'scheduler_event',
      toolName: params.triggerSource,
      outcome: 'success',
      details: `Event triggered: ${params.objective}`,
    },
  ];
  pushRuntimeAudit(store, params.elderId, { taskId, ...auditEntries[0] });

  const pendingMutations: PendingClientMutation[] = [];
  const pendingApprovals: PendingApprovalRequest[] = [];
  const caregiverTasksToCreate: AgentOrchestrationResponse['caregiverTasksToCreate'] = [];
  const toolTraces: AgentToolTraceItem[] = [];
  const handoffs: AgentHandoffTrace[] = [];
  const summaries: string[] = [];
  const dynamicHandoffs: Array<{
    fromAgent: SpecializedAgentId;
    toAgent: SpecializedAgentId;
    reason: string;
    objective: string;
  }> = [];

  for (let idx = 0; idx < params.steps.length; idx++) {
    const step = params.steps[idx];
    if (!trackedTask.involvedAgents.includes(step.agentId)) {
      trackedTask.involvedAgents.push(step.agentId);
    }

    if (idx > 0 && params.steps[idx - 1].agentId !== step.agentId) {
      const hTrace: AgentHandoffTrace = {
        fromAgent: params.steps[idx - 1].agentId,
        toAgent: step.agentId,
        reason: step.handoffReason || 'Event workflow step continuation',
        payloadSummary: summaries[summaries.length - 1] || 'Previous step verified',
        timestampMs: Date.now(),
      };
      handoffs.push(hTrace);
      trackedTask.handoffs.push(hTrace);
      const hAudit = {
        agentId: 'orchestrator',
        actionType: 'handoff' as const,
        toolName: 'handoffAgent',
        outcome: 'success' as const,
        details: `Event handoff ${hTrace.fromAgent} -> ${hTrace.toAgent}: ${hTrace.reason}`,
      };
      auditEntries.push(hAudit);
      pushRuntimeAudit(store, params.elderId, { taskId, ...hAudit });
    }

    setAgentRuntimeState(store, params.elderId, step.agentId, 'executing', taskId, params.objective);

    // Resolve dynamic args from prior step results when SOS verification checks deliveryId
    const resolvedArgs = { ...step.args };
    if (step.toolName === 'checkAlertDelivery' && !resolvedArgs.deliveryId) {
      const prevAlertTrace = toolTraces.find((t) => t.toolName === 'sendEmergencyAlert');
      if (prevAlertTrace && typeof prevAlertTrace.args._deliveryId === 'string') {
        resolvedArgs.deliveryId = prevAlertTrace.args._deliveryId;
      }
    }

    let attempts = 1;
    let out = await executeAgentTool({
      agentId: step.agentId,
      toolName: step.toolName,
      args: resolvedArgs,
      ctx: {
        uid: params.uid,
        elderId: params.elderId,
        userRole,
        language,
        taskId,
        agentId: step.agentId,
        snapshot: params.snapshot,
        dedupeCache: store.dedupeCache,
      },
    });

    if ((!out.ok || !out.verified) && out.retryable && !out.requiresApproval) {
      attempts = 2;
      const retryAudit = {
        agentId: step.agentId,
        actionType: 'retry' as const,
        toolName: step.toolName,
        outcome: 'retried' as const,
        details: `Retrying ${step.toolName} (${out.summary}).`,
      };
      auditEntries.push(retryAudit);
      pushRuntimeAudit(store, params.elderId, { taskId, ...retryAudit });

      out = await executeAgentTool({
        agentId: step.agentId,
        toolName: step.toolName,
        args: resolvedArgs,
        ctx: {
          uid: params.uid,
          elderId: params.elderId,
          userRole,
          language,
          taskId,
          agentId: step.agentId,
          snapshot: params.snapshot,
          dedupeCache: store.dedupeCache,
        },
      });
    }

    const deliveryId = typeof out.data?.deliveryId === 'string' ? out.data.deliveryId : undefined;
    toolTraces.push({
      id: crypto.randomUUID(),
      agentId: step.agentId,
      toolName: step.toolName,
      args: deliveryId ? { ...resolvedArgs, _deliveryId: deliveryId } : resolvedArgs,
      status: !out.ok
        ? 'failed'
        : out.requiresApproval
          ? 'awaiting_approval'
          : attempts > 1
            ? 'retried'
            : 'executed',
      attempts,
      verified: out.verified,
      summary: out.summary,
      timestampMs: Date.now(),
    });

    const toolAudit = {
      agentId: step.agentId,
      actionType: 'tool_call' as const,
      toolName: step.toolName,
      outcome: (!out.ok
        ? 'failed'
        : out.requiresApproval
          ? 'pending_approval'
          : 'success') as AuditLogDoc['outcome'],
      details: out.auditDetail,
    };
    auditEntries.push(toolAudit);
    pushRuntimeAudit(store, params.elderId, { taskId, ...toolAudit });

    if (out.requiresClientCommit && out.clientMutation) {
      pendingMutations.push(out.clientMutation);
    }
    if (out.caregiverTaskToCreate) {
      caregiverTasksToCreate.push(out.caregiverTaskToCreate);
    }
    if (out.handoffSuggestion && out.handoffSuggestion.toAgent !== 'orchestrator') {
      dynamicHandoffs.push({
        fromAgent: step.agentId,
        toAgent: out.handoffSuggestion.toAgent as SpecializedAgentId,
        reason: out.handoffSuggestion.reason,
        objective: out.handoffSuggestion.objective,
      });
    }
    summaries.push(out.summary);
    setAgentRuntimeState(store, params.elderId, step.agentId, 'completed', taskId, out.summary);
  }

  // Execute triggered caregiver follow-up handoffs deterministically
  for (const h of dynamicHandoffs.slice(0, 2)) {
    if (h.toAgent === 'caregiver_agent' && !trackedTask.involvedAgents.includes('caregiver_agent')) {
      trackedTask.involvedAgents.push('caregiver_agent');
      const hTrace: AgentHandoffTrace = {
        fromAgent: h.fromAgent,
        toAgent: 'caregiver_agent',
        reason: h.reason,
        payloadSummary: h.objective,
        timestampMs: Date.now(),
      };
      handoffs.push(hTrace);
      trackedTask.handoffs.push(hTrace);
      setAgentRuntimeState(store, params.elderId, 'caregiver_agent', 'executing', taskId, h.objective);

      const cgOut = await executeAgentTool({
        agentId: 'caregiver_agent',
        toolName: 'sendCaregiverNotification',
        args: {
          title: h.reason.slice(0, 120),
          body: h.objective.slice(0, 380),
          category: h.fromAgent === 'medicine_agent' ? 'medicine' : 'health',
        },
        ctx: {
          uid: params.uid,
          elderId: params.elderId,
          userRole,
          language,
          taskId,
          agentId: 'caregiver_agent',
          snapshot: params.snapshot,
          dedupeCache: store.dedupeCache,
        },
      });
      if (cgOut.requiresClientCommit && cgOut.clientMutation) {
        pendingMutations.push(cgOut.clientMutation);
      }
      toolTraces.push({
        id: crypto.randomUUID(),
        agentId: 'caregiver_agent',
        toolName: 'sendCaregiverNotification',
        args: { title: h.reason.slice(0, 120) },
        status: cgOut.ok ? 'executed' : 'failed',
        attempts: 1,
        verified: cgOut.verified,
        summary: cgOut.summary,
        timestampMs: Date.now(),
      });
      summaries.push(cgOut.summary);
      setAgentRuntimeState(store, params.elderId, 'caregiver_agent', 'completed', taskId, cgOut.summary);
    }
  }

  const replyText = summaries.join(' · ');
  trackedTask.toolTraces = toolTraces;
  trackedTask.status = 'completed';
  trackedTask.currentStep = 'final_response';
  trackedTask.resultSummary = replyText.slice(0, 400);
  upsertTrackedTask(store, params.elderId, trackedTask);
  setAgentRuntimeState(store, params.elderId, 'orchestrator', 'idle', '', 'Ready');

  return {
    taskId,
    status: pendingMutations.length > 0 ? 'requires_client_commit' : 'completed',
    objective: params.objective,
    triggerSource: params.triggerSource,
    currentStep: 'final_response',
    primaryAgent: trackedTask.primaryAgent,
    involvedAgents: trackedTask.involvedAgents,
    replyText,
    language,
    pendingMutations,
    pendingApprovals,
    toolTraces,
    handoffs,
    caregiverTasksToCreate: deduplicateCaregiverTasks(caregiverTasksToCreate),
    auditEntries,
    dedupeKey: trackedTask.dedupeKey,
    verified: toolTraces.every((t) => t.verified),
  };
}

export async function continueAfterClientCommits(params: {
  uid: string;
  sessionTurnId: string;
  toolResults: Array<{ id: string; name: string; response: Record<string, unknown> }>;
}): Promise<AgentOrchestrationResponse> {
  const sess = pendingCommitSessions.get(params.sessionTurnId);
  if (!sess) {
    throw new Error('Orchestration session expired or not found.');
  }
  if (sess.uid !== params.uid) {
    throw new Error('Unauthorized orchestration session access.');
  }
  pendingCommitSessions.delete(params.sessionTurnId);

  const store = getOrCreateElderStore(sess.elderId);
  const committedSummaries = params.toolResults.map(
    (r) => `${r.name}: ${r.response?.ok === false ? 'failed' : 'committed to Firestore'}`,
  );

  const updatedTraces = sess.response.toolTraces.map((t) =>
    t.status === 'executed' ? { ...t, status: 'committed' as const } : t,
  );

  const commitAudit = {
    agentId: 'orchestrator',
    actionType: 'verification' as const,
    toolName: 'clientCommitVerification',
    outcome: 'success' as const,
    details: `Confirmed client Firestore commits: ${committedSummaries.join('; ')}`,
  };
  pushRuntimeAudit(store, sess.elderId, { taskId: sess.taskId, ...commitAudit });

  return {
    ...sess.response,
    status: sess.response.pendingApprovals.length > 0 ? 'awaiting_approval' : 'completed',
    pendingMutations: [],
    toolTraces: updatedTraces,
    auditEntries: [...sess.response.auditEntries, commitAudit],
    verified: true,
  };
}

export async function resolveApprovalAndResume(params: {
  uid: string;
  elderId: string;
  userRole: UserRole;
  approvalId: string;
  decision: 'approved' | 'rejected';
  snapshot: CareSnapshot;
}): Promise<AgentOrchestrationResponse> {
  const record = pendingApprovalsStore.get(params.approvalId);
  if (!record) {
    throw new Error('Approval request not found or already resolved.');
  }
  if (record.elderId !== params.elderId) {
    throw new Error('Approval request does not belong to active elder workspace.');
  }
  pendingApprovalsStore.delete(params.approvalId);

  const store = getOrCreateElderStore(params.elderId);
  const { approval, language, objective } = record;
  const agentId = normalizeAgentId(approval.agentId);

  if (params.decision === 'rejected') {
    const rejectAudit = {
      agentId,
      actionType: 'approval' as const,
      toolName: approval.toolName,
      outcome: 'blocked' as const,
      details: `User rejected approval "${approval.actionTitle}". No state mutation performed.`,
    };
    pushRuntimeAudit(store, params.elderId, { taskId: approval.taskId, ...rejectAudit });
    setAgentRuntimeState(store, params.elderId, agentId, 'idle', '', 'Ready');

    const tracked = store.tasks.find((t) => t.taskId === approval.taskId);
    if (tracked) {
      tracked.status = 'completed';
      tracked.pendingApprovals = tracked.pendingApprovals.filter(
        (p) => p.approvalId !== params.approvalId,
      );
      tracked.resultSummary = `Action cancelled by user (${approval.actionTitle})`;
      upsertTrackedTask(store, params.elderId, tracked);
    }

    return {
      taskId: approval.taskId,
      status: 'completed',
      objective,
      triggerSource: 'user_request',
      currentStep: 'final_response',
      primaryAgent: agentId,
      involvedAgents: ['orchestrator', agentId],
      replyText:
        language === 'ta'
          ? `"${approval.actionTitle}" கோரிக்கை உங்கள் அனுமதியின்றி ரத்து செய்யப்பட்டது.`
          : `"${approval.actionTitle}" was cancelled at your request. No changes were saved.`,
      language,
      pendingMutations: [],
      pendingApprovals: [],
      toolTraces: [],
      handoffs: [],
      caregiverTasksToCreate: [],
      auditEntries: [rejectAudit],
      dedupeKey: `approval_reject:${params.approvalId}`,
      verified: true,
    };
  }

  // Approved: execute tool with approvedToolExecution = true
  setAgentRuntimeState(store, params.elderId, agentId, 'executing', approval.taskId, approval.actionTitle);

  const out = await executeAgentTool({
    agentId,
    toolName: approval.toolName,
    args: approval.args,
    ctx: {
      uid: params.uid,
      elderId: params.elderId,
      userRole: params.userRole,
      language,
      taskId: approval.taskId,
      agentId,
      snapshot: params.snapshot,
      approvedToolExecution: true,
      dedupeCache: store.dedupeCache,
    },
  });

  const approveAudit = {
    agentId,
    actionType: 'approval' as const,
    toolName: approval.toolName,
    outcome: (out.ok ? 'success' : 'failed') as AuditLogDoc['outcome'],
    details: `Approved & executed ${approval.toolName}: ${out.auditDetail}`,
  };
  pushRuntimeAudit(store, params.elderId, { taskId: approval.taskId, ...approveAudit });

  const trace: AgentToolTraceItem = {
    id: crypto.randomUUID(),
    agentId,
    toolName: approval.toolName,
    args: approval.args,
    status: out.ok ? 'executed' : 'failed',
    attempts: 1,
    verified: out.verified,
    summary: out.summary,
    timestampMs: Date.now(),
  };

  const tracked = store.tasks.find((t) => t.taskId === approval.taskId);
  if (tracked) {
    tracked.pendingApprovals = tracked.pendingApprovals.filter(
      (p) => p.approvalId !== params.approvalId,
    );
    tracked.toolTraces.push(trace);
    tracked.status = out.ok ? 'completed' : 'failed';
    tracked.resultSummary = out.summary;
    upsertTrackedTask(store, params.elderId, tracked);
  }
  setAgentRuntimeState(store, params.elderId, agentId, out.ok ? 'completed' : 'failed', approval.taskId, out.summary);

  let replyText = out.summary;
  if (out.ok && hasConfiguredGeminiKey()) {
    replyText =
      language === 'ta'
        ? `உங்கள் அனுமதியுடன் "${approval.actionTitle}" உறுதிசெய்யப்பட்டு சேமிக்கப்பட்டது: ${out.summary}`
        : `Confirmed with your approval: ${out.summary}`;
  }

  return {
    taskId: approval.taskId,
    status: out.requiresClientCommit && out.clientMutation ? 'requires_client_commit' : 'completed',
    objective,
    triggerSource: 'user_request',
    currentStep: 'final_response',
    primaryAgent: agentId,
    involvedAgents: ['orchestrator', agentId],
    replyText,
    language,
    pendingMutations: out.clientMutation ? [out.clientMutation] : [],
    pendingApprovals: [],
    toolTraces: [trace],
    handoffs: [],
    caregiverTasksToCreate: out.caregiverTaskToCreate ? [out.caregiverTaskToCreate] : [],
    auditEntries: [approveAudit],
    dedupeKey: `approval_exec:${params.approvalId}`,
    verified: out.verified,
    errorMessage: out.error,
  };
}

function deduplicateCaregiverTasks(
  list: AgentOrchestrationResponse['caregiverTasksToCreate'],
): AgentOrchestrationResponse['caregiverTasksToCreate'] {
  const seen = new Set<string>();
  const out: AgentOrchestrationResponse['caregiverTasksToCreate'] = [];
  for (const item of list) {
    if (seen.has(item.dedupeKey)) continue;
    seen.add(item.dedupeKey);
    out.push(item);
  }
  return out;
}
