import { normalizePhone, todayInTimezone } from './config.js';

export const TOOL_DECLARATIONS = [
  {
    name: 'get_lodging_info',
    description:
      'Obtiene la información oficial del hospedaje: nombre, ciudad, dirección, horarios de check-in y check-out, Wi-Fi, desayuno, servicios, reglas, métodos de pago, política de cancelación y lista de habitaciones con tarifas por noche.',
    parameters: {
      type: 'OBJECT',
      properties: {},
    },
  },
  {
    name: 'check_availability',
    description:
      'Consulta qué habitaciones están disponibles entre dos fechas y para cierta cantidad de huéspedes. Calcula también el total por las noches solicitadas.',
    parameters: {
      type: 'OBJECT',
      properties: {
        check_in: {
          type: 'STRING',
          description: 'Fecha de entrada en formato YYYY-MM-DD',
        },
        check_out: {
          type: 'STRING',
          description: 'Fecha de salida en formato YYYY-MM-DD (debe ser posterior a check_in)',
        },
        guests_count: {
          type: 'INTEGER',
          description: 'Número de huéspedes (por defecto 1)',
        },
        room_type: {
          type: 'STRING',
          description: 'Filtro opcional de tipo: Simple, Matrimonial, Doble, Triple o Suite',
        },
      },
      required: ['check_in', 'check_out'],
    },
  },
  {
    name: 'create_reservation',
    description:
      'Crea una reserva confirmada. Llama primero a check_availability para ofrecer opciones reales y confirma nombre completo y fechas con el huésped antes de reservar.',
    parameters: {
      type: 'OBJECT',
      properties: {
        room_number: {
          type: 'STRING',
          description: 'Número de habitación elegida (ej. "202")',
        },
        guest_name: {
          type: 'STRING',
          description: 'Nombre completo del huésped',
        },
        guest_phone: {
          type: 'STRING',
          description: 'Número de teléfono del huésped. Si no lo indicó, usa el número actual de WhatsApp.',
        },
        guest_dni: {
          type: 'STRING',
          description: 'DNI o pasaporte del huésped (opcional)',
        },
        check_in: {
          type: 'STRING',
          description: 'Fecha de entrada en formato YYYY-MM-DD',
        },
        check_out: {
          type: 'STRING',
          description: 'Fecha de salida en formato YYYY-MM-DD',
        },
        guests_count: {
          type: 'INTEGER',
          description: 'Cantidad de huéspedes',
        },
        notes: {
          type: 'STRING',
          description: 'Notas opcionales (hora estimada de llegada, cama adicional, etc.)',
        },
      },
      required: ['room_number', 'guest_name', 'check_in', 'check_out', 'guests_count'],
    },
  },
  {
    name: 'find_reservation',
    description:
      'Busca reservas por código (ej. RES-AB12), nombre o teléfono. En modo huésped solo muestra las reservas del propio número.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: {
          type: 'STRING',
          description: 'Código de reserva, nombre o teléfono. Vacío para listar las reservas del huésped actual.',
        },
      },
    },
  },
  {
    name: 'cancel_reservation',
    description: 'Cancela una reserva confirmada usando su código (ej. RES-AB12).',
    parameters: {
      type: 'OBJECT',
      properties: {
        code: {
          type: 'STRING',
          description: 'Código de la reserva a cancelar',
        },
      },
      required: ['code'],
    },
  },
  {
    name: 'check_in_guest',
    description: 'SOLO ADMINISTRADOR: registra el check-in de una reserva confirmada y marca la habitación como ocupada.',
    parameters: {
      type: 'OBJECT',
      properties: {
        code: {
          type: 'STRING',
          description: 'Código de la reserva (ej. RES-DEMO)',
        },
      },
      required: ['code'],
    },
  },
  {
    name: 'check_out_guest',
    description: 'SOLO ADMINISTRADOR: registra el check-out de una reserva activa y libera la habitación.',
    parameters: {
      type: 'OBJECT',
      properties: {
        code: {
          type: 'STRING',
          description: 'Código de la reserva (ej. RES-DEMO)',
        },
      },
      required: ['code'],
    },
  },
  {
    name: 'get_reception_summary',
    description: 'SOLO ADMINISTRADOR: muestra el resumen operativo de recepción (llegadas de hoy, salidas, ocupación actual, habitaciones libres e ingresos proyectados).',
    parameters: {
      type: 'OBJECT',
      properties: {
        date: {
          type: 'STRING',
          description: 'Fecha en formato YYYY-MM-DD (opcional, por defecto hoy)',
        },
      },
    },
  },
];

export function executeTool(name, args = {}, context) {
  const { db, phone, isAdmin, timezone } = context;

  try {
    switch (name) {
      case 'get_lodging_info': {
        const settings = db.getSettings();
        const rooms = db.listRooms();
        // Do not leak Wi-Fi password to non-guests? Wait: user asked for Wi-Fi FAQ for guests, so keep it clearly included.
        return {
          ok: true,
          settings,
          rooms: rooms.map((r) => ({
            number: r.number,
            name: r.name,
            type: r.type,
            price_per_night: r.price_per_night,
            capacity: r.capacity,
            amenities: r.amenities,
            status: isAdmin ? r.status : undefined,
          })),
        };
      }

      case 'check_availability': {
        const result = db.checkAvailability({
          check_in: args.check_in,
          check_out: args.check_out,
          guests_count: args.guests_count,
          room_type: args.room_type,
        });
        return { ok: true, ...result };
      }

      case 'create_reservation': {
        const guestPhone = isAdmin
          ? (args.guest_phone || phone)
          : (phone || args.guest_phone);
        const reservation = db.createReservation({
          room_number: args.room_number,
          guest_name: args.guest_name,
          guest_phone: guestPhone,
          guest_dni: args.guest_dni || '',
          check_in: args.check_in,
          check_out: args.check_out,
          guests_count: args.guests_count,
          notes: args.notes || '',
        });
        const settings = db.getSettings();
        return {
          ok: true,
          currency: settings.currency || 'S/',
          reservation,
        };
      }

      case 'find_reservation': {
        const results = db.findReservations(args.query || '', {
          restrictToPhone: isAdmin ? '' : normalizePhone(phone),
        });
        return { ok: true, count: results.length, reservations: results };
      }

      case 'cancel_reservation': {
        const reservation = db.cancelReservation(args.code, {
          restrictToPhone: isAdmin ? '' : normalizePhone(phone),
        });
        return { ok: true, reservation };
      }

      case 'check_in_guest': {
        if (!isAdmin) {
          return {
            ok: false,
            error: 'Esta acción requiere permisos de administrador/recepción.',
          };
        }
        const reservation = db.checkIn(args.code);
        return { ok: true, reservation };
      }

      case 'check_out_guest': {
        if (!isAdmin) {
          return {
            ok: false,
            error: 'Esta acción requiere permisos de administrador/recepción.',
          };
        }
        const reservation = db.checkOut(args.code);
        return { ok: true, reservation };
      }

      case 'get_reception_summary': {
        if (!isAdmin) {
          return {
            ok: false,
            error: 'El resumen global de recepción solo está disponible para administradores.',
          };
        }
        const summary = db.getReceptionSummary(args.date || todayInTimezone(timezone));
        const settings = db.getSettings();
        return { ok: true, currency: settings.currency || 'S/', ...summary };
      }

      default:
        return { ok: false, error: `Herramienta desconocida: ${name}` };
    }
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}
