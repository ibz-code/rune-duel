// The 3D village: the same look as the desktop game (voxel houses, low-poly trees, a meadow
// of grass, the dirt road) and the same character models, drawn with Three.js.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";

const V = 0.5;   // size of one house brick
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (list) => list[Math.floor(Math.random() * list.length)];

// name -> file, height in metres, and which clips to use
const MODELS = {
  wizard: { file: "hero_wizard.glb", height: 2.0, idle: "Idle", attack: ["Spell1", "Spell2"], hit: "RecieveHit", death: "Death", walk: "Walk", run: "Run" },
  slime: { file: "slime.glb", height: 1.3, idle: "Idle", attack: ["Bite_Front"], hit: "HitRecieve", death: "Death", walk: "Walk" },
  ghost: { file: "ghost.glb", height: 1.7, fly: 1.3, idle: "Flying_Idle", attack: ["Headbutt"], hit: "HitReact", death: "Death", walk: "Fast_Flying" },
  yeti: { file: "yeti.glb", height: 2.8, idle: "Idle", attack: ["Attack"], hit: "HitRecieve", death: "Death", walk: "Walk" },
  demon: { file: "demon.glb", height: 4.6, idle: "Idle", attack: ["Punch"], hit: "HitReact", death: "Death", walk: "Walk" },
};

function seeded(seed) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296;
  };
}

class Actor {
  constructor(world, kind, source) {
    this.world = world;
    this.kind = kind;
    this.info = MODELS[kind];
    this.group = new THREE.Group();
    this.height = this.info.height;
    this.busy = 0;
    this.base = this.info.idle;
    this.spell = 0;
    this.dead = false;
    if (source) {
      const model = SkeletonUtils.clone(source.scene);
      const box = new THREE.Box3(), p = new THREE.Vector3();
      let bones = 0;
      model.updateMatrixWorld(true);
      model.traverse((o) => {
        if (o.isBone) { box.expandByPoint(o.getWorldPosition(p)); bones++; }
        if (o.isMesh) { o.castShadow = true; o.frustumCulled = false; o.material = o.material.clone(); }
      });
      if (!bones) box.setFromObject(model);
      const s = this.height / (Math.max(0.0001, box.max.y - box.min.y) * 1.1);
      model.scale.setScalar(s);
      model.position.y = -box.min.y * s + (this.info.fly || 0);
      this.model = model;
      this.group.add(model);
      this.mixer = new THREE.AnimationMixer(model);
      this.clips = {};
      for (const clip of source.animations) this.clips[clip.name.split("|").pop()] = this.mixer.clipAction(clip);
      this.play(this.base, true);
    } else {
      // no model file: a simple figure so the game still runs
      const body = new THREE.Mesh(new THREE.CapsuleGeometry(this.height * 0.2, this.height * 0.5, 4, 10), new THREE.MeshLambertMaterial({ color: kind === "wizard" ? 0x3b4fb0 : 0x7fbf5a }));
      body.position.y = this.height * 0.5 + (this.info.fly || 0);
      body.castShadow = true;
      this.model = body;
      this.group.add(body);
    }
    world.scene.add(this.group);
    world.actors.add(this);
  }

  tint(hex) {
    this.model.traverse((o) => { if (o.isMesh) o.material.color.multiply(new THREE.Color(hex)); });
  }

  play(name, loop = false, speed = 1) {
    if (!this.clips || !this.clips[name]) return 0;
    const next = this.clips[name];
    if (this.current === next && loop) return 0;
    next.reset();
    next.setLoop(loop ? THREE.LoopRepeat : THREE.LoopOnce, loop ? Infinity : 1);
    next.clampWhenFinished = !loop;
    next.timeScale = speed;
    if (this.current && this.current !== next) next.crossFadeFrom(this.current, 0.12, false);
    next.play();
    this.current = next;
    return next.getClip().duration / speed;
  }

