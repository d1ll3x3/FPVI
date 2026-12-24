'use strict';
// Start page: the four steps to fly, what is on, the game folder and the short tour.

let dashRafId = 0;
let dashTourActive = false;
let dashTourStep = 0;
let dashBuilds = [];
let dashSelectedBuild = null;
let dashScanning = null;
let dashViews = { state: 'loading' };

const inLauncher = () => location.port === '8765' || !!window.fpviForceBuilds;
const FAMILY_ORDER = ['PengVIn', 'Vodka', 'LARP'];

window.launchButtonLabel = function (family) {
  const f = family || 'PengVIn';
  if (f === 'PengVIn') return L('Open PengVIn Launcher', 'Abrir Launcher de PengVIn');
  if (f === 'Vodka') return L('Open Vodka Launcher', 'Abrir Launcher de Vodka');
  return L('Open LARP', 'Abrir LARP');
};

window.dashPrimaryCtaLabel = function (family) {
  const f = family || 'PengVIn';
  if (f === 'PengVIn') return L('Fly: open PengVIn Launcher', 'Volar: abrir Launcher de PengVIn');
  if (f === 'Vodka') return L('Fly: open Vodka Launcher', 'Volar: abrir Launcher de Vodka');
  return L('Fly: open LARP', 'Volar: abrir LARP');
};

window.stopDashboardLoop = function () {
  if (dashRafId) {
    cancelAnimationFrame(dashRafId);
    dashRafId = 0;
  }
};

function dashFamilyHint(family) {
  if (family === 'Vodka') {
    return L('Vodka opens with FPVI in its mods folder. Press Play in it.', 'Vodka se abre con FPVI en su carpeta de mods. Pulsa Jugar en él.');
  }
  if (family === 'LARP') {
    return L('LARP opens with FPVI in its mods folder.', 'LARP se abre con FPVI en su carpeta de mods.');
  }
  return L('PengVIn opens with the FPVI camera on. Press Play in it.', 'PengVIn se abre con la cámara FPVI activada. Pulsa Jugar en él.');
}

// --- Questions to the launcher: one at a time, and the answer comes later ------------------------

const ASK_HEADERS = { 'X-FPVI-Client': 'hangar', 'Content-Type': 'application/json' };
let askQueue = Promise.resolve();
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

function postAsk(question) {
  return fetch('/launcher/ask', { method: 'POST', headers: ASK_HEADERS, body: JSON.stringify(question), signal: AbortSignal.timeout(4000) });
}

async function askNow(question) {
  let r = await postAsk(question);
  for (let i = 0; r.status === 409 && i < 24; i++) {
    // Someone else's question. A folder window left open by an older page would hold it for minutes.
    if (i === 20) await postAsk({ ask: 'cancel' });
    await pause(250);
    r = await postAsk(question);
  }
  // An older service does not know the question: 400, 404 or 405.
  if (!r.ok) throw Error([400, 403, 404, 405].includes(r.status) ? 'unsupported' : 'failed');
  let state = await r.json();
  const job = state.job;
  while (state.busy && state.job === job) {
    await pause(question.ask === 'choose' ? 350 : 120);
    state = await (await fetch('/launcher/ask', { headers: ASK_HEADERS, cache: 'no-store', signal: AbortSignal.timeout(4000) })).json();
  }
  if (state.job !== job || !state.answer) throw Error('failed');
  return state.answer;
}

window.launcherAsk = question => {
  const mine = askQueue.then(() => askNow(question));
  askQueue = mine.catch(() => {});
  return mine;
};

// --- Folder of the game --------------------------------------------------------------------------

// List of folders inside the page, for when the desktop has no folder window. Resolves to a path or null.
window.browseFolders = function (start) {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'folderDialog';
    dialog.setAttribute('aria-labelledby', 'folderTitle');
    dialog.innerHTML =
      '<div class="folderHead"><h2 id="folderTitle">' + L('Choose the game folder', 'Elige la carpeta del juego') + '</h2>' +
        '<p>' + L('The one that holds PengVIn, Vodka or LARP.', 'La que contiene PengVIn, Vodka o LARP.') + '</p></div>' +
      '<div class="folderBody">' +
        '<div class="folderPlaces" role="group" aria-label="' + L('Places', 'Lugares') + '"></div>' +
        '<div class="folderMain">' +
          '<div class="folderPath"><button type="button" class="folderUp">' + L('Up', 'Subir') + '</button><output></output></div>' +
          '<div class="folderList" role="group" aria-label="' + L('Folders', 'Carpetas') + '"></div>' +
          '<p class="folderNote" role="status"></p>' +
        '</div>' +
      '</div>' +
      '<div class="folderFoot"><button type="button" class="folderCancel">' + L('Cancel', 'Cancelar') + '</button>' +
        '<button type="button" class="primary folderUse">' + L('Use this folder', 'Usar esta carpeta') + '</button></div>';
    document.body.append(dialog);
    const q = c => dialog.querySelector(c);
    const placesBox = q('.folderPlaces'), list = q('.folderList'), note = q('.folderNote'), up = q('.folderUp'), use = q('.folderUse');
    let here = null, parent = null, turn = 0, picked = null;

    const button = (text, onclick) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.onclick = onclick;
      return b;
    };
    function showPlaces(places) {
      placesBox.replaceChildren(...(places || []).map(p => {
        const b = button(p.kind === 'home' ? L('Home', 'Carpeta personal') : p.path === '/' ? L('Whole computer', 'Todo el equipo') : p.name, () => open(p.path));
        b.title = p.path;
        b.classList.toggle('active', p.path === here);
        return b;
      }));
    }
    async function open(path, first) {
      const mine = ++turn;
      dialog.setAttribute('aria-busy', 'true');
      note.textContent = L('Reading…', 'Leyendo…');
      let a;
      try { a = await window.launcherAsk({ ask: 'folders', path: path || undefined }); }
      catch { a = { error: 'failed' }; }
      if (mine !== turn || !dialog.isConnected) return;
      dialog.removeAttribute('aria-busy');
      if (first && a.folders?.length === 0 && a.parent) return open(a.parent, true);
      if (a.path) { here = a.path; parent = a.parent; }
      use.disabled = !here || !!a.error;
      up.disabled = !parent;
      q('output').textContent = here || '';
      q('output').title = here || '';
      if (a.places) showPlaces(a.places);
      if (a.error) {
        if (a.path) list.replaceChildren();
        note.textContent = a.error === 'denied' ? L('You do not have permission to open this folder.', 'No tienes permiso para abrir esta carpeta.')
          : a.error === 'not_found' ? L('That folder is no longer there.', 'Esa carpeta ya no está.')
          : L('This folder could not be read.', 'No se pudo leer esta carpeta.');
        return;
      }
      list.replaceChildren(...a.folders.map(f => {
        const b = button('', () => open(f.path));
        const name = document.createElement('span');
        name.textContent = f.name;
        b.append(name);
        if (f.builds.length) {
          const mark = document.createElement('em');
          mark.textContent = f.builds.join(', ');
          b.append(mark);
        }
        return b;
      }));
      list.scrollTop = 0;
      note.textContent = a.here.length ? L('Found here: ', 'Aquí está: ') + a.here.join(', ') + '.'
        : a.more ? L('Too many folders to show them all. If yours is missing, type its path.', 'Hay demasiadas carpetas para mostrarlas todas. Si falta la tuya, escribe su ruta.')
        : !a.folders.length ? L('There are no folders in here.', 'Aquí no hay más carpetas.') : '';
      if (document.activeElement === document.body || !dialog.contains(document.activeElement)) (list.firstChild || up).focus();
    }
    up.onclick = () => open(parent);
    q('.folderCancel').onclick = () => dialog.close();
    use.onclick = () => { picked = here; dialog.close(); };
    dialog.onclose = () => { turn++; dialog.remove(); resolve(picked); };
    use.disabled = up.disabled = true;
    dialog.showModal();
    open(start, true);
  });
};

