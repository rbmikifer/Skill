const state = {
  mode: 'guest',
  phone: '51900000001',
  data: null,
};

const QUICK_PROMPTS = {
  guest: [
    '¿Qué habitaciones y precios tienen?',
    '¿Cuánto cuesta por 2 horas y cuál es el Wi-Fi?',
    'Info del tour a la Laguna de Paca y Box karaoke',
    '¿Hay habitación matrimonial disponible hoy?',
  ],
  admin: [
    'Dame el resumen de recepción de hoy',
    '¿Qué habitaciones están disponibles hoy?',
    'Lista todas las reservas activas',
    '¿Cuáles son las reglas del hospedaje?',
  ],
};

const STATUS_LABELS = {
  disponible: 'Disponible',
  ocupada: 'Ocupada',
  mantenimiento: 'Mantenimiento',
  confirmada: 'Confirmada',
  checked_in: 'Check-in',
  checked_out: 'Check-out',
  cancelada: 'Cancelada',
};

const $ = (sel) => document.querySelector(sel);

function showToast(text) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => el.classList.remove('show'), 2800);
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Error HTTP ${res.status}`);
  return data;
}

function currency() {
  return state.data?.settings?.currency || 'S/';
}

function appendChatMessage(role, text, toolCalls = []) {
  const container = $('#chat-messages');
  const div = document.createElement('div');
  div.className = `msg ${role === 'user' ? 'user' : 'bot'}`;
  div.textContent = text;

  if (toolCalls && toolCalls.length > 0) {
    const meta = document.createElement('div');
    meta.className = 'msg-meta';
    for (const tc of toolCalls) {
      const tag = document.createElement('span');
      tag.className = `tool-tag${tc.ok ? '' : ' err'}`;
      tag.textContent = tc.name;
      meta.appendChild(tag);
    }
    div.appendChild(meta);
  }

  container.appendChild(div);
  container.scrollTop = container.scrollHeight;
  return div;
}

function renderQuickPrompts() {
  const container = $('#quick-prompts');
  container.textContent = '';
  for (const prompt of QUICK_PROMPTS[state.mode]) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quick-chip';
    btn.textContent = prompt;
    btn.addEventListener('click', () => sendMessage(prompt));
    container.appendChild(btn);
  }
}

function renderStatus(status) {
  const geminiEl = $('#status-gemini');
  geminiEl.className = `status-chip ${status.geminiConfigured ? 'ok' : 'warn'}`;
  geminiEl.querySelector('span:last-child').textContent = status.geminiConfigured
    ? `Gemini listo (${status.geminiModel})`
    : 'Gemini: falta GEMINI_API_KEY';

  const waEl = $('#status-whatsapp');
  waEl.className = `status-chip ${status.whatsappConfigured ? 'ok' : 'warn'}`;
  waEl.querySelector('span:last-child').textContent = status.whatsappConfigured
    ? `WhatsApp Cloud (${status.whatsappApiVersion})`
    : 'WhatsApp: modo simulador';
}

function renderKpis(summary) {
  $('#kpi-available').textContent = summary.available_now;
  $('#kpi-occupied').textContent = summary.occupied_now;
  $('#kpi-arrivals').textContent = summary.arrivals_today.length;
  $('#kpi-revenue').textContent = `${currency()} ${Number(summary.projected_revenue || 0).toFixed(0)}`;
}

function renderReservations() {
  const filter = $('#reservation-filter').value;
  const list = $('#reservations-list');
  list.textContent = '';

  const all = state.data?.reservations || [];
  const items = filter === 'todas' ? all : all.filter((r) => r.status === filter);

  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No hay reservas para este filtro.';
    list.appendChild(empty);
    return;
  }

  for (const r of items) {
    const card = document.createElement('article');
    card.className = 'res-card';

    const main = document.createElement('div');
    main.className = 'res-main';

    const title = document.createElement('div');
    title.className = 'res-title';

    const code = document.createElement('span');
    code.className = 'res-code';
    code.textContent = r.code;

    const guest = document.createElement('strong');
    guest.textContent = r.guest_name;

    const badge = document.createElement('span');
    badge.className = `badge ${r.status}`;
    badge.textContent = STATUS_LABELS[r.status] || r.status;

    title.append(code, guest, badge);

    const details = document.createElement('div');
    details.className = 'res-details';
    details.textContent =
      `Hab. ${r.room_number} (${r.room_type}) · ${r.check_in} → ${r.check_out} ` +
      `(${r.nights} noche${r.nights === 1 ? '' : 's'}) · ${r.guests_count} huésp. · ` +
      `${currency()} ${Number(r.total_price).toFixed(2)} · Tel: ${r.guest_phone}`;

    main.append(title, details);

    const actions = document.createElement('div');
    actions.className = 'res-actions';

    if (r.status === 'confirmada') {
      const btnIn = document.createElement('button');
      btnIn.type = 'button';
      btnIn.className = 'btn-primary';
      btnIn.textContent = 'Check-in';
      btnIn.addEventListener('click', () => runReservationAction(r.code, 'check-in'));

      const btnCancel = document.createElement('button');
      btnCancel.type = 'button';
      btnCancel.className = 'btn-danger-outline';
      btnCancel.textContent = 'Cancelar';
      btnCancel.addEventListener('click', () => runReservationAction(r.code, 'cancel'));

      actions.append(btnIn, btnCancel);
    } else if (r.status === 'checked_in') {
      const btnOut = document.createElement('button');
      btnOut.type = 'button';
      btnOut.className = 'btn-secondary';
      btnOut.textContent = 'Check-out';
      btnOut.addEventListener('click', () => runReservationAction(r.code, 'check-out'));
      actions.append(btnOut);
    }

    card.append(main, actions);
    list.appendChild(card);
  }
}

function renderRooms() {
  const rooms = state.data?.rooms || [];
  $('#rooms-count-label').textContent = `${rooms.length} habitacion${rooms.length === 1 ? '' : 'es'} registrada${rooms.length === 1 ? '' : 's'}`;
  const grid = $('#rooms-grid');
  grid.textContent = '';

  const select = $('#res-room-select');
  select.textContent = '';

  for (const room of rooms) {
    const opt = document.createElement('option');
    opt.value = room.number;
    opt.textContent = `Hab. ${room.number} — ${room.name} (${currency()} ${room.price_per_night}/noche, máx ${room.capacity})`;
    select.appendChild(opt);

    const card = document.createElement('article');
    card.className = 'room-card';

    const head = document.createElement('div');
    head.className = 'room-head';
    const num = document.createElement('span');
    num.className = 'room-num';
    num.textContent = `Hab. ${room.number}`;
    const badge = document.createElement('span');
    badge.className = `badge ${room.status}`;
    badge.textContent = STATUS_LABELS[room.status] || room.status;
    head.append(num, badge);

    const name = document.createElement('strong');
    name.textContent = `${room.name} (${room.type})`;

    const price = document.createElement('div');
    price.className = 'room-price';
    price.textContent = `${currency()} ${Number(room.price_per_night).toFixed(2)} / noche · Máx. ${room.capacity}`;

    const amenities = document.createElement('p');
    amenities.className = 'room-amenities';
    amenities.style.margin = '0';
    amenities.textContent = room.amenities || 'Sin comodidades registradas.';

    const controls = document.createElement('div');
    controls.className = 'room-controls';
    const statusSel = document.createElement('select');
    statusSel.setAttribute('aria-label', `Estado habitación ${room.number}`);
    for (const st of ['disponible', 'ocupada', 'mantenimiento']) {
      const o = document.createElement('option');
      o.value = st;
      o.textContent = STATUS_LABELS[st];
      if (room.status === st) o.selected = true;
      statusSel.appendChild(o);
    }
    statusSel.addEventListener('change', async () => {
      try {
        await api(`/api/rooms/${room.id}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: statusSel.value }),
        });
        showToast(`Habitación ${room.number} actualizada.`);
        await loadState();
      } catch (err) {
        showToast(err.message);
        await loadState();
      }
    });
    controls.appendChild(statusSel);

    card.append(head, name, price, amenities, controls);
    grid.appendChild(card);
  }
}

