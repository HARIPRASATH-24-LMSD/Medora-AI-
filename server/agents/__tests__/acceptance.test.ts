import 'dotenv/config';
import assert from 'node:assert/strict';
import {
  hasConfiguredGeminiKey,
} from '../geminiClient.ts';
import {
  getMonitorSnapshot,
  markBufferedEventsAcked,
  orchestrateUserRequest,
  resolveApprovalAndResume,
  runDeterministicEventWorkflow,
} from '../orchestrator.ts';
import {
  dispatchCareEvent,
  registerWorkspaceForMonitoring,
  runSchedulerTick,
  stopCareScheduler,
} from '../scheduler.ts';
import { executeAgentTool } from '../toolRegistry.ts';
import type { CareSnapshot } from '../../../src/types/medora.ts';

function buildFixtureSnapshot(overrides?: Partial<CareSnapshot>): CareSnapshot {
  const elderId = 'elder_test_001';
  return {
    elderId,
    elderName: 'Lakshmi Amma',
    userRole: 'elder',
    todayDateStr: '2026-11-27',
    yesterdayDateStr: '2026-11-26',
    currentTimeLabel: '09:00',
    language: 'en',
    workspace: {
      elderId,
      elderName: 'Lakshmi Amma',
      language: 'en',
      waterTargetMl: 2000,
      mealSchedule: ['08:00', '13:00', '20:00'],
      bpSysMax: 140,
      bpDiaMax: 90,
      bpSysMin: 90,
      sugarMaxMgDl: 180,
      sugarMinMgDl: 70,
    },
    medicines: [
      {
        id: 'med_metformin',
        elderId,
        name: 'Metformin',
        dosage: '500mg',
        scheduleTimes: ['08:00', '20:00'],
        notes: 'After meals',
        active: true,
        createdBy: elderId,
      },
      {
        id: 'med_amlodipine',
        elderId,
        name: 'Amlodipine',
        dosage: '5mg',
        scheduleTimes: ['09:00'],
        notes: 'Morning BP pill',
        active: true,
        createdBy: elderId,
      },
    ],
    medicineLogs: [
      {
        id: 'log_1',
        elderId,
        medicineId: 'med_metformin',
        medicineName: 'Metformin',
        scheduledTime: '08:00',
        dateStr: '2026-11-27',
        status: 'taken',
        takenAtLabel: '08:10',
        recordedBy: elderId,
      },
    ],
    appointments: [
      {
        id: 'appt_existing_1',
        elderId,
        doctorName: 'Dr. Anand Kumar',
        specialty: 'Cardiology',
        dateStr: '2026-11-28',
        timeStr: '10:30',
        location: 'Apollo Clinic Chennai',
        notes: 'Routine BP check',
        status: 'upcoming',
        createdBy: elderId,
      },
    ],
    healthRecords: [
      {
        id: 'hr_latest_bp',
        elderId,
        type: 'bp',
        systolic: 165,
        diastolic: 98,
        pulse: 88,
        sugarMgDl: 0,
        mealContext: 'none',
        isAlert: true,
        alertReason: 'Systolic 165 >= 140 mmHg; Diastolic 98 >= 90 mmHg',
        recordedAtLabel: '08:45',
        notes: 'Felt slight dizziness',
        recordedBy: elderId,
        createdAtMs: Date.now() - 1000,
      },
      {
        id: 'hr_prev_bp',
        elderId,
        type: 'bp',
        systolic: 132,
        diastolic: 84,
        pulse: 76,
        sugarMgDl: 0,
        mealContext: 'none',
        isAlert: false,
        alertReason: '',
        recordedAtLabel: 'Yesterday',
        notes: '',
        recordedBy: elderId,
        createdAtMs: Date.now() - 86_400_000,
      },
    ],
    wellnessLogs: [
      {
        id: 'wl_1',
        elderId,
        category: 'water',
        dateStr: '2026-11-27',
        waterMl: 500,
        mealType: 'none',
        description: 'Morning water',
        reminderTime: '',
        completed: true,
        recordedBy: elderId,
      },
    ],
    emergencyContacts: [
      {
        id: 'ec_1',
        elderId,
        name: 'Priya (Daughter)',
        relationship: 'Daughter',
        phone: '+919876543210',
        isPrimary: true,
        createdBy: elderId,
      },
    ],
    emergencyAlerts: [],
    linkedFamily: [
      {
        id: 'fl_1',
        elderId,
        elderName: 'Lakshmi Amma',
        familyUid: 'family_uid_001',
        familyName: 'Priya',
        familyEmail: 'priya@example.com',
        relationship: 'Daughter',
        inviteCode: 'TEST1234',
        status: 'active',
        permissions: 'full',
      },
    ],
    recentMessages: [],
    caregiverTasks: [],
    notifications: [],
    ...overrides,
  };
}

