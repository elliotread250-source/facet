import * as THREE from "three";

export type Phase = "title" | "race" | "paused";

export type HudSnapshot = {
  phase: Phase;
  ready: boolean;
  time: string;
  best: string;
  last: string;
  speed: number;
  lap: number;
  cpActive: number;
  cpTotal: number;
  wrongWay: boolean;
  drift: number;
  boost: boolean;
  banner: string;
  muted: boolean;
};

export type GameHandle = {
  destroy: () => void;
  start: () => void;
  togglePause: () => void;
  resetRun: () => void;
  respawn: () => void;
  hold: (code: string, down: boolean) => void;
  toggleMute: () => void;
};

type Sample = {
  p: THREE.Vector3;
  t: THREE.Vector3;
  right: THREE.Vector3;
  up: THREE.Vector3;
  yaw: number;
  s: number;
};

type GhostSample = { t: number; x: number; y: number; z: number; yaw: number };

type SaveShape = { best: number; ghost: GhostSample[] };

const SAVE_KEY = "facet-best-v1";
const HALF = 7.4;
const WALL = 6.35;
const CP = [0, 0.25, 0.5, 0.75];
const CP_ORDER = [1, 2, 3, 0];

declare global {
  interface Window {
    __controlsTest?: {
      getYaw: () => number;
      getSpeed: () => number;
      setKeys?: (codes: string[]) => void;
      setSteer?: (v: number) => void;
    };
  }
}

function mod(s: number): number {
  return ((s % 1) + 1) % 1;
}

function lerpAngle(a: number, b: number, t: number): number {
  const d = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  return a + d * t;
}

function trackYaw(t: THREE.Vector3): number {
  const h = Math.hypot(t.x, t.z) || 1;
  return Math.atan2(-t.x / h, -t.z / h);
}

function formatTime(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return "–:––.–––";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const ms = Math.floor((sec - Math.floor(sec)) * 1000);
  return `${m}:${s.toString().padStart(2, "0")}.${ms.toString().padStart(3, "0")}`;
}

