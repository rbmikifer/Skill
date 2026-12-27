import crypto from 'node:crypto';
import { getConfig, normalizePhone } from './config.js';

/**
 * Validates Meta's X-Hub-Signature-256 HMAC header against the raw request body.
 * If appSecret is empty, verification is skipped (recommended only in local dev).
 */
export function verifyMetaSignature(rawBody, signatureHeader, appSecret) {
  if (!appSecret) return true;
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
  const expected =
    'sha256=' +
    crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(signatureHeader);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Extracts normalized inbound messages from a Meta WhatsApp Cloud API webhook payload.
 */
export function extractIncomingMessages(payload) {
  const messages = [];
  const entries = Array.isArray(payload?.entry) ? payload.entry : [];
  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      if (change?.field && change.field !== 'messages') continue;
      const value = change?.value || {};
      const contacts = Array.isArray(value.contacts) ? value.contacts : [];
      const profileNameByWaId = new Map();
      for (const c of contacts) {
        if (c?.wa_id) {
          profileNameByWaId.set(c.wa_id, c?.profile?.name || '');
        }
      }
      const inbound = Array.isArray(value.messages) ? value.messages : [];
      for (const msg of inbound) {
        let text = '';
        let supported = true;
        if (msg.type === 'text') {
          text = msg.text?.body || '';
        } else if (msg.type === 'interactive') {
          text =
            msg.interactive?.button_reply?.title ||
            msg.interactive?.list_reply?.title ||
            '';
        } else if (msg.type === 'button') {
          text = msg.button?.text || '';
        } else {
          supported = false;
        }
        messages.push({
          id: msg.id,
          from: normalizePhone(msg.from),
          profileName: profileNameByWaId.get(msg.from) || '',
          type: msg.type,
          text: text.trim(),
          supported,
          timestamp: msg.timestamp,
        });
      }
    }
  }
  return messages;
}

function splitForWhatsApp(text, maxLen = 4000) {
  const clean = String(text || '').trim();
  if (clean.length <= maxLen) return [clean];
  const chunks = [];
  let remaining = clean;
  while (remaining.length > maxLen) {
    let idx = remaining.lastIndexOf('\n', maxLen);
    if (idx < maxLen * 0.5) idx = remaining.lastIndexOf(' ', maxLen);
    if (idx <= 0) idx = maxLen;
    chunks.push(remaining.slice(0, idx).trim());
    remaining = remaining.slice(idx).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export async function sendWhatsAppText({ to, text, config = getConfig(), fetchImpl = fetch }) {
  if (!config.whatsappPhoneNumberId || !config.whatsappAccessToken) {
    return { skipped: true, reason: 'WhatsApp Cloud API no está configurado en .env' };
  }
  const url = `https://graph.facebook.com/${config.whatsappApiVersion}/${config.whatsappPhoneNumberId}/messages`;
  const recipient = normalizePhone(to);
  const chunks = splitForWhatsApp(text);
  const results = [];

  for (const body of chunks) {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.whatsappAccessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: recipient,
        type: 'text',
        text: { preview_url: false, body },
      }),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`WhatsApp Graph API HTTP ${res.status}: ${errText.slice(0, 300)}`);
    }
    results.push(await res.json());
  }

  return { skipped: false, results };
}

export async function markWhatsAppRead({ messageId, config = getConfig(), fetchImpl = fetch }) {
  if (!messageId || !config.whatsappPhoneNumberId || !config.whatsappAccessToken) return;
  const url = `https://graph.facebook.com/${config.whatsappApiVersion}/${config.whatsappPhoneNumberId}/messages`;
  await fetchImpl(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.whatsappAccessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      status: 'read',
      message_id: messageId,
    }),
  }).catch(() => {});
}
