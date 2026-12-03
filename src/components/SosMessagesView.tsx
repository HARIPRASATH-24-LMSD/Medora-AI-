import React, { useEffect, useMemo, useState } from 'react';
import {
  MessageCircle,
  MessageSquare,
  Phone,
  PhoneCall,
  Plus,
  Send,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import {
  addEmergencyContact,
  deleteEmergencyContact,
  dispatchAgentEvent,
  relayExternalAlert,
  sendFamilyMessage,
  triggerEmergencyAlert,
  updateEmergencyAlertStatus,
} from '../lib/careStore';
import { getTranslations } from '../lib/i18n';
import { buildWhatsAppUrl, normalizeWhatsAppDigits, sanitizeTelHref } from '../lib/phoneUtils';
import type {
  CareSnapshot,
  ElderWorkspace,
  EmergencyAlertDoc,
  EmergencyContactDoc,
  FamilyMessageDoc,
  UserProfile,
} from '../types/medora';

interface SosMessagesViewProps {
  user: UserProfile;
  elderId: string;
  workspace: ElderWorkspace | null;
  emergencyContacts: EmergencyContactDoc[];
  emergencyAlerts: EmergencyAlertDoc[];
  messages: FamilyMessageDoc[];
  snapshot: CareSnapshot;
}

export const SosMessagesView: React.FC<SosMessagesViewProps> = ({
  user,
  elderId,
  workspace,
  emergencyContacts,
  emergencyAlerts,
  messages,
  snapshot,
}) => {
  const t = getTranslations(user.language);
  const isTa = user.language === 'ta';
  const elderName = workspace?.elderName || user.name;

  // Non-108 contacts for WhatsApp & primary family calling
  const personalContacts = useMemo(
    () => emergencyContacts.filter((c) => c.phone.replace(/\D/g, '') !== '108'),
    [emergencyContacts],
  );
  const primaryContact = useMemo(
    () => personalContacts.find((c) => c.isPrimary) || personalContacts[0] || null,
    [personalContacts],
  );

  const [confirmSos, setConfirmSos] = useState(false);
  const [sosReason, setSosReason] = useState('');
  const [sosBusy, setSosBusy] = useState(false);
  const [sosFeedback, setSosFeedback] = useState<{
    message: string;
    waUrl: string;
    whatsappCloudDelivered: boolean;
    agentVerificationNote?: string;
  } | null>(null);

  const [selectedContactId, setSelectedContactId] = useState<string>('');
  const [recipientLabel, setRecipientLabel] = useState('Family');
  const [targetPhone, setTargetPhone] = useState('');
  const [messageText, setMessageText] = useState('');
  const [msgFeedback, setMsgFeedback] = useState('');

  const [contactName, setContactName] = useState('');
  const [contactRel, setContactRel] = useState('');
  const [contactPhone, setContactPhone] = useState('');

  // Auto-select primary personal contact when contacts load if user hasn't picked one yet
  useEffect(() => {
    if (!selectedContactId && !targetPhone && primaryContact) {
      setSelectedContactId(primaryContact.id);
      setRecipientLabel(primaryContact.name);
      setTargetPhone(primaryContact.phone);
    }
  }, [primaryContact, selectedContactId, targetPhone]);

  function handleSelectRecipientContact(contactId: string) {
    setSelectedContactId(contactId);
    if (contactId === 'default_108') {
      setRecipientLabel(isTa ? '108 அவசர ஆம்புலன்ஸ்' : '108 Ambulance');
      setTargetPhone('108');
      return;
    }
    const found = emergencyContacts.find((c) => c.id === contactId);
    if (found) {
      setRecipientLabel(found.name);
      setTargetPhone(found.phone);
    }
  }

  function resolvePhoneForMessage(m: FamilyMessageDoc): string {
    const labelLower = m.recipientLabel.trim().toLowerCase();
    const matched = emergencyContacts.find(
      (c) =>
        c.name.trim().toLowerCase() === labelLower ||
        c.relationship.trim().toLowerCase() === labelLower,
    );
    return matched?.phone || targetPhone || primaryContact?.phone || '';
  }

  async function handleTriggerSos() {
    setSosBusy(true);
    try {
      const alertMessage =
        sosReason.trim() ||
        (isTa ? 'அவசர உதவி தேவை (SOS பொத்தான் அழுத்தப்பட்டது)' : 'Emergency SOS triggered by user');
      const result = await triggerEmergencyAlert({
        elderId,
        elderName,
        triggeredByUid: user.uid,
        triggeredByName: user.name,
        severity: 'sos',
        message: alertMessage,
        recipientPhone: primaryContact?.phone,
        recipientName: primaryContact?.name,
      });

      const waUrl = buildWhatsAppUrl({
        phone: primaryContact?.phone || targetPhone,
        elderName,
        senderName: user.name,
        message: alertMessage,
        isSos: true,
        isTa,
      });

      let agentVerificationNote = '';
      try {
        const agentRes = await dispatchAgentEvent({
          eventType: 'sos_activated',
          snapshot,
          user,
          elderId,
          payload: {
            severity: 'sos',
            message: alertMessage,
            skipClientTriggerMutation: true,
          },
        });
        if (agentRes) {
          agentVerificationNote = agentRes.replyText;
        }
      } catch {
        // Non-blocking: in-app SOS alert & manual 108/WhatsApp already succeeded
      }

      setSosFeedback({
        message: alertMessage,
        waUrl,
        whatsappCloudDelivered: result.whatsappDelivered,
        agentVerificationNote,
      });
      setConfirmSos(false);
      setSosReason('');
    } finally {
      setSosBusy(false);
    }
  }

  async function handleSendMessage(e: React.FormEvent) {
    e.preventDefault();
    if (!messageText.trim()) return;
    const textToSend = messageText.trim();
    const res = await sendFamilyMessage({
      elderId,
      elderName,
      senderUid: user.uid,
      senderName: user.name,
      senderRole: user.role,
      recipientLabel: recipientLabel.trim() || 'Family',
      text: textToSend,
      channel: 'in_app',
      recipientPhone: targetPhone.trim() || primaryContact?.phone,
    });
    setMessageText('');
    setMsgFeedback(
      res.whatsappDelivered
        ? isTa
          ? 'செய்தி செயலியிலும் WhatsApp Cloud API வழியாகவும் அனுப்பப்பட்டது.'
          : 'Message saved and delivered via WhatsApp Cloud API.'
        : isTa
          ? 'செய்தி குடும்ப டாஷ்போர்டில் சேமிக்கப்பட்டது.'
          : 'Message saved to family dashboard.',
    );
    setTimeout(() => setMsgFeedback(''), 4000);
  }

  function handleSendComposerToWhatsApp() {
    const textToSend =
      messageText.trim() ||
      (isTa
        ? `${elderName} அவர்களுக்கு அவசர SOS உதவி தேவை!`
        : `Emergency SOS from ${elderName} — please check in immediately.`);

    // Log SOS/message in cloud & trigger optional WhatsApp Cloud API in background
    void sendFamilyMessage({
      elderId,
      elderName,
      senderUid: user.uid,
      senderName: user.name,
      senderRole: user.role,
      recipientLabel: recipientLabel.trim() || 'Family',
      text: textToSend,
      channel: 'in_app',
      recipientPhone: targetPhone.trim() || primaryContact?.phone,
    });
    if (messageText.trim()) {
      setMessageText('');
    }
  }

  function handleMessageRowWhatsAppRelay(m: FamilyMessageDoc, phone: string) {
    void relayExternalAlert({
      elderId,
      elderName,
      severity: 'sos',
      message: m.text,
      senderName: user.name,
      recipientPhone: phone,
      recipientName: m.recipientLabel,
    });
  }

  async function handleAddContact(e: React.FormEvent) {
    e.preventDefault();
    if (!contactName.trim() || !contactPhone.trim()) return;
    await addEmergencyContact({
      elderId,
      createdBy: user.uid,
      name: contactName,
      relationship: contactRel || 'Family',
      phone: contactPhone,
      isPrimary: personalContacts.length === 0,
    });
    setContactName('');
    setContactRel('');
    setContactPhone('');
  }

  const activeCallHref = sanitizeTelHref(targetPhone);
  const activeWaDigits = normalizeWhatsAppDigits(targetPhone || primaryContact?.phone || '');
  const composerWaUrl = buildWhatsAppUrl({
    phone: targetPhone || primaryContact?.phone,
    elderName,
    senderName: user.name,
    message:
      messageText.trim() ||
      (isTa
        ? `${elderName} அவர்களுக்கு அவசர SOS உதவி தேவை!`
        : `Emergency SOS from ${elderName} — please respond immediately.`),
    isSos: true,
    isTa,
  });

  const primaryCallHref = primaryContact ? sanitizeTelHref(primaryContact.phone) : '';
  const quickSosWaUrl = buildWhatsAppUrl({
    phone: primaryContact?.phone || targetPhone,
    elderName,
    senderName: user.name,
    message:
      sosReason.trim() ||
      (isTa
        ? `${elderName} அவர்களுக்கு அவசர SOS உதவி தேவை!`
        : `Emergency SOS alert for ${elderName}! Please contact immediately.`),
    isSos: true,
    isTa,
  });

  return (
    <div className="space-y-6">
      {/* SOS Emergency Panel */}
      <div className="rounded-2xl border border-red-200/90 dark:border-red-900/60 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-xl font-display font-semibold text-red-700 dark:text-red-400 flex items-center gap-2">
              <ShieldAlert className="w-6 h-6 shrink-0" />
              <span>{t.sosTitle}</span>
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              {isTa
                ? '108 அவசர அழைப்பு, குடும்பத் தொடர்புக்கு அழைப்பு, மற்றும் WhatsApp & கிளவுட் SOS எச்சரிக்கை.'
                : 'Call 108 ambulance, call your primary caregiver, or send an instant SOS via cloud & WhatsApp.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <a
              href="tel:108"
              className="min-h-[48px] px-4 rounded-xl bg-red-50 dark:bg-red-950/60 border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 font-bold text-sm inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 hover:bg-red-100 dark:hover:bg-red-900/50 transition-colors"
            >
              <PhoneCall className="w-4 h-4" />
              <span>{isTa ? '108 அழைப்பு' : 'Call 108'}</span>
            </a>

            {primaryCallHref && primaryContact && (
              <a
                href={primaryCallHref}
                className="min-h-[48px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#0f191d] font-semibold text-sm inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors"
              >
                <Phone className="w-4 h-4 text-[#0f6b73] dark:text-teal-300" />
                <span>
                  {isTa ? `அழை: ${primaryContact.name}` : `Call ${primaryContact.name}`}
                </span>
              </a>
            )}

            <a
              href={quickSosWaUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[48px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold text-sm inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-colors"
            >
              <MessageCircle className="w-4 h-4" />
              <span>{isTa ? 'WhatsApp SOS' : 'WhatsApp SOS'}</span>
            </a>

            {!confirmSos && (
              <button
                type="button"
                onClick={() => setConfirmSos(true)}
                className="min-h-[48px] px-5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold text-sm whitespace-nowrap shrink-0 transition-colors"
              >
                {t.triggerSos}
              </button>
            )}
          </div>
        </div>

        {confirmSos && (
          <div className="pt-2 flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={sosReason}
              onChange={(e) => setSosReason(e.target.value)}
              placeholder={isTa ? 'காரணம் (விருப்பம்)' : 'Optional note (e.g. feeling dizzy)'}
              className="flex-1 min-h-[46px] px-3.5 rounded-xl border border-red-300 dark:border-red-800 bg-[#faf8f4] dark:bg-[#0f191d] text-sm"
            />
            <button
              type="button"
              disabled={sosBusy}
              onClick={() => void handleTriggerSos()}
              className="min-h-[46px] px-5 rounded-xl bg-red-600 text-white font-bold text-sm whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              {sosBusy
                ? isTa
                  ? 'அனுப்புகிறது...'
                  : 'Sending...'
                : isTa
                  ? 'உறுதிப்படுத்து SOS'
                  : 'Confirm SOS'}
            </button>
            <button
              type="button"
              onClick={() => setConfirmSos(false)}
              className="min-h-[46px] px-4 rounded-xl border border-slate-300 dark:border-slate-700 text-sm whitespace-nowrap shrink-0"
            >
              {isTa ? 'ரத்து' : 'Cancel'}
            </button>
          </div>
        )}

        {sosFeedback && (
          <div className="p-4 rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50/90 dark:bg-emerald-950/40 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-sm text-emerald-900 dark:text-emerald-200">
              <div className="font-semibold">
                {sosFeedback.whatsappCloudDelivered
                  ? isTa
                    ? 'SOS எச்சரிக்கை குடும்பத்திற்கும் WhatsApp Cloud API-க்கும் அனுப்பப்பட்டது.'
                    : 'SOS alert sent to family dashboard and WhatsApp Cloud API.'
                  : isTa
                    ? 'SOS எச்சரிக்கை குடும்ப டாஷ்போர்டில் பதிவு செய்யப்பட்டது. WhatsApp-ல் நேரடியாக அனுப்ப கீழே தட்டவும்.'
                    : 'SOS alert sent to family dashboard. Tap below to send directly in WhatsApp.'}
              </div>
              <div className="text-xs opacity-80 mt-0.5">{sosFeedback.message}</div>
              {sosFeedback.agentVerificationNote && (
                <div className="text-xs font-mono-num mt-1 opacity-90">
                  Agent D Verification: {sosFeedback.agentVerificationNote}
                </div>
              )}
            </div>
            <a
              href={sosFeedback.waUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-[44px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
            >
              <MessageCircle className="w-4 h-4" />
              <span>{isTa ? 'WhatsApp-ல் அனுப்பு' : 'Open WhatsApp SOS'}</span>
            </a>
          </div>
        )}

        {/* Recent Alert Log */}
        {emergencyAlerts.length > 0 && (
          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
            <h3 className="text-sm font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {isTa ? 'அவசர எச்சரிக்கை பதிவுகள்' : 'Alert History'}
            </h3>
            {emergencyAlerts.slice(0, 6).map((alert) => (
              <div
                key={alert.id}
                className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm"
              >
                <div>
                  <span className="font-semibold uppercase text-red-600 dark:text-red-400 mr-2">
                    [{alert.severity}]
                  </span>
                  <span>{alert.message}</span>
                  <span className="text-xs text-slate-500 ml-2">
                    ({alert.status}
                    {alert.acknowledgedBy ? ` · by ${alert.acknowledgedBy}` : ''})
                  </span>
                </div>

                {alert.status !== 'resolved' && (
                  <div className="flex gap-2">
                    {alert.status === 'active' && (
                      <button
                        type="button"
                        onClick={() =>
                          void updateEmergencyAlertStatus({
                            elderId,
                            alertId: alert.id,
                            status: 'acknowledged',
                            acknowledgedBy: user.name,
                          })
                        }
                        className="px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                      >
                        {isTa ? 'ஏற்றேன்' : 'Acknowledge'}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        void updateEmergencyAlertStatus({
                          elderId,
                          alertId: alert.id,
                          status: 'resolved',
                          acknowledgedBy: user.name,
                        })
                      }
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                    >
                      {isTa ? 'தீர்வு' : 'Resolve'}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Two-way Family Messages (with Call & WhatsApp SOS) & Emergency Contacts (with 108 Default Top) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-6 space-y-4">
          <h3 className="text-lg font-display font-semibold flex items-center gap-2">
            <MessageSquare className="w-5 h-5 text-[#0f6b73]" />
            <span>{t.sendFamilyMsg}</span>
          </h3>

          <form onSubmit={(e) => void handleSendMessage(e)} className="space-y-3">
            {/* Recipient Picker + Phone Number + Direct Call Button */}
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
              <select
                value={selectedContactId}
                onChange={(e) => handleSelectRecipientContact(e.target.value)}
                aria-label={isTa ? 'தொடர்பு தேர்வு' : 'Select recipient contact'}
                className="sm:col-span-4 min-h-[46px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] text-sm"
              >
                <option value="">
                  {isTa ? 'தனிப்பயன் / குடும்பம்' : 'Custom / Family'}
                </option>
                <option value="default_108">
                  108 · {isTa ? 'அவசர ஆம்புலன்ஸ்' : 'Emergency Ambulance'}
                </option>
                {personalContacts.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.phone})
                  </option>
                ))}
              </select>

              <input
                type="text"
                value={recipientLabel}
                onChange={(e) => setRecipientLabel(e.target.value)}
                placeholder={isTa ? 'பெறுநர் பெயர்' : 'Recipient name'}
                className="sm:col-span-3 min-h-[46px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] text-sm"
              />

              <input
                type="tel"
                value={targetPhone}
                onChange={(e) => {
                  setTargetPhone(e.target.value);
                  setSelectedContactId('');
                }}
                placeholder="+91 98765 43210"
                className="sm:col-span-3 min-h-[46px] px-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] text-sm font-mono-num"
              />

              {activeCallHref ? (
                <a
                  href={activeCallHref}
                  className="sm:col-span-2 min-h-[46px] px-3 rounded-xl border border-[#0f6b73] text-[#0f6b73] dark:text-teal-300 font-semibold text-sm inline-flex items-center justify-center gap-1.5 whitespace-nowrap hover:bg-[#0f6b73]/10 transition-colors"
                >
                  <Phone className="w-4 h-4 shrink-0" />
                  <span>{isTa ? 'அழை' : 'Call'}</span>
                </a>
              ) : (
                <span className="sm:col-span-2 min-h-[46px] px-3 rounded-xl border border-slate-200 dark:border-slate-800 text-slate-400 text-xs inline-flex items-center justify-center">
                  {isTa ? 'எண் இல்லை' : 'No phone'}
                </span>
              )}
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                required
                value={messageText}
                onChange={(e) => setMessageText(e.target.value)}
                placeholder={
                  isTa
                    ? 'குடும்பத்திற்கு செய்தி அல்லது SOS தகவல் எழுதவும்...'
                    : 'Write a message or SOS note...'
                }
                className="flex-1 min-h-[46px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d]"
              />
              <button
                type="submit"
                className="min-h-[46px] px-4 rounded-xl bg-[#0f6b73] hover:bg-[#0c565d] text-white font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-colors"
              >
                <Send className="w-4 h-4" />
                <span>{t.send}</span>
              </button>
              <a
                href={composerWaUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={handleSendComposerToWhatsApp}
                title={
                  activeWaDigits
                    ? `WhatsApp: +${activeWaDigits}`
                    : isTa
                      ? 'WhatsApp-ல் தொடர்பு தேர்ந்தெடுத்து SOS அனுப்பவும்'
                      : 'Open WhatsApp to send SOS'
                }
                className="min-h-[46px] px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-semibold inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 transition-colors"
              >
                <MessageCircle className="w-4 h-4" />
                <span>{isTa ? 'WhatsApp SOS' : 'Send to WhatsApp'}</span>
              </a>
            </div>
          </form>

          {msgFeedback && (
            <p className="text-xs text-emerald-700 dark:text-emerald-300">{msgFeedback}</p>
          )}

          <div className="space-y-3 max-h-[360px] overflow-y-auto pt-2">
            {messages.length === 0 ? (
              <p className="text-sm text-slate-500">
                {isTa ? 'இன்னும் குடும்பச் செய்திகள் இல்லை.' : 'No family messages exchanged yet.'}
              </p>
            ) : (
              messages.map((m) => {
                const msgPhone = resolvePhoneForMessage(m);
                const msgCallHref = msgPhone ? sanitizeTelHref(msgPhone) : '';
                const msgWaUrl = buildWhatsAppUrl({
                  phone: msgPhone,
                  elderName,
                  senderName: m.senderName,
                  message: m.text,
                  isSos: true,
                  isTa,
                });

                return (
                  <div
                    key={m.id}
                    className="p-3.5 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-[#faf8f4]/90 dark:bg-[#0f191d]/90 text-sm space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                      <span className="font-semibold text-slate-800 dark:text-slate-200">
                        {m.senderName} → {m.recipientLabel}
                      </span>
                      <span>{m.channel === 'voice_command' ? 'Voice AI' : 'App'}</span>
                    </div>
                    <p>{m.text}</p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <a
                        href={msgWaUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => handleMessageRowWhatsAppRelay(m, msgPhone)}
                        className="min-h-[38px] px-3 rounded-lg bg-emerald-600/12 hover:bg-emerald-600/20 text-emerald-700 dark:text-emerald-300 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                        <span>
                          {isTa ? 'இந்த செய்தியை WhatsApp SOS அனுப்பு' : 'Send SOS to WhatsApp'}
                        </span>
                      </a>

                      {msgCallHref && (
                        <a
                          href={msgCallHref}
                          className="min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                        >
                          <Phone className="w-3.5 h-3.5 text-[#0f6b73] dark:text-teal-300" />
                          <span>{isTa ? `அழை (${msgPhone})` : `Call ${msgPhone}`}</span>
                        </a>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="lg:col-span-5 rounded-2xl border border-slate-200/80 dark:border-slate-700/80 bg-white/92 dark:bg-[#142226]/90 backdrop-blur-md p-6 space-y-4">
          <h3 className="text-lg font-display font-semibold flex items-center gap-2">
            <Phone className="w-5 h-5 text-[#0f6b73]" />
            <span>{isTa ? 'அவசரத் தொடர்புகள்' : 'Emergency Contacts'}</span>
          </h3>

          <form onSubmit={(e) => void handleAddContact(e)} className="space-y-2.5">
            <input
              type="text"
              required
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
              placeholder={isTa ? 'பெயர்' : 'Contact Name'}
              className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] text-sm"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={contactRel}
                onChange={(e) => setContactRel(e.target.value)}
                placeholder={isTa ? 'உறவு (மகள்/மகன்)' : 'Relationship'}
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] text-sm"
              />
              <input
                type="tel"
                required
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
                placeholder="+91 98765 43210"
                className="w-full min-h-[44px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-[#faf8f4] dark:bg-[#0f191d] text-sm font-mono-num"
              />
            </div>
            <button
              type="submit"
              className="min-h-[44px] px-4 rounded-xl bg-[#0f6b73] hover:bg-[#0c565d] text-white text-sm font-semibold inline-flex items-center gap-1.5 transition-colors"
            >
              <Plus className="w-4 h-4" />
              <span>{isTa ? 'தொடர்பு சேர்' : 'Add Contact'}</span>
            </button>
          </form>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {/* Default Pinned 108 Emergency Number Above All Contacts */}
            <div className="py-3.5 flex items-center justify-between gap-3 text-sm bg-red-50/70 dark:bg-red-950/30 -mx-2 px-3 rounded-xl border border-red-200/80 dark:border-red-900/60 mb-1">
              <div className="min-w-0">
                <div className="font-semibold text-red-700 dark:text-red-300">
                  {isTa ? '108 · அவசர ஆம்புலன்ஸ்' : '108 · Emergency Ambulance'}
                </div>
                <div className="text-xs text-slate-600 dark:text-slate-300 font-mono-num">
                  108 · {isTa ? 'இயல்புநிலை அவசர எண்' : 'Default Emergency Helpline'}
                </div>
              </div>
              <a
                href="tel:108"
                className="min-h-[44px] px-4 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
              >
                <PhoneCall className="w-4 h-4" />
                <span>{isTa ? '108 அழை' : 'Call 108'}</span>
              </a>
            </div>

            {personalContacts.map((c) => {
              const telHref = sanitizeTelHref(c.phone);
              const waDigits = normalizeWhatsAppDigits(c.phone);
              const contactWaUrl = buildWhatsAppUrl({
                phone: c.phone,
                elderName,
                senderName: user.name,
                message: isTa
                  ? `${elderName} அவர்களுக்கு அவசர SOS உதவி தேவை!`
                  : `Emergency SOS alert for ${elderName}! Please call back immediately.`,
                isSos: true,
                isTa,
              });

              return (
                <div key={c.id} className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm">
                  <div className="min-w-0">
                    <div className="font-semibold truncate">
                      {c.name}{' '}
                      <span className="text-xs font-normal text-slate-500">
                        · {c.relationship}
                        {c.isPrimary ? (isTa ? ' · முதன்மை' : ' · Primary') : ''}
                      </span>
                    </div>
                    <div className="text-xs font-mono-num text-slate-600 dark:text-slate-300">
                      {c.phone}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {telHref && (
                      <a
                        href={telHref}
                        className="min-h-[40px] px-3 rounded-lg bg-[#0f6b73] hover:bg-[#0c565d] text-white text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <Phone className="w-3.5 h-3.5" />
                        <span>{isTa ? 'அழை' : 'Call'}</span>
                      </a>
                    )}
                    {waDigits && (
                      <a
                        href={contactWaUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="min-h-[40px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <MessageCircle className="w-3.5 h-3.5" />
                        <span>WhatsApp</span>
                      </a>
                    )}
                    <button
                      type="button"
                      onClick={() => void deleteEmergencyContact(elderId, c.id)}
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-red-600 hover:bg-red-50 dark:hover:bg-red-950/40"
                      aria-label="Delete contact"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
