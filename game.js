/* Drift — a tiny neon tilt game. No dependencies. */
(() => {
  'use strict';

  // ---------------------------------------------------------------- helpers
  const $ = (id) => document.getElementById(id);
  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const lerp = (a, b, t) => a + (b - a) * t;
  const TAU = Math.PI * 2;

  const store = {
    get(k, d) { try { const v = localStorage.getItem('drift.' + k); return v === null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem('drift.' + k, v); } catch { /* private mode */ } },
  };

  const canvas = $('game');
  const ctx = canvas.getContext('2d', { alpha: false });

  const ui = {
    hud: $('hud'), score: $('score'), gems: $('gemCount'), combo: $('combo'), shieldPip: $('shieldPip'),
    pauseBtn: $('pauseBtn'), menu: $('menu'), pause: $('pause'), over: $('over'),
    countdown: $('countdown'), countNum: $('countNum'), flash: $('flash'),
    menuBest: $('menuBest'), playBtn: $('playBtn'), muteBtn: $('muteBtn'),
    controlHint: $('controlHint'), installHint: $('installHint'),
    resumeBtn: $('resumeBtn'), recalBtn: $('recalBtn'), quitBtn: $('quitBtn'),
    againBtn: $('againBtn'), homeBtn: $('homeBtn'),
    finalScore: $('finalScore'), finalBest: $('finalBest'), finalGems: $('finalGems'),
    finalTime: $('finalTime'), newBest: $('newBest'),
  };

  // ---------------------------------------------------------------- canvas size
  let W = 0, H = 0, DPR = 1, U = 1; // U = layout unit (~1 on a typical phone)

  function resize() {
    DPR = Math.min(window.devicePixelRatio || 1, 2.5);
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    canvas.style.width = W + 'px';
    canvas.style.height = H + 'px';
    U = clamp(Math.min(W, H * 0.62) / 390, 0.7, 1.8);
    player.r = 12 * U;
    buildSprites();
    initStars();
    keepPlayerInside();
  }

  // ---------------------------------------------------------------- sprites (pre-rendered glows = fast on phones)
  const sprites = {};
  function glowSprite(radius, stops) {
    const s = Math.ceil(radius * 2 * DPR);
    const c = document.createElement('canvas');
    c.width = c.height = s;
    const g = c.getContext('2d');
    const grd = g.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
    stops.forEach(([o, col]) => grd.addColorStop(o, col));
    g.fillStyle = grd;
    g.fillRect(0, 0, s, s);
    return c;
  }
  function buildSprites() {
    sprites.orbGlow = glowSprite(player.r * 4.2, [[0, 'rgba(125,249,255,0.55)'], [0.35, 'rgba(125,249,255,0.18)'], [1, 'rgba(125,249,255,0)']]);
    sprites.gemGlow = glowSprite(26 * U, [[0, 'rgba(255,213,74,0.6)'], [0.4, 'rgba(255,213,74,0.15)'], [1, 'rgba(255,213,74,0)']]);
    sprites.shieldGlow = glowSprite(30 * U, [[0, 'rgba(77,210,255,0.55)'], [0.45, 'rgba(77,210,255,0.15)'], [1, 'rgba(77,210,255,0)']]);
  }
  function drawSprite(img, x, y, size, alpha = 1) {
    ctx.globalAlpha = alpha;
    ctx.drawImage(img, x - size / 2, y - size / 2, size, size);
    ctx.globalAlpha = 1;
  }

  // ---------------------------------------------------------------- sound (tiny WebAudio synth)
  let muted = store.get('muted', '0') === '1';
  const sfx = {
    ac: null,
    unlock() {
      if (!this.ac) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) this.ac = new AC();
      }
      if (this.ac && this.ac.state === 'suspended') this.ac.resume();
    },
    tone(freq, dur, type = 'sine', vol = 0.12, slideTo = 0, delay = 0) {
      if (muted || !this.ac) return;
      const t = this.ac.currentTime + delay;
      const o = this.ac.createOscillator();
      const g = this.ac.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, t);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(this.ac.destination);
      o.start(t);
      o.stop(t + dur + 0.05);
    },
    gem(combo) {
      const f = 620 * Math.pow(2, (Math.min(combo, 8) - 1) / 12 * 2);
      this.tone(f, 0.12, 'triangle', 0.11);
      this.tone(f * 1.5, 0.16, 'triangle', 0.08, 0, 0.06);
    },
    near() { this.tone(1400, 0.07, 'sine', 0.04); },
    shield() { this.tone(330, 0.3, 'sine', 0.12, 990); },
    shieldBreak() { this.tone(900, 0.35, 'square', 0.06, 120); },
    hit() { this.tone(220, 0.6, 'sawtooth', 0.16, 30); this.tone(90, 0.5, 'sine', 0.2, 40); },
    tick() { this.tone(520, 0.09, 'square', 0.05); },
    go() { this.tone(1040, 0.22, 'square', 0.06); },
  };
  const buzz = (p) => { try { navigator.vibrate && navigator.vibrate(p); } catch { /* not supported (iOS) */ } };

  // ---------------------------------------------------------------- input
  const input = {
    tilt: false,          // received real orientation events
    listening: false,
    raw: { x: 0, y: 0 },
    base: { x: 0, y: 0 },
    keys: {},
    drag: null,           // { px, py, ox, oy } relative-drag for touch / mouse
  };

  function onOrientation(e) {
    if (e.gamma == null || e.beta == null) return;
    const a = (screen.orientation && typeof screen.orientation.angle === 'number')
      ? screen.orientation.angle : (window.orientation || 0);
    let x, y;
    switch ((a + 360) % 360) {
      case 90: x = e.beta; y = -e.gamma; break;
      case 270: x = -e.beta; y = e.gamma; break;
      case 180: x = -e.gamma; y = -e.beta; break;
      default: x = e.gamma; y = e.beta;
    }
    input.raw.x = x;
    input.raw.y = y;
    input.tilt = true;
  }

  async function enableMotion() {
    if (input.listening) return true;
    const DOE = window.DeviceOrientationEvent;
    if (!DOE) return false;
    if (typeof DOE.requestPermission === 'function') { // iOS 13+
      try {
        if ((await DOE.requestPermission()) !== 'granted') return false;
      } catch { return false; }
    }
    window.addEventListener('deviceorientation', onOrientation);
    input.listening = true;
    return true;
  }

  function calibrate() {
    input.base.x = input.raw.x;
    input.base.y = input.raw.y;
  }

  window.addEventListener('keydown', (e) => {
    input.keys[e.key] = true;
    if ((e.key === 'Escape' || e.key === 'p') && state === 'playing') pauseGame();
    else if ((e.key === ' ' || e.key === 'Enter') && (state === 'menu' || state === 'over')) { e.preventDefault(); startGame(); }
  });
  window.addEventListener('keyup', (e) => { input.keys[e.key] = false; });

  canvas.addEventListener('pointerdown', (e) => {
    if (state !== 'playing') return;
    input.drag = { px: e.clientX, py: e.clientY, ox: player.x, oy: player.y };
  });
  window.addEventListener('pointermove', (e) => {
    if (!input.drag) return;
    input.drag.tx = input.drag.ox + (e.clientX - input.drag.px) * 1.5;
    input.drag.ty = input.drag.oy + (e.clientY - input.drag.py) * 1.5;
  });
  const endDrag = () => { input.drag = null; };
  window.addEventListener('pointerup', endDrag);
  window.addEventListener('pointercancel', endDrag);

  // ---------------------------------------------------------------- world
  let state = 'menu'; // menu | countdown | playing | paused | dying | over
  const g = {};
  const player = { x: 0, y: 0, vx: 0, vy: 0, r: 12, trail: [] };
  let obstacles = [], gems = [], powerups = [], particles = [], floaters = [], stars = [];

  function initStars() {
    const n = Math.round(clamp(W * H / 5000, 50, 160));
    stars = Array.from({ length: n }, () => ({
      x: Math.random() * W, y: Math.random() * H,
      z: rand(0.08, 0.45), s: rand(0.6, 1.8) * U, tw: rand(0, TAU),
    }));
  }

  function resetWorld() {
    Object.assign(g, {
      t: 0, score: 0, dist: 0, gemCount: 0, gemPoints: 0,
      combo: 0, comboT: 0, speed: 0, d: 0,
      spawnAcc: 1e9, nextSpacing: 0, shake: 0,
      shield: false, invuln: 0, timeScale: 1, dyingT: 0, gridOff: 0,
    });
    obstacles = []; gems = []; powerups = []; particles = []; floaters = [];
    player.x = W / 2; player.y = H * 0.72; player.vx = player.vy = 0; player.trail = [];
    lastHud = {};
  }

  function keepPlayerInside() {
    if (!W) return;
    player.x = clamp(player.x || W / 2, player.r, W - player.r);
    player.y = clamp(player.y || H * 0.72, topLimit(), H - player.r - 8);
  }
  const topLimit = () => 90 * U;

  // ---------------------------------------------------------------- spawning
  const SPAWN_Y = () => -40 * U;

  function spawnPattern() {
    const d = g.d;
    const roll = Math.random();
    let gemSlot = null; // where a gem trail fits safely

    if (roll < 0.34) {
      // gate with a gap (gap may slide later on)
      const gapW = lerp(150, 84, d) * U;
      const margin = 20 * U;
      const gapX = rand(margin, W - margin - gapW);
      const amp = d > 0.35 && Math.random() < 0.6 ? rand(20, 70) * U * d : 0;
      obstacles.push({
        type: 'gate', y: SPAWN_Y(), h: 16 * U, gapX, gapW, amp,
        ph: rand(0, TAU), freq: rand(1.2, 2.2), grp: { near: false, done: false },
      });
      gemSlot = { x: gapX + gapW / 2, y: SPAWN_Y() + 8 * U, mode: 'gap' };
    } else if (roll < 0.52 && g.t > 12) {
      // spinning bar
      const len = Math.min(rand(110, 170) * U, W * 0.55);
      obstacles.push({
        type: 'spin', x: rand(W * 0.3, W * 0.7), y: SPAWN_Y(), len, th: 12 * U,
        ang: rand(0, Math.PI), av: rand(1.1, 1.6 + d) * (Math.random() < 0.5 ? -1 : 1),
        grp: { near: false, done: false },
      });
    } else {
      // 1–3 blocks
      const count = Math.random() < 0.3 + d * 0.4 ? (Math.random() < d * 0.6 ? 3 : 2) : 1;
      const lane = W / count;
      for (let i = 0; i < count; i++) {
        const w = Math.min(rand(46, 110) * U, lane - 3 * player.r * 1.2);
        if (w < 24 * U) continue;
        const x = i * lane + rand(0, lane - w);
        const moving = d > 0.25 && Math.random() < 0.25 + d * 0.4;
        obstacles.push({
          type: 'block', x, y: SPAWN_Y() - rand(0, 30) * U, w, h: rand(18, 26) * U,
          vx: moving ? rand(30, 70) * U * (Math.random() < 0.5 ? -1 : 1) : 0,
          grp: { near: false, done: false },
        });
      }
    }

    // gems: either inside the gate gap, or a trail between patterns
    if (gemSlot && Math.random() < 0.7) {
      gems.push(makeGem(gemSlot.x, gemSlot.y));
    } else if (Math.random() < 0.6) {
      const midY = SPAWN_Y() + g.nextSpacing * 0.5;
      const x0 = rand(30 * U, W - 30 * U);
      const n = 2 + Math.floor(Math.random() * 3);
      const dx = rand(-22, 22) * U;
      for (let i = 0; i < n; i++) {
        gems.push(makeGem(clamp(x0 + dx * i, 20 * U, W - 20 * U), midY - i * 26 * U));
      }
    }

    // rare shield
    if (!g.shield && powerups.length === 0 && g.t > 8 && Math.random() < 0.06) {
      powerups.push({ x: rand(40 * U, W - 40 * U), y: SPAWN_Y() - g.nextSpacing * 0.5, t: 0 });
    }
  }

  const makeGem = (x, y) => ({ x, y, rot: rand(0, TAU), t: rand(0, TAU) });

  // ---------------------------------------------------------------- collisions
  function circleRect(cx, cy, r, x, y, w, h) {
    const nx = clamp(cx, x, x + w), ny = clamp(cy, y, y + h);
    const dx = cx - nx, dy = cy - ny;
    return Math.sqrt(dx * dx + dy * dy) - r;
  }
  function circleSeg(cx, cy, r, x1, y1, x2, y2) {
    const vx = x2 - x1, vy = y2 - y1;
    const t = clamp(((cx - x1) * vx + (cy - y1) * vy) / (vx * vx + vy * vy), 0, 1);
    const dx = cx - (x1 + vx * t), dy = cy - (y1 + vy * t);
    return Math.sqrt(dx * dx + dy * dy) - r;
  }
  function gateX(o) { return o.gapX + Math.sin(o.ph) * o.amp; }

  // distance from player edge to obstacle surface (negative = overlapping)
  function obstacleDist(o) {
    const { x: px, y: py, r } = player;
    if (o.type === 'block') return circleRect(px, py, r, o.x, o.y, o.w, o.h);
    if (o.type === 'gate') {
      const gx = clamp(gateX(o), 0, W - o.gapW);
      return Math.min(
        circleRect(px, py, r, -50, o.y, gx + 50, o.h),
        circleRect(px, py, r, gx + o.gapW, o.y, W - gx - o.gapW + 50, o.h),
      );
    }
    const c = Math.cos(o.ang) * o.len / 2, s = Math.sin(o.ang) * o.len / 2;
    return circleSeg(px, py, r, o.x - c, o.y - s, o.x + c, o.y + s) - o.th / 2;
  }
  const obstacleBottom = (o) => (o.type === 'spin' ? o.y + o.len / 2 : o.y + o.h);

  // ---------------------------------------------------------------- effects
  function burst(x, y, color, n, speed, life = 0.7, size = 3) {
    for (let i = 0; i < n; i++) {
      const a = rand(0, TAU), v = rand(0.25, 1) * speed * U;
      particles.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life, max: life, color, s: rand(0.6, 1.3) * size * U });
    }
  }
  function floater(x, y, text, color) {
    floaters.push({ x, y, text, color, t: 0 });
  }
  function flash() {
    ui.flash.classList.add('on');
    requestAnimationFrame(() => requestAnimationFrame(() => ui.flash.classList.remove('on')));
  }

  // ---------------------------------------------------------------- update
  function controlAccel() {
    let ax = 0, ay = 0;
    if (input.tilt && !input.drag) {
      const sens = 20; // degrees of tilt for full thrust
      let x = (input.raw.x - input.base.x) / sens;
      let y = (input.raw.y - input.base.y) / sens;
      const dz = 0.06;
      x = Math.abs(x) < dz ? 0 : x - Math.sign(x) * dz;
      y = Math.abs(y) < dz ? 0 : y - Math.sign(y) * dz;
      ax = clamp(x, -1.3, 1.3);
      ay = clamp(y, -1.3, 1.3);
    }
    const k = input.keys;
    if (k.ArrowLeft || k.a || k.A) ax -= 1;
    if (k.ArrowRight || k.d || k.D) ax += 1;
    if (k.ArrowUp || k.w || k.W) ay -= 1;
    if (k.ArrowDown || k.s || k.S) ay += 1;
    return [clamp(ax, -1.3, 1.3), clamp(ay, -1.3, 1.3)];
  }

  function updatePlayer(dt) {
    const p = player;
    if (input.drag && input.drag.tx !== undefined) {
      // follow finger (relative drag), smoothed
      const maxV = 1100 * U;
      p.vx = clamp((input.drag.tx - p.x) * 14, -maxV, maxV);
      p.vy = clamp((input.drag.ty - p.y) * 14, -maxV, maxV);
    } else {
      const [ax, ay] = controlAccel();
      const ACC = 1900 * U, DAMP = 3.1;
      p.vx += ax * ACC * dt;
      p.vy += ay * ACC * dt;
      const f = Math.exp(-DAMP * dt);
      p.vx *= f; p.vy *= f;
    }
    p.x += p.vx * dt;
    p.y += p.vy * dt;

    const minY = topLimit(), maxY = H - p.r - 8;
    if (p.x < p.r) { p.x = p.r; p.vx = Math.abs(p.vx) * 0.35; }
    if (p.x > W - p.r) { p.x = W - p.r; p.vx = -Math.abs(p.vx) * 0.35; }
    if (p.y < minY) { p.y = minY; p.vy = Math.abs(p.vy) * 0.35; }
    if (p.y > maxY) { p.y = maxY; p.vy = -Math.abs(p.vy) * 0.35; }

    p.trail.unshift({ x: p.x, y: p.y });
    if (p.trail.length > 16) p.trail.pop();
  }

  function updateWorld(dt) {
    g.t += dt;
    g.d = clamp(g.t / 100, 0, 1);
    g.speed = H * lerp(0.27, 0.62, g.d) * (H > 0 ? 1 : 0);
    const move = g.speed * dt;
    g.dist += move;
    g.gridOff = (g.gridOff + move) % (48 * U);
    if (state === 'playing') g.score = Math.floor(g.dist / (28 * U)) + g.gemPoints;

    // spawn
    if (g.nextSpacing === 0) g.nextSpacing = H * 0.35;
    g.spawnAcc += move;
    if (g.spawnAcc >= g.nextSpacing) {
      g.spawnAcc = 0;
      g.nextSpacing = H * lerp(0.42, 0.25, g.d) * rand(0.9, 1.15);
      spawnPattern();
    }

    // obstacles
    for (const o of obstacles) {
      o.y += move;
      if (o.type === 'block' && o.vx) {
        o.x += o.vx * dt;
        if (o.x < 0) { o.x = 0; o.vx *= -1; }
        if (o.x + o.w > W) { o.x = W - o.w; o.vx *= -1; }
      } else if (o.type === 'gate') {
        o.ph += o.freq * dt;
      } else if (o.type === 'spin') {
        o.ang += o.av * dt;
      }
    }
    obstacles = obstacles.filter((o) => o.y < H + 200 * U);

    // gems
    for (const gm of gems) { gm.y += move; gm.rot += dt * 2.2; gm.t += dt * 4; }
    gems = gems.filter((gm) => gm.y < H + 40 * U);
    for (const pu of powerups) { pu.y += move; pu.t += dt; }
    powerups = powerups.filter((pu) => pu.y < H + 40 * U);

    // combo timer
    if (g.comboT > 0) { g.comboT -= dt; if (g.comboT <= 0) g.combo = 0; }
    if (g.invuln > 0) g.invuln -= dt;
  }

  function checkCollisions() {
    const p = player;
    // gems
    for (let i = gems.length - 1; i >= 0; i--) {
      const gm = gems[i];
      if (Math.hypot(gm.x - p.x, gm.y - p.y) < p.r + 13 * U) {
        gems.splice(i, 1);
        g.combo = g.comboT > 0 ? g.combo + 1 : 1;
        g.comboT = 2.2;
        const mult = Math.min(g.combo, 5);
        const pts = 10 * mult;
        g.gemPoints += pts;
        g.gemCount++;
        burst(gm.x, gm.y, '#ffd54a', 14, 220, 0.55, 2.6);
        floater(gm.x, gm.y - 10 * U, mult > 1 ? `+${pts} ×${mult}` : `+${pts}`, '#ffd54a');
        sfx.gem(g.combo);
        buzz(8);
        popCombo();
      }
    }
    // shield
    for (let i = powerups.length - 1; i >= 0; i--) {
      const pu = powerups[i];
      if (Math.hypot(pu.x - p.x, pu.y - p.y) < p.r + 16 * U) {
        powerups.splice(i, 1);
        g.shield = true;
        burst(pu.x, pu.y, '#4dd2ff', 22, 260, 0.7, 3);
        floater(pu.x, pu.y - 12 * U, 'SHIELD', '#4dd2ff');
        sfx.shield();
        buzz(20);
      }
    }
    // obstacles
    for (let i = obstacles.length - 1; i >= 0; i--) {
      const o = obstacles[i];
      const dist = obstacleDist(o);
      const forgiving = -p.r * 0.22; // tiny overlap allowed – feels fair
      if (dist < forgiving && g.invuln <= 0) {
        if (g.shield) {
          g.shield = false;
          g.invuln = 1.2;
          g.shake = 10 * U;
          burst(p.x, p.y, '#4dd2ff', 36, 380, 0.8, 3.5);
          floater(p.x, p.y - 24 * U, 'SAVED!', '#4dd2ff');
          sfx.shieldBreak();
          buzz([30, 40, 30]);
          if (o.type !== 'gate') obstacles.splice(i, 1);
          return;
        }
        die();
        return;
      }
      // near-miss bonus
      if (dist < 12 * U) o.grp.near = true;
      if (!o.grp.done && o.grp.near && o.y > p.y + p.r && obstacleBottom(o) > p.y) {
        o.grp.done = true;
        g.gemPoints += 5;
        floater(p.x, p.y - 26 * U, 'CLOSE! +5', '#ff7eb6');
        sfx.near();
      }
    }
  }

  function die() {
    state = 'dying';
    g.dyingT = 0;
    g.shake = 18 * U;
    burst(player.x, player.y, '#7df9ff', 60, 520, 1.1, 4);
    burst(player.x, player.y, '#ff3d81', 30, 360, 0.9, 3);
    flash();
    sfx.hit();
    buzz([60, 50, 120]);
    ui.hud.classList.add('hidden');
  }

  function updateEffects(dt) {
    for (const pt of particles) {
      pt.x += pt.vx * dt; pt.y += pt.vy * dt;
      const f = Math.exp(-2.6 * dt);
      pt.vx *= f; pt.vy *= f;
      pt.life -= dt;
    }
    particles = particles.filter((pt) => pt.life > 0);
    for (const fl of floaters) { fl.t += dt; fl.y -= 40 * U * dt; }
    floaters = floaters.filter((fl) => fl.t < 0.9);
    g.shake = Math.max(0, g.shake - 40 * U * dt);
  }

  function updateStars(dt, speed) {
    for (const s of stars) {
      s.y += speed * s.z * dt;
      s.tw += dt * 3;
      if (s.y > H + 4) { s.y = -4; s.x = Math.random() * W; }
    }
  }

  // ---------------------------------------------------------------- render
  function roundRect(x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function neonPath(color, fill) {
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.12; ctx.lineWidth = 14 * U; ctx.stroke();
    ctx.globalAlpha = 0.22; ctx.lineWidth = 7 * U; ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth = 1.5 * U;
    ctx.stroke();
  }

  let bgGrad = null, bgKey = '';
  function drawBackground() {
    const key = W + 'x' + H;
    if (bgKey !== key) {
      bgGrad = ctx.createLinearGradient(0, 0, 0, H);
      bgGrad.addColorStop(0, '#070615');
      bgGrad.addColorStop(0.55, '#120a2e');
      bgGrad.addColorStop(1, '#2a0d3d');
      bgKey = key;
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, W, H);

    // scrolling grid
    const step = 48 * U;
    ctx.strokeStyle = 'rgba(178,107,255,0.07)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let y = (g.gridOff || 0) - step; y < H; y += step) { ctx.moveTo(0, y); ctx.lineTo(W, y); }
    for (let x = (W % step) / 2; x < W; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, H); }
    ctx.stroke();

    // stars
    for (const s of stars) {
      const a = 0.35 + 0.35 * Math.sin(s.tw) + s.z;
      ctx.fillStyle = `rgba(220,230,255,${clamp(a, 0.1, 1)})`;
      const len = Math.max(s.s, (g.speed || 60) * s.z * 0.03);
      ctx.fillRect(s.x, s.y, s.s, len);
    }
  }

  function drawObstacles() {
    for (const o of obstacles) {
      if (o.type === 'block') {
        roundRect(o.x, o.y, o.w, o.h, 7 * U);
        const gr = ctx.createLinearGradient(o.x, o.y, o.x + o.w, o.y + o.h);
        gr.addColorStop(0, '#ff5a9a'); gr.addColorStop(1, '#ff2d6f');
        neonPath('#ff3d81', gr);
      } else if (o.type === 'gate') {
        const gx = clamp(gateX(o), 0, W - o.gapW);
        const gr = ctx.createLinearGradient(0, o.y, W, o.y);
        gr.addColorStop(0, '#ff9a3d'); gr.addColorStop(1, '#ff3d81');
        if (gx > 2) { roundRect(-10, o.y, gx + 10, o.h, 6 * U); neonPath('#ff7a45', gr); }
        if (gx + o.gapW < W - 2) { roundRect(gx + o.gapW, o.y, W - gx - o.gapW + 10, o.h, 6 * U); neonPath('#ff7a45', gr); }
      } else {
        ctx.save();
        ctx.translate(o.x, o.y);
        ctx.rotate(o.ang);
        roundRect(-o.len / 2, -o.th / 2, o.len, o.th, o.th / 2);
        neonPath('#b26bff', '#a35cff');
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(0, 0, 3.5 * U, 0, TAU); ctx.fill();
        ctx.restore();
      }
    }
  }

  function drawGems() {
    ctx.globalCompositeOperation = 'lighter';
    for (const gm of gems) drawSprite(sprites.gemGlow, gm.x, gm.y, 52 * U, 0.8 + 0.2 * Math.sin(gm.t));
    ctx.globalCompositeOperation = 'source-over';
    for (const gm of gems) {
      const s = 8 * U * (1 + 0.08 * Math.sin(gm.t));
      ctx.save();
      ctx.translate(gm.x, gm.y);
      ctx.rotate(Math.PI / 4 + Math.sin(gm.rot) * 0.3);
      const gr = ctx.createLinearGradient(-s, -s, s, s);
      gr.addColorStop(0, '#fffbe0'); gr.addColorStop(0.5, '#ffd54a'); gr.addColorStop(1, '#ff9f1c');
      ctx.fillStyle = gr;
      roundRect(-s, -s, s * 2, s * 2, 2.5 * U);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.75)';
      ctx.fillRect(-s * 0.55, -s * 0.55, s * 0.5, s * 0.5);
      ctx.restore();
    }
    for (const pu of powerups) {
      const pulse = 1 + 0.1 * Math.sin(pu.t * 5);
      ctx.globalCompositeOperation = 'lighter';
      drawSprite(sprites.shieldGlow, pu.x, pu.y, 60 * U * pulse);
      ctx.globalCompositeOperation = 'source-over';
      ctx.strokeStyle = '#4dd2ff'; ctx.lineWidth = 3 * U;
      ctx.beginPath(); ctx.arc(pu.x, pu.y, 11 * U * pulse, 0, TAU); ctx.stroke();
      ctx.fillStyle = 'rgba(77,210,255,0.35)'; ctx.fill();
      ctx.fillStyle = '#e8fbff';
      ctx.beginPath(); ctx.arc(pu.x, pu.y, 3.5 * U, 0, TAU); ctx.fill();
    }
  }

  function drawPlayer() {
    const p = player;
    if (state === 'dying' || state === 'over') return;
    const blink = g.invuln > 0 && Math.floor(g.invuln * 14) % 2 === 0;

    // trail
    ctx.globalCompositeOperation = 'lighter';
    for (let i = p.trail.length - 1; i >= 1; i--) {
      const t = p.trail[i], k = 1 - i / p.trail.length;
      ctx.fillStyle = `rgba(125,249,255,${0.22 * k})`;
      ctx.beginPath(); ctx.arc(t.x, t.y, p.r * (0.35 + 0.6 * k), 0, TAU); ctx.fill();
    }
    drawSprite(sprites.orbGlow, p.x, p.y, p.r * 8.4, blink ? 0.4 : 1);
    ctx.globalCompositeOperation = 'source-over';

    if (!blink) {
      const gr = ctx.createRadialGradient(p.x - p.r * 0.35, p.y - p.r * 0.4, p.r * 0.1, p.x, p.y, p.r);
      gr.addColorStop(0, '#ffffff'); gr.addColorStop(0.35, '#c9fdff'); gr.addColorStop(0.75, '#7df9ff'); gr.addColorStop(1, '#3a8dff');
      ctx.fillStyle = gr;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, TAU); ctx.fill();
    }

    if (g.shield) {
      const t = performance.now() / 1000;
      ctx.strokeStyle = 'rgba(77,210,255,0.9)';
      ctx.lineWidth = 2.5 * U;
      ctx.setLineDash([7 * U, 5 * U]);
      ctx.lineDashOffset = -t * 30 * U;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r + 7 * U, 0, TAU); ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  function drawEffects() {
    ctx.globalCompositeOperation = 'lighter';
    for (const pt of particles) {
      const k = pt.life / pt.max;
      ctx.globalAlpha = k;
      ctx.fillStyle = pt.color;
      ctx.beginPath(); ctx.arc(pt.x, pt.y, pt.s * (0.4 + 0.6 * k), 0, TAU); ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const fl of floaters) {
      const k = 1 - fl.t / 0.9;
      ctx.globalAlpha = k;
      ctx.font = `900 ${Math.round(16 * U * (1 + 0.25 * (1 - k)))}px ui-rounded, system-ui, sans-serif`;
      ctx.fillStyle = fl.color;
      ctx.fillText(fl.text, fl.x, fl.y);
    }
    ctx.globalAlpha = 1;
  }

  function render() {
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    if (g.shake > 0) ctx.translate(rand(-1, 1) * g.shake, rand(-1, 1) * g.shake);
    drawBackground();
    if (state !== 'menu') {
      drawObstacles();
      drawGems();
      drawPlayer();
      drawEffects();
    } else {
      drawMenuOrb();
    }
  }

  // idle orb wandering behind the menu
  function drawMenuOrb() {
    const t = performance.now() / 1000;
    const x = W / 2 + Math.sin(t * 0.7) * W * 0.3;
    const y = H * 0.85 + Math.sin(t * 1.3) * 20 * U;
    ctx.globalCompositeOperation = 'lighter';
    drawSprite(sprites.orbGlow, x, y, player.r * 8.4, 0.6);
    ctx.globalCompositeOperation = 'source-over';
  }

  // ---------------------------------------------------------------- HUD
  let lastHud = {};
  function updateHud() {
    if (lastHud.score !== g.score) { ui.score.textContent = g.score; lastHud.score = g.score; }
    if (lastHud.gems !== g.gemCount) { ui.gems.textContent = g.gemCount; lastHud.gems = g.gemCount; }
    const comboText = g.combo > 1 ? `COMBO ×${Math.min(g.combo, 5)}` : '';
    if (lastHud.combo !== comboText) { ui.combo.textContent = comboText; lastHud.combo = comboText; }
    if (lastHud.shield !== g.shield) { ui.shieldPip.classList.toggle('hidden', !g.shield); lastHud.shield = g.shield; }
  }
  function popCombo() {
    ui.combo.classList.remove('pop');
    void ui.combo.offsetWidth;
    ui.combo.classList.add('pop');
    setTimeout(() => ui.combo.classList.remove('pop'), 150);
  }

  // ---------------------------------------------------------------- flow
  const show = (el) => el.classList.remove('hidden');
  const hide = (el) => el.classList.add('hidden');

  let countTimer = null;
  async function startGame() {
    sfx.unlock();
    const ok = await enableMotion();
    hide(ui.menu); hide(ui.over); hide(ui.pause);
    resetWorld();
    state = 'countdown';

    // Wait briefly to see whether tilt events actually arrive (desktops never send them).
    setTimeout(() => {
      if (!input.tilt) {
        ui.controlHint.textContent = ok
          ? 'No tilt sensor found — drag with your finger or use the arrow keys.'
          : 'Motion access was denied — drag with your finger instead.';
      } else ui.controlHint.textContent = '';
    }, 400);

    runCountdown(() => {
      calibrate();
      state = 'playing';
      show(ui.hud);
      sfx.go();
    });
  }

  function runCountdown(done) {
    clearInterval(countTimer);
    let n = 3;
    show(ui.countdown);
    const tickOnce = () => {
      ui.countNum.textContent = n;
      ui.countNum.classList.remove('tick'); void ui.countNum.offsetWidth; ui.countNum.classList.add('tick');
      sfx.tick();
    };
    tickOnce();
    countTimer = setInterval(() => {
      n--;
      if (n > 0) tickOnce();
      else { clearInterval(countTimer); hide(ui.countdown); done(); }
    }, 800);
  }

  function pauseGame() {
    if (state !== 'playing') return;
    state = 'paused';
    input.drag = null;
    hide(ui.hud);
    show(ui.pause);
  }
  function resumeGame(recal) {
    hide(ui.pause);
    state = 'countdown';
    runCountdown(() => { if (recal || input.tilt) calibrate(); state = 'playing'; show(ui.hud); sfx.go(); });
  }
  function toMenu() {
    clearInterval(countTimer);
    hide(ui.pause); hide(ui.over); hide(ui.hud); hide(ui.countdown);
    state = 'menu';
    ui.menuBest.textContent = store.get('best', '0');
    show(ui.menu);
  }

  function gameOver() {
    state = 'over';
    const best = +store.get('best', '0');
    const isBest = g.score > best;
    if (isBest) store.set('best', g.score);
    ui.finalScore.textContent = g.score;
    ui.finalBest.textContent = Math.max(best, g.score);
    ui.finalGems.textContent = g.gemCount;
    ui.finalTime.textContent = Math.floor(g.t) + 's';
    ui.newBest.classList.toggle('hidden', !isBest);
    show(ui.over);
  }

  ui.playBtn.addEventListener('click', startGame);
  ui.againBtn.addEventListener('click', startGame);
  ui.homeBtn.addEventListener('click', toMenu);
  ui.pauseBtn.addEventListener('click', pauseGame);
  ui.resumeBtn.addEventListener('click', () => resumeGame(false));
  ui.recalBtn.addEventListener('click', () => resumeGame(true));
  ui.quitBtn.addEventListener('click', toMenu);

  function renderMute() {
    ui.muteBtn.innerHTML = muted
      ? '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M4 9v6h4l5 4V5L8 9H4zm12.6 3 2.7-2.7-1.4-1.4-2.7 2.7-2.7-2.7-1.4 1.4 2.7 2.7-2.7 2.7 1.4 1.4 2.7-2.7 2.7 2.7 1.4-1.4z"/></svg>'
      : '<svg viewBox="0 0 24 24" width="20" height="20"><path d="M4 9v6h4l5 4V5L8 9H4zm11.5 3a4.5 4.5 0 0 0-2.5-4v8a4.5 4.5 0 0 0 2.5-4zM13 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/></svg>';
  }
  ui.muteBtn.addEventListener('click', () => {
    muted = !muted;
    store.set('muted', muted ? '1' : '0');
    renderMute();
    sfx.unlock();
    if (!muted) sfx.tick();
  });

  document.addEventListener('visibilitychange', () => { if (document.hidden) pauseGame(); });
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', () => setTimeout(resize, 200));

  // "Add to home screen" tip when running in a normal browser tab on a phone
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/.test(navigator.userAgent);
  if (!standalone && (isIOS || isAndroid)) {
    ui.installHint.textContent = isIOS
      ? 'Tip: tap Share → “Add to Home Screen” to play full-screen'
      : 'Tip: ⋮ menu → “Add to Home screen” to play full-screen';
    show(ui.installHint);
  }

  // ---------------------------------------------------------------- loop
  let last = performance.now();
  function frame(now) {
    let dt = Math.min(0.05, (now - last) / 1000);
    last = now;

    if (state === 'playing') {
      updatePlayer(dt);
      updateWorld(dt);
      checkCollisions();
      updateEffects(dt);
      updateStars(dt, g.speed);
      updateHud();
    } else if (state === 'dying') {
      g.dyingT += dt;
      const slow = dt * 0.25;
      updateWorld(slow);
      updateEffects(dt);
      updateStars(slow, g.speed);
      if (g.dyingT > 1.1) gameOver();
    } else if (state === 'over' || state === 'countdown' || state === 'paused') {
      updateEffects(dt);
      updateStars(dt, state === 'countdown' ? H * 0.12 : 20 * U);
    } else {
      updateStars(dt, 40 * U);
    }

    render();
    requestAnimationFrame(frame);
  }

  resetWorld();
  resize();
  renderMute();
  ui.menuBest.textContent = store.get('best', '0');
  requestAnimationFrame(frame);
})();
