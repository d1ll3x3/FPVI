'use strict';
// Self-contained interactive 3D FPV quad viewport.
// Draws the models of the game, one for each size (ui/drone3d_models.js). Without them, or without
// WebGL, it draws one generic craft made here, with a 2D Canvas projection as the last resort.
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
    carbon: hexRgb('#24262a'),
    carbonTop: hexRgb('#2d3035'),
    carbonEdge: hexRgb('#50555e'),
    brace: hexRgb('#383b42'),
    pcb: hexRgb('#2c4a3a'),
    pcbChip: hexRgb('#17181b'),
    pink: hexRgb('#ff9b5e'),
    cyan: hexRgb('#e9eaec'),
    amber: hexRgb('#ffd27e'),
    copper: hexRgb('#c87941'),
    gunmetal: hexRgb('#868b94'),
    motorDark: hexRgb('#26282d'),
    lipo: hexRgb('#4a4e56'),
    lipoSide: hexRgb('#363940'),
    strap: hexRgb('#1a1b1e'),
    lens: hexRgb('#8fa3b8'),
    lensRim: hexRgb('#131416'),
    grid: hexRgb('#3a3d43'),
    gridAccent: hexRgb('#ff9b5e'),
    shadow: hexRgb('#050506')
  };

  function buildDroneGeometry(state, rotorAngles, showFov) {
    const sc = createSceneBuilder();
    const c = state.craft || {};
    const cam = state.camera || {};
    // One frame for every size, with the proportions of 2.5 to 7.5 inch. Smaller craft shrink as a
    // whole; larger ones already fill the view.
    const realIn = clamp(Number(c.diameterIn) || 5.1, 1, 14);
    const diamIn = clamp(realIn, 2.5, 7.5);
    const sizeScale = realIn < 2.5 ? Math.pow(realIn / 2.5, 0.5) : 1;
    const pitchIn = clamp((Number(c.pitchIn) || 4.6) * diamIn / realIn, 1.5, 6.5);
    const blades = clamp(Math.round(Number(c.blades) || 3), 2, 6);
    const kv = clamp(Number(c.kv) || 2500, 900, 22000);
    const cells = clamp(Math.round(Number(c.cells) || 4), 1, 12);
    const capMah = clamp(Number(c.capacityMah) || 1300, 100, 30000);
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

    if (sizeScale !== 1) {
      for (const t of sc.tris) { t.a = mul(t.a, sizeScale); t.b = mul(t.b, sizeScale); t.c = mul(t.c, sizeScale); }
      for (const l of sc.lines) { l.a = mul(l.a, sizeScale); l.b = mul(l.b, sizeScale); }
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

  // Column-major matrices, as WebGL takes them.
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

    function render(scene, groundLines, w, h, yaw, pitch, dist, q) {
      gl.viewport(0, 0, w, h);
      gl.clearColor(0.067, 0.071, 0.078, 1.0);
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

    return { mode: 'webgl', gl, render, dispose };
  }

  // Crisp 2D Canvas software 3D renderer (used automatically if WebGL is unavailable).
  function createCanvas2DBackend(canvas) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    function render(scene, groundLines, w, h, yaw, pitch, dist, q) {
      ctx.clearRect(0, 0, w, h);
      const bg = ctx.createRadialGradient(w * 0.5, h * 0.42, w * 0.05, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
      bg.addColorStop(0, '#24262a');
      bg.addColorStop(0.6, '#191a1d');
      bg.addColorStop(1, '#111214');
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
      sh.addColorStop(0, 'rgba(5,5,6,0.68)');
      sh.addColorStop(1, 'rgba(5,5,6,0)');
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

  // --- The craft of the game, from ui/drone3d_models.js ----------------------------------------
  // Generated by tools/export_hangar_models.py. Loaded with the first viewer; without it, the
  // viewer keeps drawing the generic craft above.
  const ASSET_URL = '/ui/drone3d_models.js';
  const VERTEX_BYTES = 10, MORPH_BYTES = 6;
  let assetLoad = null, asset = null, assetFailed = false;

  function loadAsset() {
    assetLoad ??= new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = ASSET_URL;
      s.onload = () => { s.remove(); global.FPVI_MODELS ? resolve(global.FPVI_MODELS) : reject(Error('empty model asset')); };
      s.onerror = () => { s.remove(); reject(Error('no model asset')); };
      document.head.append(s);
    }).then(unpackAsset).then(
      a => { asset = a; },
      e => { assetFailed = true; console.info('Drone3D: generic craft in use.', e.message); }
    ).finally(() => { delete global.FPVI_MODELS; });
    return assetLoad;
  }

  async function unpackAsset({ index, data }) {
    if (index.schema !== 'fpvi.hangar_models.v1') throw Error('unknown model asset');
    const zipped = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    const stream = new Blob([zipped]).stream().pipeThrough(new DecompressionStream('deflate'));
    const raw = new Uint8Array(await new Response(stream).arrayBuffer());
    const { vertices, morphs, indices } = index.bytes;
    if (raw.length !== vertices + morphs + indices) throw Error('incomplete model asset');
    return {
      ...index,
      vertexData: raw.subarray(0, vertices),
      morphData: raw.subarray(vertices, vertices + morphs),
      indexData: raw.subarray(vertices + morphs)
    };
  }

  // Which of the models stands for a craft: the choice select_models makes in the game
  // (include/fpv/native_quad_rig.hpp). look: as the bridge gives it, in millimetres.
  function selectRig(look) {
    const kind = look.kind, prop = (look.propDiameter || 0) / 1000, wb = (look.wheelbase || 0) / 1000;
    if (look.rocket) return 'kamikaze7';
    if (kind === 'whoop') {
      const reach = Math.max(0, ...(look.motors || []).map(m => Math.hypot(m[0], m[2]))) / 1000;
      return (prop > 0 ? prop < 0.036 : reach < 0.042) ? 'whoop65' : 'whoop75';
    }
    if (kind === 'cinewhoop' || (look.ducted && prop >= 0.048)) return 'cinewhoop';
    if (kind === 'toothpick') return prop > 0 && prop < 0.064 ? 'micro2' : 'toothpick3';
    if (kind === 'lifter' || prop >= 0.23 || wb >= 0.38) return 'lifter10';
    if (kind === 'longrange' || prop >= 0.145 || wb >= 0.26) return 'lr7';
    if ((prop > 0 && prop < 0.068) || (wb > 0 && wb < 0.11)) return 'micro2';
    if ((prop > 0 && prop < 0.112) || (wb > 0 && wb < 0.19)) return 'frame35';
    return 'frame5';
  }

  // The look of a craft known only by its numbers, which the bridge has not described yet.
  function guessLook(craft) {
    const inches = Number(craft.diameterIn) || 5.1;
    const kind = inches < 1.7 ? 'whoop' : inches < 3.3 ? 'toothpick' : inches < 6.5 ? 'truex' : inches < 9.5 ? 'longrange' : 'lifter';
    return { kind, propDiameter: inches * 25.4 };
  }

  // What to draw: the model, its blades, and how prop, pack and camera differ from the model's own.
  function rigSetup(models, state) {
    const craft = state.craft || {};
    const look = state.look || guessLook(craft);
    const name = selectRig(look), rig = models.rigs[name];
    if (!rig) return null;
    const hubs = rig.motors.map(m => m.at);
    const beside = Math.min(...hubs.flatMap((a, i) => hubs.slice(i + 1).map(b => Math.hypot(a[0] - b[0], a[1] - b[1]))));
    const room = rig.ducted ? 1 : Math.min(1.15, 0.98 * beside / rig.propDiameter);
    const prop = clamp((look.propDiameter || 0) / 1000 / rig.propDiameter || 1, Math.min(0.8, room), Math.max(1, room));
    const blades = clamp(Math.round(Number(craft.blades) || rig.blades), 2, 6);
    let pack = 0;
    if (rig.pack) {
      const own = rig.pack.size.reduce((a, b) => a * b, 1);
      const has = look.battery ? look.battery.reduce((a, b) => a * b / 1000, 1) : own;
      pack = (clamp(Math.cbrt(has / own) || 1, 0.7, 1.35) - 1) / (rig.pack.grow - 1);
    }
    const reach = Math.max(...hubs.map(h => Math.max(Math.abs(h[0]), Math.abs(h[1])))) + rig.propDiameter / 2;
    // Every size nearly fills the view; a trace of the real difference remains.
    const scale = 1.02 * Math.pow(reach / 0.144, 0.13) / reach;
    const frame = models.meshes[rig.frame];
    return {
      name, rig, frame, prop, blades, pack, scale,
      ground: Math.min(-0.34, frame.min[2] * scale - 0.1),
      tilt: clamp(Number(state.camera?.tilt ?? 10) || 0, 0, 65) * Math.PI / 180,
      fov: clamp(Number(state.camera?.fov) || 110, 65, 155)
    };
  }

  const MODEL_VS = `
    attribute vec3 aPos;
    attribute vec3 aNorm;
    attribute float aTurns;
    attribute vec3 aMorph;
    uniform mat4 uModel, uViewProj;
    uniform float uScale, uMorph;
    uniform vec3 uPivot;
    uniform vec2 uTurn;
    varying vec3 vPos, vNorm, vAt, vSide;
    varying float vDepth;
    vec3 turned(vec3 p) { return vec3(p.x, p.y * uTurn.x - p.z * uTurn.y, p.y * uTurn.y + p.z * uTurn.x); }
    void main() {
      vec3 p = aPos * uScale + aMorph * uMorph, n = aNorm;
      vAt = p;
      vSide = abs(n);
      if (aTurns > 0.5) { p = uPivot + turned(p - uPivot); n = turned(n); }
      vec4 w = uModel * vec4(p, 1.0);
      vPos = w.xyz;
      vNorm = mat3(uModel[0].xyz, uModel[1].xyz, uModel[2].xyz) * n;
      gl_Position = uViewProj * w;
      vDepth = gl_Position.z * 0.5 + 0.5;  // of use only without perspective
    }`;
  const FS_HEAD = `
    #ifdef GL_FRAGMENT_PRECISION_HIGH
    precision highp float;
    #else
    precision mediump float;
    #endif
    // Uneven from pixel to pixel. gl_FragCoord may have 16 bits only: nothing here may grow large.
    float grain() { return fract(52.9829 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))); }
    `;
  const SHADOW_GLSL = `
    uniform sampler2D uShadow;
    uniform mat4 uLight;
    float depthAt(vec2 uv) { return dot(texture2D(uShadow, uv), vec4(1.0, 1.0 / 255.0, 1.0 / 65025.0, 1.0 / 16581375.0)); }
    float lit(vec3 p, float radius, float bias) {
      vec4 l = uLight * vec4(p, 1.0);
      vec3 s = l.xyz * 0.5 + 0.5;
      if (s.x < 0.0 || s.x > 1.0 || s.y < 0.0 || s.y > 1.0) return 1.0;
      float turn = grain() * 6.2832;
      float sum = 0.0;
      for (int i = 0; i < 12; i++) {
        float a = turn + float(i) * 2.39996, r = sqrt((float(i) + 0.5) / 12.0) * radius;
        sum += step(s.z - bias, depthAt(s.xy + vec2(cos(a), sin(a)) * r));
      }
      return sum / 12.0;
    }`;
  const LAMPS_GLSL = `
    uniform vec3 uLampAt[4], uLampColor[4];`;
  const DISPLAY_GLSL = `
    vec3 display(vec3 c) {
      c = clamp(c * (2.51 * c + 0.03) / (c * (2.43 * c + 0.59) + 0.14), 0.0, 1.0);
      return pow(c, vec3(1.0 / 2.2));
    }`;
  const MODEL_FS = FS_HEAD + SHADOW_GLSL + LAMPS_GLSL + DISPLAY_GLSL + `
    uniform vec3 uEye, uKey, uColor, uGlow;
    uniform float uMetal, uRough, uAlpha, uTow, uWeave;
    uniform mat4 uView;
    varying vec3 vPos, vNorm, vAt, vSide;
    // Carbon twill: every tow passes over two and under two, one step further in each row.
    float twill() {
      vec2 at = vSide.z >= max(vSide.x, vSide.y) ? vAt.xy : vSide.x >= vSide.y ? vAt.yz : vAt.xz;
      at /= uTow;
      vec2 c = floor(at), f = fract(at) - 0.5;
      float over = step(mod(c.x - c.y, 4.0), 1.5);
      float round = 1.0 - 1.6 * pow(over > 0.5 ? f.x : f.y, 2.0);
      return mix(1.0, mix(0.35, 1.9, over) * round, uWeave);
    }
    // A dark studio: a soft box overhead, a daylight strip on one side of the viewer and a warm one, the
    // accent of the page, on the other. Neutral, so that the craft keeps its own colours.
    vec3 studio(vec3 d, float rough) {
      float b = mix(0.05, 0.6, rough);
      vec3 c = mix(vec3(0.060, 0.061, 0.065), vec3(0.30, 0.31, 0.33), smoothstep(-0.6, 0.9, d.y));
      c += vec3(1.9, 1.85, 1.8) * smoothstep(0.72 - b, 0.72 + b, d.y) * (1.0 - 0.6 * rough);
      vec3 v = (uView * vec4(d, 0.0)).xyz;
      float level = 1.0 - smoothstep(0.35, 0.75 + b, abs(d.y - 0.15));
      c += vec3(0.72, 0.80, 0.90) * smoothstep(0.62 - b, 0.62 + b, -v.x) * level * (1.0 - 0.6 * rough);
      c += vec3(1.05, 0.66, 0.42) * smoothstep(0.70 - b, 0.70 + b, v.x) * level * (1.0 - 0.6 * rough);
      return c;
    }
    float highlight(float nl, float nv, float nh, float a) {
      float a2 = a * a, k = nh * nh * (a2 - 1.0) + 1.0;
      float v = nl * sqrt(nv * nv * (1.0 - a2) + a2) + nv * sqrt(nl * nl * (1.0 - a2) + a2);
      return a2 / (3.14159 * k * k) * 0.5 / max(v, 1e-4) * nl;
    }
    void main() {
      vec3 v = normalize(uEye - vPos), n = normalize(vNorm);
      if (dot(n, v) < 0.0) n = -n;
      float nv = max(dot(n, v), 1e-3), a = max(uRough * uRough, 0.02);
      vec3 base = pow(uColor, vec3(2.2)) * (uWeave > 0.0 ? twill() : 1.0), body = base * (1.0 - uMetal), f0 = mix(vec3(0.045), base, uMetal);
      vec3 h = normalize(v + uKey);
      float nl = max(dot(n, uKey), 0.0);
      float sun = nl > 0.0 ? lit(vPos + n * 0.012, 0.0022, 0.003) : 0.0;
      vec3 fresnel = f0 + (1.0 - f0) * pow(1.0 - max(dot(h, v), 0.0), 5.0);
      vec3 c = vec3(1.0, 0.95, 0.88) * 3.1 * sun * (body / 3.14159 * nl * 2.6 + fresnel * highlight(nl, nv, max(dot(n, h), 0.0), a));
      c += body * mix(vec3(0.165, 0.160, 0.158), vec3(0.73, 0.75, 0.79), n.y * 0.5 + 0.5);
      vec4 r = uRough * vec4(-1.0, -0.0275, -0.572, 0.022) + vec4(1.0, 0.0425, 1.04, -0.04);
      float t = min(r.x * r.x, exp2(-9.28 * nv)) * r.x + r.y;
      vec2 ab = vec2(-1.04, 1.04) * t + r.zw;
      c += studio(reflect(-v, n), uRough) * (f0 * ab.x + ab.y);
      for (int i = 0; i < 4; i++) {
        vec3 d = uLampAt[i] - vPos;
        float d2 = dot(d, d);
        d /= sqrt(d2);
        float l = max(dot(n, d) * 0.8 + 0.2, 0.0) / (1.0 + 40.0 * d2);
        c += uLampColor[i] * l * (body * 0.9 + fresnel * highlight(max(dot(n, d), 0.0), nv, max(dot(n, normalize(v + d)), 0.0), max(a, 0.15)));
      }
      // A light shows its own colour, paler where it faces the viewer; a faint glow only adds.
      float light = smoothstep(0.35, 0.6, max(max(uGlow.r, uGlow.g), uGlow.b));
      c = display(c + pow(uGlow, vec3(2.2)) * 0.5);
      gl_FragColor = vec4(mix(c, uGlow + 0.22 * nv * nv * (1.0 - uGlow), light), uAlpha);
    }`;
  const DEPTH_FS = FS_HEAD + `
    varying float vDepth;
    void main() {
      vec4 e = fract(vDepth * vec4(1.0, 255.0, 65025.0, 16581375.0));
      gl_FragColor = e - e.yzww * vec4(1.0 / 255.0, 1.0 / 255.0, 1.0 / 255.0, 0.0);
    }`;
  const GLOW_FS = FS_HEAD + `
    uniform vec3 uGlow;
    void main() {
      float bright = max(max(uGlow.r, uGlow.g), uGlow.b);
      gl_FragColor = vec4(uGlow * smoothstep(0.35, 0.6, bright), 1.0);
    }`;
  const SCREEN_VS = `
    attribute vec2 aCorner;
    varying vec2 vUv;
    void main() { vUv = aCorner * 0.5 + 0.5; gl_Position = vec4(aCorner, 0.0, 1.0); }`;
  const BACK_FS = FS_HEAD + `
    varying vec2 vUv;
    void main() {
      float d = length((vUv - vec2(0.5, 0.58)) * vec2(1.25, 1.1));
      vec3 c = mix(vec3(0.165, 0.172, 0.186), vec3(0.106, 0.110, 0.120), smoothstep(0.0, 0.45, d));
      c = mix(c, vec3(0.067, 0.071, 0.078), smoothstep(0.35, 0.95, d));
      gl_FragColor = vec4(c + (grain() - 0.5) / 255.0, 1.0);
    }`;
  const BLUR_FS = FS_HEAD + `
    varying vec2 vUv;
    uniform sampler2D uImage;
    uniform vec2 uStep;
    void main() {
      vec3 c = texture2D(uImage, vUv).rgb * 0.227027;
      c += (texture2D(uImage, vUv + uStep * 1.384615).rgb + texture2D(uImage, vUv - uStep * 1.384615).rgb) * 0.316216;
      c += (texture2D(uImage, vUv + uStep * 3.230769).rgb + texture2D(uImage, vUv - uStep * 3.230769).rgb) * 0.070270;
      gl_FragColor = vec4(c, 1.0);
    }`;
  const HALO_FS = FS_HEAD + `
    varying vec2 vUv;
    uniform sampler2D uNear, uWide;
    void main() { gl_FragColor = vec4(texture2D(uNear, vUv).rgb * 0.5 + texture2D(uWide, vUv).rgb * 0.85, 1.0); }`;
  const GROUND_VS = `
    attribute vec2 aCorner;
    uniform mat4 uViewProj;
    uniform float uGround;
    varying vec3 vPos;
    void main() { vPos = vec3(aCorner.x * 4.2, uGround, aCorner.y * 4.2); gl_Position = uViewProj * vec4(vPos, 1.0); }`;
  const GROUND_FS = FS_HEAD + SHADOW_GLSL + LAMPS_GLSL + `
    uniform vec3 uEye;
    varying vec3 vPos;
    float line(float x, float w) { float d = abs(fract(x + 0.5) - 0.5); return 1.0 - smoothstep(w * 0.4, w * 1.6, d); }
    void main() {
      vec3 to = uEye - vPos;
      float far = length(to), w = 0.0022 * far * far / max(abs(to.y), 0.25) / 0.4;
      float fade = 1.0 - smoothstep(1.3, 3.9, length(vPos.xz));
      float grid = max(line(vPos.x / 0.4, w), line(vPos.z / 0.4, w)) / (1.0 + 6.0 * w);
      float axis = max(1.0 - smoothstep(0.0, w * 0.6, abs(vPos.x)), 1.0 - smoothstep(0.0, w * 0.6, abs(vPos.z)));
      float dark = 1.0 - lit(vPos, 0.016, 0.004);
      vec3 pool = vec3(0.0);
      for (int i = 0; i < 4; i++) {
        vec3 d = uLampAt[i] - vPos;
        pool += uLampColor[i] * 0.05 * max(d.y, 0.0) / (0.04 + pow(dot(d, d), 1.5) * 2.2);
      }
      vec3 floorColor = vec3(0.090, 0.093, 0.101) + vec3(0.085, 0.085, 0.088) * exp(-1.1 * dot(vPos.xz, vPos.xz)) + vec3(0.20, 0.21, 0.23) * grid * 0.5 + vec3(0.46, 0.25, 0.12) * axis * 0.45;
      floorColor = floorColor * (1.0 - 0.8 * dark) + min(pool, vec3(0.5));
      gl_FragColor = vec4(floorColor, fade * (to.y > 0.0 ? 0.92 : 0.35));
    }`;
  const FLAT_VS = `
    attribute vec3 aPos;
    attribute float aFade;
    uniform mat4 uMVP;
    varying float vFade;
    void main() { vFade = aFade; gl_Position = uMVP * vec4(aPos, 1.0); }`;
  const FLAT_FS = FS_HEAD + `
    uniform vec4 uColor;
    varying float vFade;
    void main() { gl_FragColor = vec4(uColor.rgb, uColor.a * vFade); }`;
  // What a turning propeller leaves in the air: a faint disc with a trail behind each blade.
  const DISC_VS = `
    attribute vec2 aCorner;
    uniform mat4 uMVP;
    varying vec2 vAt;
    void main() { vAt = aCorner; gl_Position = uMVP * vec4(aCorner, 0.0, 1.0); }`;
  const DISC_FS = FS_HEAD + `
    uniform vec4 uColor;
    uniform vec2 uBlades;  // how many, and which way they turn
    varying vec2 vAt;
    void main() {
      float r = length(vAt);
      if (r > 1.0) discard;
      float trail = 1.0 - fract(-uBlades.y * atan(vAt.y, vAt.x) / 6.283185 * uBlades.x);
      float a = smoothstep(0.12, 0.4, r) * (1.0 - smoothstep(0.985, 1.0, r)) * (0.55 + 0.9 * trail * trail + 0.8 * smoothstep(0.93, 0.98, r));
      gl_FragColor = vec4(uColor.rgb, uColor.a * a);
    }`;

  // Draws the models of the asset. Throws when this WebGL cannot; the caller falls back.
  function createModelRenderer(gl, models) {
    const owned = [];
    const own = (thing, drop) => { owned.push(() => gl[drop](thing)); return thing; };

    function program(vs, fs) {
      const p = own(gl.createProgram(), 'deleteProgram');
      for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const sh = own(gl.createShader(type), 'deleteShader');
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        gl.attachShader(p, sh);
      }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error('model shader: ' + gl.getProgramInfoLog(p));
      const at = {};
      for (let i = gl.getProgramParameter(p, gl.ACTIVE_ATTRIBUTES); i-- > 0;) {
        const { name } = gl.getActiveAttrib(p, i);
        at[name] = gl.getAttribLocation(p, name);
      }
      for (let i = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i-- > 0;) {
        const name = gl.getActiveUniform(p, i).name.replace('[0]', '');
        at[name] = gl.getUniformLocation(p, name);
      }
      return { p, at };
    }
    function buffer(target, data) {
      const b = own(gl.createBuffer(), 'deleteBuffer');
      gl.bindBuffer(target, b);
      if (data) gl.bufferData(target, data, gl.STATIC_DRAW);
      return b;
    }
    function target(w, h, filter, depth) {
      const tex = gl.createTexture(), fbo = gl.createFramebuffer();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, filter);
      for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      let zbuf = null;
      if (depth) {
        zbuf = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, zbuf);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, zbuf);
      }
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('model framebuffer');
      return { tex, fbo, w, h, drop() { gl.deleteTexture(tex); gl.deleteFramebuffer(fbo); if (zbuf) gl.deleteRenderbuffer(zbuf); } };
    }

    const body = program(MODEL_VS, MODEL_FS), depth = program(MODEL_VS, DEPTH_FS), glow = program(MODEL_VS, GLOW_FS);
    const back = program(SCREEN_VS, BACK_FS), blur = program(SCREEN_VS, BLUR_FS), halo = program(SCREEN_VS, HALO_FS);
    const ground = program(GROUND_VS, GROUND_FS), flat = program(FLAT_VS, FLAT_FS), disc = program(DISC_VS, DISC_FS);
    const vertices = buffer(gl.ARRAY_BUFFER, models.vertexData), morphs = buffer(gl.ARRAY_BUFFER, models.morphData);
    const indices = buffer(gl.ELEMENT_ARRAY_BUFFER, models.indexData);
    const corners = buffer(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
    const cone = buffer(gl.ARRAY_BUFFER);
    const shadow = target(1024, 1024, gl.NEAREST, true);
    let halos = null;

    // World: X to the left of the craft, Y up, Z forward. The meshes: X right, Y forward, Z up.
    const KEY = norm([-0.45, 0.95, 0.42]);
    const lightView = (() => {
      const x = norm(cross([0, 0, 1], KEY)), y = cross(KEY, x), k = 1 / 1.6, d = 1 / 3;
      return new Float32Array([x[0] * k, y[0] * k, -KEY[0] * d, 0, x[1] * k, y[1] * k, -KEY[1] * d, 0, x[2] * k, y[2] * k, -KEY[2] * d, 0, 0, 0, 0, 1]);
    })();
    const meshAxes = s => new Float32Array([-s, 0, 0, 0, 0, 0, s, 0, 0, s, 0, 0, 0, 0, 0, 1]);
    const apply = (m, p) => [0, 1, 2].map(i => m[i] * p[0] + m[4 + i] * p[1] + m[8 + i] * p[2] + m[12 + i]);

    let on = new Set();
    function attributes(wanted) {
      for (const a of on) if (!wanted.has(a)) gl.disableVertexAttribArray(a);
      for (const a of wanted) if (!on.has(a)) gl.enableVertexAttribArray(a);
      on = wanted;
    }
    function use(prog) { gl.useProgram(prog.p); return prog.at; }
    function quad(at) {
      attributes(new Set([at.aCorner]));
      gl.bindBuffer(gl.ARRAY_BUFFER, corners);
      gl.vertexAttribPointer(at.aCorner, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    function image(unit, tex, loc) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(loc, unit);
    }

    // paint: sets what a material needs; without it, only the shape is drawn.
    function drawMesh(at, mesh, model, morph, paint) {
      gl.uniformMatrix4fv(at.uModel, false, model);
      gl.uniform1f(at.uScale, mesh.scale);
      gl.uniform1f(at.uMorph, morph * (mesh.morphScale || 0));
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
      for (const r of mesh.ranges) {
        const has = new Set([at.aPos, at.aTurns, at.aNorm].filter(a => a !== undefined));
        const morphed = r.morph !== undefined && morph !== 0;
        if (morphed) has.add(at.aMorph);
        attributes(has);
        if (morphed) {
          gl.bindBuffer(gl.ARRAY_BUFFER, morphs);
          gl.vertexAttribPointer(at.aMorph, 3, gl.SHORT, true, MORPH_BYTES, r.morph * MORPH_BYTES);
        } else gl.vertexAttrib3f(at.aMorph, 0, 0, 0);
        const from = r.vertex * VERTEX_BYTES;
        gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
        gl.vertexAttribPointer(at.aPos, 3, gl.SHORT, true, VERTEX_BYTES, from);
        if (at.aNorm !== undefined) gl.vertexAttribPointer(at.aNorm, 3, gl.BYTE, true, VERTEX_BYTES, from + 6);
        gl.vertexAttribPointer(at.aTurns, 1, gl.UNSIGNED_BYTE, false, VERTEX_BYTES, from + 9);
        paint?.(models.materials[r.material]);
        gl.drawElements(gl.TRIANGLES, r.indices, gl.UNSIGNED_SHORT, r.index * 2);
      }
    }

    function render({ setup, rotors, rpm, showFov, w, h, yaw, pitch, dist, q }) {
      const { rig, frame, scale, pack } = setup;
      const view = mat4Look(yaw, pitch, dist);
      view[13] = 0.05;
      const viewProj = mat4Mul(mat4Persp(0.68, w / Math.max(1, h), 0.1, 20), view);
      const t = [0, -0.05, dist];
      const eye = [0, 1, 2].map(i => view[i * 4] * t[0] + view[i * 4 + 1] * t[1] + view[i * 4 + 2] * t[2]);
      // The attitude is given with X to the right of the craft: seen from the mirrored axis.
      const craft = mat4Mul(q ? mat4Quat([q[0], q[1], -q[2], -q[3]]) : mat4Quat([1, 0, 0, 0]), meshAxes(scale));
      const props = rig.motors.map((m, i) => {
        const a = rotors[i], c = Math.cos(a) * setup.prop, s = Math.sin(a) * setup.prop;
        return {
          mesh: models.meshes[rig.props[m.prop][setup.blades]],
          model: mat4Mul(craft, new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, setup.prop, 0, ...m.at, 1])),
          turning: m.turning
        };
      });
      // The bells of the motors turn with them and keep their own size.
      const bells = rig.motors.map((m, i) => {
        const c = Math.cos(rotors[i]), s = Math.sin(rotors[i]);
        return { mesh: models.meshes[rig.bell], model: mat4Mul(craft, new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, ...m.at, 1])) };
      });
      const turn = rig.camera ? setup.tilt - rig.camera.tiltDeg * Math.PI / 180 : 0;
      const camera = at => {
        gl.uniform3fv(at.uPivot, rig.camera?.at || [0, 0, 0]);
        gl.uniform2f(at.uTurn, Math.cos(turn), Math.sin(turn));
      };
      const lamps = at => {
        const where = [], color = [];
        for (let i = 0; i < 4; i++) {
          const l = rig.lights[i];
          where.push(...(l ? apply(craft, l.at) : [0, 9, 0]));
          color.push(...(l ? l.color.map(v => 0.9 * Math.pow(v, 2.2)) : [0, 0, 0]));
        }
        gl.uniform3fv(at.uLampAt, where);
        gl.uniform3fv(at.uLampColor, color);
      };

      gl.disable(gl.BLEND);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);

      // Shadow
      let at = use(depth);
      gl.bindFramebuffer(gl.FRAMEBUFFER, shadow.fbo);
      gl.viewport(0, 0, shadow.w, shadow.h);
      gl.clearColor(1, 1, 1, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(at.uViewProj, false, lightView);
      camera(at);
      drawMesh(at, frame, craft, pack);
      for (const p of [...bells, ...props]) drawMesh(at, p.mesh, p.model, 0);

      // Halo of whatever glows, small and blurred twice
      const hw = Math.max(1, w >> 1), hh = Math.max(1, h >> 1);
      if (halos?.[0].w !== hw || halos[0].h !== hh) {
        halos?.forEach(x => x.drop());
        halos = null;
        halos = [target(hw, hh, gl.LINEAR, true),
          ...[2, 2, 8, 8].map(k => target(Math.max(1, Math.ceil(hw / k)), Math.max(1, Math.ceil(hh / k)), gl.LINEAR, false))];
      }
      at = use(glow);
      gl.bindFramebuffer(gl.FRAMEBUFFER, halos[0].fbo);
      gl.viewport(0, 0, hw, hh);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(at.uViewProj, false, viewProj);
      camera(at);
      drawMesh(at, frame, craft, pack, m => gl.uniform3fv(at.uGlow, m.emissive));
      gl.disable(gl.DEPTH_TEST);
      at = use(blur);
      const soften = (from, to, x, y) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
        gl.viewport(0, 0, to.w, to.h);
        image(0, from.tex, at.uImage);
        gl.uniform2f(at.uStep, x / to.w, y / to.h);
        quad(at);
      };
      soften(halos[0], halos[1], 1, 0);
      soften(halos[1], halos[2], 0, 1);
      soften(halos[2], halos[3], 1, 0);
      soften(halos[3], halos[4], 0, 1);
      soften(halos[4], halos[3], 1.8, 0);
      soften(halos[3], halos[4], 0, 1.8);

      // Picture
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.colorMask(true, true, true, false);
      quad(use(back));
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      at = use(ground);
      gl.uniformMatrix4fv(at.uViewProj, false, viewProj);
      gl.uniform1f(at.uGround, setup.ground);
      gl.uniform3fv(at.uEye, eye);
      gl.uniformMatrix4fv(at.uLight, false, lightView);
      image(0, shadow.tex, at.uShadow);
      lamps(at);
      quad(at);

      gl.enable(gl.DEPTH_TEST);
      at = use(body);
      gl.uniformMatrix4fv(at.uViewProj, false, viewProj);
      gl.uniformMatrix4fv(at.uView, false, view);
      gl.uniformMatrix4fv(at.uLight, false, lightView);
      gl.uniform3fv(at.uEye, eye);
      gl.uniform3fv(at.uKey, KEY);
      image(0, shadow.tex, at.uShadow);
      camera(at);
      lamps(at);
      const paint = m => {
        gl.uniform3fv(at.uColor, m.color);
        gl.uniform3fv(at.uGlow, m.emissive);
        gl.uniform1f(at.uMetal, m.metal);
        gl.uniform1f(at.uRough, m.rough);
        gl.uniform1f(at.uAlpha, m.alpha);
        // The weave fades out where a tow is less than a few pixels wide.
        const px = (m.weave || 0) * scale * h / (0.708 * dist);
        gl.uniform1f(at.uTow, m.weave || 1);
        gl.uniform1f(at.uWeave, clamp((px - 1.2) / 2, 0, 1));
      };
      drawMesh(at, frame, craft, pack, paint);
      for (const p of [...bells, ...props]) drawMesh(at, p.mesh, p.model, 0, paint);

      gl.depthMask(false);
      if (showFov) drawCone(setup, mat4Mul(viewProj, craft));
      at = use(disc);
      const radius = rig.propDiameter / 2;
      props.forEach((p, i) => {
        const strength = rpm?.[i] > 1000 ? clamp(0.1 + rpm[i] / 45000 * 0.2, 0.1, 0.3) : 0.09;
        const paintOf = models.materials[p.mesh.ranges.reduce((a, b) => (b.indices > a.indices ? b : a)).material].color;
        gl.uniformMatrix4fv(at.uMVP, false, mat4Mul(viewProj, mat4Mul(p.model, new Float32Array([radius, 0, 0, 0, 0, radius, 0, 0, 0, 0, radius, 0, 0, 0, 0, 1]))));
        gl.uniform4f(at.uColor, ...paintOf, strength);
        gl.uniform2f(at.uBlades, setup.blades, p.turning);
        quad(at);
      });

      gl.disable(gl.DEPTH_TEST);
      gl.blendFunc(gl.ONE_MINUS_DST_COLOR, gl.ONE);
      at = use(halo);
      image(0, halos[2].tex, at.uNear);
      image(1, halos[4].tex, at.uWide);
      quad(at);
      rest();
    }

    // What the FPV camera sees, from its lens and with its tilt.
    function drawCone(setup, mvp) {
      const from = setup.rig.camera?.at;
      if (!from) return;
      const len = 1.05 / setup.scale;
      const wide = Math.min(0.95, Math.tan(setup.fov * 0.5 * Math.PI / 180) * 0.62) / setup.scale, tall = wide * 0.56;
      const c = Math.cos(setup.tilt), s = Math.sin(setup.tilt);
      const ends = [[-wide, -tall], [wide, -tall], [wide, tall], [-wide, tall]]
        .map(([x, z]) => [from[0] + x, from[1] + len * c - z * s, from[2] + len * s + z * c]);
      const sides = [], edges = [];
      ends.forEach((p, i) => {
        const n = ends[(i + 1) % 4];
        sides.push(...from, 1, ...p, 0.15, ...n, 0.15);
        edges.push(...from, 1, ...p, 0.45, ...p, 0.45, ...n, 0.45);
      });
      const at = use(flat);
      attributes(new Set([at.aPos, at.aFade]));
      gl.bindBuffer(gl.ARRAY_BUFFER, cone);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([...sides, ...edges]), gl.DYNAMIC_DRAW);
      gl.vertexAttribPointer(at.aPos, 3, gl.FLOAT, false, 16, 0);
      gl.vertexAttribPointer(at.aFade, 1, gl.FLOAT, false, 16, 12);
      gl.uniformMatrix4fv(at.uMVP, false, mvp);
      gl.uniform4f(at.uColor, ...COL.gridAccent, 0.07);
      gl.drawArrays(gl.TRIANGLES, 0, 12);
      gl.uniform4f(at.uColor, ...COL.gridAccent, 0.5);
      gl.drawArrays(gl.LINES, 12, 16);
    }

    // Leaves the context as the generic craft expects it.
    function rest() {
      attributes(new Set());
      gl.colorMask(true, true, true, true);
      gl.depthMask(true);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    return {
      render,
      dispose() {
        rest();
        shadow.drop();
        halos?.forEach(x => x.drop());
        for (const drop of owned) drop();
      }
    };
  }

  function create(canvas, initialOpts = {}) {
    let backend = createWebGLBackend(canvas) || createCanvas2DBackend(canvas);
    if (!backend) return null;

    let yaw = 0.68, pitch = 0.44, dist = 3.05;
    let autoOrbit = initialOpts.autoOrbit !== false;
    let showFov = initialOpts.showFov !== false;
    let state = { craft: initialOpts.craft || {}, camera: initialOpts.camera || {}, look: initialOpts.look || null, telemetry: null };
    const rotorAngles = [0.2, 0.9, 1.5, 2.3];
    const spins = [0.2, 0.9, 1.5, 2.3];
    const groundLines = buildGroundGrid(-0.34);
    const nothing = { tris: [], lines: [] };
    let models = null;  // renderer of the game's models, once they are here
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

    // One picture, by the best means available.
    function paint(q) {
      const gl = backend.gl;
      if (gl?.isContextLost()) return;
      if (gl && asset && models !== false) {
        try {
          models ??= createModelRenderer(gl, asset);
          const setup = rigSetup(asset, state);
          if (setup) {
            models.render({
              setup, rotors: spins.map((a, i) => a * setup.rig.motors[i].turning), rpm: state.telemetry?.rpm,
              showFov, w: canvas.width, h: canvas.height, yaw, pitch, dist, q
            });
            return;
          }
        } catch (e) {
          console.info('Drone3D: generic craft in use.', e.message);
          if (models) models.dispose();
          models = false;
        }
      }
      // Still loading: an empty floor for a moment is better than another craft.
      const waiting = gl && !asset && !assetFailed;
      const scene = waiting ? nothing : buildDroneGeometry(state, rotorAngles, showFov);
      try {
        backend.render(scene, groundLines, canvas.width, canvas.height, yaw, pitch, dist, q);
      } catch {
        // Automatic fallback to Canvas2D if WebGL fails mid-session.
        if (backend.mode === 'webgl') {
          backend.dispose();
          const other = createCanvas2DBackend(canvas);
          if (other) (backend = other).render(scene, groundLines, canvas.width, canvas.height, yaw, pitch, dist, q);
        }
      }
    }

    // After the graphics driver resets, everything it held has to be made again.
    const onLost = e => e.preventDefault();
    const onRestored = () => {
      models = null;
      backend = createWebGLBackend(canvas) || backend;
    };

    function drawFrame(now) {
      if (dead || !canvas.isConnected) {
        destroy();
        return;
      }
      // About 60 pictures a second are enough on any screen. Without the keyboard the player is elsewhere, most
      // likely in the game, which needs the graphics card more.
      if (now - lastTime < (dragging || document.hasFocus() ? 13 : 60)) {
        raf = requestAnimationFrame(drawFrame);
        return;
      }
      const dt = Math.min(0.1, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      if (autoOrbit && !dragging) yaw += dt * 0.24;

      const rpms = state.telemetry?.rpm;
      for (let i = 0; i < 4; i++) {
        const dir = (i === 1 || i === 2) ? -1 : 1;
        const speed = rpms && rpms[i] > 50 ? clamp(rpms[i] / 950, 3, 28) : 5.4;
        rotorAngles[i] = (rotorAngles[i] + dir * speed * dt) % (Math.PI * 2);
        spins[i] = (spins[i] + speed * dt) % (Math.PI * 2);
      }

      syncSize();
      const q = state.telemetry?.quaternion && state.telemetry.quaternion.length === 4 ? state.telemetry.quaternion : null;
      paint(q);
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
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);

    syncSize();
    // Draw first frame synchronously so screenshots/tests see non-blank pixels immediately.
    if (backend.gl) loadAsset();
    paint(null);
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
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      if (models) models.dispose();
      backend?.dispose();
    }

    return {
      update(next) {
        if (next.craft) state.craft = next.craft;
        if (next.camera) state.camera = next.camera;
        if ('look' in next) state.look = next.look;
        if ('telemetry' in next) state.telemetry = next.telemetry;
      },
      resetView: onDbl,
      setAutoOrbit(on) { autoOrbit = !!on; },
      setShowFov(on) { showFov = !!on; },
      isAutoOrbit() { return autoOrbit; },
      isShowFov() { return showFov; },
      getMode() { return backend?.mode || 'none'; },
      // The model on screen: a size class of the game, or null for the generic craft.
      getModel() { return models ? rigSetup(asset, state)?.name ?? null : null; },
      destroy
    };
  }

  global.Drone3D = { create, selectRig };
})(window);
