'use strict';
// Dashboard Quick-Start Guide & Interactive Mini-Tour (Tab 6)

let dashRafId = 0;
let dashTourActive = false;
let dashTourStep = 0;
let dashBuilds = [];
let dashSelectedBuild = null;
let dashScanning = false;

window.launchButtonLabel = function (family) {
  const f = family || 'PengVIn';
  if (f === 'PengVIn') return L('Launch PengVIn Launcher', 'Abrir Launcher de PengVIn');
  if (f === 'Vodka') return L('Launch Vodka Launcher', 'Abrir Launcher de Vodka');
  return L('Launch LARP', 'Iniciar LARP');
};

window.dashPrimaryCtaLabel = function (family) {
  const f = family || 'PengVIn';
  if (f === 'PengVIn') return '▶  ' + L('Start Pilot & Open PengVIn Launcher', 'Iniciar Piloto y Abrir Launcher de PengVIn');
  if (f === 'Vodka') return '▶  ' + L('Start Pilot & Open Vodka Launcher', 'Iniciar Piloto y Abrir Launcher de Vodka');
  return '▶  ' + L('Start Pilot & Launch LARP', 'Iniciar Piloto e Iniciar LARP');
};

window.stopDashboardLoop = function () {
  if (dashRafId) {
    cancelAnimationFrame(dashRafId);
    dashRafId = 0;
  }
};

function dashFamilyHint(family) {
  if (family === 'Vodka') {
    return L(
      'Opens the official Vodka Launcher with FPVI host & plugin staged in mods/. Click Play inside it.',
      'Abre el Launcher oficial de Vodka con FPVI preparado en mods/. Pulsa Jugar en él.'
    );
  }
  if (family === 'LARP') {
    return L(
      'Launches the selected LARP build (or its launcher) with FPVI host & plugin loaded via mods/.',
      'Inicia la build LARP elegida (o su launcher) con FPVI cargado desde mods/.'
    );
  }
  return L(
    'Opens the official PengVIn Launcher (pengvin gui) with FPVI Camera enabled in Mods. Click Play inside it.',
    'Abre el Launcher oficial de PengVIn (pengvin gui) con FPVI Camera activado en Mods. Pulsa Jugar en él.'
  );
}

window.mountCustomPathsUI = function (container, onChange) {
  if (!container) return;
  container.innerHTML =
    '<div class="dashCustomHead">' +
      '<span class="kicker">' + L('CUSTOM BUILD FOLDERS', 'CARPETAS DE BUILDS') + '</span>' +
      '<button type="button" class="ghostBtn dashToggleAdd">+ ' + L('Add Game / Build Folder', 'Añadir carpeta') + '</button>' +
    '</div>' +
    '<div class="dashCustomAdd" hidden>' +
      '<input type="text" class="dashPathInput" placeholder="' + L('Absolute folder path…', 'Ruta de la carpeta…') + '">' +
      '<button type="button" class="primary dashPathSave">' + L('Save', 'Guardar') + '</button>' +
    '</div>' +
    '<div class="dashPathChips"></div>' +
    '<small class="dashPathMsg" role="status"></small>';

  const toggle = container.querySelector('.dashToggleAdd');
  const addRow = container.querySelector('.dashCustomAdd');
  const input = container.querySelector('.dashPathInput');
  const saveBtn = container.querySelector('.dashPathSave');
  const chips = container.querySelector('.dashPathChips');
  const msg = container.querySelector('.dashPathMsg');
  const headers = { 'X-FPVI-Client': 'hangar', 'Content-Type': 'application/json' };

  toggle.onclick = () => {
    addRow.hidden = !addRow.hidden;
    if (!addRow.hidden) input.focus();
  };

  function renderChips(paths) {
    chips.replaceChildren();
    (paths || []).forEach(p => {
      const chip = document.createElement('span');
      chip.className = 'dashPathChip';
      const label = document.createElement('span');
      label.textContent = p;
      label.title = p;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.textContent = '×';
      rm.title = L('Remove folder', 'Quitar carpeta');
      rm.setAttribute('aria-label', L('Remove ', 'Quitar ') + p);
      rm.onclick = async () => {
        try {
          const r = await fetch('/launcher/paths', {
            method: 'POST',
            headers,
            body: JSON.stringify({ action: 'remove', path: p }),
          });
          const data = await r.json();
          if (!r.ok) throw new Error(data?.error || 'error');
          renderChips(data.paths || []);
          msg.textContent = L('Folder removed.', 'Carpeta quitada.');
          if (onChange) onChange(data.paths || []);
        } catch (err) {
          msg.textContent = String(err.message || L('Could not remove folder.', 'No se pudo quitar la carpeta.'));
        }
      };
      chip.append(label, rm);
      chips.append(chip);
    });
  }

  async function loadPaths() {
    try {
      const r = await fetch('/launcher/paths', {
        headers: { 'X-FPVI-Client': 'hangar' },
        cache: 'no-store',
      });
      if (!r.ok) return;
      const data = await r.json();
      renderChips(data.paths || []);
    } catch {}
  }

  async function addPath() {
    const val = input.value.trim();
    if (!val) return;
    saveBtn.disabled = true;
    try {
      const r = await fetch('/launcher/paths', {
        method: 'POST',
        headers,
        body: JSON.stringify({ action: 'add', path: val }),
      });
      const data = await r.json();
      if (!r.ok) throw new Error(data?.error || 'error');
      input.value = '';
      addRow.hidden = true;
      renderChips(data.paths || []);
      msg.textContent = L('Folder added. Rescanning…', 'Carpeta añadida. Buscando…');
      if (onChange) onChange(data.paths || []);
    } catch (err) {
      msg.textContent = String(err.message || L('Invalid directory.', 'Carpeta no válida.'));
    } finally {
      saveBtn.disabled = false;
    }
  }

  saveBtn.onclick = addPath;
  input.onkeydown = e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addPath();
    }
  };

  loadPaths();
};