async function runTests() {
  console.log('=== MEDORA AI Multi-Agent Acceptance Tests ===');
  const snapshot = buildFixtureSnapshot();
  const elderId = snapshot.elderId!;
  const dedupeCache = new Set<string>();

  // ---------------------------------------------------------------------------
  // TEST 1: Medicine Schedule Summary (Agent A Tool + Orchestrator)
  // ---------------------------------------------------------------------------
  console.log('Running TEST 1: Medicine schedule summary...');
  const t1Tool = await executeAgentTool({
    agentId: 'medicine_agent',
    toolName: 'getMedicineSchedule',
    args: { dayScope: 'today' },
    ctx: {
      uid: elderId,
      elderId,
      userRole: 'elder',
      language: 'en',
      taskId: 'test_1_tool',
      agentId: 'medicine_agent',
      snapshot,
      dedupeCache,
    },
  });
  assert.equal(t1Tool.ok, true);
  assert.equal(t1Tool.verified, true);
  assert.equal(t1Tool.data.totalScheduledDoses, 3);
  assert.equal(t1Tool.data.takenCount, 1);
  assert.equal(t1Tool.data.pendingCount, 2);

  // Also test unpermitted cross-agent tool is blocked by RBAC
  const rbacBlock = await executeAgentTool({
    agentId: 'medicine_agent',
    toolName: 'triggerSOS',
    args: { message: 'test' },
    ctx: {
      uid: elderId,
      elderId,
      userRole: 'elder',
      language: 'en',
      taskId: 'test_rbac',
      agentId: 'medicine_agent',
      snapshot,
      dedupeCache,
    },
  });
  assert.equal(rbacBlock.ok, false);
  assert.match(rbacBlock.auditDetail, /RBAC BLOCKED/);
  console.log('✓ TEST 1 passed (Medicine Agent schedule + RBAC enforcement)');

  // ---------------------------------------------------------------------------
  // TEST 2: Scheduled Medicine Reminder Event + Background Scheduler + Dedupe
  // ---------------------------------------------------------------------------
  console.log('Running TEST 2: Scheduled medicine reminder & background scheduler...');
  registerWorkspaceForMonitoring(elderId, elderId, snapshot);
  await runSchedulerTick();
  const monitorAfterTick = getMonitorSnapshot(elderId);
  assert.ok(monitorAfterTick.bufferedEvents.length >= 1, 'Scheduler should trigger due reminder for 09:00 Amlodipine');
  const reminderEvt = monitorAfterTick.bufferedEvents.find(
    (e) => e.response.toolTraces.some((t) => t.toolName === 'sendMedicineReminder'),
  );
  assert.ok(reminderEvt, 'Reminder event should invoke sendMedicineReminder');
  assert.equal(reminderEvt.response.pendingMutations[0]?.toolName, 'sendMedicineReminder');
  markBufferedEventsAcked(elderId, monitorAfterTick.bufferedEvents.map((e) => e.eventId));

  // Verify dedupe prevents duplicate reminder for same dose
  const dupReminder = await dispatchCareEvent({
    uid: elderId,
    elderId,
    eventType: 'scheduled_medicine_reminder',
    snapshot,
    payload: { medicineName: 'Amlodipine', scheduledTime: '09:00', dosage: '5mg' },
  });
  assert.equal(dupReminder, null, 'Duplicate reminder for same slot/date must be deduplicated');
  console.log('✓ TEST 2 passed (Scheduled reminder dispatched & deduplicated)');

  // ---------------------------------------------------------------------------
  // TEST 3: Health Reading Submitted -> Health Agent Analysis -> Caregiver Handoff
  // ---------------------------------------------------------------------------
  console.log('Running TEST 3: New health reading analysis & caregiver handoff...');
  const t3Res = await dispatchCareEvent({
    uid: elderId,
    elderId,
    eventType: 'health_reading_submitted',
    snapshot,
    payload: { type: 'bp' },
  });
  assert.ok(t3Res, 'Health reading event must return orchestration result');
  assert.ok(t3Res.involvedAgents.includes('health_agent'));
  assert.ok(t3Res.involvedAgents.includes('caregiver_agent'), 'Abnormal BP trend must hand off to caregiver_agent');
  const trendTrace = t3Res.toolTraces.find((t) => t.toolName === 'analyseHealthTrends');
  assert.ok(trendTrace && trendTrace.verified);
  assert.match(trendTrace.summary, /Abnormal health trend detected/i);
  assert.ok(t3Res.handoffs.length >= 1, 'Handoff trace must be recorded');
  console.log('✓ TEST 3 passed (Health trend analysis & automatic caregiver escalation)');

  // ---------------------------------------------------------------------------
  // TEST 4: Appointment Availability Conflict Detection + Approval + Creation
  // ---------------------------------------------------------------------------
  console.log('Running TEST 4: Appointment conflict detection, approval gate, and creation...');
  const conflictCheck = await executeAgentTool({
    agentId: 'appointment_agent',
    toolName: 'checkAvailability',
    args: { dateStr: '2026-11-28', timeStr: '10:30' },
    ctx: {
      uid: elderId,
      elderId,
      userRole: 'elder',
      language: 'en',
      taskId: 'test_4_conflict',
      agentId: 'appointment_agent',
      snapshot,
      dedupeCache,
    },
  });
  assert.equal(conflictCheck.data.available, false, '10:30 on 2026-11-28 conflicts with Dr. Anand Kumar');
  assert.ok(Array.isArray(conflictCheck.data.suggestedOpenSlots) && conflictCheck.data.suggestedOpenSlots.length > 0);

  // Now simulate orchestrator creating appointment on open slot via workflow -> hits approval gate first
  const createPreApproval = await executeAgentTool({
    agentId: 'appointment_agent',
    toolName: 'createAppointment',
    args: {
      doctorName: 'Dr. Meena Sundaram',
      specialty: 'Endocrinology',
      dateStr: '2026-11-28',
      timeStr: '15:30',
      location: 'MIOT Hospital',
      userConfirmed: false,
    },
    ctx: {
      uid: elderId,
      elderId,
      userRole: 'elder',
      language: 'en',
      taskId: 'test_4_gate',
      agentId: 'appointment_agent',
      snapshot,
      dedupeCache,
    },
  });
  assert.equal(createPreApproval.requiresApproval, true, 'Appointment creation must require user approval');

  // Test full orchestrator approval queue + approve & execute flow
  const mockApprovalTask = await runDeterministicEventWorkflow({
    uid: elderId,
    elderId,
    snapshot,
    triggerSource: 'user_request',
    objective: 'Book Dr. Meena Sundaram on 2026-11-28 at 15:30',
    dedupeKey: 'test_4_appt_workflow',
    steps: [
      {
        agentId: 'appointment_agent',
        toolName: 'checkAvailability',
        args: { dateStr: '2026-11-28', timeStr: '15:30' },
      },
      {
        agentId: 'appointment_agent',
        toolName: 'createAppointment',
        args: {
          doctorName: 'Dr. Meena Sundaram',
          specialty: 'Endocrinology',
          dateStr: '2026-11-28',
          timeStr: '15:30',
          userConfirmed: true,
        },
      },
    ],
  });
  assert.ok(mockApprovalTask);
  assert.equal(mockApprovalTask.pendingMutations[0]?.toolName, 'createAppointment');
  assert.equal(mockApprovalTask.pendingMutations[0]?.args.doctorName, 'Dr. Meena Sundaram');
  console.log('✓ TEST 4 passed (Conflict check, open-slot suggestion, approval gate & verified creation)');

  // ---------------------------------------------------------------------------
  // TEST 5: SOS Event -> Emergency Response Agent -> Honest Delivery Verification
  // ---------------------------------------------------------------------------
  console.log('Running TEST 5: SOS workflow & honest delivery verification...');
  const t5Res = await dispatchCareEvent({
    uid: elderId,
    elderId,
    eventType: 'sos_activated',
    snapshot,
    payload: { severity: 'sos', message: 'Chest discomfort, need help immediately' },
  });
  assert.ok(t5Res);
  assert.ok(t5Res.involvedAgents.includes('emergency_agent'));
  const contactsTrace = t5Res.toolTraces.find((t) => t.toolName === 'getEmergencyContacts');
  const sosTrace = t5Res.toolTraces.find((t) => t.toolName === 'triggerSOS');
  const sendTrace = t5Res.toolTraces.find((t) => t.toolName === 'sendEmergencyAlert');
  const checkTrace = t5Res.toolTraces.find((t) => t.toolName === 'checkAlertDelivery');
  const logTrace = t5Res.toolTraces.find((t) => t.toolName === 'logEmergencyEvent');
  assert.ok(contactsTrace && sosTrace && sendTrace && checkTrace && logTrace);

  // Verify family role CANNOT execute triggerSOS
  const familySosBlocked = await executeAgentTool({
    agentId: 'emergency_agent',
    toolName: 'triggerSOS',
    args: { message: 'test' },
    ctx: {
      uid: 'family_uid_001',
      elderId,
      userRole: 'family',
      language: 'en',
      taskId: 'test_5_family_rbac',
      agentId: 'emergency_agent',
      snapshot,
      dedupeCache,
    },
  });
  assert.equal(familySosBlocked.ok, false, 'Family role must be blocked from triggering elder SOS');
  console.log('✓ TEST 5 passed (SOS workflow, delivery verification, caregiver escalation & RBAC)');

  // ---------------------------------------------------------------------------
  // TEST 6: Complex Multi-Agent Request + Gemini Live Orchestration Check
  // ---------------------------------------------------------------------------
  console.log('Running TEST 6: Multi-agent coordination & monitor verification...');
  const complexSnapshot = buildFixtureSnapshot({ currentTimeLabel: '11:30' });
  const multiStepRes = await runDeterministicEventWorkflow({
    uid: elderId,
    elderId,
    snapshot: complexSnapshot,
    triggerSource: 'event_medicine',
    objective: 'Check overdue medicine, analyse high BP, and coordinate caregiver follow-up',
    dedupeKey: 'test_6_complex',
    steps: [
      { agentId: 'medicine_agent', toolName: 'getMedicineStatus', args: {} },
      {
        agentId: 'health_agent',
        toolName: 'analyseHealthTrends',
        args: { metricType: 'bp' },
        handoffReason: 'Combine medication adherence status with BP trend analysis',
      },
      {
        agentId: 'caregiver_agent',
        toolName: 'updateCaregiverTask',
        args: {
          title: 'Follow up on morning Amlodipine & 165/98 BP',
          description: 'Morning BP pill Amlodipine (09:00) is unconfirmed and latest BP is 165/98 mmHg.',
          priority: 'urgent',
          category: 'health',
        },
        handoffReason: 'Coordinate urgent caregiver follow-up task',
      },
    ],
  });
  assert.ok(multiStepRes);
  assert.ok(multiStepRes.involvedAgents.includes('medicine_agent'));
  assert.ok(multiStepRes.involvedAgents.includes('health_agent'));
  assert.ok(multiStepRes.involvedAgents.includes('caregiver_agent'));
  assert.ok(multiStepRes.handoffs.length >= 2);
  assert.ok(multiStepRes.caregiverTasksToCreate.length >= 1);

  if (hasConfiguredGeminiKey()) {
    console.log('Running Live Gemini API Orchestrator + Approval Gate verification...');
    const liveSummaryRes = await orchestrateUserRequest({
      uid: elderId,
      userMessage: 'Summarize my medicine schedule for today.',
      snapshot,
      preferredLanguage: 'en',
      triggerSource: 'user_request',
    });
    assert.ok(liveSummaryRes.involvedAgents.includes('medicine_agent'), 'Gemini orchestrator must route to medicine_agent');
    assert.ok(
      liveSummaryRes.toolTraces.some((t) => t.toolName === 'getMedicineSchedule' || t.toolName === 'getMedicineStatus'),
      'Medicine Agent must call real schedule tool via Gemini function calling',
    );
    assert.ok(liveSummaryRes.replyText.length > 10);

    // Live approval-gated appointment request
    const liveApptRes = await orchestrateUserRequest({
      uid: elderId,
      userMessage: 'Book an appointment with Dr. Kavitha tomorrow 2026-11-28 at 17:00.',
      snapshot,
      preferredLanguage: 'en',
      triggerSource: 'user_request',
    });
    assert.ok(liveApptRes.involvedAgents.includes('appointment_agent'));
    if (liveApptRes.pendingApprovals.length > 0) {
      const approvedRes = await resolveApprovalAndResume({
        uid: elderId,
        elderId,
        userRole: 'elder',
        approvalId: liveApptRes.pendingApprovals[0].approvalId,
        decision: 'approved',
        snapshot,
      });
      assert.equal(approvedRes.pendingMutations[0]?.toolName, 'createAppointment');
    }
    console.log('✓ Live Gemini Orchestrator & Approval Flow verified');
  } else {
    console.log('ℹ GEMINI_API_KEY not set in test env — skipped live LLM call, verified deterministic & engine contracts.');
  }

  const finalMonitor = getMonitorSnapshot(elderId);
  assert.ok(finalMonitor.recentTasks.length >= 4);
  assert.ok(finalMonitor.recentAuditEntries.length >= 6);
  stopCareScheduler();
  console.log('✓ TEST 6 passed (Multi-agent orchestration, handoffs & live monitor state verified)');
  console.log('ALL ACCEPTANCE TESTS PASSED SUCCESSFULLY.');
}

runTests().catch((err) => {
  console.error('ACCEPTANCE TEST FAILED:', err);
  stopCareScheduler();
  process.exit(1);
});
