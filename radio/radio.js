/* radio.js: entrada de emisoras USB y mandos (Gamepad API) para FPVI.
 * Script clásico, sin dependencias. Expone window.Radio. Ver README.md. */
(function (root) {
  'use strict';

  var CSV_HEADER = 'time,roll,pitch,yaw,throttle';

  // Se consulta en cada llamada, sin caché: así el hotplug funciona solo.
  function pads() {
    var nav = root.navigator;
    if (!nav || typeof nav.getGamepads !== 'function') return [];
    try {
      return Array.from(nav.getGamepads() || []).filter(function (p) {
        return p && p.connected !== false;
      });
    } catch (e) {
      // SecurityError: la Permissions Policy bloquea la Gamepad API.
      return [];
    }
  }

  function list() {
    return pads().map(function (p) {
      return { index: p.index, id: p.id, axes: p.axes.length, buttons: p.buttons.length, standard: p.mapping === 'standard' };
    });
  }

  function read(index) {
    var pad = pads().find(function (p) { return p.index === index; });
    if (!pad) return null;
    // Copias: el navegador puede reutilizar o mutar los objetos originales.
    return {
      axes: Array.from(pad.axes),
      buttons: Array.from(pad.buttons, function (b) {
        return typeof b === 'number' ? b : b.value;
      })
    };
  }

  function normalize(value, min, center, max, invert, deadband) {
    if (![value, min, center, max].every(Number.isFinite)) return 0;
    if (!(min <= center && center <= max)) return 0;

    var span = value >= center ? max - center : center - min;
    if (span <= 0) return 0;

    var n = Math.max(-1, Math.min(1, (value - center) / span));
    var dead = Number.isFinite(deadband) ? Math.max(0, Math.min(1, deadband)) : 0;
    var magnitude = Math.abs(n);
    if (magnitude <= dead) return 0;

    // Reescalado: la salida arranca en 0 al salir de la zona muerta.
    var out = Math.sign(n) * (magnitude - dead) / (1 - dead);
    return invert ? -out : out;
  }

  function csv(rows) {
    if (!Array.isArray(rows)) throw new TypeError('csv: rows debe ser un array');

    var lines = rows.map(function (row, i) {
      if (!Array.isArray(row) || row.length !== 5) {
        throw new TypeError('csv: fila ' + i + ' debe ser [time,roll,pitch,yaw,throttle]');
      }
      // Array.from convierte los huecos en undefined para que también fallen.
      return Array.from(row, function (v, col) {
        var valid = Number.isFinite(v) && (col === 0 ? v >= 0 : v >= 1000 && v <= 2000);
        if (!valid) {
          throw new RangeError('csv: fila ' + i + ', columna ' + col + ' no válida: ' + v);
        }
        // Redondeo: time a microsegundos, canales a milésimas.
        return String(Number(v.toFixed(col === 0 ? 6 : 3)));
      }).join(',');
    });

    return [CSV_HEADER].concat(lines).join('\n') + '\n';
  }

  root.Radio = Object.freeze({ list: list, read: read, normalize: normalize, csv: csv });
})(typeof window !== 'undefined' ? window : globalThis);
