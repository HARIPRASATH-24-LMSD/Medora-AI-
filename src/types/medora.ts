export type UserRole = 'elder' | 'family';
export type AppLanguage = 'ta' | 'en';
export type TtsVoice = 'Kore' | 'Puck' | 'Charon' | 'Fenrir' | 'Zephyr';
export type AppTheme = 'light' | 'dark';

export interface UserProfile {
  uid: string;
  name: string;
  email: string;
  role: UserRole;
  language: AppLanguage;
  ttsEnabled: boolean;
  ttsVoice: TtsVoice;
  theme: AppTheme;
  phone?: string;
  activeElderId?: string;
}

export interface ElderWorkspace {
  elderId: string;
  elderName: string;
  language: AppLanguage;
  waterTargetMl: number;
  mealSchedule: string[];
  bpSysMax: number;
  bpDiaMax: number;
  bpSysMin: number;
  sugarMaxMgDl: number;
  sugarMinMgDl: number;
}

export interface InviteCodeDoc {
  id: string;
  code: string;
  elderId: string;
  elderName: string;
  status: 'active' | 'used' | 'revoked';
  usedByUid: string;
  usedByName: string;
  expiresAtMs: number;
  createdAtLabel: string;
}

export interface FamilyLinkDoc {
  id: string;
  elderId: string;
  elderName: string;
  familyUid: string;
  familyName: string;
  familyEmail: string;
  relationship: string;
  inviteCode: string;
  status: 'active' | 'revoked';
  permissions: 'full' | 'view_and_remind';
}

export interface MedicineDoc {
  id: string;
  elderId: string;
  name: string;
  dosage: string;
  scheduleTimes: string[];
  notes: string;
  active: boolean;
  createdBy: string;
}

export interface MedicineLogDoc {
  id: string;
  elderId: string;
  medicineId: string;
  medicineName: string;
  scheduledTime: string;
  dateStr: string;
  status: 'taken' | 'missed' | 'skipped';
  takenAtLabel: string;
  recordedBy: string;
}

export interface AppointmentDoc {
  id: string;
  elderId: string;
  doctorName: string;
  specialty: string;
  dateStr: string;
  timeStr: string;
  location: string;
  notes: string;
  status: 'upcoming' | 'completed' | 'cancelled';
  createdBy: string;
}

export interface HealthRecordDoc {
  id: string;
  elderId: string;
  type: 'bp' | 'sugar' | 'heart_rate';
  systolic: number;
  diastolic: number;
  pulse: number;
  sugarMgDl: number;
  mealContext: 'fasting' | 'post_meal' | 'random' | 'none';
  isAlert: boolean;
  alertReason: string;
  recordedAtLabel: string;
  notes: string;
  recordedBy: string;
  createdAtMs: number;
}

export interface WellnessLogDoc {
  id: string;
  elderId: string;
  category: 'water' | 'meal' | 'reminder';
  dateStr: string;
  waterMl: number;
  mealType: 'breakfast' | 'lunch' | 'dinner' | 'snack' | 'none';
  description: string;
  reminderTime: string;
  completed: boolean;
  recordedBy: string;
}

export interface EmergencyContactDoc {
  id: string;
  elderId: string;
  name: string;
  relationship: string;
  phone: string;
  isPrimary: boolean;
  createdBy: string;
}

export interface EmergencyAlertDoc {
  id: string;
  elderId: string;
  severity: 'sos' | 'health_warning' | 'missed_dose';
  message: string;
  triggeredByUid: string;
  triggeredByName: string;
  status: 'active' | 'acknowledged' | 'resolved';
  acknowledgedBy: string;
  createdAtMs: number;
}

export interface FamilyMessageDoc {
  id: string;
  elderId: string;
  senderUid: string;
  senderName: string;
  senderRole: 'elder' | 'family';
  recipientLabel: string;
  text: string;
  channel: 'in_app' | 'voice_command';
  readByFamily: boolean;
  readByElder: boolean;
  createdAtMs: number;
}

export interface CareNotificationDoc {
  id: string;
  elderId: string;
  title: string;
  body: string;
  category:
    | 'medicine'
    | 'water'
    | 'meal'
    | 'appointment'
    | 'health'
    | 'sos'
    | 'family';
  isRead: boolean;
  targetRole: 'all' | 'elder' | 'family';
  createdBy: string;
  createdAtMs: number;
}

export interface ChatMessageDoc {
  id: string;
  elderId: string;
  authorUid: string;
  role: 'user' | 'assistant';
  text: string;
  language: AppLanguage;
  actionSummary: string;
  createdAtMs: number;
}

export type AgentId =
  | 'orchestrator'
  | 'medicine_agent'
  | 'health_agent'
  | 'appointment_agent'
  | 'emergency_agent'
  | 'caregiver_agent'
  | 'voice_agent';

export type AgentTriggerSource =
  | 'user_request'
  | 'voice'
  | 'event_medicine'
  | 'event_health'
  | 'event_appointment'
  | 'event_sos'
  | 'event_caregiver'
  | 'scheduler';

export type AgentTaskStatus =
  | 'planning'
  | 'executing'
  | 'awaiting_approval'
  | 'completed'
  | 'failed';

