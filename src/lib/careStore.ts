import {
  Timestamp,
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { getApiJson, postApiJson } from './apiClient';
import { OperationType, db, getAuthHeaders, handleFirestoreError } from './firebase';
import type {
  AgentId,
  AgentMetadataSummary,
  AgentOrchestrationResponse,
  AgentPipelineStage,
  AgentToolTraceItem,
  AgentTriggerSource,
  AppLanguage,
  AuditLogDoc,
  CareSnapshot,
  CaregiverTaskDoc,
  ElderWorkspace,
  MedicineDoc,
  PendingApprovalRequest,
  PendingClientMutation,
  PendingToolCall,
  UserProfile,
  UserRole,
} from '../types/medora';

export function getLocalDateStr(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getLocalTimeLabel(): string {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
}

export async function ensureUserProfile(params: {
  uid: string;
  name: string;
  email: string;
  role: UserRole;
  language: AppLanguage;
}): Promise<UserProfile> {
  const userPath = `users/${params.uid}`;
  const userRef = doc(db, 'users', params.uid);
  try {
    const snap = await getDoc(userRef);
    if (snap.exists()) {
      const data = snap.data() as UserProfile;
      if (data.role === 'elder') {
        await ensureElderWorkspace({
          elderId: params.uid,
          elderName: data.name || params.name,
          language: data.language || params.language,
        });
      }
      return data;
    }

    const safeName = (params.name || params.email.split('@')[0] || 'User').slice(0, 100);
    const profile: UserProfile = {
      uid: params.uid,
      name: safeName,
      email: (params.email || '').slice(0, 150),
      role: params.role,
      language: params.language,
      ttsEnabled: true,
      ttsVoice: 'Kore',
      theme: 'light',
      phone: '',
      activeElderId: params.role === 'elder' ? params.uid : '',
    };

    await setDoc(userRef, {
      ...profile,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    if (params.role === 'elder') {
      await ensureElderWorkspace({
        elderId: params.uid,
        elderName: safeName,
        language: params.language,
      });
    }

    return profile;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, userPath);
  }
}

export async function ensureElderWorkspace(params: {
  elderId: string;
  elderName: string;
  language: AppLanguage;
}): Promise<void> {
  const path = `elders/${params.elderId}`;
  const ref = doc(db, 'elders', params.elderId);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) return;
    await setDoc(ref, {
      elderId: params.elderId,
      elderName: (params.elderName || 'Elder').slice(0, 100),
      language: params.language,
      waterTargetMl: 2000,
      mealSchedule: ['08:00 Breakfast', '13:00 Lunch', '20:00 Dinner'],
      bpSysMax: 140,
      bpDiaMax: 90,
      bpSysMin: 90,
      sugarMaxMgDl: 180,
      sugarMinMgDl: 70,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateUserProfileSettings(
  uid: string,
  updates: Partial<
    Pick<
      UserProfile,
      'name' | 'language' | 'ttsEnabled' | 'ttsVoice' | 'theme' | 'phone' | 'activeElderId' | 'role'
    >
  >,
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      ...updates,
      updatedAt: serverTimestamp(),
    });
    if (updates.role === 'elder') {
      await ensureElderWorkspace({
        elderId: uid,
        elderName: updates.name || 'Elder',
        language: updates.language || 'ta',
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function updateElderWorkspaceSettings(
  elderId: string,
  updates: Partial<
    Pick<
      ElderWorkspace,
      | 'elderName'
      | 'language'
      | 'waterTargetMl'
      | 'mealSchedule'
      | 'bpSysMax'
      | 'bpDiaMax'
      | 'bpSysMin'
      | 'sugarMaxMgDl'
      | 'sugarMinMgDl'
    >
  >,
): Promise<void> {
  const path = `elders/${elderId}`;
  try {
    await updateDoc(doc(db, 'elders', elderId), {
      ...updates,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

// -----------------------------------------------------------------------------
// Cross-Device Family Invite Code System
// -----------------------------------------------------------------------------
function generateRandomInviteString(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let suffix = '';
  for (let i = 0; i < bytes.length; i++) {
    suffix += chars[bytes[i] % chars.length];
  }
  return `MDR${suffix}`;
}

export async function generateInviteCode(elderId: string, elderName: string): Promise<string> {
  await ensureElderWorkspace({ elderId, elderName, language: 'ta' });
  const code = generateRandomInviteString();
  const path = `invites/${code}`;
  try {
    const expiresAt = Timestamp.fromMillis(Date.now() + 7 * 86_400_000);
    await setDoc(doc(db, 'invites', code), {
      code,
      elderId,
      elderName: (elderName || 'Elder').slice(0, 100),
      status: 'active',
      usedByUid: '',
      usedByName: '',
      usedAt: serverTimestamp(),
      expiresAt,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return code;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function revokeInviteCode(code: string): Promise<void> {
  const path = `invites/${code}`;
  try {
    await updateDoc(doc(db, 'invites', code), {
      status: 'revoked',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function redeemInviteCode(params: {
  rawCode: string;
  familyUser: UserProfile;
  relationship: string;
}): Promise<{ elderId: string; elderName: string }> {
  const code = params.rawCode.trim().toUpperCase();
  if (!/^[A-Z0-9_-]{6,24}$/.test(code)) {
    throw new Error('Invalid invite code format. Codes are 6-24 letters/numbers (e.g. MDR4K9P2).');
  }

  const inviteRef = doc(db, 'invites', code);
  let inviteSnap;
  try {
    inviteSnap = await getDoc(inviteRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `invites/${code}`);
  }

  if (!inviteSnap.exists()) {
    throw new Error('Invite code not found. Please verify the code with your elder.');
  }

  const inviteData = inviteSnap.data() as {
    code: string;
    elderId: string;
    elderName: string;
    status: string;
    expiresAt: Timestamp;
  };

  if (inviteData.elderId === params.familyUser.uid) {
    throw new Error('You cannot link your own elder account as a family member.');
  }
  if (inviteData.status === 'used') {
    throw new Error('This invitation code has already been used. Please request a new code.');
  }
  if (inviteData.status === 'revoked') {
    throw new Error('This invitation code has been revoked by the elder.');
  }
  if (inviteData.expiresAt.toMillis() <= Date.now()) {
    throw new Error('This invitation code has expired. Ask the elder to generate a new code.');
  }

  const linkId = `${inviteData.elderId}_${params.familyUser.uid}`;
  const linkRef = doc(db, 'familyLinks', linkId);
  try {
    const existingLink = await getDoc(linkRef);
    if (existingLink.exists() && existingLink.data()?.status === 'active') {
      throw new Error(`You are already linked to ${inviteData.elderName}.`);
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('You are already linked')) {
      throw err;
    }
    // Continue to batch write if pre-check is not needed
  }

  const safeElderName = (inviteData.elderName || 'Elder').trim().slice(0, 100) || 'Elder';
  const safeFamilyName =
    (params.familyUser.name || params.familyUser.email?.split('@')[0] || 'Family Caregiver')
      .trim()
      .slice(0, 100) || 'Family Caregiver';
  const safeRelationship = (params.relationship.trim() || 'Family Caregiver').slice(0, 60);

  try {
    const batch = writeBatch(db);
    batch.update(inviteRef, {
      status: 'used',
      usedByUid: params.familyUser.uid,
      usedByName: safeFamilyName,
      usedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(linkRef, {
      elderId: inviteData.elderId,
      elderName: safeElderName,
      familyUid: params.familyUser.uid,
      familyName: safeFamilyName,
      familyEmail: (params.familyUser.email || '').slice(0, 150),
      relationship: safeRelationship,
      inviteCode: code,
      status: 'active',
      permissions: 'full',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'users', params.familyUser.uid), {
      activeElderId: inviteData.elderId,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();

    // Notify elder on their dashboard
    await createCareNotification({
      elderId: inviteData.elderId,
      createdBy: params.familyUser.uid,
      title: 'Family Caregiver Linked',
      body: `${safeFamilyName} (${safeRelationship}) linked via invite code ${code}.`,
      category: 'family',
      targetRole: 'all',
    });

    return {
      elderId: inviteData.elderId,
      elderName: safeElderName,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `familyLinks/${linkId}`);
  }
}

export async function removeFamilyLink(linkId: string): Promise<void> {
  const path = `familyLinks/${linkId}`;
  try {
    await deleteDoc(doc(db, 'familyLinks', linkId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// -----------------------------------------------------------------------------
// Care Subcollection Operations
// -----------------------------------------------------------------------------
export async function addMedicine(params: {
  elderId: string;
  createdBy: string;
  name: string;
  dosage: string;
  scheduleTimes: string[];
  notes: string;
}): Promise<string> {
  const colPath = `elders/${params.elderId}/medicines`;
  try {
    const ref = await addDoc(collection(db, 'elders', params.elderId, 'medicines'), {
      elderId: params.elderId,
      name: params.name.trim().slice(0, 120),
      dosage: params.dosage.trim().slice(0, 80),
      scheduleTimes: params.scheduleTimes.slice(0, 8),
      notes: params.notes.trim().slice(0, 300),
      active: true,
      createdBy: params.createdBy,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return ref.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, colPath);
  }
}

export async function toggleMedicineActive(
  elderId: string,
  medicineId: string,
  active: boolean,
): Promise<void> {
  const path = `elders/${elderId}/medicines/${medicineId}`;
  try {
    await updateDoc(doc(db, 'elders', elderId, 'medicines', medicineId), {
      active,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteMedicine(elderId: string, medicineId: string): Promise<void> {
  const path = `elders/${elderId}/medicines/${medicineId}`;
  try {
    await deleteDoc(doc(db, 'elders', elderId, 'medicines', medicineId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function recordMedicineIntake(params: {
  elderId: string;
  recordedBy: string;
  medicineId: string;
  medicineName: string;
  scheduledTime: string;
  status: 'taken' | 'missed' | 'skipped';
  dateStr?: string;
}): Promise<string> {
  const colPath = `elders/${params.elderId}/medicineLogs`;
  try {
    const ref = await addDoc(collection(db, 'elders', params.elderId, 'medicineLogs'), {
      elderId: params.elderId,
      medicineId: params.medicineId,
      medicineName: params.medicineName.slice(0, 120),
      scheduledTime: params.scheduledTime.slice(0, 20),
      dateStr: params.dateStr || getLocalDateStr(),
      status: params.status,
      takenAtLabel: getLocalTimeLabel(),
      recordedBy: params.recordedBy,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    if (params.status === 'missed') {
      await createCareNotification({
        elderId: params.elderId,
        createdBy: params.recordedBy,
        title: `Missed Medicine: ${params.medicineName}`,
        body: `${params.scheduledTime} dose was marked missed.`,
        category: 'medicine',
        targetRole: 'family',
      });
    }
    return ref.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, colPath);
  }
}

export async function addAppointment(params: {
  elderId: string;
  createdBy: string;
  doctorName: string;
  specialty: string;
  dateStr: string;
  timeStr: string;
  location: string;
  notes: string;
}): Promise<string> {
  const colPath = `elders/${params.elderId}/appointments`;
  try {
    const ref = await addDoc(collection(db, 'elders', params.elderId, 'appointments'), {
      elderId: params.elderId,
      doctorName: params.doctorName.trim().slice(0, 120),
      specialty: params.specialty.trim().slice(0, 100),
      dateStr: params.dateStr.slice(0, 20),
      timeStr: params.timeStr.slice(0, 20),
      location: params.location.trim().slice(0, 200),
      notes: params.notes.trim().slice(0, 400),
      status: 'upcoming',
      createdBy: params.createdBy,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    await createCareNotification({
      elderId: params.elderId,
      createdBy: params.createdBy,
      title: `Doctor Appointment: ${params.doctorName}`,
      body: `Scheduled on ${params.dateStr} at ${params.timeStr}`,
      category: 'appointment',
      targetRole: 'all',
    });

    return ref.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, colPath);
  }
}

export async function updateAppointmentStatus(
  elderId: string,
  appointmentId: string,
  status: 'upcoming' | 'completed' | 'cancelled',
): Promise<void> {
  const path = `elders/${elderId}/appointments/${appointmentId}`;
  try {
    await updateDoc(doc(db, 'elders', elderId, 'appointments', appointmentId), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function addHealthRecord(params: {
  elderId: string;
  elderName: string;
  recordedBy: string;
  recordedByName: string;
  workspace: ElderWorkspace | null;
  type: 'bp' | 'sugar' | 'heart_rate';
  systolic?: number;
  diastolic?: number;
  pulse?: number;
  sugarMgDl?: number;
  mealContext?: 'fasting' | 'post_meal' | 'random' | 'none';
  notes?: string;
}): Promise<{ id: string; isAlert: boolean; alertReason: string }> {
  const colPath = `elders/${params.elderId}/healthRecords`;
  const sys = Number(params.systolic || 0);
  const dia = Number(params.diastolic || 0);
  const pulse = Number(params.pulse || 0);
  const sugar = Number(params.sugarMgDl || 0);

  const bpSysMax = params.workspace?.bpSysMax ?? 140;
  const bpDiaMax = params.workspace?.bpDiaMax ?? 90;
  const bpSysMin = params.workspace?.bpSysMin ?? 90;
  const sugarMax = params.workspace?.sugarMaxMgDl ?? 180;
  const sugarMin = params.workspace?.sugarMinMgDl ?? 70;

  const reasons: string[] = [];
  if (params.type === 'bp') {
    if (sys >= bpSysMax) reasons.push(`Systolic ${sys} >= ${bpSysMax} mmHg`);
    if (dia >= bpDiaMax) reasons.push(`Diastolic ${dia} >= ${bpDiaMax} mmHg`);
    if (sys > 0 && sys <= bpSysMin) reasons.push(`Low Systolic ${sys} <= ${bpSysMin} mmHg`);
  }
  if (params.type === 'sugar') {
    if (sugar >= sugarMax) reasons.push(`Blood sugar ${sugar} >= ${sugarMax} mg/dL`);
    if (sugar > 0 && sugar <= sugarMin) reasons.push(`Low blood sugar ${sugar} <= ${sugarMin} mg/dL`);
  }

  const isAlert = reasons.length > 0;
  const alertReason = reasons.join('; ').slice(0, 240);

  try {
    const ref = await addDoc(collection(db, 'elders', params.elderId, 'healthRecords'), {
      elderId: params.elderId,
      type: params.type,
      systolic: sys,
      diastolic: dia,
      pulse,
      sugarMgDl: sugar,
      mealContext: params.mealContext || 'none',
      isAlert,
      alertReason,
      recordedAtLabel: `${getLocalDateStr()} ${getLocalTimeLabel()}`,
      notes: (params.notes || '').trim().slice(0, 300),
      recordedBy: params.recordedBy,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    if (isAlert) {
      await addDoc(collection(db, 'elders', params.elderId, 'emergencyAlerts'), {
        elderId: params.elderId,
        severity: 'health_warning',
        message: `Health threshold exceeded (${alertReason})`,
        triggeredByUid: params.recordedBy,
        triggeredByName: params.recordedByName.slice(0, 100),
        status: 'active',
        acknowledgedBy: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      await createCareNotification({
        elderId: params.elderId,
        createdBy: params.recordedBy,
        title: `Vitals Alert for ${params.elderName}`,
        body: alertReason,
        category: 'health',
        targetRole: 'family',
      });

      void relayExternalAlert({
        elderId: params.elderId,
        elderName: params.elderName,
        severity: 'health_warning',
        message: alertReason,
        senderName: params.recordedByName,
      });
    }

    return { id: ref.id, isAlert, alertReason };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, colPath);
  }
}

export async function addWellnessLog(params: {
  elderId: string;
  recordedBy: string;
  category: 'water' | 'meal' | 'reminder';
  waterMl?: number;
  mealType?: 'breakfast' | 'lunch' | 'dinner' | 'snack' | 'none';
  description: string;
  reminderTime?: string;
  completed?: boolean;
}): Promise<string> {
  const colPath = `elders/${params.elderId}/wellnessLogs`;
  try {
    const ref = await addDoc(collection(db, 'elders', params.elderId, 'wellnessLogs'), {
      elderId: params.elderId,
      category: params.category,
      dateStr: getLocalDateStr(),
      waterMl: Number(params.waterMl || 0),
      mealType: params.mealType || 'none',
      description: params.description.trim().slice(0, 240),
      reminderTime: (params.reminderTime || getLocalTimeLabel()).slice(0, 20),
      completed: Boolean(params.completed),
      recordedBy: params.recordedBy,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return ref.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, colPath);
  }
}

export async function toggleWellnessReminder(
  elderId: string,
  logId: string,
  completed: boolean,
): Promise<void> {
  const path = `elders/${elderId}/wellnessLogs/${logId}`;
  try {
    await updateDoc(doc(db, 'elders', elderId, 'wellnessLogs', logId), {
      completed,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function addEmergencyContact(params: {
  elderId: string;
  createdBy: string;
  name: string;
  relationship: string;
  phone: string;
  isPrimary: boolean;
}): Promise<string> {
  const colPath = `elders/${params.elderId}/emergencyContacts`;
  try {
    const ref = await addDoc(collection(db, 'elders', params.elderId, 'emergencyContacts'), {
      elderId: params.elderId,
      name: params.name.trim().slice(0, 100),
      relationship: params.relationship.trim().slice(0, 60),
      phone: params.phone.trim().slice(0, 40),
      isPrimary: params.isPrimary,
      createdBy: params.createdBy,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return ref.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, colPath);
  }
}

export async function deleteEmergencyContact(elderId: string, contactId: string): Promise<void> {
  const path = `elders/${elderId}/emergencyContacts/${contactId}`;
  try {
    await deleteDoc(doc(db, 'elders', elderId, 'emergencyContacts', contactId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function triggerEmergencyAlert(params: {
  elderId: string;
  elderName: string;
  triggeredByUid: string;
  triggeredByName: string;
  severity: 'sos' | 'health_warning' | 'missed_dose';
  message: string;
  recipientPhone?: string;
  recipientName?: string;
}): Promise<{ id: string; whatsappDelivered: boolean; whatsappReason?: string }> {
  const colPath = `elders/${params.elderId}/emergencyAlerts`;
  try {
    const ref = await addDoc(collection(db, 'elders', params.elderId, 'emergencyAlerts'), {
      elderId: params.elderId,
      severity: params.severity,
      message: params.message.trim().slice(0, 400),
      triggeredByUid: params.triggeredByUid,
      triggeredByName: params.triggeredByName.slice(0, 100),
      status: 'active',
      acknowledgedBy: '',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    await createCareNotification({
      elderId: params.elderId,
      createdBy: params.triggeredByUid,
      title: params.severity === 'sos' ? `EMERGENCY SOS: ${params.elderName}` : 'Care Alert',
      body: params.message.trim().slice(0, 400),
      category: 'sos',
      targetRole: 'family',
    });

    const relay = await relayExternalAlert({
      elderId: params.elderId,
      elderName: params.elderName,
      severity: params.severity === 'sos' ? 'sos' : 'health_warning',
      message: params.message,
      senderName: params.triggeredByName,
      recipientPhone: params.recipientPhone,
      recipientName: params.recipientName,
    });

    return {
      id: ref.id,
      whatsappDelivered: Boolean(relay.whatsappDelivered),
      whatsappReason: relay.whatsappReason,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, colPath);
  }
}

export async function updateEmergencyAlertStatus(params: {
  elderId: string;
  alertId: string;
  status: 'acknowledged' | 'resolved';
  acknowledgedBy: string;
}): Promise<void> {
  const path = `elders/${params.elderId}/emergencyAlerts/${params.alertId}`;
  try {
    await updateDoc(doc(db, 'elders', params.elderId, 'emergencyAlerts', params.alertId), {
      status: params.status,
      acknowledgedBy: params.acknowledgedBy.slice(0, 100),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function sendFamilyMessage(params: {
  elderId: string;
  elderName: string;
  senderUid: string;
  senderName: string;
  senderRole: UserRole;
  recipientLabel: string;
  text: string;
  channel?: 'in_app' | 'voice_command';
  recipientPhone?: string;
}): Promise<{ id: string; whatsappDelivered: boolean; whatsappReason?: string }> {
  const colPath = `elders/${params.elderId}/messages`;
  try {
    const ref = await addDoc(collection(db, 'elders', params.elderId, 'messages'), {
      elderId: params.elderId,
      senderUid: params.senderUid,
      senderName: params.senderName.slice(0, 100),
      senderRole: params.senderRole,
      recipientLabel: (params.recipientLabel || 'Family').slice(0, 100),
      text: params.text.trim().slice(0, 1000),
      channel: params.channel || 'in_app',
      readByFamily: params.senderRole === 'family',
      readByElder: params.senderRole === 'elder',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    await createCareNotification({
      elderId: params.elderId,
      createdBy: params.senderUid,
      title: `Message from ${params.senderName}`,
      body: params.text.trim().slice(0, 200),
      category: 'family',
      targetRole: params.senderRole === 'elder' ? 'family' : 'elder',
    });

    const relay = await relayExternalAlert({
      elderId: params.elderId,
      elderName: params.elderName,
      severity: 'family_message',
      message: `To ${params.recipientLabel}: ${params.text}`,
      senderName: params.senderName,
      recipientPhone: params.recipientPhone,
      recipientName: params.recipientLabel,
    });

    return {
      id: ref.id,
      whatsappDelivered: Boolean(relay.whatsappDelivered),
      whatsappReason: relay.whatsappReason,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, colPath);
  }
}

export async function createCareNotification(params: {
  elderId: string;
  createdBy: string;
  title: string;
  body: string;
  category: 'medicine' | 'water' | 'meal' | 'appointment' | 'health' | 'sos' | 'family';
  targetRole: 'all' | 'elder' | 'family';
}): Promise<string> {
  const colPath = `elders/${params.elderId}/notifications`;
  try {
    const ref = await addDoc(collection(db, 'elders', params.elderId, 'notifications'), {
      elderId: params.elderId,
      title: params.title.slice(0, 140),
      body: params.body.slice(0, 400),
      category: params.category,
      isRead: false,
      targetRole: params.targetRole,
      createdBy: params.createdBy,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return ref.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, colPath);
  }
}

export async function markNotificationRead(elderId: string, notificationId: string): Promise<void> {
  const path = `elders/${elderId}/notifications/${notificationId}`;
  try {
    await updateDoc(doc(db, 'elders', elderId, 'notifications', notificationId), {
      isRead: true,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function appendChatHistory(params: {
  elderId: string;
  authorUid: string;
  role: 'user' | 'assistant';
  text: string;
  language: AppLanguage;
  actionSummary?: string;
}): Promise<string> {
  const colPath = `elders/${params.elderId}/chatHistory`;
  try {
    const ref = await addDoc(collection(db, 'elders', params.elderId, 'chatHistory'), {
      elderId: params.elderId,
      authorUid: params.authorUid,
      role: params.role,
      text: params.text.slice(0, 4000),
      language: params.language,
      actionSummary: (params.actionSummary || '').slice(0, 300),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return ref.id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, colPath);
  }
}

export async function relayExternalAlert(payload: {
  elderId: string;
  elderName: string;
  severity: 'sos' | 'health_warning' | 'family_message';
  message: string;
  senderName: string;
  recipientPhone?: string;
  recipientName?: string;
}): Promise<{ deliveredExternal: boolean; whatsappDelivered?: boolean; whatsappReason?: string }> {
  try {
    const headers = await getAuthHeaders();
    const res = await fetch('/api/alerts/relay', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      return { deliveredExternal: false, whatsappDelivered: false };
    }
    const raw = await res.text();
    if (!raw.trim() || raw.trimStart().startsWith('<')) {
      return { deliveredExternal: false, whatsappDelivered: false };
    }
    return JSON.parse(raw) as {
      deliveredExternal: boolean;
      whatsappDelivered?: boolean;
      whatsappReason?: string;
    };
  } catch {
    // External webhook / WhatsApp Cloud API is optional; Firestore delivery already succeeded.
    return { deliveredExternal: false, whatsappDelivered: false };
  }
}

// -----------------------------------------------------------------------------
// Execute Gemini Mutation Tool Calls against Real Firestore
// -----------------------------------------------------------------------------
function findMatchingMedicine(medicines: MedicineDoc[], queryName: string): MedicineDoc | undefined {
  const activeMeds = medicines.filter((m) => m.active);
  const lower = queryName.trim().toLowerCase();
  if (!lower || lower === 'next' || lower === 'current') {
    return activeMeds[0];
  }
  return (
    activeMeds.find((m) => m.name.toLowerCase() === lower) ||
    activeMeds.find((m) => m.name.toLowerCase().includes(lower)) ||
    activeMeds[0]
  );
}

export async function executeAssistantMutationTool(params: {
  call: PendingToolCall;
  elderId: string;
  user: UserProfile;
  snapshot: CareSnapshot;
}): Promise<{ id: string; name: string; response: Record<string, unknown>; actionLabel: string }> {
  const { call, elderId, user, snapshot } = params;
  const args = call.args || {};

  try {
    if (call.name === 'record_medicine_intake') {
      const requestedName = String(args.medicineName || 'next');
      const med = findMatchingMedicine(snapshot.medicines, requestedName);
      if (!med) {
        return {
          id: call.id,
          name: call.name,
          actionLabel: 'Medicine not found',
          response: {
            ok: false,
            error: 'No active medicine schedule was found to mark.',
          },
        };
      }
      const status =
        args.status === 'missed' || args.status === 'skipped' ? args.status : ('taken' as const);
      const scheduledTime = String(args.scheduledTime || med.scheduleTimes[0] || getLocalTimeLabel());
      const logId = await recordMedicineIntake({
        elderId,
        recordedBy: user.uid,
        medicineId: med.id,
        medicineName: med.name,
        scheduledTime,
        status,
      });
      return {
        id: call.id,
        name: call.name,
        actionLabel: `${med.name} (${status})`,
        response: {
          ok: true,
          logId,
          medicineName: med.name,
          scheduledTime,
          status,
        },
      };
    }

    if (call.name === 'add_medicine_reminder') {
      const name = String(args.name || '').trim();
      const dosage = String(args.dosage || '1 tablet').trim();
      const rawTimes = Array.isArray(args.scheduleTimes)
        ? args.scheduleTimes.map((t) => String(t).trim()).filter(Boolean)
        : ['08:00'];
      const scheduleTimes = rawTimes.length > 0 ? rawTimes : ['08:00'];
      if (!name) {
        return {
          id: call.id,
          name: call.name,
          actionLabel: 'Missing medicine name',
          response: { ok: false, error: 'Medicine name is required.' },
        };
      }
      const medId = await addMedicine({
        elderId,
        createdBy: user.uid,
        name,
        dosage,
        scheduleTimes,
        notes: String(args.notes || ''),
      });
      return {
        id: call.id,
        name: call.name,
        actionLabel: `Added ${name}`,
        response: { ok: true, medicineId: medId, name, dosage, scheduleTimes },
      };
    }

    if (call.name === 'record_health_reading') {
      const type =
        args.type === 'sugar' || args.type === 'heart_rate' ? args.type : ('bp' as const);
      const mealContext =
        args.mealContext === 'fasting' ||
        args.mealContext === 'post_meal' ||
        args.mealContext === 'random'
          ? args.mealContext
          : ('none' as const);
      const result = await addHealthRecord({
        elderId,
        elderName: snapshot.elderName,
        recordedBy: user.uid,
        recordedByName: user.name,
        workspace: snapshot.workspace,
        type,
        systolic: Number(args.systolic || 0),
        diastolic: Number(args.diastolic || 0),
        pulse: Number(args.pulse || 0),
        sugarMgDl: Number(args.sugarMgDl || 0),
        mealContext,
        notes: String(args.notes || ''),
      });
      return {
        id: call.id,
        name: call.name,
        actionLabel: `Recorded ${type.toUpperCase()}`,
        response: { ok: true, ...result },
      };
    }

    if (call.name === 'log_water_or_meal') {
      const category = args.category === 'meal' ? ('meal' as const) : ('water' as const);
      const waterMl = category === 'water' ? Number(args.waterMl || 250) : 0;
      const mealType =
        args.mealType === 'breakfast' ||
        args.mealType === 'lunch' ||
        args.mealType === 'dinner' ||
        args.mealType === 'snack'
          ? args.mealType
          : ('none' as const);
      const description =
        String(args.description || '').trim() ||
        (category === 'water' ? `Drank ${waterMl} ml water` : `Meal (${mealType})`);
      const logId = await addWellnessLog({
        elderId,
        recordedBy: user.uid,
        category,
        waterMl,
        mealType,
        description,
        completed: true,
      });
      return {
        id: call.id,
        name: call.name,
        actionLabel: category === 'water' ? `+${waterMl}ml water` : `Logged ${mealType}`,
        response: { ok: true, logId, category, waterMl, mealType, description },
      };
    }

    if (call.name === 'create_water_meal_reminder') {
      const description = String(args.description || 'Drink water').trim();
      const reminderTime = String(args.reminderTime || getLocalTimeLabel()).trim();
      const logId = await addWellnessLog({
        elderId,
        recordedBy: user.uid,
        category: 'reminder',
        waterMl: 0,
        mealType: 'none',
        description,
        reminderTime,
        completed: false,
      });
      await createCareNotification({
        elderId,
        createdBy: user.uid,
        title: 'Hydration / Meal Reminder',
        body: `${description} (${reminderTime})`,
        category: 'water',
        targetRole: 'all',
      });
      return {
        id: call.id,
        name: call.name,
        actionLabel: `Reminder: ${reminderTime}`,
        response: { ok: true, logId, description, reminderTime },
      };
    }

    if (call.name === 'create_appointment') {
      const doctorName = String(args.doctorName || 'Doctor').trim();
      const dateStr = String(args.dateStr || getLocalDateStr(1)).trim();
      const timeStr = String(args.timeStr || '10:00').trim();
      const apptId = await addAppointment({
        elderId,
        createdBy: user.uid,
        doctorName,
        specialty: String(args.specialty || 'General Consultation'),
        dateStr,
        timeStr,
        location: String(args.location || ''),
        notes: String(args.notes || ''),
      });
      return {
        id: call.id,
        name: call.name,
        actionLabel: `Appt: ${doctorName}`,
        response: { ok: true, appointmentId: apptId, doctorName, dateStr, timeStr },
      };
    }

    if (call.name === 'send_family_message') {
      const recipientLabel = String(args.recipientLabel || 'Family').trim();
      const text = String(args.text || '').trim();
      if (!text) {
        return {
          id: call.id,
          name: call.name,
          actionLabel: 'Empty message',
          response: { ok: false, error: 'Message text cannot be empty.' },
        };
      }
      const primaryPhone =
        snapshot.emergencyContacts.find((c) => c.isPrimary)?.phone ||
        snapshot.emergencyContacts[0]?.phone;
      const msgRes = await sendFamilyMessage({
        elderId,
        elderName: snapshot.elderName,
        senderUid: user.uid,
        senderName: user.name,
        senderRole: user.role,
        recipientLabel,
        text,
        channel: 'voice_command',
        recipientPhone: primaryPhone,
      });
      return {
        id: call.id,
        name: call.name,
        actionLabel: `Messaged ${recipientLabel}`,
        response: {
          ok: true,
          messageId: msgRes.id,
          recipientLabel,
          linkedFamilyCount: snapshot.linkedFamily.length,
          deliveredToFamilyDashboard: true,
          whatsappCloudDelivered: msgRes.whatsappDelivered,
        },
      };
    }

    if (call.name === 'trigger_emergency_sos') {
      const severity = args.severity === 'health_warning' ? ('health_warning' as const) : ('sos' as const);
      const message = String(args.message || 'Emergency assistance requested via voice assistant.');
      const primaryPhone =
        snapshot.emergencyContacts.find((c) => c.isPrimary)?.phone ||
        snapshot.emergencyContacts[0]?.phone;
      const sosRes = await triggerEmergencyAlert({
        elderId,
        elderName: snapshot.elderName,
        triggeredByUid: user.uid,
        triggeredByName: user.name,
        severity,
        message,
        recipientPhone: primaryPhone,
      });
      return {
        id: call.id,
        name: call.name,
        actionLabel: 'SOS Alert Sent',
        response: {
          ok: true,
          alertId: sosRes.id,
          severity,
          linkedFamilyCount: snapshot.linkedFamily.length,
          emergencyContactsCount: snapshot.emergencyContacts.length,
          whatsappCloudDelivered: sosRes.whatsappDelivered,
        },
      };
    }

    return {
      id: call.id,
      name: call.name,
      actionLabel: 'Unsupported tool',
      response: { ok: false, error: `Unknown tool: ${call.name}` },
    };
  } catch (err) {
    return {
      id: call.id,
      name: call.name,
      actionLabel: 'Action failed',
      response: {
        ok: false,
        error: err instanceof Error ? err.message : 'Database write failed.',
      },
    };
  }
}

// -----------------------------------------------------------------------------
// Multi-Agent Client Mutation Executor & Firestore Persistence
// -----------------------------------------------------------------------------
export interface ClientAgentMonitorData {
  agents: Array<
    AgentMetadataSummary & {
      runtimeStatus: string;
      currentObjective: string;
    }
  >;
  activeTasks: Array<{
    taskId: string;
    elderId: string;
    objective: string;
    triggerSource: AgentTriggerSource;
    status: string;
    currentStep: AgentPipelineStage;
    primaryAgent: AgentId;
    involvedAgents: AgentId[];
    toolTraces: AgentToolTraceItem[];
    handoffs: AgentOrchestrationResponse['handoffs'];
    pendingApprovals: PendingApprovalRequest[];
    resultSummary: string;
    errorMessage: string;
    createdAtMs: number;
    updatedAtMs: number;
  }>;
  recentTasks: ClientAgentMonitorData['activeTasks'];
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
  schedulerStats: {
    running: boolean;
    lastTickMs: number;
    monitoredWorkspaces: number;
    eventsTriggeredCount: number;
  };
}

export async function executeAgentClientMutation(params: {
  mutation: PendingClientMutation;
  elderId: string;
  user: UserProfile;
  snapshot: CareSnapshot;
}): Promise<{ id: string; name: string; response: Record<string, unknown>; actionLabel: string }> {
  const { mutation, elderId, user, snapshot } = params;
  const args = mutation.args || {};

  try {
    switch (mutation.toolName) {
      case 'sendMedicineReminder':
      case 'sendAppointmentReminder':
      case 'notifyCaregiver':
      case 'sendCaregiverNotification': {
        const rawCat = String(args.category || 'family');
        const category = (
          ['medicine', 'water', 'meal', 'appointment', 'health', 'sos', 'family'].includes(rawCat)
            ? rawCat
            : 'family'
        ) as 'medicine' | 'water' | 'meal' | 'appointment' | 'health' | 'sos' | 'family';
        const rawTarget = String(args.targetRole || 'all');
        const targetRole = (
          rawTarget === 'elder' || rawTarget === 'family' ? rawTarget : 'all'
        ) as 'all' | 'elder' | 'family';

        const notifId = await createCareNotification({
          elderId,
          createdBy: user.uid,
          title: String(args.title || mutation.actionLabel || 'Care Update').slice(0, 140),
          body: String(args.body || mutation.actionLabel || 'Please check MEDORA AI.').slice(0, 400),
          category,
          targetRole,
        });
        return {
          id: mutation.id,
          name: mutation.toolName,
          actionLabel: mutation.actionLabel,
          response: { ok: true, notificationId: notifId },
        };
      }

      case 'recordMedicineStatus': {
        const med =
          snapshot.medicines.find((m) => m.id === String(args.medicineId || '')) ||
          findMatchingMedicine(snapshot.medicines, String(args.medicineName || 'next'));
        if (!med) {
          return {
            id: mutation.id,
            name: mutation.toolName,
            actionLabel: 'Medicine not found',
            response: { ok: false, error: 'Medicine not found.' },
          };
        }
        const status =
          args.status === 'missed' || args.status === 'skipped' ? args.status : ('taken' as const);
        const scheduledTime = String(args.scheduledTime || med.scheduleTimes[0] || getLocalTimeLabel());
        const logId = await recordMedicineIntake({
          elderId,
          recordedBy: user.uid,
          medicineId: med.id,
          medicineName: med.name,
          scheduledTime,
          status,
        });
        return {
          id: mutation.id,
          name: mutation.toolName,
          actionLabel: mutation.actionLabel,
          response: { ok: true, logId, medicineName: med.name, scheduledTime, status },
        };
      }

      case 'saveHealthReading': {
        const type =
          args.type === 'sugar' || args.type === 'heart_rate' ? args.type : ('bp' as const);
        const mealContext =
          args.mealContext === 'fasting' ||
          args.mealContext === 'post_meal' ||
          args.mealContext === 'random'
            ? args.mealContext
            : ('none' as const);
        const result = await addHealthRecord({
          elderId,
          elderName: snapshot.elderName,
          recordedBy: user.uid,
          recordedByName: user.name,
          workspace: snapshot.workspace,
          type,
          systolic: Number(args.systolic || 0),
          diastolic: Number(args.diastolic || 0),
          pulse: Number(args.pulse || 0),
          sugarMgDl: Number(args.sugarMgDl || 0),
          mealContext,
          notes: String(args.notes || ''),
        });
        return {
          id: mutation.id,
          name: mutation.toolName,
          actionLabel: mutation.actionLabel,
          response: { ok: true, ...result },
        };
      }

      case 'createAppointment': {
        const doctorName = String(args.doctorName || 'Doctor').trim();
        const dateStr = String(args.dateStr || getLocalDateStr(1)).trim();
        const timeStr = String(args.timeStr || '10:00').trim();
        const appointmentId = await addAppointment({
          elderId,
          createdBy: user.uid,
          doctorName,
          specialty: String(args.specialty || 'General Consultation'),
          dateStr,
          timeStr,
          location: String(args.location || ''),
          notes: String(args.notes || ''),
        });
        return {
          id: mutation.id,
          name: mutation.toolName,
          actionLabel: mutation.actionLabel,
          response: { ok: true, appointmentId, doctorName, dateStr, timeStr },
        };
      }

      case 'updateAppointment': {
        const appointmentId = String(args.appointmentId || '');
        const status =
          args.status === 'completed' || args.status === 'cancelled'
            ? args.status
            : ('upcoming' as const);
        await updateAppointmentStatus(elderId, appointmentId, status);
        return {
          id: mutation.id,
          name: mutation.toolName,
          actionLabel: mutation.actionLabel,
          response: { ok: true, appointmentId, status },
        };
      }

      case 'triggerSOS': {
        const severity =
          args.severity === 'health_warning' ? ('health_warning' as const) : ('sos' as const);
        const message = String(args.message || 'Emergency assistance requested.');
        const res = await triggerEmergencyAlert({
          elderId,
          elderName: snapshot.elderName,
          triggeredByUid: user.uid,
          triggeredByName: user.name,
          severity,
          message,
          recipientPhone: typeof args.recipientPhone === 'string' ? args.recipientPhone : undefined,
          recipientName: typeof args.recipientName === 'string' ? args.recipientName : undefined,
        });
        return {
          id: mutation.id,
          name: mutation.toolName,
          actionLabel: mutation.actionLabel,
          response: { ok: true, alertId: res.id, whatsappDelivered: res.whatsappDelivered },
        };
      }

      case 'updateCaregiverTask': {
        const taskId = String(args.taskId || '');
        const status =
          args.status === 'in_progress' || args.status === 'completed'
            ? args.status
            : ('pending' as const);
        if (taskId) {
          await updateCaregiverTaskStatus({
            elderId,
            careTaskId: taskId,
            status,
            description: typeof args.description === 'string' ? args.description : undefined,
          });
        }
        return {
          id: mutation.id,
          name: mutation.toolName,
          actionLabel: mutation.actionLabel,
          response: { ok: true, taskId, status },
        };
      }

      case 'logWaterOrMeal': {
        const category = args.category === 'meal' ? ('meal' as const) : ('water' as const);
        const waterMl = category === 'water' ? Number(args.waterMl || 250) : 0;
        const mealType =
          args.mealType === 'breakfast' ||
          args.mealType === 'lunch' ||
          args.mealType === 'dinner' ||
          args.mealType === 'snack'
            ? args.mealType
            : ('none' as const);
        const description = String(args.description || 'Wellness entry');
        const logId = await addWellnessLog({
          elderId,
          recordedBy: user.uid,
          category,
          waterMl,
          mealType,
          description,
          completed: true,
        });
        return {
          id: mutation.id,
          name: mutation.toolName,
          actionLabel: mutation.actionLabel,
          response: { ok: true, logId, category, waterMl, description },
        };
      }

      case 'sendFamilyMessage': {
        const recipientLabel = String(args.recipientLabel || 'Family');
        const text = String(args.text || '').trim();
        if (!text) {
          return {
            id: mutation.id,
            name: mutation.toolName,
            actionLabel: 'Empty message',
            response: { ok: false, error: 'Message text is empty.' },
          };
        }
        const msgRes = await sendFamilyMessage({
          elderId,
          elderName: snapshot.elderName,
          senderUid: user.uid,
          senderName: user.name,
          senderRole: user.role,
          recipientLabel,
          text,
          channel: 'voice_command',
          recipientPhone: typeof args.recipientPhone === 'string' ? args.recipientPhone : undefined,
        });
        return {
          id: mutation.id,
          name: mutation.toolName,
          actionLabel: mutation.actionLabel,
          response: { ok: true, messageId: msgRes.id, whatsappDelivered: msgRes.whatsappDelivered },
        };
      }

      default:
        return {
          id: mutation.id,
          name: mutation.toolName,
          actionLabel: mutation.actionLabel,
          response: { ok: false, error: `Unsupported mutation tool: ${mutation.toolName}` },
        };
    }
  } catch (err) {
    return {
      id: mutation.id,
      name: mutation.toolName,
      actionLabel: `${mutation.actionLabel} failed`,
      response: {
        ok: false,
        error: err instanceof Error ? err.message : 'Client Firestore commit failed.',
      },
    };
  }
}

export async function updateCaregiverTaskStatus(params: {
  elderId: string;
  careTaskId: string;
  status: CaregiverTaskDoc['status'];
  description?: string;
}): Promise<void> {
  const path = `elders/${params.elderId}/caregiverTasks/${params.careTaskId}`;
  try {
    const payload: Record<string, unknown> = {
      status: params.status,
      updatedAt: serverTimestamp(),
    };
    if (params.description !== undefined && params.description.trim()) {
      payload.description = params.description.trim().slice(0, 400);
    }
    await updateDoc(doc(db, 'elders', params.elderId, 'caregiverTasks', params.careTaskId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function resolveAgentApprovalDoc(params: {
  elderId: string;
  approvalId: string;
  status: 'approved' | 'rejected' | 'executed';
  decidedBy: string;
  executionNote: string;
}): Promise<void> {
  const path = `elders/${params.elderId}/agentApprovals/${params.approvalId}`;
  try {
    const ref = doc(db, 'elders', params.elderId, 'agentApprovals', params.approvalId);
    const snap = await getDoc(ref);
    if (!snap.exists()) return;
    const existingStatus = snap.data()?.status;
    if (existingStatus === 'rejected' || existingStatus === 'executed') return;
    await updateDoc(ref, {
      status: params.status,
      decidedBy: params.decidedBy.slice(0, 128),
      executionNote: params.executionNote.slice(0, 400),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function persistOrchestrationArtifacts(params: {
  elderId: string;
  actorUid: string;
  response: AgentOrchestrationResponse;
  existingCaregiverTasks?: CaregiverTaskDoc[];
}): Promise<void> {
  const { elderId, actorUid, response, existingCaregiverTasks = [] } = params;

  try {
    // 1. Save AgentTask document (rules forbid updating completed/failed tasks)
    const taskRef = doc(db, 'elders', elderId, 'agentTasks', response.taskId);
    const taskSnap = await getDoc(taskRef);
    const mappedStatus =
      response.status === 'awaiting_approval'
        ? 'awaiting_approval'
        : response.status === 'failed'
          ? 'failed'
          : 'completed';
    const toolCallSummaries = response.toolTraces
      .slice(0, 20)
      .map((t) => `${t.agentId}.${t.toolName}: ${t.summary}`.slice(0, 300));
    const handoffSummaries = response.handoffs
      .slice(0, 10)
      .map((h) => `${h.fromAgent} -> ${h.toAgent}: ${h.reason}`.slice(0, 300));
    const involvedAgents =
      response.involvedAgents.length > 0
        ? response.involvedAgents.slice(0, 8)
        : [response.primaryAgent || 'orchestrator'];

    if (!taskSnap.exists()) {
      await setDoc(taskRef, {
        elderId,
        objective: (response.objective || 'Agent task').slice(0, 300),
        triggerSource: response.triggerSource,
        status: mappedStatus,
        currentStep: (response.currentStep || 'final_response').slice(0, 120),
        primaryAgent: (response.primaryAgent || 'orchestrator').slice(0, 60),
        involvedAgents,
        toolCallSummaries,
        handoffSummaries,
        resultSummary: (response.replyText || '').slice(0, 1000),
        errorMessage: (response.errorMessage || '').slice(0, 400),
        dedupeKey: (response.dedupeKey || response.taskId).slice(0, 120),
        createdBy: actorUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      const existingStatus = taskSnap.data()?.status;
      if (existingStatus !== 'completed' && existingStatus !== 'failed') {
        await updateDoc(taskRef, {
          status: mappedStatus,
          currentStep: (response.currentStep || 'final_response').slice(0, 120),
          involvedAgents,
          toolCallSummaries,
          handoffSummaries,
          resultSummary: (response.replyText || '').slice(0, 1000),
          errorMessage: (response.errorMessage || '').slice(0, 400),
          updatedAt: serverTimestamp(),
        });
      }
    }

    // 2. Persist Pending Agent Approvals
    for (const req of response.pendingApprovals) {
      const appRef = doc(db, 'elders', elderId, 'agentApprovals', req.approvalId);
      const appSnap = await getDoc(appRef);
      if (!appSnap.exists()) {
        await setDoc(appRef, {
          elderId,
          taskId: response.taskId,
          agentId: req.agentId.slice(0, 60),
          toolName: req.toolName.slice(0, 80),
          actionTitle: req.actionTitle.slice(0, 120),
          actionSummary: req.actionSummary.slice(0, 400),
          targetLabel: (req.targetLabel || '').slice(0, 120),
          scheduledDate: (req.scheduledDate || '').slice(0, 20),
          scheduledTime: (req.scheduledTime || '').slice(0, 20),
          riskLevel: req.riskLevel,
          status: 'pending',
          decidedBy: '',
          executionNote: '',
          createdBy: actorUid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }

    // 3. Persist Deduplicated Caregiver Tasks
    for (const ct of response.caregiverTasksToCreate) {
      const duplicateExists = existingCaregiverTasks.some(
        (existing) => existing.dedupeKey === ct.dedupeKey && existing.status !== 'completed',
      );
      if (duplicateExists) continue;
      await addDoc(collection(db, 'elders', elderId, 'caregiverTasks'), {
        elderId,
        title: ct.title.slice(0, 140),
        description: ct.description.slice(0, 400),
        priority: ct.priority,
        category: ct.category,
        status: 'pending',
        sourceAgent: ct.sourceAgent.slice(0, 60),
        assignedTo: (ct.assignedTo || 'Caregiver').slice(0, 100),
        dedupeKey: ct.dedupeKey.slice(0, 120),
        createdBy: actorUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    // 4. Persist Immutable Audit Logs (bounded per response)
    for (const entry of response.auditEntries.slice(0, 10)) {
      await addDoc(collection(db, 'elders', elderId, 'auditLogs'), {
        elderId,
        taskId: response.taskId.slice(0, 128),
        agentId: entry.agentId.slice(0, 60),
        actionType: entry.actionType,
        toolName: (entry.toolName || '').slice(0, 80),
        outcome: entry.outcome,
        details: (entry.details || 'Action recorded.').slice(0, 500),
        actorUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    console.warn('Non-blocking agent artifact sync notice:', err);
  }
}

export async function orchestrateAndCommitTurn(params: {
  message: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  snapshot: CareSnapshot;
  user: UserProfile;
  elderId: string;
  triggerSource?: AgentTriggerSource;
}): Promise<AgentOrchestrationResponse> {
  const res = await postApiJson<AgentOrchestrationResponse>('/api/agents/orchestrate', {
    message: params.message,
    history: params.history,
    snapshot: { ...params.snapshot, elderId: params.elderId, userRole: params.user.role },
    preferredLanguage: params.user.language,
    triggerSource: params.triggerSource || 'user_request',
  });

  if (res.status === 'requires_client_commit' && res.pendingMutations.length > 0) {
    const toolResults = [];
    for (const mut of res.pendingMutations) {
      const outcome = await executeAgentClientMutation({
        mutation: mut,
        elderId: params.elderId,
        user: params.user,
        snapshot: params.snapshot,
      });
      toolResults.push({
        id: outcome.id,
        name: outcome.name,
        response: outcome.response,
      });
    }

    const finalRes = res.sessionTurnId
      ? await postApiJson<AgentOrchestrationResponse>('/api/agents/tool-result', {
          sessionTurnId: res.sessionTurnId,
          toolResults,
        })
      : res;

    await persistOrchestrationArtifacts({
      elderId: params.elderId,
      actorUid: params.user.uid,
      response: finalRes,
      existingCaregiverTasks: params.snapshot.caregiverTasks,
    });
    return finalRes;
  }

  await persistOrchestrationArtifacts({
    elderId: params.elderId,
    actorUid: params.user.uid,
    response: res,
    existingCaregiverTasks: params.snapshot.caregiverTasks,
  });
  return res;
}

export async function decideAgentApproval(params: {
  approvalId: string;
  decision: 'approved' | 'rejected';
  snapshot: CareSnapshot;
  user: UserProfile;
  elderId: string;
}): Promise<AgentOrchestrationResponse> {
  const res = await postApiJson<AgentOrchestrationResponse>('/api/agents/approve', {
    approvalId: params.approvalId,
    decision: params.decision,
    snapshot: { ...params.snapshot, elderId: params.elderId, userRole: params.user.role },
  });

  if (params.decision === 'approved' && res.pendingMutations.length > 0) {
    for (const mut of res.pendingMutations) {
      await executeAgentClientMutation({
        mutation: mut,
        elderId: params.elderId,
        user: params.user,
        snapshot: params.snapshot,
      });
    }
  }

  await resolveAgentApprovalDoc({
    elderId: params.elderId,
    approvalId: params.approvalId,
    status: params.decision === 'rejected' ? 'rejected' : 'executed',
    decidedBy: params.user.name,
    executionNote: res.replyText,
  });

  await persistOrchestrationArtifacts({
    elderId: params.elderId,
    actorUid: params.user.uid,
    response: res,
    existingCaregiverTasks: params.snapshot.caregiverTasks,
  });

  return res;
}

export async function dispatchAgentEvent(params: {
  eventType:
    | 'scheduled_medicine_reminder'
    | 'missed_medicine_confirmation'
    | 'health_reading_submitted'
    | 'appointment_created'
    | 'upcoming_appointment'
    | 'sos_activated'
    | 'caregiver_update';
  snapshot: CareSnapshot;
  user: UserProfile;
  elderId: string;
  payload?: Record<string, unknown>;
  commitMutations?: boolean;
}): Promise<AgentOrchestrationResponse | null> {
  const data = await postApiJson<{ deduplicated: boolean; result: AgentOrchestrationResponse | null }>(
    '/api/agents/events',
    {
      eventType: params.eventType,
      snapshot: { ...params.snapshot, elderId: params.elderId, userRole: params.user.role },
      payload: params.payload,
    },
  );

  if (!data.result) return null;

  if (params.commitMutations !== false && data.result.pendingMutations.length > 0) {
    for (const mut of data.result.pendingMutations) {
      await executeAgentClientMutation({
        mutation: mut,
        elderId: params.elderId,
        user: params.user,
        snapshot: params.snapshot,
      });
    }
  }

  await persistOrchestrationArtifacts({
    elderId: params.elderId,
    actorUid: params.user.uid,
    response: data.result,
    existingCaregiverTasks: params.snapshot.caregiverTasks,
  });

  return data.result;
}

export async function syncWorkspaceToScheduler(params: {
  snapshot: CareSnapshot;
  user: UserProfile;
  elderId: string;
}): Promise<{
  ok: boolean;
  bufferedEvents: Array<{
    eventId: string;
    elderId: string;
    triggerSource: AgentTriggerSource;
    response: AgentOrchestrationResponse;
  }>;
}> {
  return postApiJson('/api/agents/sync-workspace', {
    snapshot: { ...params.snapshot, elderId: params.elderId, userRole: params.user.role },
  });
}

export async function ackBackgroundEvents(elderId: string, eventIds: string[]): Promise<void> {
  if (eventIds.length === 0) return;
  await postApiJson('/api/agents/ack-events', { elderId, eventIds });
}

export async function fetchAgentMonitor(elderId: string): Promise<ClientAgentMonitorData> {
  return getApiJson<ClientAgentMonitorData>(
    `/api/agents/monitor?elderId=${encodeURIComponent(elderId)}`,
  );
}

