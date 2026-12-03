import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Bot,
  Calendar,
  Check,
  CheckCircle2,
  ClipboardList,
  Clock,
  Cpu,
  History,
  Loader2,
  Pill,
  RefreshCw,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import {
  type ClientAgentMonitorData,
  decideAgentApproval,
  dispatchAgentEvent,
  fetchAgentMonitor,
  updateCaregiverTaskStatus,
} from '../lib/careStore';
import type {
  AgentApprovalDoc,
  AgentTaskDoc,
  AuditLogDoc,
  CareSnapshot,
  CaregiverTaskDoc,
  UserProfile,
} from '../types/medora';

interface AgentMonitorViewProps {
  user: UserProfile;
  elderId: string;
  snapshot: CareSnapshot;
  agentTasks: AgentTaskDoc[];
  agentApprovals: AgentApprovalDoc[];
  caregiverTasks: CaregiverTaskDoc[];
  auditLogs: AuditLogDoc[];
}

function statusColorClass(status: string): string {
  switch (status) {
    case 'executing':
    case 'planning':
    case 'verifying':
    case 'retrying':
    case 'in_progress':
      return 'text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800';
    case 'awaiting_approval':
    case 'pending':
    case 'pending_approval':
      return 'text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-950/40 border-sky-200 dark:border-sky-800';
    case 'completed':
    case 'success':
    case 'executed':
    case 'committed':
      return 'text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800';
    case 'failed':
    case 'blocked':
    case 'rejected':
      return 'text-red-700 dark:text-red-300 bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800';
    default:
      return 'text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-900/40 border-slate-200 dark:border-slate-700';
  }
}

