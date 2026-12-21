// Rune Duel in the browser: the 3D village, three ways to play, and the rune pipeline.
// The camera picture and the hand tracking stay on this device; in a duel only small
// messages (spell name, confidence, health) go to the other player.
import { RuneModel, Tracker, CLASSES } from "./runes.js";
import { FX } from "./fx.js";
import { sound } from "./sound.js";

const MP_VERSION = "0.10.14";
const MP_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`;
const HAND_MODEL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";
const ROOM_PREFIX = "runeduel-lgu-";
const CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const THRESHOLD = 0.5;       // below this the spell fizzles
const COOLDOWN = 0.8;        // seconds between casts
const SLOW_COOLDOWN = 2.0;   // ... while slowed by frost in a duel
const ULT_WINDOW = 10;       // same rune twice within this many seconds
const ULT_RECHARGE = 12;
const MAX_SHIELD = 60;
const START = { x: 0, z: 4 };
const WALK = 4.2, RUN = 7.5;

// dmg: against monsters. duel: against another wizard (100 health).
const SPELLS = {
  triangle: { id: "fireball", name: "Fireball", kind: "attack", dmg: 30, duel: 30, splash: 3, col: "#ff7a30", text: "30 damage. Splashes onto monsters next to the target." },
  square: { id: "water", name: "Water Blast", kind: "attack", dmg: 22, duel: 22, push: 5, breaker: true, col: "#4aa3ff", text: "22 damage. Pushes monsters back and breaks a rival's shield." },
  line: { id: "frost", name: "Frost Shard", kind: "attack", dmg: 15, duel: 15, slow: 2.5, col: "#bfeaff", text: "15 damage. Slows the target for 2.5 seconds." },
  zigzag: { id: "storm", name: "Storm", kind: "attack", dmg: 18, duel: 18, area: 7, pierce: true, col: "#a08cff", text: "18 damage to every monster near the target. Goes through shields." },
  star: { id: "heal", name: "Heal", kind: "heal", amount: 25, col: "#ffe066", text: "Restores 25 health." },
  circle: { id: "shield", name: "Shield", kind: "shield", amount: 40, col: "#dcdcf2", text: "Absorbs the next 40 damage." },
};
const ULTS = {
  triangle: { id: "meteor", name: "Meteor", kind: "attack", dmg: 120, duel: 55, area: 9, col: "#ff5a22", text: "A rain of fire: 120 damage in a wide area (55 in a duel)." },
  line: { id: "zero", name: "Absolute Zero", kind: "attack", dmg: 90, duel: 40, area: 99, slow: 6, col: "#c4efff", text: "90 damage to every monster and a 6 second slow (40 in a duel)." },
  zigzag: { id: "thunder", name: "Thunder God", kind: "attack", dmg: 100, duel: 45, area: 99, pierce: true, col: "#b9a8ff", text: "100 damage to every monster, through shields (45 in a duel)." },
};
const BY_ID = {};
for (const s of [...Object.values(SPELLS), ...Object.values(ULTS)]) BY_ID[s.id] = s;

const MONSTERS = {
  slime: { name: "Slime", hp: 40, speed: 2.2, dmg: 6, reach: 1.7 },
  ghost: { name: "Ghost", hp: 25, speed: 3.2, dmg: 4, reach: 1.9 },
  yeti: { name: "Yeti", hp: 150, speed: 1.4, dmg: 14, reach: 2.4 },
  demon: { name: "Demon Lord", hp: 520, speed: 1.0, dmg: 22, reach: 3.6, boss: true },
};
const WAVES = [
  { text: "5 slimes", list: ["slime", "slime", "slime", "slime", "slime"] },
  { text: "Slimes and ghosts", list: ["slime", "ghost", "slime", "ghost", "slime", "ghost"] },
  { text: "A yeti leads them", list: ["ghost", "slime", "yeti", "slime", "ghost", "slime"] },
  { text: "The Demon Lord", list: ["slime", "demon", "ghost", "slime"] },
];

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

let world = null;
let W = 0, H = 0, dpr = 1;
let modelReady = false, cameraOn = false, handLandmarker = null, lastVideoTime = -1;
let mode = "home";               // home | story | free | duel
let live = false;                // a round is being played
let me = newWizard(), rival = null;
let enemies = [], queue = [], wave = 0, score = 0, nextWaveAt = 0;
let nextCastAt = 0, ultReadyAt = 0, prevRune = { rune: null, t: -99 };
let stats = { read: 0, fizzled: 0 };
let peer = null, conn = null, roomCode = "", hpSent = "";
let pointer = null;              // points of the stroke being drawn with mouse or touch
let lastTrail = { pts: [], col: "#fff", until: 0 };
let toastTimer = 0, bannerTimer = 0;
const hero = { x: START.x, z: START.z, yaw: Math.PI, want: Math.PI, faceUntil: 0 };
const keys = new Set();
let posSentAt = 0;

function newWizard(hp = 100) {
  return { hp, max: hp, shield: 0, slowUntil: 0 };
}
// the game clock stops while the game is paused
let paused = false, pausedAt = 0, clockOffset = 0;
const now = () => (paused ? pausedAt : performance.now() / 1000 - clockOffset);
const power = (conf) => (conf >= 0.9 ? 1.3 : conf >= 0.75 ? 1.15 : 1);

// ---------------------------------------------------------------- where things are on screen
// the same places as points in the 3D world
const HOOKS = { flash: (col, amount) => fx.flashScreen(col, amount), shake: (v) => { fx.shake = Math.max(fx.shake, v); } };
const staff = () => ({ x: hero.x + Math.sin(hero.yaw) * 0.5, y: 1.9, z: hero.z + Math.cos(hero.yaw) * 0.5 });
const chest = (e) => ({ x: e.actor.group.position.x, y: e.actor.height * 0.55 + (e.actor.info.fly || 0), z: e.actor.group.position.z });
// with nothing to aim at, a spell lands where the wizard is facing
const ahead = () => ({ x: hero.x + Math.sin(hero.yaw) * 11, y: 1.6, z: hero.z + Math.cos(hero.yaw) * 11 });

function heroPoint() {
  return world ? world.project(hero.x + 0.4, 2.0, hero.z - 0.3) : [W / 2, H * 0.8, 60];
}
function pointOf(e) {
  if (!world) return [W / 2, H * 0.3, 40];
  const a = e.actor;
  return world.project(a.group.position.x, a.height * 0.55 + (a.info.fly || 0), a.group.position.z);
}
function aimPoint() {
  return world ? world.project(hero.x, 1.2, hero.z - 13) : [W / 2, H * 0.35, 40];
}
const fxScale = (p) => Math.max(0.3, Math.min(1, p[2] / 75));
const alive = () => enemies.filter((e) => e.hp > 0);
function nearest() {
  let best = null;
  const far = (e) => Math.hypot(e.actor.group.position.x - hero.x, e.actor.group.position.z - hero.z);
  for (const e of alive()) if (!best || far(e) < far(best)) best = e;
  return best;
}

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

$("legend").innerHTML = CLASSES.map((r, i) => {
  const s = SPELLS[r];
  return `<div class="slot"><b>${i + 1}</b><svg viewBox="0 0 32 32" fill="none" stroke="${s.col}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="${ICONS[r]}"/></svg><strong>${s.name}</strong><small>${r}</small></div>`;
}).join("");
$("probs").innerHTML = CLASSES.map((r) => `<div class="prob" data-r="${r}"><span>${r}</span><i><b style="width:0"></b></i></div>`).join("");