// Chooser of game folders, on the start page and on "In game". `rescan` looks for the builds again and
// gives them all; `select` picks one.
window.mountCustomPathsUI = function (container, rescan, select) {
  if (!container) return;
  container.innerHTML =
    '<div class="dashChoose">' +
      '<button type="button" class="dashChooseBtn">' + L('Choose folder…', 'Elegir carpeta…') + '</button>' +
      '<button type="button" class="dashChooseCancel" hidden>' + L('Cancel', 'Cancelar') + '</button>' +
      '<small class="dashPathMsg" role="status"></small>' +
    '</div>' +
    '<div class="dashPathChips"></div>' +
    '<details class="dashTyped"><summary class="dashToggleAdd">' + L('Type the path instead', 'Escribir la ruta') + '</summary>' +
      '<div class="dashCustomAdd">' +
        '<input type="text" class="dashPathInput" spellcheck="false" aria-label="' + L('Folder path', 'Ruta de la carpeta') + '">' +
        '<button type="button" class="dashPathSave">' + L('Add', 'Añadir') + '</button>' +
      '</div>' +
    '</details>';

  const q = c => container.querySelector(c);
  const choose = q('.dashChooseBtn'), cancel = q('.dashChooseCancel');
  const input = q('.dashPathInput'), save = q('.dashPathSave'), chips = q('.dashPathChips'), msg = q('.dashPathMsg');
  const say = (text, kind) => { msg.textContent = text; msg.dataset.kind = kind || ''; };

  async function send(action, path) {
    const r = await fetch('/launcher/paths', { method: 'POST', headers: ASK_HEADERS, body: JSON.stringify({ action, path }) });
    const data = await r.json();
    if (!r.ok) throw Error(data?.error || 'error');
    renderChips(data.paths);
    return data.paths || [];
  }
  function renderChips(paths) {
    chips.replaceChildren(...(paths || []).map(p => {
      const chip = document.createElement('span');
      chip.className = 'dashPathChip';
      const label = document.createElement('span');
      label.textContent = label.title = p;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.textContent = L('Remove', 'Quitar');
      rm.setAttribute('aria-label', L('Remove ', 'Quitar ') + p);
      rm.onclick = async () => {
        try {
          await send('remove', p);
          say(L('Folder removed.', 'Carpeta quitada.'));
          await rescan?.();
        } catch {
          say(L('Could not remove the folder.', 'No se pudo quitar la carpeta.'), 'bad');
        }
      };
      chip.append(label, rm);
      return chip;
    }));
  }
  async function add(path) {
    say(L('Looking in ', 'Buscando en ') + path + '…');
    let paths;
    const before = [...chips.querySelectorAll('.dashPathChip > span')].map(x => x.textContent);
    try {
      paths = await send('add', path);
    } catch (err) {
      say(/too many/.test(err.message) ? L('There are already 16 folders. Remove one first.', 'Ya hay 16 carpetas. Quita una antes.')
        : L('That folder does not exist.', 'Esa carpeta no existe.'), 'bad');
      return;
    }
    const canon = paths.find(p => !before.includes(p)) || path;
    const builds = await rescan?.();
    if (!Array.isArray(builds)) {
      say(L('Folder added.', 'Carpeta añadida.'));
      return;
    }
    const inside = builds.filter(b => b.path === canon || b.path.startsWith(canon.replace(/[\\/]$/, '') + (canon.includes('\\') ? '\\' : '/')));
    const ready = inside.filter(b => b.compatible);
    if (!inside.length) {
      // Not worth keeping: it would only make each search longer.
      if (!before.includes(canon)) await send('remove', canon).catch(() => {});
      say(L('There is no PengVIn, Vodka or LARP in ', 'No hay PengVIn, Vodka ni LARP en ') + canon + L('. Choose the folder that holds the program itself.', '. Elige la carpeta donde está el programa.'), 'bad');
      return;
    }
    const list = inside.slice(0, 3).map(b => b.label).join(', ') + (inside.length > 3 ? L(' and ', ' y ') + (inside.length - 3) + L(' more', ' más') : '');
    if (ready.length) {
      select?.(ready[0]);
      say(L('Found: ', 'Encontrado: ') + list + '.', 'ok');
    } else {
      say(L('Found, but it cannot run FPVI: ', 'Encontrado, pero no puede usar FPVI: ') + list + '.', 'bad');
    }
  }
  function busy(on) {
    choose.disabled = save.disabled = on;
    choose.textContent = on ? L('Waiting for the folder window…', 'Esperando a la ventana de carpetas…') : L('Choose folder…', 'Elegir carpeta…');
    cancel.hidden = !on;
  }
  choose.onclick = async () => {
    // Next to the folder of the game in use: another one is usually there.
    const start = dashSelectedBuild?.path?.replace(/([\\/][^\\/]*){2}$/, '') || undefined;
    let a;
    say('');
    busy(true);
    try { a = await window.launcherAsk({ ask: 'choose', path: start, lang: es ? 'es' : 'en' }); }
    catch (err) { a = { error: err.message }; }
    busy(false);
    if (!container.isConnected || a.cancelled) return;
    if (a.error === 'unsupported') {
      q('.dashTyped').open = true;
      input.focus();
      say(L('The folder window needs the FPVI service to restart. Until then, type the path.', 'La ventana de carpetas necesita que se reinicie el servicio de FPVI. Mientras tanto, escribe la ruta.'));
      return;
    }
    const path = a.path || await window.browseFolders(start);
    choose.focus();
    if (path) await add(path);
  };
  cancel.onclick = () => postAsk({ ask: 'cancel' }).catch(() => {});
  const typed = () => { const v = input.value.trim(); if (v) add(v).then(() => { if (msg.dataset.kind !== 'bad') input.value = ''; }); };
  save.onclick = typed;
  input.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); typed(); } };

  fetch('/launcher/paths', { headers: { 'X-FPVI-Client': 'hangar' }, cache: 'no-store' })
    .then(r => r.ok ? r.json() : {}).then(d => renderChips(d.paths), () => {});
};

