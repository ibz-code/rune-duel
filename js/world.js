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
    this.effects();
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
    this.brickMesh = mesh;
    this.bricks = bricks.map(([x, y, z, col]) => ({ x, y, z, col, alive: true }));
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

  // ---------------------------------------------------------------- 3D effects
  effects() {
    const N = this.small ? 2500 : 6000;
    this.pN = N;
    this.pNext = 0;
    this.p = { pos: new Float32Array(N * 3), vel: new Float32Array(N * 3), col: new Float32Array(N * 3), size: new Float32Array(N), alpha: new Float32Array(N),
      life: new Float32Array(N), max: new Float32Array(N), base: new Float32Array(N), grav: new Float32Array(N) };
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(this.p.pos, 3));
    geo.setAttribute("pcolor", new THREE.BufferAttribute(this.p.col, 3));
    geo.setAttribute("psize", new THREE.BufferAttribute(this.p.size, 1));
    geo.setAttribute("palpha", new THREE.BufferAttribute(this.p.alpha, 1));
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { scale: { value: 400 } },
      vertexShader: `attribute vec3 pcolor; attribute float psize; attribute float palpha; uniform float scale; varying vec3 vc; varying float va;
        void main() { vc = pcolor; va = palpha; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_PointSize = psize * scale / max(0.1, -mv.z); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `varying vec3 vc; varying float va;
        void main() { float d = length(gl_PointCoord - 0.5) * 2.0; float a = smoothstep(1.0, 0.0, d); gl_FragColor = vec4(vc + vec3(a * a * 0.6), a * a * va); }`,
    });
    this.points = new THREE.Points(geo, mat);
    this.points.frustumCulled = false;
    this.scene.add(this.points);
    this.pMat = mat;

    this.shots = [];
    this.timers = [];
    this.lightPool = [];
    for (let i = 0; i < 4; i++) {
      const light = new THREE.PointLight(0xffffff, 0, 30, 1.6);
      this.scene.add(light);
      this.lightPool.push({ light, life: 0, max: 1, strength: 0 });
    }
    this.rings = [];
    const ringGeo = new THREE.RingGeometry(0.86, 1, 56);
    for (let i = 0; i < 10; i++) {
      const m = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
      m.rotation.x = -Math.PI / 2;
      m.visible = false;
      this.scene.add(m);
      this.rings.push({ m, life: 0, max: 1, r: 1 });
    }
    this.scorches = [];
    const disc = new THREE.CircleGeometry(1, 24);
    for (let i = 0; i < 14; i++) {
      const m = new THREE.Mesh(disc, new THREE.MeshBasicMaterial({ color: 0x1a120c, transparent: true, opacity: 0, depthWrite: false }));
      m.rotation.x = -Math.PI / 2;
      m.visible = false;
      this.scene.add(m);
      this.scorches.push({ m, life: 0 });
    }
    this.scorchNext = this.ringNext = 0;

    // loose bricks
    this.dN = this.small ? 220 : 520;
    this.debris = [];
    this.debrisMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(V, V, V), new THREE.MeshLambertMaterial(), this.dN);
    this.debrisMesh.castShadow = true;
    this.debrisMesh.frustumCulled = false;
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < this.dN; i++) {
      this.debrisMesh.setMatrixAt(i, zero);
      this.debrisMesh.setColorAt(i, new THREE.Color(0xffffff));
      this.debris.push({ life: 0 });
    }
    this.scene.add(this.debrisMesh);
    this.dNext = 0;
  }

  later(delay, fn) {
    this.timers.push({ at: this.time.value + delay, fn });
  }

  spark(x, y, z, vx, vy, vz, life, size, col, grav = 0) {
    const i = this.pNext, p = this.p;
    this.pNext = (i + 1) % this.pN;
    p.pos[i * 3] = x; p.pos[i * 3 + 1] = y; p.pos[i * 3 + 2] = z;
    p.vel[i * 3] = vx; p.vel[i * 3 + 1] = vy; p.vel[i * 3 + 2] = vz;
    p.col[i * 3] = col.r; p.col[i * 3 + 1] = col.g; p.col[i * 3 + 2] = col.b;
    p.life[i] = p.max[i] = life;
    p.base[i] = size;
    p.grav[i] = grav;
  }

  burst(at, hex, n = 60, speed = 8, life = 0.8, size = 0.5, grav = 0) {
    const col = new THREE.Color(hex);
    for (let i = 0; i < n; i++) {
      const a = rnd(0, Math.PI * 2), b = Math.acos(rnd(-0.3, 1)), v = rnd(speed * 0.2, speed);
      this.spark(at.x, at.y, at.z, Math.sin(b) * Math.cos(a) * v, Math.cos(b) * v, Math.sin(b) * Math.sin(a) * v, rnd(life * 0.5, life), rnd(size * 0.5, size), col, grav);
    }
  }

  ring(at, hex, radius = 5, life = 0.6) {
    const r = this.rings[this.ringNext++ % this.rings.length];
    r.m.position.set(at.x, 0.12, at.z);
    r.m.material.color.set(hex);
    r.m.visible = true;
    r.life = r.max = life;
    r.r = radius;
  }

  scorch(at, radius = 2) {
    if (Math.abs(at.y) > 3) return;
    const s = this.scorches[this.scorchNext++ % this.scorches.length];
    s.m.position.set(at.x, 0.04 + Math.random() * 0.02, at.z);
    s.m.scale.set(radius, radius, 1);
    s.m.visible = true;
    s.life = 9;
  }

  flash(x, y, z, hex, strength = 60) {
    let best = this.lightPool[0];
    for (const l of this.lightPool) if (l.life < best.life) best = l;
    best.light.color.set(hex);
    best.light.position.set(x, y, z);
    best.life = best.max = 0.5;
    best.strength = strength;
  }

  bolt(from, to, hex) {
    const col = new THREE.Color(hex), white = new THREE.Color(0xffffff), n = 46;
    let ox = 0, oz = 0;
    for (let i = 0; i <= n; i++) {
      const k = i / n;
      if (i % 5 === 0) { ox = rnd(-1.6, 1.6) * (1 - k); oz = rnd(-1.6, 1.6) * (1 - k); }
      const x = from.x + (to.x - from.x) * k + ox * Math.sin(k * 9), y = from.y + (to.y - from.y) * k, z = from.z + (to.z - from.z) * k + oz;
      this.spark(x, y, z, 0, 0, 0, rnd(0.18, 0.34), 1.5, col);
      this.spark(x, y, z, 0, 0, 0, rnd(0.14, 0.26), 0.6, white);
    }
  }

  shot(from, to, hex, opts = {}, onLand = null) {
    this.shots.push({ from: { ...from }, to: { ...to }, col: new THREE.Color(hex), t: 0, dur: opts.dur || 0.45, arc: opts.arc ?? 0.8, size: opts.size || 0.9, delay: opts.delay || 0, onLand });
  }

  // knock bricks out of the houses around a point; they fall as loose bricks
  blast(at, radius) {
    let near = false;
    for (const [cx, cz, hx, hz] of this.footprints) if (Math.abs(at.x - cx) < hx + radius && Math.abs(at.z - cz) < hz + radius) near = true;
    if (!near) return 0;
    const zero = new THREE.Matrix4().makeScale(0, 0, 0), r2 = radius * radius;
    let n = 0;
    this.bricks.forEach((b, i) => {
      if (!b.alive) return;
      const dx = b.x - at.x, dy = b.y - at.y, dz = b.z - at.z, flat = dx * dx + dz * dz;
      if (flat + dy * dy > r2 && !(flat < r2 * 0.45 && dy > 0)) return;
      b.alive = false;
      this.brickMesh.setMatrixAt(i, zero);
      if (n++ % 2 === 0 || n < 30) {
        const d = this.debris[this.dNext], len = Math.sqrt(flat) || 1, push = rnd(2, 7);
        Object.assign(d, { i: this.dNext, x: b.x, y: b.y, z: b.z, vx: (dx / len) * push + rnd(-1.5, 1.5), vy: rnd(2, 8), vz: (dz / len) * push + rnd(-1.5, 1.5), rx: rnd(0, 6), ry: rnd(0, 6), spin: rnd(-8, 8), life: rnd(3, 5) });
        this.debrisMesh.setColorAt(this.dNext, b.col);
        this.dNext = (this.dNext + 1) % this.dN;
      }
    });
    if (n) {
      this.brickMesh.instanceMatrix.needsUpdate = true;
      this.debrisMesh.instanceColor.needsUpdate = true;
      this.burst({ x: at.x, y: Math.max(1, at.y), z: at.z }, 0xcfc4b0, 40, 6, 1.1, 0.9, -3);
    }
    return n;
  }

  // where a straight shot from a to b first meets a standing brick, or null
  firstHit(a, b) {
    const len = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z), steps = Math.ceil(len / 0.3);
    for (let i = 1; i <= steps; i++) {
      const k = i / steps, x = a.x + (b.x - a.x) * k, y = a.y + (b.y - a.y) * k, z = a.z + (b.z - a.z) * k;
      if (!this.footprints.some(([cx, cz, hx, hz]) => Math.abs(x - cx) < hx && Math.abs(z - cz) < hz)) continue;
      for (const q of this.bricks) if (q.alive && Math.abs(q.x - x) < 0.3 && Math.abs(q.y - y) < 0.3 && Math.abs(q.z - z) < 0.3) return { x, y, z };
    }
    return null;
  }

  rebuildVillage() {
    const m = new THREE.Matrix4();
    this.bricks.forEach((b, i) => {
      if (b.alive) return;
      b.alive = true;
      this.brickMesh.setMatrixAt(i, m.makeTranslation(b.x, b.y, b.z));
    });
    this.brickMesh.instanceMatrix.needsUpdate = true;
    for (const d of this.debris) d.life = 0;
    for (const s of this.scorches) { s.life = 0; s.m.visible = false; }
  }

  // one spell, from a point to a point, in the 3D scene. hooks: { flash(col, amount), shake(amount) }
  castSpell(id, from, to, hex, onLand, hooks = {}) {
    const flash = hooks.flash || (() => {}), shake = hooks.shake || (() => {});
    const ground = { x: to.x, y: 0, z: to.z };
    const done = () => { if (onLand) onLand(); };
    switch (id) {
      case "fireball":
        this.shot(from, to, hex, { size: 1.1 }, () => {
          this.burst(to, hex, 110, 11, 0.9, 0.8); this.burst(to, 0xffd27a, 50, 6, 0.7, 0.5); this.ring(ground, hex, 5); this.scorch(ground, 2.2);
          this.flash(to.x, to.y + 0.5, to.z, hex, 90); this.blast(to, 2.4); shake(0.35); done();
        });
        break;
      case "water":
        for (let i = 0; i < 3; i++) this.shot(from, { x: to.x + (i - 1) * 0.5, y: to.y, z: to.z }, hex, { size: 0.8, delay: i * 0.07, arc: 0.4 + i * 0.4 }, i === 2 ? () => {
          this.burst(to, hex, 120, 9, 1.0, 0.6, -14); this.ring(ground, 0xbfe2ff, 6.5, 0.7); this.flash(to.x, to.y, to.z, hex, 60); this.blast(to, 1.8); done();
        } : null);
        break;
      case "frost":
        this.shot(from, to, hex, { size: 0.6, dur: 0.24, arc: 0 }, () => {
          this.burst(to, hex, 70, 8, 0.8, 0.4); this.burst(to, 0xffffff, 30, 4, 0.6, 0.3); this.ring(ground, hex, 3.5, 0.45); this.flash(to.x, to.y, to.z, hex, 50); this.blast(to, 1.3); done();
        });
        break;
      case "storm":
        for (let i = 0; i < 3; i++) this.later(i * 0.09, () => {
          const hit = { x: to.x + rnd(-2.5, 2.5), y: 0.2, z: to.z + rnd(-2.5, 2.5) };
          this.bolt({ x: hit.x + rnd(-4, 4), y: 32, z: hit.z + rnd(-4, 4) }, hit, hex);
          this.burst(hit, hex, 30, 7, 0.5, 0.5); this.scorch(hit, 1.2); this.blast({ x: hit.x, y: 2, z: hit.z }, 2.0);
          this.flash(hit.x, 3, hit.z, hex, 120);
        });
        flash("#b9a8ff", 0.25);
        this.later(0.2, () => { shake(0.3); done(); });
        break;
      case "heal":
        for (let i = 0; i < 70; i++) this.spark(from.x + rnd(-1.2, 1.2), rnd(0, 0.6), from.z + rnd(-1.2, 1.2), 0, rnd(1.5, 4.5), 0, rnd(0.6, 1.4), rnd(0.2, 0.45), new THREE.Color(hex));
        this.ring({ x: from.x, y: 0, z: from.z }, hex, 3, 0.9);
        this.flash(from.x, 1.5, from.z, hex, 40);
        done();
        break;
      case "shield":
        this.ring({ x: from.x, y: 0, z: from.z }, hex, 3.4, 0.8);
        for (let i = 0; i < 70; i++) { const a = rnd(0, Math.PI * 2), b = rnd(0, Math.PI); this.spark(from.x + Math.sin(b) * Math.cos(a) * 1.5, 1.2 + Math.cos(b) * 1.5, from.z + Math.sin(b) * Math.sin(a) * 1.5, 0, 0.3, 0, rnd(0.5, 1.1), 0.35, new THREE.Color(hex)); }
        this.flash(from.x, 1.5, from.z, hex, 40);
        done();
        break;
      case "meteor":
        for (let i = 0; i < 8; i++) {
          const hit = i === 0 ? { ...to } : { x: to.x + rnd(-9, 9), y: rnd(0.3, 3.5), z: to.z + rnd(-8, 8) };
          this.shot({ x: hit.x + rnd(-14, 14), y: 44, z: hit.z + rnd(-6, 10) }, hit, hex, { size: 2.2, dur: 0.6, delay: i * 0.12, arc: 0 }, () => {
            this.burst(hit, hex, 100, 13, 1.0, 1.0); this.burst(hit, 0x2a2a2a, 30, 5, 1.6, 1.4, 2); this.ring({ x: hit.x, y: 0, z: hit.z }, 0xffb35c, 6); this.scorch({ x: hit.x, y: 0, z: hit.z }, 3);
            this.flash(hit.x, 2, hit.z, hex, 160); this.blast(hit, 3.0); shake(0.6);
          });
        }
        flash("#ff7a30", 0.3);
        this.later(0.75, () => { flash("#ffd9a8", 0.45); done(); });
        break;
      case "zero":
        flash("#d8f4ff", 0.5);
        for (let i = 0; i < 4; i++) this.later(i * 0.11, () => this.ring(ground, hex, 34 - i * 5, 1.0));
        this.later(0.3, () => {
          this.burst(to, hex, 200, 16, 1.3, 0.7); this.burst(to, 0xffffff, 90, 9, 1.0, 0.4);
          for (let i = 0; i < 120; i++) this.spark(to.x + rnd(-14, 14), rnd(3, 9), to.z + rnd(-14, 14), 0, rnd(-2.5, -0.8), 0, rnd(1, 2.2), 0.3, new THREE.Color(0xffffff));
          this.flash(to.x, 3, to.z, hex, 200); done();
        });
        break;
      case "thunder":
        for (let i = 0; i < 10; i++) this.later(i * 0.08, () => {
          const hit = i < 2 ? { x: to.x, y: 0.2, z: to.z } : { x: to.x + rnd(-13, 13), y: 0.2, z: to.z + rnd(-10, 10) };
          this.bolt({ x: hit.x + rnd(-5, 5), y: 36, z: hit.z + rnd(-5, 5) }, hit, hex);
          this.burst(hit, hex, 36, 8, 0.6, 0.6); this.scorch(hit, 1.6); this.blast({ x: hit.x, y: 2.5, z: hit.z }, 2.4);
          this.flash(hit.x, 3, hit.z, hex, 170); flash("#cdbfff", 0.22); shake(0.5);
        });
        this.later(0.65, () => { this.ring(ground, 0xffffff, 9, 0.7); done(); });
        break;
      default:
        done();
    }
  }

  updateEffects(dt) {
    const t = this.time.value;
    if (dt > 0) {
      const due = this.timers.filter((x) => x.at <= t);
      this.timers = this.timers.filter((x) => x.at > t);
      for (const x of due) x.fn();
    }
    for (const s of this.shots) {
      if (s.delay > 0) { s.delay -= dt; continue; }
      s.t += dt / s.dur;
      const k = Math.min(1, s.t), e = k * k * (3 - 2 * k);
      const x = s.from.x + (s.to.x - s.from.x) * e, y = s.from.y + (s.to.y - s.from.y) * e + Math.sin(k * Math.PI) * s.arc, z = s.from.z + (s.to.z - s.from.z) * e;
      if (dt > 0) {
        this.spark(x, y, z, 0, 0, 0, 0.07, s.size * 2.6, s.col);
        this.spark(x, y, z, 0, 0, 0, 0.06, s.size * 1.2, new THREE.Color(0xffffff));
        for (let i = 0; i < 4; i++) this.spark(x + rnd(-0.15, 0.15), y + rnd(-0.15, 0.15), z + rnd(-0.15, 0.15), rnd(-0.8, 0.8), rnd(-0.8, 0.8), rnd(-0.8, 0.8), rnd(0.2, 0.5), s.size * rnd(0.4, 0.9), s.col);
      }
      if (s.t >= 1 && s.onLand) { s.onLand(); s.onLand = null; }
    }
    this.shots = this.shots.filter((s) => s.t < 1);

    const p = this.p;
    for (let i = 0; i < this.pN; i++) {
      if (p.life[i] <= 0) { p.size[i] = 0; continue; }
      p.life[i] -= dt;
      const k = Math.max(0, p.life[i] / p.max[i]), drag = 1 - 1.4 * dt;
      p.vel[i * 3 + 1] += p.grav[i] * dt;
      p.vel[i * 3] *= drag; p.vel[i * 3 + 1] *= drag; p.vel[i * 3 + 2] *= drag;
      p.pos[i * 3] += p.vel[i * 3] * dt; p.pos[i * 3 + 1] += p.vel[i * 3 + 1] * dt; p.pos[i * 3 + 2] += p.vel[i * 3 + 2] * dt;
      p.size[i] = p.base[i] * (0.35 + 0.65 * k);
      p.alpha[i] = k;
    }
    const g = this.points.geometry;
    g.attributes.position.needsUpdate = g.attributes.pcolor.needsUpdate = g.attributes.psize.needsUpdate = g.attributes.palpha.needsUpdate = true;
    this.pMat.uniforms.scale.value = window.innerHeight * 0.55 * this.renderer.getPixelRatio();

    for (const l of this.lightPool) {
      l.life = Math.max(0, l.life - dt);
      l.light.intensity = l.strength * (l.life / l.max);
    }
    for (const r of this.rings) {
      if (r.life <= 0) continue;
      r.life -= dt;
      const k = 1 - Math.max(0, r.life / r.max), s = 0.3 + r.r * (1 - (1 - k) * (1 - k));
      r.m.scale.set(s, s, 1);
      r.m.material.opacity = (1 - k) * 0.9;
      if (r.life <= 0) r.m.visible = false;
    }
    for (const s of this.scorches) {
      if (s.life <= 0) continue;
      s.life -= dt;
      s.m.material.opacity = Math.min(0.55, s.life * 0.2);
      if (s.life <= 0) s.m.visible = false;
    }
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), one = new THREE.Vector3();
    let moved = false;
    for (const d of this.debris) {
      if (d.life <= 0) continue;
      moved = true;
      d.life -= dt;
      d.vy -= 20 * dt;
      d.x += d.vx * dt; d.y += d.vy * dt; d.z += d.vz * dt;
      if (d.y < V / 2) { d.y = V / 2; d.vy = Math.abs(d.vy) * 0.32; d.vx *= 0.6; d.vz *= 0.6; d.spin *= 0.5; if (d.vy < 0.6) d.vy = 0; }
      d.rx += d.spin * dt; d.ry += d.spin * 0.7 * dt;
      const s = d.life <= 0 ? 0 : Math.min(1, d.life * 2);
      this.debrisMesh.setMatrixAt(d.i, m.compose(new THREE.Vector3(d.x, d.y, d.z), q.setFromEuler(e.set(d.rx, d.ry, 0)), one.set(s, s, s)));
    }
    if (moved) this.debrisMesh.instanceMatrix.needsUpdate = true;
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

  // darken the sky for a while (storm and the ultimates)
  mood(amount, seconds) {
    this.moodWant = amount;
    this.moodUntil = this.time.value + seconds;
  }

  render(dt, opts = {}) {
    this.time.value += dt;
    const t = this.time.value;
    for (const a of this.actors) a.update(dt);
    this.updateEffects(dt);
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