const bookRow = (r, s, twice) => `<div class="spell"><div class="${twice ? "twice" : ""}"><svg viewBox="0 0 32 32" fill="none" stroke="${s.col}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="${ICONS[r]}"/></svg></div><div><strong style="color:${s.col}">${s.name} <small style="color:#cdc8e0;font-weight:500">${r}${twice ? ", twice" : ""}</small></strong><span>${s.text}</span></div></div>`;
$("book-spells").innerHTML = CLASSES.map((r) => bookRow(r, SPELLS[r], false)).join("");
$("book-ults").innerHTML = Object.keys(ULTS).map((r) => bookRow(r, ULTS[r], true)).join("");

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
function banner(title, sub = "", life = 2.4) {
  $("banner-title").textContent = title;
  $("banner-sub").textContent = sub;
  $("banner").classList.add("show");
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => $("banner").classList.remove("show"), life * 1000);
}

function drawBars() {
  const set = (who, w) => {
    $(who + "-hp").style.transform = `scaleX(${Math.max(0, w.hp) / w.max})`;
    $(who + "-shield").style.width = `${Math.min(100, (w.shield / w.max) * 100)}%`;
    $(who + "-num").textContent = `${Math.ceil(Math.max(0, w.hp))} / ${w.max}${w.shield > 0 ? "  +" + Math.ceil(w.shield) : ""}`;
  };
  set("me", me);
  const t = now();
  $("me-note").textContent = t < me.slowUntil ? "Slowed" : mode === "free" ? "" : t < ultReadyAt ? "Ultimate recharging" : "Ultimate ready";
  const boss = mode === "duel" ? rival : alive().find((e) => e.boss);
  show("foe", !!boss);
  if (boss) {
    $("foe-name").textContent = boss.name;
    $("foe-note").textContent = t < boss.slowUntil ? "Slowed" : "";
    set("foe", boss);
  }
  show("wave", mode !== "duel");
  if (mode === "story") {
    $("wave-title").textContent = `Wave ${Math.min(wave, WAVES.length)} / ${WAVES.length}`;
    $("wave-sub").textContent = score;
  } else if (mode === "free") {
    $("wave-title").textContent = "Free Cast";
    $("wave-sub").textContent = `${stats.read - stats.fizzled} / ${stats.read}`;
  }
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
  if (!modelReady || !live || paused) return;
  const r = await model.predict([stroke]);
  if (!live) return;
  showInsight(r);
  stats.read++;
  const t = now();
  if (r.conf < THRESHOLD) {
    stats.fizzled++;
    prevRune = { rune: null, t: -99 };
    lastTrail = { pts: screen, col: "#888", until: t + 0.5 };
    toast("Fizzle", "#d0cbe0", "The network was not sure. Draw it again.");
    sound.play("fizzle");
    return;
  }
  if (mode !== "free" && t < nextCastAt) {
    lastTrail = { pts: screen, col: "#888", until: t + 0.4 };
    toast("Too soon", "#d0cbe0", "", 0.7);
    return;
  }
  let spell = SPELLS[r.rune], ult = false;
  if (ULTS[r.rune] && prevRune.rune === r.rune && t - prevRune.t <= ULT_WINDOW && (mode === "free" || t >= ultReadyAt)) {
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
  toast(ult ? `Ultimate: ${spell.name}!` : spell.name, spell.col, `${p >= 1.3 ? "Perfect" : p > 1 ? "Good" : "OK"} ${pct}%  ·  power x${p}`);
  castMine(spell, r.conf, ult);
}

// ---------------------------------------------------------------- rules
function hurtWizard(target, spell, p) {
  let dmg = Math.round(spell.duel * p);
  if (target.shield > 0 && !spell.pierce) {
    const eaten = Math.min(target.shield, spell.breaker ? dmg * 2 : dmg);
    target.shield -= eaten;
    dmg -= spell.breaker ? Math.round(eaten / 2) : eaten;
  }
  target.hp = Math.max(0, target.hp - Math.max(0, dmg));
  if (spell.slow) target.slowUntil = now() + spell.slow;
}

function hurtMe(dmg) {
  const eaten = Math.min(me.shield, dmg);
  me.shield -= eaten;
  me.hp = Math.max(0, me.hp - (dmg - eaten));
  fx.hurt = 0.6;
  fx.shake = Math.max(fx.shake, 0.4);
  sound.play("hurt");
  if (world && world.hero) world.hero.act("hit");
  if (me.hp <= 0) finish(false);
}

function hurtMonster(e, dmg, spell) {
  if (e.hp <= 0) return;
  e.hp = Math.max(0, e.hp - dmg);
  if (spell.slow) e.slowUntil = now() + spell.slow;
  if (spell.push && !e.boss) e.actor.group.position.z -= spell.push;
  if (e.hp > 0) {
    e.actor.act("hit");
    return;
  }
  score += e.max;
  sound.play("kill");
  e.actor.act("death");
  world.burst(chest(e), 0xffd682, 60, 7, 0.9, 0.5);
  setTimeout(() => {
    e.actor.remove();
    enemies = enemies.filter((x) => x !== e);
  }, 1500);
}

function landOnMonsters(target, spell, p) {
  const dmg = Math.round(spell.dmg * p);
  const at = target ? target.actor.group.position : ahead();
  for (const e of alive()) {
    const d = Math.hypot(e.actor.group.position.x - at.x, e.actor.group.position.z - at.z);
    if (e === target || (spell.area && d <= spell.area)) hurtMonster(e, dmg, spell);
    else if (spell.splash && d <= spell.splash) hurtMonster(e, Math.round(dmg * 0.5), spell);
  }
}

function castMine(spell, conf, ult) {
  const p = power(conf);
  if (world && world.hero) world.hero.act("attack");
  sound.play(spell.id);
  if (world && (ult || spell.id === "storm")) world.mood(ult ? 1 : 0.6, ult ? 2.2 : 1.2);
  if (spell.kind === "attack") {
    const target = mode === "duel" ? rival : nearest();
    let to = target ? chest(target) : ahead();
    if (!target) to = world.firstHit(staff(), to) || to;
    hero.want = hero.yaw = Math.atan2(to.x - hero.x, to.z - hero.z);
    hero.faceUntil = now() + 1.2;
    world.castSpell(spell.id, staff(), to, spell.col, () => {
      if (!live) return;
      if (mode === "duel") rival.actor.act("hit");
      else landOnMonsters(target, spell, p);
    }, HOOKS);
  } else {
    if (spell.kind === "heal") me.hp = Math.min(me.max, me.hp + Math.round(spell.amount * p));
    if (spell.kind === "shield") me.shield = Math.min(MAX_SHIELD, me.shield + Math.round(spell.amount * p));
    world.castSpell(spell.id, { x: hero.x, y: 1.2, z: hero.z }, { x: hero.x, y: 1.2, z: hero.z }, spell.col, null, HOOKS);
  }
  send({ type: "cast", spell: spell.id, conf: Math.round(conf * 100) / 100, ult });
  sendHp();
}

// a spell from the other player in a duel
function castRival(spell, conf, ult) {
  const p = power(conf), from = chest(rival);
  rival.actor.act("attack");
  sound.play(spell.id);
  if (world && (ult || spell.id === "storm")) world.mood(ult ? 1 : 0.6, ult ? 2.2 : 1.2);
  if (spell.kind === "attack") {
    world.castSpell(spell.id, from, { x: hero.x, y: 1.2, z: hero.z }, spell.col, () => {
      if (!live) return;
      hurtWizard(me, spell, p);
      sound.play("hurt");
      fx.hurt = 0.6;
      fx.shake = Math.max(fx.shake, 0.4);
      world.hero.act("hit");
      sendHp();
      if (me.hp <= 0) finish(false);
    }, HOOKS);
  } else {
    world.castSpell(spell.id, from, from, spell.col, null, HOOKS);
  }
}

// ---------------------------------------------------------------- adventure
function clearMonsters() {
  for (const e of enemies) e.actor.remove();
  enemies = [];
  queue = [];
  if (rival) { rival.actor.remove(); rival = null; }
}

function startStory() {
  mode = "story";
  me = newWizard();
  stats = { read: 0, fizzled: 0 };
  score = 0;
  wave = 0;
  nextWaveAt = now() + 0.8;
  begin();
}

function startWave() {
  const w = WAVES[wave++];
  banner(`Wave ${wave}`, w.text);
  sound.play("wave");
  const t = now();
  queue = w.list.map((kind, i) => ({ kind, at: t + 1.2 + i * (kind === "demon" ? 2.6 : 1.9) }));
}

function spawnMonster(kind) {
  const info = MONSTERS[kind], x = (Math.random() - 0.5) * 3.2;
  const actor = world.spawn(kind, x, -46 - Math.random() * 4, 0);
  actor.setBase("walk");
  enemies.push({ kind, name: info.name, boss: !!info.boss, actor, hp: info.hp, max: info.hp, shield: 0, slowUntil: 0, attackAt: 0, info });
  if (info.boss) banner("The Demon Lord", "Ultimates hit hardest", 2.6);
}

function storyTick(t, dt) {
  if (nextWaveAt && t >= nextWaveAt) {
    nextWaveAt = 0;
    startWave();
  }
  while (queue.length && t >= queue[0].at) spawnMonster(queue.shift().kind);
  for (const e of alive()) {
    const pos = e.actor.group.position, dx = hero.x - pos.x, dz = hero.z - pos.z, d = Math.hypot(dx, dz);
    e.actor.group.rotation.y = Math.atan2(dx, dz);
    if (d > e.info.reach) {
      const step = Math.min(d - e.info.reach, e.info.speed * (t < e.slowUntil ? 0.35 : 1) * dt);
      pos.x += (dx / d) * step;
      pos.z += (dz / d) * step;
      e.actor.setBase("walk");
    } else {
      e.actor.setBase("idle");
      if (t >= e.attackAt) {
        e.attackAt = t + (t < e.slowUntil ? 3.2 : 1.8);
        e.actor.act("attack");
        setTimeout(() => {
          const p = e.actor.group.position;
          if (live && e.hp > 0 && Math.hypot(hero.x - p.x, hero.z - p.z) <= e.info.reach + 1.2) hurtMe(e.info.dmg);
        }, 380);
      }
    }
  }
  if (!nextWaveAt && !queue.length && !alive().length) {
    if (wave >= WAVES.length) finish(true);
    else {
      me.hp = Math.min(me.max, me.hp + 15);
      nextWaveAt = t + 2.6;
      toast("Wave cleared", "#ffd682", "+15 health", 1.8);
    }
  }
}

function startFree() {
  mode = "free";
  me = newWizard();
  stats = { read: 0, fizzled: 0 };
  begin();
  banner("Free Cast", "No enemies, no cooldowns");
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
    : kind === "unavailable-id" ? "That room code is taken. Create the room again."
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
  if (mode !== "duel") return;
  const key = `${Math.round(me.hp)}|${Math.round(me.shield)}|${me.slowUntil > now() ? 1 : 0}`;
  if (key === hpSent) return;
  hpSent = key;
  send({ type: "hp", hp: Math.round(me.hp), shield: Math.round(me.shield), slow: Math.max(0, Math.round((me.slowUntil - now()) * 10) / 10) });
}

function startDuel() {
  mode = "duel";
  clearMonsters();
  me = newWizard();
  stats = { read: 0, fizzled: 0 };
  hpSent = "";
  const actor = world.spawn("wizard", 0, -7, 0);
  actor.tint("#c58cff");
  rival = { name: "Rival Wizard", actor, hp: 100, max: 100, shield: 0, slowUntil: 0 };
  begin(true);
  banner("Duel", "First wizard to zero loses");
}

// everything from the other player is checked before it is used
function onMessage(m) {
  if (!m || typeof m !== "object" || mode !== "duel" || !rival) return;
  if (m.type === "cast" && live) {
    const spell = typeof m.spell === "string" && Object.prototype.hasOwnProperty.call(BY_ID, m.spell) ? BY_ID[m.spell] : null;
    const conf = Number(m.conf);
    if (!spell || !(conf >= THRESHOLD && conf <= 1)) return;
    castRival(spell, conf, m.ult === true);
  } else if (m.type === "hp") {
    const hp = Number(m.hp), shield = Number(m.shield), slow = Number(m.slow);
    if (!(hp >= 0 && hp <= 100)) return;
    rival.hp = hp;
    rival.shield = shield >= 0 && shield <= MAX_SHIELD ? shield : 0;
    rival.slowUntil = slow > 0 && slow <= 10 ? now() + slow : 0;
    if (hp <= 0 && live) finish(true);
  } else if (m.type === "pos") {
    // the other wizard is shown mirrored, on the far side of the road
    const x = Number(m.x), z = Number(m.z);
    if (!(Math.abs(x) <= 6.5 && z >= 0.5 && z <= 7.5)) return;
    const p = rival.actor.group.position, nx = -x, nz = -7 - (z - START.z);
    rival.actor.setBase(Math.hypot(nx - p.x, nz - p.z) > 0.02 ? "walk" : "idle");
    p.set(nx, 0, nz);
  } else if (m.type === "rematch" && !live) {
    show("result", false);
    startDuel();
  }
}

// ---------------------------------------------------------------- rounds
function begin(keepRival = false) {
  if (!keepRival) clearMonsters();
  live = true;
  nextCastAt = ultReadyAt = 0;
  prevRune = { rune: null, t: -99 };
  Object.assign(hero, { x: START.x, z: START.z, yaw: Math.PI, want: Math.PI, faceUntil: 0 });
  if (world) world.rebuildVillage();
  keys.clear();
  if (world && world.hero) {
    world.hero.dead = false;
    world.hero.busy = 0;
    world.hero.play(world.hero.info.idle, true);
  }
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
  const line = `Runes read: ${stats.read - stats.fizzled} of ${stats.read}.`;
  if (mode === "story") {
    $("result-title").textContent = won ? "Victory" : "You fell";
    $("result-text").textContent = `${won ? "The village is safe." : `You reached wave ${wave} of ${WAVES.length}.`} Score ${score}. ${line}`;
  } else {
    $("result-title").textContent = won ? "Victory" : "Defeat";
    $("result-text").textContent = `${why ? why + " " : ""}${line}`;
  }
  if (world) {
    if (!won) world.hero.act("death");
    else if (rival) rival.actor.act("death");
  }
  sound.play(won ? "victory" : "defeat");
  $("again").textContent = mode === "duel" ? "Rematch" : "Play again";
  $("again").disabled = mode === "duel" && !(conn && conn.open);
  fx.flashScreen(won ? "#ffe9b0" : "#ff5050", 0.5);
  setTimeout(() => show("result", true), 1300);
}

// ---------------------------------------------------------------- pause and spellbook
// A duel cannot stop for one player, so there the menus open over a game that keeps running.
function setPaused(on) {
  const stop = on && mode !== "duel";
  if (stop && !paused) {
    pausedAt = performance.now() / 1000 - clockOffset;
    paused = true;
  } else if (!on && paused) {
    paused = false;
    clockOffset = performance.now() / 1000 - pausedAt;
  }
  keys.clear();
  joy.x = joy.y = 0;
}
function openPause() {
  if (mode === "home" || !live) return;
  setPaused(true);
  $("pause-text").textContent = mode === "duel" ? "The duel keeps running while this menu is open." : "The game is waiting for you.";
  show("pause", true);
}
function closePause() {
  show("pause", false);
  if ($("book").hidden) setPaused(false);
}
function openBook() {
  if (mode !== "home" && live) setPaused(true);
  show("book", true);
}
function closeBook() {
  show("book", false);
  if ($("pause").hidden) setPaused(false);
}

function toMenu() {
  show("pause", false);
  show("book", false);
  setPaused(false);
  live = false;
  mode = "home";
  closeNet();
  clearMonsters();
  show("hud", false);
  show("lobby", false);
  show("result", false);
  show("home", true);
  homeStatus(modelReady ? "Ready." : "Loading...");
  if (params.has("join")) history.replaceState(null, "", location.pathname);
}

// ---------------------------------------------------------------- camera and hand tracking
async function startCamera() {
  if (cameraOn) {
    inputStatus(isTouch() ? "Camera on. Pinch, or draw with a finger." : "Camera on. Pinch to draw.", "on");
    return;
  }
  inputStatus(isTouch() ? "Draw a rune with a finger" : "Mouse mode: hold and draw", "");
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    inputStatus(isTouch() ? "No camera. Draw with a finger." : "No camera. Hold the mouse and draw.", "bad");
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" }, audio: false });
    video.srcObject = stream;
    await video.play();
    $("camera-box").classList.add("on");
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
    inputStatus(isTouch() ? "Camera on. Pinch, or draw with a finger." : "Camera on. Pinch to draw.", "on");
  } catch (e) {
    inputStatus(isTouch() ? "No camera. Draw with a finger." : "No camera. Hold the mouse and draw.", "bad");
  }
}

