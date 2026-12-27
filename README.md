# Agente Gratuito de Hospedaje (WhatsApp + Gemini API)

Asistente virtual gratuito construido con **Node.js 22 sin dependencias externas**, **SQLite integrado** (`node:sqlite`), **Gemini API (capa gratuita)** y webhook oficial de **Meta WhatsApp Cloud API**.

Incluye además un **Simulador de WhatsApp y Panel de Recepción web** para probarlo al instante antes de conectarlo a Meta.

## ¿Qué hace el agente?

- **Atención automática al huésped (24/7):** responde preguntas de precios, ubicación, clave de Wi-Fi, desayuno, servicios, reglas, métodos de pago (Yape, Plin, efectivo, transferencia) y cancelaciones usando los datos editables del panel.
- **Disponibilidad y reservas reales:** valida fechas, capacidad y cruces de reservas en SQLite con transacciones atómicas para evitar doble reserva. Genera códigos únicos `RES-XXXX` y calcula noches y total exacto.
- **Check-in, check-out y resumen operativo:** con control de permisos para que solo los números autorizados en `ADMIN_PHONES` (o el modo **Admin** del simulador) puedan hacer check-in, check-out o ver el resumen de hoy.
- **Integración oficial con WhatsApp Cloud API:** verificación `GET /webhook`, firma HMAC `X-Hub-Signature-256`, deduplicación de reintentos y respuesta inmediata `200 OK`.

## 1. Requisitos e inicio rápido

Solo necesitas **Node.js 22.5+** (no hace falta `npm install` porque no tiene dependencias externas):

```bash
cp .env.example .env
# Edita .env y agrega tu GEMINI_API_KEY gratuita
npm start
```

Abre `http://localhost:3000` en tu navegador para usar el simulador de WhatsApp y el panel de recepción.

## 2. Cómo obtener gratis tu `GEMINI_API_KEY`

1. Ingresa a [Google AI Studio](https://aistudio.google.com/apikey) con tu cuenta de Google.
2. Haz clic en **Create API key** (no requiere tarjeta de crédito para la capa gratuita).
3. Pégala en `.env`:
   ```env
   GEMINI_API_KEY=AIza...
   GEMINI_MODEL=gemini-3.5-flash-lite
   ```
   > **Tip:** `gemini-3.5-flash-lite` es rápido y ofrece un límite más amplio en la capa gratuita que modelos más grandes. El código ya incluye reintentos automáticos ante errores temporales `429`/`503`.

## 3. Cómo conectar WhatsApp gratis (Meta Cloud API)

1. Crea una cuenta en [Meta for Developers](https://developers.facebook.com/) y crea una app de tipo **Business**.
2. Agrega el producto **WhatsApp** (Meta te da un número de prueba gratuito y hasta 5 destinatarios de prueba para validar todo sin costo).
3. Copia en tu `.env`:
   - `WHATSAPP_PHONE_NUMBER_ID`
   - `WHATSAPP_ACCESS_TOKEN` *(en producción crea un token permanente de usuario del sistema)*
   - `WHATSAPP_VERIFY_TOKEN` *(inventa una frase secreta propia)*
   - `WHATSAPP_APP_SECRET` *(opcional pero recomendado, en Configuración básica de la app)*
   - `ADMIN_PHONES` *(tu número sin `+`, ej. `51987654321`)*
4. Configura el **Webhook** en Meta Developers:
   - **URL de devolución de llamada:** `https://TU-DOMINIO/webhook`
   - **Token de verificación:** el mismo valor de `WHATSAPP_VERIFY_TOKEN`
   - Suscríbete al campo **`messages`**.

## 4. Cómo publicarlo gratis en internet (para el Webhook)

### Opción A: Render (capa gratuita)
1. Sube este proyecto a un repositorio de GitHub.
2. En Render selecciona **New → Blueprint** y conecta el repositorio (detectará `render.yaml`).
3. Completa las variables de entorno secretas (`GEMINI_API_KEY`, `WHATSAPP_*`, `ADMIN_PHONES`).
4. Tu webhook quedará listo en `https://tu-servicio.onrender.com/webhook`.

> *Nota sobre persistencia en Render Free:* el disco gratuito es efímero al reiniciar el servicio; cuando necesites persistencia permanente en producción, agrega un volumen/disco persistente o conecta Postgres/Turso/Supabase (capa gratuita).

### Opción B: Desde tu propia PC con Cloudflare Tunnel o ngrok
```bash
# Ejemplo con cloudflared (gratis)
cloudflared tunnel --url http://localhost:3000
```
Copia la URL `https://...trycloudflare.com/webhook` y pégala en Meta Developers.

## Pruebas automatizadas

```bash
npm test
```

Valida reservas atómicas, prevención de doble reserva, permisos huésped vs. administrador, loop de *function calling* con Gemini, firmas HMAC de Meta y deduplicación de webhooks.

## Estructura del proyecto

```text
agente-hospedaje-whatsapp/
├── src/
│   ├── config.js     # Carga de .env y utilidades de zona horaria
│   ├── db.js         # SQLite integrado (config, habitaciones, reservas, chats)
│   ├── tools.js      # Herramientas de Gemini y control de permisos
│   ├── gemini.js     # Motor Gemini API (capa gratuita) con retries y tool loop
│   ├── whatsapp.js   # Adapter Meta WhatsApp Cloud API + verificación HMAC
│   └── server.js     # Servidor HTTP, webhook /webhook y API REST
├── public/
│   ├── index.html    # Simulador de WhatsApp + Panel de Recepción
│   ├── styles.css    # Estilos responsivos
│   └── app.js        # Lógica del frontend
├── tests/
│   └── agent.test.js # Pruebas con node:test
├── Dockerfile
├── render.yaml
└── .env.example
```
