import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const Core = require('../js/parking-core.js');

test('Mapeo exacto de pines del código Arduino actualizado', () => {
  assert.equal(Core.ARDUINO_SPOTS.length, 4);
  assert.deepEqual(Core.ARDUINO_SPOTS[0], { id: 1, codigo: 'C1', nombre: 'Cajón 1', pin_sensor: 2, pin_verde: 3, pin_rojo: 4 });
  assert.deepEqual(Core.ARDUINO_SPOTS[1], { id: 2, codigo: 'C2', nombre: 'Cajón 2', pin_sensor: 5, pin_verde: 6, pin_rojo: 7 });
  assert.deepEqual(Core.ARDUINO_SPOTS[2], { id: 3, codigo: 'C3', nombre: 'Cajón 3', pin_sensor: 8, pin_verde: 9, pin_rojo: 10 });
  assert.deepEqual(Core.ARDUINO_SPOTS[3], { id: 4, codigo: 'C4', nombre: 'Cajón 4', pin_sensor: 11, pin_verde: 12, pin_rojo: 13 });
});

test('Parseo de líneas del Monitor Serial Arduino', () => {
  const parsed = Core.parseArduinoSerialLine('C1: OCUPADO | C2: LIBRE | C3: OCUPADO | C4: LIBRE');
  assert.deepEqual(parsed, { 1: true, 2: false, 3: true, 4: false });

  const numeric = Core.parseArduinoSerialLine('c1:1 | c2:0 | c3:0 | c4:1');
  assert.deepEqual(numeric, { 1: true, 2: false, 3: false, 4: true });

  assert.equal(Core.parseArduinoSerialLine('Sistema iniciado'), null);
});

test('Cálculo de tarifa $50 MXN/hora en todas las modalidades', () => {
  assert.equal(Core.calculateFee(0, 50, 'proporcional').amount, 0);
  assert.equal(Core.calculateFee(900, 50, 'proporcional').amount, 12.5);
  assert.equal(Core.calculateFee(1800, 50, 'proporcional').amount, 25);
  assert.equal(Core.calculateFee(3600, 50, 'proporcional').amount, 50);
  assert.equal(Core.calculateFee(60, 50, 'proporcional').amount, 0.83);

  assert.equal(Core.calculateFee(10, 50, 'hora_iniciada').amount, 50);
  assert.equal(Core.calculateFee(3601, 50, 'hora_iniciada').amount, 100);

  assert.equal(Core.calculateFee(60, 50, 'demo_acelerado').amount, 50);
  assert.equal(Core.calculateFee(30, 50, 'demo_acelerado').amount, 25);
});

test('Máquina de estados: entrada -> salida pagada sin alerta', () => {
  const spot = { id: 1, nombre: 'Cajón 1', ocupado: false };
  const enter = Core.evaluateSensorTransition({
    spot,
    activeSession: null,
    occupiedNow: true,
    nowIso: '2026-12-01T20:00:00.000Z',
    config: { tarifa_hora: 50, modo_cobro: 'proporcional' }
  });
  assert.equal(enter.action, 'ENTER');
  assert.equal(enter.spotPatch.ocupado, true);
  assert.equal(enter.session.estado, 'activo');

  const paidSession = {
    ...enter.session,
    pagado: true,
    estado: 'pagado_en_cajon',
    tiempo_segundos: 1800,
    monto_pagado: 25
  };

  const exitPaid = Core.evaluateSensorTransition({
    spot: { ...spot, ocupado: true, sesion_actual_id: paidSession.id },
    activeSession: paidSession,
    occupiedNow: false,
    nowIso: '2026-12-01T20:30:00.000Z',
    config: { tarifa_hora: 50, modo_cobro: 'proporcional' }
  });
  assert.equal(exitPaid.action, 'EXIT_PAID');
  assert.equal(exitPaid.sessionPatch.estado, 'completado');
  assert.equal(exitPaid.alert, undefined);
});

test('Máquina de estados: salida sin pagar dispara alerta de evasión', () => {
  const session = {
    id: 'sess-evasion-1',
    cajon_id: 2,
    estado: 'activo',
    hora_entrada: '2026-12-01T20:00:00.000Z',
    tarifa_hora: 50,
    modo_cobro: 'proporcional',
    pagado: false
  };

  const exitUnpaid = Core.evaluateSensorTransition({
    spot: { id: 2, nombre: 'Cajón 2', ocupado: true, sesion_actual_id: session.id },
    activeSession: session,
    occupiedNow: false,
    nowIso: '2026-12-01T20:30:00.000Z',
    config: { tarifa_hora: 50, modo_cobro: 'proporcional' }
  });

  assert.equal(exitUnpaid.action, 'EXIT_UNPAID_ALERT');
  assert.equal(exitUnpaid.sessionPatch.estado, 'sin_pagar');
  assert.equal(exitUnpaid.sessionPatch.tiempo_segundos, 1800);
  assert.equal(exitUnpaid.sessionPatch.monto_calculado, 25);
  assert.equal(exitUnpaid.alert.tipo, 'salida_sin_pago');
  assert.equal(exitUnpaid.alert.cajon_id, 2);
  assert.equal(exitUnpaid.alert.monto_adeudado, 25);
  assert.equal(exitUnpaid.alert.atendida, false);
});

test('Hash SHA-256 de contraseña admin por defecto coincide con schema SQL', async () => {
  const hash = await Core.sha256Hex('admin123');
  assert.equal(hash, '240be518fabd2724ddb6f04eeb1da5967448d7e831c08c8fa822809f74c720a9');
});

test('Formateo de duración y generación SVG de folio', () => {
  const d = Core.formatDuration(3665);
  assert.equal(d.hhmmss, '01:01:05');
  assert.equal(d.human, '1 h 1 min 5 seg');
  const svg = Core.buildFolioMatrixSvg('SP-C1-203000-123');
  assert.ok(svg.startsWith('<svg '));
  assert.ok(svg.includes('SP-C1-203000-123'));
});
