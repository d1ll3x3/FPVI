'use strict';
/* Pro Radio / Receiver Studio (Tab 0) — v1.0.0
 * Provides 6-step Guided Stick Calibration Wizard, Stick Modes 1-4,
 * Subtrim & Endpoints, 1-click Quick Presets, AUX Switch/Button Mapper,
 * and Live Raw USB HID Inspector. */

(function () {
  const CH_COLORS = [channelColors[3], channelColors[2], channelColors[0], channelColors[1]];
  const STICK_MODES = {
    1: { lx: 2, ly: 1, rx: 0, ry: 3 }, // Left: Yaw/Pitch, Right: Roll/Throttle
    2: { lx: 2, ly: 3, rx: 0, ry: 1 }, // Left: Yaw/Throttle, Right: Roll/Pitch (default)
    3: { lx: 0, ly: 1, rx: 2, ry: 3 }, // Left: Roll/Pitch, Right: Yaw/Throttle
    4: { lx: 0, ly: 3, rx: 2, ry: 1 }  // Left: Roll/Throttle, Right: Yaw/Pitch
  };
  const CH_SHORT = () => ['Roll', 'Pitch', 'Yaw', L('Thr', 'Gas')];

  const AUX_SLOTS = () => [
    {
      id: 'arm',
      title: L('Arm / Disarm', 'Armar / Desarmar'),
      hint: L('A button changes it with each press; a switch arms when up', 'Un botón lo cambia con cada pulsación; un interruptor arma arriba'),
      kind: '2pos'
    },
    {
      id: 'turtle',
      title: L('Turtle / Right Drone', 'Turtle / Enderezar'),
      hint: L('Puts the drone back on its feet', 'Pone el dron otra vez de pie'),
      kind: 'edge'
    },
    {
      id: 'respawn',
      title: L('Respawn', 'Reaparecer'),
      hint: L('Back to the start, repaired', 'Vuelve al inicio, reparado'),
      kind: 'edge'
    },
    {
      id: 'set_spawn',
      title: L('Set Spawn Here', 'Fijar spawn aquí'),
      hint: L('The place to respawn', 'El sitio donde reapareces'),
      kind: 'edge'
    },
    {
      id: 'flight_mode',
      title: L('Flight Mode', 'Modo de vuelo'),
      hint: L('3-position switch, or a button that goes round', 'Interruptor de 3 posiciones, o un botón que va pasando'),
      kind: '3pos'
    },
    {
      id: 'cycle_pid',
      title: L('Cycle PID Profile', 'Cambiar perfil PID'),
      hint: L('Next PID profile', 'Siguiente perfil de PID'),
      kind: 'edge'
    },
    {
      id: 'cycle_osd',
      title: L('Cycle OSD Profile', 'Cambiar perfil OSD'),
      hint: L('Next OSD profile', 'Siguiente perfil de OSD'),
      kind: 'edge'
    }
  ];

  // Shared helpers exposed globally for menu.js / dashboard.js / flight.js / hangar.js
  window.getStickMode = function () {
    const m = Number(profile?.stickMode ?? profile?.camera?.bf?.stickMode ?? 2);
    return (m >= 1 && m <= 4) ? (m | 0) : 2;
  };
  window.stickModeAxes = function (mode) {
    const m = (mode >= 1 && mode <= 4) ? (mode | 0) : window.getStickMode();
    return STICK_MODES[m] || STICK_MODES[2];
  };
  window.radioCenter = function (m) {
    const lo = Number.isFinite(m?.min) ? m.min : -1;
    const hi = Number.isFinite(m?.max) ? m.max : 1;
    return Number.isFinite(m?.center) ? m.center : (lo + hi) / 2;
  };

  function setStickMode(mode) {
    const m = Math.max(1, Math.min(4, mode | 0));
    profile.stickMode = m;
    profile.camera = profile.camera || { fov: 110, tilt: 10, hud: true, cross: true };
    if (typeof ensureBf === 'function') {
      ensureBf(profile.camera).stickMode = m;
    } else if (profile.camera.bf && typeof profile.camera.bf === 'object') {
      profile.camera.bf.stickMode = m;
    }
    persist();
    if (typeof bfOsdPayload === 'function' && profile.camera?.bf) {
      fetch('/osd', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-FPVI-Client': 'hangar' },
        body: JSON.stringify(bfOsdPayload(profile.camera)),
        signal: AbortSignal.timeout(1000)
      }).catch(() => {});
    }
    // Update gimbal titles, deadband box, and mode button pressed state
    document.querySelectorAll('[data-stick-mode]').forEach(b => {
      b.setAttribute('aria-pressed', String(+b.dataset.stickMode === m));
    });
    updateGimbalLabels();
    updateDeadbandBoxes();
    setMsg(L('Stick Mode ' + m + ' saved & synced to OSD.', 'Modo de sticks ' + m + ' guardado y sincronizado con OSD.'));
  }

  function clampCenter(min, center, max) {
    if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) return 0;
    const eps = Math.min(0.01, (max - min) * 0.05);
    if (!Number.isFinite(center)) return (min + max) / 2;
    return Math.max(min + eps, Math.min(max - eps, center));
  }

  function round3(v) {
    return Math.round(v * 1000) / 1000;
  }

  function setMsg(text, warn) {
    const el = $('msg');
    if (!el) return;
    el.textContent = text;
    el.className = 'rsMsg' + (warn ? ' warn' : '');
  }

  // Wizard & runtime state
  let wizard = null;        // null or { step, baseline, detected, mins, maxs, centers, stableSince }
  let auxListen = null;     // null or { slotId, baseButtons, baseAxes }
  let rawRateHz = 0;
  let lastRawSnap = '';
  let lastRawChangeAt = 0;
  let rateSamples = [];
  let cachedAuxDom = {};

  function stopWizardState() {
    wizard = null;
    auxListen = null;
  }
  window.stopRadioTab = stopWizardState;

  function ensureAuxBucket(devKey) {
    if (!profile.aux || typeof profile.aux !== 'object') profile.aux = {};
    if (!profile.aux[devKey] || typeof profile.aux[devKey] !== 'object') return {};
    return profile.aux[devKey];
  }

  function saveAuxBinding(devKey, slotId, binding) {
    if (!profile.aux || typeof profile.aux !== 'object') profile.aux = {};
    if (!profile.aux[devKey] || typeof profile.aux[devKey] !== 'object') profile.aux[devKey] = {};
    if (binding) {
      profile.aux[devKey][slotId] = binding;
    } else {
      delete profile.aux[devKey][slotId];
      if (!Object.keys(profile.aux[devKey]).length) delete profile.aux[devKey];
    }
    persist();
    sendAux(devKey);
  }

  // The pilot in flight takes the change at once.
  function sendAux(devKey) {
    if (location.port !== '8765') return;
    fetch('/launcher/aux', { method: 'POST', headers: { 'X-FPVI-Client': 'hangar', 'Content-Type': 'application/json' },
      body: JSON.stringify({ [devKey]: profile.aux[devKey] || {} }), signal: AbortSignal.timeout(3000) }).catch(() => {});
  }

  // A switch keeps its position and is read as it is; with a button each press changes. Only matters here.
  const HOLDS = ['arm', 'flight_mode'];

  function formatAuxBinding(b) {
    if (!b || typeof b !== 'object') return L('Unassigned', 'Sin asignar');
    if (b.kind === 'button') return L('Button ' + (b.index + 1) + ' (B' + (b.index + 1) + ')', 'Botón ' + (b.index + 1) + ' (B' + (b.index + 1) + ')');
    if (b.kind === 'axis') return L('Axis ' + (b.axis + 1) + ' (AX ' + (b.axis + 1) + ')', 'Eje ' + (b.axis + 1) + ' (AX ' + (b.axis + 1) + ')');
    return L('Unassigned', 'Sin asignar');
  }

  function evalAuxState(slot, binding, pad) {
    if (!binding || !pad) return { label: L('Idle', 'Reposo'), cls: '' };
    if (binding.kind === 'button') {
      const v = pad.buttons[binding.index] ?? 0;
      if (binding.hold && slot.id === 'arm')
        return v > 0.5
          ? { label: L('HIGH · ARMED', 'ALTO · ARMADO'), cls: 'on' }
          : { label: L('LOW · DISARMED', 'BAJO · DESARMADO'), cls: 'hot' };
      return v > 0.5
        ? { label: L('Active', 'Activo'), cls: 'on' }
        : { label: L('Idle', 'Reposo'), cls: '' };
    }
    if (binding.kind === 'axis') {
      const raw = pad.axes[binding.axis];
      if (!Number.isFinite(raw)) return { label: '—', cls: '' };
      const lo = Number.isFinite(binding.min) ? binding.min : -1;
      const hi = Number.isFinite(binding.max) ? binding.max : 1;
      const mid = (lo + hi) / 2;
      const half = Math.max(1e-6, (hi - lo) / 2);
      let u = Math.max(-1, Math.min(1, (raw - mid) / half));
      if (binding.invert) u = -u;
      if (slot.id === 'flight_mode') {
        if (u < -0.33) return { label: 'LOW · ACRO', cls: 'on' };
        if (u > 0.33) return { label: 'HIGH · ANGLE', cls: 'hot' };
        return { label: 'MID · HORIZON', cls: 'warn' };
      }
      if (slot.id === 'arm') {
        return u >= 0.25
          ? { label: L('HIGH · ARMED', 'ALTO · ARMADO'), cls: 'on' }
          : { label: L('LOW · DISARMED', 'BAJO · DESARMADO'), cls: 'hot' };
      }
      if (u >= 0.33) return { label: L('HIGH', 'ALTO'), cls: 'on' };
      if (u <= -0.33) return { label: L('LOW', 'BAJO'), cls: '' };
      return { label: L('MID', 'MED'), cls: 'warn' };
    }
    return { label: L('Idle', 'Reposo'), cls: '' };
  }

  function applyPreset(kind) {
    if (!device || !mapping) return;
    const maxAx = Math.max(0, device.axes - 1);
    const clampAx = a => Math.min(maxAx, a);
    let axes, inv, dead, label;
    if (kind === 'aetr') {
      axes = [0, 1, 3, 2].map(clampAx);
      inv = [false, false, false, false];
      dead = [0, 0, 0, 0];
      label = 'EdgeTX / OpenTX (AETR · 0%)';
    } else if (kind === 'taer') {
      axes = [1, 2, 3, 0].map(clampAx);
      inv = [false, false, false, false];
      dead = [0, 0, 0, 0];
      label = 'EdgeTX / OpenTX (TAER · 0%)';
    } else if (kind === 'reta') {
      axes = [2, 1, 0, 3].map(clampAx);
      inv = [false, false, false, false];
      dead = [0, 0, 0, 0];
      label = 'RETA (0%)';
    } else {
      axes = [2, 3, 0, 1].map(clampAx);
      inv = [false, true, false, true];
      dead = [0.05, 0.05, 0.05, 0];
      label = 'Gamepad Mode 2 (5% · 0% Thr)';
    }
    mapping.forEach((m, i) => {
      m.axis = axes[i];
      m.min = -1;
      m.center = 0;
      m.max = 1;
      m.invert = inv[i];
      m.deadband = dead[i];
    });
    persist();
    window.radioTab();
    setMsg(L('Preset applied: ', 'Preset aplicado: ') + label);
  }

  function applySubtrimNow() {
    if (!device || !mapping) return;
    const pad = Radio.read(device.index);
    if (!pad) return;
    mapping.forEach((m, i) => {
      if (i === 3) {
        // Never apply asymmetric subtrim or deadband to Throttle
        m.center = round3((m.min + m.max) / 2);
        m.deadband = 0;
        return;
      }
      const x = pad.axes[m.axis];
      if (Number.isFinite(x)) {
        m.center = round3(clampCenter(m.min, x, m.max));
      }
    });
    persist();
    window.radioTab();
    setMsg(L('Stick centers (subtrim) captured for Roll / Pitch / Yaw. Throttle kept at midpoint (0% deadband).',
      'Centros (subtrim) capturados para Roll / Pitch / Yaw. Gas en punto medio (0 % zona muerta).'));
  }

  function updateGimbalLabels() {
    const map = window.stickModeAxes(window.getStickMode());
    const sh = CH_SHORT();
    const lt = $('rsLeftTitle'), rt = $('rsRightTitle');
    if (lt) lt.textContent = L('LEFT · ', 'IZQ · ') + sh[map.lx] + ' / ' + sh[map.ly];
    if (rt) rt.textContent = L('RIGHT · ', 'DER · ') + sh[map.rx] + ' / ' + sh[map.ry];
    const lTop = $('rsLeftTop'), lRight = $('rsLeftRight'), rTop = $('rsRightTop'), rRight = $('rsRightRight');
    if (lTop) lTop.textContent = sh[map.ly].toUpperCase();
    if (lRight) lRight.textContent = sh[map.lx].toUpperCase();
    if (rTop) rTop.textContent = sh[map.ry].toUpperCase();
    if (rRight) rRight.textContent = sh[map.rx].toUpperCase();
    const lxl = $('rsLxName'), lyl = $('rsLyName'), rxl = $('rsRxName'), ryl = $('rsRyName');
    if (lxl) lxl.textContent = sh[map.lx];
    if (lyl) lyl.textContent = sh[map.ly];
    if (rxl) rxl.textContent = sh[map.rx];
    if (ryl) ryl.textContent = sh[map.ry];
  }

  function updateDeadbandBoxes() {
    if (!mapping) return;
    const map = window.stickModeAxes(window.getStickMode());
    const setBox = (id, chX, chY) => {
      const el = $(id);
      if (!el) return;
      const dx = chX === 3 ? 0 : Math.max(0, Math.min(0.25, mapping[chX]?.deadband || 0));
      const dy = chY === 3 ? 0 : Math.max(0, Math.min(0.25, mapping[chY]?.deadband || 0));
      el.hidden = dx <= 0 && dy <= 0;
      el.style.width = (dx > 0 ? Math.max(4, dx * 100) : 100) + '%';
      el.style.height = (dy > 0 ? Math.max(4, dy * 100) : 100) + '%';
      el.style.borderTopWidth = dy > 0 ? '1px' : '0px';
      el.style.borderBottomWidth = dy > 0 ? '1px' : '0px';
      el.style.borderLeftWidth = dx > 0 ? '1px' : '0px';
      el.style.borderRightWidth = dx > 0 ? '1px' : '0px';
    };
    setBox('rsDeadLeft', map.lx, map.ly);
    setBox('rsDeadRight', map.rx, map.ry);
  }

  // --- 6-Step Guided Calibration Wizard ---
  const WIZ_STEP_ORDER = [
    null, // Step 0: Center & Rest
    3,    // Step 1: Throttle UP
    2,    // Step 2: Yaw RIGHT
    1,    // Step 3: Pitch FORWARD (nose down)
    0,    // Step 4: Roll RIGHT
    'all' // Step 5: Full Swirl Endpoints & Subtrim
  ];

  function startWizard() {
    if (!device) return;
    const pad = Radio.read(device.index);
    const n = device.axes;
    wizard = {
      step: 0,
      baseline: pad ? pad.axes.slice() : new Array(n).fill(0),
      detected: [null, null, null, null], // indexed by channel 0=Roll,1=Pitch,2=Yaw,3=Throttle
      mins: new Array(n).fill(Infinity),
      maxs: new Array(n).fill(-Infinity),
      centers: pad ? pad.axes.slice() : new Array(n).fill(0),
      error: ''
    };
    renderWizard();
  }

  function wizardStepMeta(step) {
    return [
      {
        title: L('Step 1/6 · Center & Rest', 'Paso 1/6 · Centro y reposo'),
        body: L(
          'Center Roll, Pitch, and Yaw sticks and let go. Keep Throttle anywhere comfortable. Click Capture Center to lock your resting baseline.',
          'Centra los sticks de Roll, Pitch y Yaw y suéltalos. Deja el Gas quieto. Pulsa Capturar centro para registrar la línea base.'
        )
      },
      {
        title: L('Step 2/6 · Move Throttle UP', 'Paso 2/6 · Sube el Gas'),
        body: L(
          'Smoothly push your Throttle stick all the way UP (and hold). We auto-detect the axis, set direction (invert), and enforce 0% deadband.',
          'Sube el stick de Gas suavemente hasta arriba. Detectaremos el eje, el sentido (invertir) y fijaremos 0 % de zona muerta.'
        )
      },
      {
        title: L('Step 3/6 · Move Yaw RIGHT', 'Paso 3/6 · Mueve Yaw a la DERECHA'),
        body: L(
          'Push Yaw all the way RIGHT (and hold). We auto-detect a distinct axis and set direction automatically.',
          'Empuja el Yaw a la DERECHA. Detectaremos un eje distinto y su dirección automáticamente.'
        )
      },
      {
        title: L('Step 4/6 · Move Pitch FORWARD', 'Paso 4/6 · Mueve Pitch ADELANTE'),
        body: L(
          'Push Pitch FORWARD (nose down) and hold. We auto-detect the distinct axis and configure polarity.',
          'Empuja el Pitch hacia ADELANTE (morro abajo). Detectaremos el eje y su polaridad.'
        )
      },
      {
        title: L('Step 5/6 · Move Roll RIGHT', 'Paso 5/6 · Mueve Roll a la DERECHA'),
        body: L(
          'Push Roll all the way RIGHT and hold. We auto-detect the remaining axis and configure polarity.',
          'Empuja el Roll a la DERECHA. Detectaremos el eje restante y su polaridad.'
        )
      },
      {
        title: L('Step 6/6 · Full Swirl Endpoints & Subtrim', 'Paso 6/6 · Recorrido completo y Subtrim'),
        body: L(
          'Swirl BOTH sticks around all 4 corners to record true endpoints (0–100%). Then release Roll/Pitch/Yaw to center and click Apply & Save.',
          'Gira AMBOS sticks por las 4 esquinas para medir los extremos reales (0–100 %). Luego centra Roll/Pitch/Yaw y pulsa Aplicar y guardar.'
        )
      }
    ][step];
  }

  function renderWizard() {
    const host = $('rsWizardHost');
    if (!host) return;
    if (!wizard) {
      host.hidden = true;
      host.innerHTML = '';
      return;
    }
    host.hidden = false;
    const meta = wizardStepMeta(wizard.step);
    const chIdx = WIZ_STEP_ORDER[wizard.step];
    const isFinal = wizard.step === 5;
    const det = typeof chIdx === 'number' ? wizard.detected[chIdx] : null;
    const sh = CH_SHORT();

    let inner = '';
    if (wizard.step === 0) {
      inner = '<div class="rsWizLive" id="rsWizLiveInfo">' +
        L('Resting baseline ready. Click Capture Center & Next when sticks are centered.',
          'Línea base lista. Pulsa Capturar centro y seguir cuando los sticks estén centrados.') +
        '</div>';
    } else if (typeof chIdx === 'number') {
      inner = '<div class="rsWizLive" id="rsWizLiveInfo">' +
        (det
          ? L('Detected: ', 'Detectado: ') + sh[chIdx] + ' → AX ' + (det.axis + 1) +
            ' · ' + L('Invert: ', 'Invertir: ') + (det.invert ? 'ON' : 'OFF') +
            (chIdx === 3 ? ' · Deadband 0%' : '')
          : L('Waiting for stick movement (>45%)…', 'Esperando movimiento del stick (>45 %)…')) +
        '</div>';
    } else {
      inner = '<div class="rsWizBarWrap">' +
        [0, 1, 2, 3].map(c =>
          '<div class="rsWizRangeCard">' +
            '<div class="rsWizRangeHead"><span style="color:' + CH_COLORS[c] + '">' + sh[c] + '</span><span id="rsWizCov' + c + '">0%</span></div>' +
            '<div class="rsWizTrack"><div class="rsWizFill" id="rsWizFill' + c + '" style="left:50%;width:0%"></div><div class="rsWizCenterTick" id="rsWizCtr' + c + '" style="left:50%"></div></div>' +
            '<div class="rsWizMeta" id="rsWizMeta' + c + '">min — · ctr — · max —</div>' +
          '</div>'
        ).join('') +
        '</div>';
    }

    host.innerHTML =
      '<div class="rsWizardCard">' +
        '<div class="rsWizHead">' +
          '<div><span class="kicker">' + L('Guided radio wizard', 'Asistente guiado de emisora') + '</span><h3>' + meta.title + '</h3></div>' +
          '<div class="rsWizSteps">' +
            [0, 1, 2, 3, 4, 5].map(s =>
              '<span class="rsWizDot ' + (s === wizard.step ? 'active' : s < wizard.step ? 'done' : '') + '">' + (s + 1) + '</span>'
            ).join('') +
          '</div>' +
        '</div>' +
        '<div class="rsWizBody"><p>' + meta.body + '</p>' + inner +
          (wizard.error ? '<p class="rsMsg warn">' + wizard.error + '</p>' : '') +
        '</div>' +
        '<div class="rsWizActions">' +
          '<button type="button" id="rsWizCancel" class="ghostBtn">' + L('Cancel Wizard', 'Cancelar asistente') + '</button>' +
          '<div class="rsWizNav">' +
            '<button type="button" id="rsWizBack"' + (wizard.step === 0 ? ' disabled' : '') + '>← ' + L('Back', 'Atrás') + '</button>' +
            (wizard.step === 0
              ? '<button type="button" id="rsWizNext" class="primary">' + L('Capture Center & Next →', 'Capturar centro y seguir →') + '</button>'
              : isFinal
                ? '<button type="button" id="rsWizApply" class="primary">' + L('Apply & Save Calibration', 'Aplicar y guardar calibración') + '</button>'
                : '<button type="button" id="rsWizNext" class="primary"' + (det ? '' : ' disabled') + '>' + L('Next →', 'Siguiente →') + '</button>'
            ) +
          '</div>' +
        '</div>' +
      '</div>';

    $('rsWizCancel').onclick = () => {
      wizard = null;
      renderWizard();
      setMsg(L('Calibration wizard cancelled.', 'Asistente de calibración cancelado.'));
    };
    $('rsWizBack').onclick = () => {
      wizard.error = '';
      wizard.step = Math.max(0, wizard.step - 1);
      renderWizard();
    };
    if ($('rsWizNext')) {
      $('rsWizNext').onclick = () => {
        const pad = device ? Radio.read(device.index) : null;
        wizard.error = '';
        if (wizard.step === 0 && pad) {
          wizard.baseline = pad.axes.slice();
          wizard.centers = pad.axes.slice();
        }
        if (wizard.step === 4) {
          // Initialize swirl range tracking when entering step 6
          wizard.mins = new Array(device.axes).fill(Infinity);
          wizard.maxs = new Array(device.axes).fill(-Infinity);
          if (pad) {
            pad.axes.forEach((v, idx) => {
              if (Number.isFinite(v)) {
                wizard.mins[idx] = v;
                wizard.maxs[idx] = v;
              }
            });
          }
        }
        wizard.step = Math.min(5, wizard.step + 1);
        renderWizard();
      };
    }
    if ($('rsWizApply')) {
      $('rsWizApply').onclick = () => {
        const pad = device ? Radio.read(device.index) : null;
        // Verify all 4 distinct axes detected and moved >= 0.5 span
        for (let c = 0; c < 4; c++) {
          const detC = wizard.detected[c];
          const ax = detC ? detC.axis : mapping[c].axis;
          const lo = wizard.mins[ax], hi = wizard.maxs[ax];
          if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi - lo < 0.5) {
            wizard.error = L(
              sh[c] + ' axis has not reached both endpoints yet (span < 0.5). Swirl both sticks fully.',
              'El eje de ' + sh[c] + ' aún no ha recorrido ambos extremos (rango < 0.5). Mueve los sticks al máximo.'
            );
            renderWizard();
            return;
          }
        }
        for (let c = 0; c < 4; c++) {
          const detC = wizard.detected[c];
          const ax = detC ? detC.axis : mapping[c].axis;
          const inv = detC ? detC.invert : mapping[c].invert;
          const lo = round3(wizard.mins[ax]);
          const hi = round3(wizard.maxs[ax]);
          if (c === 3) {
            // Throttle: always midpoint center & strictly 0% deadband!
            mapping[c] = {
              axis: ax, min: lo, center: round3((lo + hi) / 2), max: hi,
              invert: inv, deadband: 0
            };
          } else {
            const rawCtr = pad && Number.isFinite(pad.axes[ax]) ? pad.axes[ax] : wizard.centers[ax];
            mapping[c] = {
              axis: ax, min: lo, center: round3(clampCenter(lo, rawCtr, hi)), max: hi,
              invert: inv, deadband: mapping[c].deadband || 0
            };
          }
        }
        wizard = null;
        persist();
        window.radioTab();
        setMsg(L('Calibration saved! All 4 axes, endpoints, and subtrim centers applied.',
          '¡Calibración guardada! Los 4 ejes, extremos y centros de subtrim se han aplicado.'));
      };
    }
  }

  function tickWizard(pad) {
    if (!wizard) return;
    const chIdx = WIZ_STEP_ORDER[wizard.step];
    const sh = CH_SHORT();
    if (wizard.step === 0) {
      wizard.baseline = pad.axes.slice();
      wizard.centers = pad.axes.slice();
      return;
    }
    if (typeof chIdx === 'number') {
      const used = new Set();
      for (let c = 0; c < 4; c++) {
        if (c !== chIdx && wizard.detected[c]) used.add(wizard.detected[c].axis);
      }
      let bestAx = -1, bestDelta = 0;
      for (let a = 0; a < pad.axes.length; a++) {
        if (used.has(a)) continue;
        const v = pad.axes[a];
        const base = wizard.baseline[a] ?? 0;
        if (!Number.isFinite(v)) continue;
        const d = v - base;
        if (Math.abs(d) > Math.abs(bestDelta)) {
          bestDelta = d;
          bestAx = a;
        }
      }
      if (bestAx >= 0 && Math.abs(bestDelta) >= 0.45) {
        wizard.detected[chIdx] = {
          axis: bestAx,
          invert: bestDelta < 0
        };
        const info = $('rsWizLiveInfo');
        if (info) {
          info.textContent = L('Detected: ', 'Detectado: ') + sh[chIdx] + ' → AX ' + (bestAx + 1) +
            ' · ' + L('Invert: ', 'Invertir: ') + (bestDelta < 0 ? 'ON' : 'OFF') +
            (chIdx === 3 ? ' · Deadband 0%' : '');
        }
        const nextBtn = $('rsWizNext');
        if (nextBtn) nextBtn.disabled = false;
      }
      return;
    }
    // Step 5: Full swirl endpoint tracking
    pad.axes.forEach((v, idx) => {
      if (!Number.isFinite(v)) return;
      wizard.mins[idx] = Math.min(wizard.mins[idx], v);
      wizard.maxs[idx] = Math.max(wizard.maxs[idx], v);
    });
    for (let c = 0; c < 4; c++) {
      const detC = wizard.detected[c];
      const ax = detC ? detC.axis : mapping[c].axis;
      const lo = wizard.mins[ax], hi = wizard.maxs[ax];
      const span = (Number.isFinite(lo) && Number.isFinite(hi)) ? Math.max(0, hi - lo) : 0;
      const cov = Math.min(100, Math.round((span / 2.0) * 100));
      const covEl = $('rsWizCov' + c);
      if (covEl) covEl.textContent = cov + '%';
      const fill = $('rsWizFill' + c);
      if (fill && Number.isFinite(lo) && Number.isFinite(hi)) {
        const leftPct = Math.max(0, Math.min(100, (lo + 1) * 50));
        const rightPct = Math.max(0, Math.min(100, (hi + 1) * 50));
        fill.style.left = leftPct.toFixed(1) + '%';
        fill.style.width = Math.max(1, rightPct - leftPct).toFixed(1) + '%';
      }
      const ctr = $('rsWizCtr' + c);
      const rawNow = pad.axes[ax];
      if (ctr && Number.isFinite(rawNow)) {
        ctr.style.left = Math.max(0, Math.min(100, (rawNow + 1) * 50)).toFixed(1) + '%';
      }
      const metaEl = $('rsWizMeta' + c);
      if (metaEl && Number.isFinite(lo) && Number.isFinite(hi)) {
        metaEl.textContent = 'min ' + lo.toFixed(2) + ' · cur ' + (Number.isFinite(rawNow) ? rawNow.toFixed(2) : '—') + ' · max ' + hi.toFixed(2);
      }
    }
  }

  function tickAuxListen(pad) {
    if (!auxListen || !device) return;
    // Detect button rising edge
    for (let i = 0; i < pad.buttons.length; i++) {
      const v = pad.buttons[i] ?? 0;
      const base = auxListen.baseButtons[i] ?? 0;
      if (v > 0.5 && base <= 0.5) {
        const slotId = auxListen.slotId, binding = { kind: 'button', index: i };
        if (device.standard) binding.std = true;
        saveAuxBinding(key, slotId, binding);
        // Still down after a moment: that is a switch, not a button.
        if (HOLDS.includes(slotId)) {
          const pad = device.index, name = key;
          setTimeout(() => {
            if (profile.aux?.[name]?.[slotId] !== binding || !((Radio.read(pad)?.buttons[i] ?? 0) > 0.5)) return;
            saveAuxBinding(name, slotId, { ...binding, hold: true });
            if ($('rsAuxGrid')) window.radioTab();
          }, 1200);
        }
        const slotObj = AUX_SLOTS().find(s => s.id === slotId);
        const slotTitle = slotObj ? slotObj.title : slotId;
        auxListen = null;
        window.radioTab();
        setMsg(L('Bound ' + slotTitle + ' to Button ' + (i + 1) + '.', slotTitle + ' asignado a Botón ' + (i + 1) + '.'));
        return;
      }
    }
    // Detect axis excursion > 0.55
    let bestAx = -1, bestD = 0;
    for (let a = 0; a < pad.axes.length; a++) {
      const v = pad.axes[a];
      const base = auxListen.baseAxes[a] ?? 0;
      if (!Number.isFinite(v)) continue;
      const d = Math.abs(v - base);
      if (d > bestD) {
        bestD = d;
        bestAx = a;
      }
    }
    if (bestAx >= 0 && bestD > 0.55) {
      saveAuxBinding(key, auxListen.slotId, { kind: 'axis', axis: bestAx, min: -1, max: 1, invert: false, ...(device.standard ? { std: true } : {}) });
      const slotId = auxListen.slotId;
      const slotObj = AUX_SLOTS().find(s => s.id === slotId);
      const slotTitle = slotObj ? slotObj.title : slotId;
      auxListen = null;
      window.radioTab();
      setMsg(L('Bound ' + slotTitle + ' to Axis ' + (bestAx + 1) + '.', slotTitle + ' asignado a Eje ' + (bestAx + 1) + '.'));
    }
  }

  // --- Main Tab Renderer ---
  window.radioTab = function () {
    const devices = Radio.list();
    signature = JSON.stringify(devices);
    device = devices.find(d => d.index === device?.index) || devices[0];
    key = device?.id || '';
    cachedAuxDom = {};
    rateSamples = [];
    rawRateHz = 0;
    lastRawSnap = '';
    lastRawChangeAt = 0;

    if (!device) {
      wizard = null;
      auxListen = null;
      $('panel').innerHTML =
        '<div class="rsWrap">' +
          '<div class="rsTopBar">' +
            '<div class="rsDevGroup">' +
              '<select id="pad" aria-label="' + L('Device', 'Dispositivo') + '"><option>' + L('Waiting for a radio or gamepad', 'Esperando emisora o mando') + '</option></select>' +
              '<div class="rsMetaPills"><span class="rsPill warn">' + L('No device', 'Sin dispositivo') + '</span></div>' +
            '</div>' +
          '</div>' +
          '<div class="rsEmpty">' +
            '<h3>' + L('Connect your USB Radio or Gamepad', 'Conecta tu emisora USB o mando') + '</h3>' +
            '<p>' + L('Plug in your EdgeTX / OpenTX radio in USB Joystick (HID) mode or any gamepad, then move a stick or press a button to wake the browser Gamepad API.',
              'Conecta tu emisora EdgeTX / OpenTX en modo USB Joystick (HID) o un mando y mueve un stick o pulsa un botón para detectarlo.') + '</p>' +
            '<button id="keyboard" class="primary">' + L('Practice with keyboard →', 'Practicar con teclado →') + '</button>' +
          '</div>' +
        '</div>';
      $('keyboard').onclick = () => show(5);
      return;
    }

    // Preserve backward-compatible default mapping for newly detected devices
    mapping = profile.devices[key] ??= names.map((_, i) => ({
      axis: [2, 3, 0, 1][i], invert: i % 2 === 1, min: -1, max: 1
    }));
    // Normalize optional deadband field on display without mutating existing profiles unnecessarily
    const stickMode = window.getStickMode();
    const auxMap = ensureAuxBucket(key);
    const auxSlots = AUX_SLOTS();

    $('panel').innerHTML =
      '<div class="rsWrap">' +
        // Top Header Bar
        '<div class="rsTopBar">' +
          '<div class="rsDevGroup">' +
            '<select id="pad" aria-label="' + L('Device', 'Dispositivo') + '"></select>' +
            '<div class="rsMetaPills">' +
              '' +
              '<span class="rsPill">' + device.axes + ' AX</span>' +
              '<span class="rsPill">' + device.buttons + ' BTN</span>' +
              '<span class="rsPill" id="rsPollPill">— Hz</span>' +
            '</div>' +
          '</div>' +
          '<div class="rsTopActions">' +
            '<button type="button" id="rsWizardOpen" class="rsWizardBtn">' + L('Guided Radio Wizard', 'Asistente guiado de Emisora') + '</button>' +
          '</div>' +
        '</div>' +

        // Wizard mount slot
        '<div id="rsWizardHost" hidden></div>' +

        // Stick Modes & Quick Presets Strip
        '<div class="rsControlStrip">' +
          '<div class="rsStripGroup">' +
            '<span class="kicker">' + L('Stick mode', 'Modo de sticks') + '</span>' +
            '<div class="seg rsModeSeg" role="group" aria-label="' + L('Stick Mode', 'Modo de sticks') + '">' +
              [1, 2, 3, 4].map(m =>
                '<button type="button" data-stick-mode="' + m + '" aria-pressed="' + (m === stickMode) + '">' + L('Mode ', 'Modo ') + m + '</button>'
              ).join('') +
            '</div>' +
          '</div>' +
          '<div class="rsStripGroup">' +
            '<span class="kicker">' + L('Quick presets', 'Presets rápidos') + '</span>' +
            '<div class="rsPresetRow">' +
              '<button type="button" class="rsPresetBtn" id="presetAetr">EdgeTX AETR (0%)</button>' +
              '<button type="button" class="rsPresetBtn" id="presetTaer">EdgeTX TAER (0%)</button>' +
              '<button type="button" class="rsPresetBtn" id="presetReta">RETA (0%)</button>' +
              '<button type="button" class="rsPresetBtn" id="presetPad">' + L('Gamepad M2 (5%)', 'Mando M2 (5%)') + '</button>' +
            '</div>' +
          '</div>' +
        '</div>' +

        // Main 2-column Studio Grid: Gimbals + Channel Table
        '<div class="rsMainGrid">' +
          '<div class="rsCard">' +
            '<div class="rsCardHead"><h3>' + L('Dual Virtual Gimbals', 'Gimbals virtuales') + '</h3><span class="rsPill" id="rsDriftPill">' + L('Drift: —', 'Deriva: —') + '</span></div>' +
            '<div class="rsGimbals">' +
              '<div class="rsGimbalCol">' +
                '<div class="rsGimbalTitle" id="rsLeftTitle">LEFT</div>' +
                '<div class="rsGimbalBox">' +
                  '<div class="rsCrossH"></div><div class="rsCrossV"></div>' +
                  '<div class="rsDeadBox" id="rsDeadLeft"></div>' +
                  '<span class="rsGimbalAxisLabel top" id="rsLeftTop">THR</span>' +
                  '<span class="rsGimbalAxisLabel right" id="rsLeftRight">YAW</span>' +
                  '<i class="rsDot" id="left"></i>' +
                '</div>' +
                '<div class="rsGimbalReadout">' +
                  '<div><span id="rsLxName">Yaw</span><b id="rsLxVal">1500 µs (0%)</b></div>' +
                  '<div><span id="rsLyName">Thr</span><b id="rsLyVal">1000 µs (-100%)</b></div>' +
                '</div>' +
              '</div>' +
              '<div class="rsGimbalCol">' +
                '<div class="rsGimbalTitle" id="rsRightTitle">RIGHT</div>' +
                '<div class="rsGimbalBox right">' +
                  '<div class="rsCrossH"></div><div class="rsCrossV"></div>' +
                  '<div class="rsDeadBox" id="rsDeadRight"></div>' +
                  '<span class="rsGimbalAxisLabel top" id="rsRightTop">PITCH</span>' +
                  '<span class="rsGimbalAxisLabel right" id="rsRightRight">ROLL</span>' +
                  '<i class="rsDot" id="right"></i>' +
                '</div>' +
                '<div class="rsGimbalReadout">' +
                  '<div><span id="rsRxName">Roll</span><b id="rsRxVal">1500 µs (0%)</b></div>' +
                  '<div><span id="rsRyName">Pitch</span><b id="rsRyVal">1500 µs (0%)</b></div>' +
                '</div>' +
              '</div>' +
            '</div>' +
            '<div class="rsGimbalActions">' +
              '<button type="button" id="rsSubtrim">' + L('Subtrim', 'Subtrim') + '</button>' +
              '<button type="button" id="cal">' + L('Calibrate', 'Calibrar') + '</button>' +
              '<button type="button" id="rec">' + L('Record CSV', 'Grabar CSV') + '</button>' +
            '</div>' +
            '<p id="msg" class="rsMsg">' + L('Only increase deadband if a centered stick drifts. Keep Throttle deadband at 0%.',
              'Ajusta la zona muerta solo si un eje se mueve en reposo. Mantén el Gas al 0 %.') + '</p>' +
          '</div>' +

          '<div class="rsCard">' +
            '<div class="rsCardHead"><h3>' + L('Channel Mapping & Calibration', 'Mapeo y calibración de canales') + '</h3><span class="kicker">1000–2000 µs</span></div>' +
            '<div class="rsTableWrap">' +
              '<table class="rsTable">' +
                '<tr>' +
                  '<th>' + L('Channel', 'Canal') + '</th>' +
                  '<th>' + L('Axis', 'Eje') + '</th>' +
                  '<th>' + L('Inv', 'Inv') + '</th>' +
                  '<th>Min</th>' +
                  '<th>' + L('Center', 'Centro') + '</th>' +
                  '<th>Max</th>' +
                  '<th>' + L('Dead %', 'Muerta %') + '</th>' +
                  '<th>' + L('Signal', 'Señal') + '</th>' +
                  '<th>µs</th>' +
                '</tr>' +
                mapping.map((m, i) =>
                  '<tr>' +
                    '<td class="rsChanName ch' + i + '">' + names[i] + '</td>' +
                    '<td><select id="axis' + i + '" aria-label="Axis ' + names[i] + '"></select></td>' +
                    '<td><input id="inv' + i + '" type="checkbox" aria-label="Invert ' + names[i] + '"></td>' +
                    '<td><input id="min' + i + '" type="number" min="-2" max="2" step="0.01" aria-label="Min ' + names[i] + '"></td>' +
                    '<td><input id="ctr' + i + '" type="number" min="-2" max="2" step="0.01" aria-label="Center ' + names[i] + '"></td>' +
                    '<td><input id="max' + i + '" type="number" min="-2" max="2" step="0.01" aria-label="Max ' + names[i] + '"></td>' +
                    '<td><input id="dead' + i + '" type="number" min="0" max="25" step="1" aria-label="' + L('Deadband · ', 'Zona muerta · ') + names[i] + '"></td>' +
                    '<td><progress max="1000" id="bar' + i + '"></progress></td>' +
                    '<td><output id="out' + i + '">1500</output></td>' +
                  '</tr>'
                ).join('') +
              '</table>' +
            '</div>' +
            '<div class="rsTableHint">' +
              L('<b>EdgeTX / OpenTX Tip:</b> Set your radio USB mode to <b>Joystick (HID)</b>, use <b>0% deadband</b> on all axes (never add deadband to Throttle), and click <b>Set Stick Centers (Subtrim)</b> if idle sticks drift past 0.02.',
                '<b>Consejo EdgeTX / OpenTX:</b> Pon la emisora en modo <b>USB Joystick (HID)</b>, usa <b>0 % de zona muerta</b> en todos los ejes (nunca en el Gas) y pulsa <b>Fijar centros (Subtrim)</b> si los sticks en reposo desvían más de 0,02.') +
            '</div>' +
          '</div>' +
        '</div>' +

        // AUX Switches & Buttons Mapper
        '<div class="rsCard">' +
          '<div class="rsCardHead">' +
            '<h3>' + L('AUX Switches & Buttons Mapper', 'Mapeo de interruptores AUX y botones') + '</h3>' +
            '<span class="kicker">' + L('Buttons and 2/3-position switches', 'Botones y palancas de 2/3 posiciones') + '</span>' +
          '</div>' +
          '<div class="rsAuxGrid" id="rsAuxGrid">' +
            auxSlots.map(slot => {
              const b = auxMap[slot.id];
              const isListening = auxListen && auxListen.slotId === slot.id;
              return (
                '<div class="rsAuxCard' + (isListening ? ' listening' : '') + '" data-aux-card="' + slot.id + '">' +
                  '<div class="rsAuxTop">' +
                    '<div><div class="rsAuxTitle">' + slot.title + '</div><div class="rsAuxHint">' + slot.hint + '</div></div>' +
                    '<span class="rsPill" id="rsAuxState_' + slot.id + '">' + L('Idle', 'Reposo') + '</span>' +
                  '</div>' +
                  '<div class="rsAuxBindVal"><span>' + (isListening ? L('Flip switch or press button…', 'Mueve interruptor o pulsa botón…') : formatAuxBinding(b)) + '</span></div>' +
                  (b && b.kind === 'button' && HOLDS.includes(slot.id)
                    ? '<div class="seg rsAuxKind" role="group" aria-label="' + L('Kind', 'Tipo') + '">' +
                        [[0, L('Button', 'Botón'), L('Each press changes it', 'Cada pulsación lo cambia')], [1, L('Switch', 'Interruptor'), L('Follows its position', 'Sigue su posición')]].map(([v, t, h]) =>
                          '<button type="button" data-aux-hold="' + slot.id + '" data-val="' + v + '" title="' + h + '" aria-pressed="' + (!!b.hold === !!v) + '">' + t + '</button>').join('') + '</div>'
                    : '') +
                  '<div class="rsAuxBtns">' +
                    '<button type="button" data-aux-bind="' + slot.id + '">' + (isListening ? L('Cancel', 'Cancelar') : L('Bind', 'Asignar')) + '</button>' +
                    '<button type="button" class="clear" data-aux-clear="' + slot.id + '"' + (b ? '' : ' disabled') + '>' + L('Clear', 'Borrar') + '</button>' +
                  '</div>' +
                '</div>'
              );
            }).join('') +
          '</div>' +
        '</div>' +

        // Live Raw USB HID Inspector
        '<div class="rsCard">' +
          '<div class="rsCardHead">' +
            '<h3>' + L('Live Raw USB HID Inspector & Diagnostics', 'Inspector USB HID en vivo y diagnóstico') + '</h3>' +
            '<span class="kicker">-1.000 … +1.000</span>' +
          '</div>' +
          '<div class="rsRawGrid">' +
            '<div class="rsRawAxes" id="rsRawAxes">' +
              Array.from({ length: device.axes }, (_, a) =>
                '<div class="rsRawAxisRow">' +
                  '<span>AX ' + (a + 1) + '</span>' +
                  '<div class="rsRawBar"><i id="rsRawBar' + a + '" style="left:50%;width:0%"></i></div>' +
                  '<span class="rsRawVal" id="rsRawVal' + a + '">0.000</span>' +
                '</div>'
              ).join('') +
            '</div>' +
            '<div style="display:grid;gap:10px">' +
              '<div class="rsBtnGrid" id="rsBtnGrid">' +
                (device.buttons > 0
                  ? Array.from({ length: device.buttons }, (_, b) =>
                      '<span class="rsBtnLed" id="rsBtnLed' + b + '">B' + (b + 1) + '</span>'
                    ).join('')
                  : '<span class="rsMsg">' + L('No buttons reported by HID.', 'Sin botones declarados por HID.') + '</span>'
                ) +
              '</div>' +
              '<div class="rsDiagRow">' +
                '<span class="rsDevKey" id="rsDevKey" title="' + key.replace(/"/g, '&quot;') + '">' + L('ID: ', 'ID: ') + key + '</span>' +
              '</div>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';

    // Populate device selector
    devices.forEach((d, i) => {
      $('pad').add(new Option(L('Controller ', 'Control ') + (i + 1) + ' · ' + d.axes + L(' axes', ' ejes'), d.index, false, d === device));
    });
    $('pad').onchange = () => {
      device = devices.find(d => d.index === +$('pad').value);
      wizard = null;
      auxListen = null;
      show(0);
    };

    // Bind Stick Modes
    document.querySelectorAll('[data-stick-mode]').forEach(btn => {
      btn.onclick = () => setStickMode(+btn.dataset.stickMode);
    });

    // Bind Quick Presets
    $('presetAetr').onclick = () => applyPreset('aetr');
    $('presetTaer').onclick = () => applyPreset('taer');
    $('presetReta').onclick = () => applyPreset('reta');
    $('presetPad').onclick = () => applyPreset('pad');

    // Bind Wizard open
    $('rsWizardOpen').onclick = startWizard;

    // Bind Subtrim
    $('rsSubtrim').onclick = applySubtrimNow;

    // Bind Channel Table
    mapping.forEach((m, i) => {
      const a = $('axis' + i), inv = $('inv' + i);
      const minEl = $('min' + i), ctrEl = $('ctr' + i), maxEl = $('max' + i);
      const dead = $('dead' + i);
      for (let j = 0; j < device.axes; j++) a.add(new Option(j + 1, j));
      a.value = m.axis;
      inv.checked = !!m.invert;
      minEl.value = round3(Number.isFinite(m.min) ? m.min : -1);
      ctrEl.value = round3(window.radioCenter(m));
      maxEl.value = round3(Number.isFinite(m.max) ? m.max : 1);
      dead.value = Math.round((m.deadband || 0) * 100);

      a.onchange = () => {
        Object.assign(m, { axis: +a.value, min: -1, center: 0, max: 1 });
        minEl.value = -1; ctrEl.value = 0; maxEl.value = 1;
        persist();
      };
      inv.onchange = () => { m.invert = inv.checked; persist(); };
      minEl.onchange = () => {
        const v = +minEl.value;
        if (Number.isFinite(v) && v >= -2 && v < m.max) {
          m.min = round3(v);
          m.center = round3(clampCenter(m.min, window.radioCenter(m), m.max));
          ctrEl.value = m.center;
          persist();
        } else minEl.value = round3(m.min);
      };
      ctrEl.onchange = () => {
        const v = +ctrEl.value;
        if (Number.isFinite(v) && v > m.min && v < m.max) {
          m.center = round3(v);
          persist();
        } else ctrEl.value = round3(window.radioCenter(m));
      };
      maxEl.onchange = () => {
        const v = +maxEl.value;
        if (Number.isFinite(v) && v <= 2 && v > m.min) {
          m.max = round3(v);
          m.center = round3(clampCenter(m.min, window.radioCenter(m), m.max));
          ctrEl.value = m.center;
          persist();
        } else maxEl.value = round3(m.max);
      };
      dead.onchange = () => {
        if (dead.validity.valid && dead.value !== '') {
          m.deadband = +dead.value / 100;
          persist();
          updateDeadbandBoxes();
        } else dead.value = Math.round((m.deadband || 0) * 100);
      };
    });

    // Bind quick endpoint calibrate & CSV record
    $('cal').onclick = () => {
      if (!calibration) {
        calibration = mapping.map(() => [Infinity, -Infinity]);
        $('cal').textContent = L('Apply', 'Aplicar');
        setMsg(L('Move every stick through its full range.', 'Recorre todo el rango de cada stick.'));
        return;
      }
      if (calibration.some(([a, b]) => b - a < 0.5)) {
        setMsg(L('Some axes have not reached both endpoints.', 'Falta recorrer algún eje.'), true);
        return;
      }
      calibration.forEach(([min, max], i) => {
        const lo = round3(min), hi = round3(max);
        mApply(i, lo, hi);
      });
      calibration = null;
      persist();
      show(0);
    };
    function mApply(i, lo, hi) {
      mapping[i].min = lo;
      mapping[i].max = hi;
      mapping[i].center = i === 3 ? round3((lo + hi) / 2) : round3(clampCenter(lo, window.radioCenter(mapping[i]), hi));
      if (i === 3) mapping[i].deadband = 0;
    }
    $('rec').onclick = () => {
      if (capture) { show(0); return; }
      capture = [];
      start = performance.now();
      $('rec').textContent = L('Stop and download', 'Terminar y descargar');
    };

    // Bind AUX buttons
    auxSlots.forEach(slot => {
      cachedAuxDom[slot.id] = $('rsAuxState_' + slot.id);
    });
    document.querySelectorAll('[data-aux-bind]').forEach(btn => {
      btn.onclick = () => {
        const slotId = btn.dataset.auxBind;
        if (auxListen && auxListen.slotId === slotId) {
          auxListen = null;
          window.radioTab();
          return;
        }
        const pad = Radio.read(device.index);
        auxListen = {
          slotId,
          baseButtons: pad ? pad.buttons.slice() : [],
          baseAxes: pad ? pad.axes.slice() : []
        };
        window.radioTab();
      };
    });
    document.querySelectorAll('[data-aux-hold]').forEach(btn => {
      btn.onclick = () => {
        const { hold, ...rest } = profile.aux[key][btn.dataset.auxHold];
        saveAuxBinding(key, btn.dataset.auxHold, btn.dataset.val === '1' ? { ...rest, hold: true } : rest);
        window.radioTab();
      };
    });
    document.querySelectorAll('[data-aux-clear]').forEach(btn => {
      btn.onclick = () => {
        saveAuxBinding(key, btn.dataset.auxClear, null);
        window.radioTab();
      };
    });

    updateGimbalLabels();
    updateDeadbandBoxes();
    renderWizard();
  };

  window.radioFrame = function (t) {
    if (current || !device || document.hidden || !$('out0')) return;
    const pad = Radio.read(device.index);
    if (!pad) return;

    // Measure effective polling/update rate when HID report changes
    const snap = pad.axes.map(v => Number.isFinite(v) ? v.toFixed(3) : 'n').join(',') + '|' +
      pad.buttons.map(b => b > 0.5 ? 1 : 0).join('');
    if (snap !== lastRawSnap) {
      if (lastRawChangeAt > 0) {
        const dtMs = t - lastRawChangeAt;
        if (dtMs >= 1 && dtMs <= 500) {
          rateSamples.push(1000 / dtMs);
          if (rateSamples.length > 20) rateSamples.shift();
          const avg = rateSamples.reduce((a, b) => a + b, 0) / rateSamples.length;
          rawRateHz = Math.round(avg);
        }
      }
      lastRawSnap = snap;
      lastRawChangeAt = t;
    }
    const pollPill = $('rsPollPill');
    if (pollPill) pollPill.textContent = rawRateHz > 0 ? rawRateHz + ' Hz' : '— Hz';

    // Update wizard or AUX listener
    if (wizard) tickWizard(pad);
    if (auxListen) tickAuxListen(pad);

    // Normalized channel values
    const values = mapping.map((m, i) => {
      const x = pad.axes[m.axis];
      if (!Number.isFinite(x)) {
        $('out' + i).value = '—';
        return null;
      }
      if (calibration) {
        const [a, b] = calibration[i];
        calibration[i] = [Math.min(a, x), Math.max(b, x)];
      }
      const ctr = window.radioCenter(m);
      const n = Radio.normalize(x, m.min, ctr, m.max, m.invert, m.deadband ?? 0);
      const v = Math.round(1500 + 500 * n);
      $('bar' + i).value = v - 1000;
      $('out' + i).value = v;
      return v;
    });

    // Update Dual Virtual Gimbals according to active Stick Mode
    const sm = window.stickModeAxes(window.getStickMode());
    const fmt = v => {
      const us = v ?? 1500;
      const pct = Math.round((us - 1500) / 5);
      return us + ' µs (' + (pct > 0 ? '+' : '') + pct + '%)';
    };
    const leftDot = $('left'), rightDot = $('right');
    if (leftDot) {
      leftDot.style.left = (50 + ((values[sm.lx] ?? 1500) - 1500) * 0.08) + '%';
      leftDot.style.top = (50 - ((values[sm.ly] ?? 1500) - 1500) * 0.08) + '%';
    }
    if (rightDot) {
      rightDot.style.left = (50 + ((values[sm.rx] ?? 1500) - 1500) * 0.08) + '%';
      rightDot.style.top = (50 - ((values[sm.ry] ?? 1500) - 1500) * 0.08) + '%';
    }
    if ($('rsLxVal')) $('rsLxVal').textContent = fmt(values[sm.lx]);
    if ($('rsLyVal')) $('rsLyVal').textContent = fmt(values[sm.ly]);
    if ($('rsRxVal')) $('rsRxVal').textContent = fmt(values[sm.rx]);
    if ($('rsRyVal')) $('rsRyVal').textContent = fmt(values[sm.ry]);

    // Center drift across Roll/Pitch/Yaw
    let maxDrift = 0;
    for (let i = 0; i < 3; i++) {
      const m = mapping[i];
      const raw = pad.axes[m.axis];
      if (Number.isFinite(raw)) maxDrift = Math.max(maxDrift, Math.abs(raw - window.radioCenter(m)));
    }
    const driftPill = $('rsDriftPill');
    if (driftPill) {
      driftPill.textContent = L('Drift: ', 'Deriva: ') + maxDrift.toFixed(3);
      driftPill.className = 'rsPill ' + (maxDrift > 0.04 ? 'warn' : 'on');
    }

    // Update AUX live indicator pills
    const auxMap = ensureAuxBucket(key);
    AUX_SLOTS().forEach(slot => {
      const el = cachedAuxDom[slot.id];
      if (!el) return;
      const st = evalAuxState(slot, auxMap[slot.id], pad);
      el.textContent = st.label;
      el.className = 'rsPill' + (st.cls ? ' ' + st.cls : '');
    });

    // Update Raw USB HID Inspector axes & button LEDs
    for (let a = 0; a < pad.axes.length; a++) {
      const raw = Number.isFinite(pad.axes[a]) ? Math.max(-1, Math.min(1, pad.axes[a])) : 0;
      const bar = $('rsRawBar' + a);
      const val = $('rsRawVal' + a);
      if (bar) {
        const left = raw >= 0 ? 50 : (50 + raw * 50);
        const width = Math.abs(raw) * 50;
        bar.style.left = left.toFixed(1) + '%';
        bar.style.width = width.toFixed(1) + '%';
      }
      if (val) val.textContent = (raw >= 0 ? '+' : '') + raw.toFixed(3);
    }
    for (let b = 0; b < pad.buttons.length; b++) {
      const led = $('rsBtnLed' + b);
      if (led) led.classList.toggle('on', (pad.buttons[b] ?? 0) > 0.5);
    }

    // Recording & locking logic
    const invalid = values.includes(null) || new Set(mapping.map(m => m.axis)).size !== 4;
    if ($('rec')) $('rec').disabled = !capture && (invalid || !!calibration);
    if ($('cal')) $('cal').disabled = !!capture;
    const locked = !!capture || !!calibration;
    const ax0 = $('axis0');
    if (ax0 && ax0.disabled !== locked) {
      document.querySelectorAll('#panel td select,#panel td input').forEach(el => el.disabled = locked);
    }
    if (capture && !invalid && t >= start) {
      capture.push([(t - start) / 1000, ...values]);
    }
  };
})();
