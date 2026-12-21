// Sound effects made in the browser with the Web Audio API: no audio files to download.
let ctx = null, master = null, muted = false;

function ready() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.5;
    master.connect(ctx.destination);
  }
  if (ctx.state === "suspended") ctx.resume();
  return !muted;
}

function tone(freq, dur, { type = "sine", vol = 0.3, at = 0, to = null, attack = 0.01 } = {}) {
  const t = ctx.currentTime + at, o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(master);
  o.start(t);
  o.stop(t + dur + 0.05);
}

let noiseBuffer = null;
function noise(dur, { vol = 0.3, at = 0, filter = "lowpass", from = 1200, to = 200, q = 1 } = {}) {
  if (!noiseBuffer) {
    noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const d = noiseBuffer.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const t = ctx.currentTime + at, src = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
  src.buffer = noiseBuffer;
  f.type = filter;
  f.Q.value = q;
  f.frequency.setValueAtTime(from, t);
  f.frequency.exponentialRampToValueAtTime(Math.max(30, to), t + dur);
  g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  src.connect(f).connect(g).connect(master);
  src.start(t, Math.random());
  src.stop(t + dur + 0.05);
}

const SOUNDS = {
  fireball() { noise(0.25, { vol: 0.35, from: 900, to: 2600, filter: "bandpass" }); noise(0.7, { vol: 0.5, at: 0.4, from: 1800, to: 90 }); tone(110, 0.6, { at: 0.4, to: 38, vol: 0.5 }); },
  water() { noise(0.9, { vol: 0.4, filter: "bandpass", from: 2400, to: 300, q: 2 }); tone(420, 0.5, { to: 140, vol: 0.18, at: 0.35 }); },
  frost() { tone(2200, 0.35, { to: 5200, vol: 0.14, type: "triangle" }); noise(0.3, { vol: 0.25, at: 0.2, filter: "highpass", from: 5000, to: 9000 }); tone(1568, 0.5, { at: 0.22, vol: 0.12 }); },
  storm() { noise(0.12, { vol: 0.6, from: 7000, to: 1500, filter: "highpass" }); noise(1.3, { vol: 0.55, at: 0.1, from: 600, to: 50 }); },
  heal() { [523, 659, 784, 1047].forEach((f, i) => tone(f, 0.5, { at: i * 0.09, vol: 0.2, type: "triangle" })); },
  shield() { [196, 294, 392].forEach((f) => tone(f, 0.9, { vol: 0.16, attack: 0.2 })); noise(0.5, { vol: 0.1, filter: "bandpass", from: 500, to: 2500, q: 4 }); },
  meteor() { tone(900, 0.7, { to: 120, vol: 0.2, type: "sawtooth" }); for (let i = 0; i < 5; i++) { noise(0.8, { vol: 0.5, at: 0.5 + i * 0.12, from: 1600, to: 60 }); tone(90, 0.7, { at: 0.5 + i * 0.12, to: 30, vol: 0.4 }); } },
  zero() { tone(3000, 1.2, { to: 300, vol: 0.14, type: "triangle" }); noise(1.4, { vol: 0.35, filter: "highpass", from: 2500, to: 8000 }); tone(98, 1.2, { at: 0.3, vol: 0.3 }); },
  thunder() { for (let i = 0; i < 6; i++) noise(0.1, { vol: 0.6, at: i * 0.09, from: 8000, to: 1500, filter: "highpass" }); noise(2.0, { vol: 0.65, at: 0.3, from: 500, to: 40 }); },
  fizzle() { tone(380, 0.3, { to: 110, vol: 0.2, type: "sawtooth" }); noise(0.2, { vol: 0.12, from: 2000, to: 400 }); },
  hurt() { tone(150, 0.25, { to: 60, vol: 0.45, type: "square" }); noise(0.18, { vol: 0.3, from: 900, to: 150 }); },
  kill() { tone(520, 0.12, { vol: 0.2, type: "square" }); tone(780, 0.2, { at: 0.08, vol: 0.2, type: "square" }); },
  wave() { [196, 261].forEach((f, i) => { tone(f, 0.7, { at: i * 0.32, vol: 0.22, type: "sawtooth", attack: 0.06 }); tone(f * 1.5, 0.7, { at: i * 0.32, vol: 0.1, type: "sawtooth", attack: 0.06 }); }); },
  victory() { [523, 659, 784, 1047, 1319].forEach((f, i) => tone(f, i === 4 ? 1.1 : 0.3, { at: i * 0.14, vol: 0.24, type: "triangle" })); },
  defeat() { [392, 349, 311, 196].forEach((f, i) => tone(f, i === 3 ? 1.2 : 0.4, { at: i * 0.26, vol: 0.24, type: "sawtooth", attack: 0.05 })); },
  click() { tone(660, 0.08, { vol: 0.15, type: "triangle" }); },
};

export const sound = {
  play(name) {
    try {
      if (SOUNDS[name] && ready()) SOUNDS[name]();
    } catch (e) { /* sound is optional */ }
  },
  toggle() {
    muted = !muted;
    return !muted;
  },
};
