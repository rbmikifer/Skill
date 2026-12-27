import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT_DIR, getConfig, normalizePhone, todayInTimezone } from './config.js';
import { LodgingDB } from './db.js';
import { handleAgentMessage } from './gemini.js';
import {
  extractIncomingMessages,
  markWhatsAppRead,
  sendWhatsAppText,
  verifyMetaSignature,
} from './whatsapp.js';

const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const MAX_BODY_BYTES = 1024 * 1024; // 1 MB

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, statusCode, text) {
  res.writeHead(statusCode, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Payload demasiado grande.'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  const raw = await readRawBody(req);
  if (!raw.length) return {};
  try {
    return JSON.parse(raw.toString('utf8'));
  } catch {
    throw Object.assign(new Error('JSON inválido.'), { statusCode: 400 });
  }
}

function serveStatic(res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const resolved = path.resolve(PUBLIC_DIR, `.${safePath}`);
  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== path.join(PUBLIC_DIR, 'index.html')) {
    sendText(res, 403, 'Forbidden');
    return;
  }
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    sendText(res, 404, 'Not found');
    return;
  }
  const ext = path.extname(resolved).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(resolved).pipe(res);
}

export function createApp({ db, config = getConfig(), fetchImpl = fetch } = {}) {
  const store = db || new LodgingDB(config.dbPath, config.timezone);

  async function processWhatsAppMessage(msg) {
    try {
      if (!store.markMessageProcessed(msg.id)) {
        return;
      }
      await markWhatsAppRead({ messageId: msg.id, config, fetchImpl });

      if (!msg.supported || !msg.text) {
        await sendWhatsAppText({
          to: msg.from,
          text: 'Por ahora solo puedo leer mensajes de texto. Escríbeme tu consulta (fechas, cantidad de personas o dudas) y te ayudo al instante.',
          config,
          fetchImpl,
        });
        return;
      }

      const isAdmin = config.adminPhones.has(normalizePhone(msg.from));
      const { reply } = await handleAgentMessage({
        db: store,
        phone: msg.from,
        message: msg.text,
        isAdmin,
        config,
        fetchImpl,
      });

      await sendWhatsAppText({
        to: msg.from,
        text: reply,
        config,
        fetchImpl,
      });
    } catch (err) {
      console.error('[webhook-worker] Error procesando mensaje de WhatsApp:', err.message);
      try {
        await sendWhatsAppText({
          to: msg.from,
          text: 'Tuve un inconveniente temporal al responder. Por favor intenta nuevamente en unos segundos.',
          config,
          fetchImpl,
        });
      } catch (sendErr) {
        console.error('[webhook-worker] Error enviando aviso de fallo:', sendErr.message);
      }
    }
  }

  function buildStatus() {
    return {
      geminiConfigured: Boolean(config.geminiApiKey),
      geminiModel: config.geminiModel,
      whatsappConfigured: Boolean(config.whatsappPhoneNumberId && config.whatsappAccessToken),
      whatsappApiVersion: config.whatsappApiVersion,
      signatureCheckEnabled: Boolean(config.whatsappAppSecret),
      adminPhonesCount: config.adminPhones.size,
      timezone: config.timezone,
      today: todayInTimezone(config.timezone),
    };
  }

  const server = http.createServer(async (req, res) => {
    const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const method = req.method || 'GET';

    try {
      // ── Health Check ─────────────────────────────────────
      if (method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, { ok: true, status: 'running', ...buildStatus() });
      }

      // ── Meta WhatsApp Cloud API Webhook Verification ─────
      if (method === 'GET' && pathname === '/webhook') {
        const mode = parsedUrl.searchParams.get('hub.mode');
        const token = parsedUrl.searchParams.get('hub.verify_token');
        const challenge = parsedUrl.searchParams.get('hub.challenge');
        if (mode === 'subscribe' && token === config.whatsappVerifyToken) {
          return sendText(res, 200, challenge || '');
        }
        return sendText(res, 403, 'Token de verificación inválido');
      }

      // ── Meta WhatsApp Cloud API Inbound Webhook ──────────
      if (method === 'POST' && pathname === '/webhook') {
        const rawBody = await readRawBody(req);
        const signature = req.headers['x-hub-signature-256'];
        if (!verifyMetaSignature(rawBody, signature, config.whatsappAppSecret)) {
          return sendText(res, 403, 'Firma inválida');
        }
        let payload = {};
        try {
          payload = rawBody.length ? JSON.parse(rawBody.toString('utf8')) : {};
        } catch {
          return sendJson(res, 400, { error: 'JSON inválido' });
        }

        // Respond 200 immediately so Meta does not time out or retry
        sendJson(res, 200, { received: true });

        const messages = extractIncomingMessages(payload);
        for (const msg of messages) {
          void processWhatsAppMessage(msg);
        }
        return;
      }

      // ── Simulator / External Gateway Chat API ────────────
      if (method === 'POST' && pathname === '/api/chat') {
        const body = await readJsonBody(req);
        const phone = normalizePhone(body.phone) || '51900000001';
        const message = String(body.message || '').trim();
        const isAdmin = body.mode === 'admin' || Boolean(body.isAdmin);
        if (!message) {
          return sendJson(res, 400, { error: 'El mensaje no puede estar vacío.' });
        }
        const result = await handleAgentMessage({
          db: store,
          phone,
          message,
          isAdmin,
          config,
          fetchImpl,
        });
        return sendJson(res, 200, {
          ...result,
          state: {
            rooms: store.listRooms(),
            reservations: store.listReservations(),
            summary: store.getReceptionSummary(),
          },
        });
      }

      if (method === 'POST' && pathname === '/api/conversations/reset') {
        const body = await readJsonBody(req);
        const phone = normalizePhone(body.phone) || '51900000001';
        store.clearConversation(phone);
        return sendJson(res, 200, { ok: true });
      }

      // ── Full Dashboard State ─────────────────────────────
      if (method === 'GET' && pathname === '/api/state') {
        return sendJson(res, 200, {
          status: buildStatus(),
          settings: store.getSettings(),
          rooms: store.listRooms(),
          reservations: store.listReservations(),
          summary: store.getReceptionSummary(),
        });
      }

      // ── Settings CRUD ────────────────────────────────────
      if (method === 'PUT' && pathname === '/api/settings') {
        const body = await readJsonBody(req);
        const settings = store.updateSettings(body);
        return sendJson(res, 200, { ok: true, settings });
      }

      // ── Rooms CRUD ───────────────────────────────────────
      if (method === 'POST' && pathname === '/api/rooms') {
        const body = await readJsonBody(req);
        const room = store.createRoom(body);
        return sendJson(res, 201, { ok: true, room, rooms: store.listRooms(), summary: store.getReceptionSummary() });
      }

      const roomMatch = pathname.match(/^\/api\/rooms\/(\d+)$/);
      if (method === 'PATCH' && roomMatch) {
        const body = await readJsonBody(req);
        const room = store.updateRoom(Number(roomMatch[1]), body);
        return sendJson(res, 200, { ok: true, room, rooms: store.listRooms(), summary: store.getReceptionSummary() });
      }

      // ── Reservations CRUD & Actions ──────────────────────
      if (method === 'POST' && pathname === '/api/reservations') {
        const body = await readJsonBody(req);
        const reservation = store.createReservation(body);
        return sendJson(res, 201, {
          ok: true,
          reservation,
          reservations: store.listReservations(),
          summary: store.getReceptionSummary(),
        });
      }

      const resActionMatch = pathname.match(/^\/api\/reservations\/([^/]+)\/(check-in|check-out|cancel)$/);
      if (method === 'POST' && resActionMatch) {
        const code = decodeURIComponent(resActionMatch[1]);
        const action = resActionMatch[2];
        let reservation;
        if (action === 'check-in') reservation = store.checkIn(code);
        else if (action === 'check-out') reservation = store.checkOut(code);
        else reservation = store.cancelReservation(code);
        return sendJson(res, 200, {
          ok: true,
          reservation,
          rooms: store.listRooms(),
          reservations: store.listReservations(),
          summary: store.getReceptionSummary(),
        });
      }

      // ── Static Frontend ──────────────────────────────────
      if (method === 'GET') {
        return serveStatic(res, pathname);
      }

      return sendJson(res, 404, { error: 'Ruta no encontrada' });
    } catch (err) {
      const status = err.statusCode || (err.status >= 400 && err.status < 600 ? err.status : 400);
      console.error(`[http] ${method} ${pathname} -> ${status}:`, err.message);
      return sendJson(res, status, { error: err.message || 'Error interno del servidor' });
    }
  });

  return { server, db: store, config };
}

const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  const config = getConfig();
  const { server } = createApp({ config });
  server.listen(config.port, '0.0.0.0', () => {
    console.log(`Hospedaje AI Agent activo en http://localhost:${config.port}`);
    console.log(`- Gemini API: ${config.geminiApiKey ? `Configurado (${config.geminiModel})` : 'Falta GEMINI_API_KEY en .env'}`);
    console.log(`- WhatsApp Cloud API: ${config.whatsappPhoneNumberId && config.whatsappAccessToken ? `Configurado (${config.whatsappApiVersion})` : 'Modo simulador (falta WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN)'}`);
  });
}