// a point of the mirrored camera picture -> the same place on the whole screen
const toScreen = (p) => [p[0] * W, p[1] * H];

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
  const aspect = (video.videoWidth || 640) / (video.videoHeight || 480);
  const drawn = tracker.drawing ? tracker.points.slice() : null;
  const stroke = tracker.update(hands, t, aspect);
  if (stroke && drawn) onStroke(stroke, drawn.map(toScreen));
}

// ---------------------------------------------------------------- walking
window.addEventListener("keydown", (e) => {
  if (e.target === $("join-code")) return;
  const k = e.key.toLowerCase();
  if (["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright", "shift"].includes(k)) {
    keys.add(k);
    if (k.startsWith("arrow")) e.preventDefault();
  }
});
window.addEventListener("keyup", (e) => keys.delete(e.key.toLowerCase()));
window.addEventListener("blur", () => keys.clear());

// the on-screen stick for phones and tablets: drag the knob to walk, push it to the edge to run
const joy = { x: 0, y: 0, id: null };
const isTouch = () => document.body.classList.contains("touch");
if (window.matchMedia("(pointer: coarse)").matches || navigator.maxTouchPoints > 0) document.body.classList.add("touch");
window.addEventListener("touchstart", () => document.body.classList.add("touch"), { once: true, passive: true });
{
  const stick = $("stick"), knob = stick.querySelector("i");
  const place = (e) => {
    const r = stick.getBoundingClientRect(), reach = r.width / 2 - 20;
    let x = e.clientX - (r.left + r.width / 2), y = e.clientY - (r.top + r.height / 2);
    const len = Math.hypot(x, y);
    if (len > reach) { x *= reach / len; y *= reach / len; }
    joy.x = x / reach;
    joy.y = y / reach;
    knob.style.transform = `translate(${x}px, ${y}px)`;
  };
  const release = (e) => {
    if (e.pointerId !== joy.id) return;
    joy.id = null;
    joy.x = joy.y = 0;
    knob.style.transform = "";
  };
  stick.addEventListener("pointerdown", (e) => {
    joy.id = e.pointerId;
    stick.setPointerCapture(e.pointerId);
    place(e);
    e.preventDefault();
  });
  stick.addEventListener("pointermove", (e) => { if (e.pointerId === joy.id) place(e); });
  stick.addEventListener("pointerup", release);
  stick.addEventListener("pointercancel", release);
}

