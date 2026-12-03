export function sanitizeTelHref(rawPhone: string): string {
  const trimmed = rawPhone.trim();
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';
  return `tel:${hasPlus ? '+' : ''}${digits}`;
}

export function normalizeWhatsAppDigits(rawPhone: string): string | null {
  const digits = rawPhone.replace(/\D/g, '');
  // Shortcodes like 108 / 112 / 100 are voice-only emergency numbers, not WhatsApp accounts
  if (!digits || digits.length < 7) return null;
  if (digits.length === 10) {
    return `91${digits}`;
  }
  if (digits.length === 11 && digits.startsWith('0')) {
    return `91${digits.slice(1)}`;
  }
  return digits;
}

export function formatWhatsAppMessageText(params: {
  elderName: string;
  senderName: string;
  message: string;
  isSos?: boolean;
  isTa?: boolean;
}): string {
  const timeLabel = new Date().toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });

  if (params.isSos) {
    return params.isTa
      ? `🚨 MEDORA AI அவசர SOS உதவி!\nமுதியவர்: ${params.elderName}\nஅனுப்புநர்: ${params.senderName}\nதகவல்: ${params.message}\nநேரம்: ${timeLabel}`
      : `🚨 MEDORA AI EMERGENCY SOS\nElder: ${params.elderName}\nFrom: ${params.senderName}\nAlert: ${params.message}\nTime: ${timeLabel}`;
  }

  return params.isTa
    ? `MEDORA AI பராமரிப்பு செய்தி (SOS / தகவல்)\nமுதியவர்: ${params.elderName}\nஅனுப்புநர்: ${params.senderName}\nசெய்தி: ${params.message}\nநேரம்: ${timeLabel}`
    : `MEDORA AI Care / SOS Message\nElder: ${params.elderName}\nFrom: ${params.senderName}\nMessage: ${params.message}\nTime: ${timeLabel}`;
}

export function buildWhatsAppUrl(params: {
  phone?: string;
  elderName: string;
  senderName: string;
  message: string;
  isSos?: boolean;
  isTa?: boolean;
}): string {
  const text = formatWhatsAppMessageText(params);
  const digits = params.phone ? normalizeWhatsAppDigits(params.phone) : null;
  if (digits) {
    return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
  }
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}
