// Stylized 3D casino dealer built from three.js primitives (toon shading + ink outlines).
// const d = Dealer3D.mount(el); d.look(x%), d.deal(x%), d.mood('happy'|'surprised')
(function () {
  const SKIN = 0xf7d4bd, HAIR = 0x6a3420, VEST = 0x1d1d27, SHIRT = 0xf6f4f0, RED = 0xc8102e, GOLD = 0xe7c56a;

  function toonGradient() {
    const d = new Uint8Array([120, 120, 120, 255, 190, 190, 190, 255, 255, 255, 255, 255]);
    const t = new THREE.DataTexture(d, 3, 1, THREE.RGBAFormat);
    t.minFilter = t.magFilter = THREE.NearestFilter; t.generateMipmaps = false; t.needsUpdate = true;
    return t;
  }

  function mount(el) {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.domElement.style.cssText = 'width:100%;height:100%;display:block';
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const cam = new THREE.PerspectiveCamera(24, 1, 0.1, 50);
    scene.add(new THREE.HemisphereLight(0xfff3e6, 0x6a3a4a, 0.8));
    const key = new THREE.DirectionalLight(0xffffff, 0.75); key.position.set(2.5, 4, 5); scene.add(key);

    const grad = toonGradient();
    const mat = c => new THREE.MeshToonMaterial({ color: c, gradientMap: grad });
    const OUT = new THREE.MeshBasicMaterial({ color: 0x2a1414, side: THREE.BackSide });
    const mSkin = mat(SKIN), mHair = mat(HAIR), mVest = mat(VEST), mShirt = mat(SHIRT), mRed = mat(RED), mGold = mat(GOLD);
    const flat = (c, o) => new THREE.MeshBasicMaterial(Object.assign({ color: c }, o || {}));

    // Mesh helper: optional ink outline made from a slightly larger back-face copy.
    function part(geo, material, parent, p, s, r, outline) {
      const m = new THREE.Mesh(geo, material);
      if (p) m.position.set(p[0], p[1], p[2]);
      if (s) m.scale.set(s[0], s[1], s[2]);
      if (r) m.rotation.set(r[0], r[1], r[2]);
      parent.add(m);
      if (outline) { const o = new THREE.Mesh(geo, OUT); o.scale.setScalar(1 + outline); m.add(o); }
      return m;
    }
    const sphere = (r, w, h) => new THREE.SphereGeometry(r, w || 24, h || 18);
    const cyl = (a, b, h, n) => new THREE.CylinderGeometry(a, b, h, n || 18);

    const root = new THREE.Group(); scene.add(root);
    const body = new THREE.Group(); root.add(body);

    // Torso: black vest (lathe), white shirt V, red bow tie, gold name badge
    const prof = [[0.5, -1.4], [0.54, -0.7], [0.49, -0.2], [0.57, 0.22], [0.55, 0.46], [0.34, 0.64], [0.14, 0.7], [0.0, 0.71]].map(([r, y]) => new THREE.Vector2(r, y));
    part(new THREE.LatheGeometry(prof, 32), mVest, body, [0, 0, 0], [1, 1, 0.68], null, 0.025);
    const vShape = new THREE.Shape(); vShape.moveTo(-0.24, 0.66); vShape.lineTo(0.24, 0.66); vShape.lineTo(0, -0.12); vShape.closePath();
    part(new THREE.ShapeGeometry(vShape), mShirt, body, [0, 0, 0.345], null, [-0.12, 0, 0]);
    [0.36, 0.2, 0.04].forEach(y => part(sphere(0.022, 8, 6), flat(0x333333), body, [0, y, 0.37 + (0.36 - y) * 0.06]));
    part(cyl(0.17, 0.19, 0.1), mShirt, body, [0, 0.72, 0]);
    part(sphere(0.045, 10, 8), mRed, body, [0, 0.62, 0.3], null, null, 0.2);
    [-1, 1].forEach(sd => part(new THREE.ConeGeometry(0.065, 0.15, 10), mRed, body, [sd * 0.085, 0.62, 0.29], null, [0, 0, sd * Math.PI / 2], 0.15));
    part(new THREE.BoxGeometry(0.16, 0.06, 0.02), mGold, body, [0.27, 0.3, 0.33], null, [-0.1, 0.35, 0]);
    part(cyl(0.11, 0.12, 0.3), mSkin, body, [0, 0.84, 0]);

    // Arms: shoulder -> elbow -> hand, white sleeves
    function arm(sd) {
      const sh = new THREE.Group(); sh.position.set(sd * 0.56, 0.47, 0); sh.rotation.order = 'YXZ'; body.add(sh);
      part(sphere(0.15), mVest, sh, [0, 0, 0], [1, 1, 0.9], null, 0.06);
      part(cyl(0.12, 0.1, 0.62), mShirt, sh, [0, -0.33, 0], null, null, 0.06);
      const el = new THREE.Group(); el.position.set(0, -0.64, 0); sh.add(el);
      part(sphere(0.105), mShirt, el);
      part(cyl(0.1, 0.08, 0.52), mShirt, el, [0, -0.27, 0], null, null, 0.07);
      part(sphere(0.095), mSkin, el, [0, -0.58, 0], [1, 1.2, 0.7], null, 0.08);
      return { sh, el, sd };
    }
    const arms = [arm(-1), arm(1)];

    // Head
    const head = new THREE.Group(); head.position.set(0, 1.3, 0); body.add(head);
    part(sphere(0.5, 32, 24), mSkin, head, [0, 0, 0], [1, 1.04, 0.95], null, 0.03);
    // Eyes: big anime eyes that blink by squashing the group
    const eyes = [];
    [-1, 1].forEach(sd => {
      const g = new THREE.Group(); g.position.set(sd * 0.18, -0.05, 0.415); g.rotation.y = sd * 0.36; head.add(g);
      part(sphere(0.1, 18, 14), flat(0x3a2016), g, [0, 0, 0], [0.8, 1.15, 0.3]);
      part(sphere(0.07, 16, 12), flat(0x9a5a34), g, [0, -0.03, 0.02], [0.8, 0.9, 0.3]);
      part(sphere(0.028, 8, 6), flat(0xffffff), g, [sd * -0.03, 0.045, 0.04]);
      part(sphere(0.013, 6, 4), flat(0xffffff), g, [sd * 0.03, -0.05, 0.04]);
      part(new THREE.BoxGeometry(0.2, 0.028, 0.03), flat(0x1a0c08), g, [sd * 0.01, 0.115, 0.01], null, [0, 0, sd * -0.12]);
      part(new THREE.BoxGeometry(0.035, 0.022, 0.03), flat(0x1a0c08), g, [sd * 0.105, 0.1, 0.0], null, [0, 0, sd * -0.6]);
      eyes.push(g);
      part(new THREE.BoxGeometry(0.15, 0.022, 0.02), flat(0x4a2414), head, [sd * 0.19, 0.12, 0.44], null, [0, sd * 0.36, sd * -0.1]);
      part(new THREE.CircleGeometry(0.07, 16), flat(0xff8a9a, { transparent: true, opacity: 0.45 }), head, [sd * 0.29, -0.16, 0.385], null, [0, sd * 0.6, 0]);
    });
    part(sphere(0.022, 8, 6), mat(0xeab39a), head, [0, -0.13, 0.475]);
    const smile = part(new THREE.TorusGeometry(0.055, 0.013, 6, 14, Math.PI), flat(0xa83a48), head, [0, -0.22, 0.455], null, [0, 0, Math.PI]);
    const grin = part(new THREE.SphereGeometry(0.06, 14, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), flat(0x8a2030), head, [0, -0.215, 0.45], [1.2, 0.8, 0.4]);
    const oMouth = part(sphere(0.045, 12, 10), flat(0x7a1a28), head, [0, -0.24, 0.455], [0.8, 1.1, 0.4]);
    grin.visible = oMouth.visible = false;

    // Hair: cap, back, bangs, face-framing locks, long back hair, red bow
    part(new THREE.SphereGeometry(0.545, 32, 20, 0, Math.PI * 2, 0, 1.28), mHair, head, [0, 0.03, -0.01], null, null, 0.03);
    part(new THREE.SphereGeometry(0.56, 32, 20, Math.PI, Math.PI, 0, 2.4), mHair, head, [0, 0.02, -0.02], null, null, 0.03);
    // Soft bangs: overlapping rounded locks across the forehead
    [-0.36, -0.24, -0.12, 0, 0.12, 0.24, 0.36].forEach((x, i) => {
      const y = 0.24 - Math.abs(x) * 0.25 + (i % 2) * 0.02, z = Math.sqrt(Math.max(0.03, 0.3 - x * x - y * y)) - 0.02;
      part(sphere(1, 16, 12), mHair, head, [x, y, z], [0.11, 0.2, 0.07], [-0.25, Math.atan2(x, z), x * 0.9], 0.18);
    });
    [-1, 1].forEach(sd => {
      part(cyl(0.12, 0.07, 1.05), mHair, head, [sd * 0.44, -0.42, 0.1], [1, 1, 0.7], [0.08, 0, sd * 0.1], 0.06);
      part(sphere(0.075), mHair, head, [sd * 0.49, -0.94, 0.14], [1, 1.2, 0.7]);
    });
    part(cyl(0.5, 0.66, 1.9), mHair, body, [0, 0.55, -0.3], [1, 1, 0.45], [-0.05, 0, 0], 0.03);
    const bow = new THREE.Group(); bow.position.set(0.34, 0.36, 0.28); bow.rotation.set(0.2, 0.5, -0.4); head.add(bow);
    part(sphere(0.045, 10, 8), mRed, bow, null, null, null, 0.2);
    [-1, 1].forEach(sd => part(new THREE.ConeGeometry(0.075, 0.16, 10), mRed, bow, [sd * 0.09, 0, 0], null, [0, 0, sd * Math.PI / 2], 0.15));

    // Poses
    const REST = { shX: -0.35, shZ: 0.1, elX: -1.2, shY: 0 };
    arms.forEach(a => { a.sh.rotation.set(REST.shX, 0, a.sd * REST.shZ); a.el.rotation.x = REST.elX; });

    let lookTarget = 0, look = 0, dealT = -1, dealAim = 0, moodUntil = 0, blinkAt = 1.5, blinkT = -1;
    const clock = new THREE.Clock();

    function resize() {
      const w = el.clientWidth || 1, h = el.clientHeight || 1;
      renderer.setSize(w, h, false); cam.aspect = w / h;
      // Keep her framed from the waist up whatever the box shape.
      const halfH = 1.0, d = halfH / Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
      cam.position.set(0, 0.95, d); cam.lookAt(0, 0.95, 0); cam.updateProjectionMatrix();
    }
    if (window.ResizeObserver) new ResizeObserver(resize).observe(el); else addEventListener('resize', resize);
    resize();

    const ease = t => t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
    function frame() {
      requestAnimationFrame(frame);
      if (document.hidden) return;
      const dt = Math.min(clock.getDelta(), 0.05), t = clock.elapsedTime;
      // Breathing and sway
      body.scale.y = 1 + Math.sin(t * 1.6) * 0.008;
      root.rotation.z = Math.sin(t * 0.7) * 0.015;
      look += (lookTarget - look) * Math.min(1, dt * 4);
      head.rotation.y = look * 0.8; head.rotation.z = Math.sin(t * 0.9) * 0.03 - look * 0.08;
      head.rotation.x = Math.sin(t * 1.1) * 0.02;
      body.rotation.y = look * 0.25;
      // Blink
      if (t > blinkAt && blinkT < 0) { blinkT = 0; blinkAt = t + 2.5 + Math.random() * 3; }
      if (blinkT >= 0) { blinkT += dt; const k = blinkT < 0.07 ? 1 - blinkT / 0.07 : Math.min(1, (blinkT - 0.07) / 0.08); eyes.forEach(e => e.scale.y = Math.max(0.08, k)); if (blinkT > 0.15) { blinkT = -1; eyes.forEach(e => e.scale.y = 1); } }
      // Deal: right arm reaches out toward the target and flicks back
      const R = arms[1], L = arms[0];
      if (dealT >= 0) {
        dealT += dt / 0.55; const k = dealT < 0.5 ? ease(dealT * 2) : ease((1 - dealT) * 2);
        R.sh.rotation.x = REST.shX - 0.9 * k; R.sh.rotation.y = dealAim * k; R.sh.rotation.z = REST.shZ + 0.25 * k; R.el.rotation.x = REST.elX + 0.75 * k;
        if (dealT >= 1) { dealT = -1; R.sh.rotation.set(REST.shX, 0, REST.shZ); R.el.rotation.x = REST.elX; }
      } else R.el.rotation.x = REST.elX + Math.sin(t * 1.3) * 0.03;
      L.el.rotation.x = REST.elX + Math.sin(t * 1.3 + 1) * 0.03;
      if (moodUntil && t > moodUntil) { moodUntil = 0; setMouth('smile'); }
      renderer.render(scene, cam);
    }
    function setMouth(m) { smile.visible = m === 'smile'; grin.visible = m === 'happy'; oMouth.visible = m === 'surprised'; }
    const angle = x => Math.max(-0.7, Math.min(0.7, ((x - 50) / 50) * 0.7));
    requestAnimationFrame(frame);
    return {
      look(x) { lookTarget = angle(x == null ? 50 : x); },
      deal(x) { dealAim = angle(x == null ? 50 : x) * 1.2; lookTarget = angle(x == null ? 50 : x); dealT = 0; },
      mood(m) { setMouth(m); moodUntil = clock.elapsedTime + 2.8; },
    };
  }
  window.Dealer3D = { mount };
})();