function rnd(i: number): number {
  const x = Math.sin(i * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

function loadSave(): SaveShape | null {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as SaveShape;
    if (typeof data.best !== "number" || !Array.isArray(data.ghost)) return null;
    return data;
  } catch {
    return null;
  }
}

function crossed(prev: number, curr: number, gate: number): boolean {
  let d = curr - prev;
  if (d < -0.5) d += 1;
  if (d > 0.5 || d <= 0) return false;
  let to = gate - prev;
  if (to < 0) to += 1;
  return to > 0 && to <= d + 1e-4;
}

export function mount(
  canvas: HTMLCanvasElement,
  hooks: { onHud: (h: HudSnapshot) => void },
): GameHandle {
  const held = new Set<string>();
  const virtual = new Set<string>();
  let injected: Set<string> | null = null;
  let steerOverride: number | null = null;

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: "high-performance",
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.setClearColor(0x8ebbe0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x8ebbe0);
  scene.fog = new THREE.Fog(0xc5d8ec, 50, 230);

  const camera = new THREE.PerspectiveCamera(64, 1, 0.1, 500);
  const hemi = new THREE.HemisphereLight(0xd7ecff, 0x6eae62, 1.15);
  const sun = new THREE.DirectionalLight(0xfff4e4, 1.45);
  sun.position.set(60, 90, 30);
  scene.add(hemi, sun);

  const rawPts: Array<[number, number, number]> = [
    [0, 6, 0],
    [46, 7, 36],
    [98, 11, 28],
    [138, 16, -8],
    [128, 24, -62],
    [78, 18, -108],
    [18, 11, -132],
    [-48, 13, -118],
    [-104, 20, -78],
    [-132, 16, -22],
    [-112, 10, 36],
    [-62, 7, 68],
    [-8, 8, 46],
  ];
  const curve = new THREE.CatmullRomCurve3(
    rawPts.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
    true,
    "catmullrom",
    0.18,
  );
  const length = curve.getLength();
  const N = 440;
  const samples: Sample[] = [];
  for (let i = 0; i < N; i++) {
    const s = i / N;
    const p = curve.getPointAt(s);
    const t = curve.getTangentAt(s).normalize();
    samples.push({
      p,
      t,
      right: new THREE.Vector3(),
      up: new THREE.Vector3(),
      yaw: trackYaw(t),
      s,
    });
  }
  for (let i = 0; i < N; i++) {
    const a = samples[i]!;
    const b = samples[(i + 5) % N]!;
    let dy = Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw));
    const bank = THREE.MathUtils.clamp(dy * 14, -0.48, 0.48);
    const ref = Math.abs(a.t.y) > 0.92 ? new THREE.Vector3(1, 0, 0) : new THREE.Vector3(0, 1, 0);
    const right0 = new THREE.Vector3().crossVectors(a.t, ref).normalize();
    const up0 = new THREE.Vector3().crossVectors(right0, a.t).normalize();
    const c = Math.cos(bank);
    const sn = Math.sin(bank);
    a.up.copy(up0).multiplyScalar(c).addScaledVector(right0, -sn).normalize();
    a.right.copy(right0).multiplyScalar(c).addScaledVector(up0, sn).normalize();
  }

  const fr = {
    p: new THREE.Vector3(),
    t: new THREE.Vector3(),
    right: new THREE.Vector3(),
    up: new THREE.Vector3(),
    yaw: 0,
    s: 0,
  };

  function frameAt(s: number, out: Sample): Sample {
    const x = mod(s) * N;
    let i = Math.floor(x);
    let f = x - i;
    if (i >= N) {
      i = 0;
      f = 0;
    }
    const a = samples[i]!;
    const b = samples[(i + 1) % N]!;
    out.p.lerpVectors(a.p, b.p, f);
    out.t.lerpVectors(a.t, b.t, f).normalize();
    out.right.lerpVectors(a.right, b.right, f).normalize();
    out.up.lerpVectors(a.up, b.up, f).normalize();
    out.yaw = lerpAngle(a.yaw, b.yaw, f);
    out.s = mod(s);
    return out;
  }

  function farFromTrack(x: number, z: number, min: number): boolean {
    const min2 = min * min;
    for (let i = 0; i < N; i += 5) {
      const p = samples[i]!.p;
      const d = (p.x - x) ** 2 + (p.z - z) ** 2;
      if (d < min2) return false;
    }
    return true;
  }

  const roadColor = new THREE.Color(0xe7e2d8);
  const edgeColor = new THREE.Color(0xf7f6f2);
  const curbA = new THREE.Color(0xff4d3c);
  const curbB = new THREE.Color(0xf4f1ea);
  const wallColor = new THREE.Color(0xd5d0c6);
  const startColor = new THREE.Color(0x1c1915);
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  function pushQuad(
    a: THREE.Vector3,
    b: THREE.Vector3,
    c: THREE.Vector3,
    d: THREE.Vector3,
    color: THREE.Color,
  ) {
    const base = positions.length / 3;
    for (const p of [a, b, c, d]) positions.push(p.x, p.y, p.z);
    for (let i = 0; i < 4; i++) colors.push(color.r, color.g, color.b);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  const tmpA = new THREE.Vector3();
  const tmpB = new THREE.Vector3();
  const tmpC = new THREE.Vector3();
  const tmpD = new THREE.Vector3();
  const tmpE = new THREE.Vector3();
  const tmpF = new THREE.Vector3();
  const tmpG = new THREE.Vector3();
  const tmpH = new THREE.Vector3();

  for (let i = 0; i < N; i++) {
    const a = samples[i]!;
    const b = samples[(i + 1) % N]!;
    const hw = HALF;
    const aL = tmpA.copy(a.p).addScaledVector(a.right, -hw);
    const aR = tmpB.copy(a.p).addScaledVector(a.right, hw);
    const bL = tmpC.copy(b.p).addScaledVector(b.right, -hw);
    const bR = tmpD.copy(b.p).addScaledVector(b.right, hw);
    const nearStart = a.s < 0.012 || a.s > 0.988;
    pushQuad(aL.clone(), bL.clone(), bR.clone(), aR.clone(), nearStart ? startColor : roadColor);

    const bw = 0.42;
    const curb = i % 18 < 9 ? curbA : curbB;
    const aLo = tmpE.copy(aL).addScaledVector(a.right, -bw).addScaledVector(a.up, 0.06);
    const bLo = tmpF.copy(bL).addScaledVector(b.right, -bw).addScaledVector(b.up, 0.06);
    pushQuad(aLo.clone(), bLo.clone(), bL.clone(), aL.clone(), curb);
    const aRo = tmpG.copy(aR).addScaledVector(a.right, bw).addScaledVector(a.up, 0.06);
    const bRo = tmpH.copy(bR).addScaledVector(b.right, bw).addScaledVector(b.up, 0.06);
    pushQuad(aR.clone(), bR.clone(), bRo.clone(), aRo.clone(), curb);

    const wh = 0.82;
    const aLt = aL.clone().addScaledVector(a.up, wh);
    const bLt = bL.clone().addScaledVector(b.up, wh);
    pushQuad(aL.clone(), bL.clone(), bLt, aLt, wallColor);
    const aRt = aR.clone().addScaledVector(a.up, wh);
    const bRt = bR.clone().addScaledVector(b.up, wh);
    pushQuad(aRt, bRt, bR.clone(), aR.clone(), wallColor);

    if (i % 10 === 0) {
      const dashL = a.p.clone().addScaledVector(a.right, -0.18).addScaledVector(a.up, 0.04);
      const dashR = a.p.clone().addScaledVector(a.right, 0.18).addScaledVector(a.up, 0.04);
      const n = samples[(i + 4) % N]!;
      const dashL2 = n.p.clone().addScaledVector(n.right, -0.18).addScaledVector(n.up, 0.04);
      const dashR2 = n.p.clone().addScaledVector(n.right, 0.18).addScaledVector(n.up, 0.04);
      if (i % 20 === 0) pushQuad(dashL, dashL2, dashR2, dashR, edgeColor);
    }
  }

  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  roadGeo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  roadGeo.setIndex(indices);
  roadGeo.computeVertexNormals();
  const roadMat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    flatShading: true,
    side: THREE.DoubleSide,
  });
  scene.add(new THREE.Mesh(roadGeo, roadMat));

  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(240, 40),
    new THREE.MeshLambertMaterial({ color: 0x6eae62, flatShading: true }),
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.4;
  scene.add(ground);

  const supportMat = new THREE.MeshLambertMaterial({ color: 0xcfc8bb, flatShading: true });
  let supportCount = 0;
  for (let i = 0; i < N; i += 11) if (samples[i]!.p.y > 2.2) supportCount++;
  const supports = new THREE.InstancedMesh(new THREE.BoxGeometry(0.7, 1, 0.7), supportMat, supportCount);
  const dummy = new THREE.Object3D();
  let si = 0;
  for (let i = 0; i < N; i += 11) {
    const p = samples[i]!.p;
    if (p.y <= 2.2) continue;
    const h = p.y + 0.4;
    dummy.position.set(p.x, h / 2 - 0.4, p.z);
    dummy.scale.set(1, h, 1);
    dummy.rotation.set(0, 0, 0);
    dummy.updateMatrix();
    supports.setMatrixAt(si++, dummy.matrix);
  }
  supports.instanceMatrix.needsUpdate = true;
  scene.add(supports);

  const leafMat = new THREE.MeshLambertMaterial({ color: 0x3f8f4e, flatShading: true });
  const leafMat2 = new THREE.MeshLambertMaterial({ color: 0x67a85a, flatShading: true });
  const trunkMat = new THREE.MeshLambertMaterial({ color: 0x6b4a32, flatShading: true });
  const treeSpots: Array<[number, number, number]> = [];
  for (let i = 0; i < 90; i++) {
    const ang = rnd(i) * Math.PI * 2;
    const rad = 28 + rnd(i + 3) * 150;
    const x = Math.cos(ang) * rad;
    const z = Math.sin(ang) * rad;
    if (!farFromTrack(x, z, 14)) continue;
    treeSpots.push([x, z, 0.8 + rnd(i + 9) * 1.4]);
  }
  const leaves = new THREE.InstancedMesh(new THREE.ConeGeometry(1.15, 2.4, 6), leafMat, treeSpots.length);
  const leaves2 = new THREE.InstancedMesh(new THREE.ConeGeometry(0.85, 1.8, 5), leafMat2, treeSpots.length);
  const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.12, 0.18, 1.1, 5), trunkMat, treeSpots.length);
  treeSpots.forEach(([x, z, sc], i) => {
    dummy.position.set(x, 0.55 * sc, z);
    dummy.scale.set(sc, sc, sc);
    dummy.rotation.set(0, rnd(i + 20) * 3, 0);
    dummy.updateMatrix();
    trunks.setMatrixAt(i, dummy.matrix);
    dummy.position.set(x, 1.7 * sc, z);
    dummy.updateMatrix();
    leaves.setMatrixAt(i, dummy.matrix);
    dummy.position.set(x, 2.7 * sc, z);
    dummy.scale.set(sc * 0.8, sc * 0.8, sc * 0.8);
    dummy.updateMatrix();
    leaves2.setMatrixAt(i, dummy.matrix);
  });
  leaves.instanceMatrix.needsUpdate = true;
  leaves2.instanceMatrix.needsUpdate = true;
  trunks.instanceMatrix.needsUpdate = true;
  scene.add(leaves, leaves2, trunks);

  const hillMat = new THREE.MeshLambertMaterial({ color: 0x8fbf72, flatShading: true });
  const hillMat2 = new THREE.MeshLambertMaterial({ color: 0xb7c38a, flatShading: true });
  const hills: THREE.Mesh[] = [];
  for (let i = 0; i < 10; i++) {
    const ang = rnd(i + 40) * Math.PI * 2;
    const rad = 70 + rnd(i + 50) * 120;
    const x = Math.cos(ang) * rad;
    const z = Math.sin(ang) * rad;
    if (!farFromTrack(x, z, 22)) continue;
    const h = 8 + rnd(i + 70) * 18;
    const mesh = new THREE.Mesh(new THREE.ConeGeometry(6 + rnd(i + 80) * 10, h, 5), i % 2 ? hillMat : hillMat2);
    mesh.position.set(x, h / 2 - 1, z);
    scene.add(mesh);
    hills.push(mesh);
  }

  function makeGate(color: number) {
    const g = new THREE.Group();
    const mat = new THREE.MeshLambertMaterial({ color, flatShading: true });
    const post = new THREE.BoxGeometry(0.38, 3.4, 0.38);
    const left = new THREE.Mesh(post, mat);
    left.position.set(-HALF - 0.5, 1.7, 0);
    const right = new THREE.Mesh(post, mat);
    right.position.set(HALF + 0.5, 1.7, 0);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(HALF * 2 + 1.6, 0.36, 0.36), mat);
    bar.position.y = 3.4;
    g.add(left, right, bar);
    return g;
  }

  const gateColors = [0xf6f3ec, 0xffb703, 0xff4d3c, 0x1c1915];
  const gates = CP.map((s, i) => {
    const g = makeGate(gateColors[i] ?? 0xffffff);
    const sample = frameAt(s, fr);
    g.position.copy(sample.p);
    const basis = new THREE.Matrix4().makeBasis(sample.right, sample.up, sample.t);
    g.quaternion.setFromRotationMatrix(basis);
    scene.add(g);
    return g;
  });

  function makeCar(bodyColor: number, opacity = 1) {
    const g = new THREE.Group();
    const bodyMat = new THREE.MeshLambertMaterial({
      color: bodyColor,
      flatShading: true,
      transparent: opacity < 1,
      opacity,
      depthWrite: opacity === 1,
    });
    const dark = new THREE.MeshLambertMaterial({
      color: 0x241c18,
      flatShading: true,
      transparent: opacity < 1,
      opacity,
      depthWrite: opacity === 1,
    });
    const glass = new THREE.MeshLambertMaterial({
      color: 0xd5e6f4,
      flatShading: true,
      transparent: true,
      opacity: opacity < 1 ? opacity * 0.7 : 0.92,
      depthWrite: false,
    });
    const body = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.36, 2.05), bodyMat);
    body.position.set(0, 0.42, 0);
    const nose = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.22, 0.55), bodyMat);
    nose.position.set(0, 0.34, 1.05);
    const cabin = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.32, 0.86), glass);
    cabin.position.set(0, 0.72, -0.12);
    const wing = new THREE.Mesh(new THREE.BoxGeometry(1.25, 0.06, 0.28), dark);
    wing.position.set(0, 0.66, -0.95);
    g.add(body, nose, cabin, wing);
    const wheels: THREE.Group[] = [];
    for (const [x, z] of [
      [0.62, 0.68],
      [-0.62, 0.68],
      [0.62, -0.68],
      [-0.62, -0.68],
    ] as const) {
      const pivot = new THREE.Group();
      pivot.position.set(x, 0.28, z);
      const w = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.28, 0.22, 8), dark);
      w.rotation.z = Math.PI / 2;
      pivot.add(w);
      g.add(pivot);
      wheels.push(pivot);
    }
    return { group: g, wheels };
  }

  const car = makeCar(0xff4d3c);
  const ghostCar = makeCar(0xffe08a, 0.38);
  ghostCar.group.visible = false;
  scene.add(car.group, ghostCar.group);

  const saved = loadSave();
  const state = {
    phase: "title" as Phase,
    s: 0.016,
    u: 0,
    yaw: 0,
    vF: 0,
    vR: 0,
    air: false,
    airTime: 0,
    airS: 0,
    lap: 1,
    lapTime: 0,
    lastLap: null as number | null,
    best: saved?.best ?? (null as number | null),
    nextCp: 1,
    lastCp: 0,
    drift: 0,
    boost: 0,
    wrongT: 0,
    skipCross: true,
    banner: "",
    bannerUntil: 0,
    recordAcc: 0,
    ghostRecord: [] as GhostSample[],
    ghost: (saved?.ghost ?? []) as GhostSample[],
    muted: false,
    wasHandbrake: false,
    launched: false,
  };
  state.yaw = frameAt(state.s, fr).yaw;

  let crestS = 0;
  let crestY = -Infinity;
  for (const sample of samples) {
    if (sample.p.y > crestY) {
      crestY = sample.p.y;
      crestS = sample.s;
    }
  }

  const airPos = new THREE.Vector3();
  const airVel = new THREE.Vector3();
  const camPos = new THREE.Vector3(0, 8, 18);
  const lookPos = new THREE.Vector3();
  const camUp = new THREE.Vector3(0, 1, 0);
  const desired = new THREE.Vector3();
  const lookT = new THREE.Vector3();
  const orthoUp = new THREE.Vector3();
  const carPos = new THREE.Vector3();
  const carFwd = new THREE.Vector3();
  const carRight = new THREE.Vector3();
  const basisM = new THREE.Matrix4();
  let camReady = false;
  let clockPrev = performance.now();
  let acc = 0;
  let hudAcc = 0;
  let raf = 0;
  let alive = true;

  let audioCtx: AudioContext | null = null;
  let engineGain: GainNode | null = null;
  let engineOsc: OscillatorNode | null = null;

  function ensureAudio() {
    if (audioCtx) return;
    const AC = window.AudioContext;
    audioCtx = new AC();
    engineOsc = audioCtx.createOscillator();
    engineOsc.type = "sawtooth";
    engineOsc.frequency.value = 48;
    const filter = audioCtx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 420;
    engineGain = audioCtx.createGain();
    engineGain.gain.value = 0.0001;
    engineOsc.connect(filter);
    filter.connect(engineGain);
    engineGain.connect(audioCtx.destination);
    engineOsc.start();
  }

  function down(code: string): boolean {
    if (injected) return injected.has(code);
    return held.has(code) || virtual.has(code);
  }

  function placeCar(pos: THREE.Vector3, up: THREE.Vector3, yaw: number, group: THREE.Group) {
    carFwd.set(-Math.sin(yaw), 0, -Math.cos(yaw));
    carFwd.addScaledVector(up, -carFwd.dot(up));
    if (carFwd.lengthSq() < 1e-6) carFwd.set(0, 0, -1);
    carFwd.normalize();
    carRight.crossVectors(carFwd, up).normalize();
    orthoUp.crossVectors(carRight, carFwd).normalize();
    basisM.makeBasis(carRight, orthoUp, carFwd);
    group.position.copy(pos);
    group.quaternion.setFromRotationMatrix(basisM);
  }

  function worldOnRail(s: number, u: number, out: THREE.Vector3) {
    frameAt(s, fr);
    out.copy(fr.p).addScaledVector(fr.right, u).addScaledVector(fr.up, 0.02);
    return fr;
  }

  function respawn(quiet = false) {
    state.air = false;
    state.airTime = 0;
    state.s = mod(state.lastCp + 0.016);
    state.u = 0;
    state.vF = 0;
    state.vR = 0;
    state.boost = 0;
    state.drift = 0;
    state.launched = false;
    state.yaw = frameAt(state.s, fr).yaw;
    state.skipCross = true;
    if (!quiet) {
      state.banner = "RESPAWN";
      state.bannerUntil = performance.now() + 700;
    }
  }

  function resetRun() {
    state.lap = 1;
    state.lapTime = 0;
    state.lastLap = null;
    state.nextCp = 1;
    state.lastCp = 0;
    state.ghostRecord = [];
    state.recordAcc = 0;
    state.wrongT = 0;
    respawn(true);
    state.banner = "";
  }

  function finishLap() {
    state.lastLap = state.lapTime;
    const isBest = state.best === null || state.lapTime < state.best;
    if (isBest) {
      state.best = state.lapTime;
      state.ghost = state.ghostRecord.map((g) => ({
        t: Math.round(g.t * 1000) / 1000,
        x: Math.round(g.x * 100) / 100,
        y: Math.round(g.y * 100) / 100,
        z: Math.round(g.z * 100) / 100,
        yaw: Math.round(g.yaw * 1000) / 1000,
      }));
      try {
        localStorage.setItem(SAVE_KEY, JSON.stringify({ best: state.best, ghost: state.ghost }));
      } catch {
        /* ignore quota */
      }
    }
    state.banner = isBest ? "BEST LAP" : "LAP";
    state.bannerUntil = performance.now() + 1400;
    state.lapTime = 0;
    state.lap += 1;
    state.ghostRecord = [];
    state.recordAcc = 0;
    state.nextCp = 1;
    state.lastCp = 0;
  }

  function updateCheckpoints(prev: number, curr: number) {
    if (state.skipCross) {
      state.skipCross = false;
      return;
    }
    const gate = CP[state.nextCp] ?? 0;
    if (!crossed(prev, curr, gate)) return;
    if (state.nextCp === 0) finishLap();
    else {
      state.lastCp = gate;
      state.nextCp += 1;
      if (state.nextCp >= CP.length) state.nextCp = 0;
    }
  }

  function launch() {
    const sample = worldOnRail(state.s, state.u, airPos);
    airPos.addScaledVector(sample.up, 0.4);
    carFwd.set(-Math.sin(state.yaw), 0, -Math.cos(state.yaw));
    airVel.copy(carFwd).multiplyScalar(state.vF).addScaledVector(sample.up, 13);
    state.air = true;
    state.airTime = 0;
    state.airS = state.s;
    state.launched = true;
  }

  function step(dt: number) {
    if (state.phase !== "race") return;

    let steer = 0;
    if (down("KeyA") || down("ArrowLeft")) steer += 1;
    if (down("KeyD") || down("ArrowRight")) steer -= 1;
    if (steerOverride !== null) steer = THREE.MathUtils.clamp(steerOverride, -1, 1);
    let throttle = 0;
    if (down("KeyW") || down("ArrowUp")) throttle += 1;
    if (down("KeyS") || down("ArrowDown")) throttle -= 1;
    const handbrake = down("Space") || down("ShiftLeft") || down("ShiftRight");

    if (state.air) {
      state.airTime += dt;
      airVel.y -= 30 * dt;
      airPos.addScaledVector(airVel, dt);
      const speedFactor = THREE.MathUtils.clamp(Math.abs(state.vF) / 14, 0.35, 1);
      state.yaw += steer * 1.8 * speedFactor * dt;
      const prevS = state.airS;
      const preview = frameAt(state.airS, fr);
      const tx = preview.t.x;
      const tz = preview.t.z;
      const t2 = tx * tx + tz * tz || 1;
      const along = (airVel.x * tx + airVel.z * tz) / t2;
      state.airS = mod(state.airS + (along * dt) / length);
      const sample = frameAt(state.airS, fr);
      const rel = tmpA.copy(airPos).sub(sample.p);
      const uu = rel.dot(sample.right);
      const hh = rel.dot(sample.up);
      const landed = state.airTime > 0.18 && Math.abs(uu) < HALF + 0.4 && hh < 1.7 && hh > -1.1 && airVel.dot(sample.up) < 8;
      if (landed) {
        state.air = false;
        state.s = state.airS;
        state.u = THREE.MathUtils.clamp(uu, -WALL, WALL);
        state.vF = airVel.dot(sample.t);
        state.vR = airVel.dot(sample.right) * 0.35;
        updateCheckpoints(prevS, state.s);
      } else if (state.airTime > 2.4 || airPos.y < -8) {
        respawn();
      }
      state.lapTime += dt;
      return;
    }

    const speedFactor =
      THREE.MathUtils.clamp(Math.abs(state.vF) / 11, 0.22, 1) *
      (1 - 0.28 * THREE.MathUtils.clamp(Math.abs(state.vF) / 48, 0, 1));
    const reverse = state.vF >= 0 ? 1 : -1;
    state.yaw += steer * 2.25 * speedFactor * reverse * dt;

    const accel = throttle > 0 ? 34 : throttle < 0 ? 42 : 0;
    if (throttle !== 0) state.vF += Math.sign(throttle) * accel * dt;
    const drag = throttle === 0 ? 0.62 : 0.16;
    state.vF *= Math.exp(-drag * dt);
    const max = 46 + state.boost;
    state.vF = THREE.MathUtils.clamp(state.vF, -16, max);
    if (state.boost > 0) state.boost = Math.max(0, state.boost - 16 * dt);

    const grip = handbrake ? 1.25 : 7.2;
    state.vR *= Math.exp(-grip * dt);
    if (handbrake && Math.abs(steer) > 0.35 && state.vF > 12) {
      state.drift = Math.min(1, state.drift + dt * 0.85);
      state.vR += -steer * 7.5 * dt;
    }
    if (!handbrake && state.wasHandbrake && state.drift > 0.42) {
      state.boost = state.drift > 0.82 ? 14 : 8;
      state.banner = "BOOST";
      state.bannerUntil = performance.now() + 600;
      state.drift = 0;
    } else if (!handbrake) {
      state.drift = Math.max(0, state.drift - dt * 1.4);
    }
    state.wasHandbrake = handbrake;

    const sample = frameAt(state.s, fr);
    const fx = -Math.sin(state.yaw);
    const fz = -Math.cos(state.yaw);
    const rx = Math.cos(state.yaw);
    const rz = -Math.sin(state.yaw);
    const vx = fx * state.vF + rx * state.vR;
    const vz = fz * state.vF + rz * state.vR;
    const tx = sample.t.x;
    const tz = sample.t.z;
    const t2 = tx * tx + tz * tz || 1;
    const alongArc = (vx * tx + vz * tz) / t2;
    const rh = Math.hypot(sample.right.x, sample.right.z) || 1;
    const lateral = (vx * sample.right.x + vz * sample.right.z) / rh;

    const prevS = state.s;
    state.s = mod(state.s + (alongArc * dt) / length);
    state.u += lateral * dt;
    if (Math.abs(state.u) > WALL) {
      state.u = Math.sign(state.u) * WALL;
      if (Math.sign(lateral) === Math.sign(state.u)) state.vF *= Math.exp(-1.6 * dt);
      state.vR *= 0.6;
    }

    if (state.vF < -8) state.wrongT += dt;
    else state.wrongT = Math.max(0, state.wrongT - dt * 2);

    const before = prevS;
    const after = state.s;
    const wrapped = after < before && before - after > 0.5;
    const passedCrest = wrapped ? crestS >= before || crestS <= after : crestS >= before && crestS <= after && after - before < 0.5;
    if (!state.launched && passedCrest && state.vF > 32) launch();
    if (state.s < crestS - 0.05) state.launched = false;

    if (!state.air) updateCheckpoints(prevS, state.s);
    state.lapTime += dt;

    state.recordAcc += dt;
    if (state.recordAcc >= 0.05) {
      state.recordAcc = 0;
      worldOnRail(state.s, state.u, carPos);
      state.ghostRecord.push({
        t: state.lapTime,
        x: carPos.x,
        y: carPos.y,
        z: carPos.z,
        yaw: state.yaw,
      });
      if (state.ghostRecord.length > 4000) state.ghostRecord.shift();
    }
  }

  function ghostAt(t: number): GhostSample | null {
    const g = state.ghost;
    if (g.length < 2) return null;
    const last = g[g.length - 1]!;
    if (t > last.t) return null;
    let lo = 0;
    let hi = g.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (g[mid]!.t < t) lo = mid + 1;
      else hi = mid;
    }
    const b = g[lo]!;
    const a = g[Math.max(0, lo - 1)]!;
    const span = b.t - a.t || 1;
    const f = THREE.MathUtils.clamp((t - a.t) / span, 0, 1);
    return {
      t,
      x: a.x + (b.x - a.x) * f,
      y: a.y + (b.y - a.y) * f,
      z: a.z + (b.z - a.z) * f,
      yaw: lerpAngle(a.yaw, b.yaw, f),
    };
  }

  function snapshot(): HudSnapshot {
    const active = CP_ORDER.indexOf(state.nextCp);
    return {
      phase: state.phase,
      ready: true,
      time: formatTime(state.lapTime),
      best: formatTime(state.best),
      last: formatTime(state.lastLap),
      speed: Math.round(Math.abs(state.vF) * 6),
      lap: state.lap,
      cpActive: active < 0 ? 0 : active,
      cpTotal: CP_ORDER.length,
      wrongWay: state.wrongT > 0.3,
      drift: state.drift,
      boost: state.boost > 0.5,
      banner: performance.now() < state.bannerUntil ? state.banner : "",
      muted: state.muted,
    };
  }

  function render(dt: number) {
    let up = camUp;
    if (state.air) {
      carPos.copy(airPos);
      up = camUp.set(0, 1, 0);
      placeCar(carPos, up, state.yaw, car.group);
    } else {
      const sample = worldOnRail(state.s, state.u, carPos);
      placeCar(carPos, sample.up, state.yaw, car.group);
      up = sample.up;
    }
    const spin = state.vF * dt * 1.6;
    for (const w of car.wheels) w.rotation.x += spin;

    const ghost = state.phase === "race" ? ghostAt(state.lapTime) : null;
    if (ghost) {
      ghostCar.group.visible = true;
      tmpB.set(ghost.x, ghost.y, ghost.z);
      placeCar(tmpB, worldOnRail(state.s, 0, tmpC).up, ghost.yaw, ghostCar.group);
    } else {
      ghostCar.group.visible = false;
    }

    carFwd.set(-Math.sin(state.yaw), 0, -Math.cos(state.yaw));
    if (state.phase === "title") {
      const ang = performance.now() * 0.00018;
      desired.set(carPos.x + Math.sin(ang) * 16, carPos.y + 6.2, carPos.z + Math.cos(ang) * 16);
      lookT.copy(carPos).addScalar(0);
      lookT.y += 0.6;
      camUp.set(0, 1, 0);
    } else {
      desired.copy(carPos).addScaledVector(up, 3.5).addScaledVector(carFwd, -10.2);
      lookT.copy(carPos).addScaledVector(up, 1.15).addScaledVector(carFwd, 7);
      camUp.copy(up);
    }
    const k = camReady ? 1 - Math.exp(-3.4 * dt) : 1;
    camPos.lerp(desired, k);
    lookPos.lerp(lookT, camReady ? 1 - Math.exp(-7 * dt) : 1);
    camReady = true;
    camera.position.copy(camPos);
    camera.up.copy(camUp);
    camera.lookAt(lookPos);
    const fov = state.phase === "race" ? 62 + Math.min(16, Math.abs(state.vF) * 0.28 + (state.boost > 0 ? 4 : 0)) : 60;
    if (Math.abs(camera.fov - fov) > 0.05) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }

    const next = state.nextCp;
    gates.forEach((g, i) => {
      const hot = i === next && state.phase !== "title";
      g.scale.setScalar(hot ? 1 + Math.sin(performance.now() * 0.008) * 0.03 : 1);
    });

    if (audioCtx && engineOsc && engineGain) {
      const freq = 42 + Math.abs(state.vF) * 3.4 + (state.boost > 0 ? 30 : 0);
      engineOsc.frequency.setTargetAtTime(freq, audioCtx.currentTime, 0.08);
      const vol = state.muted || state.phase !== "race" ? 0.0001 : 0.018 + Math.abs(state.vF) * 0.00045;
      engineGain.gain.setTargetAtTime(vol, audioCtx.currentTime, 0.08);
    }

    renderer.render(scene, camera);
  }

  function frame(now: number) {
    if (!alive) return;
    const dt = Math.min(0.05, (now - clockPrev) / 1000);
    clockPrev = now;
    acc += dt;
    let steps = 0;
    while (acc >= 1 / 60 && steps < 4) {
      step(1 / 60);
      acc -= 1 / 60;
      steps++;
    }
    render(dt);
    hudAcc += dt;
    if (hudAcc > 0.1) {
      hudAcc = 0;
      hooks.onHud(snapshot());
    }
    raf = requestAnimationFrame(frame);
  }

  function resize() {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
  }

  function onKeyDown(e: KeyboardEvent) {
    held.add(e.code);
    if (e.repeat) return;
    if (e.code === "Space" || e.code.startsWith("Arrow")) e.preventDefault();
    if (e.code === "KeyR" && state.phase === "race") respawn();
    if (e.code === "Escape" && state.phase !== "title") {
      state.phase = state.phase === "paused" ? "race" : "paused";
      hooks.onHud(snapshot());
    }
    if (e.code === "KeyM") toggleMute();
    if ((e.code === "Enter") && state.phase === "title") start();
  }
  function onKeyUp(e: KeyboardEvent) {
    held.delete(e.code);
  }
  function onBlur() {
    held.clear();
    virtual.clear();
  }

  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onBlur);
  window.addEventListener("resize", resize);
  resize();

  const probe = {
    getYaw: () => state.yaw,
    getSpeed: () => state.vF,
    setKeys: (codes: string[]) => {
      injected = new Set(codes);
    },
    setSteer: (v: number) => {
      steerOverride = v;
    },
    getDebug: () => ({
      car: carPos.toArray(),
      cam: camera.position.toArray(),
      look: lookPos.toArray(),
      calls: renderer.info.render.calls,
      tris: renderer.info.render.triangles,
      s: state.s,
      yaw: state.yaw,
      phase: state.phase,
    }),
  };
  window.__controlsTest = probe;

  function start() {
    if (state.phase === "race") return;
    ensureAudio();
    void audioCtx?.resume();
    resetRun();
    state.phase = "race";
    camReady = false;
    hooks.onHud(snapshot());
  }

  function togglePause() {
    if (state.phase === "title") return;
    state.phase = state.phase === "paused" ? "race" : "paused";
    hooks.onHud(snapshot());
  }

  function toggleMute() {
    state.muted = !state.muted;
    hooks.onHud(snapshot());
  }

  hooks.onHud(snapshot());
  raf = requestAnimationFrame(frame);

  return {
    destroy: () => {
      alive = false;
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("resize", resize);
      if (window.__controlsTest === probe) delete window.__controlsTest;
      engineOsc?.stop();
      void audioCtx?.close();
      scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        mesh.geometry?.dispose();
        const mat = mesh.material;
        if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
        else mat?.dispose();
      });
      renderer.dispose();
    },
    start,
    togglePause,
    resetRun: () => {
      if (state.phase === "title") return;
      resetRun();
      state.phase = "race";
      hooks.onHud(snapshot());
    },
    respawn: () => {
      if (state.phase !== "race") return;
      respawn();
      hooks.onHud(snapshot());
    },
    hold: (code: string, isDown: boolean) => {
      if (isDown) virtual.add(code);
      else virtual.delete(code);
    },
    toggleMute,
  };
}