// --- What is on ----------------------------------------------------------------------------------

const WIND_CHOICES = [0, 4, 10];
const wantsWind = () => Math.max(0, +profile.wind?.speed || 0);

function optionRows() {
  const film = key => ({ get: () => profile.video?.[key] | 0, set: v => { profile.video = { ...profile.video, [key]: v }; } });
  // As in include/fpv/video_look.hpp, weakest first: value, name, what to expect.
  const reach = (clean, lost) => L('Analog only. In sight: clean to about ', 'Solo en analógico. A la vista: limpio hasta unos ') + clean + L(', lost near ', ', perdido hacia ') + lost + L('. Much less behind buildings.', '. Mucho menos tras los edificios.');
  const LINKS = [[2, '25 mW', reach('80 m', '500 m')], [3, '200 mW', reach('250 m', '1,4 km')], [0, '600 mW', reach('400 m', '2,5 km')], [4, '1,6 W', reach('700 m', '4 km')],
    [1, '', L('Analog only. The picture is never lost.', 'Solo en analógico. La imagen no se pierde nunca.')]];
  const off = L('Off', 'No');
  return [
    { id: 'craft_in_view', view: true, title: L('Drone in first person', 'Dron en primera persona'), text: L('Its arms and propellers in front of the camera.', 'Sus brazos y hélices delante de la cámara.') },
    { id: 'outside_view', view: true, title: L('Drone from outside', 'Dron desde fuera'), text: L('3D model with a camera behind it.', 'Modelo 3D con una cámara detrás.') },
    { id: 'damage', title: L('Damage', 'Daños'), choices: [off, L('Light', 'Leves'), L('Realistic', 'Realistas')],
      text: () => [L('Crashes break nothing.', 'Los choques no rompen nada.'), L('Hits weaken the propellers, but it always flies.', 'Los golpes debilitan las hélices, pero siempre vuela.'), L('Propellers break and a hard crash ends the flight.', 'Las hélices se rompen y un choque fuerte acaba el vuelo.')][profile.gameplay?.damage | 0],
      get: () => profile.gameplay?.damage | 0, set: v => { profile.gameplay = { ...profile.gameplay, damage: v }; } },
    { id: 'battery', title: L('Battery', 'Batería'), text: L('The pack drains and loses power as you fly.', 'La batería se gasta y pierde fuerza al volar.'),
      get: () => !!profile.craft?.emulate, set: v => { profile.craft.emulate = v; } },
    { id: 'freestyle', title: 'Freestyle', text: L('Points and names for your tricks, on screen.', 'Puntos y nombre de tus trucos, en pantalla.'),
      get: () => !!profile.gameplay?.freestyle, set: v => { profile.gameplay = { ...profile.gameplay, freestyle: v }; } },
    { id: 'people', title: L('People react', 'La gente reacciona'), text: L('Whoever you hit falls, honks and swears at you.', 'A quien golpeas se cae, pita y te insulta.'),
      get: () => profile.gameplay?.people !== false, set: v => { profile.gameplay = { ...profile.gameplay, people: v }; } },
    { id: 'lens', title: L('Camera lens', 'Lente de la cámara'), choices: [off, L('Soft', 'Suave'), L('Wide', 'Ancha'), L('Fisheye', 'Ojo de pez')],
      text: L('Curved like a real wide lens. The data on screen stays straight.', 'Curva como la de un gran angular real. Los datos en pantalla quedan rectos.'), ...film('lens') },
    { id: 'bodycam', title: L('Grain', 'Granulado'), choices: [off, L('Soft', 'Suave'), 'Normal', L('Strong', 'Fuerte')],
      text: L('Grain, burnt light and pale colours of a small camera.', 'Grano, luces quemadas y colores apagados de una cámara pequeña.'), ...film('bodycam') },
    { id: 'analog', title: L('Analog video', 'Vídeo analógico'), text: L('The picture of analog goggles. It breaks up far away and behind buildings.', 'La imagen de unas gafas analógicas. Se rompe al alejarte y detrás de los edificios.'),
      get: () => !!profile.video?.analog, set: v => { profile.video = { ...profile.video, analog: v }; } },
    { id: 'look', title: L('Analog look', 'Aspecto analógico'), choices: [L('Slight', 'Mínimo'), L('Soft', 'Suave'), 'Normal', L('Strong', 'Fuerte')],
      text: L('How soft, lined and smeared the analog picture is. The interference stays the same.', 'Lo borrosa que es la imagen analógica, con sus líneas y colores corridos. Las interferencias no cambian.'),
      ...film('look'), get: () => profile.video?.look ?? 1 },
    { id: 'link', title: L('Video power', 'Potencia de vídeo'), choices: LINKS.map(l => l[1] || L('No limit', 'Sin límite')),
      text: () => LINKS[LINKS.findIndex(l => l[0] === (profile.video?.link | 0))][2], get: () => LINKS.findIndex(l => l[0] === (profile.video?.link | 0)),
      set: v => { profile.video = { ...profile.video, link: LINKS[v][0] }; } },
    { id: 'leds', title: L('LED lights', 'Luces LED'), text: L('They light the drone and the ground. Off saves work.', 'Iluminan el dron y el suelo. Apagadas ahorran trabajo.'),
      get: () => profile.gameplay?.leds !== false, set: v => { profile.gameplay = { ...profile.gameplay, leds: v }; } },
    { id: 'simple', title: L('Simple drone', 'Dron sencillo'), text: L('For slower computers: drawn in first person and no propeller blur.', 'Para equipos lentos: dibujado en primera persona y sin estela en las hélices.'),
      get: () => !!profile.gameplay?.simpleCraft, set: v => { profile.gameplay = { ...profile.gameplay, simpleCraft: v }; } },
    { id: 'wind', title: L('Wind', 'Viento'), choices: [off, L('Breeze', 'Brisa'), L('Strong', 'Fuerte')],
      text: () => wantsWind() ? L('Now ', 'Ahora ') + wantsWind() + ' m/s. ' + L('Speed and direction are in Drone.', 'Velocidad y dirección están en Dron.') : L('Still air.', 'Aire en calma.'),
      get: () => WIND_CHOICES.indexOf(wantsWind()), set: v => { profile.wind = { ...DEFAULT_WIND, ...profile.wind, speed: WIND_CHOICES[v] }; } },
    { id: 'sound', title: L('Drone sound', 'Sonido del dron'), text: L('Motors and wind. The volume is in In game.', 'Motores y viento. El volumen está en En juego.'),
      get: () => !!profile.audio?.enabled, set: v => { profile.audio = { ...DEFAULT_AUDIO, ...profile.audio, enabled: v }; } },
    { id: 'osd', title: L('Data on screen', 'Datos en pantalla'), text: L('Battery, speed and the rest of the OSD.', 'Batería, velocidad y el resto del OSD.'),
      get: () => !!profile.camera?.hud, set: v => { profile.camera.hud = v; } }
  ];
}

