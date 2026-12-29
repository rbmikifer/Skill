import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { LodgingDB } from '../src/db.js';
import { executeTool } from '../src/tools.js';
import { handleAgentMessage } from '../src/gemini.js';
import { verifyMetaSignature, extractIncomingMessages } from '../src/whatsapp.js';
import { createApp } from '../src/server.js';

function createTestConfig(overrides = {}) {
  return {
    port: 0,
    dataDir: ':memory:',
    dbPath: ':memory:',
    timezone: 'America/Lima',
    geminiApiKey: 'test-gemini-key',
    geminiModel: 'gemini-3.5-flash-lite',
    whatsappApiVersion: 'v27.0',
    whatsappPhoneNumberId: '123456789',
    whatsappAccessToken: 'test-wa-token',
    whatsappVerifyToken: 'mi_token_secreto',
    whatsappAppSecret: 'super_secret',
    adminPhones: new Set(['51999999999']),
    ...overrides,
  };
}

test('LodgingDB: disponibilidad, reserva atómica, prevención de doble reserva y check-in/out', () => {
  const db = new LodgingDB(':memory:', 'America/Lima');

  const availBefore = db.checkAvailability({
    check_in: '2027-02-10',
    check_out: '2027-02-12',
    guests_count: 2,
  });
  assert.equal(availBefore.nights, 2);
  assert.ok(availBefore.available_rooms.some((r) => r.number === '202'));

  const res = db.createReservation({
    room_number: '202',
    guest_name: 'Carlos Mendoza',
    guest_phone: '+51 987 111 222',
    guest_dni: '12345678',
    check_in: '2027-02-10',
    check_out: '2027-02-12',
    guests_count: 2,
  });
  assert.match(res.code, /^RES-/);
  assert.equal(res.nights, 2);
  assert.equal(res.total_price, 100);
  assert.equal(res.guest_phone, '51987111222');

  // Verify real lodging data for Hospedaje San Miguel
  const info = db.getSettings();
  assert.equal(info.name, 'Hospedaje San Miguel');
  assert.match(info.address, /Jr\. Acolla 792/);
  assert.equal(info.wifi_name, 'Hospedaje San Miguel');
  assert.equal(info.wifi_password, 'mimi2010');
  assert.match(info.payment_methods, /Efectivo/i);
  assert.match(info.payment_methods, /Yape/i);
  assert.match(info.custom_notes, /NO se alquila por horas/i);
  assert.match(info.services, /Laguna de Paca/);
  assert.match(info.services, /Box karaoke/);
  assert.match(info.phone, /924 966 383/);
  assert.equal(db.listRooms().length, 4);
  assert.equal(db.getRoomByNumber('204').price_per_night, 90);
  assert.equal(db.getRoomByNumber('204').capacity, 4);
  assert.match(db.getRoomByNumber('204').amenities, /no por horas/i);

  // Overlapping reservation must be rejected
  assert.throws(() => {
    db.createReservation({
      room_number: '202',
      guest_name: 'Otro Huésped',
      guest_phone: '51900000099',
      check_in: '2027-02-11',
      check_out: '2027-02-13',
      guests_count: 2,
    });
  }, /ya está reservada/);

  // Room 202 should no longer be available for those dates
  const availAfter = db.checkAvailability({
    check_in: '2027-02-10',
    check_out: '2027-02-12',
    guests_count: 2,
  });
  assert.ok(!availAfter.available_rooms.some((r) => r.number === '202'));

  // Check-in marks room occupied
  const checkedIn = db.checkIn(res.code);
  assert.equal(checkedIn.status, 'checked_in');
  assert.equal(db.getRoomByNumber('202').status, 'ocupada');

  // Check-out frees room
  const checkedOut = db.checkOut(res.code);
  assert.equal(checkedOut.status, 'checked_out');
  assert.equal(db.getRoomByNumber('202').status, 'disponible');

  db.close();
});

test('Permisos de herramientas: huésped no puede hacer check-in, check-out ni cancelar reservas ajenas', () => {
  const db = new LodgingDB(':memory:', 'America/Lima');

  const otherRes = db.createReservation({
    room_number: '201',
    guest_name: 'Lucía Vega',
    guest_phone: '51911222333',
    check_in: '2027-03-01',
    check_out: '2027-03-02',
    guests_count: 1,
  });

  const guestCtx = { db, phone: '51988887777', isAdmin: false, timezone: 'America/Lima' };
  assert.equal(executeTool('check_in_guest', { code: otherRes.code }, guestCtx).ok, false);
  assert.equal(executeTool('check_out_guest', { code: otherRes.code }, guestCtx).ok, false);
  assert.equal(executeTool('get_reception_summary', {}, guestCtx).ok, false);
  assert.equal(executeTool('cancel_reservation', { code: otherRes.code }, guestCtx).ok, false);

  const adminCtx = { db, phone: '51999999999', isAdmin: true, timezone: 'America/Lima' };
  assert.equal(executeTool('get_reception_summary', {}, adminCtx).ok, true);
  assert.equal(executeTool('check_in_guest', { code: otherRes.code }, adminCtx).ok, true);

  db.close();
});

