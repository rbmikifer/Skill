import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { normalizePhone, todayInTimezone } from './config.js';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidIsoDate(dateStr) {
  if (!ISO_DATE_RE.test(String(dateStr || ''))) return false;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function diffNights(checkIn, checkOut) {
  const start = Date.parse(`${checkIn}T00:00:00Z`);
  const end = Date.parse(`${checkOut}T00:00:00Z`);
  return Math.round((end - start) / 86400000);
}

export function addDays(isoDate, days) {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(4);
  let suffix = '';
  for (let i = 0; i < 4; i++) {
    suffix += chars[bytes[i] % chars.length];
  }
  return `RES-${suffix}`;
}

export class LodgingDB {
  constructor(dbPath, timezone = 'America/Lima') {
    this.dbPath = dbPath;
    this.timezone = timezone;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
    this.seedIfEmpty();
  }

  close() {
    this.db.close();
  }

  initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS rooms (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        number TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        price_per_night REAL NOT NULL,
        capacity INTEGER NOT NULL,
        amenities TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'disponible'
          CHECK (status IN ('disponible', 'ocupada', 'mantenimiento'))
      );

      CREATE TABLE IF NOT EXISTS reservations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT NOT NULL UNIQUE,
        room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE RESTRICT,
        guest_name TEXT NOT NULL,
        guest_phone TEXT NOT NULL,
        guest_dni TEXT NOT NULL DEFAULT '',
        check_in TEXT NOT NULL,
        check_out TEXT NOT NULL,
        guests_count INTEGER NOT NULL,
        nights INTEGER NOT NULL,
        total_price REAL NOT NULL,
        status TEXT NOT NULL DEFAULT 'confirmada'
          CHECK (status IN ('confirmada', 'checked_in', 'checked_out', 'cancelada')),
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        checked_in_at TEXT,
        checked_out_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_reservations_dates
        ON reservations(room_id, check_in, check_out, status);

      CREATE TABLE IF NOT EXISTS conversations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        phone TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('user', 'model')),
        text TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_conversations_phone
        ON conversations(phone, id);

      CREATE TABLE IF NOT EXISTS processed_messages (
        message_id TEXT PRIMARY KEY,
        processed_at TEXT NOT NULL
      );
    `);
  }

  seedIfEmpty() {
    const settingsCount = this.db.prepare('SELECT COUNT(*) AS count FROM settings').get().count;
    if (settingsCount === 0) {
      const defaults = {
        name: 'Hospedaje San Miguel',
        city: 'Jauja, Junín, Perú',
        address: 'Jr. Acolla 792 - Jauja',
        phone: '+51 924 966 383',
        currency: 'S/',
        check_in_time: 'Según ingreso (estadía normal de 12 horas)',
        check_out_time: '12 horas desde el ingreso (por horas: mínimo 2 horas)',
        wifi_name: 'Hospedaje San Miguel',
        wifi_password: 'mimi2010',
        breakfast_info: 'No incluido (consultar opciones en recepción).',
        services:
          'Todas las habitaciones cuentan con TV cable, baño privado, agua caliente, Wi-Fi y escritorio. ' +
          'Servicios adicionales: Tour privado Circuito Laguna de Paca (3 horas, hasta 6 personas, S/ 180) y ' +
          'Box karaoke (previa reserva y disponibilidad, pago por consumo).',
        payment_methods: 'Efectivo y Yape (coordinar número o comprobante al WhatsApp 924 966 383).',
        house_rules:
          'Presentar DNI o pasaporte vigente al ingreso (solo mayores de edad). ' +
          'Estadía normal de 12 horas; estadía por horas (mínimo 2 horas) disponible solo en habitaciones Matrimoniales (201, 202 y 203). La habitación 204 (Doble) no se alquila por horas. ' +
          'Mantener volumen moderado en pasillos y respetar el descanso de otros huéspedes. ' +
          'Prohibido fumar dentro de las habitaciones. ' +
          'No se permiten fiestas en las habitaciones (disponible Box karaoke previa reserva). ' +
          'Cuidar tus pertenencias y responder por cualquier daño al mobiliario. ' +
          'Visitas adicionales o extensiones de estadía deben coordinarse previamente en recepción.',
        cancellation_policy: 'Para cambios o cancelaciones, avisar con anticipación al WhatsApp 924 966 383.',
        custom_notes:
          'Modalidades de hospedaje: ' +
          '- Habitaciones Matrimoniales 201, 202 y 203 (1 cama de 2 plazas): S/ 50 por estadía normal de 12 horas / S/ 40 por 2 horas (mínimo 2 horas). ' +
          '- Habitación Doble 204 (2 camas de 2 plazas): S/ 90 por estadía normal de 12 horas (NO se alquila por horas). ' +
          'Métodos de pago: Efectivo y Yape. ' +
          'Tour privado Circuito Laguna de Paca: 3 horas, hasta 6 personas, S/ 180 (coordinar fecha y hora). ' +
          'Box karaoke: previa reserva y sujeto a disponibilidad; pago por consumo.',
      };
      const insertSetting = this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');
      for (const [key, value] of Object.entries(defaults)) {
        insertSetting.run(key, value);
      }
    }

    const roomsCount = this.db.prepare('SELECT COUNT(*) AS count FROM rooms').get().count;
    if (roomsCount === 0) {
      const insertRoom = this.db.prepare(`
        INSERT INTO rooms (number, name, type, price_per_night, capacity, amenities, status)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      const commonAmenities = 'TV cable, baño privado, agua caliente, Wi-Fi, escritorio';
      const sampleRooms = [
        ['201', 'Matrimonial 1 (1 cama de 2 plazas)', 'Matrimonial', 50, 2, `${commonAmenities} · S/ 40 por 2 horas`, 'disponible'],
        ['202', 'Matrimonial 2 (1 cama de 2 plazas)', 'Matrimonial', 50, 2, `${commonAmenities} · S/ 40 por 2 horas`, 'disponible'],
        ['203', 'Matrimonial 3 (1 cama de 2 plazas)', 'Matrimonial', 50, 2, `${commonAmenities} · S/ 40 por 2 horas`, 'disponible'],
        ['204', 'Doble (2 camas de 2 plazas)', 'Doble', 90, 4, `${commonAmenities} · Solo estadía normal (no por horas)`, 'disponible'],
      ];
      for (const r of sampleRooms) {
        insertRoom.run(...r);
      }
    }
  }

  runTransaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  // ── Settings ────────────────────────────────────────────
  getSettings() {
    const rows = this.db.prepare('SELECT key, value FROM settings').all();
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  }

  updateSettings(patch) {
    const allowed = new Set([
      'name', 'city', 'address', 'phone', 'currency',
      'check_in_time', 'check_out_time', 'wifi_name', 'wifi_password',
      'breakfast_info', 'services', 'payment_methods', 'house_rules',
      'cancellation_policy', 'custom_notes',
    ]);
    const upsert = this.db.prepare(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `);
    this.runTransaction(() => {
      for (const [key, value] of Object.entries(patch || {})) {
        if (allowed.has(key) && value !== undefined && value !== null) {
          upsert.run(key, String(value).trim());
        }
      }
    });
    return this.getSettings();
  }

  // ── Rooms ───────────────────────────────────────────────
  listRooms() {
    return this.db.prepare('SELECT * FROM rooms ORDER BY number ASC').all();
  }

  getRoomByNumber(number) {
    return this.db.prepare('SELECT * FROM rooms WHERE number = ?').get(String(number).trim());
  }

  getRoomById(id) {
    return this.db.prepare('SELECT * FROM rooms WHERE id = ?').get(Number(id));
  }

  createRoom({ number, name, type, price_per_night, capacity, amenities = '', status = 'disponible' }) {
    const cleanNum = String(number || '').trim();
    const cleanName = String(name || '').trim();
    const cleanType = String(type || '').trim();
    const price = Number(price_per_night);
    const cap = Number(capacity);
    if (!cleanNum || !cleanName || !cleanType) {
      throw new Error('Número, nombre y tipo de habitación son obligatorios.');
    }
    if (!Number.isFinite(price) || price <= 0) {
      throw new Error('El precio por noche debe ser un número mayor que 0.');
    }
    if (!Number.isInteger(cap) || cap < 1) {
      throw new Error('La capacidad debe ser al menos 1 persona.');
    }
    if (!['disponible', 'ocupada', 'mantenimiento'].includes(status)) {
      throw new Error('Estado de habitación inválido.');
    }
    const info = this.db.prepare(`
      INSERT INTO rooms (number, name, type, price_per_night, capacity, amenities, status)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(cleanNum, cleanName, cleanType, price, cap, String(amenities).trim(), status);
    return this.getRoomById(info.lastInsertRowid);
  }

  updateRoom(id, patch) {
    const room = this.getRoomById(id);
    if (!room) throw new Error('Habitación no encontrada.');
    const next = {
      name: patch.name !== undefined ? String(patch.name).trim() : room.name,
      type: patch.type !== undefined ? String(patch.type).trim() : room.type,
      price_per_night: patch.price_per_night !== undefined ? Number(patch.price_per_night) : room.price_per_night,
      capacity: patch.capacity !== undefined ? Number(patch.capacity) : room.capacity,
      amenities: patch.amenities !== undefined ? String(patch.amenities).trim() : room.amenities,
      status: patch.status !== undefined ? String(patch.status).trim() : room.status,
    };
    if (!['disponible', 'ocupada', 'mantenimiento'].includes(next.status)) {
      throw new Error('Estado de habitación inválido.');
    }
    if (!Number.isFinite(next.price_per_night) || next.price_per_night <= 0) {
      throw new Error('El precio por noche debe ser mayor que 0.');
    }
    if (!Number.isInteger(next.capacity) || next.capacity < 1) {
      throw new Error('La capacidad debe ser al menos 1.');
    }
    this.db.prepare(`
      UPDATE rooms
      SET name = ?, type = ?, price_per_night = ?, capacity = ?, amenities = ?, status = ?
      WHERE id = ?
    `).run(next.name, next.type, next.price_per_night, next.capacity, next.amenities, next.status, room.id);
    return this.getRoomById(room.id);
  }

  // ── Availability & Reservations ─────────────────────────
  checkAvailability({ check_in, check_out, guests_count = 1, room_type = '' }) {
    if (!isValidIsoDate(check_in) || !isValidIsoDate(check_out)) {
      throw new Error('Las fechas deben estar en formato YYYY-MM-DD válido.');
    }
    const nights = diffNights(check_in, check_out);
    if (nights <= 0) {
      throw new Error('La fecha de salida (check_out) debe ser posterior a la fecha de entrada (check_in).');
    }
    const guests = Math.max(1, Number(guests_count) || 1);
    const params = [guests, check_out, check_in];
    let sql = `
      SELECT r.*
      FROM rooms r
      WHERE r.status != 'mantenimiento'
        AND r.capacity >= ?
        AND NOT EXISTS (
          SELECT 1 FROM reservations res
          WHERE res.room_id = r.id
            AND res.status IN ('confirmada', 'checked_in')
            AND res.check_in < ?
            AND res.check_out > ?
        )
    `;
    if (room_type && String(room_type).trim()) {
      sql += ' AND LOWER(r.type) LIKE ?';
      params.push(`%${String(room_type).trim().toLowerCase()}%`);
    }
    sql += ' ORDER BY r.price_per_night ASC, r.number ASC';
    const rooms = this.db.prepare(sql).all(...params);
    const settings = this.getSettings();
    return {
      check_in,
      check_out,
      nights,
      guests_count: guests,
      currency: settings.currency || 'S/',
      available_rooms: rooms.map((r) => ({
        ...r,
        total_price: Number((r.price_per_night * nights).toFixed(2)),
      })),
    };
  }

  createReservation({ room_number, guest_name, guest_phone, guest_dni = '', check_in, check_out, guests_count = 1, notes = '' }) {
    if (!isValidIsoDate(check_in) || !isValidIsoDate(check_out)) {
      throw new Error('Las fechas deben tener formato YYYY-MM-DD.');
    }
    const nights = diffNights(check_in, check_out);
    if (nights <= 0) {
      throw new Error('La fecha de check-out debe ser posterior al check-in.');
    }
    const cleanName = String(guest_name || '').trim();
    const cleanPhone = normalizePhone(guest_phone) || String(guest_phone || '').trim();
    const guests = Number(guests_count) || 1;
    if (!cleanName) throw new Error('El nombre del huésped es obligatorio.');
    if (!cleanPhone) throw new Error('El teléfono del huésped es obligatorio.');

    return this.runTransaction(() => {
      const room = this.getRoomByNumber(room_number);
      if (!room) throw new Error(`No existe la habitación ${room_number}.`);
      if (room.status === 'mantenimiento') {
        throw new Error(`La habitación ${room.number} está en mantenimiento.`);
      }
      if (guests < 1 || guests > room.capacity) {
        throw new Error(`La habitación ${room.number} tiene capacidad máxima para ${room.capacity} persona(s).`);
      }
      const conflict = this.db.prepare(`
        SELECT code, check_in, check_out FROM reservations
        WHERE room_id = ?
          AND status IN ('confirmada', 'checked_in')
          AND check_in < ?
          AND check_out > ?
        LIMIT 1
      `).get(room.id, check_out, check_in);
      if (conflict) {
        throw new Error(
          `La habitación ${room.number} ya está reservada del ${conflict.check_in} al ${conflict.check_out} (${conflict.code}).`
        );
      }

      let code = generateCode();
      while (this.db.prepare('SELECT 1 FROM reservations WHERE code = ?').get(code)) {
        code = generateCode();
      }
      const totalPrice = Number((room.price_per_night * nights).toFixed(2));
      this.db.prepare(`
        INSERT INTO reservations (
          code, room_id, guest_name, guest_phone, guest_dni,
          check_in, check_out, guests_count, nights, total_price,
          status, notes, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmada', ?, ?)
      `).run(
        code,
        room.id,
        cleanName,
        cleanPhone,
        String(guest_dni || '').trim(),
        check_in,
        check_out,
        guests,
        nights,
        totalPrice,
        String(notes || '').trim(),
        new Date().toISOString()
      );
      return this.getReservationByCode(code);
    });
  }

  _hydrateReservationSql() {
    return `
      SELECT res.*, r.number AS room_number, r.name AS room_name, r.type AS room_type, r.price_per_night
      FROM reservations res
      JOIN rooms r ON r.id = res.room_id
    `;
  }

  getReservationByCode(code) {
    const clean = String(code || '').trim().toUpperCase();
    return this.db.prepare(`${this._hydrateReservationSql()} WHERE UPPER(res.code) = ?`).get(clean);
  }

  listReservations({ status = '', limit = 100 } = {}) {
    const params = [];
    let sql = this._hydrateReservationSql();
    if (status && status !== 'todas') {
      sql += ' WHERE res.status = ?';
      params.push(status);
    }
    sql += ' ORDER BY res.check_in DESC, res.id DESC LIMIT ?';
    params.push(Math.min(500, Math.max(1, Number(limit) || 100)));
    return this.db.prepare(sql).all(...params);
  }

  findReservations(query, { restrictToPhone = '' } = {}) {
    const q = String(query || '').trim();
    const digits = normalizePhone(q);
    let sql = `${this._hydrateReservationSql()} WHERE 1=1`;
    const params = [];

    if (restrictToPhone) {
      sql += ' AND res.guest_phone = ?';
      params.push(normalizePhone(restrictToPhone));
    }

    if (q) {
      const clauses = ['UPPER(res.code) = ?', 'LOWER(res.guest_name) LIKE ?'];
      params.push(q.toUpperCase(), `%${q.toLowerCase()}%`);
      if (digits.length >= 4) {
        clauses.push('res.guest_phone LIKE ?');
        params.push(`%${digits}%`);
      }
      sql += ` AND (${clauses.join(' OR ')})`;
    }
    sql += ' ORDER BY res.check_in DESC LIMIT 10';
    return this.db.prepare(sql).all(...params);
  }

  checkIn(code) {
    return this.runTransaction(() => {
      const res = this.getReservationByCode(code);
      if (!res) throw new Error(`No se encontró la reserva ${code}.`);
      if (res.status !== 'confirmada') {
        throw new Error(`La reserva ${res.code} no puede hacer check-in porque está en estado "${res.status}".`);
      }
      const now = new Date().toISOString();
      this.db.prepare(`
        UPDATE reservations SET status = 'checked_in', checked_in_at = ? WHERE id = ?
      `).run(now, res.id);
      this.db.prepare(`UPDATE rooms SET status = 'ocupada' WHERE id = ?`).run(res.room_id);
      return this.getReservationByCode(res.code);
    });
  }

  checkOut(code) {
    return this.runTransaction(() => {
      const res = this.getReservationByCode(code);
      if (!res) throw new Error(`No se encontró la reserva ${code}.`);
      if (res.status !== 'checked_in') {
        throw new Error(`La reserva ${res.code} no puede hacer check-out porque está en estado "${res.status}".`);
      }
      const now = new Date().toISOString();
      this.db.prepare(`
        UPDATE reservations SET status = 'checked_out', checked_out_at = ? WHERE id = ?
      `).run(now, res.id);
      this.db.prepare(`UPDATE rooms SET status = 'disponible' WHERE id = ?`).run(res.room_id);
      return this.getReservationByCode(res.code);
    });
  }

  cancelReservation(code, { restrictToPhone = '' } = {}) {
    return this.runTransaction(() => {
      const res = this.getReservationByCode(code);
      if (!res) throw new Error(`No se encontró la reserva ${code}.`);
      if (restrictToPhone && normalizePhone(res.guest_phone) !== normalizePhone(restrictToPhone)) {
        throw new Error('Por seguridad, solo puedes cancelar reservas asociadas a tu propio número de WhatsApp.');
      }
      if (res.status !== 'confirmada') {
        throw new Error(`La reserva ${res.code} no se puede cancelar porque está en estado "${res.status}".`);
      }
      this.db.prepare(`UPDATE reservations SET status = 'cancelada' WHERE id = ?`).run(res.id);
      return this.getReservationByCode(res.code);
    });
  }

  getReceptionSummary(date = todayInTimezone(this.timezone)) {
    const rooms = this.listRooms();
    const arrivals = this.db.prepare(`
      ${this._hydrateReservationSql()}
      WHERE res.check_in = ? AND res.status = 'confirmada'
      ORDER BY r.number ASC
    `).all(date);
    const departures = this.db.prepare(`
      ${this._hydrateReservationSql()}
      WHERE res.check_out = ? AND res.status = 'checked_in'
      ORDER BY r.number ASC
    `).all(date);
    const activeStays = this.db.prepare(`
      ${this._hydrateReservationSql()}
      WHERE res.status = 'checked_in'
      ORDER BY r.number ASC
    `).all();
    const revenueUpcoming = this.db.prepare(`
      SELECT COALESCE(SUM(total_price), 0) AS total
      FROM reservations
      WHERE status IN ('confirmada', 'checked_in')
    `).get().total;

    return {
      date,
      total_rooms: rooms.length,
      available_now: rooms.filter((r) => r.status === 'disponible').length,
      occupied_now: rooms.filter((r) => r.status === 'ocupada').length,
      maintenance_now: rooms.filter((r) => r.status === 'mantenimiento').length,
      arrivals_today: arrivals,
      departures_today: departures,
      active_stays: activeStays,
      projected_revenue: Number(revenueUpcoming.toFixed(2)),
    };
  }

  // ── Conversations ───────────────────────────────────────
  getConversationHistory(phone, limit = 14) {
    const cleanPhone = normalizePhone(phone) || String(phone || 'web-guest');
    const rows = this.db.prepare(`
      SELECT role, text, created_at FROM (
        SELECT id, role, text, created_at
        FROM conversations
        WHERE phone = ?
        ORDER BY id DESC
        LIMIT ?
      ) sub
      ORDER BY id ASC
    `).all(cleanPhone, limit);
    return rows;
  }

  appendMessage(phone, role, text) {
    const cleanPhone = normalizePhone(phone) || String(phone || 'web-guest');
    this.db.prepare(`
      INSERT INTO conversations (phone, role, text, created_at)
      VALUES (?, ?, ?, ?)
    `).run(cleanPhone, role, String(text), new Date().toISOString());
  }

  clearConversation(phone) {
    const cleanPhone = normalizePhone(phone) || String(phone || 'web-guest');
    this.db.prepare('DELETE FROM conversations WHERE phone = ?').run(cleanPhone);
  }

  // ── Webhook Deduplication ───────────────────────────────
  markMessageProcessed(messageId) {
    if (!messageId) return true;
    const res = this.db.prepare(`
      INSERT OR IGNORE INTO processed_messages (message_id, processed_at)
      VALUES (?, ?)
    `).run(String(messageId), new Date().toISOString());
    return res.changes > 0;
  }
}