function dashTourSteps() {
  return [
    {
      title: L('Step 1 of 4 · Controller & Radio', 'Paso 1 de 4 · Mando o emisora'),
      body: L(
        'Plug in your USB radio or gamepad and move the sticks here to verify all four axes respond smoothly.',
        'Conecta tu emisora USB o mando y mueve los sticks aquí para comprobar que los cuatro ejes responden.'
      ),
    },
    {
      title: L('Step 2 of 4 · Drone, Mode & Rates', 'Paso 2 de 4 · Dron, modo y rates'),
      body: L(
        'Pick a flight mode (Acro for freestyle, Angle for self-level, 3D for inverted thrust) and tune your quad specs or rates.',
        'Elige el modo de vuelo (Acro, Angle, Horizon o 3D) y ajusta tu dron o sistema de rates antes de despegar.'
      ),
    },
    {
      title: L('Step 3 of 4 · Platform & Build', 'Paso 3 de 4 · Plataforma y build'),
      body: L(
        'Select your PengVIn, Vodka, or LARP build. PengVIn opens its official GUI launcher with FPVI Camera enabled automatically.',
        'Elige tu build de PengVIn, Vodka o LARP. PengVIn abre su launcher gráfico oficial con FPVI Camera activado.'
      ),
    },
    {
      title: L('Step 4 of 4 · Launch & Fly', 'Paso 4 de 4 · Lanzar y volar'),
      body: L(
        'Start the pilot and open your launcher, click Play, enter Story Mode on foot, press your camera key, and hold throttle down 0.4 s to arm.',
        'Inicia el piloto y abre el launcher, pulsa Jugar, entra a pie en modo historia, pulsa la tecla de cámara y mantén el gas abajo 0,4 s para armar.'
      ),
    },
  ];
}

