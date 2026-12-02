/**
 * Puente Serial Node.js -> Supabase (alternativa multiplataforma sin modificar el .ino).
 * Uso:
 *   npm install serialport @serialport/parser-readline
 *   node bridge/arduino-bridge.mjs COM3
 *
 * También permite probar con stdin enviando líneas como:
 *   echo "C1: OCUPADO | C2: LIBRE | C3: LIBRE | C4: LIBRE" | node bridge/arduino-bridge.mjs --stdin
 */
import readline from 'node:readline';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { DEFAULT_APP_CONFIG } = require('../js/config.js');
const Core = require('../js/parking-core.js');

const SUPABASE_URL = process.env.SUPABASE_URL || DEFAULT_APP_CONFIG.supabaseUrl;
const SUPABASE_KEY = process.env.SUPABASE_KEY || DEFAULT_APP_CONFIG.supabaseKey;

const headers = {
  apikey: SUPABASE_KEY,
  Authorization: `Bearer ${SUPABASE_KEY}`,
  'Content-Type': 'application/json',
  Prefer: 'return=representation'
};

async function sbFetch(method, path, body = null) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`Supabase ${method} ${path} -> ${res.status}: ${txt}`);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

const lastStates = new Map();

async function loadInitialState() {
  const spots = await sbFetch('GET', 'parking_spots?order=id.asc');
  for (const sp of spots) {
    lastStates.set(Number(sp.id), Boolean(sp.ocupado));
  }
}

async function processLine(rawLine) {
  const parsed = Core.parseArduinoSerialLine(rawLine);
  if (!parsed || Object.keys(parsed).length < 4) return;

  const nowIso = new Date().toISOString();
  for (const idStr of Object.keys(parsed)) {
    const spotId = Number(idStr);
    const isOccupied = Boolean(parsed[spotId]);
    if (lastStates.get(spotId) === isOccupied) continue;

    lastStates.set(spotId, isOccupied);
    const [spot] = await sbFetch('GET', `parking_spots?id=eq.${spotId}`);
    if (!spot || Boolean(spot.ocupado) === isOccupied) continue;

    const cfgRows = await sbFetch('GET', 'parking_config?id=eq.1');
    const cfg = cfgRows[0] || DEFAULT_APP_CONFIG;

    let activeSession = null;
    if (spot.sesion_actual_id) {
      const sRows = await sbFetch('GET', `parking_sessions?id=eq.${spot.sesion_actual_id}`);
      activeSession = sRows[0] || null;
    }

    const transition = Core.evaluateSensorTransition({
      spot,
      activeSession,
      occupiedNow: isOccupied,
      nowIso,
      config: cfg,
      source: 'arduino_bridge_node'
    });

    if (transition.action === 'ENTER') {
      await sbFetch('POST', 'parking_sessions', transition.session);
      await sbFetch('PATCH', `parking_spots?id=eq.${spotId}`, transition.spotPatch);
      console.log(`[${nowIso}] ENTRADA Cajón ${spotId} (${transition.session.folio})`);
    } else if (transition.action === 'EXIT_PAID' || transition.action === 'EXIT_UNPAID_ALERT') {
      const updated = await sbFetch(
        'PATCH',
        `parking_sessions?id=eq.${activeSession.id}&estado=in.(activo,pagado_en_cajon)`,
        transition.sessionPatch
      );
      await sbFetch('PATCH', `parking_spots?id=eq.${spotId}`, transition.spotPatch);
      if (transition.action === 'EXIT_UNPAID_ALERT' && updated?.length > 0) {
        await sbFetch('POST', 'parking_alerts', transition.alert);
        console.error(`[${nowIso}] ¡ALERTA! Cajón ${spotId} salió SIN PAGAR ($${transition.alert.monto_adeudado})`);
      } else {
        console.log(`[${nowIso}] SALIDA PAGADA Cajón ${spotId}`);
      }
    } else if (transition.action === 'RESET_FREE') {
      await sbFetch('PATCH', `parking_spots?id=eq.${spotId}`, transition.spotPatch);
    }
  }
}

async function syncActiveCycle() {
  try {
    const nowIso = new Date().toISOString();
    const active = await sbFetch('GET', 'parking_sessions?estado=eq.activo&pagado=eq.false');
    for (const sess of active) {
      const secs = Core.computeElapsedSeconds(sess.hora_entrada, nowIso);
      const fee = Core.calculateFee(secs, sess.tarifa_hora, sess.modo_cobro);
      await sbFetch('PATCH', `parking_sessions?id=eq.${sess.id}&estado=eq.activo`, {
        tiempo_segundos: secs,
        monto_calculado: fee.amount,
        updated_at: nowIso
      });
    }
  } catch (err) {
    console.warn('Error ciclo activo:', err.message);
  }
}

async function main() {
  const arg = process.argv[2];
  await loadInitialState();
  setInterval(syncActiveCycle, 3000);

  if (arg === '--stdin' || !arg) {
    console.log('Modo stdin activo. Envía líneas "C1: OCUPADO | C2: LIBRE | C3: LIBRE | C4: LIBRE"...');
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => processLine(line).catch((e) => console.error(e.message)));
    return;
  }

  const { SerialPort } = require('serialport');
  const { ReadlineParser } = require('@serialport/parser-readline');
  const port = new SerialPort({ path: arg, baudRate: 9600 });
  const parser = port.pipe(new ReadlineParser({ delimiter: '\n' }));

  port.on('open', () => console.log(`Arduino conectado en ${arg} (9600 baudios)`));
  parser.on('data', (line) => processLine(line).catch((e) => console.error(e.message)));
}

main().catch((err) => {
  console.error('Error fatal en puente:', err.message);
  process.exit(1);
});