// Why a view switch cannot be moved now, or '' when it can.
function viewNote(id) {
  const key = dashViews.keys?.[id], press = key ? L(' In flight, press ', ' En vuelo, pulsa ') + key + '.' : '';
  switch (dashViews.state) {
    case 'ok': return dashViews.running ? L('The game is open.', 'El juego está abierto.') + (press || L(' Close it to change this.', ' Ciérralo para cambiarlo.')) : press.trim();
    case 'loading': return '';
    case 'no_build': return L('Choose the game first.', 'Elige antes el juego.');
    case 'unsupported': return L('It can be changed here once the FPVI service restarts.', 'Se podrá cambiar aquí cuando se reinicie el servicio de FPVI.');
    case 'busy': return L('The launcher is busy. Try again in a moment.', 'El lanzador está ocupado. Prueba en un momento.');
    default: return L('The settings of the game could not be read.', 'No se pudieron leer los ajustes del juego.');
  }
}

window.refreshDashOptions = function () {
  const box = $('dashOptionList');
  if (!box) return;
  optionRows().forEach(o => {
    const row = box.querySelector('[data-option="' + o.id + '"]');
    const text = typeof o.text === 'function' ? o.text() : o.text;
    row.querySelector('.optText').textContent = o.view ? [text, viewNote(o.id)].filter(Boolean).join(' ') : text;
    if (o.choices) {
      const now = o.get();
      row.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-pressed', String(i === now)));
      return;
    }
    const input = row.querySelector('input');
    if (o.view) {
      input.disabled = dashViews.state !== 'ok' || dashViews.running;
      input.checked = !!dashViews.values?.[o.id];
      input.indeterminate = !dashViews.values;
    } else input.checked = o.get();
  });
};

async function loadViews(change) {
  if (!inLauncher()) dashViews = { state: 'unsupported' };
  else {
    try {
      const a = await window.launcherAsk({ ask: 'views', build: profile.buildId || 'auto', set: change });
      // "running" came while changing it: what the file says still counts.
      dashViews = a.values ? { ...a, state: 'ok' } : { ...a, state: a.error || 'failed' };
    } catch (err) {
      dashViews = { state: err.message };
    }
  }
  window.refreshDashOptions();
}
window.addEventListener('focus', () => { if (current === 6 && inLauncher() && dashViews.state === 'ok') loadViews(); });

function mountOptions() {
  const box = $('dashOptionList');
  optionRows().forEach(o => {
    const row = document.createElement('div');
    row.className = 'optRow';
    row.dataset.option = o.id;
    const label = document.createElement(o.choices ? 'div' : 'label');
    label.className = 'optLabel';
    label.innerHTML = '<b id="opt-' + o.id + '">' + o.title + '</b><small class="optText" id="opt-' + o.id + '-text"></small>';
    row.append(label);
    if (o.choices) {
      const seg = document.createElement('div');
      seg.className = 'seg';
      seg.setAttribute('role', 'group');
      seg.setAttribute('aria-labelledby', 'opt-' + o.id);
      o.choices.forEach((name, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = name;
        b.onclick = () => { o.set(i); persist(); window.refreshDashOptions(); };
        seg.append(b);
      });
      row.append(seg);
    } else {
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.className = 'switch';
      input.setAttribute('role', 'switch');
      input.id = 'optInput-' + o.id;
      label.htmlFor = input.id;
      input.setAttribute('aria-labelledby', 'opt-' + o.id);
      input.setAttribute('aria-describedby', 'opt-' + o.id + '-text');
      input.onchange = () => {
        if (!o.view) { o.set(input.checked); persist(); window.refreshDashOptions(); return; }
        input.disabled = true;
        loadViews({ [o.id]: input.checked });
      };
      row.append(input);
    }
    box.append(row);
  });
  window.refreshDashOptions();
}

