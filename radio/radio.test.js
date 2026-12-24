'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, 'radio.js'), 'utf8');

// Carga radio.js como script clásico con un window falso.
function load(getGamepads) {
  const window = { navigator: getGamepads ? { getGamepads } : {} };
  new Function('window', source)(window);
  return window.Radio;
}

const pad = (index, extra) => ({
  index,
  id: 'FrSky Taranis Joystick',
  connected: true,
  axes: [0, -1, 1, 0.5],
  buttons: [{ value: 0, pressed: false }, { value: 1, pressed: true }],
  ...extra
});

test('expone la API en window.Radio', () => {
  assert.deepEqual(Object.keys(load()), ['list', 'read', 'normalize', 'csv']);
});

test('sin Gamepad API o bloqueada: lista vacía y read null', () => {
  const blocked = () => { throw new Error('SecurityError'); };
  for (const radio of [load(), load(blocked)]) {
    assert.deepEqual(radio.list(), []);
    assert.equal(radio.read(0), null);
  }
});

test('list y read, ignorando huecos y desconectados', () => {
  const radio = load(() => [null, pad(1), pad(2, { connected: false })]);
  assert.deepEqual(radio.list(), [{ index: 1, id: 'FrSky Taranis Joystick', axes: 4, buttons: 2, standard: false }]);
  assert.deepEqual(radio.read(1), { axes: [0, -1, 1, 0.5], buttons: [0, 1] });
  assert.equal(radio.read(0), null);
  assert.equal(radio.read(2), null);
});

test('read devuelve copias', () => {
  const original = pad(0);
  const radio = load(() => [original]);
  radio.read(0).axes[0] = 99;
  assert.equal(original.axes[0], 0);
});

test('hotplug: conectar y desconectar se refleja en la siguiente llamada', () => {
  let current = [null];
  const radio = load(() => current);
  assert.equal(radio.list().length, 0);
  current = [pad(0)];
  assert.equal(radio.list().length, 1);
  current = [null];
  assert.equal(radio.read(0), null);
});

test('normalize: extremos, centro asimétrico, recorte e inversión', () => {
  const { normalize } = load();
  assert.equal(normalize(-1, -1, 0, 1, false, 0), -1);
  assert.equal(normalize(0, -1, 0, 1, false, 0), 0);
  assert.equal(normalize(1, -1, 0, 1, false, 0), 1);
  assert.ok(Math.abs(normalize(0.6, -0.8, 0.2, 1, false, 0) - 0.5) < 1e-12);
  assert.ok(Math.abs(normalize(-0.3, -0.8, 0.2, 1, false, 0) + 0.5) < 1e-12);
  assert.equal(normalize(5, -1, 0, 1, false, 0), 1);
  assert.equal(normalize(-5, -1, 0, 1, false, 0), -1);
  assert.equal(normalize(0.5, -1, 0, 1, true, 0), -0.5);
});

test('normalize: zona muerta continua', () => {
  const { normalize } = load();
  assert.equal(normalize(0.1, -1, 0, 1, false, 0.1), 0);
  assert.equal(normalize(-0.05, -1, 0, 1, true, 0.1), 0);
  assert.ok(normalize(0.1001, -1, 0, 1, false, 0.1) < 0.001);
  assert.ok(Math.abs(normalize(0.55, -1, 0, 1, false, 0.1) - 0.5) < 1e-12);
  assert.equal(normalize(1, -1, 0, 1, false, 0.1), 1);
  assert.equal(normalize(1, -1, 0, 1, false, 1), 0);
});

test('normalize: entradas o calibración no válidas dan 0', () => {
  const { normalize } = load();
  assert.equal(normalize(NaN, -1, 0, 1, false, 0), 0);
  assert.equal(normalize(undefined, -1, 0, 1, false, 0), 0);
  assert.equal(normalize(0.5, 1, 0, -1, false, 0), 0);
  assert.equal(normalize(0.5, -1, 0, 0, false, 0), 0);
});

test('csv: cabecera, redondeo y sin notación exponencial', () => {
  const { csv } = load();
  assert.equal(
    csv([[1e-7, 1000, 1500, 2000, 1234.56789], [0.02, 1500, 1500, 1500, 1000]]),
    'time,roll,pitch,yaw,throttle\n0,1000,1500,2000,1234.568\n0.02,1500,1500,1500,1000\n'
  );
  assert.equal(csv([]), 'time,roll,pitch,yaw,throttle\n');
});

test('csv: rechaza filas no válidas', () => {
  const { csv } = load();
  assert.throws(() => csv(null), TypeError);
  assert.throws(() => csv([[0, 1500, 1500, 1500]]), TypeError);
  assert.throws(() => csv([[-1, 1500, 1500, 1500, 1500]]), RangeError);
  assert.throws(() => csv([[0, 999, 1500, 1500, 1500]]), RangeError);
  assert.throws(() => csv([[0, 1500, 2001, 1500, 1500]]), RangeError);
  assert.throws(() => csv([[0, 1500, 1500, NaN, 1500]]), RangeError);
  assert.throws(() => csv([[0, 1500, 1500, 1500, '1500']]), RangeError);
  assert.throws(() => csv([[0, 1500, , 1500, 1500]]), RangeError);
});
