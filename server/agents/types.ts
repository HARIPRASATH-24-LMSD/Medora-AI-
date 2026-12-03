import type {
  AgentHandoffTrace,
  AgentId,
  AgentMetadataSummary,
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

export type AgentExecutionStatus =
  | 'idle'
  | 'planning'
  | 'executing'
  | 'awaiting_approval'
  | 'verifying'
  | 'retrying'
  | 'completed'
  | 'failed';

export interface AgentSpec {
  id: AgentId;
  name: string;
  role: string;
  objective: string;
  systemInstruction: string;
  permittedTools: string[];
  memoryScope: string[];
  guardrails: string[];
  sliceMemory: (snapshot: CareSnapshot) => Record<string, unknown>;
}

export interface SubtaskPlan {
  subtaskId: string;
  agentId: AgentId;
  objective: string;
  dependsOn?: string;
  handoffReason?: string;
}

export interface OrchestratorPlan {
  normalizedObjective: string;
  language: AppLanguage;
  subtasks: SubtaskPlan[];
  requiresClarification: boolean;
  clarificationQuestion?: string;
}

export interface ToolExecutionContext {
  uid: string;
  elderId: string;
  userRole: UserRole;
  language: AppLanguage;
  taskId: string;
  agentId: AgentId;
  snapshot: CareSnapshot;
  approvedToolExecution?: boolean;
  dedupeCache: Set<string>;
}

export interface ToolExecutionOutput {
  ok: boolean;
  verified: boolean;
  retryable?: boolean;
  requiresApproval?: boolean;
  approvalRequest?: Omit<PendingApprovalRequest, 'approvalId' | 'taskId' | 'agentId'>;
  requiresClientCommit?: boolean;
  clientMutation?: PendingClientMutation;
  caregiverTaskToCreate?: AgentOrchestrationResponse['caregiverTasksToCreate'][number];
  handoffSuggestion?: {
    toAgent: AgentId;
    reason: string;
    objective: string;
  };
  auditDetail: string;
  summary: string;
  data: Record<string, unknown>;
  error?: string;
}

export interface TrackedAgentRuntime {
  agentId: AgentId;
  name: string;
  status: AgentExecutionStatus;
  currentTaskId: string;
  currentObjective: string;
  lastUpdatedMs: number;
}

export interface TrackedTaskRuntime {
  taskId: string;
  elderId: string;
  objective: string;
  triggerSource: AgentTriggerSource;
  status: 'planning' | 'executing' | 'awaiting_approval' | 'completed' | 'failed';
  currentStep: AgentPipelineStage;
  primaryAgent: AgentId;
  involvedAgents: AgentId[];
  toolTraces: AgentToolTraceItem[];
  handoffs: AgentHandoffTrace[];
  pendingApprovals: PendingApprovalRequest[];
  resultSummary: string;
  errorMessage: string;
  dedupeKey: string;
  createdBy: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface BufferedAgentEvent {
  eventId: string;
  elderId: string;
  triggerSource: AgentTriggerSource;
  response: AgentOrchestrationResponse;
  createdAtMs: number;
  acknowledgedByClient: boolean;
}

export interface MonitorSnapshotPayload {
  agents: Array<AgentMetadataSummary & { runtimeStatus: AgentExecutionStatus; currentObjective: string }>;
  activeTasks: TrackedTaskRuntime[];
  recentTasks: TrackedTaskRuntime[];
  pendingApprovals: PendingApprovalRequest[];
  recentAuditEntries: Array<{
    id: string;
    elderId: string;
    taskId: string;
    agentId: string;
    actionType: AuditLogDoc['actionType'];
    toolName: string;
    outcome: AuditLogDoc['outcome'];
    details: string;
    timestampMs: number;
  }>;
  bufferedEvents: BufferedAgentEvent[];
  schedulerStats: {
    running: boolean;
    lastTickMs: number;
    monitoredWorkspaces: number;
    eventsTriggeredCount: number;
  };
}