// The question comes once, before anything else; later the same switches are part of the page.
function askOptions(asking) {
  const box = $('dashOptions');
  box.classList.toggle('asking', asking);
  $('dashRest').hidden = asking;
  $('dashOptionsDone').hidden = !asking;
  $('dashOptionsHint').textContent = asking
    ? L('Choose before your first flight. You can change it later on this page.', 'Elige antes de tu primer vuelo. Puedes cambiarlo después en esta página.')
    : L('They apply at once, even in flight. The first two are read when the game opens.', 'Se aplican al momento, también en vuelo. Los dos primeros se leen al abrir el juego.');
  if (asking) $('dashWrap').prepend(box);
  else $('dashColumns').append(box);
}

function dashTourSteps() {
  return [
    {
      title: L('1 of 4 · Controller', '1 de 4 · Mando'),
      body: L(
        'Plug in your USB radio or gamepad and move the sticks here to verify all four axes respond smoothly.',
        'Conecta tu emisora USB o mando y mueve los sticks aquí para comprobar que los cuatro ejes responden.'
      ),
    },
    {
      title: L('2 of 4 · Drone', '2 de 4 · Dron'),
      body: L(
        'Pick a flight mode: Acro for freestyle, Angle to stay level, 3D for reverse thrust. Then tune the drone or its rates if you want to.',
        'Elige el modo de vuelo: Acro para freestyle, Angle para nivelar, 3D para empuje invertido. Después, si quieres, ajusta el dron o sus rates.'
      ),
    },
    {
      title: L('3 of 4 · Game', '3 de 4 · Juego'),
      body: L(
        'FPVI looks for PengVIn, Vodka and LARP by itself. If yours is somewhere else, choose its folder.',
        'FPVI busca PengVIn, Vodka y LARP por su cuenta. Si el tuyo está en otro sitio, elige su carpeta.'
      ),
    },
    {
      title: L('4 of 4 · Fly', '4 de 4 · Volar'),
      body: L(
        'Press Fly, then Play in the launcher. In story mode, on foot, press the camera key and hold the throttle down 0.4 s to arm.',
        'Pulsa Volar y después Jugar en el launcher. A pie en modo historia, pulsa la tecla de cámara y mantén el gas abajo 0,4 s para armar.'
      ),
    },
  ];
}

function dashRenderTour() {
  const banner = $('dashTourBanner');
  const cards = [...document.querySelectorAll('.dashCard')];
  if (!banner) return;
  if (!dashTourActive) {
    banner.hidden = true;
    cards.forEach(c => c.classList.remove('dashStepHighlight', 'dimmed'));
    return;
  }
  const steps = dashTourSteps();
  dashTourStep = Math.max(0, Math.min(steps.length - 1, dashTourStep));
  const s = steps[dashTourStep];
  banner.hidden = false;
  $('dashTourTitle').textContent = s.title;
  $('dashTourBody').textContent = s.body;
  $('dashTourBack').disabled = dashTourStep === 0;
  $('dashTourNext').textContent = dashTourStep === steps.length - 1
    ? L('Finish', 'Finalizar')
    : L('Next', 'Siguiente');
  cards.forEach((c, idx) => {
    c.classList.toggle('dashStepHighlight', idx === dashTourStep);
    c.classList.toggle('dimmed', idx !== dashTourStep);
  });
}

function dashReadiness() {
  const hasPad = !!window.Radio && Radio.list().length > 0;
  const hasDrone = !!(profile.craft && profile.craft.massG > 0);
  const hasBuild = !!dashSelectedBuild?.compatible || dashBuilds.some(b => b.compatible);
  const flying = !!(serverState?.game || serverState?.world);
  return [hasPad, hasDrone, hasBuild, flying];
}

// What to say on top: the first thing that is missing, or what is happening.
function dashHeadline([pad, , build]) {
  if (serverState?.world) return [L('You are in the game', 'Estás en el juego'), L('What you change here is felt at once.', 'Lo que cambies aquí se nota al momento.')];
  if (serverState?.game) return [L('The pilot is running', 'El piloto está en marcha'), L('In story mode, on foot, press ', 'A pie en modo historia, pulsa ') + camKey() + '.'];
  if (!serverState) return [L('The simulator does not answer', 'El simulador no responde'), L('Close FPVI and open it again.', 'Cierra FPVI y vuelve a abrirlo.')];
  if (!pad) return [L('Connect your controller', 'Conecta tu mando'), L('Plug it in and move a stick. To try without one, use Practice.', 'Enchúfalo y mueve un stick. Para probar sin él, usa Práctica.')];
  if (!build && dashScanning) return [L('Looking for the game…', 'Buscando el juego…'), ''];
  if (!build) return [L('Choose the game', 'Elige el juego'), L('FPVI did not find it by itself. Choose its folder in step 3.', 'FPVI no lo ha encontrado. Elige su carpeta en el paso 3.')];
  return [L('Ready', 'Todo listo'), dashFamilyHint(dashSelectedBuild?.family)];
}

window.updateDashboardStatus = function () {
  if (current !== 6 || !$('dashReadyScore')) return;
  const flags = dashReadiness();
  const count = flags.slice(0, 3).filter(Boolean).length;
  const [title, text] = dashHeadline(flags);
  if ($('dashHeadline').textContent !== title) $('dashHeadline').textContent = title;
  if ($('dashSubline').textContent !== text) $('dashSubline').textContent = text;
  $('dashReadyScore').textContent = count === 3 ? '' : count + L(' of 3 steps ready', ' de 3 pasos listos');

  const state = (id, text, kind) => {
    const el = $(id);
    if (el.textContent !== text) el.textContent = text;
    el.className = 'dashState ' + kind;
  };
  state('dashState1', flags[0] ? L('Ready', 'Listo') : L('Not connected', 'Sin conectar'), flags[0] ? 'ok' : 'warn');
  state('dashState2', L('Ready', 'Listo'), 'ok');
  state('dashState3', flags[2] ? L('Ready', 'Listo') : dashScanning ? L('Looking…', 'Buscando…') : L('Not found', 'No encontrado'), flags[2] ? 'ok' : dashScanning ? '' : 'warn');
  state('dashState4', serverState?.world ? L('In the game', 'En el juego') : serverState?.game ? L('Pilot running', 'Piloto en marcha') : L('Not started', 'Sin empezar'), serverState?.game ? 'ok' : '');

  const link = (id, on, text) => {
    $(id).classList.toggle('on', on);
    $(id).lastElementChild.textContent = text;
  };
  link('dashStBridge', !!serverState, serverState ? L('On', 'Activo') : L('No answer', 'Sin respuesta'));
  link('dashStPilot', !!serverState?.game, serverState?.game ? L('On', 'En marcha') : L('Stopped', 'Parado'));
  const moving = !!serverState?.game && performance.now() - lastMotion < 600;
  link('dashStGame', moving, moving ? L('Receiving', 'Recibiendo') : '—');
  link('dashStWorld', !!serverState?.world, serverState?.world ? L('Connected', 'Conectado') : '—');

  // In the game nothing has to be pressed here: the button steps back.
  $('playGame').classList.toggle('primary', !serverState?.world);
  $('stopPilot').disabled = launching;
};

