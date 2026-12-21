// Spell effects on a 2D canvas: glowing particles, travelling shots, lightning, rings.

const TAU = Math.PI * 2;
const rnd = (a, b) => a + Math.random() * (b - a);

export class FX {
  constructor() {
    this.parts = [];
    this.shots = [];
    this.bolts = [];
    this.rings = [];
    this.flash = 0;
    this.flashCol = "#fff";
    this.shake = 0;
    this.hurt = 0;
  }

  burst(x, y, col, n = 30, speed = 260, life = 0.7, size = 5, gravity = 0) {
    for (let i = 0; i < n; i++) {
      const a = rnd(0, TAU), v = rnd(speed * 0.2, speed);
      this.parts.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: rnd(life * 0.5, life), max: life, size: rnd(size * 0.4, size), col, g: gravity });
    }
  }

  ring(x, y, col, r1 = 140, life = 0.5, width = 6) {
    this.rings.push({ x, y, col, r1, life, max: life, width });
  }

  // a glowing shot from a to b; onLand runs when it arrives
  shot(a, b, col, opts = {}, onLand = null) {
    this.shots.push({ a, b, col, t: 0, dur: opts.dur || 0.45, size: opts.size || 16, arc: opts.arc ?? rnd(-90, 90), delay: opts.delay || 0, onLand, trail: opts.trail ?? 3 });
  }

  bolt(a, b, col, life = 0.32) {
    const pts = [a], n = 9;
    for (let i = 1; i < n; i++) {
      const k = i / n;
      pts.push([a[0] + (b[0] - a[0]) * k + rnd(-38, 38), a[1] + (b[1] - a[1]) * k + rnd(-14, 14)]);
    }
    pts.push(b);
    this.bolts.push({ pts, col, life, max: life });
  }

  flashScreen(col, amount = 0.5) {
    this.flashCol = col;
    this.flash = Math.max(this.flash, amount);
  }

  update(dt) {
    for (const p of this.parts) {
      p.life -= dt;
      p.vy += p.g * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 1 - 1.6 * dt;
      p.vy *= 1 - 1.6 * dt;
    }
    this.parts = this.parts.filter((p) => p.life > 0);
    if (this.parts.length > 1400) this.parts.splice(0, this.parts.length - 1400);
    for (const s of this.shots) {
      if (s.delay > 0) { s.delay -= dt; continue; }
      s.t += dt / s.dur;
      const [x, y] = this.shotPos(s);
      for (let i = 0; i < s.trail; i++) {
        this.parts.push({ x: x + rnd(-4, 4), y: y + rnd(-4, 4), vx: rnd(-30, 30), vy: rnd(-30, 30), life: rnd(0.15, 0.4), max: 0.4, size: rnd(s.size * 0.25, s.size * 0.6), col: s.col, g: 0 });
      }
      if (s.t >= 1 && s.onLand) { s.onLand(); s.onLand = null; }
    }
    this.shots = this.shots.filter((s) => s.t < 1);
    for (const b of this.bolts) b.life -= dt;
    this.bolts = this.bolts.filter((b) => b.life > 0);
    for (const r of this.rings) r.life -= dt;
    this.rings = this.rings.filter((r) => r.life > 0);
    this.flash = Math.max(0, this.flash - dt * 1.8);
    this.shake = Math.max(0, this.shake - dt * 2.4);
    this.hurt = Math.max(0, this.hurt - dt * 1.5);
  }

  shotPos(s) {
    const k = Math.min(1, s.t), e = k * k * (3 - 2 * k);
    const x = s.a[0] + (s.b[0] - s.a[0]) * e, y = s.a[1] + (s.b[1] - s.a[1]) * e;
    return [x + Math.sin(k * Math.PI) * s.arc, y];
  }

  offset() {
    const m = this.shake * 14;
    return [rnd(-m, m), rnd(-m, m)];
  }

  draw(g, w, h) {
    g.save();
    g.globalCompositeOperation = "lighter";
    for (const r of this.rings) {
      const k = 1 - r.life / r.max;
      g.globalAlpha = (1 - k) * 0.9;
      g.strokeStyle = r.col;
      g.lineWidth = r.width * (1 - k * 0.6);
      g.beginPath();
      g.arc(r.x, r.y, 12 + r.r1 * (1 - (1 - k) * (1 - k)), 0, TAU);
      g.stroke();
    }
    for (const p of this.parts) {
      const k = Math.max(0, p.life / p.max);
      g.globalAlpha = k * 0.85;
      g.fillStyle = p.col;
      g.beginPath();
      g.arc(p.x, p.y, p.size * (0.4 + 0.6 * k), 0, TAU);
      g.fill();
    }
    for (const s of this.shots) {
      if (s.delay > 0) continue;
      const [x, y] = this.shotPos(s);
      const grad = g.createRadialGradient(x, y, 0, x, y, s.size * 2.2);
      grad.addColorStop(0, "#ffffff");
      grad.addColorStop(0.25, s.col);
      grad.addColorStop(1, "rgba(0,0,0,0)");
      g.globalAlpha = 1;
      g.fillStyle = grad;
      g.beginPath();
      g.arc(x, y, s.size * 2.2, 0, TAU);
      g.fill();
    }
    for (const b of this.bolts) {
      const k = b.life / b.max;
      for (const [width, col, alpha] of [[14, b.col, 0.35], [6, b.col, 0.8], [2.2, "#ffffff", 1]]) {
        g.globalAlpha = alpha * k * (Math.random() < 0.15 ? 0.3 : 1);
        g.strokeStyle = col;
        g.lineWidth = width;
        g.lineJoin = "round";
        g.beginPath();
        g.moveTo(b.pts[0][0], b.pts[0][1]);
        for (const p of b.pts.slice(1)) g.lineTo(p[0], p[1]);
        g.stroke();
      }
    }
    g.restore();
    if (this.flash > 0) {
      g.save();
      g.globalAlpha = Math.min(0.8, this.flash);
      g.fillStyle = this.flashCol;
      g.fillRect(0, 0, w, h);
      g.restore();
    }
    if (this.hurt > 0) {
      const grad = g.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.max(w, h) * 0.75);
      grad.addColorStop(0, "rgba(255,30,30,0)");
      grad.addColorStop(1, `rgba(255,30,30,${Math.min(0.7, this.hurt)})`);
      g.fillStyle = grad;
      g.fillRect(0, 0, w, h);
    }
  }
}

