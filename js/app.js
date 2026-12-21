// Rune Duel in the browser. The camera picture and the hand tracking stay on this device;
// in a duel only small messages (spell name, confidence, health) go to the other player.
import { RuneModel, Tracker, CLASSES } from "./runes.js";
import { FX, castFx } from "./fx.js";

const MP_VERSION = "0.10.14";
const MP_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`;
const HAND_MODEL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
const ROOM_PREFIX = "runeduel-lgu-";
const CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const THRESHOLD = 0.5;       // below this the spell fizzles
const COOLDOWN = 0.8;        // seconds between casts
const SLOW_COOLDOWN = 2.0;   // ... while slowed by frost
const ULT_WINDOW = 10;       // same rune twice within this many seconds
const ULT_RECHARGE = 12;
const MAX_SHIELD = 60;

const SPELLS = {
  triangle: { id: "fireball", name: "Fireball", note: "30 damage", kind: "attack", dmg: 30, col: "#ff7a30" },
  square: { id: "water", name: "Water Blast", note: "breaks shields", kind: "attack", dmg: 22, breaker: true, col: "#4aa3ff" },
  line: { id: "frost", name: "Frost Shard", note: "slows the foe", kind: "attack", dmg: 15, slow: 2.5, col: "#bfeaff" },
  zigzag: { id: "storm", name: "Storm", note: "ignores shields", kind: "attack", dmg: 18, pierce: true, col: "#a08cff" },
  star: { id: "heal", name: "Heal", note: "+25 health", kind: "heal", amount: 25, col: "#ffe066" },
  circle: { id: "shield", name: "Shield", note: "absorbs 40", kind: "shield", amount: 40, col: "#dcdcf2" },
};
const ULTS = {
  triangle: { id: "meteor", name: "Meteor", kind: "attack", dmg: 55, col: "#ff5a22" },
  line: { id: "zero", name: "Absolute Zero", kind: "attack", dmg: 40, slow: 6, col: "#c4efff" },
  zigzag: { id: "thunder", name: "Thunder God", kind: "attack", dmg: 45, pierce: true, col: "#b9a8ff" },
};
const BY_ID = {};
for (const s of [...Object.values(SPELLS), ...Object.values(ULTS)]) BY_ID[s.id] = s;

const ICONS = {
  triangle: "M16 4 L28 26 L4 26 Z",
  square: "M5 5 H27 V27 H5 Z",
  line: "M4 19 L28 13",
  zigzag: "M5 8 H24 L8 16 H24 L8 24 H27",
  star: "M16 3 L23.6 27 L3.6 12 H28.4 L8.4 27 Z",
  circle: "M16 4 A12 12 0 1 0 16.01 4",
};

const $ = (id) => document.getElementById(id);
const stage = $("stage"), g = stage.getContext("2d"), video = $("cam");
const fx = new FX(), tracker = new Tracker(), model = new RuneModel();
const params = new URLSearchParams(location.search);
const DEBUG = params.get("debug");

let W = 0, H = 0, dpr = 1;
let modelReady = false, cameraOn = false, handLandmarker = null, lastVideoTime = -1;
let mode = "home";               // home | solo | duel
let live = false;                // a round is being played
let me = newWizard(), foe = newWizard();
let nextCastAt = 0, ultReadyAt = 0, prevRune = { rune: null, t: -99 };
let stats = { read: 0, fizzled: 0, won: 0 };
let peer = null, conn = null, roomCode = "", hpSent = "";
let golemAt = 0, respawnAt = 0;
let pointer = null;              // points of the stroke being drawn with mouse or touch
let lastTrail = { pts: [], col: "#fff", until: 0 };
let toastTimer = 0;

function newWizard(hp = 100) {
  return { hp, max: hp, shield: 0, slowUntil: 0, flash: 0 };
}
const now = () => performance.now() / 1000;
const foePos = () => [W / 2, Math.max(150, H * 0.27)];
const mePos = () => [W / 2, H - 70];
const power = (conf) => (conf >= 0.9 ? 1.3 : conf >= 0.75 ? 1.15 : 1);

// ---------------------------------------------------------------- layout
function resize() {
  dpr = Math.min(2, window.devicePixelRatio || 1);
  W = window.innerWidth;
  H = window.innerHeight;
  stage.width = Math.round(W * dpr);
  stage.height = Math.round(H * dpr);
}
window.addEventListener("resize", resize);
resize();

$("legend").innerHTML = CLASSES.map((r) => {
  const s = SPELLS[r];
  return `<div class="rune"><svg viewBox="0 0 32 32" fill="none" stroke="${s.col}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="${ICONS[r]}"/></svg><div><strong style="color:${s.col}">${s.name}</strong><small>${s.note}</small></div></div>`;
}).join("");
$("probs").innerHTML = CLASSES.map((r) => `<div class="prob" data-r="${r}"><span>${r}</span><i><b style="width:0"></b></i></div>`).join("");