function dashApplySelectedBuild(build, save) {
  const changed = dashSelectedBuild?.id !== build?.id;
  dashSelectedBuild = build || null;
  const family = build?.family || window.fpviFamily || 'PengVIn';
  window.fpviFamily = family;
  const keyWrap = $('dashKeyWrap');
  const keySel = $('dashCamKey');
  if (!keyWrap) return;
  keyWrap.hidden = !build || family === 'PengVIn';
  if (!keyWrap.hidden) {
    keySel.value = camKey();
    if (profile.cameraKey !== keySel.value) {
      profile.cameraKey = keySel.value;
      persist();
    }
  }
  const cta = $('playGame');
  cta.textContent = window.dashPrimaryCtaLabel(family);
  const ready = !!build?.compatible;
  cta.dataset.ready = ready || !inLauncher() ? 'yes' : 'no';
  if (inLauncher()) cta.disabled = !ready || launching;
  $('dashCheckKey').textContent = camKey();
  if (build) $('dashBuildSelect').value = build.id;
  const path = $('dashBuildStatus');
  path.textContent = build?.path || '';
  path.title = build?.path || '';
  if (save && build?.id) {
    profile.buildId = build.id;
    persist();
  }
  window.updateDashboardStatus();
  if (changed || dashViews.state !== 'ok') loadViews();
}

// Every caller of a search in progress gets its result.
function dashScanBuilds(refresh) {
  if (!dashScanning) dashScanning = scanBuilds(refresh).finally(() => { dashScanning = null; window.updateDashboardStatus(); });
  else if (refresh) dashScanning = dashScanning.then(() => scanBuilds(true)).finally(() => { dashScanning = null; window.updateDashboardStatus(); });
  window.updateDashboardStatus();
  return dashScanning;
}

async function scanBuilds(refresh) {
  const sel = $('dashBuildSelect');
  const btn = $('dashRescan');
  const status = $('dashBuildStatus');
  if (!sel) return null;
  if (!inLauncher()) {
    sel.replaceChildren(new Option(L('PengVIn (found when it opens)', 'PengVIn (se busca al abrir)'), 'auto'));
    dashBuilds = [];
    dashApplySelectedBuild(null, false);
    status.textContent = L('Open FPVI with its own launcher to look for the game.', 'Abre FPVI con su lanzador para buscar el juego.');
    return null;
  }
  btn.disabled = true;
  status.textContent = L('Looking for the game on this computer…', 'Buscando el juego en este equipo…');
  try {
    let data = null;
    for (let i = 0; i < 60; i++) {
      const r = await fetch('/launcher/builds', {
        method: i === 0 && refresh ? 'POST' : 'GET',
        headers: { 'X-FPVI-Client': 'hangar' },
        cache: 'no-store',
        signal: AbortSignal.timeout(2500),
      });
      if (!r.ok) throw Error();
      data = await r.json();
      if (!data.busy) break;
      await pause(220);
      if (!sel.isConnected) return null;
    }
    const builds = Array.isArray(data?.builds) ? data.builds : [];
    dashBuilds = builds;
    const avail = builds.filter(b => b.compatible);
    sel.replaceChildren();
    if (!avail.length) {
      sel.add(new Option(L('No game found', 'No se encontró el juego'), ''));
      dashApplySelectedBuild(null, false);
      status.textContent = builds.length ? L('What was found cannot run FPVI. See In game for the reason.', 'Lo encontrado no puede usar FPVI. El motivo está en En juego.') : '';
      return builds;
    }
    const families = [...FAMILY_ORDER, ...avail.map(b => b.family || 'PengVIn')].filter((f, i, all) => all.indexOf(f) === i);
    families.forEach(fam => {
      const group = document.createElement('optgroup');
      group.label = fam;
      avail.filter(b => (b.family || 'PengVIn') === fam)
        .forEach(b => group.append(new Option(b.label + (b.default ? L(' (default)', ' (predeterminada)') : ''), b.id)));
      if (group.children.length) sel.append(group);
    });
    const picked = avail.find(b => b.id === profile.buildId) || avail.find(b => b.default) || avail[0];
    dashApplySelectedBuild(picked, !profile.buildId && !picked.default);
    return builds;
  } catch {
    sel.replaceChildren(new Option(L('Search not available', 'Búsqueda no disponible'), ''));
    status.textContent = L('The search did not work. Try again.', 'La búsqueda no ha funcionado. Prueba otra vez.');
    return null;
  } finally {
    btn.disabled = false;
  }
}

