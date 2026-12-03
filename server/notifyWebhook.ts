export interface ExternalRelayResult {
  deliveredExternal: boolean;
  whatsappDelivered?: boolean;
  whatsappReason?: string;
  reason?: string;
  statusCode?: number;
}

function normalizeWhatsAppCloudNumber(rawPhone?: string): string | null {
  if (!rawPhone) return null;
  const digits = rawPhone.replace(/\D/g, '');
  // Emergency shortcodes like 108 or 112 cannot receive WhatsApp messages
  if (!digits || digits.length < 7) return null;
  if (digits.length === 10) {
    return `91${digits}`;
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return `91${digits.slice(1)}`;
  }
  return digits;
}

async function sendViaWhatsAppCloudApi(params: {
  toPhone: string;
  bodyText: string;
}): Promise<{ ok: boolean; statusCode?: number; reason: string }> {
  const token = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  if (!token || !phoneNumberId) {
    return { ok: false, reason: 'whatsapp_api_not_configured' };
  }

  const normalized = normalizeWhatsAppCloudNumber(params.toPhone);
  if (!normalized) {
    return { ok: false, reason: 'invalid_whatsapp_recipient' };
  }

  try {
    const response = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(phoneNumberId)}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: normalized,
          type: 'text',
          text: {
            preview_url: false,
            body: params.bodyText.slice(0, 4096),
          },
        }),
        signal: AbortSignal.timeout(6000),
      },
    );

    if (!response.ok) {
      return {
        ok: false,
        statusCode: response.status,
        reason: `whatsapp_http_${response.status}`,
      };
    }

    return {
      ok: true,
      statusCode: response.status,
      reason: 'whatsapp_delivered',
    };
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : 'whatsapp_request_failed',
    };
  }
}

export async function dispatchExternalFamilyAlert(payload: {
  elderId: string;
  elderName: string;
  severity: 'sos' | 'health_warning' | 'family_message';
  message: string;
  senderName: string;
  recipientPhone?: string;
  recipientName?: string;
}): Promise<ExternalRelayResult> {
  const targetPhone =
    payload.recipientPhone?.trim() || process.env.WHATSAPP_DEFAULT_RECIPIENT?.trim() || '';

  const formattedWhatsAppBody =
    payload.severity === 'sos'
      ? `MEDORA AI EMERGENCY SOS\nElder: ${payload.elderName}\nFrom: ${payload.senderName}\nAlert: ${payload.message}`
      : payload.severity === 'health_warning'
        ? `MEDORA AI HEALTH ALERT\nElder: ${payload.elderName}\nDetails: ${payload.message}`
        : `MEDORA AI CARE MESSAGE\nElder: ${payload.elderName}\nFrom: ${payload.senderName}${payload.recipientName ? ` -> ${payload.recipientName}` : ''}\nMessage: ${payload.message}`;

  const whatsappResult = targetPhone
    ? await sendViaWhatsAppCloudApi({
        toPhone: targetPhone,
        bodyText: formattedWhatsAppBody,
      })
    : { ok: false, reason: 'no_recipient_phone' };

  const webhookUrl = process.env.FAMILY_ALERT_WEBHOOK_URL?.trim();
  if (!webhookUrl) {
    return {
      deliveredExternal: whatsappResult.ok,
      whatsappDelivered: whatsappResult.ok,
      whatsappReason: whatsappResult.reason,
      reason: whatsappResult.ok ? 'whatsapp_delivered' : 'webhook_not_configured',
      statusCode: whatsappResult.statusCode,
    };
  }

  try {
    const parsedUrl = new URL(webhookUrl);
    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      return {
        deliveredExternal: whatsappResult.ok,
        whatsappDelivered: whatsappResult.ok,
        whatsappReason: whatsappResult.reason,
        reason: 'invalid_webhook_protocol',
      };
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const secret = process.env.FAMILY_ALERT_WEBHOOK_SECRET?.trim();
    if (secret) {
      headers['X-Medora-Signature'] = secret;
    }

    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        source: 'MEDORA_AI',
        timestamp: new Date().toISOString(),
        ...payload,
      }),
      signal: AbortSignal.timeout(5000),
    });

    return {
      deliveredExternal: response.ok || whatsappResult.ok,
      whatsappDelivered: whatsappResult.ok,
      whatsappReason: whatsappResult.reason,
      statusCode: response.status,
      reason: response.ok ? 'delivered' : `http_${response.status}`,
    };
  } catch (err) {
    return {
      deliveredExternal: whatsappResult.ok,
      whatsappDelivered: whatsappResult.ok,
      whatsappReason: whatsappResult.reason,
      reason: err instanceof Error ? err.message : 'webhook_failed',
    };
  }
}