function moveHero(t, dt) {
  const a = world.hero;
  if (!a) return;
  let dx = (keys.has("d") || keys.has("arrowright") ? 1 : 0) - (keys.has("a") || keys.has("arrowleft") ? 1 : 0);
  let dz = (keys.has("s") || keys.has("arrowdown") ? 1 : 0) - (keys.has("w") || keys.has("arrowup") ? 1 : 0);
  let run = keys.has("shift");
  const push = Math.hypot(joy.x, joy.y);
  if (!dx && !dz && push > 0.18) {
    dx = joy.x;
    dz = joy.y;
    run = push > 0.9;
  }
  const moving = live && !paused && (dx || dz) && !a.dead;
  if (moving) {
    const len = Math.hypot(dx, dz), step = (run ? RUN : WALK) * (t < me.slowUntil ? 0.5 : 1) * dt;
    dx /= len;
    dz /= len;
    const duel = mode === "duel";
    const clampX = (v) => Math.max(duel ? -6 : -30, Math.min(duel ? 6 : 30, v));
    const clampZ = (v) => Math.max(duel ? 1 : -64, Math.min(duel ? 7 : 11, v));
    const nx = clampX(hero.x + dx * step), nz = clampZ(hero.z + dz * step);
    if (!world.blocked(nx, hero.z)) hero.x = nx;
    if (!world.blocked(hero.x, nz)) hero.z = nz;
    if (t > hero.faceUntil) hero.want = Math.atan2(dx, dz);
    a.setBase(run ? "run" : "walk");
  } else {
    a.setBase("idle");
  }
  let turn = hero.want - hero.yaw;
  turn = Math.atan2(Math.sin(turn), Math.cos(turn));
  hero.yaw += turn * Math.min(1, dt * 10);
  a.group.position.set(hero.x, 0, hero.z);
  a.group.rotation.y = hero.yaw;
  if (mode === "duel" && live && t - posSentAt > 0.1) {
    posSentAt = t;
    send({ type: "pos", x: Math.round(hero.x * 100) / 100, z: Math.round(hero.z * 100) / 100 });
  }
}