function dashStartStickLoop() {
  window.stopDashboardLoop();
  let lastSig = '';
  function tick() {
    if (current !== 6 || !$('dashLeftDot')) {
      dashRafId = 0;
      return;
    }
    const list = window.Radio ? Radio.list() : [];
    const sig = JSON.stringify(list);
    if (sig !== lastSig) {
      lastSig = sig;
      const sel = $('dashPadSelect');
      if (sel) {
        sel.replaceChildren();
        if (!list.length) {
          sel.add(new Option(L('No controller. Move a stick to wake it.', 'Sin mando. Mueve un stick para despertarlo.'), ''));
        } else {
          list.forEach((d, idx) => sel.add(new Option(L('Controller ', 'Mando ') + (idx + 1) + ' · ' + d.axes + L(' axes', ' ejes'), d.index)));
          if (device && list.some(d => d.index === device.index)) sel.value = device.index;
          else device = list[0];
        }
      }
      window.updateDashboardStatus();
    }
    const active = list.find(d => d.index === device?.index) || list[0];
    if (active) {
      const pad = Radio.read(active.index);
      if (pad) {
        const map = profile.devices?.[active.id] || names.map((_, i) => ({ axis: [2, 3, 0, 1][i], invert: i % 2 === 1, min: -1, max: 1, deadband: 0 }));
        const norm = i => {
          const m = map[i];
          const x = pad.axes[m.axis];
          if (!Number.isFinite(x)) return 0;
          const lo = m.min ?? -1, hi = m.max ?? 1;
          const ctr = Number.isFinite(m.center) ? m.center : (lo + hi) / 2;
          return Radio.normalize(x, lo, ctr, hi, m.invert, m.deadband ?? 0);
        };
        const sm = window.stickModeAxes ? window.stickModeAxes(profile.stickMode) : { lx: 2, ly: 3, rx: 0, ry: 1 };
        const lx = norm(sm.lx), ly = norm(sm.ly), rx = norm(sm.rx), ry = norm(sm.ry);
        $('dashLeftDot').style.left = (50 + lx * 38) + '%';
        $('dashLeftDot').style.top = (50 - ly * 38) + '%';
        $('dashRightDot').style.left = (50 + rx * 38) + '%';
        $('dashRightDot').style.top = (50 - ry * 38) + '%';
      }
    }
    dashRafId = requestAnimationFrame(tick);
  }
  dashRafId = requestAnimationFrame(tick);
}