function dashRenderTour() {
  const banner = $('dashTourBanner');
  const cards = [...document.querySelectorAll('.dashCard')];
  const btn = $('dashTourBtn');
  if (!banner) return;
  if (!dashTourActive) {
    banner.hidden = true;
    cards.forEach(c => c.classList.remove('dashStepHighlight', 'dimmed'));
    if (btn) btn.textContent = localStorage.getItem('fpvi-tour-done')
      ? L('✦ Restart Tour', '✦ Repetir Mini-Tour')
      : L('✦ Start Guided Tour', '✦ Iniciar Mini-Tour');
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
    : L('Next →', 'Siguiente →');
  cards.forEach((c, idx) => {
    c.classList.toggle('dashStepHighlight', idx === dashTourStep);
    c.classList.toggle('dimmed', idx !== dashTourStep);
  });
  if (btn) btn.textContent = L('✦ Restart Tour', '✦ Repetir Mini-Tour');
}

function dashReadiness() {
  const hasPad = window.Radio && Radio.list().length > 0;
  const hasDrone = !!(profile.craft && profile.craft.massG > 0);
  const hasBuild = !!(dashSelectedBuild && dashSelectedBuild.compatible) || (dashBuilds.length > 0 && dashBuilds.some(b => b.compatible));
  const readyToFly = !!(serverState?.game || serverState?.world);
  return [hasPad, hasDrone, hasBuild, readyToFly];
}

window.updateDashboardStatus = function () {
  if (current !== 6 || !$('dashReadyScore')) return;
  const flags = dashReadiness();
  const count = flags.filter(Boolean).length;
  const score = $('dashReadyScore');
  score.textContent = count + '/4 ' + L('READY', 'LISTO');
  score.classList.toggle('complete', count === 4);
  const fill = $('dashProgressFill');
  if (fill) fill.style.width = (count * 25) + '%';

  const pillIds = ['dashPill0', 'dashPill1', 'dashPill2', 'dashPill3'];
  pillIds.forEach((id, idx) => {
    const el = $(id);
    if (el) el.classList.toggle('ok', !!flags[idx]);
  });

  const s1 = $('dashState1');
  if (s1) {
    s1.textContent = flags[0] ? L('✓ Ready', '✓ Listo') : L('Connect pad', 'Conecta mando');
    s1.className = 'dashState ' + (flags[0] ? 'ok' : 'warn');
  }
  const s3 = $('dashState3');
  if (s3) {
    s3.textContent = flags[2] ? L('✓ Ready', '✓ Listo') : L('Select build', 'Elige build');
    s3.className = 'dashState ' + (flags[2] ? 'ok' : 'warn');
  }
  const s4 = $('dashState4');
  if (s4) {
    s4.textContent = serverState?.world ? L('● In-Game', '● En juego') : serverState?.game ? L('● Pilot Live', '● Piloto activo') : L('Idle', 'En espera');
    s4.className = 'dashState ' + (serverState?.game ? 'ok' : '');
  }

  const pBridge = $('dashStBridge');
  const pPilot = $('dashStPilot');
  const pGame = $('dashStGame');
  const pWorld = $('dashStWorld');
  if (pBridge) {
    const ok = !!serverState;
    pBridge.classList.toggle('on', ok);
    pBridge.lastElementChild.textContent = ok ? 'LIVE' : 'OFF';
  }
  if (pPilot) {
    const ok = !!serverState?.game;
    pPilot.classList.toggle('on', ok);
    pPilot.lastElementChild.textContent = ok ? L('ON', 'ON') : L('OFF', 'OFF');
  }
  if (pGame) {
    const ok = !!(serverState?.game && (performance.now() - lastMotion < 600));
    pGame.classList.toggle('on', ok);
    pGame.lastElementChild.textContent = ok ? L('LINKED', 'ACTIVO') : L('IDLE', 'ESPERA');
  }
  if (pWorld) {
    const ok = !!serverState?.world;
    pWorld.classList.toggle('on', ok);
    pWorld.lastElementChild.textContent = ok ? L('OK', 'OK') : '—';
  }

  const stopBtn = $('stopPilot');
  if (stopBtn) stopBtn.disabled = launching;
};

function dashApplySelectedBuild(build, save) {
  dashSelectedBuild = build || null;
  const family = build?.family || window.fpviFamily || 'PengVIn';
  window.fpviFamily = family;
  const hint = $('dashFamilyHint');
  if (hint) hint.textContent = dashFamilyHint(family);
  const keyWrap = $('dashKeyWrap');
  const keySel = $('dashCamKey');
  if (keyWrap && keySel) {
    keyWrap.hidden = !build || family === 'PengVIn';
    if (!keyWrap.hidden) {
      keySel.value = camKey();
      if (profile.cameraKey !== keySel.value) {
        profile.cameraKey = keySel.value;
        persist();
      }
    }
  }
  const cta = $('playGame');
  if (cta) {
    cta.textContent = window.dashPrimaryCtaLabel(family);
    const hasCompat = !!build?.compatible;
    cta.dataset.ready = hasCompat ? 'yes' : (location.port === '8765' ? 'no' : 'yes');
    if (location.port === '8765' || window.fpviForceBuilds) {
      cta.disabled = !hasCompat || launching;
    }
  }
  const camCheck = $('dashCheckKey');
  if (camCheck) camCheck.textContent = camKey();
  if (save && build?.id) {
    profile.buildId = build.id;
    persist();
  }
  window.updateDashboardStatus();
}

async function dashScanBuilds(refresh) {
  const sel = $('dashBuildSelect');
  const btn = $('dashRescan');
  const status = $('dashBuildStatus');
  if (!sel || dashScanning) return;
  if (location.port !== '8765' && !window.fpviForceBuilds) {
    sel.replaceChildren(new Option(L('PengVIn (auto-detect on live port 8765)', 'PengVIn (autodetección en puerto 8765)'), 'auto'));
    dashBuilds = [];
    dashApplySelectedBuild(null, false);
    if (status) status.textContent = L('Start via abrir-hangar to scan local builds.', 'Abre desde abrir-hangar para buscar builds locales.');
    return;
  }
  dashScanning = true;
  if (btn) btn.disabled = true;
  if (status) status.textContent = L('Scanning local builds…', 'Buscando builds locales…');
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
      await new Promise(resolve => setTimeout(resolve, 220));
      if (!sel.isConnected) return;
    }
    const builds = Array.isArray(data?.builds) ? data.builds : [];
    dashBuilds = builds;
    const avail = builds.filter(b => b.compatible);
    sel.replaceChildren();
    if (!avail.length) {
      sel.add(new Option(L('No compatible builds found', 'No se encontraron builds compatibles'), ''));
      dashApplySelectedBuild(null, false);
      if (status) status.textContent = L('Add a game or build folder below and rescan.', 'Añade una carpeta abajo y vuelve a buscar.');
      return;
    }
    const order = ['PengVIn', 'Vodka', 'LARP'];
    const famMap = new Map();
    avail.forEach(b => {
      const fam = b.family || 'PengVIn';
      if (!famMap.has(fam)) famMap.set(fam, []);
      famMap.get(fam).push(b);
    });
    const families = [...order.filter(f => famMap.has(f)), ...[...famMap.keys()].filter(f => !order.includes(f))];
    families.forEach(fam => {
      const grp = document.createElement('optgroup');
      grp.label = fam + ' (' + famMap.get(fam).length + ')';
      famMap.get(fam).forEach(b => {
        const txt = b.label + (b.default ? L(' (default)', ' (predeterminada)') : '');
        grp.append(new Option(txt, b.id));
      });
      sel.append(grp);
    });
    const picked = avail.find(b => b.id === profile.buildId) || avail.find(b => b.default) || avail[0];
    sel.value = picked.id;
    dashApplySelectedBuild(picked, !profile.buildId && !picked.default);
    if (status) status.textContent = picked.path;
  } catch {
    if (status) status.textContent = L('Build scan unavailable.', 'No se pudo buscar builds.');
  } finally {
    dashScanning = false;
    if (btn) btn.disabled = false;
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
          sel.add(new Option(L('No controller detected — move a stick', 'Sin mando detectado — mueve un stick'), ''));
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
  const m = typeof estimateCraftMetrics === 'function' ? estimateCraftMetrics(c) : { tw: 0, vMax: 4.2 * c.cells };
  const rModel = (typeof RATE_MODELS !== 'undefined' && RATE_MODELS[profile.rateType | 0]) ? RATE_MODELS[profile.rateType | 0].name : 'Betaflight';
  const pidProf = 'P' + ((profile.pidProfile | 0) + 1);
  const fObj = profile.feel || DEFAULT_FEEL;
  const feelLabel = (fObj.propPower === 100 && fObj.drag === 100 && fObj.lift === 100) ? L('1:1 Stock', '1:1 Serie') : (fObj.propPower + '%');
  const fm = profile.flightMode | 0;
  const fam = window.fpviFamily || 'PengVIn';
  const keyOpts = FREE_KEYS.map(k => '<option value="' + k + '">' + k + '</option>').join('');

  $('panel').innerHTML =
    '<div class="dashWrap">' +
      '<div class="dashHeader">' +
        '<div class="dashHeaderLeft">' +
          '<div class="dashTitleRow">' +
            '<h3>' + L('Quick-Start Flight Checklist', 'Guía rápida de vuelo') + '</h3>' +
            '<span id="dashReadyScore" class="dashReadyScore">0/4 ' + L('READY', 'LISTO') + '</span>' +
          '</div>' +
          '<div class="dashProgressBar"><div id="dashProgressFill" class="dashProgressFill"></div></div>' +
          '<div class="dashReadyPills">' +
            '<span id="dashPill0" class="dashPill">1. ' + L('Radio / Gamepad', 'Emisora / Mando') + '</span>' +
            '<span id="dashPill1" class="dashPill">2. ' + L('Drone & Feel', 'Dron y Tacto') + '</span>' +
            '<span id="dashPill2" class="dashPill">3. ' + L('Platform & Build', 'Plataforma y Build') + '</span>' +
            '<span id="dashPill3" class="dashPill">4. ' + L('Launch & Fly', 'Lanzar y Volar') + '</span>' +
          '</div>' +
          '<div class="dashCompatStrip">' +
            ['Windows', 'Linux', 'PengVIn', 'Vodka', 'LARP'].map(t => '<span class="dashCompatBadge">' + t + '</span>').join('') +
          '</div>' +
        '</div>' +
        '<div class="dashHeaderRight">' +
          '<button type="button" id="dashTourBtn" class="dashTourBtn">✦ ' + L('Start Guided Tour', 'Iniciar Mini-Tour') + '</button>' +
        '</div>' +
      '</div>' +

      '<div id="dashTourBanner" class="dashTourBanner" hidden>' +
        '<div class="dashTourInfo">' +
          '<strong id="dashTourTitle"></strong>' +
          '<p id="dashTourBody"></p>' +
        '</div>' +
        '<div class="dashTourActions">' +
          '<button type="button" id="dashTourBack">' + L('Back', 'Atrás') + '</button>' +
          '<button type="button" id="dashTourNext" class="primary">' + L('Next →', 'Siguiente →') + '</button>' +
          '<button type="button" id="dashTourSkip" class="ghostBtn">' + L('Skip', 'Omitir') + '</button>' +
        '</div>' +
      '</div>' +

      '<div class="dashGrid">' +
        // Step 1
        '<div class="dashCard" data-tour-step="0">' +
          '<div class="dashCardHead">' +
            '<div class="dashStepTitle"><span class="dashNum">1</span><h4>' + L('Connect & Test Controller / Radio', 'Conecta y prueba tu mando') + '</h4></div>' +
            '<span id="dashState1" class="dashState">—</span>' +
          '</div>' +
          '<div class="dashPadRow"><select id="dashPadSelect" aria-label="' + L('Controller', 'Mando') + '"></select></div>' +
          '<div class="dashMiniSticks">' +
            '<div class="dashMiniStickWrap"><div class="dashMiniStick"><i id="dashLeftDot"></i></div>Yaw / ' + names[3] + '</div>' +
            '<div class="dashMiniStickWrap"><div class="dashMiniStick right"><i id="dashRightDot"></i></div>Roll / Pitch</div>' +
          '</div>' +
          '<div class="dashQuickLinks">' +
            '<button type="button" id="dashGoRadio">' + L('Calibrate Endpoints →', 'Calibrar extremos →') + '</button>' +
            '<button type="button" id="dashGoKeys">' + L('Keyboard Practice →', 'Práctica teclado →') + '</button>' +
          '</div>' +
        '</div>' +

        // Step 2
        '<div class="dashCard" data-tour-step="1">' +
          '<div class="dashCardHead">' +
            '<div class="dashStepTitle"><span class="dashNum">2</span><h4>' + L('Choose Drone, Flight Mode & Rates', 'Dron, modo de vuelo y rates') + '</h4></div>' +
            '<span class="dashState ok">✓ ' + L('Ready', 'Listo') + '</span>' +
          '</div>' +
          '<div class="dashSpecRow">' +
            '<span class="dashSpecBadge">' + c.cells + 'S · ' + c.massG + ' g · ' + c.kv + ' KV</span>' +
            '<span class="dashRateBadge">' + L('Rates: ', 'Rates: ') + rModel + '</span>' +
          '</div>' +
          '<div class="dashTelemetryGrid">' +
            '<div><span>T/W</span><b>' + (m.tw ? m.tw.toFixed(1) + ':1' : '—') + '</b></div>' +
            '<div><span>' + L('Mass', 'Masa') + '</span><b>' + c.massG + ' g</b></div>' +
            '<div><span>' + L('Battery', 'Batería') + '</span><b>' + c.cells + 'S ' + c.capacityMah + '</b></div>' +
            '<div><span>PID</span><b>' + pidProf + '</b></div>' +
            '<div><span>' + L('Feel', 'Tacto') + '</span><b>' + feelLabel + '</b></div>' +
          '</div>' +
          '<div class="dashModePills" role="group" aria-label="' + L('Flight mode', 'Modo de vuelo') + '">' +
            modeNames.map((n, i) => '<button type="button" data-dash-mode="' + i + '" aria-pressed="' + (i === fm) + '">' + n + '</button>').join('') +
          '</div>' +
          '<div class="dashQuickLinks">' +
            '<button type="button" id="dashGo3D">' + L('3D Drone & Wind →', 'Dron 3D y Viento →') + '</button>' +
            '<button type="button" id="dashGoRates">' + L('PID & Rates →', 'PID y Rates →') + '</button>' +
            '<button type="button" id="dashGoSim">' + L('30s Practice Flight →', 'Vuelo práctica 30s →') + '</button>' +
          '</div>' +
        '</div>' +

        // Step 3
        '<div class="dashCard" data-tour-step="2">' +
          '<div class="dashCardHead">' +
            '<div class="dashStepTitle"><span class="dashNum">3</span><h4>' + L('Select Platform & Game Build', 'Plataforma y build del juego') + '</h4></div>' +
            '<span id="dashState3" class="dashState">—</span>' +
          '</div>' +
          '<div class="dashBuildControls">' +
            '<div class="dashBuildRow">' +
              '<select id="dashBuildSelect" aria-label="' + L('Game build', 'Build del juego') + '"></select>' +
              '<button type="button" id="dashRescan">↻ ' + L('Rescan', 'Buscar') + '</button>' +
            '</div>' +
            '<label id="dashKeyWrap" class="dashKeyRow" hidden>' +
              '<span>' + L('Camera key', 'Tecla cámara') + '</span>' +
              '<select id="dashCamKey">' + keyOpts + '</select>' +
              '<small>' + L('Free keys for Vodka/LARP', 'Teclas libres para Vodka/LARP') + '</small>' +
            '</label>' +
            '<div id="dashFamilyHint" class="dashHintBox">' + dashFamilyHint(fam) + '</div>' +
            '<small id="dashBuildStatus" class="hint" style="margin:0;overflow-wrap:anywhere"></small>' +
            '<div id="dashCustomPaths" class="dashCustomPaths"></div>' +
          '</div>' +
        '</div>' +

        // Step 4
        '<div class="dashCard" data-tour-step="3">' +
          '<div class="dashCardHead">' +
            '<div class="dashStepTitle"><span class="dashNum">4</span><h4>' + L('Launch & In-Game Checklist', 'Lanzar y lista en juego') + '</h4></div>' +
            '<span id="dashState4" class="dashState">—</span>' +
          '</div>' +
          '<div class="dashCtaCol">' +
            '<button id="playGame" type="button" class="primary" data-action="launch">' + window.dashPrimaryCtaLabel(fam) + '</button>' +
            '<div class="dashCtaRow">' +
              '<button id="startPilot" type="button" data-action="start">' + L('Start Pilot Only', 'Solo piloto') + '</button>' +
              '<button id="stopPilot" type="button" data-action="stop">' + L('Stop Pilot', 'Detener piloto') + '</button>' +
            '</div>' +
            '<span id="actionState" role="status"></span>' +
          '</div>' +
          '<div class="dashStatusStrip">' +
            '<div id="dashStBridge" class="dashStatusPill"><span>' + L('400 Hz Bridge', 'Puente 400 Hz') + '</span><b>OFF</b></div>' +
            '<div id="dashStPilot" class="dashStatusPill"><span>' + L('RC Pilot', 'Piloto RC') + '</span><b>OFF</b></div>' +
            '<div id="dashStGame" class="dashStatusPill"><span>' + L('Game / Launcher', 'Juego / Launcher') + '</span><b>IDLE</b></div>' +
            '<div id="dashStWorld" class="dashStatusPill"><span>' + L('In-Game World', 'Mundo') + '</span><b>—</b></div>' +
          '</div>' +
          '<ol class="dashChecklist">' +
            '<li><span>1</span><span>' + L('Click Play in launcher & enter Story Mode on foot.', 'Pulsa Jugar en el launcher y entra a pie en modo historia.') + '</span></li>' +
            '<li><span>2</span><span>' + L('Press ', 'Pulsa ') + '<kbd id="dashCheckKey">' + camKey() + '</kbd>' + L(' to toggle FPV camera.', ' para activar la cámara FPV.') + '</span></li>' +
            '<li><span>3</span><span>' + L('Hold throttle down 0.4 s to arm (centred in 3D).', 'Mantén el gas abajo 0,4 s para armar (centrado en 3D).') + '</span></li>' +
            '<li><span>4</span><span>' + L('Press <kbd>F8</kbd> anytime to pause mid-air & tune live; <kbd>L3</kbd> rights, <kbd>R3</kbd> respawns.', 'Pulsa <kbd>F8</kbd> para pausar y ajustar en vivo; <kbd>L3</kbd> endereza, <kbd>R3</kbd> reaparece.') + '</span></li>' +
          '</ol>' +
        '</div>' +
      '</div>' +
    '</div>';

  // Quick links
  $('dashGoRadio').onclick = () => show(0);
  $('dashGoKeys').onclick = () => show(5);
  $('dashGo3D').onclick = () => show(3);
  $('dashGoRates').onclick = () => show(2);
  $('dashGoSim').onclick = () => show(5);

  // Flight mode pills
  document.querySelectorAll('[data-dash-mode]').forEach(btn => {
    btn.onclick = () => {
      profile.flightMode = +btn.dataset.dashMode;
      persist();
      show(6);
    };
  });

  // Pad selector
  $('dashPadSelect').onchange = e => {
    const list = Radio.list();
    device = list.find(d => d.index === +e.target.value) || list[0];
  };

  // Build selector + camera key + rescan + custom folders
  $('dashBuildSelect').onchange = e => {
    const found = dashBuilds.find(b => b.id === e.target.value);
    if (found) dashApplySelectedBuild(found, true);
    if ($('dashBuildStatus') && found) $('dashBuildStatus').textContent = found.path;
  };
  $('dashCamKey').onchange = e => {
    profile.cameraKey = e.target.value;
    persist();
    const k = $('dashCheckKey');
    if (k) k.textContent = camKey();
  };
  $('dashRescan').onclick = () => dashScanBuilds(true);
  window.mountCustomPathsUI($('dashCustomPaths'), () => dashScanBuilds(true));

  // Guided Mini-Tour controls
  $('dashTourBtn').onclick = () => {
    dashTourActive = true;
    dashTourStep = 0;
    dashRenderTour();
  };
  $('dashTourBack').onclick = () => {
    dashTourStep = Math.max(0, dashTourStep - 1);
    dashRenderTour();
  };
  $('dashTourNext').onclick = () => {
    if (dashTourStep >= 3) {
      dashTourActive = false;
      localStorage.setItem('fpvi-tour-done', '1');
    } else {
      dashTourStep += 1;
    }
    dashRenderTour();
  };
  $('dashTourSkip').onclick = () => {
    dashTourActive = false;
    localStorage.setItem('fpvi-tour-done', '1');
    dashRenderTour();
  };

  if (!localStorage.getItem('fpvi-tour-done')) {
    dashTourActive = true;
    dashTourStep = 0;
  }
  dashRenderTour();
  dashStartStickLoop();
  dashScanBuilds(false);
  window.updateDashboardStatus();
  pollMonitor();
};
