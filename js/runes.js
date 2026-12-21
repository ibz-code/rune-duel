// The rune pipeline in the browser: pinch tracking, the 28 x 28 picture and the CNN.
// Every step mirrors the Python code (src/common/runes.py and src/live/runes.py) so the
// network sees the same kind of picture it was trained on.

export const CLASSES = ["circle", "triangle", "square", "star", "zigzag", "line"];
const IMG = 28, CANVAS = 256, PAD = 0.08, THICK = 12;
const KNUCKLES = [5, 9, 13, 17];

// three-point moving average; the first and last points are kept
export function smooth(p) {
  if (p.length < 5) return p;
  const out = [p[0]];
  for (let i = 1; i < p.length - 1; i++) {
    out.push([(p[i - 1][0] + p[i][0] + p[i + 1][0]) / 3, (p[i - 1][1] + p[i][1] + p[i + 1][1]) / 3]);
  }
  out.push(p[p.length - 1]);
  return out;
}

let work = null;
function areaWeights() {
  // cv2.INTER_AREA from 256 to 28: each output pixel is the area-weighted mean of the source pixels it covers
  const s = CANVAS / IMG, w = [];
  for (let i = 0; i < IMG; i++) {
    const a = i * s, b = (i + 1) * s, row = [];
    for (let k = Math.floor(a); k < Math.ceil(b); k++) row.push([k, (Math.min(b, k + 1) - Math.max(a, k)) / s]);
    w.push(row);
  }
  return w;
}
const WEIGHTS = areaWeights();

// strokes: [[[x, y], ...], ...] in any units, y down. Returns Float32Array(784) with values 0..1.
export function toImage(strokes) {
  strokes = strokes.filter((s) => s.length);
  const out = new Float32Array(IMG * IMG);
  if (!strokes.length) return out;
  if (!work) {
    work = document.createElement("canvas");
    work.width = work.height = CANVAS;
  }
  const g = work.getContext("2d", { willReadFrequently: true });
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of strokes) for (const [x, y] of s) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  const span = Math.max(x1 - x0, y1 - y0, 1e-6);
  const scale = (CANVAS * (1 - 2 * PAD)) / span;
  const ox = (CANVAS - (x1 - x0) * scale) / 2 - x0 * scale;
  const oy = (CANVAS - (y1 - y0) * scale) / 2 - y0 * scale;
  g.fillStyle = "#000";
  g.fillRect(0, 0, CANVAS, CANVAS);
  g.strokeStyle = g.fillStyle = "#fff";
  g.lineWidth = THICK;
  g.lineCap = g.lineJoin = "round";
  for (const s of strokes) {
    const p = s.map(([x, y]) => [Math.round(x * scale + ox) + 0.5, Math.round(y * scale + oy) + 0.5]);
    g.beginPath();
    if (p.length === 1) {
      g.arc(p[0][0], p[0][1], THICK / 2, 0, Math.PI * 2);
      g.fill();
    } else {
      g.moveTo(p[0][0], p[0][1]);
      for (let i = 1; i < p.length; i++) g.lineTo(p[i][0], p[i][1]);
      g.stroke();
    }
  }
  const px = g.getImageData(0, 0, CANVAS, CANVAS).data;
  for (let r = 0; r < IMG; r++) {
    for (let c = 0; c < IMG; c++) {
      let v = 0;
      for (const [yy, wy] of WEIGHTS[r]) for (const [xx, wx] of WEIGHTS[c]) v += px[(yy * CANVAS + xx) * 4] * wy * wx;
      out[r * IMG + c] = Math.round(v) / 255;
    }
  }
  return out;
}

// Follows a pinching hand and hands back one finished stroke at a time.
// Points are in the mirrored view the player sees: x 0..1 left to right, y 0..1 top to bottom.
export class Tracker {
  constructor() {
    this.close = 0.30;   // tip distance / palm size that starts drawing
    this.open = 0.45;    // ... that stops it
    this.grace = 0.25;   // a pinch lost for less than this is a tracking glitch
    this.minPoints = 6;
    this.minSize = 0.06;
    this.maxS = 6.0;
    this.drawing = false;
    this.points = [];
    this.hand = null;
    this.pinch = null;
    this.tip = null;     // where the pen is now, drawing or not
    this.lastSeen = this.t0 = 0;
  }

  // hands: [{ name, lm: [{x, y}, ... 21] }] with x, y as fractions of the unmirrored camera frame
  measure(hands, aspect) {
    const out = {};
    for (const h of hands) {
      const p = h.lm.map((q) => [q.x * aspect, q.y]);
      let palm = 0;
      for (const k of KNUCKLES) palm += Math.hypot(p[k][0] - p[0][0], p[k][1] - p[0][1]);
      palm /= KNUCKLES.length;
      const ratio = Math.hypot(p[4][0] - p[8][0], p[4][1] - p[8][1]) / Math.max(palm, 1e-6);
      out[h.name] = { ratio, tip: [1 - (h.lm[4].x + h.lm[8].x) / 2, (h.lm[4].y + h.lm[8].y) / 2] };
    }
    return out;
  }

  finish(aspect) {
    const pts = this.points;
    this.points = [];
    this.drawing = false;
    this.hand = null;
    if (pts.length < this.minPoints) return null;
    const p = pts.map(([x, y]) => [x * aspect, y]);
    const xs = p.map((q) => q[0]), ys = p.map((q) => q[1]);
    if (Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)) < this.minSize) return null;
    return smooth(p);
  }

  // call once per camera frame; returns a finished stroke or null
  update(hands, t, aspect) {
    const seen = this.measure(hands, aspect);
    const names = Object.keys(seen);
    this.tip = names.length ? seen[this.hand && seen[this.hand] ? this.hand : names[0]].tip : null;
    if (!this.drawing) {
      for (const name of names) {
        this.pinch = seen[name].ratio;
        if (seen[name].ratio < this.close) {
          this.drawing = true;
          this.hand = name;
          this.points = [seen[name].tip];
          this.lastSeen = this.t0 = t;
          break;
        }
      }
      return null;
    }
    const h = seen[this.hand];
    if (h && h.ratio < this.open) {
      this.pinch = h.ratio;
      this.points.push(h.tip);
      this.lastSeen = t;
      return t - this.t0 > this.maxS ? this.finish(aspect) : null;
    }
    if (t - this.lastSeen > this.grace) return this.finish(aspect);
    return null;
  }
}

export class RuneModel {
  async load(url) {
    this.session = await ort.InferenceSession.create(url, { executionProviders: ["wasm"] });
    this.input = this.session.inputNames[0];
    this.output = this.session.outputNames[0];
  }

  // returns { probs, image, index, rune, conf }
  async predict(strokes) {
    const image = toImage(strokes);
    const res = await this.session.run({ [this.input]: new ort.Tensor("float32", image, [1, IMG, IMG, 1]) });
    let probs = Array.from(res[this.output].data);
    const sum = probs.reduce((a, b) => a + b, 0);
    if (Math.min(...probs) < 0 || Math.abs(sum - 1) > 1e-3) {
      const m = Math.max(...probs), e = probs.map((v) => Math.exp(v - m)), s = e.reduce((a, b) => a + b, 0);
      probs = e.map((v) => v / s);
    }
    const index = probs.indexOf(Math.max(...probs));
    return { probs, image, index, rune: CLASSES[index], conf: probs[index] };
  }
}