export type AgentPipelineStage =
  | 'intent_analysis'
  | 'task_planning'
  | 'agent_selection'
  | 'tool_selection'
  | 'tool_execution'
  | 'result_observation'
  | 'verification'
  | 'handoff'
  | 'final_response';

export interface AgentTaskDoc {
  id: string;
  elderId: string;
  objective: string;
  triggerSource: AgentTriggerSource;
  status: AgentTaskStatus;
  currentStep: string;
  primaryAgent: string;
  involvedAgents: string[];
  toolCallSummaries: string[];
  handoffSummaries: string[];
  resultSummary: string;
  errorMessage: string;
  dedupeKey: string;
  createdBy: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface AgentApprovalDoc {
  id: string;
  elderId: string;
  taskId: string;
  agentId: string;
  toolName: string;
  actionTitle: string;
  actionSummary: string;
  targetLabel: string;
  scheduledDate: string;
  scheduledTime: string;
  riskLevel: 'medium' | 'high' | 'critical';
  status: 'pending' | 'approved' | 'rejected' | 'executed';
  decidedBy: string;
  executionNote: string;
  createdBy: string;
  createdAtMs: number;
}

export interface CaregiverTaskDoc {
  id: string;
  elderId: string;
  title: string;
  description: string;
  priority: 'normal' | 'high' | 'urgent';
  category: 'medicine' | 'health' | 'appointment' | 'caregiver';
  status: 'pending' | 'in_progress' | 'completed';
  sourceAgent: string;
  assignedTo: string;
  dedupeKey: string;
  createdBy: string;
  createdAtMs: number;
}

export interface AuditLogDoc {
  id: string;
  elderId: string;
  taskId: string;
  agentId: string;
  actionType:
    | 'intent_analysis'
    | 'task_plan'
    | 'tool_call'
    | 'handoff'
    | 'verification'
    | 'retry'
    | 'approval'
    | 'error'
    | 'scheduler_event';
  toolName: string;
  outcome: 'success' | 'blocked' | 'failed' | 'pending_approval' | 'retried';
  details: string;
  actorUid: string;
  createdAtMs: number;
}

export interface AgentMetadataSummary {
  id: AgentId;
  name: string;
  role: string;
  objective: string;
  permittedTools: string[];
  memoryScope: string[];
  guardrails: string[];
}

export interface AgentToolTraceItem {
  id: string;
  agentId: AgentId;
  toolName: string;
  args: Record<string, unknown>;
  status: 'executed' | 'awaiting_approval' | 'committed' | 'retried' | 'failed' | 'blocked';
  attempts: number;
  verified: boolean;
  summary: string;
  timestampMs: number;
}

export interface AgentHandoffTrace {
  fromAgent: AgentId;
  toAgent: AgentId;
  reason: string;
  payloadSummary: string;
  timestampMs: number;
}

export interface PendingApprovalRequest {
  approvalId: string;
  taskId: string;
  agentId: AgentId;
  toolName: string;
  actionTitle: string;
  actionSummary: string;
  targetLabel: string;
  scheduledDate: string;
  scheduledTime: string;
  riskLevel: 'medium' | 'high' | 'critical';
  args: Record<string, unknown>;
}

export interface PendingClientMutation {
  id: string;
  agentId: AgentId;
  toolName: string;
  args: Record<string, unknown>;
  actionLabel: string;
}

export interface AgentOrchestrationResponse {
  taskId: string;
  status: 'completed' | 'requires_client_commit' | 'awaiting_approval' | 'failed';
  objective: string;
  triggerSource: AgentTriggerSource;
  currentStep: AgentPipelineStage;
  primaryAgent: AgentId;
  involvedAgents: AgentId[];
  replyText: string;
  language: AppLanguage;
  sessionTurnId?: string;
  pendingMutations: PendingClientMutation[];
  pendingApprovals: PendingApprovalRequest[];
  toolTraces: AgentToolTraceItem[];
  handoffs: AgentHandoffTrace[];
  caregiverTasksToCreate: Array<{
    title: string;
    description: string;
    priority: 'normal' | 'high' | 'urgent';
    category: 'medicine' | 'health' | 'appointment' | 'caregiver';
    assignedTo: string;
    sourceAgent: string;
    dedupeKey: string;
  }>;
  auditEntries: Array<{
    agentId: string;
    actionType: AuditLogDoc['actionType'];
    toolName: string;
    outcome: AuditLogDoc['outcome'];
    details: string;
  }>;
  dedupeKey: string;
  verified: boolean;
  errorMessage?: string;
}

export interface CareSnapshot {
  elderId?: string;
  elderName: string;
  userRole?: UserRole;
  todayDateStr: string;
  yesterdayDateStr: string;
  currentTimeLabel: string;
  language: AppLanguage;
  workspace: ElderWorkspace | null;
  medicines: MedicineDoc[];
  medicineLogs: MedicineLogDoc[];
  appointments: AppointmentDoc[];
  healthRecords: HealthRecordDoc[];
  wellnessLogs: WellnessLogDoc[];
  emergencyContacts: EmergencyContactDoc[];
  emergencyAlerts: EmergencyAlertDoc[];
  linkedFamily: FamilyLinkDoc[];
  recentMessages: FamilyMessageDoc[];
  caregiverTasks?: CaregiverTaskDoc[];
  notifications?: CareNotificationDoc[];
}

export interface PendingToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}