function populateSettingsForm(settings) {
  const form = $('#settings-form');
  for (const [key, value] of Object.entries(settings || {})) {
    const field = form.elements.namedItem(key);
    if (field) field.value = value ?? '';
  }
}

function renderAll() {
  if (!state.data) return;
  const { status, settings, summary } = state.data;
  $('#brand-name').textContent = settings.name || 'Hospedaje';
  $('#brand-city').textContent = `${settings.city || ''} · WhatsApp + Gemini API`;
  const shortWords = (settings.name || 'H')
    .replace(/^(hospedaje|hostal|hotel)\s+/i, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const monogram = shortWords.length >= 2
    ? `${shortWords[0][0]}${shortWords[1][0]}`.toUpperCase()
    : (shortWords[0] || 'H').slice(0, 2).toUpperCase();
  const markEl = document.querySelector('.brand-mark');
  if (markEl) markEl.textContent = monogram;
  $('#chat-avatar').textContent = monogram;
  renderStatus(status);
  renderKpis(summary);
  renderReservations();
  renderRooms();
  populateSettingsForm(settings);
}

async function loadState() {
  state.data = await api('/api/state');
  renderAll();
}

async function runReservationAction(code, action) {
  try {
    await api(`/api/reservations/${encodeURIComponent(code)}/${action}`, { method: 'POST' });
    const labels = {
      'check-in': 'Check-in registrado.',
      'check-out': 'Check-out registrado y habitación liberada.',
      cancel: 'Reserva cancelada.',
    };
    showToast(labels[action] || 'Actualizado.');
    await loadState();
  } catch (err) {
    showToast(err.message);
  }
}

async function sendMessage(text) {
  const clean = text.trim();
  if (!clean) return;
  const input = $('#chat-input');
  const sendBtn = $('#chat-send');
  input.value = '';
  sendBtn.disabled = true;

  appendChatMessage('user', clean);
  const typing = appendChatMessage('bot', 'Escribiendo...');

  try {
    const res = await api('/api/chat', {
      method: 'POST',
      body: JSON.stringify({
        phone: state.phone,
        message: clean,
        mode: state.mode,
      }),
    });
    typing.remove();
    appendChatMessage('bot', res.reply, res.toolCalls);
    await loadState();
  } catch (err) {
    typing.remove();
    appendChatMessage('bot', `Error: ${err.message}`);
  } finally {
    sendBtn.disabled = false;
    input.focus();
  }
}

function setMode(nextMode) {
  state.mode = nextMode;
  state.phone = nextMode === 'admin' ? '51999999999' : '51900000001';
  $('#mode-guest').classList.toggle('active', nextMode === 'guest');
  $('#mode-admin').classList.toggle('active', nextMode === 'admin');
  $('#chat-subtitle').textContent =
    nextMode === 'admin'
      ? 'Modo Administrador (check-in, check-out, resumen)'
      : 'Modo Huésped (consultas y reservas)';
  renderQuickPrompts();
  $('#chat-messages').textContent = '';
  appendChatMessage(
    'bot',
    nextMode === 'admin'
      ? 'Modo recepción activado. Puedes pedirme el resumen de hoy, buscar reservas o hacer check-in / check-out.'
      : '¡Hola! Soy el asistente virtual del hospedaje. Pregúntame por disponibilidad, precios, Wi-Fi o haz una reserva.'
  );
}

// ── Event Bindings ───────────────────────────────────────
$('#chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  sendMessage($('#chat-input').value);
});