window.dashboardTab = function () {
  window.stopDashboardLoop();
  const c = profile.craft || factory;
  const m = estimateCraftMetrics(c);
  const feel = profile.feel || DEFAULT_FEEL;
  const stock = feel.propPower === 100 && feel.drag === 100 && feel.lift === 100;
  const fm = profile.flightMode | 0;
  const fam = window.fpviFamily || 'PengVIn';
  const facts = [
    [L('Weight', 'Peso'), c.massG + ' g'],
    [L('Battery', 'Batería'), c.cells + 'S ' + c.capacityMah + ' mAh'],
    [L('Motors', 'Motores'), c.kv + ' KV'],
    [L('Thrust', 'Empuje'), m.tw ? m.tw.toFixed(1) + ':1' : '—'],
    ['Rates', RATE_MODELS[profile.rateType | 0]?.name || 'Betaflight'],
    ['PID', L('Profile ', 'Perfil ') + ((profile.pidProfile | 0) + 1)],
    [L('Feel', 'Tacto'), stock ? L('Stock', 'De serie') : feel.propPower + '%']
  ];
  const card = (n, title, body) =>
    '<section class="dashCard" data-tour-step="' + (n - 1) + '" aria-labelledby="dashStep' + n + '">' +
      '<div class="dashCardHead"><span class="dashNum">' + n + '</span><h2 id="dashStep' + n + '">' + title + '</h2><span id="dashState' + n + '" class="dashState"></span></div>' +
      '<div class="dashCardBody">' + body + '</div>' +
    '</section>';
  const link = (id, text) => '<div id="' + id + '" class="dashStatusPill"><span>' + text + '</span><b>—</b></div>';

  $('panel').innerHTML =
    '<div class="dashWrap" id="dashWrap">' +
      '<div id="dashRest" class="dashRest">' +
        '<div class="dashBar">' +
          '<div class="dashBarText"><h2 id="dashHeadline"></h2><p id="dashSubline"></p><small id="dashReadyScore"></small></div>' +
          '<div class="dashCtaCol">' +
            '<button id="playGame" type="button" class="primary" data-action="launch">' + window.dashPrimaryCtaLabel(fam) + '</button>' +
            '<button id="startPilot" type="button" data-action="start">' + L('Start pilot only', 'Solo el piloto') + '</button>' +
            '<button id="stopPilot" type="button" data-action="stop">' + L('Stop pilot', 'Detener piloto') + '</button>' +
          '</div>' +
          '<span id="actionState" role="status"></span>' +
        '</div>' +
        '<div id="dashTourBanner" class="dashTourBanner" hidden>' +
          '<div class="dashTourInfo"><strong id="dashTourTitle"></strong><p id="dashTourBody"></p></div>' +
          '<div class="dashTourActions">' +
            '<button type="button" id="dashTourSkip" class="ghostBtn">' + L('Skip', 'Omitir') + '</button>' +
            '<button type="button" id="dashTourBack">' + L('Back', 'Atrás') + '</button>' +
            '<button type="button" id="dashTourNext">' + L('Next', 'Siguiente') + '</button>' +
          '</div>' +
        '</div>' +
        '<div class="dashColumns" id="dashColumns">' +
          '<div class="dashGrid">' +
            card(1, L('Controller', 'Mando'),
              '<div class="dashPadRow">' +
                '<div class="dashPadPick"><select id="dashPadSelect" aria-label="' + L('Controller', 'Mando') + '"></select>' +
                  '<div class="dashQuickLinks">' +
                    '<button type="button" id="dashGoRadio">' + L('Calibrate', 'Calibrar') + '</button>' +
                    '<button type="button" id="dashGoKeys">' + L('Practice with keyboard', 'Practicar con teclado') + '</button>' +
                  '</div></div>' +
                '<div class="dashMiniSticks">' +
                  '<div class="dashMiniStickWrap"><div class="dashMiniStick"><i id="dashLeftDot"></i></div>Yaw / ' + names[3] + '</div>' +
                  '<div class="dashMiniStickWrap"><div class="dashMiniStick right"><i id="dashRightDot"></i></div>Roll / Pitch</div>' +
                '</div>' +
              '</div>') +
            card(2, L('Drone', 'Dron'),
              '<dl class="dashFacts">' + facts.map(([k, v]) => '<div><dt>' + k + '</dt><dd>' + v + '</dd></div>').join('') + '</dl>' +
              '<div class="dashModeRow"><div class="seg dashModePills" role="group" aria-label="' + L('Flight mode', 'Modo de vuelo') + '">' +
                modeNames.map((n, i) => '<button type="button" data-dash-mode="' + i + '" aria-pressed="' + (i === fm) + '">' + n + '</button>').join('') +
              '</div>' +
              '<div class="dashQuickLinks">' +
                '<button type="button" id="dashGo3D">' + L('Drone and wind', 'Dron y viento') + '</button>' +
                '<button type="button" id="dashGoRates">' + L('Rates', 'Rates') + '</button>' +
                '<button type="button" id="dashGoSim">' + L('Practice', 'Práctica') + '</button>' +
              '</div></div>') +
            card(3, L('Game', 'Juego'),
              '<div class="dashBuildRow">' +
                '<select id="dashBuildSelect" aria-label="' + L('Game', 'Juego') + '"></select>' +
                '<button type="button" id="dashRescan">' + L('Search again', 'Buscar otra vez') + '</button>' +
              '</div>' +
              '<small id="dashBuildStatus" role="status"></small>' +
              '<label id="dashKeyWrap" class="dashKeyRow" hidden>' +
                '<span>' + L('Camera key', 'Tecla de cámara') + '</span>' +
                '<select id="dashCamKey">' + FREE_KEYS.map(k => '<option value="' + k + '">' + k + '</option>').join('') + '</select>' +
                '<small>' + L('Keys that the game leaves free.', 'Teclas que el juego deja libres.') + '</small>' +
              '</label>' +
              '<div id="dashCustomPaths" class="dashCustomPaths"></div>') +
            card(4, L('In the game', 'En el juego'),
              '<ol class="dashChecklist">' +
                '<li>' + L('Press Play in the launcher and enter story mode, on foot.', 'Pulsa Jugar en el launcher y entra en modo historia, a pie.') + '</li>' +
                '<li>' + L('Press ', 'Pulsa ') + '<kbd id="dashCheckKey">' + camKey() + '</kbd>' + L(' for the drone camera.', ' para la cámara del dron.') + '</li>' +
                '<li>' + (is3D() ? L('Hold the throttle centred 0.4 s to arm.', 'Mantén el gas centrado 0,4 s para armar.') : L('Hold the throttle down 0.4 s to arm.', 'Mantén el gas abajo 0,4 s para armar.')) + '</li>' +
                '<li>' + L('<kbd>F8</kbd> opens the settings in flight, <kbd>L3</kbd> turns the drone over, <kbd>R3</kbd> starts again.', '<kbd>F8</kbd> abre los ajustes en vuelo, <kbd>L3</kbd> endereza el dron, <kbd>R3</kbd> vuelve a empezar.') + '</li>' +
              '</ol>' +
              '<div class="dashStatusStrip">' +
                link('dashStBridge', L('Simulator', 'Simulador')) + link('dashStPilot', L('Pilot', 'Piloto')) +
                link('dashStGame', L('Controls', 'Mandos')) + link('dashStWorld', L('Game world', 'Mapa del juego')) +
              '</div>') +
          '</div>' +
          '<section class="dashOptions" id="dashOptions" aria-labelledby="dashOptionsTitle">' +
            '<div class="dashOptionsHead"><h2 id="dashOptionsTitle">' + L('What do you want on?', '¿Qué quieres activar?') + '</h2><p id="dashOptionsHint"></p></div>' +
            '<div id="dashOptionList" class="optList"></div>' +
            '<button type="button" id="dashOptionsDone" class="primary" hidden>' + L('Continue', 'Continuar') + '</button>' +
          '</section>' +
        '</div>' +
        '<button type="button" id="dashTourBtn" class="dashTourBtn">' + L('Show me the steps', 'Enséñame los pasos') + '</button>' +
      '</div>' +
    '</div>';

  $('dashGoRadio').onclick = () => show(0);
  $('dashGoKeys').onclick = () => show(5);
  $('dashGo3D').onclick = () => show(3);
  $('dashGoRates').onclick = () => show(2);
  $('dashGoSim').onclick = () => show(5);

  document.querySelectorAll('[data-dash-mode]').forEach(btn => {
    btn.onclick = () => {
      profile.flightMode = +btn.dataset.dashMode;
      persist();
      show(6);
      document.querySelector('[data-dash-mode="' + profile.flightMode + '"]').focus();
    };
  });

  $('dashPadSelect').onchange = e => {
    const list = Radio.list();
    device = list.find(d => d.index === +e.target.value) || list[0];
  };

  $('dashBuildSelect').onchange = e => {
    const found = dashBuilds.find(b => b.id === e.target.value);
    if (found) dashApplySelectedBuild(found, true);
  };
  $('dashCamKey').onchange = e => {
    profile.cameraKey = e.target.value;
    persist();
    $('dashCheckKey').textContent = camKey();
    window.updateDashboardStatus();
  };
  $('dashRescan').onclick = () => dashScanBuilds(true);
  window.mountCustomPathsUI($('dashCustomPaths'), () => dashScanBuilds(true), b => dashApplySelectedBuild(b, true));

  const endTour = () => {
    dashTourActive = false;
    localStorage.setItem('fpvi-tour-done', '1');
    dashRenderTour();
  };
  $('dashTourBtn').onclick = () => {
    dashTourActive = true;
    dashTourStep = 0;
    dashRenderTour();
    $('dashTourBanner').scrollIntoView({ block: 'nearest' });
  };
  $('dashTourBack').onclick = () => {
    dashTourStep = Math.max(0, dashTourStep - 1);
    dashRenderTour();
  };
  $('dashTourNext').onclick = () => {
    if (dashTourStep >= 3) return endTour();
    dashTourStep += 1;
    dashRenderTour();
  };
  $('dashTourSkip').onclick = endTour;

  mountOptions();
  const asking = !localStorage.getItem('fpvi-options-asked');
  $('dashOptionsDone').onclick = () => {
    localStorage.setItem('fpvi-options-asked', '1');
    show(6);
    scrollTo(0, 0);
    $('playGame').focus({ preventScroll: true });
  };
  askOptions(asking);

  if (!asking && !localStorage.getItem('fpvi-tour-done')) {
    dashTourActive = true;
    dashTourStep = 0;
  }
  dashRenderTour();
  dashStartStickLoop();
  dashScanBuilds(false);
  window.updateDashboardStatus();
  pollMonitor();
};
