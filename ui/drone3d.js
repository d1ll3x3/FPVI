'use strict';
// Self-contained interactive 3D FPV quad viewport (WebGL with 2D Canvas 3D-projected fallback).
(function (global) {
  function v3(x, y, z) { return [x, y, z]; }
  function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function mul(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  }
  function norm(a) {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function rotX(p, a) {
    const c = Math.cos(a), s = Math.sin(a);
    return [p[0], p[1] * c - p[2] * s, p[1] * s + p[2] * c];
  }
  function rotY(p, a) {
    const c = Math.cos(a), s = Math.sin(a);
    return [p[0] * c + p[2] * s, p[1], -p[0] * s + p[2] * c];
  }
  function rotZ(p, a) {
    const c = Math.cos(a), s = Math.sin(a);
    return [p[0] * c - p[1] * s, p[0] * s + p[1] * c, p[2]];
  }
  function rotQuat(p, q) {
    const [w, x, y, z] = q;
    const u = [x, y, z];
    const uv = cross(u, p);
    const uuv = cross(u, uv);
    return [
      p[0] + 2 * (w * uv[0] + uuv[0]),
      p[1] + 2 * (w * uv[1] + uuv[1]),
      p[2] + 2 * (w * uv[2] + uuv[2])
    ];
  }

  function hexRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  // Transform helper that supports nested translate/rotateY/rotateX.
  function xformPoint(p, m) {
    let q = p;
    if (m.rx) q = rotX(q, m.rx);
    if (m.ry) q = rotY(q, m.ry);
    if (m.rz) q = rotZ(q, m.rz);
    if (m.t) q = add(q, m.t);
    return q;
  }

  function createSceneBuilder() {
    const tris = [];
    const lines = [];
    function pushTri(a, b, c, color, alpha, spec, emit) {
      const n = norm(cross(sub(b, a), sub(c, a)));
      tris.push({ a, b, c, n, color, alpha: alpha ?? 1, spec: spec ?? 0.25, emit: emit ?? 0 });
    }
    function pushQuad(a, b, c, d, color, alpha, spec, emit) {
      pushTri(a, b, c, color, alpha, spec, emit);
      pushTri(a, c, d, color, alpha, spec, emit);
    }
    function pushLine(a, b, color, alpha, width) {
      lines.push({ a, b, color, alpha: alpha ?? 1, width: width ?? 1 });
    }

    function addBox(w, h, d, m, color, opts = {}) {
      const hx = w * 0.5, hy = h * 0.5, hz = d * 0.5;
      const pts = [
        [-hx, -hy, -hz], [hx, -hy, -hz], [hx, hy, -hz], [-hx, hy, -hz],
        [-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]
      ].map(p => xformPoint(p, m));
      const a = opts.alpha ?? 1, s = opts.spec ?? 0.28, e = opts.emit ?? 0;
      const faces = [
        [4, 5, 6, 7], // front +Z
        [1, 0, 3, 2], // back -Z
        [0, 4, 7, 3], // left -X
        [5, 1, 2, 6], // right +X
        [3, 7, 6, 2], // top +Y
        [0, 1, 5, 4]  // bottom -Y
      ];
      for (const [i0, i1, i2, i3] of faces) {
        pushQuad(pts[i0], pts[i1], pts[i2], pts[i3], color, a, s, e);
      }
    }

    function addChamferPlate(w, h, d, ch, m, color, opts = {}) {
      const hx = w * 0.5, hy = h * 0.5, hz = d * 0.5, c = Math.min(ch, hx * 0.5, hz * 0.5);
      const ring = [
        [-hx + c, -hz], [hx - c, -hz], [hx, -hz + c], [hx, hz - c],
        [hx - c, hz], [-hx + c, hz], [-hx, hz - c], [-hx, -hz + c]
      ];
      const top = ring.map(([x, z]) => xformPoint([x, hy, z], m));
      const bot = ring.map(([x, z]) => xformPoint([x, -hy, z], m));
      const ct = xformPoint([0, hy, 0], m), cb = xformPoint([0, -hy, 0], m);
      const a = opts.alpha ?? 1, s = opts.spec ?? 0.35, e = opts.emit ?? 0;
      const n = ring.length;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        pushTri(ct, top[j], top[i], color, a, s, e);
        pushTri(cb, bot[i], bot[j], color, a, s, e);
        pushQuad(bot[i], top[i], top[j], bot[j], opts.edgeColor || color, a, s, e);
      }
    }

    function addCylinder(rTop, rBot, h, segs, m, color, opts = {}) {
      const hy = h * 0.5;
      const a = opts.alpha ?? 1, s = opts.spec ?? 0.45, e = opts.emit ?? 0;
      const top = [], bot = [];
      for (let i = 0; i < segs; i++) {
        const ang = (i / segs) * Math.PI * 2;
        const cs = Math.cos(ang), sn = Math.sin(ang);
        top.push(xformPoint([rTop * cs, hy, rTop * sn], m));
        bot.push(xformPoint([rBot * cs, -hy, rBot * sn], m));
      }
      const ct = xformPoint([0, hy, 0], m), cb = xformPoint([0, -hy, 0], m);
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % segs;
        if (!opts.open) {
          pushTri(ct, top[j], top[i], opts.capColor || color, a, s, e);
          pushTri(cb, bot[i], bot[j], opts.capColor || color, a, s, e);
        }
        pushQuad(bot[i], top[i], top[j], bot[j], color, a, s, e);
      }
    }

    function addDisc(r, segs, m, color, alpha, emit = 0) {
      const c = xformPoint([0, 0, 0], m);
      const ring = [];
      for (let i = 0; i < segs; i++) {
        const ang = (i / segs) * Math.PI * 2;
        ring.push(xformPoint([r * Math.cos(ang), 0, r * Math.sin(ang)], m));
      }
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % segs;
        pushTri(c, ring[j], ring[i], color, alpha, 0.1, emit);
        pushTri(c, ring[i], ring[j], color, alpha, 0.1, emit);
      }
    }

    function addArmBeam(p0, p1, width, height, color, edgeColor) {
      const dir = sub(p1, p0);
      const len = Math.hypot(dir[0], dir[2]);
      const mid = mul(add(p0, p1), 0.5);
      const ry = Math.atan2(dir[0], dir[2]);
      addChamferPlate(width, height, len + width * 0.25, width * 0.24, { t: mid, ry }, color, {
        spec: 0.3,
        edgeColor
      });
    }

    function addPropBlade(center, radius, blades, pitchDeg, phase, ccw, color, alpha) {
      const twist = clamp(pitchDeg, 1.5, 6.5) * 0.082 * (ccw ? -1 : 1);
      const rootR = radius * 0.13;
      const stations = [
        [rootR, 0.068, 0.008],
        [radius * 0.28, 0.105, 0.012],
        [radius * 0.55, 0.128, 0.010],
        [radius * 0.80, 0.108, 0.007],
        [radius * 0.96, 0.062, 0.004],
        [radius, 0.022, 0.002]
      ];
      for (let b = 0; b < blades; b++) {
        const ang = phase + (b / blades) * Math.PI * 2;
        const m = { t: center, ry: ang };
        const lead = [], trail = [];
        for (let i = 0; i < stations.length; i++) {
          const [r, chordFrac, thick] = stations[i];
          const cw = radius * chordFrac * (ccw ? -1 : 1);
          const localTwist = twist * (1.15 - 0.55 * (r / radius));
          const dy = cw * Math.sin(localTwist) * 0.55;
          const dx = cw * Math.cos(localTwist);
          lead.push(xformPoint([dx * 0.45, dy + thick, r], m));
          trail.push(xformPoint([-dx * 0.55, -dy - thick * 0.2, r], m));
        }
        for (let i = 0; i < stations.length - 1; i++) {
          pushQuad(lead[i], lead[i + 1], trail[i + 1], trail[i], color, alpha, 0.55, 0.12);
          pushQuad(trail[i], trail[i + 1], lead[i + 1], lead[i], color, alpha, 0.35, 0.08);
        }
      }
    }

    function addNotchedPlate(w, h, zBack, zFront, notchZ, bayHalfW, ch, m, color, opts = {}) {
      const hx = w * 0.5, hy = h * 0.5;
      const depth = zFront - zBack;
      const cb = Math.min(ch, hx * 0.5, depth * 0.35);
      const cf = Math.min(ch, (hx - bayHalfW) * 0.42, (zFront - notchZ) * 0.35);
      const a = opts.alpha ?? 1, s = opts.spec ?? 0.35, e = opts.emit ?? 0;

      // Single continuous outer + inner U-cutout perimeter loop (no internal seam walls).
      const ring = [
        [-hx + cb, zBack],
        [hx - cb, zBack],
        [hx, zBack + cb],
        [hx, zFront - cf],
        [hx - cf, zFront],
        [bayHalfW, zFront],
        [bayHalfW, notchZ],
        [-bayHalfW, notchZ],
        [-bayHalfW, zFront],
        [-hx + cf, zFront],
        [-hx, zFront - cf],
        [-hx, zBack + cb]
      ];

      // 3 non-overlapping convex cap polygons: rear main deck + left & right front cheek rails.
      const caps = [
        [[-hx + cb, zBack], [hx - cb, zBack], [hx, zBack + cb], [hx, notchZ], [-hx, notchZ], [-hx, zBack + cb]],
        [[bayHalfW, notchZ], [hx, notchZ], [hx, zFront - cf], [hx - cf, zFront], [bayHalfW, zFront]],
        [[-hx, notchZ], [-bayHalfW, notchZ], [-bayHalfW, zFront], [-hx + cf, zFront], [-hx, zFront - cf]]
      ];

      for (const poly of caps) {
        let cx = 0, cz = 0;
        for (const [px, pz] of poly) { cx += px; cz += pz; }
        cx /= poly.length; cz /= poly.length;
        const ct = xformPoint([cx, hy, cz], m);
        const cbPt = xformPoint([cx, -hy, cz], m);
        const top = poly.map(([px, pz]) => xformPoint([px, hy, pz], m));
        const bot = poly.map(([px, pz]) => xformPoint([px, -hy, pz], m));
        for (let i = 0; i < poly.length; i++) {
          const j = (i + 1) % poly.length;
          pushTri(ct, top[j], top[i], color, a, s, e);
          pushTri(cbPt, bot[i], bot[j], color, a, s, e);
        }
      }

      const ringTop = ring.map(([x, z]) => xformPoint([x, hy, z], m));
      const ringBot = ring.map(([x, z]) => xformPoint([x, -hy, z], m));
      const edgeCol = opts.edgeColor || color;
      for (let i = 0; i < ring.length; i++) {
        const j = (i + 1) % ring.length;
        pushQuad(ringBot[i], ringTop[i], ringTop[j], ringBot[j], edgeCol, a, s, e);
      }
    }

    return { tris, lines, pushTri, pushQuad, pushLine, addBox, addChamferPlate, addNotchedPlate, addCylinder, addDisc, addArmBeam, addPropBlade };
  }

  // Palette constants
  const COL = {
    carbon: hexRgb('#202638'),
    carbonTop: hexRgb('#283047'),
    carbonEdge: hexRgb('#44506d'),
    brace: hexRgb('#2e3854'),
    pcb: hexRgb('#155e55'),
    pcbChip: hexRgb('#141722'),
    pink: hexRgb('#ff6595'),
    cyan: hexRgb('#5ff4de'),
    amber: hexRgb('#ffd27e'),
    copper: hexRgb('#c87941'),
    gunmetal: hexRgb('#76819c'),
    motorDark: hexRgb('#22293e'),
    lipo: hexRgb('#5948b5'),
    lipoSide: hexRgb('#3f3484'),
    strap: hexRgb('#171a27'),
    lens: hexRgb('#22c8e8'),
    lensRim: hexRgb('#101624'),
    grid: hexRgb('#4a3c6b'),
    gridAccent: hexRgb('#5ff4de'),
    shadow: hexRgb('#05060d')
  };

  function buildDroneGeometry(state, rotorAngles, showFov) {
    const sc = createSceneBuilder();
    const c = state.craft || {};
    const cam = state.camera || {};
    const diamIn = clamp(Number(c.diameterIn) || 5.1, 2.5, 7.5);
    const pitchIn = clamp(Number(c.pitchIn) || 4.6, 1.5, 6.5);
    const blades = clamp(Math.round(Number(c.blades) || 3), 2, 4);
    const kv = clamp(Number(c.kv) || 2500, 900, 22000);
    const cells = clamp(Math.round(Number(c.cells) || 4), 1, 6);
    const capMah = clamp(Number(c.capacityMah) || 1300, 250, 6500);
    const tiltDeg = clamp(Number(cam.tilt) || 10, 0, 65);
    const fovDeg = clamp(Number(cam.fov) || 110, 65, 155);

    // Normalized freestyle frame scale.
    const propR = 0.28 + (diamIn / 7.0) * 0.34;
    const armHalfX = Math.max(0.56, propR * 1.18 + 0.14);
    const armHalfZ = Math.max(0.50, propR * 1.05 + 0.14);
    const deckH = 0.16;
    const plateH = 0.026;

    // Subtle arm cross-braces
    sc.addArmBeam([-armHalfX * 0.56, -0.012, armHalfZ * 0.56], [armHalfX * 0.56, -0.012, armHalfZ * 0.56], 0.042, 0.020, COL.brace, COL.carbonEdge);
    sc.addArmBeam([-armHalfX * 0.56, -0.012, -armHalfZ * 0.56], [armHalfX * 0.56, -0.012, -armHalfZ * 0.56], 0.042, 0.020, COL.brace, COL.carbonEdge);

    // 4 chamfered X-arms
    const motors = [
      [-armHalfX, 0, armHalfZ],  // Front-left  (M1, cyan)
      [armHalfX, 0, armHalfZ],   // Front-right (M2, cyan)
      [-armHalfX, 0, -armHalfZ], // Rear-left   (M3, pink)
      [armHalfX, 0, -armHalfZ]   // Rear-right  (M4, pink)
    ];
    for (let i = 0; i < 4; i++) {
      const mPos = motors[i];
      const root = [mPos[0] * 0.22, -0.015, mPos[2] * 0.22];
      sc.addArmBeam(root, [mPos[0], -0.015, mPos[2]], 0.115, 0.036, COL.carbon, COL.carbonEdge);
      // Soft arm protection pad at motor end
      sc.addCylinder(0.11, 0.115, 0.040, 12, { t: [mPos[0], -0.014, mPos[2]] }, COL.carbonEdge, { spec: 0.25 });
    }

    // Bottom & top carbon-fiber plates with CNC-milled U-shaped open front camera bay
    sc.addNotchedPlate(0.42, plateH, -0.52, 0.44, 0.255, 0.116, 0.10, { t: [0, -0.005, 0] }, COL.carbon, { edgeColor: COL.carbonEdge, spec: 0.35 });
    sc.addNotchedPlate(0.38, plateH, -0.48, 0.43, 0.210, 0.116, 0.09, { t: [0, deckH, 0] }, COL.carbonTop, { edgeColor: COL.carbonEdge, spec: 0.42 });

    // Subtle forward nose arrow accent on the solid top deck lip behind the camera cutout
    sc.pushTri([-0.055, deckH + 0.0155, 0.125], [0.055, deckH + 0.0155, 0.125], [0, deckH + 0.0155, 0.190], COL.cyan, 1, 0.3, 0.55);

    // 8 anodized standoffs (front cyan, rear pink)
    const standoffs = [
      [-0.152, 0.39, COL.cyan], [0.152, 0.39, COL.cyan],
      [-0.155, 0.20, COL.cyan], [0.155, 0.20, COL.cyan],
      [-0.155, -0.20, COL.pink], [0.155, -0.20, COL.pink],
      [-0.145, -0.39, COL.pink], [0.145, -0.39, COL.pink]
    ];
    for (const [sx, sz, scol] of standoffs) {
      sc.addCylinder(0.020, 0.020, deckH - plateH * 0.6, 8, { t: [sx, deckH * 0.5, sz] }, scol, { spec: 0.75, emit: 0.15 });
    }

    // FC + ESC electronic stack inside
    sc.addBox(0.24, 0.020, 0.24, { t: [0, 0.042, 0] }, COL.pcb, { spec: 0.35 });
    sc.addBox(0.16, 0.016, 0.16, { t: [0, 0.056, 0] }, COL.pcbChip, { spec: 0.2 });
    sc.addBox(0.23, 0.018, 0.23, { t: [0, 0.095, 0] }, COL.pcb, { spec: 0.35 });
    sc.addBox(0.09, 0.016, 0.09, { t: [0, 0.112, 0] }, COL.pcbChip, { spec: 0.4 });
    // Rear capacitor & antenna stub
    sc.addCylinder(0.030, 0.030, 0.09, 8, { t: [0, 0.068, -0.28], rx: Math.PI * 0.5 }, COL.amber, { spec: 0.6 });
    sc.addCylinder(0.014, 0.016, 0.28, 6, { t: [0, 0.24, -0.44], rx: -0.38 }, COL.strap, { spec: 0.3 });
    sc.addCylinder(0.028, 0.028, 0.055, 8, { t: [0, 0.36, -0.49], rx: -0.38 }, COL.pink, { spec: 0.5, emit: 0.2 });

    // Top LiPo battery pack scaled by cells (2S..6S) and capacityMah, clamped behind camera bay
    const kvNorm = clamp((kv - 1000) / 3000, 0, 1);
    const lipoScale = 0.72 + clamp((capMah - 450) / 5500, 0, 1) * 0.42;
    const lipoW = clamp(0.25 + cells * 0.014, 0.24, 0.35) * (0.9 + lipoScale * 0.16);
    const lipoH = clamp(0.08 + cells * 0.022, 0.10, 0.23) * (0.88 + lipoScale * 0.20);
    const lipoL = clamp(0.42 + lipoScale * 0.20, 0.40, 0.58);
    const lipoZ = Math.min(-0.10, 0.195 - lipoL * 0.5);
    const lipoY = deckH + plateH * 0.5 + lipoH * 0.5;
    sc.addBox(lipoW, lipoH, lipoL, { t: [0, lipoY, lipoZ] }, COL.lipo, { spec: 0.32 });
    sc.addBox(lipoW * 1.02, lipoH * 0.25, lipoL * 0.94, { t: [0, lipoY - lipoH * 0.22, lipoZ] }, COL.lipoSide, { spec: 0.2 });
    // Battery Velcro straps (kept behind the cutout lip z <= 0.195)
    const frontStrapZ = Math.min(0.155, lipoZ + lipoL * 0.24);
    const rearStrapZ = lipoZ - lipoL * 0.24;
    sc.addBox(lipoW + 0.03, lipoH + 0.028, 0.072, { t: [0, lipoY, rearStrapZ] }, COL.strap, { spec: 0.12 });
    sc.addBox(lipoW + 0.03, lipoH + 0.028, 0.072, { t: [0, lipoY, frontStrapZ] }, COL.strap, { spec: 0.12 });
    // XT60 connector stub at rear
    sc.addBox(0.055, 0.032, 0.06, { t: [0.06, lipoY, lipoZ - lipoL * 0.5 - 0.02] }, COL.amber, { spec: 0.3 });

    // Front FPV camera cage inside the open U-cutout tilting live with camera.tilt
    const camCenter = [0, 0.082, 0.365];
    const camTiltRad = -tiltDeg * Math.PI / 180; // nose-up tilts lens upward
    // Side anodized cage brackets spanning between upper & lower carbon cheek rails
    sc.addBox(0.022, 0.142, 0.14, { t: [-0.104, 0.078, 0.365] }, COL.pink, { spec: 0.6 });
    sc.addBox(0.022, 0.142, 0.14, { t: [0.104, 0.078, 0.365] }, COL.pink, { spec: 0.6 });
    // Camera housing rotated by tilt
    sc.addBox(0.165, 0.118, 0.11, { t: camCenter, rx: camTiltRad }, COL.motorDark, { spec: 0.45 });
    // Lens barrel & cyan glass element
    const lensOffset = rotX([0, 0, 0.078], camTiltRad);
    const lensPos = add(camCenter, lensOffset);
    sc.addCylinder(0.048, 0.052, 0.065, 14, { t: lensPos, rx: Math.PI * 0.5 + camTiltRad }, COL.lensRim, { spec: 0.6 });
    const glassPos = add(camCenter, rotX([0, 0, 0.113], camTiltRad));
    sc.addCylinder(0.036, 0.036, 0.012, 14, { t: glassPos, rx: Math.PI * 0.5 + camTiltRad }, COL.lens, { spec: 0.95, emit: 0.45 });

    // Optional subtle cyan FOV cone extending from tilted lens
    if (showFov) {
      const coneLen = 1.05;
      const halfH = Math.min(0.95, Math.tan(clamp(fovDeg, 50, 145) * 0.5 * Math.PI / 180) * 0.62);
      const halfV = halfH * 0.56;
      const corners = [
        [-halfH, -halfV, coneLen],
        [halfH, -halfV, coneLen],
        [halfH, halfV, coneLen],
        [-halfH, halfV, coneLen]
      ].map(p => add(camCenter, rotX(p, camTiltRad)));
      for (let i = 0; i < 4; i++) {
        const j = (i + 1) % 4;
        sc.pushTri(glassPos, corners[i], corners[j], COL.cyan, 0.07, 0, 0.6);
        sc.pushLine(glassPos, corners[i], COL.cyan, 0.45, 1.2);
        sc.pushLine(corners[i], corners[j], COL.cyan, 0.35, 1);
      }
    }

    // 4 machined motor bells scaled slightly by kv + spinning twisted propellers
    const bellR = clamp(0.112 - kvNorm * 0.022, 0.072, 0.125);
    const bellH = clamp(0.088 - kvNorm * 0.016, 0.062, 0.10);
    const rpms = state.telemetry?.rpm || [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) {
      const [mx, , mz] = motors[i];
      const accent = i < 2 ? COL.cyan : COL.pink;
      const ccw = i === 1 || i === 2;
      // Copper stator band
      sc.addCylinder(bellR * 0.90, bellR * 0.90, bellH * 0.45, 12, { t: [mx, 0.028, mz] }, COL.copper, { spec: 0.7 });
      // Anodized machined bell
      sc.addCylinder(bellR, bellR * 0.96, bellH * 0.68, 14, { t: [mx, 0.056 + bellH * 0.25, mz] }, COL.motorDark, { capColor: accent, spec: 0.72 });
      // Motor nut / shaft top
      sc.addCylinder(0.022, 0.028, 0.045, 8, { t: [mx, 0.118, mz] }, COL.gunmetal, { spec: 0.85 });
      // Prop blades
      const bladeAlpha = (rpms[i] || 0) > 6000 ? 0.72 : 0.94;
      sc.addPropBlade([mx, 0.106, mz], propR, blades, pitchIn, rotorAngles[i], ccw, accent, bladeAlpha);
      // Translucent motion-blur prop disc when spinning
      const discAlpha = (rpms[i] || 0) > 1000 ? clamp(0.08 + (rpms[i] / 45000) * 0.16, 0.08, 0.24) : 0.07;
      sc.addDisc(propR, 20, { t: [mx, 0.106, mz] }, accent, discAlpha, 0.25);
    }

    return { tris: sc.tris, lines: sc.lines, lipoLabel: cells + 'S ' + Math.round(capMah) + 'mAh', camTiltRad };
  }

  function buildGroundGrid(y = -0.34) {
    const lines = [];
    const extent = 2.4, step = 0.4;
    for (let v = -extent; v <= extent + 0.001; v += step) {
      const a = Math.abs(v) < 0.01 ? 0.26 : 0.13;
      const col = Math.abs(v) < 0.01 ? COL.gridAccent : COL.grid;
      lines.push({ a: [v, y, -extent], b: [v, y, extent], color: col, alpha: a, width: 1 });
      lines.push({ a: [-extent, y, v], b: [extent, y, v], color: col, alpha: a, width: 1 });
    }
    return lines;
  }

  // Transform a body point by live attitude quaternion then orbit camera.
  function projectFactory(w, h, yaw, pitch, dist, q) {
    const fov = Math.min(w, h) * 1.18;
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const lightDir = norm([0.45, 0.82, 0.55]);
    const rimDir = norm([-0.7, 0.35, -0.6]);

    function worldPoint(p, useAttitude) {
      return useAttitude && q ? rotQuat(p, q) : p;
    }
    function camPoint(wp) {
      // Rotate world around Y (yaw) then X (pitch), push along +Z
      const x1 = wp[0] * cy + wp[2] * sy;
      const z1 = -wp[0] * sy + wp[2] * cy;
      const y2 = wp[1] * cp - z1 * sp;
      const z2 = wp[1] * sp + z1 * cp + dist;
      return [x1, y2, z2];
    }
    function screen(cpv) {
      const z = Math.max(0.25, cpv[2]);
      return [w * 0.5 + (cpv[0] * fov) / z, h * 0.52 - (cpv[1] * fov) / z, z];
    }
    function shade(nWorld, color, spec, emit) {
      const n = norm(nWorld);
      const viewDir = norm([-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)]);
      const ndl = Math.max(0, dot(n, lightDir));
      const ndr = Math.max(0, dot(n, rimDir));
      const half = norm(add(lightDir, viewDir));
      const spc = Math.pow(Math.max(0, dot(n, half)), 18) * spec;
      const lum = 0.28 + ndl * 0.64 + ndr * 0.24 + emit;
      return [
        clamp(Math.round((color[0] * lum + spc * 0.9) * 255), 0, 255),
        clamp(Math.round((color[1] * lum + spc * 0.9) * 255), 0, 255),
        clamp(Math.round((color[2] * lum + spc * 1.0) * 255), 0, 255)
      ];
    }
    return { worldPoint, camPoint, screen, shade };
  }

  // Minimal WebGL renderer (returns null if WebGL unavailable or shader compile fails).
  function createWebGLBackend(canvas) {
    let gl;
    try {
      gl = canvas.getContext('webgl', { antialias: true, alpha: true, preserveDrawingBuffer: true }) ||
           canvas.getContext('experimental-webgl', { antialias: true, alpha: true, preserveDrawingBuffer: true });
    } catch { return null; }
    if (!gl) return null;

    const vsSrc = `
      attribute vec3 aPos;
      attribute vec3 aNorm;
      attribute vec4 aCol;
      attribute float aEmit;
      uniform mat4 uMVP;
      uniform mat3 uNMat;
      varying vec3 vNorm;
      varying vec4 vCol;
      varying float vEmit;
      void main() {
        vNorm = uNMat * aNorm;
        vCol = aCol;
        vEmit = aEmit;
        gl_Position = uMVP * vec4(aPos, 1.0);
      }`;
    const fsSrc = `
      precision mediump float;
      varying vec3 vNorm;
      varying vec4 vCol;
      varying float vEmit;
      void main() {
        vec3 n = normalize(vNorm);
        float ndl = abs(dot(n, normalize(vec3(0.45, 0.82, 0.55))));
        float ndr = max(0.0, dot(n, normalize(vec3(-0.7, 0.35, -0.6))));
        float lum = 0.28 + ndl * 0.65 + ndr * 0.24 + vEmit;
        vec3 rgb = vCol.rgb * lum;
        gl_FragColor = vec4(clamp(rgb, 0.0, 1.0), vCol.a);
      }`;

    function compile(type, src) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    }
    const vs = compile(gl.VERTEX_SHADER, vsSrc);
    const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;

    const locPos = gl.getAttribLocation(prog, 'aPos');
    const locNorm = gl.getAttribLocation(prog, 'aNorm');
    const locCol = gl.getAttribLocation(prog, 'aCol');
    const locEmit = gl.getAttribLocation(prog, 'aEmit');
    const uMVP = gl.getUniformLocation(prog, 'uMVP');
    const uNMat = gl.getUniformLocation(prog, 'uNMat');
    const buf = gl.createBuffer();
    const lbuf = gl.createBuffer();

    function mat4Mul(a, b) {
      const o = new Float32Array(16);
      for (let c = 0; c < 4; c++) {
        for (let r = 0; r < 4; r++) {
          o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
        }
      }
      return o;
    }
    function mat4Persp(fovy, aspect, near, far) {
      const f = 1 / Math.tan(fovy * 0.5), nf = 1 / (near - far);
      return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
    }
    function mat4Look(yaw, pitch, dist) {
      const cy = Math.cos(yaw), sy = Math.sin(yaw);
      const cp = Math.cos(pitch), sp = Math.sin(pitch);
      const rx = new Float32Array([1, 0, 0, 0, 0, cp, sp, 0, 0, -sp, cp, 0, 0, 0, 0, 1]);
      const ry = new Float32Array([cy, 0, -sy, 0, 0, 1, 0, 0, sy, 0, cy, 0, 0, 0, 0, 1]);
      const tr = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -0.05, -dist, 1]);
      return mat4Mul(tr, mat4Mul(rx, ry));
    }
    function mat4Quat(q) {
      const [w, x, y, z] = q;
      return new Float32Array([
        1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y), 0,
        2 * (x * y - w * z), 1 - 2 * (x * x + z * z), 2 * (y * z + w * x), 0,
        2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y), 0,
        0, 0, 0, 1
      ]);
    }

    function render(scene, groundLines, w, h, yaw, pitch, dist, q) {
      gl.viewport(0, 0, w, h);
      gl.clearColor(0.055, 0.062, 0.115, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.useProgram(prog);

      const proj = mat4Persp(0.68, w / Math.max(1, h), 0.1, 20);
      const view = mat4Look(yaw, pitch, dist);
      const model = q ? mat4Quat(q) : new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
      const idN = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);
      const mN = new Float32Array([model[0], model[1], model[2], model[4], model[5], model[6], model[8], model[9], model[10]]);

      const stride = 11 * 4;
      function drawLinesArr(lines, mvp, nmat) {
        if (!lines.length) return;
        const arr = new Float32Array(lines.length * 2 * 11);
        let o = 0;
        for (const l of lines) {
          for (const p of [l.a, l.b]) {
            arr[o++] = p[0]; arr[o++] = p[1]; arr[o++] = p[2];
            arr[o++] = 0; arr[o++] = 1; arr[o++] = 0;
            arr[o++] = l.color[0]; arr[o++] = l.color[1]; arr[o++] = l.color[2]; arr[o++] = l.alpha;
            arr[o++] = 0.7;
          }
        }
        gl.uniformMatrix4fv(uMVP, false, mvp);
        gl.uniformMatrix3fv(uNMat, false, nmat);
        gl.bindBuffer(gl.ARRAY_BUFFER, lbuf);
        gl.bufferData(gl.ARRAY_BUFFER, arr, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(locPos); gl.vertexAttribPointer(locPos, 3, gl.FLOAT, false, stride, 0);
        gl.enableVertexAttribArray(locNorm); gl.vertexAttribPointer(locNorm, 3, gl.FLOAT, false, stride, 12);
        gl.enableVertexAttribArray(locCol); gl.vertexAttribPointer(locCol, 4, gl.FLOAT, false, stride, 24);
        gl.enableVertexAttribArray(locEmit); gl.vertexAttribPointer(locEmit, 1, gl.FLOAT, false, stride, 40);
        gl.drawArrays(gl.LINES, 0, lines.length * 2);
      }

      drawLinesArr(groundLines, mat4Mul(proj, view), idN);

      const mvp = mat4Mul(proj, mat4Mul(view, model));
      const opaque = scene.tris.filter(t => t.alpha >= 0.99);
      const trans = scene.tris.filter(t => t.alpha < 0.99);

      function drawTris(list, writeDepth) {
        if (!list.length) return;
        const arr = new Float32Array(list.length * 3 * 11);
        let o = 0;
        for (const t of list) {
          for (const p of [t.a, t.b, t.c]) {
            arr[o++] = p[0]; arr[o++] = p[1]; arr[o++] = p[2];
            arr[o++] = t.n[0]; arr[o++] = t.n[1]; arr[o++] = t.n[2];
            arr[o++] = t.color[0]; arr[o++] = t.color[1]; arr[o++] = t.color[2]; arr[o++] = t.alpha;
            arr[o++] = t.emit;
          }
        }
        gl.depthMask(writeDepth);
        gl.uniformMatrix4fv(uMVP, false, mvp);
        gl.uniformMatrix3fv(uNMat, false, mN);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, arr, gl.DYNAMIC_DRAW);
        gl.enableVertexAttribArray(locPos); gl.vertexAttribPointer(locPos, 3, gl.FLOAT, false, stride, 0);
        gl.enableVertexAttribArray(locNorm); gl.vertexAttribPointer(locNorm, 3, gl.FLOAT, false, stride, 12);
        gl.enableVertexAttribArray(locCol); gl.vertexAttribPointer(locCol, 4, gl.FLOAT, false, stride, 24);
        gl.enableVertexAttribArray(locEmit); gl.vertexAttribPointer(locEmit, 1, gl.FLOAT, false, stride, 40);
        gl.drawArrays(gl.TRIANGLES, 0, list.length * 3);
      }

      drawTris(opaque, true);
      drawLinesArr(scene.lines, mvp, mN);
      drawTris(trans, false);
      gl.depthMask(true);
    }

    function dispose() {
      try {
        gl.deleteBuffer(buf);
        gl.deleteBuffer(lbuf);
        gl.deleteProgram(prog);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
      } catch {}
    }

    return { mode: 'webgl', render, dispose };
  }

  // Crisp 2D Canvas software 3D renderer (used automatically if WebGL is unavailable).
  function createCanvas2DBackend(canvas) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    function render(scene, groundLines, w, h, yaw, pitch, dist, q) {
      ctx.clearRect(0, 0, w, h);
      const bg = ctx.createRadialGradient(w * 0.5, h * 0.42, w * 0.05, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
      bg.addColorStop(0, '#232042');
      bg.addColorStop(0.6, '#131528');
      bg.addColorStop(1, '#0b0c16');
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, w, h);

      const pf = projectFactory(w, h, yaw, pitch, dist, q);

      // Perspective ground grid
      ctx.lineWidth = 1;
      for (const l of groundLines) {
        const a = pf.screen(pf.camPoint(l.a)), b = pf.screen(pf.camPoint(l.b));
        ctx.strokeStyle = `rgba(${Math.round(l.color[0] * 255)},${Math.round(l.color[1] * 255)},${Math.round(l.color[2] * 255)},${l.alpha})`;
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.stroke();
      }

      // Soft contact shadow directly under quad
      const scPt = pf.screen(pf.camPoint([0, -0.33, 0]));
      const shR = (Math.min(w, h) * 0.78) / scPt[2];
      const sh = ctx.createRadialGradient(scPt[0], scPt[1], 4, scPt[0], scPt[1], shR);
      sh.addColorStop(0, 'rgba(3,4,10,0.68)');
      sh.addColorStop(1, 'rgba(3,4,10,0)');
      ctx.fillStyle = sh;
      ctx.beginPath();
      ctx.ellipse(scPt[0], scPt[1], shR * 1.15, shR * Math.max(0.28, Math.sin(Math.abs(pitch)) * 0.9), 0, 0, Math.PI * 2);
      ctx.fill();

      // Depth-sorted triangles (painter's algorithm)
      const projected = new Array(scene.tris.length);
      for (let i = 0; i < scene.tris.length; i++) {
        const t = scene.tris[i];
        const wa = pf.worldPoint(t.a, true), wb = pf.worldPoint(t.b, true), wc = pf.worldPoint(t.c, true);
        const sa = pf.screen(pf.camPoint(wa)), sb = pf.screen(pf.camPoint(wb)), sc = pf.screen(pf.camPoint(wc));
        const wn = q ? rotQuat(t.n, q) : t.n;
        projected[i] = { sa, sb, sc, z: (sa[2] + sb[2] + sc[2]) / 3, wn, color: t.color, alpha: t.alpha, spec: t.spec, emit: t.emit };
      }
      projected.sort((x, y) => y.z - x.z);

      for (let i = 0; i < projected.length; i++) {
        const t = projected[i];
        const [r, g, b] = pf.shade(t.wn, t.color, t.spec, t.emit);
        ctx.fillStyle = t.alpha >= 0.99 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${t.alpha.toFixed(3)})`;
        ctx.beginPath();
        ctx.moveTo(t.sa[0], t.sa[1]);
        ctx.lineTo(t.sb[0], t.sb[1]);
        ctx.lineTo(t.sc[0], t.sc[1]);
        ctx.closePath();
        ctx.fill();
        if (t.alpha >= 0.99) {
          ctx.strokeStyle = `rgba(${r},${g},${b},0.35)`;
          ctx.lineWidth = 0.5;
          ctx.stroke();
        }
      }

      // FOV cone lines
      for (const l of scene.lines) {
        const a = pf.screen(pf.camPoint(pf.worldPoint(l.a, true)));
        const b = pf.screen(pf.camPoint(pf.worldPoint(l.b, true)));
        ctx.strokeStyle = `rgba(${Math.round(l.color[0] * 255)},${Math.round(l.color[1] * 255)},${Math.round(l.color[2] * 255)},${l.alpha})`;
        ctx.lineWidth = l.width;
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.stroke();
      }

      // Crisp floating battery label at top corner inside canvas
      if (scene.lipoLabel) {
        ctx.font = '700 ' + Math.max(11, Math.round(w * 0.022)) + 'px monospace';
        ctx.fillStyle = 'rgba(255,255,255,0.72)';
        ctx.fillText(scene.lipoLabel, Math.round(w * 0.03), Math.round(h * 0.075));
      }
    }

    return { mode: 'canvas2d', render, dispose() {} };
  }

  function create(canvas, initialOpts = {}) {
    let backend = createWebGLBackend(canvas) || createCanvas2DBackend(canvas);
    if (!backend) return null;

    let yaw = 0.68, pitch = 0.44, dist = 3.05;
    let autoOrbit = initialOpts.autoOrbit !== false;
    let showFov = initialOpts.showFov !== false;
    let state = { craft: initialOpts.craft || {}, camera: initialOpts.camera || {}, telemetry: null };
    const rotorAngles = [0.2, 0.9, 1.5, 2.3];
    const groundLines = buildGroundGrid(-0.34);
    let dragging = false, lastX = 0, lastY = 0, raf = 0, lastTime = performance.now(), dead = false;

    function syncSize() {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const rect = canvas.getBoundingClientRect();
      const cssW = Math.max(240, Math.round(rect.width || canvas.width || 480));
      const cssH = Math.max(180, Math.round(rect.height || canvas.height || 360));
      const pxW = Math.round(cssW * dpr), pxH = Math.round(cssH * dpr);
      if (canvas.width !== pxW || canvas.height !== pxH) {
        canvas.width = pxW;
        canvas.height = pxH;
      }
    }

    function drawFrame(now) {
      if (dead || !canvas.isConnected) {
        destroy();
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      if (autoOrbit && !dragging) yaw += dt * 0.24;

      const rpms = state.telemetry?.rpm;
      for (let i = 0; i < 4; i++) {
        const dir = (i === 1 || i === 2) ? -1 : 1;
        const speed = rpms && rpms[i] > 50 ? clamp(rpms[i] / 950, 3, 28) : 5.4;
        rotorAngles[i] = (rotorAngles[i] + dir * speed * dt) % (Math.PI * 2);
      }

      syncSize();
      const q = state.telemetry?.quaternion && state.telemetry.quaternion.length === 4 ? state.telemetry.quaternion : null;
      const scene = buildDroneGeometry(state, rotorAngles, showFov);
      try {
        backend.render(scene, groundLines, canvas.width, canvas.height, yaw, pitch, dist, q);
      } catch {
        // Automatic fallback to Canvas2D if WebGL fails mid-session.
        if (backend.mode === 'webgl') {
          backend.dispose();
          backend = createCanvas2DBackend(canvas);
          if (backend) backend.render(scene, groundLines, canvas.width, canvas.height, yaw, pitch, dist, q);
        }
      }
      raf = requestAnimationFrame(drawFrame);
    }

    const onDown = e => {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      canvas.setPointerCapture?.(e.pointerId);
    };
    const onMove = e => {
      if (!dragging) return;
      yaw += (e.clientX - lastX) * 0.011;
      pitch = clamp(pitch + (e.clientY - lastY) * 0.009, -0.35, 1.38);
      lastX = e.clientX;
      lastY = e.clientY;
    };
    const onUp = e => {
      dragging = false;
      canvas.releasePointerCapture?.(e.pointerId);
    };
    const onWheel = e => {
      e.preventDefault();
      dist = clamp(dist + e.deltaY * 0.0022, 1.55, 6.2);
    };
    const onDbl = () => {
      yaw = 0.68;
      pitch = 0.44;
      dist = 3.05;
    };

    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('dblclick', onDbl);

    syncSize();
    // Draw first frame synchronously so screenshots/tests see non-blank pixels immediately.
    const initScene = buildDroneGeometry(state, rotorAngles, showFov);
    backend.render(initScene, groundLines, canvas.width, canvas.height, yaw, pitch, dist, null);
    raf = requestAnimationFrame(drawFrame);

    function destroy() {
      if (dead) return;
      dead = true;
      cancelAnimationFrame(raf);
      canvas.removeEventListener('pointerdown', onDown);
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerup', onUp);
      canvas.removeEventListener('pointercancel', onUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('dblclick', onDbl);
      backend?.dispose();
    }

    return {
      update(next) {
        if (next.craft) state.craft = next.craft;
        if (next.camera) state.camera = next.camera;
        if ('telemetry' in next) state.telemetry = next.telemetry;
      },
      resetView: onDbl,
      setAutoOrbit(on) { autoOrbit = !!on; },
      setShowFov(on) { showFov = !!on; },
      isAutoOrbit() { return autoOrbit; },
      isShowFov() { return showFov; },
      getMode() { return backend?.mode || 'none'; },
      destroy
    };
  }

  global.Drone3D = { create };
})(window);