$('#mode-guest').addEventListener('click', () => setMode('guest'));
$('#mode-admin').addEventListener('click', () => setMode('admin'));

$('#btn-reset-chat').addEventListener('click', async () => {
  await api('/api/conversations/reset', {
    method: 'POST',
    body: JSON.stringify({ phone: state.phone }),
  });
  setMode(state.mode);
  showToast('Conversación reiniciada.');
});

$('#reservation-filter').addEventListener('change', renderReservations);

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.tab;
    document.querySelectorAll('.tab-btn').forEach((b) => {
      const active = b.dataset.tab === tab;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.tab-pane').forEach((p) => {
      p.classList.toggle('active', p.id === `pane-${tab}`);
    });
  });
});

document.querySelectorAll('[data-close]').forEach((btn) => {
  btn.addEventListener('click', () => document.getElementById(btn.dataset.close).close());
});

$('#btn-open-reservation-modal').addEventListener('click', () => {
  const today = state.data?.status?.today || new Date().toISOString().slice(0, 10);
  const tomorrowDate = new Date(`${today}T00:00:00Z`);
  tomorrowDate.setUTCDate(tomorrowDate.getUTCDate() + 1);
  $('#res-checkin').value = today;
  $('#res-checkout').value = tomorrowDate.toISOString().slice(0, 10);
  $('#reservation-error').textContent = '';
  $('#reservation-modal').showModal();
});

$('#reservation-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#reservation-error');
  errEl.textContent = '';
  const fd = new FormData(e.currentTarget);
  try {
    const res = await api('/api/reservations', {
      method: 'POST',
      body: JSON.stringify(Object.fromEntries(fd.entries())),
    });
    $('#reservation-modal').close();
    e.currentTarget.reset();
    showToast(`Reserva ${res.reservation.code} creada.`);
    await loadState();
  } catch (err) {
    errEl.textContent = err.message;
  }
});

$('#btn-open-room-modal').addEventListener('click', () => {
  $('#room-error').textContent = '';
  $('#room-modal').showModal();
});

$('#room-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = $('#room-error');
  errEl.textContent = '';
  const fd = new FormData(e.currentTarget);
  try {
    await api('/api/rooms', {
      method: 'POST',
      body: JSON.stringify(Object.fromEntries(fd.entries())),
    });
    $('#room-modal').close();
    e.currentTarget.reset();
    showToast('Habitación agregada.');
    await loadState();
  } catch (err) {
    errEl.textContent = err.message;
  }
});

$('#settings-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.currentTarget);
  try {
    await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(Object.fromEntries(fd.entries())),
    });
    $('#settings-saved-msg').textContent = 'Cambios guardados ✓';
    showToast('Configuración del hospedaje actualizada.');
    await loadState();
    setTimeout(() => { $('#settings-saved-msg').textContent = ''; }, 3000);
  } catch (err) {
    showToast(err.message);
  }
});

// ── Boot ─────────────────────────────────────────────────
(async () => {
  try {
    await loadState();
    setMode('guest');
  } catch (err) {
    showToast(`No se pudo cargar el estado: ${err.message}`);
  }
})();