// ---------------------------------------------------------------- mouse and touch
// One finger (or the mouse) draws at a time; another finger can hold the walking stick meanwhile.
let pointerId = null;
stage.addEventListener("pointerdown", (e) => {
  if (!live || paused || pointer) return;
  if (e.pointerType === "touch") document.body.classList.add("touch");
  pointer = [[e.clientX, e.clientY]];
  pointerId = e.pointerId;
  stage.setPointerCapture(e.pointerId);
  e.preventDefault();
});
stage.addEventListener("pointermove", (e) => {
  if (!pointer || e.pointerId !== pointerId) return;
  const last = pointer[pointer.length - 1];
  if (Math.hypot(e.clientX - last[0], e.clientY - last[1]) >= 3) pointer.push([e.clientX, e.clientY]);
});
function endPointer(e) {
  if (!pointer || e.pointerId !== pointerId) return;
  const pts = pointer;
  pointer = null;
  if (pts.length < 6) return;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  if (Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < 40) return;
  $("draw-tip").hidden = true;
  onStroke(pts, pts);
}
stage.addEventListener("pointerup", endPointer);
stage.addEventListener("pointercancel", (e) => { if (e.pointerId === pointerId) pointer = null; });
stage.addEventListener("contextmenu", (e) => e.preventDefault());
// stop a double tap or a two-finger pinch from zooming the page in the middle of a game
document.addEventListener("gesturestart", (e) => e.preventDefault());
document.addEventListener("dblclick", (e) => { if (mode !== "home") e.preventDefault(); });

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