// One function per spell. from and to are [x, y] on screen; onLand runs when the hit arrives.
export function castFx(fx0, id, from, to, col, onLand, size, k = 1) {
  // k shrinks the effect for targets that are far away in the 3D scene
  const fx = Object.create(fx0);
  fx.burst = (x, y, c, n = 30, sp = 260, life = 0.7, sz = 5, grav = 0) => fx0.burst(x, y, c, n, sp * k, life, Math.max(1.5, sz * k), grav * k);
  fx.ring = (x, y, c, r = 140, life = 0.5, width = 6) => fx0.ring(x, y, c, r * k, life, Math.max(2, width * k));
  fx.shot = (a, b, c, o = {}, cb = null) => fx0.shot(a, b, c, { ...o, size: (o.size || 16) * Math.max(0.55, k) }, cb);
  fx.bolt = (a, b, c, life) => fx0.bolt(a, b, c, life);
  fx.flashScreen = (c, amount) => fx0.flashScreen(c, amount);
  Object.defineProperty(fx, "shake", { get: () => fx0.shake, set: (v) => { fx0.shake = v; } });
  const [w, h] = size;
  const land = (burst) => () => { burst(); if (onLand) onLand(); };
  switch (id) {
    case "fireball":
      fx.shot(from, to, col, { size: 20 }, land(() => { fx.burst(to[0], to[1], col, 70, 420, 0.8, 8); fx.burst(to[0], to[1], "#ffd27a", 30, 260, 0.6, 5); fx.ring(to[0], to[1], col, 150); fx.shake = Math.max(fx.shake, 0.35); }));
      break;
    case "water":
      for (let i = 0; i < 3; i++) fx.shot(from, [to[0] + (i - 1) * 26, to[1]], col, { size: 14, delay: i * 0.07, arc: (i - 1) * 70 }, i === 2 ? land(() => { fx.burst(to[0], to[1], col, 80, 380, 0.9, 7, 500); fx.ring(to[0], to[1], "#bfe2ff", 190, 0.6, 9); }) : null);
      break;
    case "frost":
      fx.shot(from, to, col, { size: 11, dur: 0.24, arc: 0, trail: 5 }, land(() => { fx.burst(to[0], to[1], col, 50, 330, 0.7, 5); fx.burst(to[0], to[1], "#ffffff", 20, 180, 0.5, 3); fx.ring(to[0], to[1], col, 110, 0.4, 4); }));
      break;
    case "storm":
      for (let i = 0; i < 3; i++) setTimeout(() => fx.bolt([to[0] + (Math.random() - 0.5) * 240, -10], to, col), i * 90);
      fx.flashScreen("#b9a8ff", 0.25);
      setTimeout(land(() => { fx.burst(to[0], to[1], col, 60, 380, 0.6, 5); fx.shake = Math.max(fx.shake, 0.3); }), 200);
      break;
    case "heal":
      for (let i = 0; i < 46; i++) fx.parts.push({ x: from[0] + (Math.random() - 0.5) * 220, y: from[1] + Math.random() * 30, vx: 0, vy: -(80 + Math.random() * 190), life: 0.6 + Math.random() * 0.8, max: 1.4, size: 2 + Math.random() * 5, col, g: 0 });
      fx.ring(from[0], from[1], col, 170, 0.8, 5);
      if (onLand) onLand();
      break;
    case "shield":
      fx.ring(from[0], from[1], col, 210, 0.7, 10);
      fx.ring(from[0], from[1], "#ffffff", 150, 0.5, 3);
      fx.burst(from[0], from[1], col, 30, 240, 0.6, 4);
      if (onLand) onLand();
      break;
    case "meteor":
      for (let i = 0; i < 7; i++) {
        const start = [to[0] + (Math.random() - 0.5) * w * 0.9, -40];
        const hit = [to[0] + (Math.random() - 0.5) * 150, to[1] + (Math.random() - 0.5) * 70];
        fx.shot(start, hit, col, { size: 24, dur: 0.5, delay: i * 0.11, arc: 0, trail: 5 }, () => { fx.burst(hit[0], hit[1], col, 50, 440, 0.8, 9); fx.ring(hit[0], hit[1], "#ffb35c", 170); fx.shake = Math.max(fx.shake, 0.6); });
      }
      fx.flashScreen("#ff7a30", 0.35);
      setTimeout(land(() => fx.flashScreen("#ffd9a8", 0.55)), 700);
      break;
    case "zero":
      fx.flashScreen("#d8f4ff", 0.6);
      for (let i = 0; i < 4; i++) setTimeout(() => fx.ring(to[0], to[1], col, Math.max(w, h) * 0.6, 0.9, 12 - i * 2), i * 110);
      setTimeout(land(() => { fx.burst(to[0], to[1], col, 130, 520, 1.1, 7); fx.burst(to[0], to[1], "#ffffff", 50, 300, 0.8, 4); }), 320);
      break;
    case "thunder":
      for (let i = 0; i < 9; i++) setTimeout(() => { fx.bolt([Math.random() * w, -10], [to[0] + (Math.random() - 0.5) * 130, to[1] + (Math.random() - 0.5) * 60], col, 0.4); fx.flashScreen("#cdbfff", 0.3); fx.shake = Math.max(fx.shake, 0.5); }, i * 80);
      setTimeout(land(() => { fx.burst(to[0], to[1], col, 120, 520, 0.9, 7); fx.ring(to[0], to[1], "#ffffff", 240, 0.6, 8); }), 640);
      break;
    default:
      if (onLand) onLand();
  }
}
