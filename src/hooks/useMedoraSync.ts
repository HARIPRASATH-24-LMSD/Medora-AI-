import { useEffect, useRef, useState } from 'react';
import {
  type Timestamp,
  collection,
  doc,
  onSnapshot,
  query,
  where,
} from 'firebase/firestore';
import { OperationType, db, handleFirestoreError } from '../lib/firebase';
import {
  ackBackgroundEvents,
  executeAgentClientMutation,
  getLocalDateStr,
  getLocalTimeLabel,
  persistOrchestrationArtifacts,
  syncWorkspaceToScheduler,
} from '../lib/careStore';
import type {
  AgentApprovalDoc,
  AgentTaskDoc,
  AppointmentDoc,
  AuditLogDoc,
  CareNotificationDoc,
  CareSnapshot,
  CaregiverTaskDoc,
  ChatMessageDoc,
  ElderWorkspace,
  EmergencyAlertDoc,
  EmergencyContactDoc,
  FamilyLinkDoc,
  FamilyMessageDoc,
  HealthRecordDoc,
  InviteCodeDoc,
  MedicineDoc,
  MedicineLogDoc,
  UserProfile,
  WellnessLogDoc,
} from '../types/medora';

function tsToMillis(value: unknown): number {
  if (!value) return 0;
  if (typeof value === 'object' && value !== null && 'toMillis' in value) {
    return (value as Timestamp).toMillis();
  }
  return 0;
}

