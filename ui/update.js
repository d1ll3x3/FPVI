'use strict';
// "Look for updates" at the foot of the side bar. Nothing is asked of the network until it is pressed.
// launcher/update.py does the work; only an unpacked release can install.
(() => {
  const box = document.getElementById('updateBox');
  if (!box) return;
  const button = document.getElementById('updateBtn'), text = document.getElementById('updateNote');
  const WHY = {
    offline: ['No connection to the downloads page', 'Sin conexión con la página de descargas'],
    limit: ['Too many checks. Try again in an hour', 'Demasiadas consultas. Prueba dentro de una hora'],
    damaged: ['The download arrived damaged. Nothing was changed', 'La descarga ha llegado dañada. No se ha cambiado nada'],
    game_open: ['Close the game and its launcher first', 'Cierra antes el juego y su launcher'],
    changed: ['There is no package for this copy', 'No hay paquete para esta copia'],
    unsupported: ['Restart FPVI to use this', 'Reinicia FPVI para usar esto'],
    failed: ['It could not be updated. The version you had is still in place', 'No se ha podido actualizar. Sigue la versión que tenías'],
  };
  const why = code => L(...(WHY[code] || WHY.failed));
  let found = null;

  function show(label, note, busy) {
    button.textContent = label;
    button.disabled = !!busy;
    text.textContent = note || '';
  }
  const idle = note => { found = null; show(L('Look for updates', 'Buscar actualizaciones'), note); };

  async function look() {
    show(L('Looking…', 'Buscando…'), '', true);
    const a = await window.launcherAsk({ ask: 'update' });
    if (a.error) return idle(why(a.error));
    if (!a.newer) return idle(L('FPVI ' + a.version + ' is the latest', 'FPVI ' + a.version + ' es la última'));
    if (!a.can) return idle(L('Version ' + a.latest + ' is out. This is a development copy: update it with git', 'Hay versión ' + a.latest + '. Esta es una copia de desarrollo: se actualiza con git'));
    if (!a.size) return idle(why('changed'));
    found = a.latest;
    show(L('Update to ', 'Actualizar a ') + a.latest, Math.max(1, Math.round(a.size / 1e6)) + ' MB · ' + L('FPVI restarts by itself', 'FPVI se reinicia solo'));
  }

  // The service stops, changes and comes back; meanwhile nobody answers.
  async function wait(version) {
    show(L('Updating…', 'Actualizando…'), L('Do not close FPVI', 'No cierres FPVI'), true);
    for (let i = 0; i < 90; i++) {
      await pause(1000);
      let last;
      try { last = (await window.launcherAsk({ ask: 'update', install: 'result' })).last; } catch { continue; }
      if (last?.state === 'done') {
        sessionStorage.setItem('fpvi-updated', JSON.stringify({ version: last.version, kept: (last.kept || []).length }));
        location.reload();
        return;
      }
      if (last?.state === 'failed') return idle(why(last.error));
    }
    idle(L('No answer from FPVI. Close it and open it again', 'FPVI no responde. Ciérralo y ábrelo otra vez'));
  }

  async function install() {
    const version = found;
    show(L('Downloading…', 'Descargando…'), L('Do not close FPVI', 'No cierres FPVI'), true);
    const a = await window.launcherAsk({ ask: 'update', install: version });
    if (a.started) return wait(version);
    idle(why(a.error));
  }

  button.onclick = () => (found ? install() : look()).catch(e => idle(why(e.message)));
  box.hidden = !inLauncher();
  let done = null;
  try { done = JSON.parse(sessionStorage.getItem('fpvi-updated')); } catch {}
  sessionStorage.removeItem('fpvi-updated');
  idle(!done ? '' : L('Updated to ' + done.version, 'Actualizado a ' + done.version) +
    (done.kept ? L('. The files you had changed stay as they were', '. Los archivos que habías cambiado siguen igual') : ''));
})();
