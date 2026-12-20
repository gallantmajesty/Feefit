import * as THREE from 'three';

/**
 * Instant, studio-grade Three.js 3D vintage circular rubber stamp animation.
 * Textures, logo die, and WebGL mesh are cached & pre-warmed so clicking
 * "Find Centres" fires the slam on the very next frame with zero cold-start lag.
 */
(function () {
  var running = false;
  var cached = null; // { wood, brassTex, dieTex, capTex }
  var prewarmDone = false;

  function createWoodTextures() {
    var size = 256;
    var colorCanvas = document.createElement('canvas');
    var bumpCanvas = document.createElement('canvas');
    colorCanvas.width = bumpCanvas.width = size;
    colorCanvas.height = bumpCanvas.height = size;
    var cctx = colorCanvas.getContext('2d');
    var bctx = bumpCanvas.getContext('2d');

    cctx.fillStyle = '#5a3319';
    cctx.fillRect(0, 0, size, size);
    bctx.fillStyle = '#808080';
    bctx.fillRect(0, 0, size, size);

    for (var y = 0; y < size; y++) {
      var wave = Math.sin(y * 0.08) * 10 + Math.sin(y * 0.22) * 3;
      for (var i = 0; i < 6; i++) {
        var x = ((i * 44) + wave + Math.sin((y + i * 29) * 0.04) * 8) % size;
        if (x < 0) x += size;
        var dark = (i % 2 === 0);
        cctx.fillStyle = dark ? 'rgba(32, 16, 7, 0.22)' : 'rgba(130, 82, 42, 0.16)';
        cctx.fillRect(x, y, 6 + (i % 3) * 3, 1.5);
        bctx.fillStyle = dark ? 'rgba(55, 55, 55, 0.28)' : 'rgba(195, 195, 195, 0.2)';
        bctx.fillRect(x, y, 5 + (i % 3) * 2, 1.5);
      }
    }
    for (var p = 0; p < 500; p++) {
      var px = Math.random() * size;
      var py = Math.random() * size;
      cctx.fillStyle = 'rgba(24, 11, 4, 0.15)';
      cctx.fillRect(px, py, 1, 5 + Math.random() * 10);
      bctx.fillStyle = 'rgba(30, 30, 30, 0.24)';
      bctx.fillRect(px, py, 1, 5 + Math.random() * 10);
    }

    var map = new THREE.CanvasTexture(colorCanvas);
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.colorSpace = THREE.SRGBColorSpace;
    var bumpMap = new THREE.CanvasTexture(bumpCanvas);
    bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
    return { map: map, bumpMap: bumpMap };
  }

  function createBrushedBrassTexture() {
    var size = 128;
    var c = document.createElement('canvas');
    c.width = c.height = size;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#c9a350';
    ctx.fillRect(0, 0, size, size);
    for (var y = 0; y < size; y++) {
      var alpha = 0.04 + Math.random() * 0.09;
      ctx.fillStyle = Math.random() > 0.5 ? 'rgba(255,238,190,' + alpha + ')' : 'rgba(110,78,24,' + alpha + ')';
      ctx.fillRect(0, y, size, 1);
    }
    var tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  function createCapStickerTexture() {
    var size = 256;
    var c = document.createElement('canvas');
    c.width = c.height = size;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#efe2c6';
    ctx.fillRect(0, 0, size, size);
    var tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;

    var im = new Image();
    im.onload = function () {
      ctx.fillStyle = '#efe2c6';
      ctx.fillRect(0, 0, size, size);
      ctx.drawImage(im, 18, 18, size - 36, size - 36);
      tex.needsUpdate = true;
    };
    im.src = 'stamp-logo.webp?v=2';
    return tex;
  }

  function getAssets() {
    if (cached) return cached;
    var dieTex = new THREE.TextureLoader().load('stamp-logo.webp?v=2');
    dieTex.colorSpace = THREE.SRGBColorSpace;
    cached = {
      wood: createWoodTextures(),
      brassTex: createBrushedBrassTexture(),
      dieTex: dieTex,
      capTex: createCapStickerTexture()
    };
    return cached;
  }

  function buildStampMesh(assets) {
    var group = new THREE.Group();

    var walnutMat = new THREE.MeshStandardMaterial({
      map: assets.wood.map,
      bumpMap: assets.wood.bumpMap,
      bumpScale: 0.025,
      color: 0xffffff,
      roughness: 0.42,
      metalness: 0.04
    });
    var darkWalnutMat = new THREE.MeshStandardMaterial({
      map: assets.wood.map,
      bumpMap: assets.wood.bumpMap,
      bumpScale: 0.022,
      color: 0xa87c5a,
      roughness: 0.48,
      metalness: 0.04
    });
    var brassMat = new THREE.MeshStandardMaterial({
      map: assets.brassTex,
      roughness: 0.24,
      metalness: 0.88
    });
    var foamMat = new THREE.MeshStandardMaterial({ color: 0x2a2724, roughness: 0.94 });
    var rubberMat = new THREE.MeshStandardMaterial({ color: 0x161412, roughness: 0.86, metalness: 0.02 });
    var dieFaceMat = new THREE.MeshStandardMaterial({ map: assets.dieTex, roughness: 0.9, transparent: true });

    var dieGeo = new THREE.CylinderGeometry(0.95, 0.98, 0.09, 48);
    var die = new THREE.Mesh(dieGeo, [rubberMat, rubberMat, dieFaceMat]);
    die.position.y = 0.045;
    group.add(die);

    var foamGeo = new THREE.CylinderGeometry(0.99, 0.97, 0.07, 48);
    var foam = new THREE.Mesh(foamGeo, foamMat);
    foam.position.y = 0.125;
    group.add(foam);

    var basePts = [
      new THREE.Vector2(0.0, 0.16),
      new THREE.Vector2(1.04, 0.16),
      new THREE.Vector2(1.07, 0.22),
      new THREE.Vector2(1.05, 0.34),
      new THREE.Vector2(0.98, 0.44),
      new THREE.Vector2(0.88, 0.50),
      new THREE.Vector2(0.84, 0.55),
      new THREE.Vector2(0.56, 0.68),
      new THREE.Vector2(0.45, 0.78),
      new THREE.Vector2(0.0, 0.78)
    ];
    group.add(new THREE.Mesh(new THREE.LatheGeometry(basePts, 48), darkWalnutMat));

    var baseRing = new THREE.Mesh(new THREE.TorusGeometry(0.98, 0.022, 12, 48), brassMat);
    baseRing.rotation.x = Math.PI / 2;
    baseRing.position.y = 0.43;
    group.add(baseRing);

    var collarPts = [
      new THREE.Vector2(0.44, 0.76),
      new THREE.Vector2(0.47, 0.79),
      new THREE.Vector2(0.45, 0.86),
      new THREE.Vector2(0.46, 0.90),
      new THREE.Vector2(0.41, 0.96),
      new THREE.Vector2(0.36, 0.96)
    ];
    group.add(new THREE.Mesh(new THREE.LatheGeometry(collarPts, 40), brassMat));

    var handlePts = [
      new THREE.Vector2(0.0, 0.94),
      new THREE.Vector2(0.35, 0.94),
      new THREE.Vector2(0.31, 1.06),
      new THREE.Vector2(0.34, 1.12),
      new THREE.Vector2(0.28, 1.18),
      new THREE.Vector2(0.23, 1.38),
      new THREE.Vector2(0.22, 1.56),
      new THREE.Vector2(0.27, 1.72),
      new THREE.Vector2(0.24, 1.78),
      new THREE.Vector2(0.38, 1.94),
      new THREE.Vector2(0.54, 2.16),
      new THREE.Vector2(0.60, 2.38),
      new THREE.Vector2(0.56, 2.58),
      new THREE.Vector2(0.44, 2.74),
      new THREE.Vector2(0.34, 2.80),
      new THREE.Vector2(0.0, 2.80)
    ];
    group.add(new THREE.Mesh(new THREE.LatheGeometry(handlePts, 48), walnutMat));

    var bezel = new THREE.Mesh(new THREE.TorusGeometry(0.30, 0.028, 14, 40), brassMat);
    bezel.rotation.x = Math.PI / 2;
    bezel.position.y = 2.805;
    group.add(bezel);

    var stickerMat = new THREE.MeshStandardMaterial({ map: assets.capTex, roughness: 0.55, metalness: 0.05 });
    var sticker = new THREE.Mesh(new THREE.CircleGeometry(0.29, 40), stickerMat);
    sticker.rotation.x = -Math.PI / 2;
    sticker.position.y = 2.812;
    group.add(sticker);

    return group;
  }

  function createDustBurst() {
    var count = 18;
    var positions = new Float32Array(count * 3);
    var vels = [];
    for (var i = 0; i < count; i++) {
      var angle = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.25;
      var radius = 0.88 + Math.random() * 0.14;
      positions[i * 3] = Math.cos(angle) * radius;
      positions[i * 3 + 1] = 0.04;
      positions[i * 3 + 2] = Math.sin(angle) * radius;
      var spd = 0.9 + Math.random() * 0.9;
      vels.push({ vx: Math.cos(angle) * spd, vy: 0.35 + Math.random() * 0.45, vz: Math.sin(angle) * spd });
    }
    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    var mat = new THREE.PointsMaterial({ color: 0x1a1510, size: 0.09, transparent: true, opacity: 0, depthWrite: false });
    var pts = new THREE.Points(geo, mat);
    return {
      points: pts,
      update: function (p) {
        mat.opacity = p <= 0 || p >= 1 ? 0 : 0.45 * (1 - p);
        var arr = geo.attributes.position.array;
        for (var i = 0; i < count; i++) {
          var v = vels[i];
          var ang = (i / count) * Math.PI * 2;
          arr[i * 3] = Math.cos(ang) * 0.92 + v.vx * p * 0.78;
          arr[i * 3 + 1] = 0.04 + v.vy * p * (1 - p * 0.65);
          arr[i * 3 + 2] = Math.sin(ang) * 0.92 + v.vz * p * 0.78;
        }
        geo.attributes.position.needsUpdate = true;
      }
    };
  }

  /* ---------- persistent reusable stage (zero lag on click!) ---------- */
  var stage = null;
  function getStage() {
    if (stage) return stage;
    var canvas = document.createElement('canvas');
    canvas.className = 'pf-stamp-canvas';
    canvas.setAttribute('aria-hidden', 'true');

    var renderer = new THREE.WebGLRenderer({ canvas: canvas, alpha: true, antialias: true });
    var cw = 360, ch = 360;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(cw, ch, false);
    renderer.setClearColor(0x000000, 0);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;

    var scene = new THREE.Scene();
    var camera = new THREE.PerspectiveCamera(34, cw / ch, 0.1, 40);
    camera.position.set(1.75, 4.75, 5.15);
    camera.lookAt(0, 1.05, 0);

    scene.add(new THREE.HemisphereLight(0xfff5e4, 0x5c442c, 0.85));
    var keyLight = new THREE.DirectionalLight(0xfffaf0, 2.0);
    keyLight.position.set(4.2, 7.0, 4.2);
    scene.add(keyLight);
    var fillLight = new THREE.DirectionalLight(0xdde8ff, 0.55);
    fillLight.position.set(-4.0, 3.0, 2.8);
    scene.add(fillLight);
    var rimLight = new THREE.DirectionalLight(0xffd08a, 1.05);
    rimLight.position.set(-2.5, 4.2, -3.5);
    scene.add(rimLight);

    var shadowMat = new THREE.MeshBasicMaterial({ color: 0x160f08, transparent: true, opacity: 0, depthWrite: false });
    var shadowDisc = new THREE.Mesh(new THREE.CircleGeometry(1.18, 48), shadowMat);
    shadowDisc.rotation.x = -Math.PI / 2;
    shadowDisc.position.y = 0.01;
    scene.add(shadowDisc);

    var ringMat = new THREE.MeshBasicMaterial({ color: 0x16120e, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });
    var puffRing = new THREE.Mesh(new THREE.RingGeometry(0.9, 1.02, 48), ringMat);
    puffRing.rotation.x = -Math.PI / 2;
    puffRing.position.y = 0.02;
    scene.add(puffRing);

    var dust = createDustBurst();
    scene.add(dust.points);

    var stamp = buildStampMesh(getAssets());
    scene.add(stamp);

    // Pre-compile shaders now so the very first click never stutters
    renderer.render(scene, camera);

    stage = {
      canvas: canvas,
      renderer: renderer,
      scene: scene,
      camera: camera,
      stamp: stamp,
      shadowDisc: shadowDisc,
      shadowMat: shadowMat,
      puffRing: puffRing,
      ringMat: ringMat,
      dust: dust
    };
    return stage;
  }

  function prewarm() {
    if (prewarmDone) return;
    prewarmDone = true;
    try { getStage(); } catch (e) { /* WebGL unavailable */ }
  }

  // Quietly warm up after page load so first click is instantaneous
  if (typeof window !== 'undefined') {
    if ('requestIdleCallback' in window) window.requestIdleCallback(prewarm, { timeout: 1200 });
    else setTimeout(prewarm, 400);
  }

  function playInkStamp(opts) {
    opts = opts || {};
    var sheet = opts.sheet || document.getElementById('pf-form');
    var imprint = opts.imprint || document.getElementById('pf-logo-stamp');
    var onDone = typeof opts.onDone === 'function' ? opts.onDone : function () {};

    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce || !sheet) {
      if (imprint) { imprint.hidden = false; imprint.classList.add('is-stamped'); }
      onDone();
      return;
    }

    if (running) return;
    running = true;

    var s;
    try { s = getStage(); } catch (e) {
      if (imprint) { imprint.hidden = false; imprint.classList.add('is-stamped'); }
      running = false;
      onDone();
      return;
    }

    s.canvas.style.opacity = '1';
    if (s.canvas.parentNode !== sheet) sheet.appendChild(s.canvas);

    var startTime = performance.now();
    var imprinted = false;
    // Fast, punchy timing: hits the paper at ~210ms, finishes at ~780ms!
    var duration = 780;

    function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
    function easeInCubic(t) { return t * t * t; }
    function easeInOutQuad(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }

    function frame(now) {
      var t = Math.min((now - startTime) / duration, 1);

      if (t < 0.16) {
        var p = easeOutCubic(t / 0.16);
        s.stamp.position.set(1.0 * (1 - p), 2.8 - 1.3 * p, -0.35 * (1 - p));
        s.stamp.rotation.set(-0.2 + 0.12 * p, 0.35 * (1 - p), 0.24 * (1 - p));
        s.stamp.scale.set(1, 1, 1);
        s.shadowMat.opacity = 0.08 + 0.14 * p;
        var sc = 1.42 - 0.32 * p;
        s.shadowDisc.scale.set(sc, sc, 1);
        s.dust.update(0);
      } else if (t < 0.27) {
        var p2 = easeInCubic((t - 0.16) / 0.11);
        s.stamp.position.set(0, 1.5 * (1 - p2), 0);
        s.stamp.rotation.set(-0.08 * (1 - p2), 0, 0);
        s.stamp.scale.set(1, 1, 1);
        s.shadowMat.opacity = 0.22 + 0.2 * p2;
        var sc2 = 1.1 - 0.12 * p2;
        s.shadowDisc.scale.set(sc2, sc2, 1);
        s.dust.update(0);
      } else if (t < 0.45) {
        if (!imprinted) {
          imprinted = true;
          if (imprint) {
            imprint.hidden = false;
            imprint.classList.remove('is-stamped');
            void imprint.offsetWidth;
            imprint.classList.add('is-stamped');
          }
          sheet.classList.remove('is-stamp-thump');
          void sheet.offsetWidth;
          sheet.classList.add('is-stamp-thump');
        }
        var p3 = (t - 0.27) / 0.18;
        var squash = Math.sin(p3 * Math.PI);
        s.stamp.position.set(0, 0, 0);
        s.stamp.rotation.set(0.015 * squash, 0, -0.025 * squash);
        s.stamp.scale.set(1 + 0.04 * squash, 1 - 0.06 * squash, 1 + 0.04 * squash);
        s.shadowMat.opacity = 0.4;
        s.shadowDisc.scale.set(0.98, 0.98, 1);
        s.ringMat.opacity = 0.32 * (1 - p3);
        var rs = 0.95 + 0.8 * easeOutCubic(p3);
        s.puffRing.scale.set(rs, rs, 1);
        s.dust.update(p3);
      } else {
        var p4 = easeInOutQuad((t - 0.45) / 0.55);
        s.stamp.position.set(0.95 * p4, 3.6 * p4, 0.4 * p4);
        s.stamp.rotation.set(-0.26 * p4, -0.2 * p4, -0.32 * p4);
        s.stamp.scale.set(1, 1, 1);
        s.shadowMat.opacity = Math.max(0, 0.36 * (1 - p4 * 1.45));
        var sc4 = 0.98 + 0.56 * p4;
        s.shadowDisc.scale.set(sc4, sc4, 1);
        s.ringMat.opacity = 0;
        s.dust.update(1);
        s.canvas.style.opacity = String(Math.max(0, 1 - Math.max(0, (p4 - 0.45) / 0.55)));
      }

      s.renderer.render(s.scene, s.camera);

      if (t < 1) {
        requestAnimationFrame(frame);
      } else {
        if (s.canvas.parentNode) s.canvas.parentNode.removeChild(s.canvas);
        running = false;
        onDone();
      }
    }

    requestAnimationFrame(frame);
  }

  window.FeeFitStamp3D = { play: playInkStamp, prewarm: prewarm };
})();