function show(id, on) { $(id).hidden = !on; }
function homeStatus(text, bad = false) {
  $("home-status").textContent = text;
  $("home-status").classList.toggle("bad", bad);
}
function inputStatus(text, state) {
  $("input-text").textContent = text;
  document.querySelector("#input-status .dot").className = "dot " + (state || "");
}
function toast(text, col = "#fff", small = "", life = 1.5) {
  const t = $("toast");
  t.style.color = col;
  t.innerHTML = "";
  t.append(text);
  if (small) {
    const s = document.createElement("small");
    s.textContent = small;
    t.append(s);
  }
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), life * 1000);
}

function drawBars() {
  const set = (who, w) => {
    $(who + "-hp").style.transform = `scaleX(${Math.max(0, w.hp) / w.max})`;
    $(who + "-shield").style.width = `${Math.min(100, (w.shield / w.max) * 100)}%`;
    $(who + "-num").textContent = `${Math.ceil(Math.max(0, w.hp))}${w.shield > 0 ? "  +" + Math.ceil(w.shield) : ""}`;
  };
  set("me", me);
  set("foe", foe);
  const t = now();
  $("me-note").textContent = t < me.slowUntil ? "Slowed" : t < ultReadyAt ? "Ultimate recharging" : "Ultimate ready: same rune twice";
  $("foe-note").textContent = t < foe.slowUntil ? "Slowed" : "";
}

// ---------------------------------------------------------------- the network
function showInsight(r) {
  const c = $("seen").getContext("2d"), img = c.createImageData(28, 28);
  for (let i = 0; i < 784; i++) {
    const v = Math.round(r.image[i] * 255);
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = v;
    img.data[i * 4 + 3] = 255;
  }
  c.putImageData(img, 0, 0);
  document.querySelectorAll(".prob").forEach((el, i) => {
    el.classList.toggle("top", i === r.index);
    el.querySelector("b").style.width = `${Math.round(r.probs[i] * 100)}%`;
    el.querySelector("b").style.background = i === r.index ? SPELLS[CLASSES[i]].col : "";
  });
  const pct = Math.round(r.conf * 100);
  $("verdict").textContent = r.conf < THRESHOLD ? `Not sure (${r.rune} ${pct}%)` : `${r.rune}, ${pct}% sure`;
  $("verdict").style.color = r.conf < THRESHOLD ? "#ff9c9c" : SPELLS[r.rune].col;
}

// stroke: [[x, y], ...]; screen: the same path in screen pixels, for the afterglow
async function onStroke(stroke, screen) {
  if (!modelReady || !live) return;
  const r = await model.predict([stroke]);
  if (!live) return;
  showInsight(r);
  stats.read++;
  const t = now();
  if (r.conf < THRESHOLD) {
    stats.fizzled++;
    prevRune = { rune: null, t: -99 };
    lastTrail = { pts: screen, col: "#888", until: t + 0.5 };
    toast("Fizzle", "#b9b4c9", "The network was not sure. Draw it again.");
    return;
  }
  if (t < nextCastAt) {
    lastTrail = { pts: screen, col: "#888", until: t + 0.4 };
    toast("Too soon", "#b9b4c9", "", 0.7);
    return;
  }
  let spell = SPELLS[r.rune], ult = false;
  if (ULTS[r.rune] && prevRune.rune === r.rune && t - prevRune.t <= ULT_WINDOW && t >= ultReadyAt) {
    spell = ULTS[r.rune];
    ult = true;
    prevRune = { rune: null, t: -99 };
    ultReadyAt = t + ULT_RECHARGE;
  } else {
    prevRune = { rune: r.rune, t };
  }
  nextCastAt = t + (t < me.slowUntil ? SLOW_COOLDOWN : COOLDOWN);
  lastTrail = { pts: screen, col: spell.col, until: t + 0.7 };
  const p = power(r.conf), pct = Math.round(r.conf * 100);
  toast(ult ? `Ultimate: ${spell.name}` : spell.name, spell.col, `${p >= 1.3 ? "Perfect" : p > 1 ? "Good" : "OK"} ${pct}%, power x${p}`);
  castMine(spell, r.conf, ult);
}