export const AgentMonitorView: React.FC<AgentMonitorViewProps> = ({
  user,
  elderId,
  snapshot,
  agentTasks,
  agentApprovals,
  caregiverTasks,
  auditLogs,
}) => {
  const isTa = user.language === 'ta';
  const [monitor, setMonitor] = useState<ClientAgentMonitorData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busyApprovalId, setBusyApprovalId] = useState('');
  const [busyEvent, setBusyEvent] = useState('');
  const [banner, setBanner] = useState('');

  async function loadMonitor(silent = false) {
    if (!elderId) return;
    if (!silent) setRefreshing(true);
    try {
      const data = await fetchAgentMonitor(elderId);
      setMonitor(data);
    } catch {
      // Fall back smoothly to Firestore collections if monitor poll fails briefly
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }

  useEffect(() => {
    void loadMonitor(true);
    const interval = setInterval(() => {
      void loadMonitor(true);
    }, 4000);
    return () => clearInterval(interval);
  }, [elderId]);

  async function handleApprovalDecision(approvalId: string, decision: 'approved' | 'rejected') {
    setBusyApprovalId(approvalId);
    setBanner('');
    try {
      const res = await decideAgentApproval({
        approvalId,
        decision,
        snapshot,
        user,
        elderId,
      });
      setBanner(res.replyText);
      await loadMonitor(true);
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'Unable to process approval.');
    } finally {
      setBusyApprovalId('');
    }
  }

  async function handleTriggerEvent(
    eventType:
      | 'scheduled_medicine_reminder'
      | 'health_reading_submitted'
      | 'caregiver_update',
    label: string,
  ) {
    setBusyEvent(eventType);
    setBanner('');
    try {
      const res = await dispatchAgentEvent({
        eventType,
        snapshot,
        user,
        elderId,
      });
      setBanner(
        res
          ? `${label}: ${res.replyText}`
          : isTa
            ? `${label}: ஏற்கனவே சரிபார்க்கப்பட்டு நகல் தவிர்க்கப்பட்டது.`
            : `${label}: Already checked in current window (deduplicated).`,
      );
      await loadMonitor(true);
    } catch (err) {
      setBanner(err instanceof Error ? err.message : 'Event execution failed.');
    } finally {
      setBusyEvent('');
    }
  }

  const runtimeTasks = monitor?.recentTasks || [];
  const mergedPendingApprovals = monitor?.pendingApprovals || [];
  const firestorePendingApprovals = agentApprovals.filter(
    (a) =>
      a.status === 'pending' &&
      !mergedPendingApprovals.some((m) => m.approvalId === a.id),
  );

  const activeAgentsCount =
    monitor?.agents.filter(
      (a) =>
        a.runtimeStatus === 'executing' ||
        a.runtimeStatus === 'planning' ||
        a.runtimeStatus === 'awaiting_approval',
    ).length || 0;
  const completedTasksCount = Math.max(
    runtimeTasks.filter((t) => t.status === 'completed').length,
    agentTasks.filter((t) => t.status === 'completed').length,
  );
  const failedTasksCount = Math.max(
    runtimeTasks.filter((t) => t.status === 'failed').length,
    agentTasks.filter((t) => t.status === 'failed').length,
  );
  const totalPendingApprovals =
    mergedPendingApprovals.length + firestorePendingApprovals.length;

  const openCaregiverTasks = caregiverTasks.filter((t) => t.status !== 'completed');

  return (
    <div className="space-y-6">
      {/* Operational Header + Real Event Triggers */}
      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#0f6b73] dark:text-teal-300 flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5" />
              <span>
                {isTa
                  ? 'MEDORA AI பல-முகவர் கண்காணிப்பு'
                  : 'MEDORA Multi-Agent Orchestrator Monitor'}
              </span>
            </p>
            <h2 className="text-2xl font-display font-semibold">
              {isTa
                ? 'நேரலை ஏஜென்ட் செயல்பாடுகள் & அனுமதிகள்'
                : 'Real-Time Agent Activity & Execution Engine'}
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {isTa
                ? 'உண்மையான கருவி அழைப்புகள், முகவர் பரிமாற்றங்கள், பின்னணி அட்டவணை மற்றும் ஒப்புதல் வரிசை.'
                : 'Live orchestrator pipeline traces, specialized agent statuses, tool verifications, handoffs, and human-in-the-loop approvals.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={busyEvent !== ''}
              onClick={() =>
                void handleTriggerEvent(
                  'scheduled_medicine_reminder',
                  isTa ? 'மருந்து அட்டவணை சரிபார்ப்பு' : 'Medicine Schedule Check',
                )
              }
              className="min-h-[42px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 hover:border-[#0f6b73]"
            >
              {busyEvent === 'scheduled_medicine_reminder' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Pill className="w-3.5 h-3.5 text-[#0f6b73]" />
              )}
              <span>{isTa ? 'மருந்து சரிபார்' : 'Run Medicine Check'}</span>
            </button>

            <button
              type="button"
              disabled={busyEvent !== ''}
              onClick={() =>
                void handleTriggerEvent(
                  'health_reading_submitted',
                  isTa ? 'BP/சர்க்கரை போக்கு ஆய்வு' : 'Health Trend Analysis',
                )
              }
              className="min-h-[42px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 hover:border-[#0f6b73]"
            >
              {busyEvent === 'health_reading_submitted' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Activity className="w-3.5 h-3.5 text-amber-600" />
              )}
              <span>{isTa ? 'உடல்நல ஆய்வு' : 'Analyse Health Trends'}</span>
            </button>

            <button
              type="button"
              disabled={busyEvent !== ''}
              onClick={() =>
                void handleTriggerEvent(
                  'caregiver_update',
                  isTa ? 'பராமரிப்பாளர் ஒருங்கிணைப்பு' : 'Caregiver Sync',
                )
              }
              className="min-h-[42px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 hover:border-[#0f6b73]"
            >
              {busyEvent === 'caregiver_update' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Users className="w-3.5 h-3.5 text-emerald-600" />
              )}
              <span>{isTa ? 'குடும்ப ஒருங்கிணைப்பு' : 'Sync Caregiver Tasks'}</span>
            </button>

            <button
              type="button"
              onClick={() => void loadMonitor(false)}
              className="min-h-[42px] px-3.5 rounded-xl bg-[#0f6b73] text-white text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{isTa ? 'புதுப்பி' : 'Refresh'}</span>
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-2">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-[#faf8f4] dark:bg-[#0f191d] p-3.5">
            <div className="text-xs text-slate-500">{isTa ? 'இயங்கும் முகவர்கள்' : 'Active Agents'}</div>
            <div className="text-2xl font-bold font-mono-num mt-0.5">{activeAgentsCount}</div>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-[#faf8f4] dark:bg-[#0f191d] p-3.5">
            <div className="text-xs text-slate-500">{isTa ? 'அனுமதி நிலுவை' : 'Pending Approvals'}</div>
            <div className="text-2xl font-bold font-mono-num text-sky-600 dark:text-sky-400 mt-0.5">
              {totalPendingApprovals}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-[#faf8f4] dark:bg-[#0f191d] p-3.5">
            <div className="text-xs text-slate-500">{isTa ? 'முடிந்த பணிகள்' : 'Completed Tasks'}</div>
            <div className="text-2xl font-bold font-mono-num text-emerald-600 dark:text-emerald-400 mt-0.5">
              {completedTasksCount}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-[#faf8f4] dark:bg-[#0f191d] p-3.5">
            <div className="text-xs text-slate-500">{isTa ? 'தோல்வி பணிகள்' : 'Failed Tasks'}</div>
            <div className="text-2xl font-bold font-mono-num text-red-600 dark:text-red-400 mt-0.5">
              {failedTasksCount}
            </div>
          </div>
          <div className="col-span-2 sm:col-span-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-[#faf8f4] dark:bg-[#0f191d] p-3.5">
            <div className="text-xs text-slate-500">{isTa ? 'பின்னணி அட்டவணை' : 'Backend Scheduler'}</div>
            <div className="text-sm font-semibold mt-1 flex items-center gap-1.5">
              <Clock className="w-4 h-4 text-[#0f6b73]" />
              <span>
                {monitor?.schedulerStats.running
                  ? isTa
                    ? 'இயக்கத்தில் (30s)'
                    : 'Running (30s)'
                  : isTa
                    ? 'காத்திருக்கிறது'
                    : 'Standby'}
              </span>
            </div>
          </div>
        </div>

        {banner && (
          <div className="rounded-xl border border-[#0f6b73]/30 bg-[#0f6b73]/10 p-3.5 text-sm text-slate-800 dark:text-slate-100">
            {banner}
          </div>
        )}
      </div>

      {/* Pending Approvals Queue */}
      {totalPendingApprovals > 0 && (
        <div className="rounded-2xl border border-sky-300 dark:border-sky-800 bg-white/95 dark:bg-[#142226]/95 p-6 space-y-4">
          <h3 className="text-lg font-display font-semibold flex items-center gap-2 text-sky-800 dark:text-sky-300">
            <ShieldCheck className="w-5 h-5" />
            <span>
              {isTa
                ? `உங்கள் ஒப்புதல் தேவை (${totalPendingApprovals})`
                : `Pending User Approvals (${totalPendingApprovals})`}
            </span>
          </h3>

          <div className="space-y-3">
            {mergedPendingApprovals.map((req) => (
              <div
                key={req.approvalId}
                className="rounded-xl border border-sky-200 dark:border-sky-900 bg-[#faf8f4] dark:bg-[#0f191d] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="text-xs font-mono-num uppercase text-sky-700 dark:text-sky-400">
                    {req.agentId} · {req.toolName} · risk={req.riskLevel}
                  </div>
                  <div className="font-semibold text-base">{req.actionTitle}</div>
                  <p className="text-sm text-slate-600 dark:text-slate-300">{req.actionSummary}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={busyApprovalId === req.approvalId}
                    onClick={() => void handleApprovalDecision(req.approvalId, 'approved')}
                    className="min-h-[42px] px-4 rounded-xl bg-[#0f6b73] hover:bg-[#0c565d] text-white text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <Check className="w-4 h-4" />
                    <span>{isTa ? 'அனுமதித்து இயக்கு' : 'Approve & Execute'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busyApprovalId === req.approvalId}
                    onClick={() => void handleApprovalDecision(req.approvalId, 'rejected')}
                    className="min-h-[42px] px-4 rounded-xl border border-red-300 dark:border-red-800 text-red-600 dark:text-red-400 text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <X className="w-4 h-4" />
                    <span>{isTa ? 'நிராகரி' : 'Reject'}</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Specialized Agents Registry */}
      <div className="rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-6 space-y-4">
        <h3 className="text-lg font-display font-semibold flex items-center gap-2">
          <Bot className="w-5 h-5 text-[#0f6b73]" />
          <span>
            {isTa ? 'சுயாதீன சிறப்பு முகவர்கள் (Agents A–F)' : 'Specialized Autonomous Agents (Orchestrator + A–F)'}
          </span>
        </h3>

        {loading && !monitor ? (
          <div className="py-8 flex items-center justify-center text-sm text-slate-500 gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Loading real-time agent registry...</span>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {(monitor?.agents || []).map((agent) => (
              <div
                key={agent.id}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-[#faf8f4]/80 dark:bg-[#0f191d]/80 p-4 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="font-semibold text-sm leading-snug">{agent.name}</div>
                  <span
                    className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold uppercase shrink-0 ${statusColorClass(agent.runtimeStatus)}`}
                  >
                    {agent.runtimeStatus}
                  </span>
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-300 line-clamp-2">
                  {agent.currentObjective || agent.role}
                </p>
                <div className="pt-1 border-t border-slate-200/70 dark:border-slate-800 text-[11px] text-slate-500 font-mono-num">
                  Tools: {agent.permittedTools.join(', ')}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Live Execution Traces & Caregiver Coordination Queue */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Left: Real Execution Pipeline Traces */}
        <div className="lg:col-span-7 rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-6 space-y-4">
          <h3 className="text-lg font-display font-semibold flex items-center gap-2">
            <History className="w-5 h-5 text-[#0f6b73]" />
            <span>{isTa ? 'சமீபத்திய பணி & கருவி அழைப்புகள்' : 'Task Execution Pipeline & Tool Traces'}</span>
          </h3>

          {runtimeTasks.length === 0 && agentTasks.length === 0 ? (
            <p className="text-sm text-slate-500 py-6 text-center">
              {isTa
                ? 'இன்னும் ஏஜென்ட் பணிகள் பதிவு செய்யப்படவில்லை. Voice AI அல்லது மேலே உள்ள சோதனை பொத்தான்களை இயக்கவும்.'
                : 'No multi-agent tasks recorded yet. Ask Voice AI or trigger a real check above.'}
            </p>
          ) : (
            <div className="space-y-3 max-h-[540px] overflow-y-auto pr-1">
              {(runtimeTasks.length > 0 ? runtimeTasks : agentTasks.map((t) => ({
                taskId: t.id,
                elderId: t.elderId,
                objective: t.objective,
                triggerSource: t.triggerSource,
                status: t.status,
                currentStep: t.currentStep,
                primaryAgent: t.primaryAgent,
                involvedAgents: t.involvedAgents,
                toolTraces: t.toolCallSummaries.map((s, idx) => ({
                  id: `${t.id}_${idx}`,
                  agentId: t.primaryAgent,
                  toolName: 'recorded',
                  args: {},
                  status: 'executed',
                  attempts: 1,
                  verified: true,
                  summary: s,
                  timestampMs: t.updatedAtMs,
                })),
                handoffs: t.handoffSummaries.map((h) => ({
                  fromAgent: 'orchestrator',
                  toAgent: t.primaryAgent,
                  reason: h,
                  payloadSummary: '',
                  timestampMs: t.updatedAtMs,
                })),
                pendingApprovals: [],
                resultSummary: t.resultSummary,
                errorMessage: t.errorMessage,
                createdAtMs: t.createdAtMs,
                updatedAtMs: t.updatedAtMs,
              }))).map((task) => (
                <div
                  key={task.taskId}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-[#faf8f4] dark:bg-[#0f191d] p-4 space-y-2.5 text-sm"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold">{task.objective}</span>
                    <span
                      className={`px-2 py-0.5 rounded-md border text-[11px] font-semibold uppercase ${statusColorClass(task.status)}`}
                    >
                      {task.status} · {task.currentStep}
                    </span>
                  </div>

                  <div className="text-xs text-slate-500 font-mono-num">
                    Trigger: {task.triggerSource} · Agents: {task.involvedAgents.join(' -> ')}
                  </div>

                  {task.handoffs.length > 0 && (
                    <div className="space-y-1">
                      {task.handoffs.map((h, i) => (
                        <div
                          key={`${task.taskId}_h_${i}`}
                          className="text-xs text-amber-700 dark:text-amber-300 flex items-center gap-1.5"
                        >
                          <ArrowRight className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {h.fromAgent} → {h.toAgent}: {h.reason}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {task.toolTraces.length > 0 && (
                    <div className="space-y-1 pt-1 border-t border-slate-200/70 dark:border-slate-800">
                      {task.toolTraces.map((tr) => (
                        <div
                          key={tr.id}
                          className="text-xs flex items-center justify-between gap-2 text-slate-600 dark:text-slate-300"
                        >
                          <span className="truncate font-mono-num">
                            {tr.agentId}.{tr.toolName} ({tr.attempts}x) — {tr.summary}
                          </span>
                          <span className="shrink-0 font-semibold">
                            {tr.verified ? 'VERIFIED' : tr.status.toUpperCase()}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {task.resultSummary && (
                    <p className="text-xs text-slate-700 dark:text-slate-200 pt-1">
                      {task.resultSummary}
                    </p>
                  )}

                  {task.errorMessage && (
                    <p className="text-xs text-red-600 dark:text-red-400 flex items-center gap-1">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                      <span>{task.errorMessage}</span>
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right: Caregiver Coordination Tasks + Immutable Audit Log */}
        <div className="lg:col-span-5 space-y-6">
          <div className="rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-6 space-y-4">
            <h3 className="text-lg font-display font-semibold flex items-center gap-2">
              <ClipboardList className="w-5 h-5 text-[#0f6b73]" />
              <span>
                {isTa
                  ? `பராமரிப்பாளர் பணிகள் (${openCaregiverTasks.length})`
                  : `Caregiver Follow-Up Tasks (${openCaregiverTasks.length})`}
              </span>
            </h3>

            {caregiverTasks.length === 0 ? (
              <p className="text-sm text-slate-500">
                {isTa
                  ? 'தற்போது நிலுவையில் உள்ள பராமரிப்பாளர் பணிகள் இல்லை.'
                  : 'No caregiver follow-up tasks generated yet.'}
              </p>
            ) : (
              <div className="space-y-2.5 max-h-[240px] overflow-y-auto">
                {caregiverTasks.slice(0, 12).map((ct) => (
                  <div
                    key={ct.id}
                    className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-[#faf8f4] dark:bg-[#0f191d] text-sm space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-semibold">{ct.title}</span>
                      <span
                        className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold uppercase ${statusColorClass(ct.status)}`}
                      >
                        {ct.status}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300">{ct.description}</p>
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-[11px] font-mono-num text-slate-500">
                        {ct.sourceAgent} · {ct.priority.toUpperCase()}
                      </span>
                      {ct.status !== 'completed' && (
                        <button
                          type="button"
                          onClick={() =>
                            void updateCaregiverTaskStatus({
                              elderId,
                              careTaskId: ct.id,
                              status: 'completed',
                            })
                          }
                          className="text-xs font-semibold text-[#0f6b73] hover:underline inline-flex items-center gap-1"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>{isTa ? 'முடிந்தது' : 'Mark Complete'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-6 space-y-3">
            <h3 className="text-lg font-display font-semibold flex items-center gap-2">
              <Calendar className="w-5 h-5 text-[#0f6b73]" />
              <span>{isTa ? 'பாதுகாப்பு & செயல் தணிக்கை பதிவு' : 'Security & Execution Audit Trail'}</span>
            </h3>

            {(monitor?.recentAuditEntries.length || 0) === 0 && auditLogs.length === 0 ? (
              <p className="text-sm text-slate-500">
                {isTa ? 'தணிக்கை பதிவுகள் இன்னும் இல்லை.' : 'No audit logs recorded yet.'}
              </p>
            ) : (
              <div className="space-y-2 max-h-[260px] overflow-y-auto pr-1">
                {(monitor?.recentAuditEntries.length
                  ? monitor.recentAuditEntries
                  : auditLogs.map((a) => ({
                      id: a.id,
                      elderId: a.elderId,
                      taskId: a.taskId,
                      agentId: a.agentId,
                      actionType: a.actionType,
                      toolName: a.toolName,
                      outcome: a.outcome,
                      details: a.details,
                      timestampMs: a.createdAtMs,
                    }))
                )
                  .slice(0, 20)
                  .map((entry) => (
                    <div
                      key={entry.id}
                      className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 text-xs space-y-0.5"
                    >
                      <div className="flex items-center justify-between gap-2 font-mono-num">
                        <span className="font-semibold text-[#0f6b73] dark:text-teal-300">
                          {entry.agentId} · {entry.actionType}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded border text-[10px] uppercase ${statusColorClass(entry.outcome)}`}
                        >
                          {entry.outcome}
                        </span>
                      </div>
                      <p className="text-slate-600 dark:text-slate-300">{entry.details}</p>
                    </div>
                  ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