test('Gemini agent: ejecuta loop de function calling y persiste historial', async () => {
  const db = new LodgingDB(':memory:', 'America/Lima');
  let callCount = 0;

  const mockFetch = async (_url, options) => {
    callCount += 1;
    const body = JSON.parse(options.body);
    assert.equal(options.headers['x-goog-api-key'], 'test-gemini-key');

    if (callCount === 1) {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                role: 'model',
                parts: [
                  {
                    functionCall: {
                      name: 'check_availability',
                      args: {
                        check_in: '2027-04-10',
                        check_out: '2027-04-12',
                        guests_count: 2,
                      },
                    },
                    thoughtSignature: 'sig-123',
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Verify thoughtSignature was preserved and functionResponse was returned
    const modelTurn = body.contents.find((c) => c.role === 'model');
    assert.equal(modelTurn.parts[0].thoughtSignature, 'sig-123');
    const fnRespTurn = body.contents[body.contents.length - 1];
    assert.equal(fnRespTurn.parts[0].functionResponse.name, 'check_availability');
    assert.equal(fnRespTurn.parts[0].functionResponse.response.result.ok, true);

    return new Response(
      JSON.stringify({
        candidates: [
          {
            content: {
              role: 'model',
              parts: [{ text: 'Tenemos habitaciones matrimoniales disponibles desde S/ 50.' }],
            },
          },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const result = await handleAgentMessage({
    db,
    phone: '51900123456',
    message: '¿Hay cuarto para 2 personas del 10 al 12 de abril de 2027?',
    isAdmin: false,
    config: createTestConfig(),
    fetchImpl: mockFetch,
  });

  assert.equal(callCount, 2);
  assert.equal(result.configured, true);
  assert.equal(result.toolCalls.length, 1);
  assert.equal(result.toolCalls[0].name, 'check_availability');
  assert.match(result.reply, /S\/ 50/);
  assert.equal(db.getConversationHistory('51900123456').length, 2);

  db.close();
});

test('WhatsApp Cloud API: verificación HMAC y parseo de mensajes entrantes', () => {
  const raw = Buffer.from(
    JSON.stringify({
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                contacts: [{ wa_id: '51987654321', profile: { name: 'Pedro' } }],
                messages: [
                  {
                    id: 'wamid.123',
                    from: '51987654321',
                    type: 'text',
                    text: { body: 'Hola, precios?' },
                    timestamp: '1700000000',
                  },
                ],
              },
            },
          ],
        },
      ],
    })
  );

  const validSig = 'sha256=' + crypto.createHmac('sha256', 'super_secret').update(raw).digest('hex');
  assert.equal(verifyMetaSignature(raw, validSig, 'super_secret'), true);
  assert.equal(verifyMetaSignature(raw, 'sha256=deadbeef', 'super_secret'), false);

  const msgs = extractIncomingMessages(JSON.parse(raw.toString('utf8')));
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].id, 'wamid.123');
  assert.equal(msgs[0].from, '51987654321');
  assert.equal(msgs[0].text, 'Hola, precios?');
  assert.equal(msgs[0].supported, true);
});

test('Servidor HTTP: verificación GET /webhook, estado sin exponer secretos y deduplicación POST /webhook', async () => {
  const db = new LodgingDB(':memory:', 'America/Lima');
  const sentMessages = [];
  let geminiCalls = 0;

  const mockFetch = async (url, options) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      geminiCalls += 1;
      return new Response(
        JSON.stringify({
          candidates: [
            { content: { role: 'model', parts: [{ text: 'Hola, bienvenido al hospedaje.' }] } },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (String(url).includes('graph.facebook.com')) {
      const payload = JSON.parse(options.body);
      if (payload.type === 'text') sentMessages.push(payload);
      return new Response(JSON.stringify({ messages: [{ id: 'out.1' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const config = createTestConfig();
  const { server } = createApp({ db, config, fetchImpl: mockFetch });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Webhook challenge verification
    const verifyOk = await fetch(
      `${base}/webhook?hub.mode=subscribe&hub.verify_token=mi_token_secreto&hub.challenge=CHALLENGE_99`
    );
    assert.equal(verifyOk.status, 200);
    assert.equal(await verifyOk.text(), 'CHALLENGE_99');

    const verifyBad = await fetch(
      `${base}/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=X`
    );
    assert.equal(verifyBad.status, 403);

    // 2. /api/state exposes status flags, never secrets
    const stateRes = await fetch(`${base}/api/state`);
    const stateJson = await stateRes.json();
    assert.equal(stateRes.status, 200);
    assert.equal(stateJson.status.geminiConfigured, true);
    assert.equal(stateJson.status.whatsappConfigured, true);
    assert.ok(!JSON.stringify(stateJson).includes('test-gemini-key'));
    assert.ok(!JSON.stringify(stateJson).includes('test-wa-token'));

    // 3. POST /webhook deduplicates retries with same message.id
    const body = JSON.stringify({
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                messages: [
                  {
                    id: 'wamid.dup.1',
                    from: '51900111999',
                    type: 'text',
                    text: { body: 'Hola' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const sig = 'sha256=' + crypto.createHmac('sha256', 'super_secret').update(body).digest('hex');

    const p1 = await fetch(`${base}/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': sig },
      body,
    });
    assert.equal(p1.status, 200);

    const p2 = await fetch(`${base}/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': sig },
      body,
    });
    assert.equal(p2.status, 200);

    // Allow async background worker to finish
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(geminiCalls, 1);
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].to, '51900111999');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
});