// ---------------------------------------------------------------- rules
function applyDamage(target, spell, p) {
  let dmg = Math.round(spell.dmg * p);
  if (target.shield > 0 && !spell.pierce) {
    const eaten = Math.min(target.shield, spell.breaker ? dmg * 2 : dmg);
    target.shield -= eaten;
    dmg -= spell.breaker ? Math.round(eaten / 2) : eaten;
  }
  target.hp = Math.max(0, target.hp - Math.max(0, dmg));
  if (spell.slow) target.slowUntil = now() + spell.slow;
  target.flash = 1;
}

function applySelf(w, spell, p) {
  if (spell.kind === "heal") w.hp = Math.min(w.max, w.hp + Math.round(spell.amount * p));
  if (spell.kind === "shield") w.shield = Math.min(MAX_SHIELD, w.shield + Math.round(spell.amount * p));
}

function castMine(spell, conf, ult) {
  const p = power(conf), size = [W, H];
  if (spell.kind === "attack") {
    castFx(fx, spell.id, mePos(), foePos(), spell.col, () => {
      if (mode === "solo" && live) {
        applyDamage(foe, spell, p);
        if (foe.hp <= 0) golemDown();
      } else {
        foe.flash = 1;
      }
    }, size);
  } else {
    applySelf(me, spell, p);
    castFx(fx, spell.id, mePos(), mePos(), spell.col, null, size);
  }
  send({ type: "cast", spell: spell.id, conf: Math.round(conf * 100) / 100, ult });
  sendHp();
}

// a spell coming at me: from the golem, or from the other player
function castTheirs(spell, conf) {
  const p = power(conf), size = [W, H];
  if (spell.kind === "attack") {
    castFx(fx, spell.id, foePos(), mePos(), spell.col, () => {
      if (!live) return;
      applyDamage(me, spell, p);
      fx.hurt = 0.6;
      fx.shake = Math.max(fx.shake, 0.4);
      sendHp();
      if (me.hp <= 0) finish(false);
    }, size);
  } else {
    if (mode === "solo") applySelf(foe, spell, p);
    castFx(fx, spell.id, foePos(), foePos(), spell.col, null, size);
  }
}

// ---------------------------------------------------------------- practice
function startSolo() {
  mode = "solo";
  me = newWizard();
  foe = newWizard(120);
  stats = { read: 0, fizzled: 0, won: 0 };
  $("foe-name").textContent = "Training Golem";
  golemAt = now() + 6;
  respawnAt = 0;
  begin();
}

function golemDown() {
  stats.won++;
  fx.burst(...foePos(), "#ffd682", 120, 520, 1.1, 8);
  toast("Golem defeated", "#ffd682", `${stats.won} down. A tougher one is coming.`, 2);
  respawnAt = now() + 2.2;
}

function soloTick(t) {
  if (respawnAt) {
    if (t >= respawnAt) {
      respawnAt = 0;
      foe = newWizard(120 + stats.won * 30);
      me.hp = Math.min(me.max, me.hp + 20);
      golemAt = t + 4;
    }
    return;
  }
  if (t >= golemAt) {
    const slowed = t < foe.slowUntil;
    golemAt = t + (slowed ? 7 : Math.max(2.6, 4.6 - stats.won * 0.3));
    const pick = Math.random();
    const spell = pick < 0.16 && foe.shield <= 0 ? SPELLS.circle : pick < 0.5 ? SPELLS.triangle : pick < 0.75 ? SPELLS.square : SPELLS.line;
    castTheirs({ ...spell, dmg: Math.round((spell.dmg || 0) * 0.5), slow: 0 }, 0.6);
  }
}

// ---------------------------------------------------------------- duel over WebRTC
function makeCode() {
  let c = "";
  for (const v of crypto.getRandomValues(new Uint8Array(5))) c += CODE_LETTERS[v % CODE_LETTERS.length];
  return c;
}

