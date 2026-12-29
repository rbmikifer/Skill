import { getConfig, todayInTimezone } from './config.js';
import { TOOL_DECLARATIONS, executeTool } from './tools.js';

const MAX_TOOL_ROUNDS = 5;
const MAX_RETRIES = 3;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildSystemInstruction({ settings, today, isAdmin, phone }) {
  const roleDesc = isAdmin
    ? `Estás hablando con el ADMINISTRADOR / RECEPCIONISTA del hospedaje (número: ${phone}). Puedes consultar el resumen operativo, buscar cualquier reserva, registrar reservas, check-in, check-out y cancelaciones.`
    : `Estás hablando con un HUÉSPED o cliente por WhatsApp (número: ${phone}). Sé cordial, servicial, claro y directo. Ayúdale con información del hospedaje, precios, disponibilidad, reservas y consultas o cancelación de SUS propias reservas. No intentes ejecutar acciones exclusivas de administrador.`;

  return [
    `Eres el asistente virtual oficial de "${settings.name}" (${settings.city}).`,
    `Fecha actual (zona horaria local): ${today}.`,
    roleDesc,
    '',
    'Reglas importantes:',
    '- Responde siempre en español natural, amable y breve, optimizado para leerse cómodamente en WhatsApp (usa viñetas cortas y evita párrafos largos).',
    '- Usa SIEMPRE las herramientas disponibles para consultar precios, disponibilidad, Wi-Fi, reglas, servicios adicionales (tour, box karaoke) o gestionar reservas. Nunca inventes disponibilidad ni códigos de reserva.',
    '- Ten presentes las modalidades de estadía y notas especiales guardadas en get_lodging_info (Matrimoniales 201, 202 y 203: S/ 50 por 12h o S/ 40 por 2h; Doble 204: S/ 90 por 12h y NO se alquila por horas; pago en efectivo o Yape; tour privado Laguna de Paca S/ 180 y Box karaoke con reserva previa y pago por consumo).',
    '- Para consultas de Tour privado Laguna de Paca o Box karaoke, da la información exacta (precio/condiciones) y ofrece coordinar o confirmar disponibilidad al WhatsApp oficial de recepción.',
    '- Cuando el huésped diga fechas relativas ("hoy", "mañana", "este viernes", "2 noches"), conviértelas a YYYY-MM-DD usando la fecha actual.',
    '- Antes de llamar a create_reservation, asegúrate de tener: habitación elegida, nombre completo del huésped, fecha check-in, fecha check-out y número de personas.',
    `- Muestra precios siempre en "${settings.currency || 'S/'}" con el total exacto calculado por las herramientas (y aclara si el cliente pregunta por horas que solo aplica a las Matrimoniales 201-203, no a la Doble 204).`,
    '- Si el cliente pregunta algo que no figura en los datos (como el número exacto de Yape, disponibilidad del karaoke o reclamos), indícale amablemente confirmarlo con recepción al WhatsApp oficial.',
    '- Tras confirmar una reserva, entrega claramente: código de reserva, habitación, fechas, cantidad de noches, huésped y total a pagar.',
  ].join('\n');
}

async function callGeminiWithRetry({ apiKey, model, payload, fetchImpl = fetch }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  let lastError;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (response.ok) {
        return await response.json();
      }

      const errorBody = await response.text().catch(() => '');
      const retryable = response.status === 429 || response.status === 500 || response.status === 503;
      if (retryable && attempt < MAX_RETRIES) {
        await sleep(800 * 2 ** attempt);
        continue;
      }

      const err = new Error(`Gemini API HTTP ${response.status}: ${errorBody.slice(0, 300)}`);
      err.status = response.status;
      throw err;
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      const isTransient = err.name === 'AbortError' || err.code === 'ECONNRESET';
      if (isTransient && attempt < MAX_RETRIES) {
        await sleep(800 * 2 ** attempt);
        continue;
      }
      throw err;
    }
  }

  throw lastError || new Error('No se pudo obtener respuesta de Gemini.');
}

function extractText(parts = []) {
  return parts
    .filter((p) => typeof p.text === 'string' && !p.thought)
    .map((p) => p.text)
    .join('\n')
    .trim();
}

/**
 * Runs the Gemini-powered lodging agent for a single incoming message.
 */
export async function handleAgentMessage({
  db,
  phone,
  message,
  isAdmin = false,
  config = getConfig(),
  fetchImpl = fetch,
}) {
  const cleanMessage = String(message || '').trim();
  if (!cleanMessage) {
    return { reply: 'Hola, ¿en qué puedo ayudarte hoy?', toolCalls: [], configured: Boolean(config.geminiApiKey) };
  }

  if (!config.geminiApiKey) {
    const settings = db.getSettings();
    return {
      configured: false,
      toolCalls: [],
      reply:
        `Hola 👋 Soy el asistente de *${settings.name}*.\n\n` +
        `Para activar las respuestas inteligentes con IA gratuita, agrega tu clave \`GEMINI_API_KEY\` en el archivo \`.env\` (puedes obtenerla gratis en Google AI Studio: https://aistudio.google.com/apikey) y reinicia el servidor.\n\n` +
        `Mientras tanto, puedes gestionar habitaciones, reservas, check-in y check-out directamente desde el panel lateral.`,
    };
  }

  const settings = db.getSettings();
  const today = todayInTimezone(config.timezone);
  const history = db.getConversationHistory(phone, 14);

  const contents = [
    ...history.map((h) => ({
      role: h.role,
      parts: [{ text: h.text }],
    })),
    {
      role: 'user',
      parts: [{ text: cleanMessage }],
    },
  ];

  const systemInstruction = {
    parts: [{ text: buildSystemInstruction({ settings, today, isAdmin, phone }) }],
  };

  const toolCallsLog = [];
  let finalReply = '';

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const payload = {
      systemInstruction,
      contents,
      tools: [{ functionDeclarations: TOOL_DECLARATIONS }],
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: 700,
      },
    };

    const data = await callGeminiWithRetry({
      apiKey: config.geminiApiKey,
      model: config.geminiModel,
      payload,
      fetchImpl,
    });

    const candidate = data?.candidates?.[0];
    const modelContent = candidate?.content;
    const parts = modelContent?.parts || [];
    const functionCalls = parts.filter((p) => p.functionCall);

    if (functionCalls.length === 0) {
      finalReply = extractText(parts);
      break;
    }

    // Preserve the exact model content (including any thoughtSignature required by newer Gemini models)
    contents.push(modelContent);

    const responseParts = [];
    for (const part of functionCalls) {
      const { name, args } = part.functionCall;
      const result = executeTool(name, args || {}, {
        db,
        phone,
        isAdmin,
        timezone: config.timezone,
      });
      toolCallsLog.push({ name, args: args || {}, ok: result.ok });
      responseParts.push({
        functionResponse: {
          name,
          response: { result },
        },
      });
    }

    contents.push({
      role: 'user',
      parts: responseParts,
    });
  }

  if (!finalReply) {
    finalReply = 'Disculpa, no pude completar tu solicitud en este momento. ¿Podrías repetirla o indicar las fechas exactas?';
  }

  db.appendMessage(phone, 'user', cleanMessage);
  db.appendMessage(phone, 'model', finalReply);

  return {
    configured: true,
    reply: finalReply,
    toolCalls: toolCallsLog,
    model: config.geminiModel,
  };
}
