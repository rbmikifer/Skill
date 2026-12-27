import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');

/**
 * Lightweight zero-dependency .env loader.
 * Does not override variables already set in process.env.
 */
export function loadEnvFile(envPath = path.join(ROOT_DIR, '.env')) {
  if (!fs.existsSync(envPath)) return;
  const raw = fs.readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let value = trimmed.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadEnvFile();

function parseAdminPhones(raw) {
  return new Set(
    (raw || '')
      .split(',')
      .map((s) => s.replace(/[^\d]/g, ''))
      .filter(Boolean)
  );
}

export function getConfig() {
  const dataDir = path.resolve(ROOT_DIR, process.env.DATA_DIR || './data');
  return {
    port: Number(process.env.PORT || 3000),
    dataDir,
    dbPath: path.join(dataDir, 'hospedaje.db'),
    timezone: process.env.TIMEZONE || 'America/Lima',
    geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
    geminiModel: (process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim(),
    whatsappApiVersion: (process.env.WHATSAPP_API_VERSION || 'v27.0').trim(),
    whatsappPhoneNumberId: (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim(),
    whatsappAccessToken: (process.env.WHATSAPP_ACCESS_TOKEN || '').trim(),
    whatsappVerifyToken: (process.env.WHATSAPP_VERIFY_TOKEN || 'hospedaje_verify_token_cambialo').trim(),
    whatsappAppSecret: (process.env.WHATSAPP_APP_SECRET || '').trim(),
    adminPhones: parseAdminPhones(process.env.ADMIN_PHONES),
  };
}

export function todayInTimezone(timezone = getConfig().timezone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

export function normalizePhone(phone) {
  return String(phone || '').replace(/[^\d]/g, '');
}