function closeNet() {
  try { if (conn) conn.close(); } catch (e) { /* already closed */ }
  try { if (peer) peer.destroy(); } catch (e) { /* already closed */ }
  conn = peer = null;
}

function netProblem(err) {
  const kind = err && err.type;
  const text = kind === "peer-unavailable" ? "No room with that code. Check it and try again."
    : kind === "unavailable-id" ? "That room code is taken. Create the duel again."
    : kind === "browser-incompatible" ? "This browser cannot make a direct connection."
    : "Could not reach the other player. Check your internet connection.";
  closeNet();
  toMenu();
  homeStatus(text, true);
}

function hostDuel(code) {
  closeNet();
  roomCode = code || makeCode();
  $("room-code").textContent = roomCode;
  $("lobby-text").textContent = "Opening the room...";
  show("home", false);
  show("lobby", true);
  peer = new Peer(ROOM_PREFIX + roomCode);
  peer.on("open", () => { $("lobby-text").textContent = "Send this code to your opponent. The duel starts when they join."; });
  peer.on("connection", (c) => {
    if (conn) { c.close(); return; }
    bind(c);
  });
  peer.on("error", netProblem);
}

function joinDuel(code) {
  closeNet();
  roomCode = code;
  homeStatus(`Joining room ${code}...`);
  peer = new Peer();
  peer.on("open", () => bind(peer.connect(ROOM_PREFIX + code, { reliable: true, serialization: "json" })));
  peer.on("error", netProblem);
}

function bind(c) {
  conn = c;
  c.on("open", startDuel);
  c.on("data", onMessage);
  c.on("close", () => {
    if (mode !== "duel") return;
    const wasLive = live;
    closeNet();
    if (wasLive) finish(true, "The other wizard left the duel.");
    else { toMenu(); homeStatus("The other wizard left.", true); }
  });
  c.on("error", netProblem);
}

function send(msg) {
  if (mode === "duel" && conn && conn.open) conn.send(msg);
}
function sendHp() {
  const key = `${Math.round(me.hp)}|${Math.round(me.shield)}|${me.slowUntil > now() ? 1 : 0}`;
  if (key === hpSent) return;
  hpSent = key;
  send({ type: "hp", hp: Math.round(me.hp), shield: Math.round(me.shield), slow: Math.max(0, Math.round((me.slowUntil - now()) * 10) / 10) });
}

function startDuel() {
  mode = "duel";
  me = newWizard();
  foe = newWizard();
  stats = { read: 0, fizzled: 0, won: 0 };
  hpSent = "";
  $("foe-name").textContent = "Rival Wizard";
  begin();
  toast("Duel!", "#ffd682", "First wizard to zero loses.", 1.8);
}

// everything from the other player is checked before it is used
function onMessage(m) {
  if (!m || typeof m !== "object" || mode !== "duel") return;
  if (m.type === "cast" && live) {
    const spell = typeof m.spell === "string" && Object.prototype.hasOwnProperty.call(BY_ID, m.spell) ? BY_ID[m.spell] : null;
    const conf = Number(m.conf);
    if (!spell || !(conf >= THRESHOLD && conf <= 1)) return;
    castTheirs(spell, conf);
  } else if (m.type === "hp") {
    const hp = Number(m.hp), shield = Number(m.shield), slow = Number(m.slow);
    if (!(hp >= 0 && hp <= 100)) return;
    foe.hp = hp;
    foe.shield = shield >= 0 && shield <= MAX_SHIELD ? shield : 0;
    foe.slowUntil = slow > 0 && slow <= 10 ? now() + slow : 0;
    if (hp <= 0 && live) finish(true);
  } else if (m.type === "rematch" && !live) {
    show("result", false);
    startDuel();
  }
}

// ---------------------------------------------------------------- rounds
function begin() {
  live = true;
  nextCastAt = ultReadyAt = 0;
  prevRune = { rune: null, t: -99 };
  show("home", false);
  show("lobby", false);
  show("result", false);
  show("hud", true);
  drawBars();
  startCamera();
}

