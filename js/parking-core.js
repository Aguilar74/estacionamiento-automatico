/**
 * Lógica pura del sistema SmartPark Automático IoT.
 * Compatible con navegador (window.ParkingCore) y Node.js (pruebas unitarias y puente serial).
 */
(function (globalScope) {
  const ARDUINO_SPOTS = [
    { id: 1, codigo: 'C1', nombre: 'Cajón 1', pin_sensor: 2, pin_verde: 4, pin_rojo: 5 },
    { id: 2, codigo: 'C2', nombre: 'Cajón 2', pin_sensor: 3, pin_verde: 6, pin_rojo: 7 },
    { id: 3, codigo: 'C3', nombre: 'Cajón 3', pin_sensor: 8, pin_verde: 9, pin_rojo: 10 },
    { id: 4, codigo: 'C4', nombre: 'Cajón 4', pin_sensor: 11, pin_verde: 12, pin_rojo: 13 }
  ];

  const BILLING_MODES = {
    proporcional: {
      id: 'proporcional',
      label: 'Proporcional exacto ($50/hr)',
      description: 'Cobra exactamente el tiempo transcurrido por segundo ($0.83/min aprox.).'
    },
    hora_iniciada: {
      id: 'hora_iniciada',
      label: 'Por hora iniciada ($50/hr)',
      description: 'Cobra $50 MXN por cada hora o fracción iniciada desde el ingreso.'
    },
    demo_acelerado: {
      id: 'demo_acelerado',
      label: 'Demo Maqueta (1 min = 1 hora)',
      description: 'Ideal para exposiciones: cada minuto real equivale a 1 hora ($50 MXN).'
    }
  };

  function roundCurrency(value) {
    return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
  }

  /**
   * Calcula el monto a cobrar según segundos transcurridos, tarifa por hora y modo.
   */
  function calculateFee(seconds, hourlyRate = 50, mode = 'proporcional') {
    const safeSeconds = Math.max(0, Math.floor(Number(seconds) || 0));
    const safeRate = Math.max(0, Number(hourlyRate) || 50);
    const activeMode = BILLING_MODES[mode] ? mode : 'proporcional';

    let amount = 0;
    if (safeSeconds > 0) {
      if (activeMode === 'hora_iniciada') {
        const startedHours = Math.max(1, Math.ceil(safeSeconds / 3600));
        amount = roundCurrency(startedHours * safeRate);
      } else if (activeMode === 'demo_acelerado') {
        amount = roundCurrency((safeSeconds / 60) * safeRate);
      } else {
        amount = roundCurrency((safeSeconds / 3600) * safeRate);
      }
    }

    return {
      amount,
      hourlyRate: safeRate,
      mode: activeMode,
      modeLabel: BILLING_MODES[activeMode].label,
      ratePerMinute: roundCurrency(safeRate / 60)
    };
  }

  /**
   * Calcula los segundos transcurridos entre dos fechas ISO.
   */
  function computeElapsedSeconds(startIso, endIsoOrMs = Date.now()) {
    if (!startIso) return 0;
    const startMs = Date.parse(startIso);
    const endMs = typeof endIsoOrMs === 'number' ? endIsoOrMs : Date.parse(endIsoOrMs);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return 0;
    return Math.max(0, Math.floor((endMs - startMs) / 1000));
  }

  /**
   * Formatea segundos a HH:MM:SS y texto legible en español.
   */
  function formatDuration(totalSeconds) {
    const secs = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const hours = Math.floor(secs / 3600);
    const minutes = Math.floor((secs % 3600) / 60);
    const remainingSecs = secs % 60;

    const pad = (n) => String(n).padStart(2, '0');
    const hhmmss = `${pad(hours)}:${pad(minutes)}:${pad(remainingSecs)}`;

    const parts = [];
    if (hours > 0) parts.push(`${hours} h`);
    if (minutes > 0 || hours > 0) parts.push(`${minutes} min`);
    parts.push(`${remainingSecs} seg`);

    return {
      hhmmss,
      human: parts.join(' '),
      hours,
      minutes,
      seconds: remainingSecs
    };
  }

  function formatCurrency(amount, currency = 'MXN') {
    const val = Number(amount) || 0;
    return `$${val.toLocaleString('es-MX', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    })} ${currency}`;
  }

  function formatDateTime(isoString) {
    if (!isoString) return '—';
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('es-MX', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    });
  }

  function formatTimeOnly(isoString) {
    if (!isoString) return '—';
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleTimeString('es-MX', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    });
  }

  function generateFolio(cajonId, now = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    const timePart = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const randPart = String(Math.floor(100 + Math.random() * 900));
    return `SP-C${cajonId}-${timePart}-${randPart}`;
  }

  function createUuid() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
      const r = (Math.random() * 16) | 0;
      const v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }

  /**
   * Parsea una línea del Monitor Serial del código Arduino sin modificarlo:
   * Ejemplo real del Arduino: "C1: OCUPADO | C2: LIBRE | C3: LIBRE | C4: OCUPADO"
   * También tolera "C1: 1 | C2: 0..."
   */
  function parseArduinoSerialLine(rawLine) {
    if (typeof rawLine !== 'string') return null;
    const line = rawLine.trim().toUpperCase();
    if (!line) return null;

    const regex = /C([1-4])\s*:\s*(OCUPADO|LIBRE|1|0)/g;
    const states = {};
    let match;
    let count = 0;

    while ((match = regex.exec(line)) !== null) {
      const spotId = Number(match[1]);
      const token = match[2];
      states[spotId] = token === 'OCUPADO' || token === '1';
      count++;
    }

    return count > 0 ? states : null;
  }

  /**
   * Máquina de estados pura para transiciones de sensor (0 <-> 1) por cajón.
   * Detecta entrada, salida pagada y evasión ("se fue sin pagar").
   */
  function evaluateSensorTransition({
    spot,
    activeSession,
    occupiedNow,
    nowIso = new Date().toISOString(),
    config = {},
    source = 'arduino_serial'
  }) {
    const wasOccupied = Boolean(spot && spot.ocupado);
    const isOccupied = Boolean(occupiedNow);
    const hourlyRate = Number(config.tarifa_hora || config.tarifaHoraDefault || 50);
    const billingMode = config.modo_cobro || config.modoCobroDefault || 'proporcional';

    // Sin cambio de estado físico
    if (wasOccupied === isOccupied) {
      return { action: 'NOOP' };
    }

    // Flanco de subida: LIBRE (0) -> OCUPADO (1)
    if (!wasOccupied && isOccupied) {
      const nowDate = new Date(nowIso);
      const newSession = {
        id: createUuid(),
        folio: generateFolio(spot.id, nowDate),
        cajon_id: spot.id,
        estado: 'activo',
        hora_entrada: nowIso,
        hora_pago: null,
        hora_salida: null,
        tiempo_segundos: 0,
        tarifa_hora: hourlyRate,
        modo_cobro: billingMode,
        monto_calculado: 0,
        monto_pagado: 0,
        pagado: false,
        metodo_pago: null,
        placa_referencia: '',
        origen_sensor: source,
        created_at: nowIso,
        updated_at: nowIso
      };

      return {
        action: 'ENTER',
        session: newSession,
        spotPatch: {
          ocupado: true,
          sesion_actual_id: newSession.id,
          ultimo_cambio: nowIso,
          ultimo_pulso: nowIso,
          origen_actualizacion: source
        }
      };
    }

    // Flanco de bajada: OCUPADO (1) -> LIBRE (0)
    if (wasOccupied && !isOccupied) {
      if (!activeSession) {
        return {
          action: 'RESET_FREE',
          spotPatch: {
            ocupado: false,
            sesion_actual_id: null,
            ultimo_cambio: nowIso,
            ultimo_pulso: nowIso,
            origen_actualizacion: source
          }
        };
      }

      const finalSeconds = computeElapsedSeconds(activeSession.hora_entrada, nowIso);

      // Caso A: El conductor pagó antes de retirar el vehículo
      if (activeSession.pagado) {
        const finalDuration = activeSession.tiempo_segundos > 0
          ? activeSession.tiempo_segundos
          : finalSeconds;

        return {
          action: 'EXIT_PAID',
          sessionPatch: {
            estado: 'completado',
            hora_salida: nowIso,
            tiempo_segundos: finalDuration,
            updated_at: nowIso
          },
          spotPatch: {
            ocupado: false,
            sesion_actual_id: null,
            ultimo_cambio: nowIso,
            ultimo_pulso: nowIso,
            origen_actualizacion: source
          }
        };
      }

      // Caso B: ¡EVASIÓN! El sensor volvió a 0 sin haberse registrado el pago
      const fee = calculateFee(
        finalSeconds,
        activeSession.tarifa_hora || hourlyRate,
        activeSession.modo_cobro || billingMode
      );
      const durText = formatDuration(finalSeconds).human;

      return {
        action: 'EXIT_UNPAID_ALERT',
        sessionPatch: {
          estado: 'sin_pagar',
          hora_salida: nowIso,
          tiempo_segundos: finalSeconds,
          monto_calculado: fee.amount,
          updated_at: nowIso
        },
        spotPatch: {
          ocupado: false,
          sesion_actual_id: null,
          ultimo_cambio: nowIso,
          ultimo_pulso: nowIso,
          origen_actualizacion: source
        },
        alert: {
          id: createUuid(),
          session_id: activeSession.id,
          cajon_id: spot.id,
          tipo: 'salida_sin_pago',
          titulo: `¡ALERTA! Vehículo salió del Cajón ${spot.id} sin pagar`,
          mensaje: `El sensor del ${spot.nombre || 'Cajón ' + spot.id} pasó a LIBRE (0) sin pago registrado. Entrada: ${formatTimeOnly(activeSession.hora_entrada)} | Salida: ${formatTimeOnly(nowIso)} | Estancia: ${durText} | Adeudo: ${formatCurrency(fee.amount)}.`,
          hora_entrada: activeSession.hora_entrada,
          hora_salida: nowIso,
          tiempo_segundos: finalSeconds,
          monto_adeudado: fee.amount,
          atendida: false,
          atendida_por: null,
          atendida_en: null,
          resolucion: null,
          created_at: nowIso
        }
      };
    }

    return { action: 'NOOP' };
  }

  /**
   * Genera un código matriz visual determinístico en SVG para el comprobante digital.
   */
  function buildFolioMatrixSvg(folioText) {
    const size = 13;
    let seed = 2166136261;
    const text = String(folioText || 'SMARTPARK');
    for (let i = 0; i < text.length; i++) {
      seed ^= text.charCodeAt(i);
      seed = Math.imul(seed, 16777619);
    }

    const cells = [];
    const isFinder = (r, c) =>
      (r < 4 && c < 4) ||
      (r < 4 && c >= size - 4) ||
      (r >= size - 4 && c < 4);

    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        let on = false;
        if (isFinder(r, c)) {
          const lr = r >= size - 4 ? r - (size - 4) : r;
          const lc = c >= size - 4 ? c - (size - 4) : c;
          on = lr === 0 || lr === 3 || lc === 0 || lc === 3 || (lr >= 1 && lr <= 2 && lc >= 1 && lc <= 2 && !(lr === 1 && lc === 2));
        } else {
          seed ^= (r * 31 + c * 17);
          seed = Math.imul(seed, 16777619);
          on = (seed & 3) === 0 || (seed & 7) === 3;
        }
        if (on) {
          cells.push(`<rect x="${c * 10 + 10}" y="${r * 10 + 10}" width="9" height="9" rx="1.5" fill="#0f172a"/>`);
        }
      }
    }

    const total = size * 10 + 20;
    return `<svg viewBox="0 0 ${total} ${total}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Código digital ${text}"><rect width="${total}" height="${total}" rx="12" fill="#ffffff"/>${cells.join('')}</svg>`;
  }

  async function sha256Hex(text) {
    const clean = String(text || '');
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
      const data = new TextEncoder().encode(clean);
      const hashBuffer = await crypto.subtle.digest('SHA-256', data);
      return Array.from(new Uint8Array(hashBuffer))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
    // Fallback para entornos Node sin WebCrypto global
    if (typeof require === 'function') {
      const nodeCrypto = require('crypto');
      return nodeCrypto.createHash('sha256').update(clean).digest('hex');
    }
    throw new Error('SHA-256 no disponible en este entorno');
  }

  const exported = {
    ARDUINO_SPOTS,
    BILLING_MODES,
    roundCurrency,
    calculateFee,
    computeElapsedSeconds,
    formatDuration,
    formatCurrency,
    formatDateTime,
    formatTimeOnly,
    generateFolio,
    createUuid,
    parseArduinoSerialLine,
    evaluateSensorTransition,
    buildFolioMatrixSvg,
    sha256Hex
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = exported;
  }
  if (globalScope) {
    globalScope.ParkingCore = exported;
  }
})(typeof window !== 'undefined' ? window : globalThis);