function shieldRing(p, radius, t) {
  g.save();
  g.globalCompositeOperation = "lighter";
  g.strokeStyle = "#dcdcf2";
  g.lineWidth = 4;
  g.globalAlpha = 0.55 + 0.2 * Math.sin(t * 5);
  g.setLineDash([16, 9]);
  g.lineDashOffset = -t * 40;
  g.beginPath();
  g.ellipse(p[0], p[1], radius, radius * 1.15, 0, 0, Math.PI * 2);
  g.stroke();
  g.restore();
}

// small health bars over the monsters
function monsterBars(t) {
  for (const e of alive()) {
    if (e.boss) continue;
    const a = e.actor, p = world.project(a.group.position.x, a.height + (a.info.fly || 0) + 0.35, a.group.position.z);
    if (!p[3]) continue;
    const w = Math.max(26, p[2] * 1.2), h = Math.max(4, p[2] * 0.11);
    g.fillStyle = "rgba(20,10,18,0.8)";
    g.fillRect(p[0] - w / 2 - 1, p[1] - 1, w + 2, h + 2);
    g.fillStyle = t < e.slowUntil ? "#8fd8ff" : "#e63946";
    g.fillRect(p[0] - w / 2, p[1], w * (e.hp / e.max), h);
  }
}

let lastFrame = now();
function frame() {
  const t = now(), dt = Math.max(0, Math.min(0.05, t - lastFrame));
  lastFrame = t;
  if (!paused) trackHands(t);
  if (live && mode === "story") storyTick(t, dt);
  fx.update(dt);
  if (world) {
    if (mode !== "home") moveHero(t, dt);
    world.render(dt, { home: mode === "home", shake: fx.shake, focus: hero });
  }

  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, W, H);
  if (mode !== "home") {
    if (world) {
      if (mode === "story") monsterBars(t);
      if (me.shield > 0) { const p = world.project(hero.x, 1.1, hero.z); shieldRing(p, p[2] * 1.1, t); }
      if (rival && rival.shield > 0) { const p = pointOf(rival); shieldRing(p, p[2] * 1.1, t); }
    }
    if (t < lastTrail.until) glowPath(lastTrail.pts, lastTrail.col, 7, Math.min(1, (lastTrail.until - t) / 0.4));
    if (tracker.drawing) glowPath(tracker.points.map(toScreen), "#ffd682", 6);
    if (pointer) glowPath(pointer, "#ffd682", 6);
    if (cameraOn && tracker.tip) {
      const [x, y] = toScreen(tracker.tip);
      g.save();
      g.globalCompositeOperation = "lighter";
      g.strokeStyle = tracker.drawing ? "#ffd682" : "rgba(255,255,255,0.8)";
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
const ready = () => modelReady && world && world.hero;
$("btn-story").onclick = () => ready() && startStory();
$("btn-free").onclick = () => ready() && startFree();
$("btn-host").onclick = () => ready() && hostDuel();
$("join-form").onsubmit = (e) => {
  e.preventDefault();
  const code = $("join-code").value.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!ready()) return;
  if (code.length !== 5) { homeStatus("A room code has five letters or digits.", true); return; }
  joinDuel(code);
};
$("sound").onclick = () => { $("sound").textContent = sound.toggle() ? "Sound on" : "Sound off"; };
for (const b of document.querySelectorAll("button")) b.addEventListener("click", () => sound.play("click"));
$("pause-btn").onclick = openPause;
$("resume").onclick = closePause;
$("book-btn").onclick = openBook;
$("home-book").onclick = openBook;
$("pause-book").onclick = openBook;
$("book-close").onclick = closeBook;
window.addEventListener("keydown", (e) => {
  if (e.target === $("join-code")) return;
  const k = e.key.toLowerCase();
  if (k === "b") { if ($("book").hidden) openBook(); else closeBook(); }
  if (k === "escape") {
    if (!$("book").hidden) closeBook();
    else if (!$("pause").hidden) closePause();
    else openPause();
  }
});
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
  if (mode === "story") startStory();
  else if (mode === "free") startFree();
  else if (conn && conn.open) { conn.send({ type: "rematch" }); startDuel(); }
  else toMenu();
};
window.addEventListener("keydown", (e) => {
  if (mode !== "home" || !ready() || e.target === $("join-code") || !$("book").hidden) return;
  if (e.key === "1") startStory();
  if (e.key === "2") startFree();
  if (e.key === "3") hostDuel();
});