function finish(won, why = "") {
  if (!live) return;
  live = false;
  const right = stats.read - stats.fizzled;
  const line = `Runes read: ${right} of ${stats.read}.`;
  $("result-title").textContent = mode === "solo" ? "You fell" : won ? "Victory" : "Defeat";
  $("result-text").textContent = mode === "solo" ? `Golems defeated: ${stats.won}. ${line}` : `${why ? why + " " : ""}${line}`;
  $("again").textContent = mode === "solo" ? "Try again" : "Rematch";
  $("again").disabled = mode === "duel" && !(conn && conn.open);
  fx.flashScreen(won ? "#ffe9b0" : "#ff5050", 0.5);
  setTimeout(() => show("result", true), 900);
}

function toMenu() {
  live = false;
  mode = "home";
  closeNet();
  show("hud", false);
  show("lobby", false);
  show("result", false);
  show("home", true);
  homeStatus(modelReady ? "Ready." : "Loading the neural network...");
  if (params.has("join")) history.replaceState(null, "", location.pathname);
}

// ---------------------------------------------------------------- camera and hand tracking
async function startCamera() {
  if (cameraOn) {
    inputStatus("Camera on. Pinch to draw.", "on");
    return;
  }
  inputStatus("Mouse mode: hold and draw. Starting the camera...", "");
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    inputStatus("No camera here. Hold the mouse button and draw.", "bad");
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" }, audio: false });
    video.srcObject = stream;
    await video.play();
    if (!handLandmarker) {
      inputStatus("Loading hand tracking...", "");
      const vision = await import(`${MP_BASE}/vision_bundle.mjs`);
      const files = await vision.FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`);
      handLandmarker = await vision.HandLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: HAND_MODEL, delegate: "GPU" },
        runningMode: "VIDEO",
        numHands: 2,
      });
    }
    cameraOn = true;
    inputStatus("Camera on. Pinch to draw.", "on");
  } catch (e) {
    inputStatus("Camera not available. Hold the mouse button and draw.", "bad");
  }
}

function coverMap() {
  const vw = video.videoWidth || 640, vh = video.videoHeight || 480;
  const s = Math.max(W / vw, H / vh);
  return { s, dw: vw * s, dh: vh * s, ox: (W - vw * s) / 2, oy: (H - vh * s) / 2, aspect: vw / vh };
}
const toScreen = (p, m) => [m.ox + p[0] * m.dw, m.oy + p[1] * m.dh];

function trackHands(t) {
  if (!cameraOn || !handLandmarker || video.readyState < 2 || video.currentTime === lastVideoTime) return;
  lastVideoTime = video.currentTime;
  let res;
  try {
    res = handLandmarker.detectForVideo(video, performance.now());
  } catch (e) {
    return;
  }
  const sides = res.handedness || res.handednesses || [];
  const hands = (res.landmarks || []).map((lm, i) => ({ name: `${(sides[i] && sides[i][0] && sides[i][0].categoryName) || "hand"}${i}`, lm }));
  const m = coverMap();
  const drawn = tracker.drawing ? tracker.points.slice() : null;
  const stroke = tracker.update(hands, t, m.aspect);
  if (stroke && drawn) onStroke(stroke, drawn.map((p) => toScreen(p, m)));
}

// ---------------------------------------------------------------- mouse and touch
stage.addEventListener("pointerdown", (e) => {
  if (!live) return;
  pointer = [[e.clientX, e.clientY]];
  stage.setPointerCapture(e.pointerId);
});
stage.addEventListener("pointermove", (e) => {
  if (!pointer) return;
  const last = pointer[pointer.length - 1];
  if (Math.hypot(e.clientX - last[0], e.clientY - last[1]) >= 3) pointer.push([e.clientX, e.clientY]);
});
function endPointer() {
  if (!pointer) return;
  const pts = pointer;
  pointer = null;
  if (pts.length < 6) return;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  if (Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < 40) return;
  onStroke(pts, pts);
}
stage.addEventListener("pointerup", endPointer);
stage.addEventListener("pointercancel", () => { pointer = null; });

// ---------------------------------------------------------------- drawing the frame
function glowPath(pts, col, width, alpha = 1) {
  if (pts.length < 2) return;
  g.save();
  g.globalCompositeOperation = "lighter";
  g.lineCap = g.lineJoin = "round";
  for (const [w, c, a] of [[width * 3.2, col, 0.22], [width * 1.6, col, 0.6], [width * 0.55, "#ffffff", 0.95]]) {
    g.globalAlpha = a * alpha;
    g.strokeStyle = c;
    g.lineWidth = w;
    g.beginPath();
    g.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
    g.stroke();
  }
  g.restore();
}

function drawFoe(t) {
  const [x, y] = foePos(), gone = mode === "solo" && respawnAt;
  if (gone) return;
  const r = Math.min(74, H * 0.1), col = mode === "solo" ? "#7fe0b0" : "#cd8cff";
  const bob = Math.sin(t * 1.6) * 6;
  g.save();
  g.translate(x, y + bob);
  const aura = g.createRadialGradient(0, 0, r * 0.2, 0, 0, r * 2.1);
  aura.addColorStop(0, foe.flash > 0 ? "rgba(255,255,255,0.85)" : "rgba(255,255,255,0.28)");
  aura.addColorStop(0.35, col + "66");
  aura.addColorStop(1, "rgba(0,0,0,0)");
  g.fillStyle = aura;
  g.beginPath();
  g.arc(0, 0, r * 2.1, 0, Math.PI * 2);
  g.fill();
  g.strokeStyle = col;
  g.lineWidth = 3;
  for (const [k, speed, n] of [[1.25, 0.5, 12], [0.95, -0.8, 6]]) {
    g.save();
    g.rotate(t * speed);
    g.globalAlpha = 0.85;
    g.beginPath();
    g.arc(0, 0, r * k, 0, Math.PI * 2);
    g.stroke();
    for (let i = 0; i < n; i++) {
      g.rotate((Math.PI * 2) / n);
      g.beginPath();
      g.moveTo(r * k - 7, 0);
      g.lineTo(r * k + 7, 0);
      g.stroke();
    }
    g.restore();
  }
  // hooded figure
  g.fillStyle = "#150d29";
  g.strokeStyle = "#ffd682";
  g.lineWidth = 2.5;
  g.beginPath();
  g.moveTo(0, -r * 0.82);
  g.quadraticCurveTo(r * 0.62, -r * 0.3, r * 0.56, r * 0.62);
  g.lineTo(-r * 0.56, r * 0.62);
  g.quadraticCurveTo(-r * 0.62, -r * 0.3, 0, -r * 0.82);
  g.fill();
  g.stroke();
  g.fillStyle = t < foe.slowUntil ? "#bfeaff" : col;
  g.shadowColor = g.fillStyle;
  g.shadowBlur = 14;
  for (const sx of [-1, 1]) {
    g.beginPath();
    g.ellipse(sx * r * 0.19, -r * 0.08, r * 0.09, r * 0.05, 0, 0, Math.PI * 2);
    g.fill();
  }
  g.restore();
  if (foe.shield > 0) shieldArc(x, y + bob, r * 1.55, t);
}

function shieldArc(x, y, r, t) {
  g.save();
  g.globalCompositeOperation = "lighter";
  g.strokeStyle = "#dcdcf2";
  g.lineWidth = 5;
  g.globalAlpha = 0.5 + 0.2 * Math.sin(t * 5);
  g.setLineDash([18, 10]);
  g.lineDashOffset = -t * 40;
  g.beginPath();
  g.arc(x, y, r, 0, Math.PI * 2);
  g.stroke();
  g.restore();
}

let lastFrame = now();
function frame() {
  const t = now(), dt = Math.min(0.05, t - lastFrame);
  lastFrame = t;
  trackHands(t);
  if (live && mode === "solo") soloTick(t);
  fx.update(dt);
  me.flash = Math.max(0, me.flash - dt * 4);
  foe.flash = Math.max(0, foe.flash - dt * 4);

  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const [sx, sy] = fx.offset();
  g.translate(sx, sy);
  const bg = g.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, "#1c1238");
  bg.addColorStop(1, "#07040f");
  g.fillStyle = bg;
  g.fillRect(-20, -20, W + 40, H + 40);
  const m = coverMap();
  if (cameraOn && mode !== "home") {
    g.save();
    g.translate(W, 0);
    g.scale(-1, 1);
    g.drawImage(video, m.ox, m.oy, m.dw, m.dh);
    g.restore();
    g.fillStyle = "rgba(10, 6, 24, 0.5)";
    g.fillRect(-20, -20, W + 40, H + 40);
  }
  if (mode !== "home") {
    drawFoe(t);
    if (me.shield > 0) shieldArc(W / 2, H + 40, Math.min(W * 0.42, 420), t);
    if (t < lastTrail.until) glowPath(lastTrail.pts, lastTrail.col, 7, Math.min(1, (lastTrail.until - t) / 0.4));
    if (tracker.drawing) glowPath(tracker.points.map((p) => toScreen(p, m)), "#ffd682", 6);
    if (pointer) glowPath(pointer, "#ffd682", 6);
    if (cameraOn && tracker.tip) {
      const [x, y] = toScreen(tracker.tip, m);
      g.save();
      g.globalCompositeOperation = "lighter";
      g.strokeStyle = tracker.drawing ? "#ffd682" : "rgba(255,255,255,0.7)";
      g.lineWidth = 2.5;
      g.beginPath();
      g.arc(x, y, tracker.drawing ? 9 : 15, 0, Math.PI * 2);
      g.stroke();
      g.restore();
    }
    fx.draw(g, W, H);
    drawBars();
  }
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- buttons
$("btn-solo").onclick = () => modelReady && startSolo();
$("btn-host").onclick = () => modelReady && hostDuel();
$("join-form").onsubmit = (e) => {
  e.preventDefault();
  const code = $("join-code").value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!modelReady) return;
  if (code.length !== 5) { homeStatus("A room code has five letters or digits.", true); return; }
  joinDuel(code);
};
$("lobby-back").onclick = toMenu;
$("leave").onclick = toMenu;
$("to-menu").onclick = toMenu;
$("copy-link").onclick = async () => {
  const link = `${location.origin}${location.pathname}?join=${roomCode}`;
  try {
    await navigator.clipboard.writeText(link);
    $("copy-link").textContent = "Link copied";
  } catch (e) {
    $("lobby-text").textContent = link;
  }
  setTimeout(() => { $("copy-link").textContent = "Copy invite link"; }, 1600);
};
$("again").onclick = () => {
  show("result", false);
  if (mode === "solo") startSolo();
  else if (conn && conn.open) { conn.send({ type: "rematch" }); startDuel(); }
  else toMenu();
};

// ---------------------------------------------------------------- start
async function init() {
  for (const b of [$("btn-solo"), $("btn-host")]) b.disabled = true;
  requestAnimationFrame(frame);
  try {
    ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.19.2/dist/";
    ort.env.wasm.numThreads = 1;
    await model.load("models/rune_cnn_air.onnx");
    modelReady = true;
    for (const b of [$("btn-solo"), $("btn-host")]) b.disabled = false;
    homeStatus("Ready.");
  } catch (e) {
    homeStatus("The neural network could not be loaded. Reload the page.", true);
    return;
  }
  const invite = (params.get("join") || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (invite.length === 5) {
    $("join-code").value = invite;
    homeStatus(`Invite for room ${invite}. Press Join to enter.`);
  }
  if (DEBUG) debugRun();
}

// ?debug=solo | host | join (with &code=XXXXX): plays by itself so the page can be checked without a camera
function debugRun() {
  const tri = (cx, cy, r) => {
    const c = [[cx, cy - r], [cx + r, cy + r * 0.8], [cx - r, cy + r * 0.8], [cx, cy - r]], pts = [];
    for (let i = 0; i < 3; i++) for (let k = 0; k < 12; k++) pts.push([c[i][0] + ((c[i + 1][0] - c[i][0]) * k) / 12, c[i][1] + ((c[i + 1][1] - c[i][1]) * k) / 12]);
    pts.push(c[3]);
    return pts;
  };
  const report = () => {
    let el = $("debug");
    if (!el) { el = document.createElement("pre"); el.id = "debug"; el.hidden = true; document.body.append(el); }
    el.textContent = JSON.stringify({ mode, live, me: [me.hp, me.shield], foe: [foe.hp, foe.shield], stats, verdict: $("verdict").textContent, camera: cameraOn });
  };
  setInterval(report, 200);
  const code = (params.get("code") || "TEST1").toUpperCase();
  if (DEBUG === "solo") startSolo();
  if (DEBUG === "host") hostDuel(code);
  if (DEBUG === "join") setTimeout(() => joinDuel(code), 2500);
  const casts = DEBUG === "host" ? [] : [1500, 2800];
  const wait = setInterval(() => {
    if (!live) return;
    clearInterval(wait);
    for (const ms of casts) setTimeout(() => { const p = tri(W / 2, H / 2, 120); onStroke(p, p); }, ms);
  }, 100);
}

init();