export function useMedoraSync(user: UserProfile | null) {
  const [familyLinksAsElder, setFamilyLinksAsElder] = useState<FamilyLinkDoc[]>([]);
  const [familyLinksAsCaregiver, setFamilyLinksAsCaregiver] = useState<FamilyLinkDoc[]>([]);
  const [invites, setInvites] = useState<InviteCodeDoc[]>([]);
  const [workspace, setWorkspace] = useState<ElderWorkspace | null>(null);
  const [medicines, setMedicines] = useState<MedicineDoc[]>([]);
  const [medicineLogs, setMedicineLogs] = useState<MedicineLogDoc[]>([]);
  const [appointments, setAppointments] = useState<AppointmentDoc[]>([]);
  const [healthRecords, setHealthRecords] = useState<HealthRecordDoc[]>([]);
  const [wellnessLogs, setWellnessLogs] = useState<WellnessLogDoc[]>([]);
  const [emergencyContacts, setEmergencyContacts] = useState<EmergencyContactDoc[]>([]);
  const [emergencyAlerts, setEmergencyAlerts] = useState<EmergencyAlertDoc[]>([]);
  const [messages, setMessages] = useState<FamilyMessageDoc[]>([]);
  const [notifications, setNotifications] = useState<CareNotificationDoc[]>([]);
  const [chatHistory, setChatHistory] = useState<ChatMessageDoc[]>([]);
  const [agentTasks, setAgentTasks] = useState<AgentTaskDoc[]>([]);
  const [agentApprovals, setAgentApprovals] = useState<AgentApprovalDoc[]>([]);
  const [caregiverTasks, setCaregiverTasks] = useState<CaregiverTaskDoc[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogDoc[]>([]);
  const processedEventIdsRef = useRef<Set<string>>(new Set());

  // Determine which elder workspace to view
  const activeElderId =
    user?.role === 'elder'
      ? user.uid
      : user?.activeElderId &&
          familyLinksAsCaregiver.some(
            (l) => l.elderId === user.activeElderId && l.status === 'active',
          )
        ? user.activeElderId
        : familyLinksAsCaregiver.find((l) => l.status === 'active')?.elderId || '';

  // 1. Subscribe to Family Links & Invites
  useEffect(() => {
    if (!user) {
      setFamilyLinksAsElder([]);
      setFamilyLinksAsCaregiver([]);
      setInvites([]);
      return;
    }

    const qElderLinks = query(
      collection(db, 'familyLinks'),
      where('elderId', '==', user.uid),
    );
    const unsubElderLinks = onSnapshot(
      qElderLinks,
      (snap) => {
        setFamilyLinksAsElder(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<FamilyLinkDoc, 'id'>) })),
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'familyLinks'),
    );

    const qCaregiverLinks = query(
      collection(db, 'familyLinks'),
      where('familyUid', '==', user.uid),
    );
    const unsubCaregiverLinks = onSnapshot(
      qCaregiverLinks,
      (snap) => {
        setFamilyLinksAsCaregiver(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<FamilyLinkDoc, 'id'>) })),
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'familyLinks'),
    );

    const qInvites = query(
      collection(db, 'invites'),
      where('elderId', '==', user.uid),
    );
    const unsubInvites = onSnapshot(
      qInvites,
      (snap) => {
        const list = snap.docs.map((d) => {
          const data = d.data() as {
            code: string;
            elderId: string;
            elderName: string;
            status: 'active' | 'used' | 'revoked';
            usedByUid: string;
            usedByName: string;
            expiresAt?: Timestamp;
            createdAt?: Timestamp;
          };
          const createdMs = tsToMillis(data.createdAt);
          return {
            id: d.id,
            code: data.code,
            elderId: data.elderId,
            elderName: data.elderName,
            status: data.status,
            usedByUid: data.usedByUid,
            usedByName: data.usedByName,
            expiresAtMs: tsToMillis(data.expiresAt),
            createdAtLabel: createdMs ? new Date(createdMs).toLocaleDateString() : 'Today',
          };
        });
        setInvites(list.sort((a, b) => b.expiresAtMs - a.expiresAtMs));
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'invites'),
    );

    return () => {
      unsubElderLinks();
      unsubCaregiverLinks();
      unsubInvites();
    };
  }, [user?.uid]);

  // 2. Subscribe to Active Elder Workspace & Care Subcollections
  useEffect(() => {
    if (!user || !activeElderId) {
      setWorkspace(null);
      setMedicines([]);
      setMedicineLogs([]);
      setAppointments([]);
      setHealthRecords([]);
      setWellnessLogs([]);
      setEmergencyContacts([]);
      setEmergencyAlerts([]);
      setMessages([]);
      setNotifications([]);
      setChatHistory([]);
      setAgentTasks([]);
      setAgentApprovals([]);
      setCaregiverTasks([]);
      setAuditLogs([]);
      return;
    }

    const unsubs: Array<() => void> = [];

    unsubs.push(
      onSnapshot(
        doc(db, 'elders', activeElderId),
        (snap) => {
          setWorkspace(snap.exists() ? (snap.data() as ElderWorkspace) : null);
        },
        (err) => handleFirestoreError(err, OperationType.GET, `elders/${activeElderId}`),
      ),
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'elders', activeElderId, 'medicines'), where('elderId', '==', activeElderId)),
        (snap) => {
          const items = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<MedicineDoc, 'id'>) }));
          setMedicines(items.sort((a, b) => a.name.localeCompare(b.name)));
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `elders/${activeElderId}/medicines`),
      ),
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'elders', activeElderId, 'medicineLogs'), where('elderId', '==', activeElderId)),
        (snap) => {
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<MedicineLogDoc, 'id'>),
            _ms: tsToMillis(d.data().createdAt),
          }));
          items.sort((a, b) => b._ms - a._ms);
          setMedicineLogs(items.map(({ _ms: _, ...rest }) => rest));
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `elders/${activeElderId}/medicineLogs`),
      ),
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'elders', activeElderId, 'appointments'), where('elderId', '==', activeElderId)),
        (snap) => {
          const items = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<AppointmentDoc, 'id'>) }));
          items.sort((a, b) => `${a.dateStr} ${a.timeStr}`.localeCompare(`${b.dateStr} ${b.timeStr}`));
          setAppointments(items);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `elders/${activeElderId}/appointments`),
      ),
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'elders', activeElderId, 'healthRecords'), where('elderId', '==', activeElderId)),
        (snap) => {
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<HealthRecordDoc, 'id' | 'createdAtMs'>),
            createdAtMs: tsToMillis(d.data().createdAt),
          }));
          items.sort((a, b) => b.createdAtMs - a.createdAtMs);
          setHealthRecords(items);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `elders/${activeElderId}/healthRecords`),
      ),
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'elders', activeElderId, 'wellnessLogs'), where('elderId', '==', activeElderId)),
        (snap) => {
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<WellnessLogDoc, 'id'>),
            _ms: tsToMillis(d.data().createdAt),
          }));
          items.sort((a, b) => b._ms - a._ms);
          setWellnessLogs(items.map(({ _ms: _, ...rest }) => rest));
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `elders/${activeElderId}/wellnessLogs`),
      ),
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'elders', activeElderId, 'emergencyContacts'), where('elderId', '==', activeElderId)),
        (snap) => {
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<EmergencyContactDoc, 'id'>),
          }));
          setEmergencyContacts(items.sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary)));
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `elders/${activeElderId}/emergencyContacts`),
      ),
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'elders', activeElderId, 'emergencyAlerts'), where('elderId', '==', activeElderId)),
        (snap) => {
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<EmergencyAlertDoc, 'id' | 'createdAtMs'>),
            createdAtMs: tsToMillis(d.data().createdAt),
          }));
          items.sort((a, b) => b.createdAtMs - a.createdAtMs);
          setEmergencyAlerts(items);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `elders/${activeElderId}/emergencyAlerts`),
      ),
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'elders', activeElderId, 'messages'), where('elderId', '==', activeElderId)),
        (snap) => {
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<FamilyMessageDoc, 'id' | 'createdAtMs'>),
            createdAtMs: tsToMillis(d.data().createdAt),
          }));
          items.sort((a, b) => b.createdAtMs - a.createdAtMs);
          setMessages(items);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `elders/${activeElderId}/messages`),
      ),
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'elders', activeElderId, 'notifications'), where('elderId', '==', activeElderId)),
        (snap) => {
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<CareNotificationDoc, 'id' | 'createdAtMs'>),
            createdAtMs: tsToMillis(d.data().createdAt),
          }));
          items.sort((a, b) => b.createdAtMs - a.createdAtMs);
          setNotifications(items);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `elders/${activeElderId}/notifications`),
      ),
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'elders', activeElderId, 'chatHistory'), where('elderId', '==', activeElderId)),
        (snap) => {
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<ChatMessageDoc, 'id' | 'createdAtMs'>),
            createdAtMs: tsToMillis(d.data().createdAt),
          }));
          items.sort((a, b) => a.createdAtMs - b.createdAtMs);
          setChatHistory(items);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `elders/${activeElderId}/chatHistory`),
      ),
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'elders', activeElderId, 'agentTasks'), where('elderId', '==', activeElderId)),
        (snap) => {
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<AgentTaskDoc, 'id' | 'createdAtMs' | 'updatedAtMs'>),
            createdAtMs: tsToMillis(d.data().createdAt),
            updatedAtMs: tsToMillis(d.data().updatedAt),
          }));
          items.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
          setAgentTasks(items);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `elders/${activeElderId}/agentTasks`),
      ),
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'elders', activeElderId, 'agentApprovals'), where('elderId', '==', activeElderId)),
        (snap) => {
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<AgentApprovalDoc, 'id' | 'createdAtMs'>),
            createdAtMs: tsToMillis(d.data().createdAt),
          }));
          items.sort((a, b) => b.createdAtMs - a.createdAtMs);
          setAgentApprovals(items);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `elders/${activeElderId}/agentApprovals`),
      ),
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'elders', activeElderId, 'caregiverTasks'), where('elderId', '==', activeElderId)),
        (snap) => {
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<CaregiverTaskDoc, 'id' | 'createdAtMs'>),
            createdAtMs: tsToMillis(d.data().createdAt),
          }));
          items.sort((a, b) => b.createdAtMs - a.createdAtMs);
          setCaregiverTasks(items);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `elders/${activeElderId}/caregiverTasks`),
      ),
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'elders', activeElderId, 'auditLogs'), where('elderId', '==', activeElderId)),
        (snap) => {
          const items = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<AuditLogDoc, 'id' | 'createdAtMs'>),
            createdAtMs: tsToMillis(d.data().createdAt),
          }));
          items.sort((a, b) => b.createdAtMs - a.createdAtMs);
          setAuditLogs(items.slice(0, 80));
        },
        (err) => handleFirestoreError(err, OperationType.LIST, `elders/${activeElderId}/auditLogs`),
      ),
    );

    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [user?.uid, activeElderId]);

  const linkedFamily = familyLinksAsElder.filter((l) => l.status === 'active');
  const linkedElders = familyLinksAsCaregiver.filter((l) => l.status === 'active');

  const snapshot: CareSnapshot = {
    elderId: activeElderId,
    elderName: workspace?.elderName || user?.name || 'Elder',
    userRole: user?.role || 'elder',
    todayDateStr: getLocalDateStr(0),
    yesterdayDateStr: getLocalDateStr(-1),
    currentTimeLabel: getLocalTimeLabel(),
    language: user?.language || 'ta',
    workspace,
    medicines,
    medicineLogs,
    appointments,
    healthRecords,
    wellnessLogs,
    emergencyContacts,
    emergencyAlerts,
    linkedFamily,
    recentMessages: messages.slice(0, 10),
    caregiverTasks: caregiverTasks.slice(0, 30),
    notifications: notifications.slice(0, 30),
  };

  // 3. Synchronize workspace snapshot to backend scheduler & commit server-triggered events
  const latestSyncContextRef = useRef({ user, activeElderId, snapshot, caregiverTasks });
  latestSyncContextRef.current = { user, activeElderId, snapshot, caregiverTasks };

  useEffect(() => {
    if (!user || !activeElderId || !workspace) return;

    let cancelled = false;

    async function syncOnce() {
      const ctx = latestSyncContextRef.current;
      if (!ctx.user || !ctx.activeElderId) return;
      try {
        const res = await syncWorkspaceToScheduler({
          snapshot: ctx.snapshot,
          user: ctx.user,
          elderId: ctx.activeElderId,
        });
        if (cancelled || !res.bufferedEvents || res.bufferedEvents.length === 0) return;

        const ackIds: string[] = [];
        for (const evt of res.bufferedEvents) {
          if (processedEventIdsRef.current.has(evt.eventId)) {
            ackIds.push(evt.eventId);
            continue;
          }
          processedEventIdsRef.current.add(evt.eventId);
          for (const mut of evt.response.pendingMutations || []) {
            await executeAgentClientMutation({
              mutation: mut,
              elderId: ctx.activeElderId,
              user: ctx.user,
              snapshot: ctx.snapshot,
            });
          }
          await persistOrchestrationArtifacts({
            elderId: ctx.activeElderId,
            actorUid: ctx.user.uid,
            response: evt.response,
            existingCaregiverTasks: ctx.caregiverTasks,
          });
          ackIds.push(evt.eventId);
        }

        if (ackIds.length > 0) {
          await ackBackgroundEvents(ctx.activeElderId, ackIds);
        }
      } catch {
        // Non-blocking sync retry on next interval
      }
    }

    void syncOnce();
    const timer = setInterval(() => {
      void syncOnce();
    }, 30_000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [user?.uid, activeElderId, Boolean(workspace)]);

  return {
    activeElderId,
    workspace,
    linkedFamily,
    linkedElders,
    invites,
    medicines,
    medicineLogs,
    appointments,
    healthRecords,
    wellnessLogs,
    emergencyContacts,
    emergencyAlerts,
    messages,
    notifications,
    chatHistory,
    agentTasks,
    agentApprovals,
    caregiverTasks,
    auditLogs,
    snapshot,
  };
}