// ---------------------------------------------------------------- start
async function init() {
  const buttons = [$("btn-story"), $("btn-free"), $("btn-host")];
  for (const b of buttons) b.disabled = true;
  try {
    const { World } = await import("./world.js");
    world = new World($("world"));
  } catch (e) {
    homeStatus("This browser could not start 3D graphics (WebGL). Try Chrome or Edge on a laptop.", true);
    return;
  }
  requestAnimationFrame(frame);
  try {
    homeStatus("Loading the village and the neural network...");
    ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.19.2/dist/";
    ort.env.wasm.numThreads = 1;
    await Promise.all([model.load("models/rune_cnn_air.onnx"), world.load("models3d/")]);
    modelReady = true;
    for (const b of buttons) b.disabled = false;
    homeStatus("Ready.");
  } catch (e) {
    homeStatus("The game could not be loaded. Reload the page.", true);
    return;
  }
  const invite = (params.get("join") || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (invite.length === 5) {
    $("join-code").value = invite;
    homeStatus(`Invite for room ${invite}. Press Join to enter.`);
  }
  if (DEBUG) debugRun();
}

// ?debug=story | free | host | join (with &code=XXXXX): plays by itself so the page can be checked without a camera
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
    el.textContent = JSON.stringify({ status: $("input-text").textContent, touch: document.body.classList.contains("touch"), paused, clock: Math.round(now() * 10) / 10, hero: [Math.round(hero.x * 10) / 10, Math.round(hero.z * 10) / 10], mode, live, me: [me.hp, me.shield], rival: rival && [rival.hp, rival.shield], enemies: enemies.map((e) => [e.kind, e.hp, Math.round(e.actor.group.position.z)]), wave, score, stats, verdict: $("verdict").textContent, camera: cameraOn });
  };
  setInterval(report, 200);
  const code = (params.get("code") || "TEST1").toUpperCase();
  if (DEBUG === "story") { startStory(); keys.add("a"); keys.add("w"); setTimeout(() => keys.clear(), 1500); }
  if (DEBUG === "free") { startFree(); Object.assign(hero, { x: -3, z: -3, yaw: -Math.PI / 2, want: -Math.PI / 2 }); }
  if (DEBUG === "pause") { startStory(); setTimeout(openPause, 5000); }
  if (DEBUG === "book") { startStory(); setTimeout(openBook, 5000); }
  if (DEBUG === "host") hostDuel(code);
  if (DEBUG === "join") setTimeout(() => joinDuel(code), 2500);
  const casts = DEBUG === "host" ? [] : DEBUG === "story" ? [7000, 9000, 14000] : [1500, 2800];
  const wait = setInterval(() => {
    if (!live) return;
    clearInterval(wait);
    for (const ms of casts) setTimeout(() => { const p = tri(W / 2, H / 2, 120); onStroke(p, p); }, ms);
  }, 100);
}

init();