  // a one-off action, then back to idle or walking
  act(what) {
    if (this.dead) return;
    const name = what === "attack" ? this.info.attack[this.spell++ % this.info.attack.length] : this.info[what];
    if (what === "death") {
      this.dead = true;
      this.play(name, false, 1.2);
      this.busy = Infinity;
      return;
    }
    this.busy = this.play(name, false, what === "attack" ? 1.7 : 1.6);
  }

  setBase(what) {
    const name = this.info[what];
    if (this.base === name) return;
    this.base = name;
    if (this.busy <= 0 && !this.dead) this.play(name, true, what === "idle" ? 1 : 1.3);
  }

  update(dt) {
    if (this.mixer) this.mixer.update(dt);
    if (this.busy > 0 && this.busy !== Infinity) {
      this.busy -= dt;
      if (this.busy <= 0) this.play(this.base, true, this.base === this.info.idle ? 1 : 1.3);
    }
  }

  remove() {
    this.world.scene.remove(this.group);
    this.world.actors.delete(this);
  }
}

export class World {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(1.5, window.devicePixelRatio || 1));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(52, 1, 0.1, 600);
    this.actors = new Set();
    this.sources = {};
    this.flashes = [];
    this.time = { value: 0 };
    this.moodNow = 0;
    this.moodWant = 0;
    this.moodUntil = 0;
    this.footprints = [];
    this.small = Math.min(window.innerWidth, window.innerHeight) < 700;
    this.sky();
    this.lights();
    this.ground();
    this.village();
    this.trees();
    this.meadow();
    this.resize();
    window.addEventListener("resize", () => this.resize());
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.fov = w < h ? 72 : 52;
    this.camera.updateProjectionMatrix();
  }

  sky() {
    const c = document.createElement("canvas");
    c.width = 16;
    c.height = 512;
    const g = c.getContext("2d"), grad = g.createLinearGradient(0, 0, 0, 512);
    grad.addColorStop(0, "#2f6fd6");
    grad.addColorStop(0.45, "#7fb4f2");
    grad.addColorStop(0.62, "#d7ecff");
    grad.addColorStop(1, "#d7ecff");
    g.fillStyle = grad;
    g.fillRect(0, 0, 16, 512);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.scene.background = tex;
    this.scene.fog = new THREE.Fog(0xcfe6ff, 55, 210);
    // far hills and a few clouds
    const hill = new THREE.SphereGeometry(1, 12, 8);
    const r = seeded(11);
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2 + r() * 0.3, d = 150 + r() * 50;
      const m = new THREE.Mesh(hill, new THREE.MeshLambertMaterial({ color: pick([0x6aa86a, 0x7fb97a, 0x8fbfa8, 0x9cc7c0]), flatShading: true }));
      m.position.set(Math.cos(a) * d, -6, Math.sin(a) * d - 30);
      m.scale.set(50 + r() * 40, 18 + r() * 26, 50 + r() * 40);
      this.scene.add(m);
    }
    const cloud = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, fog: false });
    this.clouds = [];
    for (let i = 0; i < 9; i++) {
      const grp = new THREE.Group();
      for (let k = 0; k < 4; k++) {
        const puff = new THREE.Mesh(hill, cloud);
        puff.position.set(k * 7 - 10 + r() * 3, r() * 2, r() * 4);
        puff.scale.set(7 + r() * 5, 2.4 + r() * 1.6, 5 + r() * 3);
        grp.add(puff);
      }
      grp.position.set(-160 + r() * 320, 55 + r() * 30, -150 - r() * 80);
      this.scene.add(grp);
      this.clouds.push(grp);
    }
  }

  lights() {
    this.hemi = new THREE.HemisphereLight(0xdff0ff, 0x4f8a3a, 1.25);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xfff1d0, 2.1);
    this.sun.position.set(18, 30, 14);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(this.small ? 1024 : 2048, this.small ? 1024 : 2048);
    const s = this.sun.shadow.camera;
    s.left = -30; s.right = 30; s.top = 34; s.bottom = -34; s.near = 1; s.far = 120;
    this.sun.shadow.bias = -0.0006;
    this.sun.target.position.set(0, 0, -18);
    this.scene.add(this.sun, this.sun.target);
  }

  ground() {
    const size = 1024, c = document.createElement("canvas");
    c.width = c.height = size;
    const g = c.getContext("2d"), r = seeded(5);
    g.fillStyle = "#4aa62f";
    g.fillRect(0, 0, size, size);
    for (let i = 0; i < 2600; i++) {
      g.fillStyle = pick(["rgba(70,170,48,0.5)", "rgba(52,140,36,0.45)", "rgba(110,196,60,0.35)", "rgba(40,120,34,0.35)"]);
      g.beginPath();
      g.arc(r() * size, r() * size, 6 + r() * 26, 0, Math.PI * 2);
      g.fill();
    }
    // the road runs down the middle of the texture
    const mid = size / 2, half = size * (2.4 / 160);
    for (let y = -10; y < size + 10; y += 5) {
      const wob = Math.sin(y * 0.021) * 5 + Math.sin(y * 0.067) * 2.5;
      g.fillStyle = "#c9a56c";
      g.beginPath();
      g.arc(mid + wob, y, half + 4 + r() * 3, 0, Math.PI * 2);
      g.fill();
    }
    for (let y = -10; y < size + 10; y += 4) {
      const wob = Math.sin(y * 0.021) * 5 + Math.sin(y * 0.067) * 2.5;
      g.fillStyle = "#dcbd86";
      g.beginPath();
      g.arc(mid + wob, y, half - 1 + r() * 2, 0, Math.PI * 2);
      g.fill();
    }
    for (let i = 0; i < 900; i++) {
      g.fillStyle = pick(["rgba(255,240,200,0.5)", "rgba(160,120,70,0.4)"]);
      g.fillRect(mid + (r() - 0.5) * half * 2, r() * size, 2, 2);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    const road = new THREE.Mesh(new THREE.PlaneGeometry(160, 160), new THREE.MeshLambertMaterial({ map: tex }));
    road.rotation.x = -Math.PI / 2;
    road.position.set(0, 0, -40);
    road.receiveShadow = true;
    const far = new THREE.Mesh(new THREE.PlaneGeometry(900, 900), new THREE.MeshLambertMaterial({ color: 0x4aa62f }));
    far.rotation.x = -Math.PI / 2;
    far.position.set(0, -0.05, -40);
    this.scene.add(road, far);
  }

  // houses made of bricks, as one instanced mesh
  village() {
    const bricks = [];
    const put = (x, y, z, col) => bricks.push([x, y, z, col]);
    const tone = (hex, amt = 0.06) => {
      const c = new THREE.Color(hex), k = 1 + rnd(-amt, amt);
      return c.multiplyScalar(k);
    };
    const house = (cx, cz, nx, nz, ny, roof) => {
      const x0 = cx - (nx * V) / 2, z0 = cz - (nz * V) / 2, towardRoad = cx > 0 ? 0 : nx - 1;
      this.footprints.push([cx, cz, (nx * V) / 2 + 1.2, (nz * V) / 2 + 1.2]);
      for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) for (let iz = 0; iz < nz; iz++) {
        const edgeX = ix === 0 || ix === nx - 1, edgeZ = iz === 0 || iz === nz - 1;
        if (!edgeX && !edgeZ) continue;
        let col;
        if (iy < 2) col = tone((ix + iz + iy) % 2 ? 0x8f8c98 : 0x4c4858, 0.04);
        else if (edgeX && edgeZ) col = tone(0x2a2030, 0.03);
        else col = tone(0xece7dd, 0.03);
        const along = edgeX ? iz : ix, windowRow = iy >= 3 && iy <= 5;
        if (windowRow && !(edgeX && edgeZ) && along % 5 >= 2 && along % 5 <= 3 && along > 0) col = tone((iy + along) % 2 ? 0x5aa9ec : 0x2f6fc4, 0.05);
        if (ix === towardRoad && Math.abs(iz - nz / 2) < 1.2 && iy < 5) col = tone(0x4a2f1e, 0.05);
        put(x0 + (ix + 0.5) * V, (iy + 0.5) * V, z0 + (iz + 0.5) * V, col);
      }
      // a stepped gable roof with one brick of overhang
      const steps = Math.ceil(nx / 2) + 1;
      for (let k = 0; k < steps; k++) {
        const a = k - 1, b = nx - k;
        for (let iz = -1; iz <= nz; iz++) {
          for (const ix of a >= b ? [a] : [a, b]) put(x0 + (ix + 0.5) * V, (ny + k + 0.5) * V, z0 + (iz + 0.5) * V, tone(roof, 0.09));
        }
        for (const iz of [0, nz - 1]) for (let ix = a + 1; ix < b; ix++) put(x0 + (ix + 0.5) * V, (ny + k + 0.5) * V, z0 + (iz + 0.5) * V, tone(0xece7dd, 0.03));
      }
    };
    const RED = 0xb3232c, BLUE = 0x2c4c9c;
    const plan = [
      [-12.5, -3, 12, 14, 9, BLUE], [13, -9, 14, 16, 10, RED], [-14, -20, 14, 12, 8, RED], [12.5, -28, 12, 14, 9, BLUE],
      [-12.5, -37, 12, 16, 10, BLUE], [14, -46, 16, 12, 8, RED], [-14, -54, 14, 14, 9, RED], [13, -63, 12, 12, 9, BLUE],
      [-25, -12, 10, 12, 8, RED], [26, -19, 12, 10, 8, BLUE], [-27, -31, 12, 12, 9, BLUE], [27, -40, 10, 12, 8, RED],
    ];

    for (const h of plan) house(...h);
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(V, V, V), new THREE.MeshLambertMaterial(), bricks.length);
    const m = new THREE.Matrix4();
    bricks.forEach(([x, y, z, col], i) => {
      m.makeTranslation(x, y, z);
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, col);
    });
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.instanceColor.needsUpdate = true;
    this.scene.add(mesh);
  }

  free(x, z, margin = 0) {
    if (Math.abs(x) < 2.9 + margin) return false;
    for (const [cx, cz, hx, hz] of this.footprints) if (Math.abs(x - cx) < hx + margin && Math.abs(z - cz) < hz + margin) return false;
    return true;
  }

  // true where a house stands, so the wizard cannot walk through it
  blocked(x, z) {
    for (const [cx, cz, hx, hz] of this.footprints) if (Math.abs(x - cx) < hx - 0.7 && Math.abs(z - cz) < hz - 0.7) return true;
    return false;
  }

  trees() {
    const r = seeded(23), spots = [];
    for (let i = 0; i < 400 && spots.length < 70; i++) {
      const x = (r() - 0.5) * 110, z = 14 - r() * 110;
      if (!this.free(x, z, 1.6) || spots.some((s) => Math.hypot(s[0] - x, s[1] - z) < 4.5)) continue;
      spots.push([x, z, r()]);
    }
    const leaves = [], trunks = [], cones = [];
    for (const [x, z, k] of spots) {
      const s = 0.85 + r() * 0.7;
      if (k < 0.55) {
        const pink = k < 0.1, cols = pink ? [0xe58aa5, 0xd9779a, 0xc06a9c] : [0x3f9e2f, 0x57b535, 0x2f8a2a, 0x6cc043];
        trunks.push([x, 1.5 * s, z, 0.55 * s, 3 * s, 0x3b2a2a]);
        const n = 4 + Math.floor(r() * 3);
        for (let i = 0; i < n; i++) leaves.push([x + (r() - 0.5) * 2.4 * s, 3.4 * s + r() * 1.7 * s, z + (r() - 0.5) * 2.4 * s, (1.25 + r() * 0.8) * s, cols[Math.floor(r() * cols.length)]]);
      } else {
        trunks.push([x, 0.9 * s, z, 0.5 * s, 1.8 * s, 0x33262a]);
        const col = pick([0x1e8c78, 0x23a08a, 0x1a7a6c]);
        for (let i = 0; i < 3; i++) cones.push([x, (2.6 + i * 1.7) * s, z, (2.1 - i * 0.5) * s, 2.6 * s, col]);
      }
    }
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
    const build = (geo, list, place) => {
      const mesh = new THREE.InstancedMesh(geo, new THREE.MeshLambertMaterial({ flatShading: true }), list.length);
      list.forEach((item, i) => {
        place(item);
        mesh.setMatrixAt(i, m);
        mesh.setColorAt(i, new THREE.Color(item[item.length - 1]).multiplyScalar(0.92 + r() * 0.16));
      });
      mesh.castShadow = true;
      mesh.instanceColor.needsUpdate = true;
      this.scene.add(mesh);
    };
    build(new THREE.IcosahedronGeometry(1, 0), leaves, ([x, y, z, s]) => {
      e.set(r() * 3, r() * 3, r() * 3);
      m.compose(new THREE.Vector3(x, y, z), q.setFromEuler(e), new THREE.Vector3(s, s * 0.9, s));
    });
    build(new THREE.BoxGeometry(1, 1, 1), trunks, ([x, y, z, w, h]) => m.compose(new THREE.Vector3(x, y, z), q.identity(), new THREE.Vector3(w, h, w)));
    build(new THREE.ConeGeometry(1, 1, 7), cones, ([x, y, z, rad, h]) => m.compose(new THREE.Vector3(x, y, z), q.identity(), new THREE.Vector3(rad, h, rad)));
  }

  // tall grass that sways, and small flowers
  meadow() {
    const count = this.small ? 14000 : 42000, r = seeded(77);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute([-0.05, 0, 0, 0.05, 0, 0, -0.035, 0.5, 0, 0.035, 0.5, 0, 0, 1, 0], 3));
    geo.setAttribute("normal", new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute([0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.8, 0.8, 0.8, 0.8, 0.8, 0.8, 1.1, 1.1, 1.1], 3));
    geo.setIndex([0, 1, 2, 1, 3, 2, 2, 3, 4]);
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.time;
      shader.vertexShader = "uniform float uTime;\n" + shader.vertexShader.replace("#include <begin_vertex>",
        `vec3 transformed = vec3(position);
        #ifdef USE_INSTANCING
          float ph = instanceMatrix[3].x * 0.55 + instanceMatrix[3].z * 0.7;
          float sway = sin(uTime * 1.6 + ph) * 0.2 + sin(uTime * 3.3 + ph * 2.1) * 0.07;
          transformed.x += sway * position.y * position.y;
          transformed.z += sway * 0.5 * position.y * position.y;
        #endif`);
    };
    const grass = new THREE.InstancedMesh(geo, mat, count);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), col = new THREE.Color();
    let n = 0;
    for (let tries = 0; n < count && tries < count * 4; tries++) {
      const near = r() < 0.6;
      const x = (r() - 0.5) * (near ? 44 : 110), z = near ? 13 - r() * 46 : 14 - r() * 110;
      if (!this.free(x, z, -0.9)) continue;
      e.set((r() - 0.5) * 0.5, r() * Math.PI, (r() - 0.5) * 0.5);
      const h = 0.35 + r() * 0.6;
      m.compose(new THREE.Vector3(x, 0, z), q.setFromEuler(e), new THREE.Vector3(1.0 + r() * 0.8, h, 1));
      grass.setMatrixAt(n, m);
      col.setHSL(0.27 + r() * 0.07, 0.62 + r() * 0.2, 0.36 + r() * 0.16);
      grass.setColorAt(n, col);
      n++;
    }
    grass.count = n;
    grass.instanceColor.needsUpdate = true;
    grass.receiveShadow = true;
    this.scene.add(grass);

    const flowers = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.09, 0), new THREE.MeshBasicMaterial(), 900);
    for (let i = 0; i < 900; i++) {
      let x, z;
      do { x = (r() - 0.5) * 70; z = 13 - r() * 80; } while (!this.free(x, z, -0.6));
      m.compose(new THREE.Vector3(x, 0.25 + r() * 0.3, z), q.identity(), new THREE.Vector3(1, 1, 1));
      flowers.setMatrixAt(i, m);
      flowers.setColorAt(i, col.set(pick([0xffffff, 0xffe15a, 0xff7ab8, 0xb07cff, 0xff8a5c])));
    }
    flowers.instanceColor.needsUpdate = true;
    this.scene.add(flowers);
  }

  async load(base, onProgress) {
    const loader = new GLTFLoader(), names = Object.keys(MODELS);
    let done = 0;
    await Promise.all(names.map(async (name) => {
      try {
        this.sources[name] = await loader.loadAsync(base + MODELS[name].file);
      } catch (e) {
        this.sources[name] = null;
      }
      if (onProgress) onProgress(++done / names.length);
    }));
    this.hero = this.spawn("wizard", 0, 4, Math.PI);
  }

  spawn(kind, x, z, facing = 0) {
    const a = new Actor(this, kind, this.sources[kind]);
    a.group.position.set(x, 0, z);
    a.group.rotation.y = facing;
    return a;
  }

  // world point -> [screen x, screen y, pixels per metre there]
  project(x, y, z) {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    const w = window.innerWidth, h = window.innerHeight;
    const d = this.camera.position.distanceTo(new THREE.Vector3(x, y, z));
    const ppm = h / (2 * Math.tan((this.camera.fov * Math.PI) / 360) * Math.max(0.1, d));
    return [(v.x + 1) / 2 * w, (1 - v.y) / 2 * h, ppm, v.z < 1];
  }

  // a short burst of coloured light where a spell lands
  flash(x, y, z, hex, strength = 60) {
    const light = new THREE.PointLight(hex, strength, 26, 1.6);
    light.position.set(x, y, z);
    this.scene.add(light);
    this.flashes.push({ light, life: 0.45, max: 0.45, strength });
  }

  // darken the sky for a while (storm and the ultimates)
  mood(amount, seconds) {
    this.moodWant = amount;
    this.moodUntil = this.time.value + seconds;
  }

  render(dt, opts = {}) {
    this.time.value += dt;
    const t = this.time.value;
    for (const a of this.actors) a.update(dt);
    for (const f of this.flashes) {
      f.life -= dt;
      f.light.intensity = f.strength * Math.max(0, f.life / f.max);
      if (f.life <= 0) this.scene.remove(f.light);
    }
    this.flashes = this.flashes.filter((f) => f.life > 0);
    if (t > this.moodUntil) this.moodWant = 0;
    this.moodNow += (this.moodWant - this.moodNow) * Math.min(1, dt * 4);
    const k = 1 - this.moodNow * 0.72;
    this.hemi.intensity = 1.25 * k;
    this.sun.intensity = 2.1 * k;
    this.scene.backgroundIntensity = k;
    this.scene.fog.color.setRGB(0.81 * k, 0.9 * k, 1.0 * k);
    for (const c of this.clouds) {
      c.position.x += dt * 1.2;
      if (c.position.x > 180) c.position.x = -180;
    }
    const cam = this.camera, shake = (opts.shake || 0) * 0.35;
    if (opts.home) {
      cam.position.set(Math.sin(t * 0.07) * 1.6, 3.6 + Math.sin(t * 0.11) * 0.3, 13);
      cam.lookAt(Math.sin(t * 0.07) * -1.5, 2.4, -14);
    } else {
      const f = opts.focus || { x: 0, z: 4 };
      this.camX = this.camX === undefined ? f.x : this.camX + (f.x - this.camX) * Math.min(1, dt * 6);
      this.camZ = this.camZ === undefined ? f.z : this.camZ + (f.z - this.camZ) * Math.min(1, dt * 6);
      cam.position.set(this.camX + 1.35 + Math.sin(t * 0.4) * 0.08 + rnd(-shake, shake), 3.9 + rnd(-shake, shake), this.camZ + 6.2);
      cam.lookAt(this.camX, 0.6, this.camZ - 9);
      this.sun.position.set(this.camX + 18, 30, this.camZ + 10);
      this.sun.target.position.set(this.camX, 0, this.camZ - 14);
    }
    this.renderer.render(this.scene, cam);
  }
}
