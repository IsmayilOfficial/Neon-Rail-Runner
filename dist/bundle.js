// src/assets.ts
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

// ../opt/pillowfort/web-kit/platform.ts
var HOST_STORAGE_TIMEOUT_MS = 2e3;
var timedOutStorages = /* @__PURE__ */ new WeakSet();
function getPillowfort() {
  return globalThis.pillowfort;
}
function callHostStorage(storage, fn) {
  if (timedOutStorages.has(storage)) {
    return Promise.reject(new Error("Host storage timed out"));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      timedOutStorages.add(storage);
      console.warn(
        "[web-kit] host storage timed out; falling back to localStorage for this session."
      );
      reject(new Error("Host storage timed out"));
    }, HOST_STORAGE_TIMEOUT_MS);
    Promise.resolve().then(fn).then(
      (value) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          resolve(value);
        }
      },
      (err) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      }
    );
  });
}
function readLocalStorage(key, defaultValue) {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (raw === null || raw === void 0) return defaultValue;
    return JSON.parse(raw);
  } catch {
    return defaultValue;
  }
}
function writeLocalStorage(key, value) {
  try {
    if (value === void 0) {
      globalThis.localStorage?.removeItem(key);
      return;
    }
    const serialized = JSON.stringify(value);
    if (serialized !== void 0) {
      globalThis.localStorage?.setItem(key, serialized);
    }
  } catch {
  }
}
async function loadState(key, defaultValue) {
  const storage = getPillowfort()?.storage;
  if (storage?.get) {
    try {
      const value = await callHostStorage(
        storage,
        () => storage.get(key, defaultValue)
      );
      return value === null || value === void 0 ? defaultValue : value;
    } catch {
    }
  }
  return readLocalStorage(key, defaultValue);
}
async function saveState(key, value) {
  const storage = getPillowfort()?.storage;
  if (storage?.set) {
    try {
      return await callHostStorage(storage, () => storage.set(key, value));
    } catch {
    }
  }
  writeLocalStorage(key, value);
  return value;
}

// ../opt/pillowfort/web-kit/audio.ts
function clamp01(v) {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}
async function readSavedMute(key) {
  const val = await loadState(key, null);
  return typeof val === "boolean" ? val : null;
}
function writeSavedMute(key, muted) {
  void saveState(key, muted);
}
function createAudio(options = {}) {
  let bgmVolume = clamp01(options.bgmVolume ?? 0.5);
  let sfxVolume = clamp01(options.sfxVolume ?? 0.8);
  let muted = Boolean(options.muted ?? false);
  const muteStorageKey = options.muteStorageKey;
  const defaultSfxMinGapMs = Math.max(0, options.defaultSfxMinGapMs ?? 40);
  const now = options.now ?? (() => performance.now());
  let ctx = null;
  let masterGain = null;
  let bgmGain = null;
  let sfxGain = null;
  let disposed = false;
  let muteExplicitlySet = false;
  const rawBytes = /* @__PURE__ */ new Map();
  const decoded = /* @__PURE__ */ new Map();
  const pendingLoads = /* @__PURE__ */ new Map();
  const registeredKeys = /* @__PURE__ */ new Set();
  const pendingDecodes = /* @__PURE__ */ new Map();
  const lastSfxAt = /* @__PURE__ */ new Map();
  let currentBgm = null;
  let pendingBgm = null;
  let loadingBgmKey = null;
  let bgmGeneration = 0;
  if (muteStorageKey) {
    void readSavedMute(muteStorageKey).then((saved) => {
      if (!disposed && !muteExplicitlySet && saved !== null) {
        muted = saved;
        syncGains();
      }
    });
  }
  function syncGains() {
    if (masterGain) masterGain.gain.value = muted ? 0 : 1;
    if (bgmGain) bgmGain.gain.value = bgmVolume;
    if (sfxGain) sfxGain.gain.value = sfxVolume;
  }
  function ensureContext() {
    if (disposed) return null;
    if (ctx) return ctx;
    const ctor = options.createContext ?? (() => {
      const AudioCtx = globalThis.AudioContext ?? globalThis.webkitAudioContext;
      if (!AudioCtx) throw new Error("AudioContext unavailable");
      return new AudioCtx();
    });
    try {
      ctx = ctor();
      masterGain = ctx.createGain();
      bgmGain = ctx.createGain();
      sfxGain = ctx.createGain();
      bgmGain.connect(masterGain);
      sfxGain.connect(masterGain);
      masterGain.connect(ctx.destination);
      syncGains();
      return ctx;
    } catch {
      ctx = null;
      return null;
    }
  }
  async function fetchBytes(url) {
    try {
      const res = await fetch(String(url));
      if (!res.ok) return null;
      return await res.arrayBuffer();
    } catch {
      return null;
    }
  }
  async function resolveBuffer(keyOrUrl) {
    if (disposed) return null;
    const cached = decoded.get(keyOrUrl);
    if (cached) return cached;
    const inflight = pendingDecodes.get(keyOrUrl);
    if (inflight) return inflight;
    const task = (async () => {
      try {
        const pendingLoad = pendingLoads.get(keyOrUrl);
        if (pendingLoad) {
          await pendingLoad;
          if (disposed) return null;
          const afterLoad = decoded.get(keyOrUrl);
          if (afterLoad) return afterLoad;
        }
        const audioCtx = ensureContext();
        if (!audioCtx) return null;
        let bytes = rawBytes.get(keyOrUrl);
        if (!bytes) {
          if (registeredKeys.has(keyOrUrl)) return null;
          const fetched = await fetchBytes(keyOrUrl);
          if (!fetched || disposed) return null;
          bytes = fetched;
        }
        const buf = await audioCtx.decodeAudioData(bytes.slice(0));
        if (disposed) return null;
        rawBytes.delete(keyOrUrl);
        decoded.set(keyOrUrl, buf);
        return buf;
      } catch {
        rawBytes.delete(keyOrUrl);
        return null;
      } finally {
        pendingDecodes.delete(keyOrUrl);
      }
    })();
    pendingDecodes.set(keyOrUrl, task);
    return task;
  }
  function stopBgm(fadeMs = 0) {
    bgmGeneration++;
    pendingBgm = null;
    loadingBgmKey = null;
    if (!currentBgm) return;
    const active = currentBgm;
    currentBgm = null;
    try {
      if (fadeMs > 0 && ctx && active.gain.gain.linearRampToValueAtTime) {
        const t = ctx.currentTime;
        active.gain.gain.cancelScheduledValues?.(t);
        active.gain.gain.setValueAtTime?.(active.gain.gain.value, t);
        active.gain.gain.linearRampToValueAtTime(0, t + fadeMs / 1e3);
        active.source.stop(t + fadeMs / 1e3);
      } else {
        active.source.stop();
      }
    } catch {
    }
  }
  function startBgmNow(key, opts, gen) {
    loadingBgmKey = key;
    void resolveBuffer(key).then((buffer) => {
      if (gen === bgmGeneration && loadingBgmKey === key) {
        loadingBgmKey = null;
      }
      if (disposed || gen !== bgmGeneration || !buffer || !ctx || !bgmGain) {
        return;
      }
      if (ctx.state === "suspended") {
        pendingBgm = { key, opts };
        return;
      }
      const source = ctx.createBufferSource();
      const gain = ctx.createGain();
      const targetVol = clamp01(opts.volume ?? 1);
      source.buffer = buffer;
      source.loop = opts.loop ?? true;
      source.connect(gain);
      gain.connect(bgmGain);
      const fadeMs = Math.max(0, opts.fadeMs ?? 0);
      if (fadeMs > 0 && gain.gain.linearRampToValueAtTime) {
        const t = ctx.currentTime;
        gain.gain.setValueAtTime?.(0, t);
        gain.gain.linearRampToValueAtTime(targetVol, t + fadeMs / 1e3);
      } else {
        gain.gain.value = targetVol;
      }
      source.onended = () => {
        if (currentBgm?.source === source) {
          currentBgm = null;
        }
      };
      source.start();
      currentBgm = { key, source, gain };
    });
  }
  function playBgm(keyOrUrl, opts = {}) {
    if (disposed) return;
    if (currentBgm?.key === keyOrUrl || loadingBgmKey === keyOrUrl) return;
    stopBgm(opts.fadeMs ?? 0);
    const gen = ++bgmGeneration;
    const audioCtx = ensureContext();
    if (!audioCtx || audioCtx.state === "suspended") {
      pendingBgm = { key: keyOrUrl, opts };
      return;
    }
    startBgmNow(keyOrUrl, opts, gen);
  }
  async function unlock() {
    if (disposed) return;
    const audioCtx = ensureContext();
    if (!audioCtx) return;
    if (audioCtx.state === "suspended") {
      try {
        await audioCtx.resume();
      } catch {
        return;
      }
    }
    if (audioCtx.state === "running") {
      abort.abort();
      if (pendingBgm && !disposed) {
        const { key, opts } = pendingBgm;
        pendingBgm = null;
        startBgmNow(key, opts, bgmGeneration);
      }
    }
  }
  const abort = new AbortController();
  const win = globalThis.window;
  if (win?.addEventListener) {
    const onGesture = () => {
      void unlock();
    };
    win.addEventListener("pointerdown", onGesture, { signal: abort.signal });
    win.addEventListener("keydown", onGesture, { signal: abort.signal });
  }
  return {
    get context() {
      return ctx;
    },
    get bgmGain() {
      return bgmGain;
    },
    get sfxGain() {
      return sfxGain;
    },
    unlock,
    async load(tracks) {
      if (disposed) return { loaded: [], failed: Object.keys(tracks) };
      const loaded = [];
      const failed = [];
      await Promise.all(
        Object.entries(tracks).map(([key, url]) => {
          registeredKeys.add(key);
          const task = (async () => {
            const bytes = await fetchBytes(url);
            if (!bytes || disposed) {
              failed.push(key);
              return;
            }
            if (ctx) {
              try {
                const buf = await ctx.decodeAudioData(bytes.slice(0));
                if (disposed) {
                  failed.push(key);
                  return;
                }
                decoded.set(key, buf);
                loaded.push(key);
                return;
              } catch {
                failed.push(key);
                return;
              }
            }
            rawBytes.set(key, bytes);
            loaded.push(key);
          })();
          const tracked = task.finally(() => {
            if (pendingLoads.get(key) === tracked) {
              pendingLoads.delete(key);
            }
          });
          pendingLoads.set(key, tracked);
          return tracked;
        })
      );
      return { loaded, failed };
    },
    playBgm,
    stopBgm,
    playSfx(keyOrUrl, opts = {}) {
      if (disposed || muted) return;
      const audioCtx = ensureContext();
      if (!audioCtx || audioCtx.state === "suspended" || !sfxGain) return;
      const minGap = opts.minGapMs ?? defaultSfxMinGapMs;
      const t = now();
      const prev = lastSfxAt.get(keyOrUrl);
      if (minGap > 0 && prev !== void 0 && t - prev < minGap) return;
      lastSfxAt.set(keyOrUrl, t);
      void resolveBuffer(keyOrUrl).then((buffer) => {
        if (disposed || muted || !buffer || !ctx || !sfxGain) return;
        const source = ctx.createBufferSource();
        const gain = ctx.createGain();
        source.buffer = buffer;
        const baseRate = opts.rate ?? 1;
        const jitter = opts.jitter ?? 0;
        if (source.playbackRate) {
          source.playbackRate.value = jitter > 0 ? Math.max(0.25, baseRate + (Math.random() * 2 - 1) * jitter) : baseRate;
        }
        gain.gain.value = clamp01(opts.volume ?? 1);
        source.connect(gain);
        gain.connect(sfxGain);
        source.start();
      });
    },
    setMuted(next) {
      muteExplicitlySet = true;
      muted = Boolean(next);
      syncGains();
      if (muteStorageKey) writeSavedMute(muteStorageKey, muted);
    },
    toggleMute() {
      muteExplicitlySet = true;
      muted = !muted;
      syncGains();
      if (muteStorageKey) writeSavedMute(muteStorageKey, muted);
      return muted;
    },
    isMuted: () => muted,
    setBgmVolume(volume) {
      bgmVolume = clamp01(volume);
      syncGains();
    },
    setSfxVolume(volume) {
      sfxVolume = clamp01(volume);
      syncGains();
    },
    dispose() {
      disposed = true;
      stopBgm();
      abort.abort();
      const toClose = ctx;
      ctx = null;
      masterGain = null;
      bgmGain = null;
      sfxGain = null;
      void toClose?.close?.().catch(() => {
      });
    }
  };
}

// src/assets.ts
function loadGlb(loader, url, castShadow, receiveShadow) {
  return new Promise((resolve, reject) => {
    loader.load(
      url,
      (gltf) => {
        gltf.scene.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.castShadow = castShadow;
            obj.receiveShadow = receiveShadow;
          }
        });
        resolve(gltf.scene);
      },
      void 0,
      (err) => reject(new Error(`Failed to load ${url}: ${String(err)}`))
    );
  });
}
function loadTexture(loader, url, repeatX, repeatY) {
  return new Promise((resolve, reject) => {
    loader.load(
      url,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        tex.repeat.set(repeatX, repeatY);
        tex.anisotropy = 4;
        resolve(tex);
      },
      void 0,
      (err) => reject(new Error(`Failed to load texture ${url}: ${String(err)}`))
    );
  });
}
async function loadAllAssets() {
  const gltfLoader = new GLTFLoader();
  const texLoader = new THREE.TextureLoader();
  const audio = createAudio({
    bgmVolume: 0.42,
    sfxVolume: 0.72,
    muteStorageKey: "neon_rail_runner_muted",
    defaultSfxMinGapMs: 40
  });
  const audioPromise = audio.load({
    bgm: "assets/audio/bgm_cyberpunk.mp3",
    lane: "assets/audio/sfx_lane.wav",
    jump: "assets/audio/sfx_jump.wav",
    slide: "assets/audio/sfx_slide.wav",
    shard: "assets/audio/sfx_shard.wav",
    nitro: "assets/audio/sfx_nitro.wav",
    smash: "assets/audio/sfx_smash.wav",
    stumble: "assets/audio/sfx_stumble.wav",
    laser: "assets/audio/sfx_laser.wav",
    gameover: "assets/audio/sfx_gameover.wav",
    ui: "assets/audio/sfx_ui.wav"
  });
  const [
    courier,
    train,
    trainRamp,
    pursuitDrone,
    patrolDrone,
    barrierLow,
    barrierHigh,
    shard,
    nitroCell,
    trackAlbedo,
    tunnelWallAlbedo
  ] = await Promise.all([
    loadGlb(gltfLoader, "assets/models/courier.glb", true, true),
    loadGlb(gltfLoader, "assets/models/train.glb", true, true),
    loadGlb(gltfLoader, "assets/models/train_ramp.glb", true, true),
    loadGlb(gltfLoader, "assets/models/pursuit_drone.glb", false, false),
    loadGlb(gltfLoader, "assets/models/patrol_drone.glb", false, false),
    loadGlb(gltfLoader, "assets/models/barrier_low.glb", true, true),
    loadGlb(gltfLoader, "assets/models/barrier_high.glb", true, true),
    loadGlb(gltfLoader, "assets/models/shard.glb", false, false),
    loadGlb(gltfLoader, "assets/models/nitro_cell.glb", false, false),
    loadTexture(texLoader, "assets/textures/track_albedo.png", 3, 4),
    loadTexture(texLoader, "assets/textures/tunnel_wall_albedo.png", 3, 1.5)
  ]);
  await audioPromise;
  return {
    models: {
      courier,
      train,
      trainRamp,
      pursuitDrone,
      patrolDrone,
      barrierLow,
      barrierHigh,
      shard,
      nitroCell
    },
    textures: {
      trackAlbedo,
      tunnelWallAlbedo
    },
    audio
  };
}

// src/game.ts
import * as THREE6 from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

// src/types.ts
var LANE_X = [-2.9, 0, 2.9];
var TRACK_SEGMENT_LEN = 24;
var NUM_TRACK_SEGMENTS = 9;
var BASE_SPEED = 24;
var MAX_SPEED = 46;
var NITRO_BONUS_SPEED = 18;
var NITRO_DURATION = 5.5;
var TRAIN_ROOF_Y = 3.04;

// src/world.ts
import * as THREE2 from "three";
function makeNeonSignTexture(label, sub, primaryHex, accentHex) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 192;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#070b18";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.strokeStyle = primaryHex;
  ctx.lineWidth = 8;
  ctx.strokeRect(10, 10, canvas.width - 20, canvas.height - 20);
  ctx.fillStyle = accentHex;
  ctx.fillRect(22, 22, 18, 8);
  ctx.fillRect(canvas.width - 40, canvas.height - 30, 18, 8);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "bold 58px sans-serif";
  ctx.fillStyle = primaryHex;
  ctx.fillText(label, canvas.width / 2, 82);
  ctx.font = "bold 26px sans-serif";
  ctx.fillStyle = accentHex;
  ctx.fillText(sub, canvas.width / 2, 140);
  const tex = new THREE2.CanvasTexture(canvas);
  tex.colorSpace = THREE2.SRGBColorSpace;
  tex.anisotropy = 2;
  return tex;
}
function createCyberEnvTexture(renderer) {
  const envScene = new THREE2.Scene();
  const geo = new THREE2.SphereGeometry(20, 24, 16);
  const mat = new THREE2.ShaderMaterial({
    side: THREE2.BackSide,
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vDir;
      void main() {
        float y = vDir.y;
        vec3 col = mix(vec3(0.06, 0.04, 0.14), vec3(0.05, 0.24, 0.42), smoothstep(-0.2, 0.7, y));
        float cyanBand = exp(-pow((vDir.x - 0.55) * 3.0, 2.0)) * 0.7;
        float magBand = exp(-pow((vDir.x + 0.55) * 3.0, 2.0)) * 0.6;
        col += vec3(0.08, 0.85, 1.0) * cyanBand + vec3(1.0, 0.14, 0.58) * magBand;
        gl_FragColor = vec4(col, 1.0);
      }
    `
  });
  envScene.add(new THREE2.Mesh(geo, mat));
  const pmrem = new THREE2.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(envScene, 0.04);
  geo.dispose();
  mat.dispose();
  pmrem.dispose();
  return rt.texture;
}
var CyberpunkWorld = class {
  group = new THREE2.Group();
  segments = [];
  skyDome;
  playerLight;
  droneLight;
  dirLight;
  totalLength = NUM_TRACK_SEGMENTS * TRACK_SEGMENT_LEN;
  texturesToDispose = [];
  constructor(scene, renderer, trackAlbedo, tunnelWallAlbedo) {
    scene.fog = new THREE2.FogExp2(462110, 85e-4);
    scene.background = new THREE2.Color(462110);
    const envTex = createCyberEnvTexture(renderer);
    scene.environment = envTex;
    scene.environmentIntensity = 0.65;
    this.texturesToDispose.push(envTex);
    const skyGeo = new THREE2.SphereGeometry(260, 24, 16);
    const skyMat = new THREE2.ShaderMaterial({
      side: THREE2.BackSide,
      depthWrite: false,
      uniforms: {
        uZenith: { value: new THREE2.Color("#09132e") },
        uHorizon: { value: new THREE2.Color("#1d1842") },
        uGround: { value: new THREE2.Color("#060914") }
      },
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(mat3(modelMatrix) * position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uZenith;
        uniform vec3 uHorizon;
        uniform vec3 uGround;
        varying vec3 vWorldDir;
        void main() {
          float h = clamp(vWorldDir.y, -1.0, 1.0);
          vec3 col = h >= 0.0
            ? mix(uHorizon, uZenith, pow(max(h, 1e-4), 0.55))
            : mix(uHorizon, uGround, pow(max(-h, 1e-4), 0.45));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `
    });
    this.skyDome = new THREE2.Mesh(skyGeo, skyMat);
    scene.add(this.skyDome);
    const hemi = new THREE2.HemisphereLight(8118527, 2822728, 1.35);
    scene.add(hemi);
    this.dirLight = new THREE2.DirectionalLight(14218495, 2.2);
    this.dirLight.position.set(10, 22, 12);
    this.dirLight.castShadow = true;
    this.dirLight.shadow.mapSize.set(1024, 1024);
    this.dirLight.shadow.camera.near = 2;
    this.dirLight.shadow.camera.far = 65;
    this.dirLight.shadow.camera.left = -16;
    this.dirLight.shadow.camera.right = 16;
    this.dirLight.shadow.camera.top = 24;
    this.dirLight.shadow.camera.bottom = -16;
    this.dirLight.shadow.bias = -5e-4;
    scene.add(this.dirLight);
    scene.add(this.dirLight.target);
    const rimLight = new THREE2.DirectionalLight(16727206, 0.95);
    rimLight.position.set(-14, 10, -18);
    scene.add(rimLight);
    this.playerLight = new THREE2.PointLight(2025727, 10, 16, 1.8);
    this.playerLight.position.set(0, 2.4, 0.5);
    scene.add(this.playerLight);
    this.droneLight = new THREE2.PointLight(16719416, 14, 14, 1.8);
    this.droneLight.position.set(0, 1.8, 4.5);
    scene.add(this.droneLight);
    const floorMat = new THREE2.MeshStandardMaterial({
      map: trackAlbedo,
      roughness: 0.42,
      metalness: 0.55
    });
    const wallMat = new THREE2.MeshStandardMaterial({
      map: tunnelWallAlbedo,
      roughness: 0.55,
      metalness: 0.6
    });
    const girderMat = new THREE2.MeshStandardMaterial({
      color: 1449006,
      roughness: 0.45,
      metalness: 0.72
    });
    const railMat = new THREE2.MeshStandardMaterial({
      color: 7768232,
      roughness: 0.28,
      metalness: 0.88
    });
    const cyanGlowMat = new THREE2.MeshStandardMaterial({
      color: 1108223,
      emissive: 579839,
      emissiveIntensity: 1.15,
      roughness: 0.25
    });
    const magGlowMat = new THREE2.MeshStandardMaterial({
      color: 16722064,
      emissive: 16719492,
      emissiveIntensity: 1.15,
      roughness: 0.25
    });
    const amberGlowMat = new THREE2.MeshStandardMaterial({
      color: 16757792,
      emissive: 16752656,
      emissiveIntensity: 1.2,
      roughness: 0.25
    });
    const signSpecs = [
      ["SECTOR 09", "MAG-RAIL EXPRESS", "#24f0ff", "#ff3ca6"],
      ["HYPER-LINE", "HIGH VOLTAGE TRACK", "#ff3ca6", "#ffd24c"],
      ["NEO-GRID", "TRANSIT AUTHORITY", "#38f8b8", "#24f0ff"],
      ["CAUTION", "AUTOMATED PATROL", "#ffb81e", "#ff3c66"]
    ];
    const signMats = signSpecs.map(([t, s, c1, c2]) => {
      const tex = makeNeonSignTexture(t, s, c1, c2);
      this.texturesToDispose.push(tex);
      return new THREE2.MeshStandardMaterial({
        map: tex,
        emissiveMap: tex,
        emissive: new THREE2.Color(16777215),
        emissiveIntensity: 1.35,
        roughness: 0.25,
        metalness: 0.15
      });
    });
    const floorGeo = new THREE2.PlaneGeometry(11.6, TRACK_SEGMENT_LEN);
    floorGeo.rotateX(-Math.PI / 2);
    const wallGeo = new THREE2.PlaneGeometry(TRACK_SEGMENT_LEN, 8.2);
    const ceilingGeo = new THREE2.PlaneGeometry(12.2, TRACK_SEGMENT_LEN);
    ceilingGeo.rotateX(Math.PI / 2);
    const railGeo = new THREE2.BoxGeometry(0.11, 0.08, TRACK_SEGMENT_LEN);
    const laneStripGeo = new THREE2.BoxGeometry(0.08, 0.03, TRACK_SEGMENT_LEN);
    const pillarGeo = new THREE2.BoxGeometry(0.65, 8.2, 0.85);
    const crossBeamGeo = new THREE2.BoxGeometry(12.4, 0.65, 0.9);
    const ceilingLightGeo = new THREE2.BoxGeometry(3.8, 0.12, 0.36);
    const sideSignGeo = new THREE2.PlaneGeometry(4.2, 1.55);
    const gantrySignGeo = new THREE2.PlaneGeometry(3.8, 1.35);
    for (let i = 0; i < NUM_TRACK_SEGMENTS; i++) {
      const seg = new THREE2.Group();
      seg.position.z = TRACK_SEGMENT_LEN * 0.5 - i * TRACK_SEGMENT_LEN;
      const floor = new THREE2.Mesh(floorGeo, floorMat);
      floor.receiveShadow = true;
      seg.add(floor);
      for (const lx of LANE_X) {
        const rL = new THREE2.Mesh(railGeo, railMat);
        rL.position.set(lx - 0.72, 0.04, 0);
        seg.add(rL);
        const rR = new THREE2.Mesh(railGeo, railMat);
        rR.position.set(lx + 0.72, 0.04, 0);
        seg.add(rR);
      }
      for (const sx of [-4.45, -1.45, 1.45, 4.45]) {
        const isEdge = Math.abs(sx) > 3;
        const strip = new THREE2.Mesh(laneStripGeo, isEdge ? magGlowMat : cyanGlowMat);
        strip.position.set(sx, 0.02, 0);
        seg.add(strip);
      }
      const leftWall = new THREE2.Mesh(wallGeo, wallMat);
      leftWall.position.set(-5.8, 4.1, 0);
      leftWall.rotation.y = Math.PI / 2;
      seg.add(leftWall);
      const rightWall = new THREE2.Mesh(wallGeo, wallMat);
      rightWall.position.set(5.8, 4.1, 0);
      rightWall.rotation.y = -Math.PI / 2;
      seg.add(rightWall);
      const ceiling = new THREE2.Mesh(ceilingGeo, girderMat);
      ceiling.position.set(0, 8.1, 0);
      seg.add(ceiling);
      for (const gz of [-6, 6]) {
        const pL = new THREE2.Mesh(pillarGeo, girderMat);
        pL.position.set(-5.45, 4.1, gz);
        seg.add(pL);
        const pR = new THREE2.Mesh(pillarGeo, girderMat);
        pR.position.set(5.45, 4.1, gz);
        seg.add(pR);
        const beam = new THREE2.Mesh(crossBeamGeo, girderMat);
        beam.position.set(0, 7.65, gz);
        seg.add(beam);
        const lightMat = (i + (gz > 0 ? 1 : 0)) % 2 === 0 ? cyanGlowMat : magGlowMat;
        const cLight = new THREE2.Mesh(ceilingLightGeo, lightMat);
        cLight.position.set(0, 7.28, gz);
        seg.add(cLight);
        const vStripMat = gz > 0 ? cyanGlowMat : amberGlowMat;
        for (const side of [-1, 1]) {
          const vs = new THREE2.Mesh(new THREE2.BoxGeometry(0.08, 4.4, 0.1), vStripMat);
          vs.position.set(side * 5.08, 3.6, gz);
          seg.add(vs);
        }
      }
      const leftSign = new THREE2.Mesh(sideSignGeo, signMats[i % signMats.length]);
      leftSign.position.set(-5.68, 4.4, 0);
      leftSign.rotation.y = Math.PI / 2;
      seg.add(leftSign);
      const rightSign = new THREE2.Mesh(sideSignGeo, signMats[(i + 2) % signMats.length]);
      rightSign.position.set(5.68, 4.4, 0);
      rightSign.rotation.y = -Math.PI / 2;
      seg.add(rightSign);
      if (i % 2 === 0) {
        const overheadSign = new THREE2.Mesh(gantrySignGeo, signMats[(i + 1) % signMats.length]);
        overheadSign.position.set(0, 6.45, -5.52);
        seg.add(overheadSign);
      }
      this.segments.push(seg);
      this.group.add(seg);
    }
    scene.add(this.group);
  }
  update(dt, speed, playerX, playerY, nitroActive, dronePos, time) {
    const moveZ = speed * dt;
    for (const seg of this.segments) {
      seg.position.z += moveZ;
      if (seg.position.z > TRACK_SEGMENT_LEN * 1.15) {
        seg.position.z -= this.totalLength;
      }
    }
    this.dirLight.position.set(playerX + 10, 22, 12);
    this.dirLight.target.position.set(playerX, 0, -8);
    this.playerLight.position.set(playerX, playerY + 1.8, 0.6);
    if (nitroActive) {
      this.playerLight.color.setHex(16758820);
      this.playerLight.intensity = 20 + Math.sin(time * 24) * 4;
    } else {
      this.playerLight.color.setHex(1632511);
      this.playerLight.intensity = 10;
    }
    this.droneLight.position.set(dronePos.x, dronePos.y + 0.6, dronePos.z);
    this.droneLight.intensity = 12 + Math.sin(time * 14) * 5;
  }
  dispose() {
    for (const tex of this.texturesToDispose) tex.dispose();
  }
};

// src/player.ts
import * as THREE3 from "three";
var PlayerController = class {
  group = new THREE3.Group();
  courierModel;
  pursuitDrone;
  contactShadow;
  nitroAura;
  parts;
  lane = 1;
  // 0 = left, 1 = center, 2 = right
  x = 0;
  y = 0;
  vy = 0;
  groundY = 0;
  isGrounded = true;
  slideTimer = 0;
  nitroTimer = 0;
  stumbleTimer = 0;
  invincibleTimer = 0;
  runPhase = 0;
  tiltZ = 0;
  droneX = 0;
  droneY = 1.6;
  droneZ = 5.4;
  // Physics tuning
  GRAVITY = -36;
  JUMP_VEL = 13.8;
  SLIDE_DURATION = 0.62;
  LANE_LERP_SPEED = 17;
  constructor(scene, courierTemplate, pursuitDroneTemplate) {
    this.courierModel = courierTemplate.clone(true);
    this.group.add(this.courierModel);
    this.parts = {
      root: this.courierModel,
      hips: this.courierModel.getObjectByName("Hips") ?? null,
      torso: this.courierModel.getObjectByName("Torso") ?? null,
      head: this.courierModel.getObjectByName("Head") ?? null,
      armL: this.courierModel.getObjectByName("ArmL") ?? null,
      armR: this.courierModel.getObjectByName("ArmR") ?? null,
      legL: this.courierModel.getObjectByName("LegL") ?? null,
      legR: this.courierModel.getObjectByName("LegR") ?? null
    };
    const shadowGeo = new THREE3.PlaneGeometry(1.4, 1.4);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE3.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      uniforms: { uOpacity: { value: 0.55 } },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          float d = length(vUv - 0.5) * 2.0;
          float alpha = (1.0 - smoothstep(0.15, 1.0, d)) * uOpacity;
          gl_FragColor = vec4(0.02, 0.03, 0.08, alpha);
        }
      `
    });
    this.contactShadow = new THREE3.Mesh(shadowGeo, shadowMat);
    this.contactShadow.position.y = 0.03;
    scene.add(this.contactShadow);
    const auraGeo = new THREE3.TorusGeometry(0.68, 0.05, 10, 28);
    auraGeo.rotateX(Math.PI / 2);
    const auraMat = new THREE3.MeshBasicMaterial({
      color: 16758820,
      transparent: true,
      opacity: 0,
      blending: THREE3.AdditiveBlending,
      depthWrite: false
    });
    this.nitroAura = new THREE3.Mesh(auraGeo, auraMat);
    this.nitroAura.position.y = 0.22;
    this.group.add(this.nitroAura);
    this.pursuitDrone = pursuitDroneTemplate.clone(true);
    this.pursuitDrone.position.set(0, this.droneY, this.droneZ);
    scene.add(this.pursuitDrone);
    scene.add(this.group);
  }
  reset() {
    this.lane = 1;
    this.x = LANE_X[1];
    this.y = 0;
    this.vy = 0;
    this.groundY = 0;
    this.isGrounded = true;
    this.slideTimer = 0;
    this.nitroTimer = 0;
    this.stumbleTimer = 0;
    this.invincibleTimer = 0;
    this.runPhase = 0;
    this.tiltZ = 0;
    this.droneX = 0;
    this.droneY = 1.65;
    this.droneZ = 5.4;
    this.group.position.set(this.x, this.y, 0);
    this.group.rotation.set(0, 0, 0);
    this.pursuitDrone.position.set(this.droneX, this.droneY, this.droneZ);
  }
  moveLane(delta) {
    const next = Math.max(0, Math.min(2, this.lane + delta));
    if (next === this.lane) return false;
    this.lane = next;
    return true;
  }
  jump() {
    if (this.isGrounded || this.y <= this.groundY + 0.14) {
      this.vy = this.JUMP_VEL;
      this.isGrounded = false;
      this.slideTimer = 0;
      return true;
    }
    return false;
  }
  slide() {
    if (!this.isGrounded) {
      this.vy = Math.min(this.vy, -24);
      this.slideTimer = this.SLIDE_DURATION;
      return true;
    }
    this.slideTimer = this.SLIDE_DURATION;
    return true;
  }
  activateNitro() {
    this.nitroTimer = NITRO_DURATION;
    this.stumbleTimer = 0;
  }
  /** Returns true if this stumble is fatal (Pursuit Drone already right behind player). */
  triggerStumble() {
    if (this.nitroTimer > 0 || this.invincibleTimer > 0) return false;
    if (this.stumbleTimer > 0) {
      this.droneZ = 1.25;
      return true;
    }
    this.stumbleTimer = 7;
    this.invincibleTimer = 0.9;
    return false;
  }
  getHitbox() {
    const halfW = 0.34;
    const height = this.slideTimer > 0 && this.isGrounded ? 0.72 : 1.68;
    return {
      minX: this.x - halfW,
      maxX: this.x + halfW,
      minY: this.y,
      maxY: this.y + height,
      minZ: -0.35,
      maxZ: 0.35
    };
  }
  update(dt, speed, playing, time, surfaceY) {
    this.groundY = surfaceY;
    if (this.slideTimer > 0) this.slideTimer = Math.max(0, this.slideTimer - dt);
    if (this.nitroTimer > 0) this.nitroTimer = Math.max(0, this.nitroTimer - dt);
    if (this.stumbleTimer > 0) this.stumbleTimer = Math.max(0, this.stumbleTimer - dt);
    if (this.invincibleTimer > 0) this.invincibleTimer = Math.max(0, this.invincibleTimer - dt);
    const targetX = LANE_X[this.lane];
    const dx = targetX - this.x;
    this.x += dx * Math.min(1, this.LANE_LERP_SPEED * dt);
    if (playing) {
      this.vy += this.GRAVITY * dt;
      this.y += this.vy * dt;
      if (this.y <= this.groundY) {
        this.y = this.groundY;
        this.vy = 0;
        this.isGrounded = true;
      } else {
        this.isGrounded = false;
      }
    } else {
      this.y = 0;
      this.vy = 0;
      this.isGrounded = true;
    }
    const desiredTilt = THREE3.MathUtils.clamp(-dx * 0.16, -0.32, 0.32);
    this.tiltZ += (desiredTilt - this.tiltZ) * Math.min(1, 14 * dt);
    this.group.position.set(this.x, this.y, 0);
    this.group.rotation.z = this.tiltZ;
    const heightAboveGround = Math.max(0, this.y - this.groundY);
    const shadowScale = Math.max(0.35, 1 - heightAboveGround * 0.18);
    this.contactShadow.position.set(this.x, this.groundY + 0.03, 0);
    this.contactShadow.scale.set(shadowScale, 1, shadowScale);
    const auraMat = this.nitroAura.material;
    if (this.nitroTimer > 0) {
      auraMat.opacity = 0.72 + Math.sin(time * 24) * 0.2;
      this.nitroAura.rotation.y += dt * 8;
    } else {
      auraMat.opacity = 0;
    }
    this.animateCourier(dt, speed, playing, time);
    const targetDroneZ = !playing ? 4.6 : this.nitroTimer > 0 ? 8.5 : this.stumbleTimer > 0 ? 2.15 : 5.5;
    const targetDroneY = this.y + (this.stumbleTimer > 0 ? 1.45 : 1.75) + Math.sin(time * 5.2) * 0.16;
    this.droneX += (this.x - this.droneX) * Math.min(1, 6.5 * dt);
    this.droneY += (targetDroneY - this.droneY) * Math.min(1, 6 * dt);
    this.droneZ += (targetDroneZ - this.droneZ) * Math.min(1, 4.5 * dt);
    this.pursuitDrone.position.set(this.droneX, this.droneY, this.droneZ);
    this.pursuitDrone.rotation.z = THREE3.MathUtils.clamp((this.droneX - this.x) * 0.25, -0.35, 0.35);
    this.pursuitDrone.rotation.x = this.stumbleTimer > 0 ? -0.18 : -0.06;
  }
  animateCourier(dt, speed, playing, time) {
    const { hips, torso, head, armL, armR, legL, legR } = this.parts;
    if (!hips || !torso || !armL || !armR || !legL || !legR) return;
    if (!playing) {
      const breathe = Math.sin(time * 3);
      hips.position.y = 0.92 + breathe * 0.02;
      hips.rotation.x = 0.04;
      torso.rotation.x = 0.08;
      legL.rotation.x = -0.08;
      legR.rotation.x = 0.08;
      armL.rotation.x = 0.15;
      armR.rotation.x = -0.15;
      if (head) head.rotation.y = Math.sin(time * 1.4) * 0.15;
      return;
    }
    const isSliding = this.slideTimer > 0 && this.isGrounded;
    const isAirborne = !this.isGrounded;
    if (isSliding) {
      hips.position.y = 0.36;
      hips.rotation.x = -1.12;
      torso.rotation.x = 0.28;
      legL.rotation.x = 0.25;
      legR.rotation.x = -0.55;
      armL.rotation.x = 0.6;
      armR.rotation.x = -0.6;
      if (head) head.rotation.x = 0.55;
      return;
    }
    if (head) head.rotation.set(0, 0, 0);
    if (isAirborne) {
      hips.position.y = 0.94;
      hips.rotation.x = 0.12;
      torso.rotation.x = 0.16;
      legL.rotation.x = -0.65;
      legR.rotation.x = 0.45;
      armL.rotation.x = -0.85;
      armR.rotation.x = 0.55;
      return;
    }
    this.runPhase += dt * (speed * 0.48);
    const s = Math.sin(this.runPhase);
    const c = Math.cos(this.runPhase);
    hips.position.y = 0.92 + Math.abs(c) * 0.07;
    hips.rotation.x = 0.08;
    torso.rotation.x = this.nitroTimer > 0 ? 0.32 : 0.18;
    const legAmp = this.nitroTimer > 0 ? 1.05 : 0.85;
    legL.rotation.x = s * legAmp;
    legR.rotation.x = -s * legAmp;
    armL.rotation.x = -s * 0.78;
    armR.rotation.x = s * 0.78;
  }
};

// src/obstacles.ts
import * as THREE4 from "three";
var ObstacleManager = class {
  group = new THREE4.Group();
  hazards = [];
  collectibles = [];
  models;
  nextId = 1;
  spawnCursorZ = -48;
  waveCount = 0;
  // Shared laser beam geometry & glowing material
  laserMat;
  // Pooled InstancedMesh particles (zero runtime material cloning)
  MAX_PARTICLES = 120;
  particles = [];
  particleMesh;
  dummy = new THREE4.Object3D();
  constructor(scene, models) {
    this.models = models;
    scene.add(this.group);
    this.laserMat = new THREE4.MeshStandardMaterial({
      color: 16717432,
      emissive: 16715878,
      emissiveIntensity: 3.4,
      roughness: 0.15,
      transparent: true,
      opacity: 0.92
    });
    const pGeo = new THREE4.OctahedronGeometry(0.14, 0);
    const pMat = new THREE4.MeshBasicMaterial({
      color: 16777215,
      transparent: true,
      opacity: 0.92,
      blending: THREE4.AdditiveBlending,
      depthWrite: false
    });
    this.particleMesh = new THREE4.InstancedMesh(pGeo, pMat, this.MAX_PARTICLES);
    this.particleMesh.instanceMatrix.setUsage(THREE4.DynamicDrawUsage);
    this.particleMesh.frustumCulled = false;
    const initColor = new THREE4.Color(2420991);
    for (let i = 0; i < this.MAX_PARTICLES; i++) {
      this.particles.push({
        active: false,
        x: 0,
        y: -50,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        life: 0,
        maxLife: 1,
        scale: 0
      });
      this.dummy.position.set(0, -50, 0);
      this.dummy.scale.setScalar(1e-3);
      this.dummy.updateMatrix();
      this.particleMesh.setMatrixAt(i, this.dummy.matrix);
      this.particleMesh.setColorAt(i, initColor);
    }
    this.particleMesh.instanceMatrix.needsUpdate = true;
    if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;
    scene.add(this.particleMesh);
  }
  reset() {
    for (const h of this.hazards) this.group.remove(h.mesh);
    for (const c of this.collectibles) this.group.remove(c.mesh);
    this.hazards = [];
    this.collectibles = [];
    this.waveCount = 0;
    this.spawnCursorZ = -48;
    for (const p of this.particles) {
      p.active = false;
      p.life = 0;
    }
    this.spawnShardLine(1, -18, 5, 3, 0.75);
    while (this.spawnCursorZ > -180) {
      this.spawnNextWave();
    }
  }
  spawnBurst(x, y, z, colorHex, count, speedScale = 1) {
    const col = new THREE4.Color(colorHex);
    let spawned = 0;
    for (let i = 0; i < this.MAX_PARTICLES && spawned < count; i++) {
      const p = this.particles[i];
      if (p.active) continue;
      p.active = true;
      p.x = x + (Math.random() - 0.5) * 0.4;
      p.y = y + (Math.random() - 0.5) * 0.4;
      p.z = z + (Math.random() - 0.5) * 0.4;
      const angle = Math.random() * Math.PI * 2;
      const spd = (2.5 + Math.random() * 6.5) * speedScale;
      p.vx = Math.cos(angle) * spd;
      p.vy = (2 + Math.random() * 6.5) * speedScale;
      p.vz = Math.sin(angle) * spd;
      p.maxLife = 0.35 + Math.random() * 0.35;
      p.life = p.maxLife;
      p.scale = 0.7 + Math.random() * 1.1;
      this.particleMesh.setColorAt(i, col);
      spawned++;
    }
    if (spawned > 0 && this.particleMesh.instanceColor) {
      this.particleMesh.instanceColor.needsUpdate = true;
    }
  }
  spawnTrain(lane, z, moving) {
    const mesh = this.models.train.clone(true);
    mesh.position.set(LANE_X[lane], 0, z);
    this.group.add(mesh);
    this.hazards.push({
      id: this.nextId++,
      kind: moving ? "train_moving" : "train_static",
      lane,
      lanesCovered: [lane],
      mesh,
      z,
      length: 12,
      extraSpeed: moving ? 16 : 0,
      laserHigh: false,
      smashed: false,
      smashVx: 0,
      smashVy: 0,
      smashVz: 0,
      smashSpin: 0
    });
  }
  spawnRampWithTrain(lane, z, withNitro) {
    const rampMesh = this.models.trainRamp.clone(true);
    rampMesh.position.set(LANE_X[lane], 0, z);
    this.group.add(rampMesh);
    this.hazards.push({
      id: this.nextId++,
      kind: "train_ramp",
      lane,
      lanesCovered: [lane],
      mesh: rampMesh,
      z,
      length: 9,
      extraSpeed: 0,
      laserHigh: false,
      smashed: false,
      smashVx: 0,
      smashVy: 0,
      smashVz: 0,
      smashSpin: 0
    });
    this.spawnTrain(lane, z - 10.5, false);
    for (let i = 0; i < 4; i++) {
      const frac = i / 3;
      const sz = z + 3.2 - frac * 7.2;
      const sy = 0.9 + frac * (TRAIN_ROOF_Y - 0.15);
      this.spawnCollectible("shard", lane, sy, sz);
    }
    this.spawnShardLine(lane, z - 7, 4, 2.6, TRAIN_ROOF_Y + 0.75);
    if (withNitro) {
      this.spawnCollectible("nitro", lane, TRAIN_ROOF_Y + 0.9, z - 14.5);
    }
  }
  spawnBarrier(lane, z, high) {
    const mesh = (high ? this.models.barrierHigh : this.models.barrierLow).clone(true);
    mesh.position.set(LANE_X[lane], 0, z);
    this.group.add(mesh);
    this.hazards.push({
      id: this.nextId++,
      kind: high ? "barrier_high" : "barrier_low",
      lane,
      lanesCovered: [lane],
      mesh,
      z,
      length: 0.7,
      extraSpeed: 0,
      laserHigh: high,
      smashed: false,
      smashVx: 0,
      smashVy: 0,
      smashVz: 0,
      smashSpin: 0
    });
  }
  spawnPatrolLaser(lane, z, high, spanTwo) {
    const holder = new THREE4.Group();
    const drone = this.models.patrolDrone.clone(true);
    const beamY = high ? 1.48 : 0.72;
    const droneY = high ? 2.15 : 1.55;
    let lanesCovered = [lane];
    let beamCenterX = LANE_X[lane];
    let beamWidth = 2.65;
    if (spanTwo) {
      const otherLane = lane === 2 ? 1 : lane + 1;
      lanesCovered = [Math.min(lane, otherLane), Math.max(lane, otherLane)];
      beamCenterX = (LANE_X[lanesCovered[0]] + LANE_X[lanesCovered[1]]) * 0.5;
      beamWidth = 5.55;
    }
    drone.position.set(beamCenterX, droneY, 0);
    holder.add(drone);
    const beamGeo = new THREE4.CylinderGeometry(0.085, 0.085, beamWidth, 10);
    beamGeo.rotateZ(Math.PI / 2);
    const beam = new THREE4.Mesh(beamGeo, this.laserMat);
    beam.position.set(beamCenterX, beamY, 0);
    beam.name = "LaserBeam";
    holder.add(beam);
    const beam2 = new THREE4.Mesh(beamGeo, this.laserMat);
    beam2.position.set(beamCenterX, beamY + (high ? 0.32 : -0.22), 0);
    beam2.scale.set(1, 0.6, 0.6);
    holder.add(beam2);
    holder.position.set(0, 0, z);
    this.group.add(holder);
    this.hazards.push({
      id: this.nextId++,
      kind: "patrol_laser",
      lane,
      lanesCovered,
      mesh: holder,
      z,
      length: 0.75,
      extraSpeed: 0,
      laserHigh: high,
      smashed: false,
      smashVx: 0,
      smashVy: 0,
      smashVz: 0,
      smashSpin: 0
    });
  }
  spawnCollectible(kind, lane, y, z) {
    const template = kind === "nitro" ? this.models.nitroCell : this.models.shard;
    const mesh = template.clone(true);
    const x = LANE_X[lane];
    mesh.position.set(x, y, z);
    this.group.add(mesh);
    this.collectibles.push({
      kind,
      lane,
      mesh,
      x,
      y,
      z,
      collected: false,
      phase: Math.random() * Math.PI * 2
    });
  }
  spawnShardLine(lane, startZ, count, spacing, y) {
    for (let i = 0; i < count; i++) {
      this.spawnCollectible("shard", lane, y, startZ - i * spacing);
    }
  }
  spawnShardJumpArc(lane, centerZ) {
    const offsets = [-3.6, -1.8, 0, 1.8, 3.6];
    const heights = [0.85, 1.75, 2.25, 1.75, 0.85];
    for (let i = 0; i < offsets.length; i++) {
      this.spawnCollectible("shard", lane, heights[i], centerZ + offsets[i]);
    }
  }
  spawnNextWave() {
    this.waveCount++;
    const z = this.spawnCursorZ;
    const pattern = this.waveCount % 6;
    const giveNitro = this.waveCount % 5 === 2;
    if (pattern === 1) {
      const rampLane = Math.floor(Math.random() * 3);
      const otherLanes = [0, 1, 2].filter((l) => l !== rampLane);
      this.spawnRampWithTrain(rampLane, z, giveNitro);
      this.spawnBarrier(otherLanes[0], z - 4, false);
      this.spawnShardLine(otherLanes[1], z + 2, 5, 2.8, 0.75);
      this.spawnCursorZ -= 36;
    } else if (pattern === 2) {
      const high = Math.random() < 0.55;
      const startLane = Math.random() < 0.5 ? 0 : 1;
      this.spawnPatrolLaser(startLane, z, high, true);
      if (high) {
        this.spawnShardLine(startLane, z + 3, 4, 2.4, 0.52);
      } else {
        this.spawnShardJumpArc(startLane, z);
      }
      const freeLane = startLane === 0 ? 2 : 0;
      if (giveNitro) {
        this.spawnCollectible("nitro", freeLane, 0.95, z - 2);
      } else {
        this.spawnShardLine(freeLane, z + 2, 4, 2.8, 0.75);
      }
      this.spawnCursorZ -= 26;
    } else if (pattern === 3) {
      const openLane = Math.floor(Math.random() * 3);
      const blocked = [0, 1, 2].filter((l) => l !== openLane);
      this.spawnTrain(blocked[0], z - 24, true);
      this.spawnTrain(blocked[1], z - 4, false);
      this.spawnShardLine(openLane, z + 2, 6, 2.7, 0.75);
      if (giveNitro) {
        this.spawnCollectible("nitro", openLane, 0.95, z - 16);
      }
      this.spawnCursorZ -= 34;
    } else if (pattern === 4) {
      const lanes = [0, 1, 2].sort(() => Math.random() - 0.5);
      this.spawnBarrier(lanes[0], z, false);
      this.spawnShardJumpArc(lanes[0], z);
      this.spawnBarrier(lanes[1], z - 2, true);
      this.spawnShardLine(lanes[1], z + 2, 4, 2.4, 0.52);
      this.spawnBarrier(lanes[2], z - 12, false);
      this.spawnCursorZ -= 28;
    } else if (pattern === 5) {
      const l1 = Math.floor(Math.random() * 3);
      const l2 = (l1 + 1) % 3;
      this.spawnPatrolLaser(l1, z, false, false);
      this.spawnPatrolLaser(l2, z - 8, true, true);
      this.spawnShardJumpArc(l1, z);
      if (giveNitro) {
        this.spawnCollectible("nitro", (l1 + 2) % 3, 0.95, z - 3);
      }
      this.spawnCursorZ -= 28;
    } else {
      const rampLane = Math.random() < 0.5 ? 0 : 2;
      const otherEdge = rampLane === 0 ? 2 : 0;
      this.spawnRampWithTrain(rampLane, z, giveNitro);
      this.spawnTrain(otherEdge, z - 22, true);
      this.spawnBarrier(1, z - 10, true);
      this.spawnCursorZ -= 38;
    }
  }
  /** Compute the walkable surface height under the player at (x, z=0) given current y. */
  getSurfaceY(playerX, playerY) {
    let bestY = 0;
    for (const h of this.hazards) {
      if (h.smashed) continue;
      if (h.kind !== "train_static" && h.kind !== "train_moving" && h.kind !== "train_ramp") continue;
      const lx = LANE_X[h.lane];
      if (Math.abs(playerX - lx) > 1.25) continue;
      const halfLen = h.length * 0.5;
      if (0 < h.z - halfLen - 0.3 || 0 > h.z + halfLen + 0.3) continue;
      if (h.kind === "train_ramp") {
        const frac = THREE4.MathUtils.clamp((h.z + halfLen - 0) / h.length, 0, 1);
        const rampY = 0.2 + frac * (TRAIN_ROOF_Y - 0.2);
        if (playerY >= rampY - 0.85) {
          bestY = Math.max(bestY, rampY);
        }
      } else {
        if (playerY >= TRAIN_ROOF_Y - 0.7) {
          bestY = Math.max(bestY, TRAIN_ROOF_Y);
        }
      }
    }
    return bestY;
  }
  smashHazard(h) {
    if (h.smashed) return;
    h.smashed = true;
    const dir = h.lane === 0 ? -1 : h.lane === 2 ? 1 : Math.random() < 0.5 ? -1 : 1;
    h.smashVx = dir * (10 + Math.random() * 6);
    h.smashVy = 10 + Math.random() * 5;
    h.smashVz = -26;
    h.smashSpin = (Math.random() - 0.5) * 14;
    this.spawnBurst(LANE_X[h.lane], 1.5, h.z, 16758820, 22, 1.4);
  }
  update(dt, speed, time) {
    this.spawnCursorZ += speed * dt;
    while (this.spawnCursorZ > -185) {
      this.spawnNextWave();
    }
    this.laserMat.emissiveIntensity = 2.8 + Math.sin(time * 18) * 0.8;
    for (let i = this.hazards.length - 1; i >= 0; i--) {
      const h = this.hazards[i];
      if (h.smashed) {
        h.smashVy -= 28 * dt;
        h.mesh.position.x += h.smashVx * dt;
        h.mesh.position.y += h.smashVy * dt;
        h.mesh.position.z += (h.smashVz + speed) * dt;
        h.mesh.rotation.x += h.smashSpin * dt;
        h.mesh.rotation.z += h.smashSpin * 0.7 * dt;
        h.z = h.mesh.position.z;
      } else {
        h.z += (speed + h.extraSpeed) * dt;
        h.mesh.position.z = h.z;
      }
      if (h.z > 24 || h.mesh.position.y < -15) {
        this.group.remove(h.mesh);
        this.hazards.splice(i, 1);
      }
    }
    for (let i = this.collectibles.length - 1; i >= 0; i--) {
      const c = this.collectibles[i];
      c.z += speed * dt;
      c.mesh.position.z = c.z;
      c.mesh.position.y = c.y + Math.sin(time * 4.2 + c.phase) * 0.14;
      c.mesh.rotation.y += (c.kind === "nitro" ? 3.2 : 2.6) * dt;
      if (c.collected || c.z > 14) {
        this.group.remove(c.mesh);
        this.collectibles.splice(i, 1);
      }
    }
    let anyDirty = false;
    for (let i = 0; i < this.MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      anyDirty = true;
      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        this.dummy.position.set(0, -50, 0);
        this.dummy.scale.setScalar(1e-3);
        this.dummy.updateMatrix();
        this.particleMesh.setMatrixAt(i, this.dummy.matrix);
        continue;
      }
      p.vy -= 18 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += (p.vz + speed * 0.4) * dt;
      const frac = p.life / p.maxLife;
      this.dummy.position.set(p.x, p.y, p.z);
      this.dummy.rotation.set(p.life * 8, p.life * 6, 0);
      this.dummy.scale.setScalar(p.scale * frac);
      this.dummy.updateMatrix();
      this.particleMesh.setMatrixAt(i, this.dummy.matrix);
    }
    if (anyDirty) {
      this.particleMesh.instanceMatrix.needsUpdate = true;
    }
  }
};

// src/input.ts
var InputController = class {
  callbacks;
  targetEl;
  pointerActive = false;
  startX = 0;
  startY = 0;
  swiped = false;
  SWIPE_THRESHOLD = 28;
  // Gamepad edge-detection state
  gpPrev = { left: false, right: false, jump: false, slide: false, pause: false };
  constructor(targetEl, callbacks) {
    this.targetEl = targetEl;
    this.callbacks = callbacks;
    window.addEventListener("keydown", this.handleKeyDown, { passive: false });
    targetEl.addEventListener("pointerdown", this.handlePointerDown);
    targetEl.addEventListener("pointermove", this.handlePointerMove);
    window.addEventListener("pointerup", this.handlePointerUp);
    window.addEventListener("pointercancel", this.handlePointerUp);
  }
  handleKeyDown = (e) => {
    this.callbacks.onUserGesture();
    if (e.repeat) return;
    switch (e.code) {
      case "ArrowLeft":
      case "KeyA":
        e.preventDefault();
        this.callbacks.onAction("left");
        break;
      case "ArrowRight":
      case "KeyD":
        e.preventDefault();
        this.callbacks.onAction("right");
        break;
      case "ArrowUp":
      case "KeyW":
        e.preventDefault();
        this.callbacks.onAction("jump");
        break;
      case "Space":
        e.preventDefault();
        this.callbacks.onAction("confirm");
        this.callbacks.onAction("jump");
        break;
      case "ArrowDown":
      case "KeyS":
        e.preventDefault();
        this.callbacks.onAction("slide");
        break;
      case "Escape":
      case "KeyP":
        e.preventDefault();
        this.callbacks.onAction("pause");
        break;
      case "KeyM":
        e.preventDefault();
        this.callbacks.onAction("mute");
        break;
      case "Enter":
        this.callbacks.onAction("confirm");
        break;
    }
  };
  handlePointerDown = (e) => {
    this.callbacks.onUserGesture();
    this.pointerActive = true;
    this.swiped = false;
    this.startX = e.clientX;
    this.startY = e.clientY;
  };
  handlePointerMove = (e) => {
    if (!this.pointerActive || this.swiped) return;
    const dx = e.clientX - this.startX;
    const dy = e.clientY - this.startY;
    const adx = Math.abs(dx);
    const ady = Math.abs(dy);
    if (adx < this.SWIPE_THRESHOLD && ady < this.SWIPE_THRESHOLD) return;
    this.swiped = true;
    if (adx > ady) {
      this.callbacks.onAction(dx > 0 ? "right" : "left");
    } else {
      this.callbacks.onAction(dy < 0 ? "jump" : "slide");
    }
  };
  handlePointerUp = () => {
    this.pointerActive = false;
    this.swiped = false;
  };
  pollGamepad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = pads[0];
    if (!pad) return;
    const ax = pad.axes[0] ?? 0;
    const ay = pad.axes[1] ?? 0;
    const left = ax < -0.5 || Boolean(pad.buttons[14]?.pressed);
    const right = ax > 0.5 || Boolean(pad.buttons[15]?.pressed);
    const jump = ay < -0.5 || Boolean(pad.buttons[0]?.pressed) || Boolean(pad.buttons[12]?.pressed);
    const slide = ay > 0.5 || Boolean(pad.buttons[1]?.pressed) || Boolean(pad.buttons[13]?.pressed);
    const pause = Boolean(pad.buttons[9]?.pressed);
    if (left && !this.gpPrev.left) this.callbacks.onAction("left");
    if (right && !this.gpPrev.right) this.callbacks.onAction("right");
    if (jump && !this.gpPrev.jump) this.callbacks.onAction("jump");
    if (slide && !this.gpPrev.slide) this.callbacks.onAction("slide");
    if (pause && !this.gpPrev.pause) this.callbacks.onAction("pause");
    this.gpPrev = { left, right, jump, slide, pause };
  }
  dispose() {
    window.removeEventListener("keydown", this.handleKeyDown);
    this.targetEl.removeEventListener("pointerdown", this.handlePointerDown);
    this.targetEl.removeEventListener("pointermove", this.handlePointerMove);
    window.removeEventListener("pointerup", this.handlePointerUp);
    window.removeEventListener("pointercancel", this.handlePointerUp);
  }
};

// src/shaderWarmup.ts
import * as THREE5 from "three";
async function warmupShaders({
  renderer,
  scene,
  camera,
  composer,
  deferredObjects = [],
  textures = []
}) {
  const savedState = [];
  const liveVisibleLights = /* @__PURE__ */ new Set();
  scene.traverseVisible((obj) => {
    if (obj instanceof THREE5.Light) liveVisibleLights.add(obj);
  });
  const stagingGroup = new THREE5.Group();
  stagingGroup.name = "_ShaderWarmupStaging";
  for (const obj of deferredObjects) {
    if (!obj.parent) stagingGroup.add(obj);
  }
  if (stagingGroup.children.length > 0) scene.add(stagingGroup);
  const prevTarget = renderer.getRenderTarget();
  const usesOffscreenPass = composer !== void 0 && composer.passes.filter((pass) => pass.enabled).length > 1;
  try {
    scene.traverse((obj) => {
      if (obj instanceof THREE5.Light) {
        if (obj.visible && !liveVisibleLights.has(obj)) {
          savedState.push({
            obj,
            visible: obj.visible,
            frustumCulled: obj.frustumCulled
          });
          obj.visible = false;
        }
        return;
      }
      if (obj instanceof THREE5.Camera) return;
      if (!obj.visible || obj.frustumCulled) {
        savedState.push({
          obj,
          visible: obj.visible,
          frustumCulled: obj.frustumCulled
        });
        obj.visible = true;
        obj.frustumCulled = false;
      }
    });
    for (const tex of textures) renderer.initTexture(tex);
    if (usesOffscreenPass && composer) {
      renderer.setRenderTarget(composer.readBuffer);
    }
    await renderer.compileAsync(scene, camera);
    if (usesOffscreenPass) renderer.setRenderTarget(prevTarget);
    if (composer) composer.render();
    else renderer.render(scene, camera);
    await new Promise((resolve) => requestAnimationFrame(() => resolve()));
  } finally {
    if (usesOffscreenPass) renderer.setRenderTarget(prevTarget);
    for (const entry of savedState) {
      entry.obj.visible = entry.visible;
      entry.obj.frustumCulled = entry.frustumCulled;
    }
    if (stagingGroup.parent) {
      for (const child of [...stagingGroup.children]) stagingGroup.remove(child);
      scene.remove(stagingGroup);
    }
  }
}

// src/game.ts
var NeonRailGame = class {
  canvas;
  renderer;
  scene;
  camera;
  composer;
  bloomPass;
  timer = new THREE6.Timer();
  assets;
  world;
  player;
  obstacles;
  input;
  // Game state
  screen = "title";
  score = 0;
  highScore = 0;
  distance = 0;
  shards = 0;
  shardStreak = 0;
  combo = 1;
  speed = BASE_SPEED;
  elapsed = 0;
  cause = "";
  prevLane = 1;
  audioStarted = false;
  shakeTime = 0;
  shakeMag = 0;
  bannerTimer = 0;
  simAccumulator = 0;
  rafId = 0;
  disposed = false;
  // UI elements
  elLoadingGate = document.getElementById("loading-gate");
  elHud = document.getElementById("hud");
  elTitle = document.getElementById("title-overlay");
  elPause = document.getElementById("pause-overlay");
  elGameOver = document.getElementById("gameover-overlay");
  elStartBtn = document.getElementById("start-btn");
  elRestartBtn = document.getElementById("restart-btn");
  elResumeBtn = document.getElementById("resume-btn");
  elPauseRestartBtn = document.getElementById("pause-restart-btn");
  elMuteBtn = document.getElementById("mute-btn");
  elPauseBtn = document.getElementById("pause-btn");
  elHudScore = document.getElementById("hud-score");
  elHudDist = document.getElementById("hud-dist");
  elHudShards = document.getElementById("hud-shards");
  elHudCombo = document.getElementById("hud-combo");
  elNitroWrap = document.getElementById("nitro-wrap");
  elNitroFill = document.getElementById("nitro-fill");
  elStatusBanner = document.getElementById("status-banner");
  elTitleBest = document.getElementById("title-best");
  elControlsHint = document.getElementById("controls-hint");
  elGoCause = document.getElementById("gameover-cause");
  elGoScore = document.getElementById("go-score");
  elGoBest = document.getElementById("go-best");
  elGoDist = document.getElementById("go-dist");
  elGoShards = document.getElementById("go-shards");
  constructor(canvas, assets) {
    this.canvas = canvas;
    this.assets = assets;
    this.renderer = new THREE6.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.outputColorSpace = THREE6.SRGBColorSpace;
    this.renderer.toneMapping = THREE6.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE6.PCFShadowMap;
    this.scene = new THREE6.Scene();
    this.camera = new THREE6.PerspectiveCamera(60, window.innerWidth / Math.max(1, window.innerHeight), 0.1, 320);
    this.camera.position.set(0, 3.65, 6.6);
    this.camera.lookAt(0, 1.35, -14);
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(
      new THREE6.Vector2(Math.max(1, Math.floor(window.innerWidth * 0.5)), Math.max(1, Math.floor(window.innerHeight * 0.5))),
      0.22,
      0.36,
      0.94
    );
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());
    this.world = new CyberpunkWorld(
      this.scene,
      this.renderer,
      assets.textures.trackAlbedo,
      assets.textures.tunnelWallAlbedo
    );
    this.player = new PlayerController(this.scene, assets.models.courier, assets.models.pursuitDrone);
    this.obstacles = new ObstacleManager(this.scene, assets.models);
    this.obstacles.reset();
    this.input = new InputController(canvas, {
      onAction: (action) => this.handleAction(action),
      onUserGesture: () => this.unlockAudio()
    });
    if (window.matchMedia && window.matchMedia("(pointer: coarse)").matches) {
      this.elControlsHint.innerHTML = "<strong>Swipe Left / Right</strong> Switch Lanes &bull; <strong>Swipe Up</strong> Jump &bull; <strong>Swipe Down</strong> Slide";
    }
    this.elStartBtn.addEventListener("click", () => {
      this.unlockAudio();
      this.assets.audio.playSfx("ui");
      this.startRun();
    });
    this.elRestartBtn.addEventListener("click", () => {
      this.unlockAudio();
      this.assets.audio.playSfx("ui");
      this.startRun();
    });
    this.elResumeBtn.addEventListener("click", () => {
      this.unlockAudio();
      this.assets.audio.playSfx("ui");
      this.resume();
    });
    this.elPauseRestartBtn.addEventListener("click", () => {
      this.unlockAudio();
      this.assets.audio.playSfx("ui");
      this.startRun();
    });
    this.elMuteBtn.addEventListener("click", () => {
      this.unlockAudio();
      this.toggleMute();
    });
    this.elPauseBtn.addEventListener("click", () => {
      this.unlockAudio();
      this.assets.audio.playSfx("ui");
      if (this.screen === "playing") this.pause();
      else if (this.screen === "paused") this.resume();
    });
    window.addEventListener("resize", this.handleResize);
    canvas.addEventListener("webglcontextlost", this.handleContextLost, false);
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    this.handleResize();
    this.updateMuteButton();
    this.registerWindowHandle();
  }
  async init() {
    const savedBest = await loadState("high_score", 0);
    if (Number.isFinite(savedBest) && savedBest > 0) {
      this.highScore = Math.floor(savedBest);
      this.elTitleBest.textContent = String(this.highScore);
    }
    await warmupShaders({
      renderer: this.renderer,
      scene: this.scene,
      camera: this.camera,
      composer: this.composer,
      deferredObjects: [
        this.assets.models.train,
        this.assets.models.trainRamp,
        this.assets.models.patrolDrone,
        this.assets.models.barrierLow,
        this.assets.models.barrierHigh,
        this.assets.models.shard,
        this.assets.models.nitroCell
      ],
      textures: [this.assets.textures.trackAlbedo, this.assets.textures.tunnelWallAlbedo]
    });
    this.elLoadingGate.setAttribute("data-gate", "ready");
    this.elStartBtn.setAttribute("data-gate", "ready");
    this.elStartBtn.disabled = false;
    this.setScreen("title");
    this.timer.reset();
    this.rafId = requestAnimationFrame(this.loop);
  }
  unlockAudio() {
    this.assets.audio.unlock();
    if (!this.audioStarted) {
      this.audioStarted = true;
      this.assets.audio.playBgm("bgm", { loop: true, volume: 0.42, fadeMs: 500 });
    }
  }
  toggleMute() {
    this.assets.audio.toggleMute();
    this.updateMuteButton();
  }
  updateMuteButton() {
    this.elMuteBtn.textContent = this.assets.audio.isMuted() ? "OFF" : "SFX";
  }
  setScreen(next) {
    this.screen = next;
    this.elTitle.classList.toggle("visible", next === "title");
    this.elPause.classList.toggle("visible", next === "paused");
    this.elGameOver.classList.toggle("visible", next === "gameover");
    this.elHud.classList.toggle("visible", next === "playing" || next === "paused");
    this.syncHandleState();
  }
  startRun() {
    this.score = 0;
    this.distance = 0;
    this.shards = 0;
    this.shardStreak = 0;
    this.combo = 1;
    this.speed = BASE_SPEED;
    this.cause = "";
    this.prevLane = 1;
    this.shakeTime = 0;
    this.bannerTimer = 0;
    this.elStatusBanner.classList.remove("visible");
    this.player.reset();
    this.obstacles.reset();
    this.setScreen("playing");
    this.updateHud();
  }
  pause() {
    if (this.screen === "playing") {
      this.setScreen("paused");
    }
  }
  resume() {
    if (this.screen === "paused") {
      this.timer.reset();
      this.setScreen("playing");
    }
  }
  triggerGameOver(reason) {
    if (this.screen !== "playing") return;
    this.cause = reason;
    this.assets.audio.playSfx("gameover");
    this.addShake(0.35, 0.45);
    this.obstacles.spawnBurst(this.player.x, this.player.y + 1, 0, 16720984, 28, 1.3);
    if (this.score > this.highScore) {
      this.highScore = Math.floor(this.score);
      void saveState("high_score", this.highScore);
    }
    this.elGoCause.textContent = reason;
    this.elGoScore.textContent = String(Math.floor(this.score));
    this.elGoBest.textContent = String(this.highScore);
    this.elGoDist.textContent = `${Math.floor(this.distance)}m`;
    this.elGoShards.textContent = String(this.shards);
    this.elTitleBest.textContent = String(this.highScore);
    this.setScreen("gameover");
  }
  showBanner(text, style, duration = 1.6) {
    this.elStatusBanner.textContent = text;
    this.elStatusBanner.classList.remove("nitro", "danger");
    if (style !== "default") this.elStatusBanner.classList.add(style);
    this.elStatusBanner.classList.add("visible");
    this.bannerTimer = duration;
  }
  addShake(duration, magnitude) {
    this.shakeTime = Math.max(this.shakeTime, duration);
    this.shakeMag = Math.max(this.shakeMag, magnitude);
  }
  handleAction(action) {
    if (action === "mute") {
      this.toggleMute();
      return;
    }
    if (action === "pause") {
      if (this.screen === "playing") this.pause();
      else if (this.screen === "paused") this.resume();
      return;
    }
    if (action === "confirm") {
      if (this.screen === "title" && !this.elStartBtn.disabled) {
        this.assets.audio.playSfx("ui");
        this.startRun();
        return;
      }
      if (this.screen === "gameover") {
        this.assets.audio.playSfx("ui");
        this.startRun();
        return;
      }
    }
    if (this.screen !== "playing") return;
    if (action === "left") {
      this.prevLane = this.player.lane;
      if (this.player.moveLane(-1)) {
        this.assets.audio.playSfx("lane", { jitter: 0.08 });
      }
    } else if (action === "right") {
      this.prevLane = this.player.lane;
      if (this.player.moveLane(1)) {
        this.assets.audio.playSfx("lane", { jitter: 0.08 });
      }
    } else if (action === "jump") {
      if (this.player.jump()) {
        this.assets.audio.playSfx("jump", { jitter: 0.06 });
      }
    } else if (action === "slide") {
      if (this.player.slide()) {
        this.assets.audio.playSfx("slide", { jitter: 0.06 });
      }
    }
  }
  stepSimulation(dt) {
    this.elapsed += dt;
    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) {
        this.elStatusBanner.classList.remove("visible");
      }
    }
    if (this.shakeTime > 0) {
      this.shakeTime = Math.max(0, this.shakeTime - dt);
    }
    const isPlaying = this.screen === "playing";
    const isNitro = this.player.nitroTimer > 0;
    if (isPlaying) {
      const baseTarget = Math.min(MAX_SPEED, BASE_SPEED + this.distance * 0.015);
      const targetSpeed = baseTarget + (isNitro ? NITRO_BONUS_SPEED : 0);
      this.speed += (targetSpeed - this.speed) * Math.min(1, 5 * dt);
      const distDelta = this.speed * dt;
      this.distance += distDelta;
      this.score += distDelta * 2.2 * this.combo;
      const surfaceY = this.obstacles.getSurfaceY(this.player.x, this.player.y);
      this.player.update(dt, this.speed, true, this.elapsed, surfaceY);
      this.obstacles.update(dt, this.speed, this.elapsed);
      if (isNitro && Math.random() < 0.65) {
        this.obstacles.spawnBurst(this.player.x, this.player.y + 0.85, 0.5, 16758820, 1, 0.5);
      }
      this.checkCollisions();
      this.updateHud();
    } else {
      const idleSpeed = this.screen === "title" ? 14 : 0;
      this.player.update(dt, idleSpeed, false, this.elapsed, 0);
      if (idleSpeed > 0) {
        this.world.update(
          dt,
          idleSpeed,
          this.player.x,
          this.player.y,
          false,
          this.player.pursuitDrone.position,
          this.elapsed
        );
      }
      this.syncHandleState();
      return;
    }
    this.world.update(
      dt,
      this.speed,
      this.player.x,
      this.player.y,
      isNitro,
      this.player.pursuitDrone.position,
      this.elapsed
    );
    this.syncHandleState();
  }
  checkCollisions() {
    const hb = this.player.getHitbox();
    const isNitro = this.player.nitroTimer > 0;
    for (const c of this.obstacles.collectibles) {
      if (c.collected) continue;
      if (Math.abs(c.z) > 1.35) continue;
      if (Math.abs(c.x - this.player.x) > 1.15) continue;
      if (c.y < hb.minY - 0.5 || c.y > hb.maxY + 0.65) continue;
      c.collected = true;
      if (c.kind === "shard") {
        this.shards++;
        this.shardStreak++;
        this.combo = Math.min(8, 1 + Math.floor(this.shardStreak / 5));
        this.score += 100 * this.combo;
        this.assets.audio.playSfx("shard", { rate: 0.96 + Math.min(0.28, this.combo * 0.03), jitter: 0.03 });
        this.obstacles.spawnBurst(c.x, c.y + 0.3, c.z, 2025727, 8, 0.8);
      } else {
        this.player.activateNitro();
        this.score += 300 * this.combo;
        this.assets.audio.playSfx("nitro");
        this.obstacles.spawnBurst(c.x, c.y + 0.4, c.z, 16758820, 18, 1.2);
        this.showBanner("NITRO OVERDRIVE!", "nitro", 2);
        this.addShake(0.2, 0.16);
      }
    }
    for (const h of this.obstacles.hazards) {
      if (h.smashed) continue;
      const halfLen = h.length * 0.5;
      if (hb.maxZ < h.z - halfLen || hb.minZ > h.z + halfLen) continue;
      if (h.kind === "train_ramp") continue;
      let laneHit = false;
      for (const lc of h.lanesCovered) {
        if (Math.abs(this.player.x - LANE_X[lc]) < 1.08) {
          laneHit = true;
          break;
        }
      }
      if (!laneHit) continue;
      if (h.kind === "train_static" || h.kind === "train_moving") {
        if (hb.minY >= TRAIN_ROOF_Y - 0.55) continue;
      } else if (h.kind === "barrier_low") {
        if (hb.minY >= 0.88) continue;
      } else if (h.kind === "barrier_high") {
        if (hb.maxY <= 1.18 || hb.minY >= 2.7) continue;
      } else if (h.kind === "patrol_laser") {
        if (h.laserHigh && hb.maxY <= 1.18) continue;
        if (!h.laserHigh && hb.minY >= 0.9) continue;
      }
      if (isNitro) {
        this.obstacles.smashHazard(h);
        this.score += 250 * this.combo;
        this.assets.audio.playSfx("smash", { jitter: 0.08 });
        this.addShake(0.18, 0.22);
        this.showBanner(`SMASH +${250 * this.combo}!`, "nitro", 0.9);
        continue;
      }
      const isTrain = h.kind === "train_static" || h.kind === "train_moving";
      const isSideScrape = isTrain && this.prevLane !== this.player.lane && h.z > -halfLen + 1.2 && h.z < halfLen - 0.8;
      if (isSideScrape) {
        this.player.lane = this.prevLane;
        this.shardStreak = 0;
        this.combo = 1;
        const caught = this.player.triggerStumble();
        if (caught) {
          this.triggerGameOver("CAUGHT BY PURSUIT DRONE");
          return;
        }
        this.assets.audio.playSfx("stumble");
        this.addShake(0.24, 0.28);
        this.obstacles.spawnBurst(this.player.x, this.player.y + 1, 0, 16733491, 14, 1);
        this.showBanner("PURSUIT DRONE CLOSING!", "danger", 2);
        if (navigator.vibrate) navigator.vibrate(25);
        continue;
      }
      if (h.kind === "patrol_laser") {
        this.assets.audio.playSfx("laser");
        this.triggerGameOver("LASER INTERCEPT");
      } else if (isTrain) {
        this.triggerGameOver("TRAIN COLLISION");
      } else {
        this.triggerGameOver("SECURITY BARRIER IMPACT");
      }
      return;
    }
  }
  updateCamera(dt) {
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    const isPortrait = aspect < 1;
    const isNitro = this.player.nitroTimer > 0;
    const baseFov = isPortrait ? Math.min(78, 58 / Math.pow(aspect, 0.3)) : 60;
    const targetFov = baseFov + (isNitro ? 10 : 0);
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, 6 * dt);
      this.camera.updateProjectionMatrix();
    }
    if (this.screen === "title") {
      const sway = Math.sin(this.elapsed * 0.65) * 1.1;
      this.camera.position.set(sway, 3.2, isPortrait ? 7.6 : 6.2);
      this.camera.lookAt(0, 1.5, -10);
      return;
    }
    const baseZ = isPortrait ? 7.8 : 6.5;
    const targetX = this.player.x * 0.56;
    const targetY = this.player.y + (isPortrait ? 4.1 : 3.55);
    this.camera.position.x += (targetX - this.camera.position.x) * Math.min(1, 10 * dt);
    this.camera.position.y += (targetY - this.camera.position.y) * Math.min(1, 8 * dt);
    this.camera.position.z += (baseZ - this.camera.position.z) * Math.min(1, 6 * dt);
    let sx = 0;
    let sy = 0;
    if (this.shakeTime > 0) {
      const decay = Math.min(1, this.shakeTime * 3.5);
      sx = (Math.random() - 0.5) * this.shakeMag * decay;
      sy = (Math.random() - 0.5) * this.shakeMag * decay;
    }
    this.camera.lookAt(this.player.x * 0.3 + sx, this.player.y + 1.35 + sy, -15);
  }
  updateHud() {
    this.elHudScore.textContent = String(Math.floor(this.score));
    this.elHudDist.textContent = `${Math.floor(this.distance)}m`;
    this.elHudShards.textContent = String(this.shards);
    this.elHudCombo.textContent = `x${this.combo}`;
    if (this.player.nitroTimer > 0) {
      this.elNitroWrap.classList.add("active");
      const pct = Math.max(0, Math.min(100, this.player.nitroTimer / NITRO_DURATION * 100));
      this.elNitroFill.style.width = `${pct.toFixed(1)}%`;
    } else {
      this.elNitroWrap.classList.remove("active");
      this.elNitroFill.style.width = "0%";
    }
  }
  loop = (timeMs) => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);
    this.timer.update(timeMs);
    const rawDt = Math.min(this.timer.getDelta(), 0.05);
    this.input.pollGamepad();
    const FIXED_DT = 1 / 60;
    this.simAccumulator += rawDt;
    while (this.simAccumulator >= FIXED_DT) {
      this.stepSimulation(FIXED_DT);
      this.simAccumulator -= FIXED_DT;
    }
    this.updateCamera(rawDt);
    this.composer.render();
  };
  handleResize = () => {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.bloomPass.setSize(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5)));
  };
  handleContextLost = (e) => {
    e.preventDefault();
    if (this.screen === "playing") this.pause();
  };
  handleVisibilityChange = () => {
    if (document.hidden && this.screen === "playing") {
      this.pause();
    }
  };
  buildSnapshot() {
    return {
      screen: this.screen,
      score: Math.floor(this.score),
      highScore: this.highScore,
      distance: Math.floor(this.distance),
      shards: this.shards,
      combo: this.combo,
      speed: Math.round(this.speed * 10) / 10,
      lives: this.screen === "gameover" ? 0 : this.player.stumbleTimer > 0 ? 1 : 2,
      cause: this.cause,
      player: {
        lane: this.player.lane,
        x: Math.round(this.player.x * 100) / 100,
        y: Math.round(this.player.y * 100) / 100,
        z: 0,
        jumping: !this.player.isGrounded,
        sliding: this.player.slideTimer > 0,
        nitroTime: Math.round(this.player.nitroTimer * 100) / 100,
        stumbleTimer: Math.round(this.player.stumbleTimer * 100) / 100
      }
    };
  }
  syncHandleState() {
    if (window.game) {
      window.game.state = this.buildSnapshot();
    }
  }
  registerWindowHandle() {
    const handle = {
      state: this.buildSnapshot(),
      sim: (seconds) => {
        const steps = Math.max(1, Math.round(seconds * 60));
        for (let i = 0; i < steps; i++) {
          this.stepSimulation(1 / 60);
        }
        this.updateCamera(1 / 60);
        this.composer.render();
      },
      pause: () => this.pause(),
      resume: () => this.resume(),
      start: () => this.startRun(),
      restart: () => this.startRun(),
      moveLane: (delta) => {
        if (this.screen === "playing") {
          this.prevLane = this.player.lane;
          this.player.moveLane(delta);
        }
      },
      jump: () => {
        if (this.screen === "playing") this.player.jump();
      },
      slide: () => {
        if (this.screen === "playing") this.player.slide();
      },
      activateNitro: () => {
        if (this.screen === "playing") {
          this.player.activateNitro();
          this.showBanner("NITRO OVERDRIVE!", "nitro", 2);
        }
      }
    };
    window.game = handle;
  }
  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener("resize", this.handleResize);
    this.canvas.removeEventListener("webglcontextlost", this.handleContextLost);
    document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    this.input.dispose();
    this.world.dispose();
    this.assets.audio.dispose();
    this.renderer.dispose();
  }
};

// src/main.ts
async function bootstrap() {
  const canvas = document.getElementById("game-canvas");
  if (!canvas) {
    throw new Error("Missing #game-canvas element");
  }
  await Promise.race([
    document.fonts.ready,
    new Promise((resolve) => setTimeout(resolve, 1500))
  ]);
  const assets = await loadAllAssets();
  const game = new NeonRailGame(canvas, assets);
  await game.init();
}
bootstrap().catch((err) => {
  console.error("Neon Rail Runner bootstrap failed:", err);
  const gate = document.getElementById("loading-gate");
  if (gate) {
    gate.textContent = "FAILED TO INITIALIZE \u2014 PLEASE RELOAD";
  }
});
//# sourceMappingURL=data:application/json;base64,ewogICJ2ZXJzaW9uIjogMywKICAic291cmNlcyI6IFsiLi4vc3JjL2Fzc2V0cy50cyIsICIuLi8uLi9vcHQvcGlsbG93Zm9ydC93ZWIta2l0L3BsYXRmb3JtLnRzIiwgIi4uLy4uL29wdC9waWxsb3dmb3J0L3dlYi1raXQvYXVkaW8udHMiLCAiLi4vc3JjL2dhbWUudHMiLCAiLi4vc3JjL3R5cGVzLnRzIiwgIi4uL3NyYy93b3JsZC50cyIsICIuLi9zcmMvcGxheWVyLnRzIiwgIi4uL3NyYy9vYnN0YWNsZXMudHMiLCAiLi4vc3JjL2lucHV0LnRzIiwgIi4uL3NyYy9zaGFkZXJXYXJtdXAudHMiLCAiLi4vc3JjL21haW4udHMiXSwKICAic291cmNlc0NvbnRlbnQiOiBbImltcG9ydCAqIGFzIFRIUkVFIGZyb20gJ3RocmVlJztcbmltcG9ydCB7IEdMVEZMb2FkZXIgfSBmcm9tICd0aHJlZS9hZGRvbnMvbG9hZGVycy9HTFRGTG9hZGVyLmpzJztcbmltcG9ydCB7IGNyZWF0ZUF1ZGlvLCB0eXBlIEF1ZGlvTWFuYWdlciB9IGZyb20gJ0BwaWxsb3dmb3J0L3dlYi1raXQvYXVkaW8nO1xuXG5leHBvcnQgaW50ZXJmYWNlIExvYWRlZE1vZGVscyB7XG4gIGNvdXJpZXI6IFRIUkVFLkdyb3VwO1xuICB0cmFpbjogVEhSRUUuR3JvdXA7XG4gIHRyYWluUmFtcDogVEhSRUUuR3JvdXA7XG4gIHB1cnN1aXREcm9uZTogVEhSRUUuR3JvdXA7XG4gIHBhdHJvbERyb25lOiBUSFJFRS5Hcm91cDtcbiAgYmFycmllckxvdzogVEhSRUUuR3JvdXA7XG4gIGJhcnJpZXJIaWdoOiBUSFJFRS5Hcm91cDtcbiAgc2hhcmQ6IFRIUkVFLkdyb3VwO1xuICBuaXRyb0NlbGw6IFRIUkVFLkdyb3VwO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIExvYWRlZEFzc2V0cyB7XG4gIG1vZGVsczogTG9hZGVkTW9kZWxzO1xuICB0ZXh0dXJlczoge1xuICAgIHRyYWNrQWxiZWRvOiBUSFJFRS5UZXh0dXJlO1xuICAgIHR1bm5lbFdhbGxBbGJlZG86IFRIUkVFLlRleHR1cmU7XG4gIH07XG4gIGF1ZGlvOiBBdWRpb01hbmFnZXI7XG59XG5cbmZ1bmN0aW9uIGxvYWRHbGIobG9hZGVyOiBHTFRGTG9hZGVyLCB1cmw6IHN0cmluZywgY2FzdFNoYWRvdzogYm9vbGVhbiwgcmVjZWl2ZVNoYWRvdzogYm9vbGVhbik6IFByb21pc2U8VEhSRUUuR3JvdXA+IHtcbiAgcmV0dXJuIG5ldyBQcm9taXNlKChyZXNvbHZlLCByZWplY3QpID0+IHtcbiAgICBsb2FkZXIubG9hZChcbiAgICAgIHVybCxcbiAgICAgIChnbHRmKSA9PiB7XG4gICAgICAgIGdsdGYuc2NlbmUudHJhdmVyc2UoKG9iaikgPT4ge1xuICAgICAgICAgIGlmIChvYmogaW5zdGFuY2VvZiBUSFJFRS5NZXNoKSB7XG4gICAgICAgICAgICBvYmouY2FzdFNoYWRvdyA9IGNhc3RTaGFkb3c7XG4gICAgICAgICAgICBvYmoucmVjZWl2ZVNoYWRvdyA9IHJlY2VpdmVTaGFkb3c7XG4gICAgICAgICAgfVxuICAgICAgICB9KTtcbiAgICAgICAgcmVzb2x2ZShnbHRmLnNjZW5lKTtcbiAgICAgIH0sXG4gICAgICB1bmRlZmluZWQsXG4gICAgICAoZXJyKSA9PiByZWplY3QobmV3IEVycm9yKGBGYWlsZWQgdG8gbG9hZCAke3VybH06ICR7U3RyaW5nKGVycil9YCkpXG4gICAgKTtcbiAgfSk7XG59XG5cbmZ1bmN0aW9uIGxvYWRUZXh0dXJlKGxvYWRlcjogVEhSRUUuVGV4dHVyZUxvYWRlciwgdXJsOiBzdHJpbmcsIHJlcGVhdFg6IG51bWJlciwgcmVwZWF0WTogbnVtYmVyKTogUHJvbWlzZTxUSFJFRS5UZXh0dXJlPiB7XG4gIHJldHVybiBuZXcgUHJvbWlzZSgocmVzb2x2ZSwgcmVqZWN0KSA9PiB7XG4gICAgbG9hZGVyLmxvYWQoXG4gICAgICB1cmwsXG4gICAgICAodGV4KSA9PiB7XG4gICAgICAgIHRleC5jb2xvclNwYWNlID0gVEhSRUUuU1JHQkNvbG9yU3BhY2U7XG4gICAgICAgIHRleC53cmFwUyA9IFRIUkVFLlJlcGVhdFdyYXBwaW5nO1xuICAgICAgICB0ZXgud3JhcFQgPSBUSFJFRS5SZXBlYXRXcmFwcGluZztcbiAgICAgICAgdGV4LnJlcGVhdC5zZXQocmVwZWF0WCwgcmVwZWF0WSk7XG4gICAgICAgIHRleC5hbmlzb3Ryb3B5ID0gNDtcbiAgICAgICAgcmVzb2x2ZSh0ZXgpO1xuICAgICAgfSxcbiAgICAgIHVuZGVmaW5lZCxcbiAgICAgIChlcnIpID0+IHJlamVjdChuZXcgRXJyb3IoYEZhaWxlZCB0byBsb2FkIHRleHR1cmUgJHt1cmx9OiAke1N0cmluZyhlcnIpfWApKVxuICAgICk7XG4gIH0pO1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gbG9hZEFsbEFzc2V0cygpOiBQcm9taXNlPExvYWRlZEFzc2V0cz4ge1xuICBjb25zdCBnbHRmTG9hZGVyID0gbmV3IEdMVEZMb2FkZXIoKTtcbiAgY29uc3QgdGV4TG9hZGVyID0gbmV3IFRIUkVFLlRleHR1cmVMb2FkZXIoKTtcblxuICBjb25zdCBhdWRpbyA9IGNyZWF0ZUF1ZGlvKHtcbiAgICBiZ21Wb2x1bWU6IDAuNDIsXG4gICAgc2Z4Vm9sdW1lOiAwLjcyLFxuICAgIG11dGVTdG9yYWdlS2V5OiAnbmVvbl9yYWlsX3J1bm5lcl9tdXRlZCcsXG4gICAgZGVmYXVsdFNmeE1pbkdhcE1zOiA0MCxcbiAgfSk7XG5cbiAgLy8gU3RhcnQgYXVkaW8gbG9hZGluZyBhbG9uZ3NpZGUgM0QgbW9kZWxzICYgdGV4dHVyZXNcbiAgY29uc3QgYXVkaW9Qcm9taXNlID0gYXVkaW8ubG9hZCh7XG4gICAgYmdtOiAnYXNzZXRzL2F1ZGlvL2JnbV9jeWJlcnB1bmsubXAzJyxcbiAgICBsYW5lOiAnYXNzZXRzL2F1ZGlvL3NmeF9sYW5lLndhdicsXG4gICAganVtcDogJ2Fzc2V0cy9hdWRpby9zZnhfanVtcC53YXYnLFxuICAgIHNsaWRlOiAnYXNzZXRzL2F1ZGlvL3NmeF9zbGlkZS53YXYnLFxuICAgIHNoYXJkOiAnYXNzZXRzL2F1ZGlvL3NmeF9zaGFyZC53YXYnLFxuICAgIG5pdHJvOiAnYXNzZXRzL2F1ZGlvL3NmeF9uaXRyby53YXYnLFxuICAgIHNtYXNoOiAnYXNzZXRzL2F1ZGlvL3NmeF9zbWFzaC53YXYnLFxuICAgIHN0dW1ibGU6ICdhc3NldHMvYXVkaW8vc2Z4X3N0dW1ibGUud2F2JyxcbiAgICBsYXNlcjogJ2Fzc2V0cy9hdWRpby9zZnhfbGFzZXIud2F2JyxcbiAgICBnYW1lb3ZlcjogJ2Fzc2V0cy9hdWRpby9zZnhfZ2FtZW92ZXIud2F2JyxcbiAgICB1aTogJ2Fzc2V0cy9hdWRpby9zZnhfdWkud2F2JyxcbiAgfSk7XG5cbiAgY29uc3QgW1xuICAgIGNvdXJpZXIsXG4gICAgdHJhaW4sXG4gICAgdHJhaW5SYW1wLFxuICAgIHB1cnN1aXREcm9uZSxcbiAgICBwYXRyb2xEcm9uZSxcbiAgICBiYXJyaWVyTG93LFxuICAgIGJhcnJpZXJIaWdoLFxuICAgIHNoYXJkLFxuICAgIG5pdHJvQ2VsbCxcbiAgICB0cmFja0FsYmVkbyxcbiAgICB0dW5uZWxXYWxsQWxiZWRvLFxuICBdID0gYXdhaXQgUHJvbWlzZS5hbGwoW1xuICAgIGxvYWRHbGIoZ2x0ZkxvYWRlciwgJ2Fzc2V0cy9tb2RlbHMvY291cmllci5nbGInLCB0cnVlLCB0cnVlKSxcbiAgICBsb2FkR2xiKGdsdGZMb2FkZXIsICdhc3NldHMvbW9kZWxzL3RyYWluLmdsYicsIHRydWUsIHRydWUpLFxuICAgIGxvYWRHbGIoZ2x0ZkxvYWRlciwgJ2Fzc2V0cy9tb2RlbHMvdHJhaW5fcmFtcC5nbGInLCB0cnVlLCB0cnVlKSxcbiAgICBsb2FkR2xiKGdsdGZMb2FkZXIsICdhc3NldHMvbW9kZWxzL3B1cnN1aXRfZHJvbmUuZ2xiJywgZmFsc2UsIGZhbHNlKSxcbiAgICBsb2FkR2xiKGdsdGZMb2FkZXIsICdhc3NldHMvbW9kZWxzL3BhdHJvbF9kcm9uZS5nbGInLCBmYWxzZSwgZmFsc2UpLFxuICAgIGxvYWRHbGIoZ2x0ZkxvYWRlciwgJ2Fzc2V0cy9tb2RlbHMvYmFycmllcl9sb3cuZ2xiJywgdHJ1ZSwgdHJ1ZSksXG4gICAgbG9hZEdsYihnbHRmTG9hZGVyLCAnYXNzZXRzL21vZGVscy9iYXJyaWVyX2hpZ2guZ2xiJywgdHJ1ZSwgdHJ1ZSksXG4gICAgbG9hZEdsYihnbHRmTG9hZGVyLCAnYXNzZXRzL21vZGVscy9zaGFyZC5nbGInLCBmYWxzZSwgZmFsc2UpLFxuICAgIGxvYWRHbGIoZ2x0ZkxvYWRlciwgJ2Fzc2V0cy9tb2RlbHMvbml0cm9fY2VsbC5nbGInLCBmYWxzZSwgZmFsc2UpLFxuICAgIGxvYWRUZXh0dXJlKHRleExvYWRlciwgJ2Fzc2V0cy90ZXh0dXJlcy90cmFja19hbGJlZG8ucG5nJywgMywgNCksXG4gICAgbG9hZFRleHR1cmUodGV4TG9hZGVyLCAnYXNzZXRzL3RleHR1cmVzL3R1bm5lbF93YWxsX2FsYmVkby5wbmcnLCAzLCAxLjUpLFxuICBdKTtcblxuICBhd2FpdCBhdWRpb1Byb21pc2U7XG5cbiAgcmV0dXJuIHtcbiAgICBtb2RlbHM6IHtcbiAgICAgIGNvdXJpZXIsXG4gICAgICB0cmFpbixcbiAgICAgIHRyYWluUmFtcCxcbiAgICAgIHB1cnN1aXREcm9uZSxcbiAgICAgIHBhdHJvbERyb25lLFxuICAgICAgYmFycmllckxvdyxcbiAgICAgIGJhcnJpZXJIaWdoLFxuICAgICAgc2hhcmQsXG4gICAgICBuaXRyb0NlbGwsXG4gICAgfSxcbiAgICB0ZXh0dXJlczoge1xuICAgICAgdHJhY2tBbGJlZG8sXG4gICAgICB0dW5uZWxXYWxsQWxiZWRvLFxuICAgIH0sXG4gICAgYXVkaW8sXG4gIH07XG59XG4iLCAiLyoqXG4gKiBAZmlsZW92ZXJ2aWV3IFBsYXRmb3JtIHN0b3JhZ2UsIGF1dG8tc2F2ZSwgYW5kIHRvdWNoLWdhbWVwYWQgaGVscGVycyBmb3JcbiAqIFBpbGxvd2ZvcnQgV2ViIGdhbWVzLlxuICpcbiAqIFdyYXBzIGB3aW5kb3cucGlsbG93Zm9ydD8uc3RvcmFnZWAgKHdpdGggYSBzYWZlIGBsb2NhbFN0b3JhZ2VgIGZhbGxiYWNrIGZvclxuICogbG9jYWwgcGxheXRlc3RzIGFuZCBzdGFuZGFsb25lIHByZXZpZXdzKSBhbmQgYHdpbmRvdy5waWxsb3dmb3J0Py5nYW1lcGFkYFxuICogc28gZ2FtZXMgZG8gbm90IG5lZWQgdG8gcmUtaW1wbGVtZW50IHBlcnNpc3RlbmNlIHBsdW1iaW5nIG9yIHJlYWQgU0RLIGAuZC50c2BcbiAqIGZpbGVzIG9uIGV2ZXJ5IGJ1aWxkLlxuICovXG5cbi8qKiBBIHRvdWNoLWdhbWVwYWQgYnV0dG9uIHNwZWMgbWF0Y2hpbmcgYHBpbGxvd2ZvcnQvZ2FtZXBhZC5kLnRzYC4gKi9cbmV4cG9ydCB0eXBlIEdhbWVwYWRCdXR0b24gPSB0cnVlIHwgc3RyaW5nIHwge2xhYmVsOiBzdHJpbmc7IGtleTogc3RyaW5nfTtcblxuLyoqIFRvdWNoLWdhbWVwYWQgY29udHJvbCBsYXlvdXQgbWF0Y2hpbmcgYHBpbGxvd2ZvcnQvZ2FtZXBhZC5kLnRzYC4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgR2FtZXBhZENvbnRyb2xzIHtcbiAgZHBhZD86IHRydWUgfCAnYXJyb3dzJyB8ICd3YXNkJztcbiAgYT86IEdhbWVwYWRCdXR0b247XG4gIGI/OiBHYW1lcGFkQnV0dG9uO1xuICB4PzogR2FtZXBhZEJ1dHRvbjtcbiAgeT86IEdhbWVwYWRCdXR0b247XG4gIGxvb2s/OiAoZHg6IG51bWJlciwgZHk6IG51bWJlcikgPT4gdm9pZDtcbiAgem9vbT86IHRydWU7XG59XG5cbi8qKiBPcHRpb25zIGZvciByZWdpc3RlckF1dG9TYXZlKCksIG1hdGNoaW5nIGBwaWxsb3dmb3J0L3N0b3JhZ2UuZC50c2AuICovXG5leHBvcnQgaW50ZXJmYWNlIEF1dG9TYXZlT3B0aW9ucyB7XG4gIC8qKiBQZXJpb2RpYyBzYXZlIGludGVydmFsIGluIG1zIChkZWZhdWx0IDEwMDAwLCBtaW4gMTAwMDsgMCBkaXNhYmxlcykuICovXG4gIGludGVydmFsTXM/OiBudW1iZXI7XG4gIC8qKiBXaGVuIHNldCwgcGVyc2lzdHMgdGhlIGNhbGxiYWNrJ3MgcmV0dXJuIHZhbHVlIHVuZGVyIHRoaXMgc2luZ2xlIGtleS4gKi9cbiAga2V5Pzogc3RyaW5nO1xufVxuXG4vKiogQ2FsbGJhY2sgcGFzc2VkIHRvIHJlZ2lzdGVyQXV0b1NhdmUoKS4gKi9cbmV4cG9ydCB0eXBlIEF1dG9TYXZlQ2FsbGJhY2sgPSAoXG4gIHJlYXNvbjogc3RyaW5nLFxuKSA9PlxuICB8IFJlY29yZDxzdHJpbmcsIHVua25vd24+XG4gIHwgdW5rbm93blxuICB8IHZvaWRcbiAgfCBQcm9taXNlPFJlY29yZDxzdHJpbmcsIHVua25vd24+IHwgdW5rbm93biB8IHZvaWQ+O1xuXG5pbnRlcmZhY2UgUGlsbG93Zm9ydFN0b3JhZ2Uge1xuICBnZXQ8VCA9IHVua25vd24+KGtleTogc3RyaW5nLCBkZWZhdWx0VmFsdWU/OiBUKTogUHJvbWlzZTxUIHwgbnVsbD47XG4gIHNldDxUPihrZXk6IHN0cmluZywgdmFsdWU6IFQpOiBQcm9taXNlPFQ+O1xuICBkZWxldGUoa2V5OiBzdHJpbmcpOiBQcm9taXNlPHZvaWQ+O1xuICBvbkF1dG9TYXZlKGNhbGxiYWNrOiBBdXRvU2F2ZUNhbGxiYWNrLCBvcHRpb25zPzogQXV0b1NhdmVPcHRpb25zKTogKCkgPT4gdm9pZDtcbn1cblxuaW50ZXJmYWNlIFBpbGxvd2ZvcnRHbG9iYWwge1xuICBzdG9yYWdlPzogUGlsbG93Zm9ydFN0b3JhZ2U7XG4gIGdhbWVwYWQ/OiB7XG4gICAgc2V0Q29udHJvbHMoY29udHJvbHM6IEdhbWVwYWRDb250cm9scyB8IG51bGwpOiB2b2lkO1xuICB9O1xufVxuXG4vKipcbiAqIE1heCB0aW1lIChtcykgdG8gd2FpdCBmb3IgdGhlIHBhcmVudC1mcmFtZSBzdG9yYWdlIGJyaWRnZSBiZWZvcmUgZmFsbGluZyBiYWNrXG4gKiB0byBgbG9jYWxTdG9yYWdlYC4gUHJldmVudHMgMTVzIGZyZWV6ZXMgd2hlbiBhIGdhbWUgaXMgZW1iZWRkZWQgaW4gYW4gaWZyYW1lXG4gKiB3aXRob3V0IFBpbGxvd2ZvcnQncyBzdG9yYWdlIGhvc3QgKGUuZy4gWmlwbGluZSBTeFMgb3IgQ3Jvd2RQaXgpLlxuICovXG5jb25zdCBIT1NUX1NUT1JBR0VfVElNRU9VVF9NUyA9IDIwMDA7XG5cbi8qKiBTdG9yYWdlIGluc3RhbmNlcyB0aGF0IHRpbWVkIG91dCB3aXRoIG5vIGhvc3QgcmVzcG9uZGVyIChjaXJjdWl0IGJyZWFrZXIpLiAqL1xuY29uc3QgdGltZWRPdXRTdG9yYWdlcyA9IG5ldyBXZWFrU2V0PFBpbGxvd2ZvcnRTdG9yYWdlPigpO1xuXG5mdW5jdGlvbiBnZXRQaWxsb3dmb3J0KCk6IFBpbGxvd2ZvcnRHbG9iYWwgfCB1bmRlZmluZWQge1xuICByZXR1cm4gKGdsb2JhbFRoaXMgYXMge3BpbGxvd2ZvcnQ/OiBQaWxsb3dmb3J0R2xvYmFsfSkucGlsbG93Zm9ydDtcbn1cblxuZnVuY3Rpb24gY2FsbEhvc3RTdG9yYWdlPFQ+KFxuICBzdG9yYWdlOiBQaWxsb3dmb3J0U3RvcmFnZSxcbiAgZm46ICgpID0+IFByb21pc2U8VD4sXG4pOiBQcm9taXNlPFQ+IHtcbiAgaWYgKHRpbWVkT3V0U3RvcmFnZXMuaGFzKHN0b3JhZ2UpKSB7XG4gICAgcmV0dXJuIFByb21pc2UucmVqZWN0KG5ldyBFcnJvcignSG9zdCBzdG9yYWdlIHRpbWVkIG91dCcpKTtcbiAgfVxuICByZXR1cm4gbmV3IFByb21pc2U8VD4oKHJlc29sdmUsIHJlamVjdCkgPT4ge1xuICAgIGxldCBzZXR0bGVkID0gZmFsc2U7XG4gICAgY29uc3QgdGltZXIgPSBzZXRUaW1lb3V0KCgpID0+IHtcbiAgICAgIGlmIChzZXR0bGVkKSByZXR1cm47XG4gICAgICBzZXR0bGVkID0gdHJ1ZTtcbiAgICAgIHRpbWVkT3V0U3RvcmFnZXMuYWRkKHN0b3JhZ2UpO1xuICAgICAgY29uc29sZS53YXJuKFxuICAgICAgICAnW3dlYi1raXRdIGhvc3Qgc3RvcmFnZSB0aW1lZCBvdXQ7IGZhbGxpbmcgYmFjayB0byBsb2NhbFN0b3JhZ2UgZm9yIHRoaXMgc2Vzc2lvbi4nLFxuICAgICAgKTtcbiAgICAgIHJlamVjdChuZXcgRXJyb3IoJ0hvc3Qgc3RvcmFnZSB0aW1lZCBvdXQnKSk7XG4gICAgfSwgSE9TVF9TVE9SQUdFX1RJTUVPVVRfTVMpO1xuXG4gICAgUHJvbWlzZS5yZXNvbHZlKClcbiAgICAgIC50aGVuKGZuKVxuICAgICAgLnRoZW4oXG4gICAgICAgICh2YWx1ZSkgPT4ge1xuICAgICAgICAgIGNsZWFyVGltZW91dCh0aW1lcik7XG4gICAgICAgICAgaWYgKCFzZXR0bGVkKSB7XG4gICAgICAgICAgICBzZXR0bGVkID0gdHJ1ZTtcbiAgICAgICAgICAgIHJlc29sdmUodmFsdWUpO1xuICAgICAgICAgIH1cbiAgICAgICAgfSxcbiAgICAgICAgKGVycikgPT4ge1xuICAgICAgICAgIGNsZWFyVGltZW91dCh0aW1lcik7XG4gICAgICAgICAgaWYgKCFzZXR0bGVkKSB7XG4gICAgICAgICAgICBzZXR0bGVkID0gdHJ1ZTtcbiAgICAgICAgICAgIHJlamVjdChlcnIpO1xuICAgICAgICAgIH1cbiAgICAgICAgfSxcbiAgICAgICk7XG4gIH0pO1xufVxuXG5mdW5jdGlvbiByZWFkTG9jYWxTdG9yYWdlPFQ+KGtleTogc3RyaW5nLCBkZWZhdWx0VmFsdWU6IFQpOiBUIHtcbiAgdHJ5IHtcbiAgICBjb25zdCByYXcgPSBnbG9iYWxUaGlzLmxvY2FsU3RvcmFnZT8uZ2V0SXRlbShrZXkpO1xuICAgIGlmIChyYXcgPT09IG51bGwgfHwgcmF3ID09PSB1bmRlZmluZWQpIHJldHVybiBkZWZhdWx0VmFsdWU7XG4gICAgcmV0dXJuIEpTT04ucGFyc2UocmF3KSBhcyBUO1xuICB9IGNhdGNoIHtcbiAgICByZXR1cm4gZGVmYXVsdFZhbHVlO1xuICB9XG59XG5cbmZ1bmN0aW9uIHdyaXRlTG9jYWxTdG9yYWdlKGtleTogc3RyaW5nLCB2YWx1ZTogdW5rbm93bik6IHZvaWQge1xuICB0cnkge1xuICAgIGlmICh2YWx1ZSA9PT0gdW5kZWZpbmVkKSB7XG4gICAgICBnbG9iYWxUaGlzLmxvY2FsU3RvcmFnZT8ucmVtb3ZlSXRlbShrZXkpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBjb25zdCBzZXJpYWxpemVkID0gSlNPTi5zdHJpbmdpZnkodmFsdWUpO1xuICAgIGlmIChzZXJpYWxpemVkICE9PSB1bmRlZmluZWQpIHtcbiAgICAgIGdsb2JhbFRoaXMubG9jYWxTdG9yYWdlPy5zZXRJdGVtKGtleSwgc2VyaWFsaXplZCk7XG4gICAgfVxuICB9IGNhdGNoIHtcbiAgICAvLyBPcGFxdWUgYmxvYjogaWZyYW1lcyBhbmQgcXVvdGEgZXJyb3JzIHRocm93OyBpZ25vcmUgc2FmZWx5LlxuICB9XG59XG5cbi8qKlxuICogUmVhZHMgcGVyc2lzdGVkIEpTT04gZm9yIGBrZXlgLCBmYWxsaW5nIGJhY2sgdG8gYGxvY2FsU3RvcmFnZWAgYW5kIHRoZW5cbiAqIGBkZWZhdWx0VmFsdWVgIHdoZW4gbWlzc2luZyBvciB1bnJlYWRhYmxlLlxuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gbG9hZFN0YXRlPFQ+KGtleTogc3RyaW5nLCBkZWZhdWx0VmFsdWU6IFQpOiBQcm9taXNlPFQ+IHtcbiAgY29uc3Qgc3RvcmFnZSA9IGdldFBpbGxvd2ZvcnQoKT8uc3RvcmFnZTtcbiAgaWYgKHN0b3JhZ2U/LmdldCkge1xuICAgIHRyeSB7XG4gICAgICBjb25zdCB2YWx1ZSA9IGF3YWl0IGNhbGxIb3N0U3RvcmFnZShzdG9yYWdlLCAoKSA9PlxuICAgICAgICBzdG9yYWdlLmdldDxUPihrZXksIGRlZmF1bHRWYWx1ZSksXG4gICAgICApO1xuICAgICAgcmV0dXJuIHZhbHVlID09PSBudWxsIHx8IHZhbHVlID09PSB1bmRlZmluZWQgPyBkZWZhdWx0VmFsdWUgOiB2YWx1ZTtcbiAgICB9IGNhdGNoIHtcbiAgICAgIC8vIEZhbGwgdGhyb3VnaCB0byBsb2NhbFN0b3JhZ2UgZmFsbGJhY2suXG4gICAgfVxuICB9XG4gIHJldHVybiByZWFkTG9jYWxTdG9yYWdlKGtleSwgZGVmYXVsdFZhbHVlKTtcbn1cblxuLyoqXG4gKiBQZXJzaXN0cyBKU09OLXNlcmlhbGl6YWJsZSBgdmFsdWVgIHVuZGVyIGBrZXlgIHZpYSBwbGF0Zm9ybSBzdG9yYWdlLCBmYWxsaW5nXG4gKiBiYWNrIHRvIGBsb2NhbFN0b3JhZ2VgLiBOZXZlciB0aHJvd3Mgb24gc3RvcmFnZSB1bmF2YWlsYWJpbGl0eS5cbiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHNhdmVTdGF0ZTxUPihrZXk6IHN0cmluZywgdmFsdWU6IFQpOiBQcm9taXNlPFQ+IHtcbiAgY29uc3Qgc3RvcmFnZSA9IGdldFBpbGxvd2ZvcnQoKT8uc3RvcmFnZTtcbiAgaWYgKHN0b3JhZ2U/LnNldCkge1xuICAgIHRyeSB7XG4gICAgICByZXR1cm4gYXdhaXQgY2FsbEhvc3RTdG9yYWdlKHN0b3JhZ2UsICgpID0+IHN0b3JhZ2Uuc2V0KGtleSwgdmFsdWUpKTtcbiAgICB9IGNhdGNoIHtcbiAgICAgIC8vIEZhbGwgdGhyb3VnaCB0byBsb2NhbFN0b3JhZ2UgZmFsbGJhY2suXG4gICAgfVxuICB9XG4gIHdyaXRlTG9jYWxTdG9yYWdlKGtleSwgdmFsdWUpO1xuICByZXR1cm4gdmFsdWU7XG59XG5cbi8qKiBEZWxldGVzIGBrZXlgIGZyb20gcGxhdGZvcm0gc3RvcmFnZSAob3IgYGxvY2FsU3RvcmFnZWAgZmFsbGJhY2spLiAqL1xuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGRlbGV0ZVN0YXRlKGtleTogc3RyaW5nKTogUHJvbWlzZTx2b2lkPiB7XG4gIGNvbnN0IHN0b3JhZ2UgPSBnZXRQaWxsb3dmb3J0KCk/LnN0b3JhZ2U7XG4gIGlmIChzdG9yYWdlPy5kZWxldGUpIHtcbiAgICB0cnkge1xuICAgICAgYXdhaXQgY2FsbEhvc3RTdG9yYWdlKHN0b3JhZ2UsICgpID0+IHN0b3JhZ2UuZGVsZXRlKGtleSkpO1xuICAgICAgcmV0dXJuO1xuICAgIH0gY2F0Y2gge1xuICAgICAgLy8gRmFsbCB0aHJvdWdoIHRvIGxvY2FsU3RvcmFnZSBmYWxsYmFjay5cbiAgICB9XG4gIH1cbiAgdHJ5IHtcbiAgICBnbG9iYWxUaGlzLmxvY2FsU3RvcmFnZT8ucmVtb3ZlSXRlbShrZXkpO1xuICB9IGNhdGNoIHtcbiAgICAvLyBJZ25vcmUgaW4gb3BhcXVlIGlmcmFtZXMuXG4gIH1cbn1cblxuZnVuY3Rpb24gbWlycm9yQXV0b1NhdmVUb0xvY2FsU3RvcmFnZShcbiAgZGF0YTogdW5rbm93bixcbiAgb3B0aW9uczogQXV0b1NhdmVPcHRpb25zLFxuKTogdm9pZCB7XG4gIGlmIChkYXRhID09PSB1bmRlZmluZWQgfHwgZGF0YSA9PT0gbnVsbCkgcmV0dXJuO1xuICBpZiAob3B0aW9ucy5rZXkpIHtcbiAgICB3cml0ZUxvY2FsU3RvcmFnZShvcHRpb25zLmtleSwgZGF0YSk7XG4gIH0gZWxzZSBpZiAodHlwZW9mIGRhdGEgPT09ICdvYmplY3QnICYmICFBcnJheS5pc0FycmF5KGRhdGEpKSB7XG4gICAgZm9yIChjb25zdCBbaywgdl0gb2YgT2JqZWN0LmVudHJpZXMoZGF0YSBhcyBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPikpIHtcbiAgICAgIGlmICh2ICE9PSB1bmRlZmluZWQpIHdyaXRlTG9jYWxTdG9yYWdlKGssIHYpO1xuICAgIH1cbiAgfVxufVxuXG5hc3luYyBmdW5jdGlvbiBwZXJzaXN0QXV0b1NhdmVSZXN1bHQoXG4gIGRhdGE6IHVua25vd24sXG4gIG9wdGlvbnM6IEF1dG9TYXZlT3B0aW9ucyxcbik6IFByb21pc2U8dm9pZD4ge1xuICBpZiAoZGF0YSA9PT0gdW5kZWZpbmVkIHx8IGRhdGEgPT09IG51bGwpIHJldHVybjtcbiAgaWYgKG9wdGlvbnMua2V5KSB7XG4gICAgYXdhaXQgc2F2ZVN0YXRlKG9wdGlvbnMua2V5LCBkYXRhKTtcbiAgfSBlbHNlIGlmICh0eXBlb2YgZGF0YSA9PT0gJ29iamVjdCcgJiYgIUFycmF5LmlzQXJyYXkoZGF0YSkpIHtcbiAgICBhd2FpdCBQcm9taXNlLmFsbChcbiAgICAgIE9iamVjdC5lbnRyaWVzKGRhdGEgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4pXG4gICAgICAgIC5maWx0ZXIoKFssIHZdKSA9PiB2ICE9PSB1bmRlZmluZWQpXG4gICAgICAgIC5tYXAoKFtrLCB2XSkgPT4gc2F2ZVN0YXRlKGssIHYpKSxcbiAgICApO1xuICB9XG59XG5cbi8qKlxuICogUmVnaXN0ZXJzIGFuIGF1dG8tc2F2ZSBjYWxsYmFjayB1c2luZyBgcGlsbG93Zm9ydC5zdG9yYWdlLm9uQXV0b1NhdmVgIHdoZW5cbiAqIGF2YWlsYWJsZSwgb3IgZmFsbHMgYmFjayB0byBgdmlzaWJpbGl0eWNoYW5nZWAsIGBwYWdlaGlkZWAsIGFuZCBhIHBlcmlvZGljXG4gKiB0aW1lciB3cml0aW5nIHRocm91Z2ggYHNhdmVTdGF0ZWAuIFJldHVybnMgYHVuc3Vic2NyaWJlKClgLlxuICovXG5leHBvcnQgZnVuY3Rpb24gcmVnaXN0ZXJBdXRvU2F2ZShcbiAgY2FsbGJhY2s6IEF1dG9TYXZlQ2FsbGJhY2ssXG4gIG9wdGlvbnM6IEF1dG9TYXZlT3B0aW9ucyA9IHt9LFxuKTogKCkgPT4gdm9pZCB7XG4gIGNvbnN0IHN0b3JhZ2UgPSBnZXRQaWxsb3dmb3J0KCk/LnN0b3JhZ2U7XG4gIGlmIChzdG9yYWdlPy5vbkF1dG9TYXZlICYmICF0aW1lZE91dFN0b3JhZ2VzLmhhcyhzdG9yYWdlKSkge1xuICAgIHJldHVybiBzdG9yYWdlLm9uQXV0b1NhdmUoYXN5bmMgKHJlYXNvbikgPT4ge1xuICAgICAgY29uc3QgZGF0YSA9IGF3YWl0IGNhbGxiYWNrKHJlYXNvbik7XG4gICAgICBpZiAodGltZWRPdXRTdG9yYWdlcy5oYXMoc3RvcmFnZSkpIHtcbiAgICAgICAgYXdhaXQgcGVyc2lzdEF1dG9TYXZlUmVzdWx0KGRhdGEsIG9wdGlvbnMpO1xuICAgICAgICByZXR1cm4gdW5kZWZpbmVkO1xuICAgICAgfVxuICAgICAgLy8gTWlycm9yIHRvIGxvY2FsU3RvcmFnZSAoY2F1Z2h0IG5vLW9wIGluIHJlYWwgUGlsbG93Zm9ydCBnYW1lIGlmcmFtZXMpXG4gICAgICAvLyBzbyBob3N0bGVzcyBpZnJhbWVzIHN0aWxsIHBlcnNpc3QgaWYgbm8gZWFybGllciByZWFkIHRpbWVkIG91dCwgd2hpbGVcbiAgICAgIC8vIHJldHVybmluZyBgZGF0YWAgcHJlc2VydmVzIHN0b3JhZ2UuanMncyBzZXRCYXRjaCArIGZsdXNoSW1tZWRpYXRlLlxuICAgICAgbWlycm9yQXV0b1NhdmVUb0xvY2FsU3RvcmFnZShkYXRhLCBvcHRpb25zKTtcbiAgICAgIHJldHVybiBkYXRhO1xuICAgIH0sIG9wdGlvbnMpO1xuICB9XG5cbiAgbGV0IGRpc3Bvc2VkID0gZmFsc2U7XG4gIGNvbnN0IHJ1biA9IGFzeW5jIChyZWFzb246IHN0cmluZykgPT4ge1xuICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuO1xuICAgIHRyeSB7XG4gICAgICBjb25zdCBkYXRhID0gYXdhaXQgY2FsbGJhY2socmVhc29uKTtcbiAgICAgIGF3YWl0IHBlcnNpc3RBdXRvU2F2ZVJlc3VsdChkYXRhLCBvcHRpb25zKTtcbiAgICB9IGNhdGNoIChlcnJvcikge1xuICAgICAgY29uc29sZS5lcnJvcignW3dlYi1raXRdIGF1dG8tc2F2ZTonLCBlcnJvcik7XG4gICAgfVxuICB9O1xuXG4gIGNvbnN0IGFib3J0ID0gbmV3IEFib3J0Q29udHJvbGxlcigpO1xuICBjb25zdCBsaXN0ZW5lck9wdHMgPSB7c2lnbmFsOiBhYm9ydC5zaWduYWx9O1xuICBjb25zdCBkb2MgPSAoZ2xvYmFsVGhpcyBhcyB7ZG9jdW1lbnQ/OiBEb2N1bWVudH0pLmRvY3VtZW50O1xuICBjb25zdCB3aW4gPSAoZ2xvYmFsVGhpcyBhcyB7d2luZG93PzogV2luZG93fSkud2luZG93O1xuICBkb2M/LmFkZEV2ZW50TGlzdGVuZXIoXG4gICAgJ3Zpc2liaWxpdHljaGFuZ2UnLFxuICAgICgpID0+IHtcbiAgICAgIGlmIChkb2M/LnZpc2liaWxpdHlTdGF0ZSA9PT0gJ2hpZGRlbicpIHZvaWQgcnVuKCd2aXNpYmlsaXR5Y2hhbmdlJyk7XG4gICAgfSxcbiAgICBsaXN0ZW5lck9wdHMsXG4gICk7XG4gIHdpbj8uYWRkRXZlbnRMaXN0ZW5lcigncGFnZWhpZGUnLCAoKSA9PiB2b2lkIHJ1bigncGFnZWhpZGUnKSwgbGlzdGVuZXJPcHRzKTtcblxuICBjb25zdCByYXdJbnRlcnZhbCA9IG9wdGlvbnMuaW50ZXJ2YWxNcyA/PyAxMDAwMDtcbiAgbGV0IHRpbWVyOiBSZXR1cm5UeXBlPHR5cGVvZiBzZXRJbnRlcnZhbD4gfCBudWxsID0gbnVsbDtcbiAgaWYgKE51bWJlci5pc0Zpbml0ZShyYXdJbnRlcnZhbCkgJiYgcmF3SW50ZXJ2YWwgPiAwKSB7XG4gICAgY29uc3QgY2xhbXBlZE1zID0gTWF0aC5tYXgoMTAwMCwgcmF3SW50ZXJ2YWwpO1xuICAgIHRpbWVyID0gc2V0SW50ZXJ2YWwoKCkgPT4gdm9pZCBydW4oJ2ludGVydmFsJyksIGNsYW1wZWRNcyk7XG4gIH1cblxuICByZXR1cm4gKCkgPT4ge1xuICAgIGRpc3Bvc2VkID0gdHJ1ZTtcbiAgICBhYm9ydC5hYm9ydCgpO1xuICAgIGlmICh0aW1lciAhPT0gbnVsbCkgY2xlYXJJbnRlcnZhbCh0aW1lcik7XG4gIH07XG59XG5cbi8qKlxuICogU2hvd3Mgb3IgdXBkYXRlcyB0b3VjaCBjb250cm9scyBvbiBwaG9uZXMsIG9yIGhpZGVzIHRoZW0gd2hlbiBgbnVsbGAuXG4gKiBTYWZlIG5vLW9wIHdoZW4gdGhlIHRvdWNoLWdhbWVwYWQgc2NyaXB0IGlzIG5vdCBsb2FkZWQuXG4gKi9cbmV4cG9ydCBmdW5jdGlvbiBzZXRUb3VjaENvbnRyb2xzKGNvbnRyb2xzOiBHYW1lcGFkQ29udHJvbHMgfCBudWxsKTogdm9pZCB7XG4gIHRyeSB7XG4gICAgKFxuICAgICAgZ2xvYmFsVGhpcyBhcyB7cGlsbG93Zm9ydD86IFBpbGxvd2ZvcnRHbG9iYWx9XG4gICAgKS5waWxsb3dmb3J0Py5nYW1lcGFkPy5zZXRDb250cm9scyhjb250cm9scyk7XG4gIH0gY2F0Y2gge1xuICAgIC8vIElnbm9yZSBpZiB0b3VjaC1nYW1lcGFkIGhvc3Qgc2NyaXB0IGlzIHVuYXZhaWxhYmxlLlxuICB9XG59XG4iLCAiLyoqXG4gKiBAZmlsZW92ZXJ2aWV3IEVuZ2luZS1hZ25vc3RpYyBXZWIgQXVkaW8gcGx1bWJpbmcgZm9yIFBpbGxvd2ZvcnQgV2ViIGdhbWVzLlxuICpcbiAqIEhhbmRsZXMgZmlyc3QtZ2VzdHVyZSBBdWRpb0NvbnRleHQgdW5sb2NrLCBpZnJhbWUtc2FmZSBgZmV0Y2goc3RyaW5nKWAgYXVkaW9cbiAqIGxvYWRpbmcsIGxvb3BpbmcgQkdNIHdpdGggY3Jvc3NmYWRlL3N0b3AsIHJhdGUtbGltaXRlZCBvbmUtc2hvdCBTRlgsIHZvbHVtZVxuICogYnVzZXMsIGFuZCBvcHRpb25hbCBtdXRlIHBlcnNpc3RlbmNlLiBDb250YWlucyBubyBwcmVzZXQgc291bmRzOyBleHBvc2VzXG4gKiBgY29udGV4dGAgYW5kIGBzZnhHYWluYC9gYmdtR2FpbmAgc28gZ2FtZXMgd2l0aCBjdXN0b20gV2ViIEF1ZGlvIHN5bnRocyBjYW5cbiAqIGNvbm5lY3QgaW50byB0aGUgc2FtZSB1bmxvY2tlZCwgbXV0ZS1hd2FyZSBidXMuXG4gKi9cblxuaW1wb3J0IHtsb2FkU3RhdGUsIHNhdmVTdGF0ZX0gZnJvbSAnQHBpbGxvd2ZvcnQvd2ViLWtpdC9wbGF0Zm9ybSc7XG5cbi8qKiBPcHRpb25zIGZvciBjcmVhdGVBdWRpbygpLiAqL1xuZXhwb3J0IGludGVyZmFjZSBBdWRpb09wdGlvbnMge1xuICAvKiogSW5pdGlhbCBCR00gYnVzIGdhaW4gaW4gWzAsIDFdLiBEZWZhdWx0IDAuNS4gKi9cbiAgYmdtVm9sdW1lPzogbnVtYmVyO1xuICAvKiogSW5pdGlhbCBTRlggYnVzIGdhaW4gaW4gWzAsIDFdLiBEZWZhdWx0IDAuOC4gKi9cbiAgc2Z4Vm9sdW1lPzogbnVtYmVyO1xuICAvKiogSW5pdGlhbCBtdXRlIHN0YXRlIChvdmVycmlkZGVuIGlmIGBtdXRlU3RvcmFnZUtleWAgaGFzIGEgc2F2ZWQgdmFsdWUpLiAqL1xuICBtdXRlZD86IGJvb2xlYW47XG4gIC8qKiBXaGVuIHNldCwgbG9hZHMgYW5kIHBlcnNpc3RzIHRoZSBtdXRlIGJvb2xlYW4gdW5kZXIgdGhpcyBzdG9yYWdlIGtleS4gKi9cbiAgbXV0ZVN0b3JhZ2VLZXk/OiBzdHJpbmc7XG4gIC8qKiBEZWZhdWx0IG1pbmltdW0gbXMgYmV0d2VlbiBpZGVudGljYWwgU0ZYIHBsYXlzLiBEZWZhdWx0IDQwLiAqL1xuICBkZWZhdWx0U2Z4TWluR2FwTXM/OiBudW1iZXI7XG4gIC8qKiBUZXN0IGhvb2sgZm9yIHN1cHBseWluZyBhIGZha2UgQXVkaW9Db250ZXh0LiAqL1xuICBjcmVhdGVDb250ZXh0PzogKCkgPT4gQXVkaW9Db250ZXh0O1xuICAvKiogVGVzdCBob29rIGZvciB0aGUgbW9ub3RvbmljIGNsb2NrIChtcykuIERlZmF1bHRzIHRvIGBwZXJmb3JtYW5jZS5ub3dgLiAqL1xuICBub3c/OiAoKSA9PiBudW1iZXI7XG59XG5cbi8qKiBPcHRpb25zIGZvciBwbGF5QmdtKCkuICovXG5leHBvcnQgaW50ZXJmYWNlIEJnbVBsYXlPcHRpb25zIHtcbiAgbG9vcD86IGJvb2xlYW47XG4gIC8qKiBQZXItdHJhY2sgZ2FpbiBtdWx0aXBsaWVyIGluIFswLCAxXS4gRGVmYXVsdCAxLiAqL1xuICB2b2x1bWU/OiBudW1iZXI7XG4gIC8qKiBPcHRpb25hbCBmYWRlLWluL291dCBkdXJhdGlvbiBpbiBtcy4gRGVmYXVsdCAwLiAqL1xuICBmYWRlTXM/OiBudW1iZXI7XG59XG5cbi8qKiBPcHRpb25zIGZvciBwbGF5U2Z4KCkuICovXG5leHBvcnQgaW50ZXJmYWNlIFNmeFBsYXlPcHRpb25zIHtcbiAgLyoqIFBlci1wbGF5IGdhaW4gbXVsdGlwbGllciBpbiBbMCwgMV0uIERlZmF1bHQgMS4gKi9cbiAgdm9sdW1lPzogbnVtYmVyO1xuICAvKiogQmFzZSBwbGF5YmFjayByYXRlLiBEZWZhdWx0IDEuICovXG4gIHJhdGU/OiBudW1iZXI7XG4gIC8qKiBSYW5kb20gXHUwMEIxIHBsYXliYWNrIHJhdGUgc3ByZWFkIChlLmcuIDAuMDggXHUyMTkyIFtyYXRlLTAuMDgsIHJhdGUrMC4wOF0pLiAqL1xuICBqaXR0ZXI/OiBudW1iZXI7XG4gIC8qKiBNaW5pbXVtIG1zIGJldHdlZW4gcGxheXMgb2YgdGhlIHNhbWUga2V5LiBEZWZhdWx0cyB0byBgZGVmYXVsdFNmeE1pbkdhcE1zYC4gKi9cbiAgbWluR2FwTXM/OiBudW1iZXI7XG59XG5cbi8qKiBIYW5kbGUgcmV0dXJuZWQgYnkgY3JlYXRlQXVkaW8oKS4gKi9cbmV4cG9ydCBpbnRlcmZhY2UgQXVkaW9NYW5hZ2VyIHtcbiAgLyoqIFVubG9ja2VkIEF1ZGlvQ29udGV4dCAobnVsbCBiZWZvcmUgZmlyc3QgdW5sb2NrIG9yIHdoZW4gdW5zdXBwb3J0ZWQpLiAqL1xuICByZWFkb25seSBjb250ZXh0OiBBdWRpb0NvbnRleHQgfCBudWxsO1xuICAvKiogQkdNIGdhaW4gYnVzIGZvciBjdXN0b20gcm91dGluZy4gKi9cbiAgcmVhZG9ubHkgYmdtR2FpbjogR2Fpbk5vZGUgfCBudWxsO1xuICAvKiogU0ZYIGdhaW4gYnVzIGZvciBjdXN0b20gV2ViIEF1ZGlvIHN5bnRocy4gKi9cbiAgcmVhZG9ubHkgc2Z4R2FpbjogR2Fpbk5vZGUgfCBudWxsO1xuICAvKiogTGF6aWx5IGNyZWF0ZXMgYW5kIHJlc3VtZXMgdGhlIEF1ZGlvQ29udGV4dDsgc2FmZSB0byBjYWxsIHJlcGVhdGVkbHkuICovXG4gIHVubG9jaygpOiBQcm9taXNlPHZvaWQ+O1xuICAvKiogUHJlbG9hZHMgbmFtZWQgYXVkaW8gVVJMcyBpbiBwYXJhbGxlbDsgbmV2ZXIgcmVqZWN0cyBvbiBtaXNzaW5nIGZpbGVzLiAqL1xuICBsb2FkKFxuICAgIHRyYWNrczogUmVjb3JkPHN0cmluZywgc3RyaW5nIHwgVVJMPixcbiAgKTogUHJvbWlzZTx7bG9hZGVkOiBzdHJpbmdbXTsgZmFpbGVkOiBzdHJpbmdbXX0+O1xuICAvKiogUGxheXMgYSBwcmVsb2FkZWQga2V5IG9yIFVSTCBhcyBsb29waW5nIEJHTS4gKi9cbiAgcGxheUJnbShrZXlPclVybDogc3RyaW5nLCBvcHRpb25zPzogQmdtUGxheU9wdGlvbnMpOiB2b2lkO1xuICAvKiogU3RvcHMgYWN0aXZlIEJHTSAod2l0aCBvcHRpb25hbCBmYWRlLW91dCBpbiBtcykuICovXG4gIHN0b3BCZ20oZmFkZU1zPzogbnVtYmVyKTogdm9pZDtcbiAgLyoqIFBsYXlzIGEgcHJlbG9hZGVkIGtleSBvciBVUkwgYXMgYSBvbmUtc2hvdCBTRlguICovXG4gIHBsYXlTZngoa2V5T3JVcmw6IHN0cmluZywgb3B0aW9ucz86IFNmeFBsYXlPcHRpb25zKTogdm9pZDtcbiAgc2V0TXV0ZWQobXV0ZWQ6IGJvb2xlYW4pOiB2b2lkO1xuICB0b2dnbGVNdXRlKCk6IGJvb2xlYW47XG4gIGlzTXV0ZWQoKTogYm9vbGVhbjtcbiAgc2V0QmdtVm9sdW1lKHZvbHVtZTogbnVtYmVyKTogdm9pZDtcbiAgc2V0U2Z4Vm9sdW1lKHZvbHVtZTogbnVtYmVyKTogdm9pZDtcbiAgLyoqIFN0b3BzIGF1ZGlvLCByZW1vdmVzIGdlc3R1cmUgbGlzdGVuZXJzLCBhbmQgY2xvc2VzIHRoZSBBdWRpb0NvbnRleHQuICovXG4gIGRpc3Bvc2UoKTogdm9pZDtcbn1cblxuZnVuY3Rpb24gY2xhbXAwMSh2OiBudW1iZXIpOiBudW1iZXIge1xuICByZXR1cm4gTnVtYmVyLmlzRmluaXRlKHYpID8gTWF0aC5taW4oMSwgTWF0aC5tYXgoMCwgdikpIDogMDtcbn1cblxuYXN5bmMgZnVuY3Rpb24gcmVhZFNhdmVkTXV0ZShrZXk6IHN0cmluZyk6IFByb21pc2U8Ym9vbGVhbiB8IG51bGw+IHtcbiAgY29uc3QgdmFsID0gYXdhaXQgbG9hZFN0YXRlPGJvb2xlYW4gfCBudWxsPihrZXksIG51bGwpO1xuICByZXR1cm4gdHlwZW9mIHZhbCA9PT0gJ2Jvb2xlYW4nID8gdmFsIDogbnVsbDtcbn1cblxuZnVuY3Rpb24gd3JpdGVTYXZlZE11dGUoa2V5OiBzdHJpbmcsIG11dGVkOiBib29sZWFuKTogdm9pZCB7XG4gIHZvaWQgc2F2ZVN0YXRlKGtleSwgbXV0ZWQpO1xufVxuXG4vKiogQ3JlYXRlcyBhbiBlbmdpbmUtYWdub3N0aWMgV2ViIEF1ZGlvIG1hbmFnZXIgd2l0aCBhdXRvbWF0aWMgZ2VzdHVyZSB1bmxvY2suICovXG5leHBvcnQgZnVuY3Rpb24gY3JlYXRlQXVkaW8ob3B0aW9uczogQXVkaW9PcHRpb25zID0ge30pOiBBdWRpb01hbmFnZXIge1xuICBsZXQgYmdtVm9sdW1lID0gY2xhbXAwMShvcHRpb25zLmJnbVZvbHVtZSA/PyAwLjUpO1xuICBsZXQgc2Z4Vm9sdW1lID0gY2xhbXAwMShvcHRpb25zLnNmeFZvbHVtZSA/PyAwLjgpO1xuICBsZXQgbXV0ZWQgPSBCb29sZWFuKG9wdGlvbnMubXV0ZWQgPz8gZmFsc2UpO1xuICBjb25zdCBtdXRlU3RvcmFnZUtleSA9IG9wdGlvbnMubXV0ZVN0b3JhZ2VLZXk7XG4gIGNvbnN0IGRlZmF1bHRTZnhNaW5HYXBNcyA9IE1hdGgubWF4KDAsIG9wdGlvbnMuZGVmYXVsdFNmeE1pbkdhcE1zID8/IDQwKTtcbiAgY29uc3Qgbm93ID0gb3B0aW9ucy5ub3cgPz8gKCgpID0+IHBlcmZvcm1hbmNlLm5vdygpKTtcblxuICBsZXQgY3R4OiBBdWRpb0NvbnRleHQgfCBudWxsID0gbnVsbDtcbiAgbGV0IG1hc3RlckdhaW46IEdhaW5Ob2RlIHwgbnVsbCA9IG51bGw7XG4gIGxldCBiZ21HYWluOiBHYWluTm9kZSB8IG51bGwgPSBudWxsO1xuICBsZXQgc2Z4R2FpbjogR2Fpbk5vZGUgfCBudWxsID0gbnVsbDtcbiAgbGV0IGRpc3Bvc2VkID0gZmFsc2U7XG4gIGxldCBtdXRlRXhwbGljaXRseVNldCA9IGZhbHNlO1xuXG4gIGNvbnN0IHJhd0J5dGVzID0gbmV3IE1hcDxzdHJpbmcsIEFycmF5QnVmZmVyPigpO1xuICBjb25zdCBkZWNvZGVkID0gbmV3IE1hcDxzdHJpbmcsIEF1ZGlvQnVmZmVyPigpO1xuICBjb25zdCBwZW5kaW5nTG9hZHMgPSBuZXcgTWFwPHN0cmluZywgUHJvbWlzZTx2b2lkPj4oKTtcbiAgY29uc3QgcmVnaXN0ZXJlZEtleXMgPSBuZXcgU2V0PHN0cmluZz4oKTtcbiAgY29uc3QgcGVuZGluZ0RlY29kZXMgPSBuZXcgTWFwPHN0cmluZywgUHJvbWlzZTxBdWRpb0J1ZmZlciB8IG51bGw+PigpO1xuICBjb25zdCBsYXN0U2Z4QXQgPSBuZXcgTWFwPHN0cmluZywgbnVtYmVyPigpO1xuXG4gIGxldCBjdXJyZW50QmdtOiB7XG4gICAga2V5OiBzdHJpbmc7XG4gICAgc291cmNlOiBBdWRpb0J1ZmZlclNvdXJjZU5vZGU7XG4gICAgZ2FpbjogR2Fpbk5vZGU7XG4gIH0gfCBudWxsID0gbnVsbDtcbiAgbGV0IHBlbmRpbmdCZ206IHtrZXk6IHN0cmluZzsgb3B0czogQmdtUGxheU9wdGlvbnN9IHwgbnVsbCA9IG51bGw7XG4gIGxldCBsb2FkaW5nQmdtS2V5OiBzdHJpbmcgfCBudWxsID0gbnVsbDtcbiAgbGV0IGJnbUdlbmVyYXRpb24gPSAwO1xuXG4gIGlmIChtdXRlU3RvcmFnZUtleSkge1xuICAgIHZvaWQgcmVhZFNhdmVkTXV0ZShtdXRlU3RvcmFnZUtleSkudGhlbigoc2F2ZWQpID0+IHtcbiAgICAgIGlmICghZGlzcG9zZWQgJiYgIW11dGVFeHBsaWNpdGx5U2V0ICYmIHNhdmVkICE9PSBudWxsKSB7XG4gICAgICAgIG11dGVkID0gc2F2ZWQ7XG4gICAgICAgIHN5bmNHYWlucygpO1xuICAgICAgfVxuICAgIH0pO1xuICB9XG5cbiAgZnVuY3Rpb24gc3luY0dhaW5zKCk6IHZvaWQge1xuICAgIGlmIChtYXN0ZXJHYWluKSBtYXN0ZXJHYWluLmdhaW4udmFsdWUgPSBtdXRlZCA/IDAgOiAxO1xuICAgIGlmIChiZ21HYWluKSBiZ21HYWluLmdhaW4udmFsdWUgPSBiZ21Wb2x1bWU7XG4gICAgaWYgKHNmeEdhaW4pIHNmeEdhaW4uZ2Fpbi52YWx1ZSA9IHNmeFZvbHVtZTtcbiAgfVxuXG4gIGZ1bmN0aW9uIGVuc3VyZUNvbnRleHQoKTogQXVkaW9Db250ZXh0IHwgbnVsbCB7XG4gICAgaWYgKGRpc3Bvc2VkKSByZXR1cm4gbnVsbDtcbiAgICBpZiAoY3R4KSByZXR1cm4gY3R4O1xuICAgIGNvbnN0IGN0b3IgPVxuICAgICAgb3B0aW9ucy5jcmVhdGVDb250ZXh0ID8/XG4gICAgICAoKCkgPT4ge1xuICAgICAgICBjb25zdCBBdWRpb0N0eCA9XG4gICAgICAgICAgZ2xvYmFsVGhpcy5BdWRpb0NvbnRleHQgPz9cbiAgICAgICAgICAoZ2xvYmFsVGhpcyBhcyB7d2Via2l0QXVkaW9Db250ZXh0PzogdHlwZW9mIEF1ZGlvQ29udGV4dH0pXG4gICAgICAgICAgICAud2Via2l0QXVkaW9Db250ZXh0O1xuICAgICAgICBpZiAoIUF1ZGlvQ3R4KSB0aHJvdyBuZXcgRXJyb3IoJ0F1ZGlvQ29udGV4dCB1bmF2YWlsYWJsZScpO1xuICAgICAgICByZXR1cm4gbmV3IEF1ZGlvQ3R4KCk7XG4gICAgICB9KTtcbiAgICB0cnkge1xuICAgICAgY3R4ID0gY3RvcigpO1xuICAgICAgbWFzdGVyR2FpbiA9IGN0eC5jcmVhdGVHYWluKCk7XG4gICAgICBiZ21HYWluID0gY3R4LmNyZWF0ZUdhaW4oKTtcbiAgICAgIHNmeEdhaW4gPSBjdHguY3JlYXRlR2FpbigpO1xuICAgICAgYmdtR2Fpbi5jb25uZWN0KG1hc3RlckdhaW4pO1xuICAgICAgc2Z4R2Fpbi5jb25uZWN0KG1hc3RlckdhaW4pO1xuICAgICAgbWFzdGVyR2Fpbi5jb25uZWN0KGN0eC5kZXN0aW5hdGlvbik7XG4gICAgICBzeW5jR2FpbnMoKTtcbiAgICAgIHJldHVybiBjdHg7XG4gICAgfSBjYXRjaCB7XG4gICAgICBjdHggPSBudWxsO1xuICAgICAgcmV0dXJuIG51bGw7XG4gICAgfVxuICB9XG5cbiAgYXN5bmMgZnVuY3Rpb24gZmV0Y2hCeXRlcyh1cmw6IHN0cmluZyB8IFVSTCk6IFByb21pc2U8QXJyYXlCdWZmZXIgfCBudWxsPiB7XG4gICAgdHJ5IHtcbiAgICAgIC8vIFBsYWluIHN0cmluZyBmZXRjaCgpIHdvcmtzIGluc2lkZSB0aGUgYmxvYjogcHJldmlldyBpZnJhbWUgYnJpZGdlLlxuICAgICAgY29uc3QgcmVzID0gYXdhaXQgZmV0Y2goU3RyaW5nKHVybCkpO1xuICAgICAgaWYgKCFyZXMub2spIHJldHVybiBudWxsO1xuICAgICAgcmV0dXJuIGF3YWl0IHJlcy5hcnJheUJ1ZmZlcigpO1xuICAgIH0gY2F0Y2gge1xuICAgICAgcmV0dXJuIG51bGw7XG4gICAgfVxuICB9XG5cbiAgYXN5bmMgZnVuY3Rpb24gcmVzb2x2ZUJ1ZmZlcihrZXlPclVybDogc3RyaW5nKTogUHJvbWlzZTxBdWRpb0J1ZmZlciB8IG51bGw+IHtcbiAgICBpZiAoZGlzcG9zZWQpIHJldHVybiBudWxsO1xuICAgIGNvbnN0IGNhY2hlZCA9IGRlY29kZWQuZ2V0KGtleU9yVXJsKTtcbiAgICBpZiAoY2FjaGVkKSByZXR1cm4gY2FjaGVkO1xuICAgIGNvbnN0IGluZmxpZ2h0ID0gcGVuZGluZ0RlY29kZXMuZ2V0KGtleU9yVXJsKTtcbiAgICBpZiAoaW5mbGlnaHQpIHJldHVybiBpbmZsaWdodDtcblxuICAgIGNvbnN0IHRhc2sgPSAoYXN5bmMgKCkgPT4ge1xuICAgICAgdHJ5IHtcbiAgICAgICAgY29uc3QgcGVuZGluZ0xvYWQgPSBwZW5kaW5nTG9hZHMuZ2V0KGtleU9yVXJsKTtcbiAgICAgICAgaWYgKHBlbmRpbmdMb2FkKSB7XG4gICAgICAgICAgYXdhaXQgcGVuZGluZ0xvYWQ7XG4gICAgICAgICAgaWYgKGRpc3Bvc2VkKSByZXR1cm4gbnVsbDtcbiAgICAgICAgICBjb25zdCBhZnRlckxvYWQgPSBkZWNvZGVkLmdldChrZXlPclVybCk7XG4gICAgICAgICAgaWYgKGFmdGVyTG9hZCkgcmV0dXJuIGFmdGVyTG9hZDtcbiAgICAgICAgfVxuICAgICAgICBjb25zdCBhdWRpb0N0eCA9IGVuc3VyZUNvbnRleHQoKTtcbiAgICAgICAgaWYgKCFhdWRpb0N0eCkgcmV0dXJuIG51bGw7XG4gICAgICAgIGxldCBieXRlcyA9IHJhd0J5dGVzLmdldChrZXlPclVybCk7XG4gICAgICAgIGlmICghYnl0ZXMpIHtcbiAgICAgICAgICBpZiAocmVnaXN0ZXJlZEtleXMuaGFzKGtleU9yVXJsKSkgcmV0dXJuIG51bGw7XG4gICAgICAgICAgY29uc3QgZmV0Y2hlZCA9IGF3YWl0IGZldGNoQnl0ZXMoa2V5T3JVcmwpO1xuICAgICAgICAgIGlmICghZmV0Y2hlZCB8fCBkaXNwb3NlZCkgcmV0dXJuIG51bGw7XG4gICAgICAgICAgYnl0ZXMgPSBmZXRjaGVkO1xuICAgICAgICB9XG4gICAgICAgIC8vIFNsaWNlIHNvIGRlY29kZUF1ZGlvRGF0YSBkZXRhY2hpbmcgdGhlIGJ1ZmZlciBkb2VzIG5vdCBjb3JydXB0IGNhY2hlLlxuICAgICAgICBjb25zdCBidWYgPSBhd2FpdCBhdWRpb0N0eC5kZWNvZGVBdWRpb0RhdGEoYnl0ZXMuc2xpY2UoMCkpO1xuICAgICAgICBpZiAoZGlzcG9zZWQpIHJldHVybiBudWxsO1xuICAgICAgICByYXdCeXRlcy5kZWxldGUoa2V5T3JVcmwpO1xuICAgICAgICBkZWNvZGVkLnNldChrZXlPclVybCwgYnVmKTtcbiAgICAgICAgcmV0dXJuIGJ1ZjtcbiAgICAgIH0gY2F0Y2gge1xuICAgICAgICByYXdCeXRlcy5kZWxldGUoa2V5T3JVcmwpO1xuICAgICAgICByZXR1cm4gbnVsbDtcbiAgICAgIH0gZmluYWxseSB7XG4gICAgICAgIHBlbmRpbmdEZWNvZGVzLmRlbGV0ZShrZXlPclVybCk7XG4gICAgICB9XG4gICAgfSkoKTtcbiAgICBwZW5kaW5nRGVjb2Rlcy5zZXQoa2V5T3JVcmwsIHRhc2spO1xuICAgIHJldHVybiB0YXNrO1xuICB9XG5cbiAgZnVuY3Rpb24gc3RvcEJnbShmYWRlTXMgPSAwKTogdm9pZCB7XG4gICAgYmdtR2VuZXJhdGlvbisrO1xuICAgIHBlbmRpbmdCZ20gPSBudWxsO1xuICAgIGxvYWRpbmdCZ21LZXkgPSBudWxsO1xuICAgIGlmICghY3VycmVudEJnbSkgcmV0dXJuO1xuICAgIGNvbnN0IGFjdGl2ZSA9IGN1cnJlbnRCZ207XG4gICAgY3VycmVudEJnbSA9IG51bGw7XG4gICAgdHJ5IHtcbiAgICAgIGlmIChmYWRlTXMgPiAwICYmIGN0eCAmJiBhY3RpdmUuZ2Fpbi5nYWluLmxpbmVhclJhbXBUb1ZhbHVlQXRUaW1lKSB7XG4gICAgICAgIGNvbnN0IHQgPSBjdHguY3VycmVudFRpbWU7XG4gICAgICAgIGFjdGl2ZS5nYWluLmdhaW4uY2FuY2VsU2NoZWR1bGVkVmFsdWVzPy4odCk7XG4gICAgICAgIGFjdGl2ZS5nYWluLmdhaW4uc2V0VmFsdWVBdFRpbWU/LihhY3RpdmUuZ2Fpbi5nYWluLnZhbHVlLCB0KTtcbiAgICAgICAgYWN0aXZlLmdhaW4uZ2Fpbi5saW5lYXJSYW1wVG9WYWx1ZUF0VGltZSgwLCB0ICsgZmFkZU1zIC8gMTAwMCk7XG4gICAgICAgIGFjdGl2ZS5zb3VyY2Uuc3RvcCh0ICsgZmFkZU1zIC8gMTAwMCk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICBhY3RpdmUuc291cmNlLnN0b3AoKTtcbiAgICAgIH1cbiAgICB9IGNhdGNoIHtcbiAgICAgIC8vIFNvdXJjZSBtYXkgYWxyZWFkeSBoYXZlIGVuZGVkLlxuICAgIH1cbiAgfVxuXG4gIGZ1bmN0aW9uIHN0YXJ0QmdtTm93KGtleTogc3RyaW5nLCBvcHRzOiBCZ21QbGF5T3B0aW9ucywgZ2VuOiBudW1iZXIpOiB2b2lkIHtcbiAgICBsb2FkaW5nQmdtS2V5ID0ga2V5O1xuICAgIHZvaWQgcmVzb2x2ZUJ1ZmZlcihrZXkpLnRoZW4oKGJ1ZmZlcikgPT4ge1xuICAgICAgaWYgKGdlbiA9PT0gYmdtR2VuZXJhdGlvbiAmJiBsb2FkaW5nQmdtS2V5ID09PSBrZXkpIHtcbiAgICAgICAgbG9hZGluZ0JnbUtleSA9IG51bGw7XG4gICAgICB9XG4gICAgICBpZiAoZGlzcG9zZWQgfHwgZ2VuICE9PSBiZ21HZW5lcmF0aW9uIHx8ICFidWZmZXIgfHwgIWN0eCB8fCAhYmdtR2Fpbikge1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBpZiAoY3R4LnN0YXRlID09PSAnc3VzcGVuZGVkJykge1xuICAgICAgICBwZW5kaW5nQmdtID0ge2tleSwgb3B0c307XG4gICAgICAgIHJldHVybjtcbiAgICAgIH1cbiAgICAgIGNvbnN0IHNvdXJjZSA9IGN0eC5jcmVhdGVCdWZmZXJTb3VyY2UoKTtcbiAgICAgIGNvbnN0IGdhaW4gPSBjdHguY3JlYXRlR2FpbigpO1xuICAgICAgY29uc3QgdGFyZ2V0Vm9sID0gY2xhbXAwMShvcHRzLnZvbHVtZSA/PyAxKTtcbiAgICAgIHNvdXJjZS5idWZmZXIgPSBidWZmZXI7XG4gICAgICBzb3VyY2UubG9vcCA9IG9wdHMubG9vcCA/PyB0cnVlO1xuICAgICAgc291cmNlLmNvbm5lY3QoZ2Fpbik7XG4gICAgICBnYWluLmNvbm5lY3QoYmdtR2Fpbik7XG4gICAgICBjb25zdCBmYWRlTXMgPSBNYXRoLm1heCgwLCBvcHRzLmZhZGVNcyA/PyAwKTtcbiAgICAgIGlmIChmYWRlTXMgPiAwICYmIGdhaW4uZ2Fpbi5saW5lYXJSYW1wVG9WYWx1ZUF0VGltZSkge1xuICAgICAgICBjb25zdCB0ID0gY3R4LmN1cnJlbnRUaW1lO1xuICAgICAgICBnYWluLmdhaW4uc2V0VmFsdWVBdFRpbWU/LigwLCB0KTtcbiAgICAgICAgZ2Fpbi5nYWluLmxpbmVhclJhbXBUb1ZhbHVlQXRUaW1lKHRhcmdldFZvbCwgdCArIGZhZGVNcyAvIDEwMDApO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgZ2Fpbi5nYWluLnZhbHVlID0gdGFyZ2V0Vm9sO1xuICAgICAgfVxuICAgICAgc291cmNlLm9uZW5kZWQgPSAoKSA9PiB7XG4gICAgICAgIGlmIChjdXJyZW50QmdtPy5zb3VyY2UgPT09IHNvdXJjZSkge1xuICAgICAgICAgIGN1cnJlbnRCZ20gPSBudWxsO1xuICAgICAgICB9XG4gICAgICB9O1xuICAgICAgc291cmNlLnN0YXJ0KCk7XG4gICAgICBjdXJyZW50QmdtID0ge2tleSwgc291cmNlLCBnYWlufTtcbiAgICB9KTtcbiAgfVxuXG4gIGZ1bmN0aW9uIHBsYXlCZ20oa2V5T3JVcmw6IHN0cmluZywgb3B0czogQmdtUGxheU9wdGlvbnMgPSB7fSk6IHZvaWQge1xuICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuO1xuICAgIGlmIChjdXJyZW50QmdtPy5rZXkgPT09IGtleU9yVXJsIHx8IGxvYWRpbmdCZ21LZXkgPT09IGtleU9yVXJsKSByZXR1cm47XG4gICAgc3RvcEJnbShvcHRzLmZhZGVNcyA/PyAwKTtcbiAgICBjb25zdCBnZW4gPSArK2JnbUdlbmVyYXRpb247XG4gICAgY29uc3QgYXVkaW9DdHggPSBlbnN1cmVDb250ZXh0KCk7XG4gICAgaWYgKCFhdWRpb0N0eCB8fCBhdWRpb0N0eC5zdGF0ZSA9PT0gJ3N1c3BlbmRlZCcpIHtcbiAgICAgIHBlbmRpbmdCZ20gPSB7a2V5OiBrZXlPclVybCwgb3B0c307XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIHN0YXJ0QmdtTm93KGtleU9yVXJsLCBvcHRzLCBnZW4pO1xuICB9XG5cbiAgYXN5bmMgZnVuY3Rpb24gdW5sb2NrKCk6IFByb21pc2U8dm9pZD4ge1xuICAgIGlmIChkaXNwb3NlZCkgcmV0dXJuO1xuICAgIGNvbnN0IGF1ZGlvQ3R4ID0gZW5zdXJlQ29udGV4dCgpO1xuICAgIGlmICghYXVkaW9DdHgpIHJldHVybjtcbiAgICBpZiAoYXVkaW9DdHguc3RhdGUgPT09ICdzdXNwZW5kZWQnKSB7XG4gICAgICB0cnkge1xuICAgICAgICBhd2FpdCBhdWRpb0N0eC5yZXN1bWUoKTtcbiAgICAgIH0gY2F0Y2gge1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgfVxuICAgIGlmIChhdWRpb0N0eC5zdGF0ZSA9PT0gJ3J1bm5pbmcnKSB7XG4gICAgICBhYm9ydC5hYm9ydCgpO1xuICAgICAgaWYgKHBlbmRpbmdCZ20gJiYgIWRpc3Bvc2VkKSB7XG4gICAgICAgIGNvbnN0IHtrZXksIG9wdHN9ID0gcGVuZGluZ0JnbTtcbiAgICAgICAgcGVuZGluZ0JnbSA9IG51bGw7XG4gICAgICAgIHN0YXJ0QmdtTm93KGtleSwgb3B0cywgYmdtR2VuZXJhdGlvbik7XG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgY29uc3QgYWJvcnQgPSBuZXcgQWJvcnRDb250cm9sbGVyKCk7XG4gIGNvbnN0IHdpbiA9IChnbG9iYWxUaGlzIGFzIHt3aW5kb3c/OiBXaW5kb3d9KS53aW5kb3c7XG4gIGlmICh3aW4/LmFkZEV2ZW50TGlzdGVuZXIpIHtcbiAgICBjb25zdCBvbkdlc3R1cmUgPSAoKSA9PiB7XG4gICAgICB2b2lkIHVubG9jaygpO1xuICAgIH07XG4gICAgd2luLmFkZEV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJkb3duJywgb25HZXN0dXJlLCB7c2lnbmFsOiBhYm9ydC5zaWduYWx9KTtcbiAgICB3aW4uYWRkRXZlbnRMaXN0ZW5lcigna2V5ZG93bicsIG9uR2VzdHVyZSwge3NpZ25hbDogYWJvcnQuc2lnbmFsfSk7XG4gIH1cblxuICByZXR1cm4ge1xuICAgIGdldCBjb250ZXh0KCkge1xuICAgICAgcmV0dXJuIGN0eDtcbiAgICB9LFxuICAgIGdldCBiZ21HYWluKCkge1xuICAgICAgcmV0dXJuIGJnbUdhaW47XG4gICAgfSxcbiAgICBnZXQgc2Z4R2FpbigpIHtcbiAgICAgIHJldHVybiBzZnhHYWluO1xuICAgIH0sXG4gICAgdW5sb2NrLFxuICAgIGFzeW5jIGxvYWQodHJhY2tzKSB7XG4gICAgICBpZiAoZGlzcG9zZWQpIHJldHVybiB7bG9hZGVkOiBbXSwgZmFpbGVkOiBPYmplY3Qua2V5cyh0cmFja3MpfTtcbiAgICAgIGNvbnN0IGxvYWRlZDogc3RyaW5nW10gPSBbXTtcbiAgICAgIGNvbnN0IGZhaWxlZDogc3RyaW5nW10gPSBbXTtcbiAgICAgIGF3YWl0IFByb21pc2UuYWxsKFxuICAgICAgICBPYmplY3QuZW50cmllcyh0cmFja3MpLm1hcCgoW2tleSwgdXJsXSkgPT4ge1xuICAgICAgICAgIHJlZ2lzdGVyZWRLZXlzLmFkZChrZXkpO1xuICAgICAgICAgIGNvbnN0IHRhc2sgPSAoYXN5bmMgKCkgPT4ge1xuICAgICAgICAgICAgY29uc3QgYnl0ZXMgPSBhd2FpdCBmZXRjaEJ5dGVzKHVybCk7XG4gICAgICAgICAgICBpZiAoIWJ5dGVzIHx8IGRpc3Bvc2VkKSB7XG4gICAgICAgICAgICAgIGZhaWxlZC5wdXNoKGtleSk7XG4gICAgICAgICAgICAgIHJldHVybjtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIGlmIChjdHgpIHtcbiAgICAgICAgICAgICAgdHJ5IHtcbiAgICAgICAgICAgICAgICBjb25zdCBidWYgPSBhd2FpdCBjdHguZGVjb2RlQXVkaW9EYXRhKGJ5dGVzLnNsaWNlKDApKTtcbiAgICAgICAgICAgICAgICBpZiAoZGlzcG9zZWQpIHtcbiAgICAgICAgICAgICAgICAgIGZhaWxlZC5wdXNoKGtleSk7XG4gICAgICAgICAgICAgICAgICByZXR1cm47XG4gICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIGRlY29kZWQuc2V0KGtleSwgYnVmKTtcbiAgICAgICAgICAgICAgICBsb2FkZWQucHVzaChrZXkpO1xuICAgICAgICAgICAgICAgIHJldHVybjtcbiAgICAgICAgICAgICAgfSBjYXRjaCB7XG4gICAgICAgICAgICAgICAgZmFpbGVkLnB1c2goa2V5KTtcbiAgICAgICAgICAgICAgICByZXR1cm47XG4gICAgICAgICAgICAgIH1cbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIHJhd0J5dGVzLnNldChrZXksIGJ5dGVzKTtcbiAgICAgICAgICAgIGxvYWRlZC5wdXNoKGtleSk7XG4gICAgICAgICAgfSkoKTtcbiAgICAgICAgICBjb25zdCB0cmFja2VkID0gdGFzay5maW5hbGx5KCgpID0+IHtcbiAgICAgICAgICAgIGlmIChwZW5kaW5nTG9hZHMuZ2V0KGtleSkgPT09IHRyYWNrZWQpIHtcbiAgICAgICAgICAgICAgcGVuZGluZ0xvYWRzLmRlbGV0ZShrZXkpO1xuICAgICAgICAgICAgfVxuICAgICAgICAgIH0pO1xuICAgICAgICAgIHBlbmRpbmdMb2Fkcy5zZXQoa2V5LCB0cmFja2VkKTtcbiAgICAgICAgICByZXR1cm4gdHJhY2tlZDtcbiAgICAgICAgfSksXG4gICAgICApO1xuICAgICAgcmV0dXJuIHtsb2FkZWQsIGZhaWxlZH07XG4gICAgfSxcbiAgICBwbGF5QmdtLFxuICAgIHN0b3BCZ20sXG4gICAgcGxheVNmeChrZXlPclVybCwgb3B0cyA9IHt9KSB7XG4gICAgICBpZiAoZGlzcG9zZWQgfHwgbXV0ZWQpIHJldHVybjtcbiAgICAgIGNvbnN0IGF1ZGlvQ3R4ID0gZW5zdXJlQ29udGV4dCgpO1xuICAgICAgaWYgKCFhdWRpb0N0eCB8fCBhdWRpb0N0eC5zdGF0ZSA9PT0gJ3N1c3BlbmRlZCcgfHwgIXNmeEdhaW4pIHJldHVybjtcbiAgICAgIGNvbnN0IG1pbkdhcCA9IG9wdHMubWluR2FwTXMgPz8gZGVmYXVsdFNmeE1pbkdhcE1zO1xuICAgICAgY29uc3QgdCA9IG5vdygpO1xuICAgICAgY29uc3QgcHJldiA9IGxhc3RTZnhBdC5nZXQoa2V5T3JVcmwpO1xuICAgICAgaWYgKG1pbkdhcCA+IDAgJiYgcHJldiAhPT0gdW5kZWZpbmVkICYmIHQgLSBwcmV2IDwgbWluR2FwKSByZXR1cm47XG4gICAgICBsYXN0U2Z4QXQuc2V0KGtleU9yVXJsLCB0KTtcblxuICAgICAgdm9pZCByZXNvbHZlQnVmZmVyKGtleU9yVXJsKS50aGVuKChidWZmZXIpID0+IHtcbiAgICAgICAgaWYgKGRpc3Bvc2VkIHx8IG11dGVkIHx8ICFidWZmZXIgfHwgIWN0eCB8fCAhc2Z4R2FpbikgcmV0dXJuO1xuICAgICAgICBjb25zdCBzb3VyY2UgPSBjdHguY3JlYXRlQnVmZmVyU291cmNlKCk7XG4gICAgICAgIGNvbnN0IGdhaW4gPSBjdHguY3JlYXRlR2FpbigpO1xuICAgICAgICBzb3VyY2UuYnVmZmVyID0gYnVmZmVyO1xuICAgICAgICBjb25zdCBiYXNlUmF0ZSA9IG9wdHMucmF0ZSA/PyAxO1xuICAgICAgICBjb25zdCBqaXR0ZXIgPSBvcHRzLmppdHRlciA/PyAwO1xuICAgICAgICBpZiAoc291cmNlLnBsYXliYWNrUmF0ZSkge1xuICAgICAgICAgIHNvdXJjZS5wbGF5YmFja1JhdGUudmFsdWUgPVxuICAgICAgICAgICAgaml0dGVyID4gMFxuICAgICAgICAgICAgICA/IE1hdGgubWF4KDAuMjUsIGJhc2VSYXRlICsgKE1hdGgucmFuZG9tKCkgKiAyIC0gMSkgKiBqaXR0ZXIpXG4gICAgICAgICAgICAgIDogYmFzZVJhdGU7XG4gICAgICAgIH1cbiAgICAgICAgZ2Fpbi5nYWluLnZhbHVlID0gY2xhbXAwMShvcHRzLnZvbHVtZSA/PyAxKTtcbiAgICAgICAgc291cmNlLmNvbm5lY3QoZ2Fpbik7XG4gICAgICAgIGdhaW4uY29ubmVjdChzZnhHYWluKTtcbiAgICAgICAgc291cmNlLnN0YXJ0KCk7XG4gICAgICB9KTtcbiAgICB9LFxuICAgIHNldE11dGVkKG5leHQpIHtcbiAgICAgIG11dGVFeHBsaWNpdGx5U2V0ID0gdHJ1ZTtcbiAgICAgIG11dGVkID0gQm9vbGVhbihuZXh0KTtcbiAgICAgIHN5bmNHYWlucygpO1xuICAgICAgaWYgKG11dGVTdG9yYWdlS2V5KSB3cml0ZVNhdmVkTXV0ZShtdXRlU3RvcmFnZUtleSwgbXV0ZWQpO1xuICAgIH0sXG4gICAgdG9nZ2xlTXV0ZSgpIHtcbiAgICAgIG11dGVFeHBsaWNpdGx5U2V0ID0gdHJ1ZTtcbiAgICAgIG11dGVkID0gIW11dGVkO1xuICAgICAgc3luY0dhaW5zKCk7XG4gICAgICBpZiAobXV0ZVN0b3JhZ2VLZXkpIHdyaXRlU2F2ZWRNdXRlKG11dGVTdG9yYWdlS2V5LCBtdXRlZCk7XG4gICAgICByZXR1cm4gbXV0ZWQ7XG4gICAgfSxcbiAgICBpc011dGVkOiAoKSA9PiBtdXRlZCxcbiAgICBzZXRCZ21Wb2x1bWUodm9sdW1lKSB7XG4gICAgICBiZ21Wb2x1bWUgPSBjbGFtcDAxKHZvbHVtZSk7XG4gICAgICBzeW5jR2FpbnMoKTtcbiAgICB9LFxuICAgIHNldFNmeFZvbHVtZSh2b2x1bWUpIHtcbiAgICAgIHNmeFZvbHVtZSA9IGNsYW1wMDEodm9sdW1lKTtcbiAgICAgIHN5bmNHYWlucygpO1xuICAgIH0sXG4gICAgZGlzcG9zZSgpIHtcbiAgICAgIGRpc3Bvc2VkID0gdHJ1ZTtcbiAgICAgIHN0b3BCZ20oKTtcbiAgICAgIGFib3J0LmFib3J0KCk7XG4gICAgICBjb25zdCB0b0Nsb3NlID0gY3R4O1xuICAgICAgY3R4ID0gbnVsbDtcbiAgICAgIG1hc3RlckdhaW4gPSBudWxsO1xuICAgICAgYmdtR2FpbiA9IG51bGw7XG4gICAgICBzZnhHYWluID0gbnVsbDtcbiAgICAgIHZvaWQgdG9DbG9zZT8uY2xvc2U/LigpLmNhdGNoKCgpID0+IHt9KTtcbiAgICB9LFxuICB9O1xufVxuIiwgImltcG9ydCAqIGFzIFRIUkVFIGZyb20gJ3RocmVlJztcbmltcG9ydCB7IEVmZmVjdENvbXBvc2VyIH0gZnJvbSAndGhyZWUvYWRkb25zL3Bvc3Rwcm9jZXNzaW5nL0VmZmVjdENvbXBvc2VyLmpzJztcbmltcG9ydCB7IFJlbmRlclBhc3MgfSBmcm9tICd0aHJlZS9hZGRvbnMvcG9zdHByb2Nlc3NpbmcvUmVuZGVyUGFzcy5qcyc7XG5pbXBvcnQgeyBVbnJlYWxCbG9vbVBhc3MgfSBmcm9tICd0aHJlZS9hZGRvbnMvcG9zdHByb2Nlc3NpbmcvVW5yZWFsQmxvb21QYXNzLmpzJztcbmltcG9ydCB7IE91dHB1dFBhc3MgfSBmcm9tICd0aHJlZS9hZGRvbnMvcG9zdHByb2Nlc3NpbmcvT3V0cHV0UGFzcy5qcyc7XG5pbXBvcnQgeyBsb2FkU3RhdGUsIHNhdmVTdGF0ZSB9IGZyb20gJ0BwaWxsb3dmb3J0L3dlYi1raXQvcGxhdGZvcm0nO1xuXG5pbXBvcnQge1xuICBCQVNFX1NQRUVELFxuICBMQU5FX1gsXG4gIE1BWF9TUEVFRCxcbiAgTklUUk9fQk9OVVNfU1BFRUQsXG4gIE5JVFJPX0RVUkFUSU9OLFxuICBUUkFJTl9ST09GX1ksXG4gIHR5cGUgR2FtZUhhbmRsZSxcbiAgdHlwZSBHYW1lU2NyZWVuLFxuICB0eXBlIEdhbWVTdGF0ZVNuYXBzaG90LFxufSBmcm9tICcuL3R5cGVzJztcbmltcG9ydCB0eXBlIHsgTG9hZGVkQXNzZXRzIH0gZnJvbSAnLi9hc3NldHMnO1xuaW1wb3J0IHsgQ3liZXJwdW5rV29ybGQgfSBmcm9tICcuL3dvcmxkJztcbmltcG9ydCB7IFBsYXllckNvbnRyb2xsZXIgfSBmcm9tICcuL3BsYXllcic7XG5pbXBvcnQgeyBPYnN0YWNsZU1hbmFnZXIgfSBmcm9tICcuL29ic3RhY2xlcyc7XG5pbXBvcnQgeyBJbnB1dENvbnRyb2xsZXIsIHR5cGUgSW5wdXRBY3Rpb24gfSBmcm9tICcuL2lucHV0JztcbmltcG9ydCB7IHdhcm11cFNoYWRlcnMgfSBmcm9tICcuL3NoYWRlcldhcm11cCc7XG5cbmV4cG9ydCBjbGFzcyBOZW9uUmFpbEdhbWUge1xuICBwcml2YXRlIHJlYWRvbmx5IGNhbnZhczogSFRNTENhbnZhc0VsZW1lbnQ7XG4gIHByaXZhdGUgcmVhZG9ubHkgcmVuZGVyZXI6IFRIUkVFLldlYkdMUmVuZGVyZXI7XG4gIHByaXZhdGUgcmVhZG9ubHkgc2NlbmU6IFRIUkVFLlNjZW5lO1xuICBwcml2YXRlIHJlYWRvbmx5IGNhbWVyYTogVEhSRUUuUGVyc3BlY3RpdmVDYW1lcmE7XG4gIHByaXZhdGUgcmVhZG9ubHkgY29tcG9zZXI6IEVmZmVjdENvbXBvc2VyO1xuICBwcml2YXRlIHJlYWRvbmx5IGJsb29tUGFzczogVW5yZWFsQmxvb21QYXNzO1xuICBwcml2YXRlIHJlYWRvbmx5IHRpbWVyID0gbmV3IFRIUkVFLlRpbWVyKCk7XG5cbiAgcHJpdmF0ZSByZWFkb25seSBhc3NldHM6IExvYWRlZEFzc2V0cztcbiAgcHJpdmF0ZSByZWFkb25seSB3b3JsZDogQ3liZXJwdW5rV29ybGQ7XG4gIHByaXZhdGUgcmVhZG9ubHkgcGxheWVyOiBQbGF5ZXJDb250cm9sbGVyO1xuICBwcml2YXRlIHJlYWRvbmx5IG9ic3RhY2xlczogT2JzdGFjbGVNYW5hZ2VyO1xuICBwcml2YXRlIHJlYWRvbmx5IGlucHV0OiBJbnB1dENvbnRyb2xsZXI7XG5cbiAgLy8gR2FtZSBzdGF0ZVxuICBwcml2YXRlIHNjcmVlbjogR2FtZVNjcmVlbiA9ICd0aXRsZSc7XG4gIHByaXZhdGUgc2NvcmUgPSAwO1xuICBwcml2YXRlIGhpZ2hTY29yZSA9IDA7XG4gIHByaXZhdGUgZGlzdGFuY2UgPSAwO1xuICBwcml2YXRlIHNoYXJkcyA9IDA7XG4gIHByaXZhdGUgc2hhcmRTdHJlYWsgPSAwO1xuICBwcml2YXRlIGNvbWJvID0gMTtcbiAgcHJpdmF0ZSBzcGVlZCA9IEJBU0VfU1BFRUQ7XG4gIHByaXZhdGUgZWxhcHNlZCA9IDA7XG4gIHByaXZhdGUgY2F1c2UgPSAnJztcbiAgcHJpdmF0ZSBwcmV2TGFuZSA9IDE7XG4gIHByaXZhdGUgYXVkaW9TdGFydGVkID0gZmFsc2U7XG4gIHByaXZhdGUgc2hha2VUaW1lID0gMDtcbiAgcHJpdmF0ZSBzaGFrZU1hZyA9IDA7XG4gIHByaXZhdGUgYmFubmVyVGltZXIgPSAwO1xuICBwcml2YXRlIHNpbUFjY3VtdWxhdG9yID0gMDtcbiAgcHJpdmF0ZSByYWZJZCA9IDA7XG4gIHByaXZhdGUgZGlzcG9zZWQgPSBmYWxzZTtcblxuICAvLyBVSSBlbGVtZW50c1xuICBwcml2YXRlIHJlYWRvbmx5IGVsTG9hZGluZ0dhdGUgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnbG9hZGluZy1nYXRlJykhO1xuICBwcml2YXRlIHJlYWRvbmx5IGVsSHVkID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2h1ZCcpITtcbiAgcHJpdmF0ZSByZWFkb25seSBlbFRpdGxlID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3RpdGxlLW92ZXJsYXknKSE7XG4gIHByaXZhdGUgcmVhZG9ubHkgZWxQYXVzZSA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdwYXVzZS1vdmVybGF5JykhO1xuICBwcml2YXRlIHJlYWRvbmx5IGVsR2FtZU92ZXIgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnZ2FtZW92ZXItb3ZlcmxheScpITtcbiAgcHJpdmF0ZSByZWFkb25seSBlbFN0YXJ0QnRuID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3N0YXJ0LWJ0bicpIGFzIEhUTUxCdXR0b25FbGVtZW50O1xuICBwcml2YXRlIHJlYWRvbmx5IGVsUmVzdGFydEJ0biA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdyZXN0YXJ0LWJ0bicpIGFzIEhUTUxCdXR0b25FbGVtZW50O1xuICBwcml2YXRlIHJlYWRvbmx5IGVsUmVzdW1lQnRuID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ3Jlc3VtZS1idG4nKSBhcyBIVE1MQnV0dG9uRWxlbWVudDtcbiAgcHJpdmF0ZSByZWFkb25seSBlbFBhdXNlUmVzdGFydEJ0biA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdwYXVzZS1yZXN0YXJ0LWJ0bicpIGFzIEhUTUxCdXR0b25FbGVtZW50O1xuICBwcml2YXRlIHJlYWRvbmx5IGVsTXV0ZUJ0biA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdtdXRlLWJ0bicpIGFzIEhUTUxCdXR0b25FbGVtZW50O1xuICBwcml2YXRlIHJlYWRvbmx5IGVsUGF1c2VCdG4gPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgncGF1c2UtYnRuJykgYXMgSFRNTEJ1dHRvbkVsZW1lbnQ7XG5cbiAgcHJpdmF0ZSByZWFkb25seSBlbEh1ZFNjb3JlID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2h1ZC1zY29yZScpITtcbiAgcHJpdmF0ZSByZWFkb25seSBlbEh1ZERpc3QgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaHVkLWRpc3QnKSE7XG4gIHByaXZhdGUgcmVhZG9ubHkgZWxIdWRTaGFyZHMgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnaHVkLXNoYXJkcycpITtcbiAgcHJpdmF0ZSByZWFkb25seSBlbEh1ZENvbWJvID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2h1ZC1jb21ibycpITtcbiAgcHJpdmF0ZSByZWFkb25seSBlbE5pdHJvV3JhcCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCduaXRyby13cmFwJykhO1xuICBwcml2YXRlIHJlYWRvbmx5IGVsTml0cm9GaWxsID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ25pdHJvLWZpbGwnKSE7XG4gIHByaXZhdGUgcmVhZG9ubHkgZWxTdGF0dXNCYW5uZXIgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnc3RhdHVzLWJhbm5lcicpITtcbiAgcHJpdmF0ZSByZWFkb25seSBlbFRpdGxlQmVzdCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCd0aXRsZS1iZXN0JykhO1xuICBwcml2YXRlIHJlYWRvbmx5IGVsQ29udHJvbHNIaW50ID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2NvbnRyb2xzLWhpbnQnKSE7XG4gIHByaXZhdGUgcmVhZG9ubHkgZWxHb0NhdXNlID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2dhbWVvdmVyLWNhdXNlJykhO1xuICBwcml2YXRlIHJlYWRvbmx5IGVsR29TY29yZSA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdnby1zY29yZScpITtcbiAgcHJpdmF0ZSByZWFkb25seSBlbEdvQmVzdCA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdnby1iZXN0JykhO1xuICBwcml2YXRlIHJlYWRvbmx5IGVsR29EaXN0ID0gZG9jdW1lbnQuZ2V0RWxlbWVudEJ5SWQoJ2dvLWRpc3QnKSE7XG4gIHByaXZhdGUgcmVhZG9ubHkgZWxHb1NoYXJkcyA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdnby1zaGFyZHMnKSE7XG5cbiAgY29uc3RydWN0b3IoY2FudmFzOiBIVE1MQ2FudmFzRWxlbWVudCwgYXNzZXRzOiBMb2FkZWRBc3NldHMpIHtcbiAgICB0aGlzLmNhbnZhcyA9IGNhbnZhcztcbiAgICB0aGlzLmFzc2V0cyA9IGFzc2V0cztcblxuICAgIC8vIFJlbmRlcmVyXG4gICAgdGhpcy5yZW5kZXJlciA9IG5ldyBUSFJFRS5XZWJHTFJlbmRlcmVyKHsgY2FudmFzLCBhbnRpYWxpYXM6IHRydWUsIHBvd2VyUHJlZmVyZW5jZTogJ2hpZ2gtcGVyZm9ybWFuY2UnIH0pO1xuICAgIHRoaXMucmVuZGVyZXIuc2V0UGl4ZWxSYXRpbyhNYXRoLm1pbih3aW5kb3cuZGV2aWNlUGl4ZWxSYXRpbyB8fCAxLCAxLjUpKTtcbiAgICB0aGlzLnJlbmRlcmVyLm91dHB1dENvbG9yU3BhY2UgPSBUSFJFRS5TUkdCQ29sb3JTcGFjZTtcbiAgICB0aGlzLnJlbmRlcmVyLnRvbmVNYXBwaW5nID0gVEhSRUUuQUNFU0ZpbG1pY1RvbmVNYXBwaW5nO1xuICAgIHRoaXMucmVuZGVyZXIudG9uZU1hcHBpbmdFeHBvc3VyZSA9IDEuMDg7XG4gICAgdGhpcy5yZW5kZXJlci5zaGFkb3dNYXAuZW5hYmxlZCA9IHRydWU7XG4gICAgdGhpcy5yZW5kZXJlci5zaGFkb3dNYXAudHlwZSA9IFRIUkVFLlBDRlNoYWRvd01hcDtcblxuICAgIC8vIFNjZW5lICYgQ2FtZXJhXG4gICAgdGhpcy5zY2VuZSA9IG5ldyBUSFJFRS5TY2VuZSgpO1xuICAgIHRoaXMuY2FtZXJhID0gbmV3IFRIUkVFLlBlcnNwZWN0aXZlQ2FtZXJhKDYwLCB3aW5kb3cuaW5uZXJXaWR0aCAvIE1hdGgubWF4KDEsIHdpbmRvdy5pbm5lckhlaWdodCksIDAuMSwgMzIwKTtcbiAgICB0aGlzLmNhbWVyYS5wb3NpdGlvbi5zZXQoMCwgMy42NSwgNi42KTtcbiAgICB0aGlzLmNhbWVyYS5sb29rQXQoMCwgMS4zNSwgLTE0KTtcblxuICAgIC8vIFBvc3QtcHJvY2Vzc2luZzogUmVuZGVyUGFzcyArIGhhbGYtcmVzIFVucmVhbEJsb29tUGFzcyArIE91dHB1dFBhc3NcbiAgICB0aGlzLmNvbXBvc2VyID0gbmV3IEVmZmVjdENvbXBvc2VyKHRoaXMucmVuZGVyZXIpO1xuICAgIHRoaXMuY29tcG9zZXIuYWRkUGFzcyhuZXcgUmVuZGVyUGFzcyh0aGlzLnNjZW5lLCB0aGlzLmNhbWVyYSkpO1xuICAgIHRoaXMuYmxvb21QYXNzID0gbmV3IFVucmVhbEJsb29tUGFzcyhcbiAgICAgIG5ldyBUSFJFRS5WZWN0b3IyKE1hdGgubWF4KDEsIE1hdGguZmxvb3Iod2luZG93LmlubmVyV2lkdGggKiAwLjUpKSwgTWF0aC5tYXgoMSwgTWF0aC5mbG9vcih3aW5kb3cuaW5uZXJIZWlnaHQgKiAwLjUpKSksXG4gICAgICAwLjIyLFxuICAgICAgMC4zNixcbiAgICAgIDAuOTRcbiAgICApO1xuICAgIHRoaXMuY29tcG9zZXIuYWRkUGFzcyh0aGlzLmJsb29tUGFzcyk7XG4gICAgdGhpcy5jb21wb3Nlci5hZGRQYXNzKG5ldyBPdXRwdXRQYXNzKCkpO1xuXG4gICAgLy8gV29ybGQsIFBsYXllciwgT2JzdGFjbGVzXG4gICAgdGhpcy53b3JsZCA9IG5ldyBDeWJlcnB1bmtXb3JsZChcbiAgICAgIHRoaXMuc2NlbmUsXG4gICAgICB0aGlzLnJlbmRlcmVyLFxuICAgICAgYXNzZXRzLnRleHR1cmVzLnRyYWNrQWxiZWRvLFxuICAgICAgYXNzZXRzLnRleHR1cmVzLnR1bm5lbFdhbGxBbGJlZG9cbiAgICApO1xuICAgIHRoaXMucGxheWVyID0gbmV3IFBsYXllckNvbnRyb2xsZXIodGhpcy5zY2VuZSwgYXNzZXRzLm1vZGVscy5jb3VyaWVyLCBhc3NldHMubW9kZWxzLnB1cnN1aXREcm9uZSk7XG4gICAgdGhpcy5vYnN0YWNsZXMgPSBuZXcgT2JzdGFjbGVNYW5hZ2VyKHRoaXMuc2NlbmUsIGFzc2V0cy5tb2RlbHMpO1xuICAgIHRoaXMub2JzdGFjbGVzLnJlc2V0KCk7XG5cbiAgICAvLyBJbnB1dFxuICAgIHRoaXMuaW5wdXQgPSBuZXcgSW5wdXRDb250cm9sbGVyKGNhbnZhcywge1xuICAgICAgb25BY3Rpb246IChhY3Rpb24pID0+IHRoaXMuaGFuZGxlQWN0aW9uKGFjdGlvbiksXG4gICAgICBvblVzZXJHZXN0dXJlOiAoKSA9PiB0aGlzLnVubG9ja0F1ZGlvKCksXG4gICAgfSk7XG5cbiAgICAvLyBEZXZpY2UtYXdhcmUgY29udHJvbCBjb3B5XG4gICAgaWYgKHdpbmRvdy5tYXRjaE1lZGlhICYmIHdpbmRvdy5tYXRjaE1lZGlhKCcocG9pbnRlcjogY29hcnNlKScpLm1hdGNoZXMpIHtcbiAgICAgIHRoaXMuZWxDb250cm9sc0hpbnQuaW5uZXJIVE1MID1cbiAgICAgICAgJzxzdHJvbmc+U3dpcGUgTGVmdCAvIFJpZ2h0PC9zdHJvbmc+IFN3aXRjaCBMYW5lcyAmYnVsbDsgPHN0cm9uZz5Td2lwZSBVcDwvc3Ryb25nPiBKdW1wICZidWxsOyA8c3Ryb25nPlN3aXBlIERvd248L3N0cm9uZz4gU2xpZGUnO1xuICAgIH1cblxuICAgIC8vIEJpbmQgVUkgYnV0dG9uc1xuICAgIHRoaXMuZWxTdGFydEJ0bi5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMudW5sb2NrQXVkaW8oKTtcbiAgICAgIHRoaXMuYXNzZXRzLmF1ZGlvLnBsYXlTZngoJ3VpJyk7XG4gICAgICB0aGlzLnN0YXJ0UnVuKCk7XG4gICAgfSk7XG4gICAgdGhpcy5lbFJlc3RhcnRCdG4uYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLnVubG9ja0F1ZGlvKCk7XG4gICAgICB0aGlzLmFzc2V0cy5hdWRpby5wbGF5U2Z4KCd1aScpO1xuICAgICAgdGhpcy5zdGFydFJ1bigpO1xuICAgIH0pO1xuICAgIHRoaXMuZWxSZXN1bWVCdG4uYWRkRXZlbnRMaXN0ZW5lcignY2xpY2snLCAoKSA9PiB7XG4gICAgICB0aGlzLnVubG9ja0F1ZGlvKCk7XG4gICAgICB0aGlzLmFzc2V0cy5hdWRpby5wbGF5U2Z4KCd1aScpO1xuICAgICAgdGhpcy5yZXN1bWUoKTtcbiAgICB9KTtcbiAgICB0aGlzLmVsUGF1c2VSZXN0YXJ0QnRuLmFkZEV2ZW50TGlzdGVuZXIoJ2NsaWNrJywgKCkgPT4ge1xuICAgICAgdGhpcy51bmxvY2tBdWRpbygpO1xuICAgICAgdGhpcy5hc3NldHMuYXVkaW8ucGxheVNmeCgndWknKTtcbiAgICAgIHRoaXMuc3RhcnRSdW4oKTtcbiAgICB9KTtcbiAgICB0aGlzLmVsTXV0ZUJ0bi5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMudW5sb2NrQXVkaW8oKTtcbiAgICAgIHRoaXMudG9nZ2xlTXV0ZSgpO1xuICAgIH0pO1xuICAgIHRoaXMuZWxQYXVzZUJ0bi5hZGRFdmVudExpc3RlbmVyKCdjbGljaycsICgpID0+IHtcbiAgICAgIHRoaXMudW5sb2NrQXVkaW8oKTtcbiAgICAgIHRoaXMuYXNzZXRzLmF1ZGlvLnBsYXlTZngoJ3VpJyk7XG4gICAgICBpZiAodGhpcy5zY3JlZW4gPT09ICdwbGF5aW5nJykgdGhpcy5wYXVzZSgpO1xuICAgICAgZWxzZSBpZiAodGhpcy5zY3JlZW4gPT09ICdwYXVzZWQnKSB0aGlzLnJlc3VtZSgpO1xuICAgIH0pO1xuXG4gICAgLy8gUmVzaXplICYgY29udGV4dCBsb3NzXG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ3Jlc2l6ZScsIHRoaXMuaGFuZGxlUmVzaXplKTtcbiAgICBjYW52YXMuYWRkRXZlbnRMaXN0ZW5lcignd2ViZ2xjb250ZXh0bG9zdCcsIHRoaXMuaGFuZGxlQ29udGV4dExvc3QsIGZhbHNlKTtcbiAgICBkb2N1bWVudC5hZGRFdmVudExpc3RlbmVyKCd2aXNpYmlsaXR5Y2hhbmdlJywgdGhpcy5oYW5kbGVWaXNpYmlsaXR5Q2hhbmdlKTtcblxuICAgIHRoaXMuaGFuZGxlUmVzaXplKCk7XG4gICAgdGhpcy51cGRhdGVNdXRlQnV0dG9uKCk7XG4gICAgdGhpcy5yZWdpc3RlcldpbmRvd0hhbmRsZSgpO1xuICB9XG5cbiAgcHVibGljIGFzeW5jIGluaXQoKTogUHJvbWlzZTx2b2lkPiB7XG4gICAgLy8gTG9hZCBwZXJzaXN0ZWQgaGlnaCBzY29yZVxuICAgIGNvbnN0IHNhdmVkQmVzdCA9IGF3YWl0IGxvYWRTdGF0ZTxudW1iZXI+KCdoaWdoX3Njb3JlJywgMCk7XG4gICAgaWYgKE51bWJlci5pc0Zpbml0ZShzYXZlZEJlc3QpICYmIHNhdmVkQmVzdCA+IDApIHtcbiAgICAgIHRoaXMuaGlnaFNjb3JlID0gTWF0aC5mbG9vcihzYXZlZEJlc3QpO1xuICAgICAgdGhpcy5lbFRpdGxlQmVzdC50ZXh0Q29udGVudCA9IFN0cmluZyh0aGlzLmhpZ2hTY29yZSk7XG4gICAgfVxuXG4gICAgLy8gV2FybSB1cCBXZWJHTDIgc2hhZGVycyAmIEVmZmVjdENvbXBvc2VyIHBhc3NlcyBiZWhpbmQgbG9hZGluZyBnYXRlXG4gICAgYXdhaXQgd2FybXVwU2hhZGVycyh7XG4gICAgICByZW5kZXJlcjogdGhpcy5yZW5kZXJlcixcbiAgICAgIHNjZW5lOiB0aGlzLnNjZW5lLFxuICAgICAgY2FtZXJhOiB0aGlzLmNhbWVyYSxcbiAgICAgIGNvbXBvc2VyOiB0aGlzLmNvbXBvc2VyLFxuICAgICAgZGVmZXJyZWRPYmplY3RzOiBbXG4gICAgICAgIHRoaXMuYXNzZXRzLm1vZGVscy50cmFpbixcbiAgICAgICAgdGhpcy5hc3NldHMubW9kZWxzLnRyYWluUmFtcCxcbiAgICAgICAgdGhpcy5hc3NldHMubW9kZWxzLnBhdHJvbERyb25lLFxuICAgICAgICB0aGlzLmFzc2V0cy5tb2RlbHMuYmFycmllckxvdyxcbiAgICAgICAgdGhpcy5hc3NldHMubW9kZWxzLmJhcnJpZXJIaWdoLFxuICAgICAgICB0aGlzLmFzc2V0cy5tb2RlbHMuc2hhcmQsXG4gICAgICAgIHRoaXMuYXNzZXRzLm1vZGVscy5uaXRyb0NlbGwsXG4gICAgICBdLFxuICAgICAgdGV4dHVyZXM6IFt0aGlzLmFzc2V0cy50ZXh0dXJlcy50cmFja0FsYmVkbywgdGhpcy5hc3NldHMudGV4dHVyZXMudHVubmVsV2FsbEFsYmVkb10sXG4gICAgfSk7XG5cbiAgICAvLyBNYXJrIHJlYWR5IGFuZCBzaG93IHRpdGxlIHNjcmVlbiBvdmVyIGxpdmUgYW5pbWF0ZWQgd29ybGRcbiAgICB0aGlzLmVsTG9hZGluZ0dhdGUuc2V0QXR0cmlidXRlKCdkYXRhLWdhdGUnLCAncmVhZHknKTtcbiAgICB0aGlzLmVsU3RhcnRCdG4uc2V0QXR0cmlidXRlKCdkYXRhLWdhdGUnLCAncmVhZHknKTtcbiAgICB0aGlzLmVsU3RhcnRCdG4uZGlzYWJsZWQgPSBmYWxzZTtcbiAgICB0aGlzLnNldFNjcmVlbigndGl0bGUnKTtcblxuICAgIHRoaXMudGltZXIucmVzZXQoKTtcbiAgICB0aGlzLnJhZklkID0gcmVxdWVzdEFuaW1hdGlvbkZyYW1lKHRoaXMubG9vcCk7XG4gIH1cblxuICBwcml2YXRlIHVubG9ja0F1ZGlvKCk6IHZvaWQge1xuICAgIHRoaXMuYXNzZXRzLmF1ZGlvLnVubG9jaygpO1xuICAgIGlmICghdGhpcy5hdWRpb1N0YXJ0ZWQpIHtcbiAgICAgIHRoaXMuYXVkaW9TdGFydGVkID0gdHJ1ZTtcbiAgICAgIHRoaXMuYXNzZXRzLmF1ZGlvLnBsYXlCZ20oJ2JnbScsIHsgbG9vcDogdHJ1ZSwgdm9sdW1lOiAwLjQyLCBmYWRlTXM6IDUwMCB9KTtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHRvZ2dsZU11dGUoKTogdm9pZCB7XG4gICAgdGhpcy5hc3NldHMuYXVkaW8udG9nZ2xlTXV0ZSgpO1xuICAgIHRoaXMudXBkYXRlTXV0ZUJ1dHRvbigpO1xuICB9XG5cbiAgcHJpdmF0ZSB1cGRhdGVNdXRlQnV0dG9uKCk6IHZvaWQge1xuICAgIHRoaXMuZWxNdXRlQnRuLnRleHRDb250ZW50ID0gdGhpcy5hc3NldHMuYXVkaW8uaXNNdXRlZCgpID8gJ09GRicgOiAnU0ZYJztcbiAgfVxuXG4gIHByaXZhdGUgc2V0U2NyZWVuKG5leHQ6IEdhbWVTY3JlZW4pOiB2b2lkIHtcbiAgICB0aGlzLnNjcmVlbiA9IG5leHQ7XG4gICAgdGhpcy5lbFRpdGxlLmNsYXNzTGlzdC50b2dnbGUoJ3Zpc2libGUnLCBuZXh0ID09PSAndGl0bGUnKTtcbiAgICB0aGlzLmVsUGF1c2UuY2xhc3NMaXN0LnRvZ2dsZSgndmlzaWJsZScsIG5leHQgPT09ICdwYXVzZWQnKTtcbiAgICB0aGlzLmVsR2FtZU92ZXIuY2xhc3NMaXN0LnRvZ2dsZSgndmlzaWJsZScsIG5leHQgPT09ICdnYW1lb3ZlcicpO1xuICAgIHRoaXMuZWxIdWQuY2xhc3NMaXN0LnRvZ2dsZSgndmlzaWJsZScsIG5leHQgPT09ICdwbGF5aW5nJyB8fCBuZXh0ID09PSAncGF1c2VkJyk7XG4gICAgdGhpcy5zeW5jSGFuZGxlU3RhdGUoKTtcbiAgfVxuXG4gIHB1YmxpYyBzdGFydFJ1bigpOiB2b2lkIHtcbiAgICB0aGlzLnNjb3JlID0gMDtcbiAgICB0aGlzLmRpc3RhbmNlID0gMDtcbiAgICB0aGlzLnNoYXJkcyA9IDA7XG4gICAgdGhpcy5zaGFyZFN0cmVhayA9IDA7XG4gICAgdGhpcy5jb21ibyA9IDE7XG4gICAgdGhpcy5zcGVlZCA9IEJBU0VfU1BFRUQ7XG4gICAgdGhpcy5jYXVzZSA9ICcnO1xuICAgIHRoaXMucHJldkxhbmUgPSAxO1xuICAgIHRoaXMuc2hha2VUaW1lID0gMDtcbiAgICB0aGlzLmJhbm5lclRpbWVyID0gMDtcbiAgICB0aGlzLmVsU3RhdHVzQmFubmVyLmNsYXNzTGlzdC5yZW1vdmUoJ3Zpc2libGUnKTtcblxuICAgIHRoaXMucGxheWVyLnJlc2V0KCk7XG4gICAgdGhpcy5vYnN0YWNsZXMucmVzZXQoKTtcbiAgICB0aGlzLnNldFNjcmVlbigncGxheWluZycpO1xuICAgIHRoaXMudXBkYXRlSHVkKCk7XG4gIH1cblxuICBwdWJsaWMgcGF1c2UoKTogdm9pZCB7XG4gICAgaWYgKHRoaXMuc2NyZWVuID09PSAncGxheWluZycpIHtcbiAgICAgIHRoaXMuc2V0U2NyZWVuKCdwYXVzZWQnKTtcbiAgICB9XG4gIH1cblxuICBwdWJsaWMgcmVzdW1lKCk6IHZvaWQge1xuICAgIGlmICh0aGlzLnNjcmVlbiA9PT0gJ3BhdXNlZCcpIHtcbiAgICAgIHRoaXMudGltZXIucmVzZXQoKTtcbiAgICAgIHRoaXMuc2V0U2NyZWVuKCdwbGF5aW5nJyk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSB0cmlnZ2VyR2FtZU92ZXIocmVhc29uOiBzdHJpbmcpOiB2b2lkIHtcbiAgICBpZiAodGhpcy5zY3JlZW4gIT09ICdwbGF5aW5nJykgcmV0dXJuO1xuICAgIHRoaXMuY2F1c2UgPSByZWFzb247XG4gICAgdGhpcy5hc3NldHMuYXVkaW8ucGxheVNmeCgnZ2FtZW92ZXInKTtcbiAgICB0aGlzLmFkZFNoYWtlKDAuMzUsIDAuNDUpO1xuICAgIHRoaXMub2JzdGFjbGVzLnNwYXduQnVyc3QodGhpcy5wbGF5ZXIueCwgdGhpcy5wbGF5ZXIueSArIDEuMCwgMCwgMHhmZjI0NTgsIDI4LCAxLjMpO1xuXG4gICAgaWYgKHRoaXMuc2NvcmUgPiB0aGlzLmhpZ2hTY29yZSkge1xuICAgICAgdGhpcy5oaWdoU2NvcmUgPSBNYXRoLmZsb29yKHRoaXMuc2NvcmUpO1xuICAgICAgdm9pZCBzYXZlU3RhdGUoJ2hpZ2hfc2NvcmUnLCB0aGlzLmhpZ2hTY29yZSk7XG4gICAgfVxuXG4gICAgdGhpcy5lbEdvQ2F1c2UudGV4dENvbnRlbnQgPSByZWFzb247XG4gICAgdGhpcy5lbEdvU2NvcmUudGV4dENvbnRlbnQgPSBTdHJpbmcoTWF0aC5mbG9vcih0aGlzLnNjb3JlKSk7XG4gICAgdGhpcy5lbEdvQmVzdC50ZXh0Q29udGVudCA9IFN0cmluZyh0aGlzLmhpZ2hTY29yZSk7XG4gICAgdGhpcy5lbEdvRGlzdC50ZXh0Q29udGVudCA9IGAke01hdGguZmxvb3IodGhpcy5kaXN0YW5jZSl9bWA7XG4gICAgdGhpcy5lbEdvU2hhcmRzLnRleHRDb250ZW50ID0gU3RyaW5nKHRoaXMuc2hhcmRzKTtcbiAgICB0aGlzLmVsVGl0bGVCZXN0LnRleHRDb250ZW50ID0gU3RyaW5nKHRoaXMuaGlnaFNjb3JlKTtcblxuICAgIHRoaXMuc2V0U2NyZWVuKCdnYW1lb3ZlcicpO1xuICB9XG5cbiAgcHJpdmF0ZSBzaG93QmFubmVyKHRleHQ6IHN0cmluZywgc3R5bGU6ICduaXRybycgfCAnZGFuZ2VyJyB8ICdkZWZhdWx0JywgZHVyYXRpb24gPSAxLjYpOiB2b2lkIHtcbiAgICB0aGlzLmVsU3RhdHVzQmFubmVyLnRleHRDb250ZW50ID0gdGV4dDtcbiAgICB0aGlzLmVsU3RhdHVzQmFubmVyLmNsYXNzTGlzdC5yZW1vdmUoJ25pdHJvJywgJ2RhbmdlcicpO1xuICAgIGlmIChzdHlsZSAhPT0gJ2RlZmF1bHQnKSB0aGlzLmVsU3RhdHVzQmFubmVyLmNsYXNzTGlzdC5hZGQoc3R5bGUpO1xuICAgIHRoaXMuZWxTdGF0dXNCYW5uZXIuY2xhc3NMaXN0LmFkZCgndmlzaWJsZScpO1xuICAgIHRoaXMuYmFubmVyVGltZXIgPSBkdXJhdGlvbjtcbiAgfVxuXG4gIHByaXZhdGUgYWRkU2hha2UoZHVyYXRpb246IG51bWJlciwgbWFnbml0dWRlOiBudW1iZXIpOiB2b2lkIHtcbiAgICB0aGlzLnNoYWtlVGltZSA9IE1hdGgubWF4KHRoaXMuc2hha2VUaW1lLCBkdXJhdGlvbik7XG4gICAgdGhpcy5zaGFrZU1hZyA9IE1hdGgubWF4KHRoaXMuc2hha2VNYWcsIG1hZ25pdHVkZSk7XG4gIH1cblxuICBwcml2YXRlIGhhbmRsZUFjdGlvbihhY3Rpb246IElucHV0QWN0aW9uKTogdm9pZCB7XG4gICAgaWYgKGFjdGlvbiA9PT0gJ211dGUnKSB7XG4gICAgICB0aGlzLnRvZ2dsZU11dGUoKTtcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgaWYgKGFjdGlvbiA9PT0gJ3BhdXNlJykge1xuICAgICAgaWYgKHRoaXMuc2NyZWVuID09PSAncGxheWluZycpIHRoaXMucGF1c2UoKTtcbiAgICAgIGVsc2UgaWYgKHRoaXMuc2NyZWVuID09PSAncGF1c2VkJykgdGhpcy5yZXN1bWUoKTtcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgaWYgKGFjdGlvbiA9PT0gJ2NvbmZpcm0nKSB7XG4gICAgICBpZiAodGhpcy5zY3JlZW4gPT09ICd0aXRsZScgJiYgIXRoaXMuZWxTdGFydEJ0bi5kaXNhYmxlZCkge1xuICAgICAgICB0aGlzLmFzc2V0cy5hdWRpby5wbGF5U2Z4KCd1aScpO1xuICAgICAgICB0aGlzLnN0YXJ0UnVuKCk7XG4gICAgICAgIHJldHVybjtcbiAgICAgIH1cbiAgICAgIGlmICh0aGlzLnNjcmVlbiA9PT0gJ2dhbWVvdmVyJykge1xuICAgICAgICB0aGlzLmFzc2V0cy5hdWRpby5wbGF5U2Z4KCd1aScpO1xuICAgICAgICB0aGlzLnN0YXJ0UnVuKCk7XG4gICAgICAgIHJldHVybjtcbiAgICAgIH1cbiAgICB9XG5cbiAgICBpZiAodGhpcy5zY3JlZW4gIT09ICdwbGF5aW5nJykgcmV0dXJuO1xuXG4gICAgaWYgKGFjdGlvbiA9PT0gJ2xlZnQnKSB7XG4gICAgICB0aGlzLnByZXZMYW5lID0gdGhpcy5wbGF5ZXIubGFuZTtcbiAgICAgIGlmICh0aGlzLnBsYXllci5tb3ZlTGFuZSgtMSkpIHtcbiAgICAgICAgdGhpcy5hc3NldHMuYXVkaW8ucGxheVNmeCgnbGFuZScsIHsgaml0dGVyOiAwLjA4IH0pO1xuICAgICAgfVxuICAgIH0gZWxzZSBpZiAoYWN0aW9uID09PSAncmlnaHQnKSB7XG4gICAgICB0aGlzLnByZXZMYW5lID0gdGhpcy5wbGF5ZXIubGFuZTtcbiAgICAgIGlmICh0aGlzLnBsYXllci5tb3ZlTGFuZSgxKSkge1xuICAgICAgICB0aGlzLmFzc2V0cy5hdWRpby5wbGF5U2Z4KCdsYW5lJywgeyBqaXR0ZXI6IDAuMDggfSk7XG4gICAgICB9XG4gICAgfSBlbHNlIGlmIChhY3Rpb24gPT09ICdqdW1wJykge1xuICAgICAgaWYgKHRoaXMucGxheWVyLmp1bXAoKSkge1xuICAgICAgICB0aGlzLmFzc2V0cy5hdWRpby5wbGF5U2Z4KCdqdW1wJywgeyBqaXR0ZXI6IDAuMDYgfSk7XG4gICAgICB9XG4gICAgfSBlbHNlIGlmIChhY3Rpb24gPT09ICdzbGlkZScpIHtcbiAgICAgIGlmICh0aGlzLnBsYXllci5zbGlkZSgpKSB7XG4gICAgICAgIHRoaXMuYXNzZXRzLmF1ZGlvLnBsYXlTZngoJ3NsaWRlJywgeyBqaXR0ZXI6IDAuMDYgfSk7XG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBzdGVwU2ltdWxhdGlvbihkdDogbnVtYmVyKTogdm9pZCB7XG4gICAgdGhpcy5lbGFwc2VkICs9IGR0O1xuXG4gICAgaWYgKHRoaXMuYmFubmVyVGltZXIgPiAwKSB7XG4gICAgICB0aGlzLmJhbm5lclRpbWVyIC09IGR0O1xuICAgICAgaWYgKHRoaXMuYmFubmVyVGltZXIgPD0gMCkge1xuICAgICAgICB0aGlzLmVsU3RhdHVzQmFubmVyLmNsYXNzTGlzdC5yZW1vdmUoJ3Zpc2libGUnKTtcbiAgICAgIH1cbiAgICB9XG4gICAgaWYgKHRoaXMuc2hha2VUaW1lID4gMCkge1xuICAgICAgdGhpcy5zaGFrZVRpbWUgPSBNYXRoLm1heCgwLCB0aGlzLnNoYWtlVGltZSAtIGR0KTtcbiAgICB9XG5cbiAgICBjb25zdCBpc1BsYXlpbmcgPSB0aGlzLnNjcmVlbiA9PT0gJ3BsYXlpbmcnO1xuICAgIGNvbnN0IGlzTml0cm8gPSB0aGlzLnBsYXllci5uaXRyb1RpbWVyID4gMDtcblxuICAgIGlmIChpc1BsYXlpbmcpIHtcbiAgICAgIC8vIFByb2dyZXNzaXZlIHNwZWVkIHJhbXAgd2l0aCBkaXN0YW5jZSArIE5pdHJvIHN1cmdlXG4gICAgICBjb25zdCBiYXNlVGFyZ2V0ID0gTWF0aC5taW4oTUFYX1NQRUVELCBCQVNFX1NQRUVEICsgdGhpcy5kaXN0YW5jZSAqIDAuMDE1KTtcbiAgICAgIGNvbnN0IHRhcmdldFNwZWVkID0gYmFzZVRhcmdldCArIChpc05pdHJvID8gTklUUk9fQk9OVVNfU1BFRUQgOiAwKTtcbiAgICAgIHRoaXMuc3BlZWQgKz0gKHRhcmdldFNwZWVkIC0gdGhpcy5zcGVlZCkgKiBNYXRoLm1pbigxLCA1ICogZHQpO1xuXG4gICAgICBjb25zdCBkaXN0RGVsdGEgPSB0aGlzLnNwZWVkICogZHQ7XG4gICAgICB0aGlzLmRpc3RhbmNlICs9IGRpc3REZWx0YTtcbiAgICAgIHRoaXMuc2NvcmUgKz0gZGlzdERlbHRhICogMi4yICogdGhpcy5jb21ibztcblxuICAgICAgY29uc3Qgc3VyZmFjZVkgPSB0aGlzLm9ic3RhY2xlcy5nZXRTdXJmYWNlWSh0aGlzLnBsYXllci54LCB0aGlzLnBsYXllci55KTtcbiAgICAgIHRoaXMucGxheWVyLnVwZGF0ZShkdCwgdGhpcy5zcGVlZCwgdHJ1ZSwgdGhpcy5lbGFwc2VkLCBzdXJmYWNlWSk7XG4gICAgICB0aGlzLm9ic3RhY2xlcy51cGRhdGUoZHQsIHRoaXMuc3BlZWQsIHRoaXMuZWxhcHNlZCk7XG5cbiAgICAgIC8vIE5pdHJvIHNwZWVkIHN0cmVhayBwYXJ0aWNsZXMgYmVoaW5kIENvdXJpZXJcbiAgICAgIGlmIChpc05pdHJvICYmIE1hdGgucmFuZG9tKCkgPCAwLjY1KSB7XG4gICAgICAgIHRoaXMub2JzdGFjbGVzLnNwYXduQnVyc3QodGhpcy5wbGF5ZXIueCwgdGhpcy5wbGF5ZXIueSArIDAuODUsIDAuNSwgMHhmZmI4MjQsIDEsIDAuNSk7XG4gICAgICB9XG5cbiAgICAgIHRoaXMuY2hlY2tDb2xsaXNpb25zKCk7XG4gICAgICB0aGlzLnVwZGF0ZUh1ZCgpO1xuICAgIH0gZWxzZSB7XG4gICAgICAvLyBHZW50bGUgaWRsZSB3b3JsZCBtb3Rpb24gb24gVGl0bGUgc2NyZWVuXG4gICAgICBjb25zdCBpZGxlU3BlZWQgPSB0aGlzLnNjcmVlbiA9PT0gJ3RpdGxlJyA/IDE0IDogMDtcbiAgICAgIHRoaXMucGxheWVyLnVwZGF0ZShkdCwgaWRsZVNwZWVkLCBmYWxzZSwgdGhpcy5lbGFwc2VkLCAwKTtcbiAgICAgIGlmIChpZGxlU3BlZWQgPiAwKSB7XG4gICAgICAgIHRoaXMud29ybGQudXBkYXRlKFxuICAgICAgICAgIGR0LFxuICAgICAgICAgIGlkbGVTcGVlZCxcbiAgICAgICAgICB0aGlzLnBsYXllci54LFxuICAgICAgICAgIHRoaXMucGxheWVyLnksXG4gICAgICAgICAgZmFsc2UsXG4gICAgICAgICAgdGhpcy5wbGF5ZXIucHVyc3VpdERyb25lLnBvc2l0aW9uLFxuICAgICAgICAgIHRoaXMuZWxhcHNlZFxuICAgICAgICApO1xuICAgICAgfVxuICAgICAgdGhpcy5zeW5jSGFuZGxlU3RhdGUoKTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICB0aGlzLndvcmxkLnVwZGF0ZShcbiAgICAgIGR0LFxuICAgICAgdGhpcy5zcGVlZCxcbiAgICAgIHRoaXMucGxheWVyLngsXG4gICAgICB0aGlzLnBsYXllci55LFxuICAgICAgaXNOaXRybyxcbiAgICAgIHRoaXMucGxheWVyLnB1cnN1aXREcm9uZS5wb3NpdGlvbixcbiAgICAgIHRoaXMuZWxhcHNlZFxuICAgICk7XG5cbiAgICB0aGlzLnN5bmNIYW5kbGVTdGF0ZSgpO1xuICB9XG5cbiAgcHJpdmF0ZSBjaGVja0NvbGxpc2lvbnMoKTogdm9pZCB7XG4gICAgY29uc3QgaGIgPSB0aGlzLnBsYXllci5nZXRIaXRib3goKTtcbiAgICBjb25zdCBpc05pdHJvID0gdGhpcy5wbGF5ZXIubml0cm9UaW1lciA+IDA7XG5cbiAgICAvLyAxLiBDb2xsZWN0aWJsZXNcbiAgICBmb3IgKGNvbnN0IGMgb2YgdGhpcy5vYnN0YWNsZXMuY29sbGVjdGlibGVzKSB7XG4gICAgICBpZiAoYy5jb2xsZWN0ZWQpIGNvbnRpbnVlO1xuICAgICAgaWYgKE1hdGguYWJzKGMueikgPiAxLjM1KSBjb250aW51ZTtcbiAgICAgIGlmIChNYXRoLmFicyhjLnggLSB0aGlzLnBsYXllci54KSA+IDEuMTUpIGNvbnRpbnVlO1xuICAgICAgaWYgKGMueSA8IGhiLm1pblkgLSAwLjUgfHwgYy55ID4gaGIubWF4WSArIDAuNjUpIGNvbnRpbnVlO1xuXG4gICAgICBjLmNvbGxlY3RlZCA9IHRydWU7XG4gICAgICBpZiAoYy5raW5kID09PSAnc2hhcmQnKSB7XG4gICAgICAgIHRoaXMuc2hhcmRzKys7XG4gICAgICAgIHRoaXMuc2hhcmRTdHJlYWsrKztcbiAgICAgICAgdGhpcy5jb21ibyA9IE1hdGgubWluKDgsIDEgKyBNYXRoLmZsb29yKHRoaXMuc2hhcmRTdHJlYWsgLyA1KSk7XG4gICAgICAgIHRoaXMuc2NvcmUgKz0gMTAwICogdGhpcy5jb21ibztcbiAgICAgICAgdGhpcy5hc3NldHMuYXVkaW8ucGxheVNmeCgnc2hhcmQnLCB7IHJhdGU6IDAuOTYgKyBNYXRoLm1pbigwLjI4LCB0aGlzLmNvbWJvICogMC4wMyksIGppdHRlcjogMC4wMyB9KTtcbiAgICAgICAgdGhpcy5vYnN0YWNsZXMuc3Bhd25CdXJzdChjLngsIGMueSArIDAuMywgYy56LCAweDFlZThmZiwgOCwgMC44KTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIHRoaXMucGxheWVyLmFjdGl2YXRlTml0cm8oKTtcbiAgICAgICAgdGhpcy5zY29yZSArPSAzMDAgKiB0aGlzLmNvbWJvO1xuICAgICAgICB0aGlzLmFzc2V0cy5hdWRpby5wbGF5U2Z4KCduaXRybycpO1xuICAgICAgICB0aGlzLm9ic3RhY2xlcy5zcGF3bkJ1cnN0KGMueCwgYy55ICsgMC40LCBjLnosIDB4ZmZiODI0LCAxOCwgMS4yKTtcbiAgICAgICAgdGhpcy5zaG93QmFubmVyKCdOSVRSTyBPVkVSRFJJVkUhJywgJ25pdHJvJywgMi4wKTtcbiAgICAgICAgdGhpcy5hZGRTaGFrZSgwLjIsIDAuMTYpO1xuICAgICAgfVxuICAgIH1cblxuICAgIC8vIDIuIEhhemFyZHNcbiAgICBmb3IgKGNvbnN0IGggb2YgdGhpcy5vYnN0YWNsZXMuaGF6YXJkcykge1xuICAgICAgaWYgKGguc21hc2hlZCkgY29udGludWU7XG4gICAgICBjb25zdCBoYWxmTGVuID0gaC5sZW5ndGggKiAwLjU7XG4gICAgICBpZiAoaGIubWF4WiA8IGgueiAtIGhhbGZMZW4gfHwgaGIubWluWiA+IGgueiArIGhhbGZMZW4pIGNvbnRpbnVlO1xuXG4gICAgICBpZiAoaC5raW5kID09PSAndHJhaW5fcmFtcCcpIGNvbnRpbnVlOyAvLyBSYW1wcyBhcmUgd2Fsa2FibGUgc3VyZmFjZXMhXG5cbiAgICAgIC8vIENoZWNrIGxhdGVyYWwgb3ZlcmxhcFxuICAgICAgbGV0IGxhbmVIaXQgPSBmYWxzZTtcbiAgICAgIGZvciAoY29uc3QgbGMgb2YgaC5sYW5lc0NvdmVyZWQpIHtcbiAgICAgICAgaWYgKE1hdGguYWJzKHRoaXMucGxheWVyLnggLSBMQU5FX1hbbGNdKSA8IDEuMDgpIHtcbiAgICAgICAgICBsYW5lSGl0ID0gdHJ1ZTtcbiAgICAgICAgICBicmVhaztcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgaWYgKCFsYW5lSGl0KSBjb250aW51ZTtcblxuICAgICAgLy8gQ2hlY2sgdmVydGljYWwgY2xlYXJhbmNlXG4gICAgICBpZiAoaC5raW5kID09PSAndHJhaW5fc3RhdGljJyB8fCBoLmtpbmQgPT09ICd0cmFpbl9tb3ZpbmcnKSB7XG4gICAgICAgIGlmIChoYi5taW5ZID49IFRSQUlOX1JPT0ZfWSAtIDAuNTUpIGNvbnRpbnVlOyAvLyBSdW5uaW5nIG9uIHJvb2YhXG4gICAgICB9IGVsc2UgaWYgKGgua2luZCA9PT0gJ2JhcnJpZXJfbG93Jykge1xuICAgICAgICBpZiAoaGIubWluWSA+PSAwLjg4KSBjb250aW51ZTsgLy8gSnVtcGVkIGNsZWFubHkgb3ZlciFcbiAgICAgIH0gZWxzZSBpZiAoaC5raW5kID09PSAnYmFycmllcl9oaWdoJykge1xuICAgICAgICBpZiAoaGIubWF4WSA8PSAxLjE4IHx8IGhiLm1pblkgPj0gMi43KSBjb250aW51ZTsgLy8gU2xpZCBjbGVhbmx5IHVuZGVyIVxuICAgICAgfSBlbHNlIGlmIChoLmtpbmQgPT09ICdwYXRyb2xfbGFzZXInKSB7XG4gICAgICAgIGlmIChoLmxhc2VySGlnaCAmJiBoYi5tYXhZIDw9IDEuMTgpIGNvbnRpbnVlOyAvLyBTbGlkIHVuZGVyIGhpZ2ggbGFzZXIhXG4gICAgICAgIGlmICghaC5sYXNlckhpZ2ggJiYgaGIubWluWSA+PSAwLjkwKSBjb250aW51ZTsgLy8gSnVtcGVkIG92ZXIgbG93IGxhc2VyIVxuICAgICAgfVxuXG4gICAgICAvLyBDb2xsaXNpb24gb2NjdXJyZWQhIElmIE5pdHJvIGlzIGFjdGl2ZSwgc21hc2ggc3RyYWlnaHQgdGhyb3VnaCFcbiAgICAgIGlmIChpc05pdHJvKSB7XG4gICAgICAgIHRoaXMub2JzdGFjbGVzLnNtYXNoSGF6YXJkKGgpO1xuICAgICAgICB0aGlzLnNjb3JlICs9IDI1MCAqIHRoaXMuY29tYm87XG4gICAgICAgIHRoaXMuYXNzZXRzLmF1ZGlvLnBsYXlTZngoJ3NtYXNoJywgeyBqaXR0ZXI6IDAuMDggfSk7XG4gICAgICAgIHRoaXMuYWRkU2hha2UoMC4xOCwgMC4yMik7XG4gICAgICAgIHRoaXMuc2hvd0Jhbm5lcihgU01BU0ggKyR7MjUwICogdGhpcy5jb21ib30hYCwgJ25pdHJvJywgMC45KTtcbiAgICAgICAgY29udGludWU7XG4gICAgICB9XG5cbiAgICAgIC8vIENoZWNrIGdsYW5jaW5nIHNpZGUtc2NyYXBlIG9uIGEgdHJhaW4gKHdoZW4gc3dpdGNoaW5nIGxhbmVzIGludG8gdGhlIHNpZGUgb2YgYSB0cmFpbilcbiAgICAgIGNvbnN0IGlzVHJhaW4gPSBoLmtpbmQgPT09ICd0cmFpbl9zdGF0aWMnIHx8IGgua2luZCA9PT0gJ3RyYWluX21vdmluZyc7XG4gICAgICBjb25zdCBpc1NpZGVTY3JhcGUgPVxuICAgICAgICBpc1RyYWluICYmXG4gICAgICAgIHRoaXMucHJldkxhbmUgIT09IHRoaXMucGxheWVyLmxhbmUgJiZcbiAgICAgICAgaC56ID4gLWhhbGZMZW4gKyAxLjIgJiZcbiAgICAgICAgaC56IDwgaGFsZkxlbiAtIDAuODtcblxuICAgICAgaWYgKGlzU2lkZVNjcmFwZSkge1xuICAgICAgICAvLyBCb3VuY2UgYmFjayB0byBwcmV2aW91cyBzYWZlIGxhbmUgJiBzdHVtYmxlIVxuICAgICAgICB0aGlzLnBsYXllci5sYW5lID0gdGhpcy5wcmV2TGFuZTtcbiAgICAgICAgdGhpcy5zaGFyZFN0cmVhayA9IDA7XG4gICAgICAgIHRoaXMuY29tYm8gPSAxO1xuICAgICAgICBjb25zdCBjYXVnaHQgPSB0aGlzLnBsYXllci50cmlnZ2VyU3R1bWJsZSgpO1xuICAgICAgICBpZiAoY2F1Z2h0KSB7XG4gICAgICAgICAgdGhpcy50cmlnZ2VyR2FtZU92ZXIoJ0NBVUdIVCBCWSBQVVJTVUlUIERST05FJyk7XG4gICAgICAgICAgcmV0dXJuO1xuICAgICAgICB9XG4gICAgICAgIHRoaXMuYXNzZXRzLmF1ZGlvLnBsYXlTZngoJ3N0dW1ibGUnKTtcbiAgICAgICAgdGhpcy5hZGRTaGFrZSgwLjI0LCAwLjI4KTtcbiAgICAgICAgdGhpcy5vYnN0YWNsZXMuc3Bhd25CdXJzdCh0aGlzLnBsYXllci54LCB0aGlzLnBsYXllci55ICsgMS4wLCAwLCAweGZmNTUzMywgMTQsIDEuMCk7XG4gICAgICAgIHRoaXMuc2hvd0Jhbm5lcignUFVSU1VJVCBEUk9ORSBDTE9TSU5HIScsICdkYW5nZXInLCAyLjApO1xuICAgICAgICBpZiAobmF2aWdhdG9yLnZpYnJhdGUpIG5hdmlnYXRvci52aWJyYXRlKDI1KTtcbiAgICAgICAgY29udGludWU7XG4gICAgICB9XG5cbiAgICAgIC8vIEZhdGFsIGRpcmVjdCBjb2xsaXNpb25cbiAgICAgIGlmIChoLmtpbmQgPT09ICdwYXRyb2xfbGFzZXInKSB7XG4gICAgICAgIHRoaXMuYXNzZXRzLmF1ZGlvLnBsYXlTZngoJ2xhc2VyJyk7XG4gICAgICAgIHRoaXMudHJpZ2dlckdhbWVPdmVyKCdMQVNFUiBJTlRFUkNFUFQnKTtcbiAgICAgIH0gZWxzZSBpZiAoaXNUcmFpbikge1xuICAgICAgICB0aGlzLnRyaWdnZXJHYW1lT3ZlcignVFJBSU4gQ09MTElTSU9OJyk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICB0aGlzLnRyaWdnZXJHYW1lT3ZlcignU0VDVVJJVFkgQkFSUklFUiBJTVBBQ1QnKTtcbiAgICAgIH1cbiAgICAgIHJldHVybjtcbiAgICB9XG4gIH1cblxuICBwcml2YXRlIHVwZGF0ZUNhbWVyYShkdDogbnVtYmVyKTogdm9pZCB7XG4gICAgY29uc3QgYXNwZWN0ID0gd2luZG93LmlubmVyV2lkdGggLyBNYXRoLm1heCgxLCB3aW5kb3cuaW5uZXJIZWlnaHQpO1xuICAgIGNvbnN0IGlzUG9ydHJhaXQgPSBhc3BlY3QgPCAxLjA7XG4gICAgY29uc3QgaXNOaXRybyA9IHRoaXMucGxheWVyLm5pdHJvVGltZXIgPiAwO1xuXG4gICAgLy8gUmVzcG9uc2l2ZSBGT1Ygc28gYWxsIDMgbGFuZXMgYXJlIGNsZWFybHkgdmlzaWJsZSBpbiBib3RoIHBvcnRyYWl0ICYgbGFuZHNjYXBlXG4gICAgY29uc3QgYmFzZUZvdiA9IGlzUG9ydHJhaXQgPyBNYXRoLm1pbig3OCwgNTggLyBNYXRoLnBvdyhhc3BlY3QsIDAuMzApKSA6IDYwO1xuICAgIGNvbnN0IHRhcmdldEZvdiA9IGJhc2VGb3YgKyAoaXNOaXRybyA/IDEwIDogMCk7XG4gICAgaWYgKE1hdGguYWJzKHRoaXMuY2FtZXJhLmZvdiAtIHRhcmdldEZvdikgPiAwLjA1KSB7XG4gICAgICB0aGlzLmNhbWVyYS5mb3YgKz0gKHRhcmdldEZvdiAtIHRoaXMuY2FtZXJhLmZvdikgKiBNYXRoLm1pbigxLCA2ICogZHQpO1xuICAgICAgdGhpcy5jYW1lcmEudXBkYXRlUHJvamVjdGlvbk1hdHJpeCgpO1xuICAgIH1cblxuICAgIGlmICh0aGlzLnNjcmVlbiA9PT0gJ3RpdGxlJykge1xuICAgICAgY29uc3Qgc3dheSA9IE1hdGguc2luKHRoaXMuZWxhcHNlZCAqIDAuNjUpICogMS4xO1xuICAgICAgdGhpcy5jYW1lcmEucG9zaXRpb24uc2V0KHN3YXksIDMuMiwgaXNQb3J0cmFpdCA/IDcuNiA6IDYuMik7XG4gICAgICB0aGlzLmNhbWVyYS5sb29rQXQoMCwgMS41LCAtMTApO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIGNvbnN0IGJhc2VaID0gaXNQb3J0cmFpdCA/IDcuOCA6IDYuNTtcbiAgICBjb25zdCB0YXJnZXRYID0gdGhpcy5wbGF5ZXIueCAqIDAuNTY7XG4gICAgY29uc3QgdGFyZ2V0WSA9IHRoaXMucGxheWVyLnkgKyAoaXNQb3J0cmFpdCA/IDQuMSA6IDMuNTUpO1xuXG4gICAgdGhpcy5jYW1lcmEucG9zaXRpb24ueCArPSAodGFyZ2V0WCAtIHRoaXMuY2FtZXJhLnBvc2l0aW9uLngpICogTWF0aC5taW4oMSwgMTAgKiBkdCk7XG4gICAgdGhpcy5jYW1lcmEucG9zaXRpb24ueSArPSAodGFyZ2V0WSAtIHRoaXMuY2FtZXJhLnBvc2l0aW9uLnkpICogTWF0aC5taW4oMSwgOCAqIGR0KTtcbiAgICB0aGlzLmNhbWVyYS5wb3NpdGlvbi56ICs9IChiYXNlWiAtIHRoaXMuY2FtZXJhLnBvc2l0aW9uLnopICogTWF0aC5taW4oMSwgNiAqIGR0KTtcblxuICAgIGxldCBzeCA9IDA7XG4gICAgbGV0IHN5ID0gMDtcbiAgICBpZiAodGhpcy5zaGFrZVRpbWUgPiAwKSB7XG4gICAgICBjb25zdCBkZWNheSA9IE1hdGgubWluKDEsIHRoaXMuc2hha2VUaW1lICogMy41KTtcbiAgICAgIHN4ID0gKE1hdGgucmFuZG9tKCkgLSAwLjUpICogdGhpcy5zaGFrZU1hZyAqIGRlY2F5O1xuICAgICAgc3kgPSAoTWF0aC5yYW5kb20oKSAtIDAuNSkgKiB0aGlzLnNoYWtlTWFnICogZGVjYXk7XG4gICAgfVxuXG4gICAgdGhpcy5jYW1lcmEubG9va0F0KHRoaXMucGxheWVyLnggKiAwLjMgKyBzeCwgdGhpcy5wbGF5ZXIueSArIDEuMzUgKyBzeSwgLTE1KTtcbiAgfVxuXG4gIHByaXZhdGUgdXBkYXRlSHVkKCk6IHZvaWQge1xuICAgIHRoaXMuZWxIdWRTY29yZS50ZXh0Q29udGVudCA9IFN0cmluZyhNYXRoLmZsb29yKHRoaXMuc2NvcmUpKTtcbiAgICB0aGlzLmVsSHVkRGlzdC50ZXh0Q29udGVudCA9IGAke01hdGguZmxvb3IodGhpcy5kaXN0YW5jZSl9bWA7XG4gICAgdGhpcy5lbEh1ZFNoYXJkcy50ZXh0Q29udGVudCA9IFN0cmluZyh0aGlzLnNoYXJkcyk7XG4gICAgdGhpcy5lbEh1ZENvbWJvLnRleHRDb250ZW50ID0gYHgke3RoaXMuY29tYm99YDtcblxuICAgIGlmICh0aGlzLnBsYXllci5uaXRyb1RpbWVyID4gMCkge1xuICAgICAgdGhpcy5lbE5pdHJvV3JhcC5jbGFzc0xpc3QuYWRkKCdhY3RpdmUnKTtcbiAgICAgIGNvbnN0IHBjdCA9IE1hdGgubWF4KDAsIE1hdGgubWluKDEwMCwgKHRoaXMucGxheWVyLm5pdHJvVGltZXIgLyBOSVRST19EVVJBVElPTikgKiAxMDApKTtcbiAgICAgIHRoaXMuZWxOaXRyb0ZpbGwuc3R5bGUud2lkdGggPSBgJHtwY3QudG9GaXhlZCgxKX0lYDtcbiAgICB9IGVsc2Uge1xuICAgICAgdGhpcy5lbE5pdHJvV3JhcC5jbGFzc0xpc3QucmVtb3ZlKCdhY3RpdmUnKTtcbiAgICAgIHRoaXMuZWxOaXRyb0ZpbGwuc3R5bGUud2lkdGggPSAnMCUnO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgbG9vcCA9ICh0aW1lTXM6IG51bWJlcik6IHZvaWQgPT4ge1xuICAgIGlmICh0aGlzLmRpc3Bvc2VkKSByZXR1cm47XG4gICAgdGhpcy5yYWZJZCA9IHJlcXVlc3RBbmltYXRpb25GcmFtZSh0aGlzLmxvb3ApO1xuXG4gICAgdGhpcy50aW1lci51cGRhdGUodGltZU1zKTtcbiAgICBjb25zdCByYXdEdCA9IE1hdGgubWluKHRoaXMudGltZXIuZ2V0RGVsdGEoKSwgMC4wNSk7XG5cbiAgICB0aGlzLmlucHV0LnBvbGxHYW1lcGFkKCk7XG5cbiAgICBjb25zdCBGSVhFRF9EVCA9IDEgLyA2MDtcbiAgICB0aGlzLnNpbUFjY3VtdWxhdG9yICs9IHJhd0R0O1xuICAgIHdoaWxlICh0aGlzLnNpbUFjY3VtdWxhdG9yID49IEZJWEVEX0RUKSB7XG4gICAgICB0aGlzLnN0ZXBTaW11bGF0aW9uKEZJWEVEX0RUKTtcbiAgICAgIHRoaXMuc2ltQWNjdW11bGF0b3IgLT0gRklYRURfRFQ7XG4gICAgfVxuXG4gICAgdGhpcy51cGRhdGVDYW1lcmEocmF3RHQpO1xuICAgIHRoaXMuY29tcG9zZXIucmVuZGVyKCk7XG4gIH07XG5cbiAgcHJpdmF0ZSBoYW5kbGVSZXNpemUgPSAoKTogdm9pZCA9PiB7XG4gICAgY29uc3QgdyA9IE1hdGgubWF4KDEsIHdpbmRvdy5pbm5lcldpZHRoKTtcbiAgICBjb25zdCBoID0gTWF0aC5tYXgoMSwgd2luZG93LmlubmVySGVpZ2h0KTtcbiAgICB0aGlzLmNhbWVyYS5hc3BlY3QgPSB3IC8gaDtcbiAgICB0aGlzLmNhbWVyYS51cGRhdGVQcm9qZWN0aW9uTWF0cml4KCk7XG4gICAgdGhpcy5yZW5kZXJlci5zZXRTaXplKHcsIGgsIGZhbHNlKTtcbiAgICB0aGlzLmNvbXBvc2VyLnNldFNpemUodywgaCk7XG4gICAgdGhpcy5ibG9vbVBhc3Muc2V0U2l6ZShNYXRoLm1heCgxLCBNYXRoLmZsb29yKHcgKiAwLjUpKSwgTWF0aC5tYXgoMSwgTWF0aC5mbG9vcihoICogMC41KSkpO1xuICB9O1xuXG4gIHByaXZhdGUgaGFuZGxlQ29udGV4dExvc3QgPSAoZTogRXZlbnQpOiB2b2lkID0+IHtcbiAgICBlLnByZXZlbnREZWZhdWx0KCk7XG4gICAgaWYgKHRoaXMuc2NyZWVuID09PSAncGxheWluZycpIHRoaXMucGF1c2UoKTtcbiAgfTtcblxuICBwcml2YXRlIGhhbmRsZVZpc2liaWxpdHlDaGFuZ2UgPSAoKTogdm9pZCA9PiB7XG4gICAgaWYgKGRvY3VtZW50LmhpZGRlbiAmJiB0aGlzLnNjcmVlbiA9PT0gJ3BsYXlpbmcnKSB7XG4gICAgICB0aGlzLnBhdXNlKCk7XG4gICAgfVxuICB9O1xuXG4gIHByaXZhdGUgYnVpbGRTbmFwc2hvdCgpOiBHYW1lU3RhdGVTbmFwc2hvdCB7XG4gICAgcmV0dXJuIHtcbiAgICAgIHNjcmVlbjogdGhpcy5zY3JlZW4sXG4gICAgICBzY29yZTogTWF0aC5mbG9vcih0aGlzLnNjb3JlKSxcbiAgICAgIGhpZ2hTY29yZTogdGhpcy5oaWdoU2NvcmUsXG4gICAgICBkaXN0YW5jZTogTWF0aC5mbG9vcih0aGlzLmRpc3RhbmNlKSxcbiAgICAgIHNoYXJkczogdGhpcy5zaGFyZHMsXG4gICAgICBjb21ibzogdGhpcy5jb21ibyxcbiAgICAgIHNwZWVkOiBNYXRoLnJvdW5kKHRoaXMuc3BlZWQgKiAxMCkgLyAxMCxcbiAgICAgIGxpdmVzOiB0aGlzLnNjcmVlbiA9PT0gJ2dhbWVvdmVyJyA/IDAgOiB0aGlzLnBsYXllci5zdHVtYmxlVGltZXIgPiAwID8gMSA6IDIsXG4gICAgICBjYXVzZTogdGhpcy5jYXVzZSxcbiAgICAgIHBsYXllcjoge1xuICAgICAgICBsYW5lOiB0aGlzLnBsYXllci5sYW5lLFxuICAgICAgICB4OiBNYXRoLnJvdW5kKHRoaXMucGxheWVyLnggKiAxMDApIC8gMTAwLFxuICAgICAgICB5OiBNYXRoLnJvdW5kKHRoaXMucGxheWVyLnkgKiAxMDApIC8gMTAwLFxuICAgICAgICB6OiAwLFxuICAgICAgICBqdW1waW5nOiAhdGhpcy5wbGF5ZXIuaXNHcm91bmRlZCxcbiAgICAgICAgc2xpZGluZzogdGhpcy5wbGF5ZXIuc2xpZGVUaW1lciA+IDAsXG4gICAgICAgIG5pdHJvVGltZTogTWF0aC5yb3VuZCh0aGlzLnBsYXllci5uaXRyb1RpbWVyICogMTAwKSAvIDEwMCxcbiAgICAgICAgc3R1bWJsZVRpbWVyOiBNYXRoLnJvdW5kKHRoaXMucGxheWVyLnN0dW1ibGVUaW1lciAqIDEwMCkgLyAxMDAsXG4gICAgICB9LFxuICAgIH07XG4gIH1cblxuICBwcml2YXRlIHN5bmNIYW5kbGVTdGF0ZSgpOiB2b2lkIHtcbiAgICBpZiAod2luZG93LmdhbWUpIHtcbiAgICAgIHdpbmRvdy5nYW1lLnN0YXRlID0gdGhpcy5idWlsZFNuYXBzaG90KCk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSByZWdpc3RlcldpbmRvd0hhbmRsZSgpOiB2b2lkIHtcbiAgICBjb25zdCBoYW5kbGU6IEdhbWVIYW5kbGUgPSB7XG4gICAgICBzdGF0ZTogdGhpcy5idWlsZFNuYXBzaG90KCksXG4gICAgICBzaW06IChzZWNvbmRzOiBudW1iZXIpID0+IHtcbiAgICAgICAgY29uc3Qgc3RlcHMgPSBNYXRoLm1heCgxLCBNYXRoLnJvdW5kKHNlY29uZHMgKiA2MCkpO1xuICAgICAgICBmb3IgKGxldCBpID0gMDsgaSA8IHN0ZXBzOyBpKyspIHtcbiAgICAgICAgICB0aGlzLnN0ZXBTaW11bGF0aW9uKDEgLyA2MCk7XG4gICAgICAgIH1cbiAgICAgICAgdGhpcy51cGRhdGVDYW1lcmEoMSAvIDYwKTtcbiAgICAgICAgdGhpcy5jb21wb3Nlci5yZW5kZXIoKTtcbiAgICAgIH0sXG4gICAgICBwYXVzZTogKCkgPT4gdGhpcy5wYXVzZSgpLFxuICAgICAgcmVzdW1lOiAoKSA9PiB0aGlzLnJlc3VtZSgpLFxuICAgICAgc3RhcnQ6ICgpID0+IHRoaXMuc3RhcnRSdW4oKSxcbiAgICAgIHJlc3RhcnQ6ICgpID0+IHRoaXMuc3RhcnRSdW4oKSxcbiAgICAgIG1vdmVMYW5lOiAoZGVsdGE6IC0xIHwgMSkgPT4ge1xuICAgICAgICBpZiAodGhpcy5zY3JlZW4gPT09ICdwbGF5aW5nJykge1xuICAgICAgICAgIHRoaXMucHJldkxhbmUgPSB0aGlzLnBsYXllci5sYW5lO1xuICAgICAgICAgIHRoaXMucGxheWVyLm1vdmVMYW5lKGRlbHRhKTtcbiAgICAgICAgfVxuICAgICAgfSxcbiAgICAgIGp1bXA6ICgpID0+IHtcbiAgICAgICAgaWYgKHRoaXMuc2NyZWVuID09PSAncGxheWluZycpIHRoaXMucGxheWVyLmp1bXAoKTtcbiAgICAgIH0sXG4gICAgICBzbGlkZTogKCkgPT4ge1xuICAgICAgICBpZiAodGhpcy5zY3JlZW4gPT09ICdwbGF5aW5nJykgdGhpcy5wbGF5ZXIuc2xpZGUoKTtcbiAgICAgIH0sXG4gICAgICBhY3RpdmF0ZU5pdHJvOiAoKSA9PiB7XG4gICAgICAgIGlmICh0aGlzLnNjcmVlbiA9PT0gJ3BsYXlpbmcnKSB7XG4gICAgICAgICAgdGhpcy5wbGF5ZXIuYWN0aXZhdGVOaXRybygpO1xuICAgICAgICAgIHRoaXMuc2hvd0Jhbm5lcignTklUUk8gT1ZFUkRSSVZFIScsICduaXRybycsIDIuMCk7XG4gICAgICAgIH1cbiAgICAgIH0sXG4gICAgfTtcbiAgICB3aW5kb3cuZ2FtZSA9IGhhbmRsZTtcbiAgfVxuXG4gIHB1YmxpYyBkaXNwb3NlKCk6IHZvaWQge1xuICAgIHRoaXMuZGlzcG9zZWQgPSB0cnVlO1xuICAgIGNhbmNlbEFuaW1hdGlvbkZyYW1lKHRoaXMucmFmSWQpO1xuICAgIHdpbmRvdy5yZW1vdmVFdmVudExpc3RlbmVyKCdyZXNpemUnLCB0aGlzLmhhbmRsZVJlc2l6ZSk7XG4gICAgdGhpcy5jYW52YXMucmVtb3ZlRXZlbnRMaXN0ZW5lcignd2ViZ2xjb250ZXh0bG9zdCcsIHRoaXMuaGFuZGxlQ29udGV4dExvc3QpO1xuICAgIGRvY3VtZW50LnJlbW92ZUV2ZW50TGlzdGVuZXIoJ3Zpc2liaWxpdHljaGFuZ2UnLCB0aGlzLmhhbmRsZVZpc2liaWxpdHlDaGFuZ2UpO1xuICAgIHRoaXMuaW5wdXQuZGlzcG9zZSgpO1xuICAgIHRoaXMud29ybGQuZGlzcG9zZSgpO1xuICAgIHRoaXMuYXNzZXRzLmF1ZGlvLmRpc3Bvc2UoKTtcbiAgICB0aGlzLnJlbmRlcmVyLmRpc3Bvc2UoKTtcbiAgfVxufVxuIiwgImV4cG9ydCB0eXBlIEdhbWVTY3JlZW4gPSAndGl0bGUnIHwgJ3BsYXlpbmcnIHwgJ3BhdXNlZCcgfCAnZ2FtZW92ZXInO1xuXG5leHBvcnQgY29uc3QgTEFORV9YID0gWy0yLjksIDAsIDIuOV0gYXMgY29uc3Q7XG5leHBvcnQgY29uc3QgTEFORV9XSURUSCA9IDIuOTtcbmV4cG9ydCBjb25zdCBUUkFDS19TRUdNRU5UX0xFTiA9IDI0O1xuZXhwb3J0IGNvbnN0IE5VTV9UUkFDS19TRUdNRU5UUyA9IDk7XG5leHBvcnQgY29uc3QgQkFTRV9TUEVFRCA9IDI0O1xuZXhwb3J0IGNvbnN0IE1BWF9TUEVFRCA9IDQ2O1xuZXhwb3J0IGNvbnN0IE5JVFJPX0JPTlVTX1NQRUVEID0gMTg7XG5leHBvcnQgY29uc3QgTklUUk9fRFVSQVRJT04gPSA1LjU7XG5leHBvcnQgY29uc3QgVFJBSU5fUk9PRl9ZID0gMy4wNDtcblxuZXhwb3J0IGludGVyZmFjZSBQbGF5ZXJTdGF0ZVNuYXBzaG90IHtcbiAgbGFuZTogbnVtYmVyO1xuICB4OiBudW1iZXI7XG4gIHk6IG51bWJlcjtcbiAgejogbnVtYmVyO1xuICBqdW1waW5nOiBib29sZWFuO1xuICBzbGlkaW5nOiBib29sZWFuO1xuICBuaXRyb1RpbWU6IG51bWJlcjtcbiAgc3R1bWJsZVRpbWVyOiBudW1iZXI7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgR2FtZVN0YXRlU25hcHNob3Qge1xuICBzY3JlZW46IEdhbWVTY3JlZW47XG4gIHNjb3JlOiBudW1iZXI7XG4gIGhpZ2hTY29yZTogbnVtYmVyO1xuICBkaXN0YW5jZTogbnVtYmVyO1xuICBzaGFyZHM6IG51bWJlcjtcbiAgY29tYm86IG51bWJlcjtcbiAgc3BlZWQ6IG51bWJlcjtcbiAgbGl2ZXM6IG51bWJlcjtcbiAgY2F1c2U6IHN0cmluZztcbiAgcGxheWVyOiBQbGF5ZXJTdGF0ZVNuYXBzaG90O1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIEdhbWVIYW5kbGUge1xuICBzdGF0ZTogR2FtZVN0YXRlU25hcHNob3Q7XG4gIHNpbShzZWNvbmRzOiBudW1iZXIpOiB2b2lkO1xuICBwYXVzZSgpOiB2b2lkO1xuICByZXN1bWUoKTogdm9pZDtcbiAgc3RhcnQoKTogdm9pZDtcbiAgcmVzdGFydCgpOiB2b2lkO1xuICBtb3ZlTGFuZShkZWx0YTogLTEgfCAxKTogdm9pZDtcbiAganVtcCgpOiB2b2lkO1xuICBzbGlkZSgpOiB2b2lkO1xuICBhY3RpdmF0ZU5pdHJvKCk6IHZvaWQ7XG59XG5cbmRlY2xhcmUgZ2xvYmFsIHtcbiAgaW50ZXJmYWNlIFdpbmRvdyB7XG4gICAgZ2FtZT86IEdhbWVIYW5kbGU7XG4gIH1cbn1cbiIsICJpbXBvcnQgKiBhcyBUSFJFRSBmcm9tICd0aHJlZSc7XG5pbXBvcnQgeyBMQU5FX1gsIE5VTV9UUkFDS19TRUdNRU5UUywgVFJBQ0tfU0VHTUVOVF9MRU4gfSBmcm9tICcuL3R5cGVzJztcblxuZnVuY3Rpb24gbWFrZU5lb25TaWduVGV4dHVyZShsYWJlbDogc3RyaW5nLCBzdWI6IHN0cmluZywgcHJpbWFyeUhleDogc3RyaW5nLCBhY2NlbnRIZXg6IHN0cmluZyk6IFRIUkVFLkNhbnZhc1RleHR1cmUge1xuICBjb25zdCBjYW52YXMgPSBkb2N1bWVudC5jcmVhdGVFbGVtZW50KCdjYW52YXMnKTtcbiAgY2FudmFzLndpZHRoID0gNTEyO1xuICBjYW52YXMuaGVpZ2h0ID0gMTkyO1xuICBjb25zdCBjdHggPSBjYW52YXMuZ2V0Q29udGV4dCgnMmQnKSE7XG5cbiAgY3R4LmZpbGxTdHlsZSA9ICcjMDcwYjE4JztcbiAgY3R4LmZpbGxSZWN0KDAsIDAsIGNhbnZhcy53aWR0aCwgY2FudmFzLmhlaWdodCk7XG5cbiAgLy8gQm9yZGVyIGdsb3dcbiAgY3R4LnN0cm9rZVN0eWxlID0gcHJpbWFyeUhleDtcbiAgY3R4LmxpbmVXaWR0aCA9IDg7XG4gIGN0eC5zdHJva2VSZWN0KDEwLCAxMCwgY2FudmFzLndpZHRoIC0gMjAsIGNhbnZhcy5oZWlnaHQgLSAyMCk7XG5cbiAgLy8gQ29ybmVyIGFjY2VudHNcbiAgY3R4LmZpbGxTdHlsZSA9IGFjY2VudEhleDtcbiAgY3R4LmZpbGxSZWN0KDIyLCAyMiwgMTgsIDgpO1xuICBjdHguZmlsbFJlY3QoY2FudmFzLndpZHRoIC0gNDAsIGNhbnZhcy5oZWlnaHQgLSAzMCwgMTgsIDgpO1xuXG4gIC8vIE1haW4gdGV4dFxuICBjdHgudGV4dEFsaWduID0gJ2NlbnRlcic7XG4gIGN0eC50ZXh0QmFzZWxpbmUgPSAnbWlkZGxlJztcbiAgY3R4LmZvbnQgPSAnYm9sZCA1OHB4IHNhbnMtc2VyaWYnO1xuICBjdHguZmlsbFN0eWxlID0gcHJpbWFyeUhleDtcbiAgY3R4LmZpbGxUZXh0KGxhYmVsLCBjYW52YXMud2lkdGggLyAyLCA4Mik7XG5cbiAgLy8gU3VidGV4dFxuICBjdHguZm9udCA9ICdib2xkIDI2cHggc2Fucy1zZXJpZic7XG4gIGN0eC5maWxsU3R5bGUgPSBhY2NlbnRIZXg7XG4gIGN0eC5maWxsVGV4dChzdWIsIGNhbnZhcy53aWR0aCAvIDIsIDE0MCk7XG5cbiAgY29uc3QgdGV4ID0gbmV3IFRIUkVFLkNhbnZhc1RleHR1cmUoY2FudmFzKTtcbiAgdGV4LmNvbG9yU3BhY2UgPSBUSFJFRS5TUkdCQ29sb3JTcGFjZTtcbiAgdGV4LmFuaXNvdHJvcHkgPSAyO1xuICByZXR1cm4gdGV4O1xufVxuXG5mdW5jdGlvbiBjcmVhdGVDeWJlckVudlRleHR1cmUocmVuZGVyZXI6IFRIUkVFLldlYkdMUmVuZGVyZXIpOiBUSFJFRS5UZXh0dXJlIHtcbiAgY29uc3QgZW52U2NlbmUgPSBuZXcgVEhSRUUuU2NlbmUoKTtcbiAgY29uc3QgZ2VvID0gbmV3IFRIUkVFLlNwaGVyZUdlb21ldHJ5KDIwLCAyNCwgMTYpO1xuICBjb25zdCBtYXQgPSBuZXcgVEhSRUUuU2hhZGVyTWF0ZXJpYWwoe1xuICAgIHNpZGU6IFRIUkVFLkJhY2tTaWRlLFxuICAgIHZlcnRleFNoYWRlcjogYFxuICAgICAgdmFyeWluZyB2ZWMzIHZEaXI7XG4gICAgICB2b2lkIG1haW4oKSB7XG4gICAgICAgIHZEaXIgPSBub3JtYWxpemUocG9zaXRpb24pO1xuICAgICAgICBnbF9Qb3NpdGlvbiA9IHByb2plY3Rpb25NYXRyaXggKiBtb2RlbFZpZXdNYXRyaXggKiB2ZWM0KHBvc2l0aW9uLCAxLjApO1xuICAgICAgfVxuICAgIGAsXG4gICAgZnJhZ21lbnRTaGFkZXI6IGBcbiAgICAgIHZhcnlpbmcgdmVjMyB2RGlyO1xuICAgICAgdm9pZCBtYWluKCkge1xuICAgICAgICBmbG9hdCB5ID0gdkRpci55O1xuICAgICAgICB2ZWMzIGNvbCA9IG1peCh2ZWMzKDAuMDYsIDAuMDQsIDAuMTQpLCB2ZWMzKDAuMDUsIDAuMjQsIDAuNDIpLCBzbW9vdGhzdGVwKC0wLjIsIDAuNywgeSkpO1xuICAgICAgICBmbG9hdCBjeWFuQmFuZCA9IGV4cCgtcG93KCh2RGlyLnggLSAwLjU1KSAqIDMuMCwgMi4wKSkgKiAwLjc7XG4gICAgICAgIGZsb2F0IG1hZ0JhbmQgPSBleHAoLXBvdygodkRpci54ICsgMC41NSkgKiAzLjAsIDIuMCkpICogMC42O1xuICAgICAgICBjb2wgKz0gdmVjMygwLjA4LCAwLjg1LCAxLjApICogY3lhbkJhbmQgKyB2ZWMzKDEuMCwgMC4xNCwgMC41OCkgKiBtYWdCYW5kO1xuICAgICAgICBnbF9GcmFnQ29sb3IgPSB2ZWM0KGNvbCwgMS4wKTtcbiAgICAgIH1cbiAgICBgLFxuICB9KTtcbiAgZW52U2NlbmUuYWRkKG5ldyBUSFJFRS5NZXNoKGdlbywgbWF0KSk7XG5cbiAgY29uc3QgcG1yZW0gPSBuZXcgVEhSRUUuUE1SRU1HZW5lcmF0b3IocmVuZGVyZXIpO1xuICBjb25zdCBydCA9IHBtcmVtLmZyb21TY2VuZShlbnZTY2VuZSwgMC4wNCk7XG4gIGdlby5kaXNwb3NlKCk7XG4gIG1hdC5kaXNwb3NlKCk7XG4gIHBtcmVtLmRpc3Bvc2UoKTtcbiAgcmV0dXJuIHJ0LnRleHR1cmU7XG59XG5cbmV4cG9ydCBjbGFzcyBDeWJlcnB1bmtXb3JsZCB7XG4gIHB1YmxpYyByZWFkb25seSBncm91cCA9IG5ldyBUSFJFRS5Hcm91cCgpO1xuICBwdWJsaWMgcmVhZG9ubHkgc2VnbWVudHM6IFRIUkVFLkdyb3VwW10gPSBbXTtcbiAgcHVibGljIHJlYWRvbmx5IHNreURvbWU6IFRIUkVFLk1lc2g7XG4gIHB1YmxpYyByZWFkb25seSBwbGF5ZXJMaWdodDogVEhSRUUuUG9pbnRMaWdodDtcbiAgcHVibGljIHJlYWRvbmx5IGRyb25lTGlnaHQ6IFRIUkVFLlBvaW50TGlnaHQ7XG4gIHB1YmxpYyByZWFkb25seSBkaXJMaWdodDogVEhSRUUuRGlyZWN0aW9uYWxMaWdodDtcblxuICBwcml2YXRlIHJlYWRvbmx5IHRvdGFsTGVuZ3RoID0gTlVNX1RSQUNLX1NFR01FTlRTICogVFJBQ0tfU0VHTUVOVF9MRU47XG4gIHByaXZhdGUgcmVhZG9ubHkgdGV4dHVyZXNUb0Rpc3Bvc2U6IFRIUkVFLlRleHR1cmVbXSA9IFtdO1xuXG4gIGNvbnN0cnVjdG9yKFxuICAgIHNjZW5lOiBUSFJFRS5TY2VuZSxcbiAgICByZW5kZXJlcjogVEhSRUUuV2ViR0xSZW5kZXJlcixcbiAgICB0cmFja0FsYmVkbzogVEhSRUUuVGV4dHVyZSxcbiAgICB0dW5uZWxXYWxsQWxiZWRvOiBUSFJFRS5UZXh0dXJlXG4gICkge1xuICAgIC8vIEhvcml6b24tbWF0Y2hlZCBhdG1vc3BoZXJpYyBmb2dcbiAgICBzY2VuZS5mb2cgPSBuZXcgVEhSRUUuRm9nRXhwMigweDA3MGQxZSwgMC4wMDg1KTtcbiAgICBzY2VuZS5iYWNrZ3JvdW5kID0gbmV3IFRIUkVFLkNvbG9yKDB4MDcwZDFlKTtcblxuICAgIC8vIFBNUkVNIG1ldGFsbGljIHJlZmxlY3Rpb25zXG4gICAgY29uc3QgZW52VGV4ID0gY3JlYXRlQ3liZXJFbnZUZXh0dXJlKHJlbmRlcmVyKTtcbiAgICBzY2VuZS5lbnZpcm9ubWVudCA9IGVudlRleDtcbiAgICBzY2VuZS5lbnZpcm9ubWVudEludGVuc2l0eSA9IDAuNjU7XG4gICAgdGhpcy50ZXh0dXJlc1RvRGlzcG9zZS5wdXNoKGVudlRleCk7XG5cbiAgICAvLyBBdG1vc3BoZXJpYyBncmFkaWVudCBza3kgZG9tZSB2aXNpYmxlIGF0IGZhciBob3Jpem9uXG4gICAgY29uc3Qgc2t5R2VvID0gbmV3IFRIUkVFLlNwaGVyZUdlb21ldHJ5KDI2MCwgMjQsIDE2KTtcbiAgICBjb25zdCBza3lNYXQgPSBuZXcgVEhSRUUuU2hhZGVyTWF0ZXJpYWwoe1xuICAgICAgc2lkZTogVEhSRUUuQmFja1NpZGUsXG4gICAgICBkZXB0aFdyaXRlOiBmYWxzZSxcbiAgICAgIHVuaWZvcm1zOiB7XG4gICAgICAgIHVaZW5pdGg6IHsgdmFsdWU6IG5ldyBUSFJFRS5Db2xvcignIzA5MTMyZScpIH0sXG4gICAgICAgIHVIb3Jpem9uOiB7IHZhbHVlOiBuZXcgVEhSRUUuQ29sb3IoJyMxZDE4NDInKSB9LFxuICAgICAgICB1R3JvdW5kOiB7IHZhbHVlOiBuZXcgVEhSRUUuQ29sb3IoJyMwNjA5MTQnKSB9LFxuICAgICAgfSxcbiAgICAgIHZlcnRleFNoYWRlcjogYFxuICAgICAgICB2YXJ5aW5nIHZlYzMgdldvcmxkRGlyO1xuICAgICAgICB2b2lkIG1haW4oKSB7XG4gICAgICAgICAgdmVjNCB3cCA9IG1vZGVsTWF0cml4ICogdmVjNChwb3NpdGlvbiwgMS4wKTtcbiAgICAgICAgICB2V29ybGREaXIgPSBub3JtYWxpemUobWF0Myhtb2RlbE1hdHJpeCkgKiBwb3NpdGlvbik7XG4gICAgICAgICAgZ2xfUG9zaXRpb24gPSBwcm9qZWN0aW9uTWF0cml4ICogdmlld01hdHJpeCAqIHdwO1xuICAgICAgICB9XG4gICAgICBgLFxuICAgICAgZnJhZ21lbnRTaGFkZXI6IGBcbiAgICAgICAgdW5pZm9ybSB2ZWMzIHVaZW5pdGg7XG4gICAgICAgIHVuaWZvcm0gdmVjMyB1SG9yaXpvbjtcbiAgICAgICAgdW5pZm9ybSB2ZWMzIHVHcm91bmQ7XG4gICAgICAgIHZhcnlpbmcgdmVjMyB2V29ybGREaXI7XG4gICAgICAgIHZvaWQgbWFpbigpIHtcbiAgICAgICAgICBmbG9hdCBoID0gY2xhbXAodldvcmxkRGlyLnksIC0xLjAsIDEuMCk7XG4gICAgICAgICAgdmVjMyBjb2wgPSBoID49IDAuMFxuICAgICAgICAgICAgPyBtaXgodUhvcml6b24sIHVaZW5pdGgsIHBvdyhtYXgoaCwgMWUtNCksIDAuNTUpKVxuICAgICAgICAgICAgOiBtaXgodUhvcml6b24sIHVHcm91bmQsIHBvdyhtYXgoLWgsIDFlLTQpLCAwLjQ1KSk7XG4gICAgICAgICAgZ2xfRnJhZ0NvbG9yID0gdmVjNChjb2wsIDEuMCk7XG4gICAgICAgICAgI2luY2x1ZGUgPHRvbmVtYXBwaW5nX2ZyYWdtZW50PlxuICAgICAgICAgICNpbmNsdWRlIDxjb2xvcnNwYWNlX2ZyYWdtZW50PlxuICAgICAgICB9XG4gICAgICBgLFxuICAgIH0pO1xuICAgIHRoaXMuc2t5RG9tZSA9IG5ldyBUSFJFRS5NZXNoKHNreUdlbywgc2t5TWF0KTtcbiAgICBzY2VuZS5hZGQodGhpcy5za3lEb21lKTtcblxuICAgIC8vIEJhbGFuY2VkIDMtcG9pbnQgbGlnaHRpbmcgKGNvbnN0YW50IGxpZ2h0IGNvdW50IGZvciB6ZXJvIG1pZC1ydW4gc2hhZGVyIHJlY29tcGlsZXMpXG4gICAgY29uc3QgaGVtaSA9IG5ldyBUSFJFRS5IZW1pc3BoZXJlTGlnaHQoMHg3YmUwZmYsIDB4MmIxMjQ4LCAxLjM1KTtcbiAgICBzY2VuZS5hZGQoaGVtaSk7XG5cbiAgICB0aGlzLmRpckxpZ2h0ID0gbmV3IFRIUkVFLkRpcmVjdGlvbmFsTGlnaHQoMHhkOGY0ZmYsIDIuMik7XG4gICAgdGhpcy5kaXJMaWdodC5wb3NpdGlvbi5zZXQoMTAsIDIyLCAxMik7XG4gICAgdGhpcy5kaXJMaWdodC5jYXN0U2hhZG93ID0gdHJ1ZTtcbiAgICB0aGlzLmRpckxpZ2h0LnNoYWRvdy5tYXBTaXplLnNldCgxMDI0LCAxMDI0KTtcbiAgICB0aGlzLmRpckxpZ2h0LnNoYWRvdy5jYW1lcmEubmVhciA9IDI7XG4gICAgdGhpcy5kaXJMaWdodC5zaGFkb3cuY2FtZXJhLmZhciA9IDY1O1xuICAgIHRoaXMuZGlyTGlnaHQuc2hhZG93LmNhbWVyYS5sZWZ0ID0gLTE2O1xuICAgIHRoaXMuZGlyTGlnaHQuc2hhZG93LmNhbWVyYS5yaWdodCA9IDE2O1xuICAgIHRoaXMuZGlyTGlnaHQuc2hhZG93LmNhbWVyYS50b3AgPSAyNDtcbiAgICB0aGlzLmRpckxpZ2h0LnNoYWRvdy5jYW1lcmEuYm90dG9tID0gLTE2O1xuICAgIHRoaXMuZGlyTGlnaHQuc2hhZG93LmJpYXMgPSAtMC4wMDA1O1xuICAgIHNjZW5lLmFkZCh0aGlzLmRpckxpZ2h0KTtcbiAgICBzY2VuZS5hZGQodGhpcy5kaXJMaWdodC50YXJnZXQpO1xuXG4gICAgLy8gT3Bwb3NpdGUtc2lkZSBtYWdlbnRhIHJpbSBsaWdodFxuICAgIGNvbnN0IHJpbUxpZ2h0ID0gbmV3IFRIUkVFLkRpcmVjdGlvbmFsTGlnaHQoMHhmZjNjYTYsIDAuOTUpO1xuICAgIHJpbUxpZ2h0LnBvc2l0aW9uLnNldCgtMTQsIDEwLCAtMTgpO1xuICAgIHNjZW5lLmFkZChyaW1MaWdodCk7XG5cbiAgICAvLyBUd28gcG9vbGVkIFBvaW50TGlnaHRzIChhbHdheXMgdmlzaWJsZT10cnVlOyBpbnRlbnNpdHkgbW9kdWxhdGVkKVxuICAgIHRoaXMucGxheWVyTGlnaHQgPSBuZXcgVEhSRUUuUG9pbnRMaWdodCgweDFlZThmZiwgMTAsIDE2LCAxLjgpO1xuICAgIHRoaXMucGxheWVyTGlnaHQucG9zaXRpb24uc2V0KDAsIDIuNCwgMC41KTtcbiAgICBzY2VuZS5hZGQodGhpcy5wbGF5ZXJMaWdodCk7XG5cbiAgICB0aGlzLmRyb25lTGlnaHQgPSBuZXcgVEhSRUUuUG9pbnRMaWdodCgweGZmMWUzOCwgMTQsIDE0LCAxLjgpO1xuICAgIHRoaXMuZHJvbmVMaWdodC5wb3NpdGlvbi5zZXQoMCwgMS44LCA0LjUpO1xuICAgIHNjZW5lLmFkZCh0aGlzLmRyb25lTGlnaHQpO1xuXG4gICAgLy8gU2hhcmVkIG1hdGVyaWFscyBmb3IgdHVubmVsIHNlZ21lbnRzXG4gICAgY29uc3QgZmxvb3JNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgICAgbWFwOiB0cmFja0FsYmVkbyxcbiAgICAgIHJvdWdobmVzczogMC40MixcbiAgICAgIG1ldGFsbmVzczogMC41NSxcbiAgICB9KTtcbiAgICBjb25zdCB3YWxsTWF0ID0gbmV3IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsKHtcbiAgICAgIG1hcDogdHVubmVsV2FsbEFsYmVkbyxcbiAgICAgIHJvdWdobmVzczogMC41NSxcbiAgICAgIG1ldGFsbmVzczogMC42LFxuICAgIH0pO1xuICAgIGNvbnN0IGdpcmRlck1hdCA9IG5ldyBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbCh7XG4gICAgICBjb2xvcjogMHgxNjFjMmUsXG4gICAgICByb3VnaG5lc3M6IDAuNDUsXG4gICAgICBtZXRhbG5lc3M6IDAuNzIsXG4gICAgfSk7XG4gICAgY29uc3QgcmFpbE1hdCA9IG5ldyBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbCh7XG4gICAgICBjb2xvcjogMHg3Njg4YTgsXG4gICAgICByb3VnaG5lc3M6IDAuMjgsXG4gICAgICBtZXRhbG5lc3M6IDAuODgsXG4gICAgfSk7XG4gICAgY29uc3QgY3lhbkdsb3dNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgICAgY29sb3I6IDB4MTBlOGZmLFxuICAgICAgZW1pc3NpdmU6IDB4MDhkOGZmLFxuICAgICAgZW1pc3NpdmVJbnRlbnNpdHk6IDEuMTUsXG4gICAgICByb3VnaG5lc3M6IDAuMjUsXG4gICAgfSk7XG4gICAgY29uc3QgbWFnR2xvd01hdCA9IG5ldyBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbCh7XG4gICAgICBjb2xvcjogMHhmZjI4OTAsXG4gICAgICBlbWlzc2l2ZTogMHhmZjFlODQsXG4gICAgICBlbWlzc2l2ZUludGVuc2l0eTogMS4xNSxcbiAgICAgIHJvdWdobmVzczogMC4yNSxcbiAgICB9KTtcbiAgICBjb25zdCBhbWJlckdsb3dNYXQgPSBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgICAgY29sb3I6IDB4ZmZiNDIwLFxuICAgICAgZW1pc3NpdmU6IDB4ZmZhMDEwLFxuICAgICAgZW1pc3NpdmVJbnRlbnNpdHk6IDEuMixcbiAgICAgIHJvdWdobmVzczogMC4yNSxcbiAgICB9KTtcblxuICAgIC8vIE9yaWdpbmFsIG5lb24gdHJhbnNpdCBzaWduc1xuICAgIGNvbnN0IHNpZ25TcGVjczogQXJyYXk8W3N0cmluZywgc3RyaW5nLCBzdHJpbmcsIHN0cmluZ10+ID0gW1xuICAgICAgWydTRUNUT1IgMDknLCAnTUFHLVJBSUwgRVhQUkVTUycsICcjMjRmMGZmJywgJyNmZjNjYTYnXSxcbiAgICAgIFsnSFlQRVItTElORScsICdISUdIIFZPTFRBR0UgVFJBQ0snLCAnI2ZmM2NhNicsICcjZmZkMjRjJ10sXG4gICAgICBbJ05FTy1HUklEJywgJ1RSQU5TSVQgQVVUSE9SSVRZJywgJyMzOGY4YjgnLCAnIzI0ZjBmZiddLFxuICAgICAgWydDQVVUSU9OJywgJ0FVVE9NQVRFRCBQQVRST0wnLCAnI2ZmYjgxZScsICcjZmYzYzY2J10sXG4gICAgXTtcbiAgICBjb25zdCBzaWduTWF0cyA9IHNpZ25TcGVjcy5tYXAoKFt0LCBzLCBjMSwgYzJdKSA9PiB7XG4gICAgICBjb25zdCB0ZXggPSBtYWtlTmVvblNpZ25UZXh0dXJlKHQsIHMsIGMxLCBjMik7XG4gICAgICB0aGlzLnRleHR1cmVzVG9EaXNwb3NlLnB1c2godGV4KTtcbiAgICAgIHJldHVybiBuZXcgVEhSRUUuTWVzaFN0YW5kYXJkTWF0ZXJpYWwoe1xuICAgICAgICBtYXA6IHRleCxcbiAgICAgICAgZW1pc3NpdmVNYXA6IHRleCxcbiAgICAgICAgZW1pc3NpdmU6IG5ldyBUSFJFRS5Db2xvcigweGZmZmZmZiksXG4gICAgICAgIGVtaXNzaXZlSW50ZW5zaXR5OiAxLjM1LFxuICAgICAgICByb3VnaG5lc3M6IDAuMjUsXG4gICAgICAgIG1ldGFsbmVzczogMC4xNSxcbiAgICAgIH0pO1xuICAgIH0pO1xuXG4gICAgLy8gU2hhcmVkIGdlb21ldHJpZXNcbiAgICBjb25zdCBmbG9vckdlbyA9IG5ldyBUSFJFRS5QbGFuZUdlb21ldHJ5KDExLjYsIFRSQUNLX1NFR01FTlRfTEVOKTtcbiAgICBmbG9vckdlby5yb3RhdGVYKC1NYXRoLlBJIC8gMik7XG5cbiAgICBjb25zdCB3YWxsR2VvID0gbmV3IFRIUkVFLlBsYW5lR2VvbWV0cnkoVFJBQ0tfU0VHTUVOVF9MRU4sIDguMik7XG4gICAgY29uc3QgY2VpbGluZ0dlbyA9IG5ldyBUSFJFRS5QbGFuZUdlb21ldHJ5KDEyLjIsIFRSQUNLX1NFR01FTlRfTEVOKTtcbiAgICBjZWlsaW5nR2VvLnJvdGF0ZVgoTWF0aC5QSSAvIDIpO1xuXG4gICAgY29uc3QgcmFpbEdlbyA9IG5ldyBUSFJFRS5Cb3hHZW9tZXRyeSgwLjExLCAwLjA4LCBUUkFDS19TRUdNRU5UX0xFTik7XG4gICAgY29uc3QgbGFuZVN0cmlwR2VvID0gbmV3IFRIUkVFLkJveEdlb21ldHJ5KDAuMDgsIDAuMDMsIFRSQUNLX1NFR01FTlRfTEVOKTtcbiAgICBjb25zdCBwaWxsYXJHZW8gPSBuZXcgVEhSRUUuQm94R2VvbWV0cnkoMC42NSwgOC4yLCAwLjg1KTtcbiAgICBjb25zdCBjcm9zc0JlYW1HZW8gPSBuZXcgVEhSRUUuQm94R2VvbWV0cnkoMTIuNCwgMC42NSwgMC45KTtcbiAgICBjb25zdCBjZWlsaW5nTGlnaHRHZW8gPSBuZXcgVEhSRUUuQm94R2VvbWV0cnkoMy44LCAwLjEyLCAwLjM2KTtcbiAgICBjb25zdCBzaWRlU2lnbkdlbyA9IG5ldyBUSFJFRS5QbGFuZUdlb21ldHJ5KDQuMiwgMS41NSk7XG4gICAgY29uc3QgZ2FudHJ5U2lnbkdlbyA9IG5ldyBUSFJFRS5QbGFuZUdlb21ldHJ5KDMuOCwgMS4zNSk7XG5cbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IE5VTV9UUkFDS19TRUdNRU5UUzsgaSsrKSB7XG4gICAgICBjb25zdCBzZWcgPSBuZXcgVEhSRUUuR3JvdXAoKTtcbiAgICAgIHNlZy5wb3NpdGlvbi56ID0gVFJBQ0tfU0VHTUVOVF9MRU4gKiAwLjUgLSBpICogVFJBQ0tfU0VHTUVOVF9MRU47XG5cbiAgICAgIC8vIFRyYWNrIGJlZCBmbG9vclxuICAgICAgY29uc3QgZmxvb3IgPSBuZXcgVEhSRUUuTWVzaChmbG9vckdlbywgZmxvb3JNYXQpO1xuICAgICAgZmxvb3IucmVjZWl2ZVNoYWRvdyA9IHRydWU7XG4gICAgICBzZWcuYWRkKGZsb29yKTtcblxuICAgICAgLy8gVHdpbiBzdGVlbCBtYWduZXRpYyByYWlscyBwZXIgbGFuZVxuICAgICAgZm9yIChjb25zdCBseCBvZiBMQU5FX1gpIHtcbiAgICAgICAgY29uc3QgckwgPSBuZXcgVEhSRUUuTWVzaChyYWlsR2VvLCByYWlsTWF0KTtcbiAgICAgICAgckwucG9zaXRpb24uc2V0KGx4IC0gMC43MiwgMC4wNCwgMCk7XG4gICAgICAgIHNlZy5hZGQockwpO1xuICAgICAgICBjb25zdCByUiA9IG5ldyBUSFJFRS5NZXNoKHJhaWxHZW8sIHJhaWxNYXQpO1xuICAgICAgICByUi5wb3NpdGlvbi5zZXQobHggKyAwLjcyLCAwLjA0LCAwKTtcbiAgICAgICAgc2VnLmFkZChyUik7XG4gICAgICB9XG5cbiAgICAgIC8vIEdsb3dpbmcgbGFuZSBkaXZpZGVyIHN0cmlwcyAoYmV0d2VlbiBsYW5lcyArIG91dGVyIGVkZ2VzKVxuICAgICAgZm9yIChjb25zdCBzeCBvZiBbLTQuNDUsIC0xLjQ1LCAxLjQ1LCA0LjQ1XSkge1xuICAgICAgICBjb25zdCBpc0VkZ2UgPSBNYXRoLmFicyhzeCkgPiAzO1xuICAgICAgICBjb25zdCBzdHJpcCA9IG5ldyBUSFJFRS5NZXNoKGxhbmVTdHJpcEdlbywgaXNFZGdlID8gbWFnR2xvd01hdCA6IGN5YW5HbG93TWF0KTtcbiAgICAgICAgc3RyaXAucG9zaXRpb24uc2V0KHN4LCAwLjAyLCAwKTtcbiAgICAgICAgc2VnLmFkZChzdHJpcCk7XG4gICAgICB9XG5cbiAgICAgIC8vIFR1bm5lbCBzaWRlIHdhbGxzXG4gICAgICBjb25zdCBsZWZ0V2FsbCA9IG5ldyBUSFJFRS5NZXNoKHdhbGxHZW8sIHdhbGxNYXQpO1xuICAgICAgbGVmdFdhbGwucG9zaXRpb24uc2V0KC01LjgsIDQuMSwgMCk7XG4gICAgICBsZWZ0V2FsbC5yb3RhdGlvbi55ID0gTWF0aC5QSSAvIDI7XG4gICAgICBzZWcuYWRkKGxlZnRXYWxsKTtcblxuICAgICAgY29uc3QgcmlnaHRXYWxsID0gbmV3IFRIUkVFLk1lc2god2FsbEdlbywgd2FsbE1hdCk7XG4gICAgICByaWdodFdhbGwucG9zaXRpb24uc2V0KDUuOCwgNC4xLCAwKTtcbiAgICAgIHJpZ2h0V2FsbC5yb3RhdGlvbi55ID0gLU1hdGguUEkgLyAyO1xuICAgICAgc2VnLmFkZChyaWdodFdhbGwpO1xuXG4gICAgICAvLyBEYXJrIG1ldGFsbGljIHR1bm5lbCBjZWlsaW5nXG4gICAgICBjb25zdCBjZWlsaW5nID0gbmV3IFRIUkVFLk1lc2goY2VpbGluZ0dlbywgZ2lyZGVyTWF0KTtcbiAgICAgIGNlaWxpbmcucG9zaXRpb24uc2V0KDAsIDguMSwgMCk7XG4gICAgICBzZWcuYWRkKGNlaWxpbmcpO1xuXG4gICAgICAvLyBUd28gc3RydWN0dXJhbCBvdmVyaGVhZCBnYW50cmllcyBwZXIgMjRtIHNlZ21lbnRcbiAgICAgIGZvciAoY29uc3QgZ3ogb2YgWy02LCA2XSkge1xuICAgICAgICBjb25zdCBwTCA9IG5ldyBUSFJFRS5NZXNoKHBpbGxhckdlbywgZ2lyZGVyTWF0KTtcbiAgICAgICAgcEwucG9zaXRpb24uc2V0KC01LjQ1LCA0LjEsIGd6KTtcbiAgICAgICAgc2VnLmFkZChwTCk7XG5cbiAgICAgICAgY29uc3QgcFIgPSBuZXcgVEhSRUUuTWVzaChwaWxsYXJHZW8sIGdpcmRlck1hdCk7XG4gICAgICAgIHBSLnBvc2l0aW9uLnNldCg1LjQ1LCA0LjEsIGd6KTtcbiAgICAgICAgc2VnLmFkZChwUik7XG5cbiAgICAgICAgY29uc3QgYmVhbSA9IG5ldyBUSFJFRS5NZXNoKGNyb3NzQmVhbUdlbywgZ2lyZGVyTWF0KTtcbiAgICAgICAgYmVhbS5wb3NpdGlvbi5zZXQoMCwgNy42NSwgZ3opO1xuICAgICAgICBzZWcuYWRkKGJlYW0pO1xuXG4gICAgICAgIC8vIEdsb3dpbmcgbmVvbiBjZWlsaW5nIGxpZ2h0IGJhciB1bmRlciBlYWNoIGdhbnRyeVxuICAgICAgICBjb25zdCBsaWdodE1hdCA9IChpICsgKGd6ID4gMCA/IDEgOiAwKSkgJSAyID09PSAwID8gY3lhbkdsb3dNYXQgOiBtYWdHbG93TWF0O1xuICAgICAgICBjb25zdCBjTGlnaHQgPSBuZXcgVEhSRUUuTWVzaChjZWlsaW5nTGlnaHRHZW8sIGxpZ2h0TWF0KTtcbiAgICAgICAgY0xpZ2h0LnBvc2l0aW9uLnNldCgwLCA3LjI4LCBneik7XG4gICAgICAgIHNlZy5hZGQoY0xpZ2h0KTtcblxuICAgICAgICAvLyBTaWRlIHZlcnRpY2FsIG5lb24gc3RyaXBzIG9uIHBpbGxhcnNcbiAgICAgICAgY29uc3QgdlN0cmlwTWF0ID0gZ3ogPiAwID8gY3lhbkdsb3dNYXQgOiBhbWJlckdsb3dNYXQ7XG4gICAgICAgIGZvciAoY29uc3Qgc2lkZSBvZiBbLTEsIDFdKSB7XG4gICAgICAgICAgY29uc3QgdnMgPSBuZXcgVEhSRUUuTWVzaChuZXcgVEhSRUUuQm94R2VvbWV0cnkoMC4wOCwgNC40LCAwLjEpLCB2U3RyaXBNYXQpO1xuICAgICAgICAgIHZzLnBvc2l0aW9uLnNldChzaWRlICogNS4wOCwgMy42LCBneik7XG4gICAgICAgICAgc2VnLmFkZCh2cyk7XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgLy8gR2xvd2luZyBjeWJlcnB1bmsgc2lnbnMgbW91bnRlZCBvbiB3YWxscyAmIG92ZXJoZWFkIGdhbnRyeVxuICAgICAgY29uc3QgbGVmdFNpZ24gPSBuZXcgVEhSRUUuTWVzaChzaWRlU2lnbkdlbywgc2lnbk1hdHNbaSAlIHNpZ25NYXRzLmxlbmd0aF0pO1xuICAgICAgbGVmdFNpZ24ucG9zaXRpb24uc2V0KC01LjY4LCA0LjQsIDApO1xuICAgICAgbGVmdFNpZ24ucm90YXRpb24ueSA9IE1hdGguUEkgLyAyO1xuICAgICAgc2VnLmFkZChsZWZ0U2lnbik7XG5cbiAgICAgIGNvbnN0IHJpZ2h0U2lnbiA9IG5ldyBUSFJFRS5NZXNoKHNpZGVTaWduR2VvLCBzaWduTWF0c1soaSArIDIpICUgc2lnbk1hdHMubGVuZ3RoXSk7XG4gICAgICByaWdodFNpZ24ucG9zaXRpb24uc2V0KDUuNjgsIDQuNCwgMCk7XG4gICAgICByaWdodFNpZ24ucm90YXRpb24ueSA9IC1NYXRoLlBJIC8gMjtcbiAgICAgIHNlZy5hZGQocmlnaHRTaWduKTtcblxuICAgICAgaWYgKGkgJSAyID09PSAwKSB7XG4gICAgICAgIGNvbnN0IG92ZXJoZWFkU2lnbiA9IG5ldyBUSFJFRS5NZXNoKGdhbnRyeVNpZ25HZW8sIHNpZ25NYXRzWyhpICsgMSkgJSBzaWduTWF0cy5sZW5ndGhdKTtcbiAgICAgICAgb3ZlcmhlYWRTaWduLnBvc2l0aW9uLnNldCgwLCA2LjQ1LCAtNS41Mik7XG4gICAgICAgIHNlZy5hZGQob3ZlcmhlYWRTaWduKTtcbiAgICAgIH1cblxuICAgICAgdGhpcy5zZWdtZW50cy5wdXNoKHNlZyk7XG4gICAgICB0aGlzLmdyb3VwLmFkZChzZWcpO1xuICAgIH1cblxuICAgIHNjZW5lLmFkZCh0aGlzLmdyb3VwKTtcbiAgfVxuXG4gIHB1YmxpYyB1cGRhdGUoZHQ6IG51bWJlciwgc3BlZWQ6IG51bWJlciwgcGxheWVyWDogbnVtYmVyLCBwbGF5ZXJZOiBudW1iZXIsIG5pdHJvQWN0aXZlOiBib29sZWFuLCBkcm9uZVBvczogVEhSRUUuVmVjdG9yMywgdGltZTogbnVtYmVyKTogdm9pZCB7XG4gICAgY29uc3QgbW92ZVogPSBzcGVlZCAqIGR0O1xuICAgIGZvciAoY29uc3Qgc2VnIG9mIHRoaXMuc2VnbWVudHMpIHtcbiAgICAgIHNlZy5wb3NpdGlvbi56ICs9IG1vdmVaO1xuICAgICAgaWYgKHNlZy5wb3NpdGlvbi56ID4gVFJBQ0tfU0VHTUVOVF9MRU4gKiAxLjE1KSB7XG4gICAgICAgIHNlZy5wb3NpdGlvbi56IC09IHRoaXMudG90YWxMZW5ndGg7XG4gICAgICB9XG4gICAgfVxuXG4gICAgLy8gS2VlcCBzaGFkb3cgZnJ1c3R1bSBjZW50ZXJlZCBuZWFyIHBsYXllclxuICAgIHRoaXMuZGlyTGlnaHQucG9zaXRpb24uc2V0KHBsYXllclggKyAxMCwgMjIsIDEyKTtcbiAgICB0aGlzLmRpckxpZ2h0LnRhcmdldC5wb3NpdGlvbi5zZXQocGxheWVyWCwgMCwgLTgpO1xuXG4gICAgLy8gTW9kdWxhdGUgcGxheWVyIGFjY2VudCBsaWdodCAoY3lhbiBub3JtYWxseSwgYmxhemluZyBnb2xkLW1hZ2VudGEgaW4gTml0cm8pXG4gICAgdGhpcy5wbGF5ZXJMaWdodC5wb3NpdGlvbi5zZXQocGxheWVyWCwgcGxheWVyWSArIDEuOCwgMC42KTtcbiAgICBpZiAobml0cm9BY3RpdmUpIHtcbiAgICAgIHRoaXMucGxheWVyTGlnaHQuY29sb3Iuc2V0SGV4KDB4ZmZiODI0KTtcbiAgICAgIHRoaXMucGxheWVyTGlnaHQuaW50ZW5zaXR5ID0gMjAgKyBNYXRoLnNpbih0aW1lICogMjQpICogNDtcbiAgICB9IGVsc2Uge1xuICAgICAgdGhpcy5wbGF5ZXJMaWdodC5jb2xvci5zZXRIZXgoMHgxOGU4ZmYpO1xuICAgICAgdGhpcy5wbGF5ZXJMaWdodC5pbnRlbnNpdHkgPSAxMDtcbiAgICB9XG5cbiAgICAvLyBQdXJzdWl0IGRyb25lIHB1bHNpbmcgY3JpbXNvbiBsaWdodFxuICAgIHRoaXMuZHJvbmVMaWdodC5wb3NpdGlvbi5zZXQoZHJvbmVQb3MueCwgZHJvbmVQb3MueSArIDAuNiwgZHJvbmVQb3Mueik7XG4gICAgdGhpcy5kcm9uZUxpZ2h0LmludGVuc2l0eSA9IDEyICsgTWF0aC5zaW4odGltZSAqIDE0KSAqIDU7XG4gIH1cblxuICBwdWJsaWMgZGlzcG9zZSgpOiB2b2lkIHtcbiAgICBmb3IgKGNvbnN0IHRleCBvZiB0aGlzLnRleHR1cmVzVG9EaXNwb3NlKSB0ZXguZGlzcG9zZSgpO1xuICB9XG59XG4iLCAiaW1wb3J0ICogYXMgVEhSRUUgZnJvbSAndGhyZWUnO1xuaW1wb3J0IHsgTEFORV9YLCBOSVRST19EVVJBVElPTiB9IGZyb20gJy4vdHlwZXMnO1xuXG5leHBvcnQgaW50ZXJmYWNlIENvdXJpZXJQYXJ0cyB7XG4gIHJvb3Q6IFRIUkVFLk9iamVjdDNEO1xuICBoaXBzOiBUSFJFRS5PYmplY3QzRCB8IG51bGw7XG4gIHRvcnNvOiBUSFJFRS5PYmplY3QzRCB8IG51bGw7XG4gIGhlYWQ6IFRIUkVFLk9iamVjdDNEIHwgbnVsbDtcbiAgYXJtTDogVEhSRUUuT2JqZWN0M0QgfCBudWxsO1xuICBhcm1SOiBUSFJFRS5PYmplY3QzRCB8IG51bGw7XG4gIGxlZ0w6IFRIUkVFLk9iamVjdDNEIHwgbnVsbDtcbiAgbGVnUjogVEhSRUUuT2JqZWN0M0QgfCBudWxsO1xufVxuXG5leHBvcnQgY2xhc3MgUGxheWVyQ29udHJvbGxlciB7XG4gIHB1YmxpYyByZWFkb25seSBncm91cCA9IG5ldyBUSFJFRS5Hcm91cCgpO1xuICBwdWJsaWMgcmVhZG9ubHkgY291cmllck1vZGVsOiBUSFJFRS5Hcm91cDtcbiAgcHVibGljIHJlYWRvbmx5IHB1cnN1aXREcm9uZTogVEhSRUUuR3JvdXA7XG4gIHB1YmxpYyByZWFkb25seSBjb250YWN0U2hhZG93OiBUSFJFRS5NZXNoO1xuICBwdWJsaWMgcmVhZG9ubHkgbml0cm9BdXJhOiBUSFJFRS5NZXNoO1xuXG4gIHByaXZhdGUgcmVhZG9ubHkgcGFydHM6IENvdXJpZXJQYXJ0cztcblxuICBwdWJsaWMgbGFuZSA9IDE7IC8vIDAgPSBsZWZ0LCAxID0gY2VudGVyLCAyID0gcmlnaHRcbiAgcHVibGljIHggPSAwO1xuICBwdWJsaWMgeSA9IDA7XG4gIHB1YmxpYyB2eSA9IDA7XG4gIHB1YmxpYyBncm91bmRZID0gMDtcbiAgcHVibGljIGlzR3JvdW5kZWQgPSB0cnVlO1xuICBwdWJsaWMgc2xpZGVUaW1lciA9IDA7XG4gIHB1YmxpYyBuaXRyb1RpbWVyID0gMDtcbiAgcHVibGljIHN0dW1ibGVUaW1lciA9IDA7XG4gIHB1YmxpYyBpbnZpbmNpYmxlVGltZXIgPSAwO1xuXG4gIHByaXZhdGUgcnVuUGhhc2UgPSAwO1xuICBwcml2YXRlIHRpbHRaID0gMDtcbiAgcHJpdmF0ZSBkcm9uZVggPSAwO1xuICBwcml2YXRlIGRyb25lWSA9IDEuNjtcbiAgcHJpdmF0ZSBkcm9uZVogPSA1LjQ7XG5cbiAgLy8gUGh5c2ljcyB0dW5pbmdcbiAgcHJpdmF0ZSByZWFkb25seSBHUkFWSVRZID0gLTM2O1xuICBwcml2YXRlIHJlYWRvbmx5IEpVTVBfVkVMID0gMTMuODtcbiAgcHJpdmF0ZSByZWFkb25seSBTTElERV9EVVJBVElPTiA9IDAuNjI7XG4gIHByaXZhdGUgcmVhZG9ubHkgTEFORV9MRVJQX1NQRUVEID0gMTc7XG5cbiAgY29uc3RydWN0b3Ioc2NlbmU6IFRIUkVFLlNjZW5lLCBjb3VyaWVyVGVtcGxhdGU6IFRIUkVFLkdyb3VwLCBwdXJzdWl0RHJvbmVUZW1wbGF0ZTogVEhSRUUuR3JvdXApIHtcbiAgICB0aGlzLmNvdXJpZXJNb2RlbCA9IGNvdXJpZXJUZW1wbGF0ZS5jbG9uZSh0cnVlKTtcbiAgICB0aGlzLmdyb3VwLmFkZCh0aGlzLmNvdXJpZXJNb2RlbCk7XG5cbiAgICB0aGlzLnBhcnRzID0ge1xuICAgICAgcm9vdDogdGhpcy5jb3VyaWVyTW9kZWwsXG4gICAgICBoaXBzOiB0aGlzLmNvdXJpZXJNb2RlbC5nZXRPYmplY3RCeU5hbWUoJ0hpcHMnKSA/PyBudWxsLFxuICAgICAgdG9yc286IHRoaXMuY291cmllck1vZGVsLmdldE9iamVjdEJ5TmFtZSgnVG9yc28nKSA/PyBudWxsLFxuICAgICAgaGVhZDogdGhpcy5jb3VyaWVyTW9kZWwuZ2V0T2JqZWN0QnlOYW1lKCdIZWFkJykgPz8gbnVsbCxcbiAgICAgIGFybUw6IHRoaXMuY291cmllck1vZGVsLmdldE9iamVjdEJ5TmFtZSgnQXJtTCcpID8/IG51bGwsXG4gICAgICBhcm1SOiB0aGlzLmNvdXJpZXJNb2RlbC5nZXRPYmplY3RCeU5hbWUoJ0FybVInKSA/PyBudWxsLFxuICAgICAgbGVnTDogdGhpcy5jb3VyaWVyTW9kZWwuZ2V0T2JqZWN0QnlOYW1lKCdMZWdMJykgPz8gbnVsbCxcbiAgICAgIGxlZ1I6IHRoaXMuY291cmllck1vZGVsLmdldE9iamVjdEJ5TmFtZSgnTGVnUicpID8/IG51bGwsXG4gICAgfTtcblxuICAgIC8vIEdyb3VuZGVkIGNvbnRhY3Qgc2hhZG93IGRlY2FsIGJlbmVhdGggQ291cmllclxuICAgIGNvbnN0IHNoYWRvd0dlbyA9IG5ldyBUSFJFRS5QbGFuZUdlb21ldHJ5KDEuNCwgMS40KTtcbiAgICBzaGFkb3dHZW8ucm90YXRlWCgtTWF0aC5QSSAvIDIpO1xuICAgIGNvbnN0IHNoYWRvd01hdCA9IG5ldyBUSFJFRS5TaGFkZXJNYXRlcmlhbCh7XG4gICAgICB0cmFuc3BhcmVudDogdHJ1ZSxcbiAgICAgIGRlcHRoV3JpdGU6IGZhbHNlLFxuICAgICAgcG9seWdvbk9mZnNldDogdHJ1ZSxcbiAgICAgIHBvbHlnb25PZmZzZXRGYWN0b3I6IC0xLFxuICAgICAgdW5pZm9ybXM6IHsgdU9wYWNpdHk6IHsgdmFsdWU6IDAuNTUgfSB9LFxuICAgICAgdmVydGV4U2hhZGVyOiBgXG4gICAgICAgIHZhcnlpbmcgdmVjMiB2VXY7XG4gICAgICAgIHZvaWQgbWFpbigpIHtcbiAgICAgICAgICB2VXYgPSB1djtcbiAgICAgICAgICBnbF9Qb3NpdGlvbiA9IHByb2plY3Rpb25NYXRyaXggKiBtb2RlbFZpZXdNYXRyaXggKiB2ZWM0KHBvc2l0aW9uLCAxLjApO1xuICAgICAgICB9XG4gICAgICBgLFxuICAgICAgZnJhZ21lbnRTaGFkZXI6IGBcbiAgICAgICAgdW5pZm9ybSBmbG9hdCB1T3BhY2l0eTtcbiAgICAgICAgdmFyeWluZyB2ZWMyIHZVdjtcbiAgICAgICAgdm9pZCBtYWluKCkge1xuICAgICAgICAgIGZsb2F0IGQgPSBsZW5ndGgodlV2IC0gMC41KSAqIDIuMDtcbiAgICAgICAgICBmbG9hdCBhbHBoYSA9ICgxLjAgLSBzbW9vdGhzdGVwKDAuMTUsIDEuMCwgZCkpICogdU9wYWNpdHk7XG4gICAgICAgICAgZ2xfRnJhZ0NvbG9yID0gdmVjNCgwLjAyLCAwLjAzLCAwLjA4LCBhbHBoYSk7XG4gICAgICAgIH1cbiAgICAgIGAsXG4gICAgfSk7XG4gICAgdGhpcy5jb250YWN0U2hhZG93ID0gbmV3IFRIUkVFLk1lc2goc2hhZG93R2VvLCBzaGFkb3dNYXQpO1xuICAgIHRoaXMuY29udGFjdFNoYWRvdy5wb3NpdGlvbi55ID0gMC4wMztcbiAgICBzY2VuZS5hZGQodGhpcy5jb250YWN0U2hhZG93KTtcblxuICAgIC8vIE5pdHJvIE92ZXJkcml2ZSBzbGVlayBlbmVyZ3kgcmluZyBoYWxvIGFyb3VuZCBDb3VyaWVyXG4gICAgY29uc3QgYXVyYUdlbyA9IG5ldyBUSFJFRS5Ub3J1c0dlb21ldHJ5KDAuNjgsIDAuMDUsIDEwLCAyOCk7XG4gICAgYXVyYUdlby5yb3RhdGVYKE1hdGguUEkgLyAyKTtcbiAgICBjb25zdCBhdXJhTWF0ID0gbmV3IFRIUkVFLk1lc2hCYXNpY01hdGVyaWFsKHtcbiAgICAgIGNvbG9yOiAweGZmYjgyNCxcbiAgICAgIHRyYW5zcGFyZW50OiB0cnVlLFxuICAgICAgb3BhY2l0eTogMC4wLFxuICAgICAgYmxlbmRpbmc6IFRIUkVFLkFkZGl0aXZlQmxlbmRpbmcsXG4gICAgICBkZXB0aFdyaXRlOiBmYWxzZSxcbiAgICB9KTtcbiAgICB0aGlzLm5pdHJvQXVyYSA9IG5ldyBUSFJFRS5NZXNoKGF1cmFHZW8sIGF1cmFNYXQpO1xuICAgIHRoaXMubml0cm9BdXJhLnBvc2l0aW9uLnkgPSAwLjIyO1xuICAgIHRoaXMuZ3JvdXAuYWRkKHRoaXMubml0cm9BdXJhKTtcblxuICAgIC8vIFB1cnN1aXQgRHJvbmUgaG92ZXJpbmcgYmVoaW5kIHRoZSBDb3VyaWVyXG4gICAgdGhpcy5wdXJzdWl0RHJvbmUgPSBwdXJzdWl0RHJvbmVUZW1wbGF0ZS5jbG9uZSh0cnVlKTtcbiAgICB0aGlzLnB1cnN1aXREcm9uZS5wb3NpdGlvbi5zZXQoMCwgdGhpcy5kcm9uZVksIHRoaXMuZHJvbmVaKTtcbiAgICBzY2VuZS5hZGQodGhpcy5wdXJzdWl0RHJvbmUpO1xuXG4gICAgc2NlbmUuYWRkKHRoaXMuZ3JvdXApO1xuICB9XG5cbiAgcHVibGljIHJlc2V0KCk6IHZvaWQge1xuICAgIHRoaXMubGFuZSA9IDE7XG4gICAgdGhpcy54ID0gTEFORV9YWzFdO1xuICAgIHRoaXMueSA9IDA7XG4gICAgdGhpcy52eSA9IDA7XG4gICAgdGhpcy5ncm91bmRZID0gMDtcbiAgICB0aGlzLmlzR3JvdW5kZWQgPSB0cnVlO1xuICAgIHRoaXMuc2xpZGVUaW1lciA9IDA7XG4gICAgdGhpcy5uaXRyb1RpbWVyID0gMDtcbiAgICB0aGlzLnN0dW1ibGVUaW1lciA9IDA7XG4gICAgdGhpcy5pbnZpbmNpYmxlVGltZXIgPSAwO1xuICAgIHRoaXMucnVuUGhhc2UgPSAwO1xuICAgIHRoaXMudGlsdFogPSAwO1xuICAgIHRoaXMuZHJvbmVYID0gMDtcbiAgICB0aGlzLmRyb25lWSA9IDEuNjU7XG4gICAgdGhpcy5kcm9uZVogPSA1LjQ7XG5cbiAgICB0aGlzLmdyb3VwLnBvc2l0aW9uLnNldCh0aGlzLngsIHRoaXMueSwgMCk7XG4gICAgdGhpcy5ncm91cC5yb3RhdGlvbi5zZXQoMCwgMCwgMCk7XG4gICAgdGhpcy5wdXJzdWl0RHJvbmUucG9zaXRpb24uc2V0KHRoaXMuZHJvbmVYLCB0aGlzLmRyb25lWSwgdGhpcy5kcm9uZVopO1xuICB9XG5cbiAgcHVibGljIG1vdmVMYW5lKGRlbHRhOiAtMSB8IDEpOiBib29sZWFuIHtcbiAgICBjb25zdCBuZXh0ID0gTWF0aC5tYXgoMCwgTWF0aC5taW4oMiwgdGhpcy5sYW5lICsgZGVsdGEpKTtcbiAgICBpZiAobmV4dCA9PT0gdGhpcy5sYW5lKSByZXR1cm4gZmFsc2U7XG4gICAgdGhpcy5sYW5lID0gbmV4dDtcbiAgICByZXR1cm4gdHJ1ZTtcbiAgfVxuXG4gIHB1YmxpYyBqdW1wKCk6IGJvb2xlYW4ge1xuICAgIGlmICh0aGlzLmlzR3JvdW5kZWQgfHwgdGhpcy55IDw9IHRoaXMuZ3JvdW5kWSArIDAuMTQpIHtcbiAgICAgIHRoaXMudnkgPSB0aGlzLkpVTVBfVkVMO1xuICAgICAgdGhpcy5pc0dyb3VuZGVkID0gZmFsc2U7XG4gICAgICB0aGlzLnNsaWRlVGltZXIgPSAwO1xuICAgICAgcmV0dXJuIHRydWU7XG4gICAgfVxuICAgIHJldHVybiBmYWxzZTtcbiAgfVxuXG4gIHB1YmxpYyBzbGlkZSgpOiBib29sZWFuIHtcbiAgICBpZiAoIXRoaXMuaXNHcm91bmRlZCkge1xuICAgICAgLy8gRmFzdC1mYWxsIHNsYW0gaW50byBzbGlkZSFcbiAgICAgIHRoaXMudnkgPSBNYXRoLm1pbih0aGlzLnZ5LCAtMjQpO1xuICAgICAgdGhpcy5zbGlkZVRpbWVyID0gdGhpcy5TTElERV9EVVJBVElPTjtcbiAgICAgIHJldHVybiB0cnVlO1xuICAgIH1cbiAgICB0aGlzLnNsaWRlVGltZXIgPSB0aGlzLlNMSURFX0RVUkFUSU9OO1xuICAgIHJldHVybiB0cnVlO1xuICB9XG5cbiAgcHVibGljIGFjdGl2YXRlTml0cm8oKTogdm9pZCB7XG4gICAgdGhpcy5uaXRyb1RpbWVyID0gTklUUk9fRFVSQVRJT047XG4gICAgdGhpcy5zdHVtYmxlVGltZXIgPSAwOyAvLyBTaGFrZXMgb2ZmIHRoZSBQdXJzdWl0IERyb25lIVxuICB9XG5cbiAgLyoqIFJldHVybnMgdHJ1ZSBpZiB0aGlzIHN0dW1ibGUgaXMgZmF0YWwgKFB1cnN1aXQgRHJvbmUgYWxyZWFkeSByaWdodCBiZWhpbmQgcGxheWVyKS4gKi9cbiAgcHVibGljIHRyaWdnZXJTdHVtYmxlKCk6IGJvb2xlYW4ge1xuICAgIGlmICh0aGlzLm5pdHJvVGltZXIgPiAwIHx8IHRoaXMuaW52aW5jaWJsZVRpbWVyID4gMCkgcmV0dXJuIGZhbHNlO1xuICAgIGlmICh0aGlzLnN0dW1ibGVUaW1lciA+IDApIHtcbiAgICAgIC8vIFNlY29uZCBzdHVtYmxlIHdoaWxlIFB1cnN1aXQgRHJvbmUgaXMgY2xvc2luZyAtPiBjYXVnaHQhXG4gICAgICB0aGlzLmRyb25lWiA9IDEuMjU7XG4gICAgICByZXR1cm4gdHJ1ZTtcbiAgICB9XG4gICAgdGhpcy5zdHVtYmxlVGltZXIgPSA3LjA7XG4gICAgdGhpcy5pbnZpbmNpYmxlVGltZXIgPSAwLjk7XG4gICAgcmV0dXJuIGZhbHNlO1xuICB9XG5cbiAgcHVibGljIGdldEhpdGJveCgpOiB7IG1pblg6IG51bWJlcjsgbWF4WDogbnVtYmVyOyBtaW5ZOiBudW1iZXI7IG1heFk6IG51bWJlcjsgbWluWjogbnVtYmVyOyBtYXhaOiBudW1iZXIgfSB7XG4gICAgY29uc3QgaGFsZlcgPSAwLjM0O1xuICAgIGNvbnN0IGhlaWdodCA9IHRoaXMuc2xpZGVUaW1lciA+IDAgJiYgdGhpcy5pc0dyb3VuZGVkID8gMC43MiA6IDEuNjg7XG4gICAgcmV0dXJuIHtcbiAgICAgIG1pblg6IHRoaXMueCAtIGhhbGZXLFxuICAgICAgbWF4WDogdGhpcy54ICsgaGFsZlcsXG4gICAgICBtaW5ZOiB0aGlzLnksXG4gICAgICBtYXhZOiB0aGlzLnkgKyBoZWlnaHQsXG4gICAgICBtaW5aOiAtMC4zNSxcbiAgICAgIG1heFo6IDAuMzUsXG4gICAgfTtcbiAgfVxuXG4gIHB1YmxpYyB1cGRhdGUoZHQ6IG51bWJlciwgc3BlZWQ6IG51bWJlciwgcGxheWluZzogYm9vbGVhbiwgdGltZTogbnVtYmVyLCBzdXJmYWNlWTogbnVtYmVyKTogdm9pZCB7XG4gICAgdGhpcy5ncm91bmRZID0gc3VyZmFjZVk7XG5cbiAgICAvLyBUaW1lcnNcbiAgICBpZiAodGhpcy5zbGlkZVRpbWVyID4gMCkgdGhpcy5zbGlkZVRpbWVyID0gTWF0aC5tYXgoMCwgdGhpcy5zbGlkZVRpbWVyIC0gZHQpO1xuICAgIGlmICh0aGlzLm5pdHJvVGltZXIgPiAwKSB0aGlzLm5pdHJvVGltZXIgPSBNYXRoLm1heCgwLCB0aGlzLm5pdHJvVGltZXIgLSBkdCk7XG4gICAgaWYgKHRoaXMuc3R1bWJsZVRpbWVyID4gMCkgdGhpcy5zdHVtYmxlVGltZXIgPSBNYXRoLm1heCgwLCB0aGlzLnN0dW1ibGVUaW1lciAtIGR0KTtcbiAgICBpZiAodGhpcy5pbnZpbmNpYmxlVGltZXIgPiAwKSB0aGlzLmludmluY2libGVUaW1lciA9IE1hdGgubWF4KDAsIHRoaXMuaW52aW5jaWJsZVRpbWVyIC0gZHQpO1xuXG4gICAgLy8gU21vb3RoIGxhbmUgWCBpbnRlcnBvbGF0aW9uXG4gICAgY29uc3QgdGFyZ2V0WCA9IExBTkVfWFt0aGlzLmxhbmVdO1xuICAgIGNvbnN0IGR4ID0gdGFyZ2V0WCAtIHRoaXMueDtcbiAgICB0aGlzLnggKz0gZHggKiBNYXRoLm1pbigxLCB0aGlzLkxBTkVfTEVSUF9TUEVFRCAqIGR0KTtcblxuICAgIC8vIFZlcnRpY2FsIHBoeXNpY3NcbiAgICBpZiAocGxheWluZykge1xuICAgICAgdGhpcy52eSArPSB0aGlzLkdSQVZJVFkgKiBkdDtcbiAgICAgIHRoaXMueSArPSB0aGlzLnZ5ICogZHQ7XG4gICAgICBpZiAodGhpcy55IDw9IHRoaXMuZ3JvdW5kWSkge1xuICAgICAgICB0aGlzLnkgPSB0aGlzLmdyb3VuZFk7XG4gICAgICAgIHRoaXMudnkgPSAwO1xuICAgICAgICB0aGlzLmlzR3JvdW5kZWQgPSB0cnVlO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgdGhpcy5pc0dyb3VuZGVkID0gZmFsc2U7XG4gICAgICB9XG4gICAgfSBlbHNlIHtcbiAgICAgIHRoaXMueSA9IDA7XG4gICAgICB0aGlzLnZ5ID0gMDtcbiAgICAgIHRoaXMuaXNHcm91bmRlZCA9IHRydWU7XG4gICAgfVxuXG4gICAgLy8gQmFua2luZyBpbnRvIGxhbmUgc3dpdGNoXG4gICAgY29uc3QgZGVzaXJlZFRpbHQgPSBUSFJFRS5NYXRoVXRpbHMuY2xhbXAoLWR4ICogMC4xNiwgLTAuMzIsIDAuMzIpO1xuICAgIHRoaXMudGlsdFogKz0gKGRlc2lyZWRUaWx0IC0gdGhpcy50aWx0WikgKiBNYXRoLm1pbigxLCAxNCAqIGR0KTtcblxuICAgIHRoaXMuZ3JvdXAucG9zaXRpb24uc2V0KHRoaXMueCwgdGhpcy55LCAwKTtcbiAgICB0aGlzLmdyb3VwLnJvdGF0aW9uLnogPSB0aGlzLnRpbHRaO1xuXG4gICAgLy8gQ29udGFjdCBzaGFkb3cgZm9sbG93cyBwbGF5ZXIgWCAmIGdyb3VuZFlcbiAgICBjb25zdCBoZWlnaHRBYm92ZUdyb3VuZCA9IE1hdGgubWF4KDAsIHRoaXMueSAtIHRoaXMuZ3JvdW5kWSk7XG4gICAgY29uc3Qgc2hhZG93U2NhbGUgPSBNYXRoLm1heCgwLjM1LCAxLjAgLSBoZWlnaHRBYm92ZUdyb3VuZCAqIDAuMTgpO1xuICAgIHRoaXMuY29udGFjdFNoYWRvdy5wb3NpdGlvbi5zZXQodGhpcy54LCB0aGlzLmdyb3VuZFkgKyAwLjAzLCAwKTtcbiAgICB0aGlzLmNvbnRhY3RTaGFkb3cuc2NhbGUuc2V0KHNoYWRvd1NjYWxlLCAxLCBzaGFkb3dTY2FsZSk7XG5cbiAgICAvLyBOaXRybyBlbmVyZ3kgYXVyYVxuICAgIGNvbnN0IGF1cmFNYXQgPSB0aGlzLm5pdHJvQXVyYS5tYXRlcmlhbCBhcyBUSFJFRS5NZXNoQmFzaWNNYXRlcmlhbDtcbiAgICBpZiAodGhpcy5uaXRyb1RpbWVyID4gMCkge1xuICAgICAgYXVyYU1hdC5vcGFjaXR5ID0gMC43MiArIE1hdGguc2luKHRpbWUgKiAyNCkgKiAwLjI7XG4gICAgICB0aGlzLm5pdHJvQXVyYS5yb3RhdGlvbi55ICs9IGR0ICogODtcbiAgICB9IGVsc2Uge1xuICAgICAgYXVyYU1hdC5vcGFjaXR5ID0gMDtcbiAgICB9XG5cbiAgICAvLyBQcm9jZWR1cmFsIGFydGljdWxhdGVkIGxpbWIgYW5pbWF0aW9uXG4gICAgdGhpcy5hbmltYXRlQ291cmllcihkdCwgc3BlZWQsIHBsYXlpbmcsIHRpbWUpO1xuXG4gICAgLy8gUHVyc3VpdCBEcm9uZSBmb2xsb3cgJiBob3ZlciBiZWhhdmlvclxuICAgIGNvbnN0IHRhcmdldERyb25lWiA9ICFwbGF5aW5nXG4gICAgICA/IDQuNlxuICAgICAgOiB0aGlzLm5pdHJvVGltZXIgPiAwXG4gICAgICA/IDguNVxuICAgICAgOiB0aGlzLnN0dW1ibGVUaW1lciA+IDBcbiAgICAgID8gMi4xNVxuICAgICAgOiA1LjU7XG4gICAgY29uc3QgdGFyZ2V0RHJvbmVZID0gdGhpcy55ICsgKHRoaXMuc3R1bWJsZVRpbWVyID4gMCA/IDEuNDUgOiAxLjc1KSArIE1hdGguc2luKHRpbWUgKiA1LjIpICogMC4xNjtcblxuICAgIHRoaXMuZHJvbmVYICs9ICh0aGlzLnggLSB0aGlzLmRyb25lWCkgKiBNYXRoLm1pbigxLCA2LjUgKiBkdCk7XG4gICAgdGhpcy5kcm9uZVkgKz0gKHRhcmdldERyb25lWSAtIHRoaXMuZHJvbmVZKSAqIE1hdGgubWluKDEsIDYuMCAqIGR0KTtcbiAgICB0aGlzLmRyb25lWiArPSAodGFyZ2V0RHJvbmVaIC0gdGhpcy5kcm9uZVopICogTWF0aC5taW4oMSwgNC41ICogZHQpO1xuXG4gICAgdGhpcy5wdXJzdWl0RHJvbmUucG9zaXRpb24uc2V0KHRoaXMuZHJvbmVYLCB0aGlzLmRyb25lWSwgdGhpcy5kcm9uZVopO1xuICAgIHRoaXMucHVyc3VpdERyb25lLnJvdGF0aW9uLnogPSBUSFJFRS5NYXRoVXRpbHMuY2xhbXAoKHRoaXMuZHJvbmVYIC0gdGhpcy54KSAqIDAuMjUsIC0wLjM1LCAwLjM1KTtcbiAgICB0aGlzLnB1cnN1aXREcm9uZS5yb3RhdGlvbi54ID0gdGhpcy5zdHVtYmxlVGltZXIgPiAwID8gLTAuMTggOiAtMC4wNjtcbiAgfVxuXG4gIHByaXZhdGUgYW5pbWF0ZUNvdXJpZXIoZHQ6IG51bWJlciwgc3BlZWQ6IG51bWJlciwgcGxheWluZzogYm9vbGVhbiwgdGltZTogbnVtYmVyKTogdm9pZCB7XG4gICAgY29uc3QgeyBoaXBzLCB0b3JzbywgaGVhZCwgYXJtTCwgYXJtUiwgbGVnTCwgbGVnUiB9ID0gdGhpcy5wYXJ0cztcbiAgICBpZiAoIWhpcHMgfHwgIXRvcnNvIHx8ICFhcm1MIHx8ICFhcm1SIHx8ICFsZWdMIHx8ICFsZWdSKSByZXR1cm47XG5cbiAgICBpZiAoIXBsYXlpbmcpIHtcbiAgICAgIC8vIElkbGUgcmVhZHkgc3RhbmNlIG9uIHRpdGxlIHNjcmVlblxuICAgICAgY29uc3QgYnJlYXRoZSA9IE1hdGguc2luKHRpbWUgKiAzLjApO1xuICAgICAgaGlwcy5wb3NpdGlvbi55ID0gMC45MiArIGJyZWF0aGUgKiAwLjAyO1xuICAgICAgaGlwcy5yb3RhdGlvbi54ID0gMC4wNDtcbiAgICAgIHRvcnNvLnJvdGF0aW9uLnggPSAwLjA4O1xuICAgICAgbGVnTC5yb3RhdGlvbi54ID0gLTAuMDg7XG4gICAgICBsZWdSLnJvdGF0aW9uLnggPSAwLjA4O1xuICAgICAgYXJtTC5yb3RhdGlvbi54ID0gMC4xNTtcbiAgICAgIGFybVIucm90YXRpb24ueCA9IC0wLjE1O1xuICAgICAgaWYgKGhlYWQpIGhlYWQucm90YXRpb24ueSA9IE1hdGguc2luKHRpbWUgKiAxLjQpICogMC4xNTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBjb25zdCBpc1NsaWRpbmcgPSB0aGlzLnNsaWRlVGltZXIgPiAwICYmIHRoaXMuaXNHcm91bmRlZDtcbiAgICBjb25zdCBpc0FpcmJvcm5lID0gIXRoaXMuaXNHcm91bmRlZDtcblxuICAgIGlmIChpc1NsaWRpbmcpIHtcbiAgICAgIC8vIExvdyBjeWJlci1zbGlkZSBwb3NlXG4gICAgICBoaXBzLnBvc2l0aW9uLnkgPSAwLjM2O1xuICAgICAgaGlwcy5yb3RhdGlvbi54ID0gLTEuMTI7XG4gICAgICB0b3Jzby5yb3RhdGlvbi54ID0gMC4yODtcbiAgICAgIGxlZ0wucm90YXRpb24ueCA9IDAuMjU7XG4gICAgICBsZWdSLnJvdGF0aW9uLnggPSAtMC41NTtcbiAgICAgIGFybUwucm90YXRpb24ueCA9IDAuNjtcbiAgICAgIGFybVIucm90YXRpb24ueCA9IC0wLjY7XG4gICAgICBpZiAoaGVhZCkgaGVhZC5yb3RhdGlvbi54ID0gMC41NTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICBpZiAoaGVhZCkgaGVhZC5yb3RhdGlvbi5zZXQoMCwgMCwgMCk7XG5cbiAgICBpZiAoaXNBaXJib3JuZSkge1xuICAgICAgLy8gRHluYW1pYyBtaWQtYWlyIGp1bXAgcG9zZVxuICAgICAgaGlwcy5wb3NpdGlvbi55ID0gMC45NDtcbiAgICAgIGhpcHMucm90YXRpb24ueCA9IDAuMTI7XG4gICAgICB0b3Jzby5yb3RhdGlvbi54ID0gMC4xNjtcbiAgICAgIGxlZ0wucm90YXRpb24ueCA9IC0wLjY1O1xuICAgICAgbGVnUi5yb3RhdGlvbi54ID0gMC40NTtcbiAgICAgIGFybUwucm90YXRpb24ueCA9IC0wLjg1O1xuICAgICAgYXJtUi5yb3RhdGlvbi54ID0gMC41NTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICAvLyBIaWdoLWVuZXJneSBzcHJpbnQgY3ljbGUgc2NhbGVkIGJ5IGZvcndhcmQgc3BlZWRcbiAgICB0aGlzLnJ1blBoYXNlICs9IGR0ICogKHNwZWVkICogMC40OCk7XG4gICAgY29uc3QgcyA9IE1hdGguc2luKHRoaXMucnVuUGhhc2UpO1xuICAgIGNvbnN0IGMgPSBNYXRoLmNvcyh0aGlzLnJ1blBoYXNlKTtcblxuICAgIGhpcHMucG9zaXRpb24ueSA9IDAuOTIgKyBNYXRoLmFicyhjKSAqIDAuMDc7XG4gICAgaGlwcy5yb3RhdGlvbi54ID0gMC4wODtcbiAgICB0b3Jzby5yb3RhdGlvbi54ID0gdGhpcy5uaXRyb1RpbWVyID4gMCA/IDAuMzIgOiAwLjE4O1xuXG4gICAgY29uc3QgbGVnQW1wID0gdGhpcy5uaXRyb1RpbWVyID4gMCA/IDEuMDUgOiAwLjg1O1xuICAgIGxlZ0wucm90YXRpb24ueCA9IHMgKiBsZWdBbXA7XG4gICAgbGVnUi5yb3RhdGlvbi54ID0gLXMgKiBsZWdBbXA7XG4gICAgYXJtTC5yb3RhdGlvbi54ID0gLXMgKiAwLjc4O1xuICAgIGFybVIucm90YXRpb24ueCA9IHMgKiAwLjc4O1xuICB9XG59XG4iLCAiaW1wb3J0ICogYXMgVEhSRUUgZnJvbSAndGhyZWUnO1xuaW1wb3J0IHsgTEFORV9YLCBUUkFJTl9ST09GX1kgfSBmcm9tICcuL3R5cGVzJztcbmltcG9ydCB0eXBlIHsgTG9hZGVkTW9kZWxzIH0gZnJvbSAnLi9hc3NldHMnO1xuXG5leHBvcnQgdHlwZSBIYXphcmRLaW5kID0gJ3RyYWluX3N0YXRpYycgfCAndHJhaW5fbW92aW5nJyB8ICd0cmFpbl9yYW1wJyB8ICdiYXJyaWVyX2xvdycgfCAnYmFycmllcl9oaWdoJyB8ICdwYXRyb2xfbGFzZXInO1xuXG5leHBvcnQgaW50ZXJmYWNlIEhhemFyZEVudGl0eSB7XG4gIGlkOiBudW1iZXI7XG4gIGtpbmQ6IEhhemFyZEtpbmQ7XG4gIGxhbmU6IG51bWJlcjsgLy8gcHJpbWFyeSBsYW5lICgwLi4yKVxuICBsYW5lc0NvdmVyZWQ6IG51bWJlcltdOyAvLyBmb3IgcGF0cm9sIGxhc2VycyBzcGFubmluZyAxLTIgbGFuZXNcbiAgbWVzaDogVEhSRUUuT2JqZWN0M0Q7XG4gIHo6IG51bWJlcjtcbiAgbGVuZ3RoOiBudW1iZXI7XG4gIGV4dHJhU3BlZWQ6IG51bWJlcjsgLy8gPjAgZm9yIG9uY29taW5nIHRyYWluc1xuICBsYXNlckhpZ2g6IGJvb2xlYW47IC8vIGZvciBwYXRyb2xfbGFzZXI6IHRydWUgPSBzbGlkZSB1bmRlciwgZmFsc2UgPSBqdW1wIG92ZXJcbiAgc21hc2hlZDogYm9vbGVhbjtcbiAgc21hc2hWeDogbnVtYmVyO1xuICBzbWFzaFZ5OiBudW1iZXI7XG4gIHNtYXNoVno6IG51bWJlcjtcbiAgc21hc2hTcGluOiBudW1iZXI7XG59XG5cbmV4cG9ydCB0eXBlIENvbGxlY3RpYmxlS2luZCA9ICdzaGFyZCcgfCAnbml0cm8nO1xuXG5leHBvcnQgaW50ZXJmYWNlIENvbGxlY3RpYmxlRW50aXR5IHtcbiAga2luZDogQ29sbGVjdGlibGVLaW5kO1xuICBsYW5lOiBudW1iZXI7XG4gIG1lc2g6IFRIUkVFLk9iamVjdDNEO1xuICB4OiBudW1iZXI7XG4gIHk6IG51bWJlcjtcbiAgejogbnVtYmVyO1xuICBjb2xsZWN0ZWQ6IGJvb2xlYW47XG4gIHBoYXNlOiBudW1iZXI7XG59XG5cbmludGVyZmFjZSBQYXJ0aWNsZSB7XG4gIGFjdGl2ZTogYm9vbGVhbjtcbiAgeDogbnVtYmVyO1xuICB5OiBudW1iZXI7XG4gIHo6IG51bWJlcjtcbiAgdng6IG51bWJlcjtcbiAgdnk6IG51bWJlcjtcbiAgdno6IG51bWJlcjtcbiAgbGlmZTogbnVtYmVyO1xuICBtYXhMaWZlOiBudW1iZXI7XG4gIHNjYWxlOiBudW1iZXI7XG59XG5cbmV4cG9ydCBjbGFzcyBPYnN0YWNsZU1hbmFnZXIge1xuICBwdWJsaWMgcmVhZG9ubHkgZ3JvdXAgPSBuZXcgVEhSRUUuR3JvdXAoKTtcbiAgcHVibGljIGhhemFyZHM6IEhhemFyZEVudGl0eVtdID0gW107XG4gIHB1YmxpYyBjb2xsZWN0aWJsZXM6IENvbGxlY3RpYmxlRW50aXR5W10gPSBbXTtcblxuICBwcml2YXRlIHJlYWRvbmx5IG1vZGVsczogTG9hZGVkTW9kZWxzO1xuICBwcml2YXRlIG5leHRJZCA9IDE7XG4gIHByaXZhdGUgc3Bhd25DdXJzb3JaID0gLTQ4O1xuICBwcml2YXRlIHdhdmVDb3VudCA9IDA7XG5cbiAgLy8gU2hhcmVkIGxhc2VyIGJlYW0gZ2VvbWV0cnkgJiBnbG93aW5nIG1hdGVyaWFsXG4gIHByaXZhdGUgcmVhZG9ubHkgbGFzZXJNYXQ6IFRIUkVFLk1lc2hTdGFuZGFyZE1hdGVyaWFsO1xuXG4gIC8vIFBvb2xlZCBJbnN0YW5jZWRNZXNoIHBhcnRpY2xlcyAoemVybyBydW50aW1lIG1hdGVyaWFsIGNsb25pbmcpXG4gIHByaXZhdGUgcmVhZG9ubHkgTUFYX1BBUlRJQ0xFUyA9IDEyMDtcbiAgcHJpdmF0ZSByZWFkb25seSBwYXJ0aWNsZXM6IFBhcnRpY2xlW10gPSBbXTtcbiAgcHJpdmF0ZSByZWFkb25seSBwYXJ0aWNsZU1lc2g6IFRIUkVFLkluc3RhbmNlZE1lc2g7XG4gIHByaXZhdGUgcmVhZG9ubHkgZHVtbXkgPSBuZXcgVEhSRUUuT2JqZWN0M0QoKTtcblxuICBjb25zdHJ1Y3RvcihzY2VuZTogVEhSRUUuU2NlbmUsIG1vZGVsczogTG9hZGVkTW9kZWxzKSB7XG4gICAgdGhpcy5tb2RlbHMgPSBtb2RlbHM7XG4gICAgc2NlbmUuYWRkKHRoaXMuZ3JvdXApO1xuXG4gICAgdGhpcy5sYXNlck1hdCA9IG5ldyBUSFJFRS5NZXNoU3RhbmRhcmRNYXRlcmlhbCh7XG4gICAgICBjb2xvcjogMHhmZjE2NzgsXG4gICAgICBlbWlzc2l2ZTogMHhmZjEwNjYsXG4gICAgICBlbWlzc2l2ZUludGVuc2l0eTogMy40LFxuICAgICAgcm91Z2huZXNzOiAwLjE1LFxuICAgICAgdHJhbnNwYXJlbnQ6IHRydWUsXG4gICAgICBvcGFjaXR5OiAwLjkyLFxuICAgIH0pO1xuXG4gICAgY29uc3QgcEdlbyA9IG5ldyBUSFJFRS5PY3RhaGVkcm9uR2VvbWV0cnkoMC4xNCwgMCk7XG4gICAgY29uc3QgcE1hdCA9IG5ldyBUSFJFRS5NZXNoQmFzaWNNYXRlcmlhbCh7XG4gICAgICBjb2xvcjogMHhmZmZmZmYsXG4gICAgICB0cmFuc3BhcmVudDogdHJ1ZSxcbiAgICAgIG9wYWNpdHk6IDAuOTIsXG4gICAgICBibGVuZGluZzogVEhSRUUuQWRkaXRpdmVCbGVuZGluZyxcbiAgICAgIGRlcHRoV3JpdGU6IGZhbHNlLFxuICAgIH0pO1xuICAgIHRoaXMucGFydGljbGVNZXNoID0gbmV3IFRIUkVFLkluc3RhbmNlZE1lc2gocEdlbywgcE1hdCwgdGhpcy5NQVhfUEFSVElDTEVTKTtcbiAgICB0aGlzLnBhcnRpY2xlTWVzaC5pbnN0YW5jZU1hdHJpeC5zZXRVc2FnZShUSFJFRS5EeW5hbWljRHJhd1VzYWdlKTtcbiAgICB0aGlzLnBhcnRpY2xlTWVzaC5mcnVzdHVtQ3VsbGVkID0gZmFsc2U7XG5cbiAgICBjb25zdCBpbml0Q29sb3IgPSBuZXcgVEhSRUUuQ29sb3IoMHgyNGYwZmYpO1xuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgdGhpcy5NQVhfUEFSVElDTEVTOyBpKyspIHtcbiAgICAgIHRoaXMucGFydGljbGVzLnB1c2goe1xuICAgICAgICBhY3RpdmU6IGZhbHNlLFxuICAgICAgICB4OiAwLFxuICAgICAgICB5OiAtNTAsXG4gICAgICAgIHo6IDAsXG4gICAgICAgIHZ4OiAwLFxuICAgICAgICB2eTogMCxcbiAgICAgICAgdno6IDAsXG4gICAgICAgIGxpZmU6IDAsXG4gICAgICAgIG1heExpZmU6IDEsXG4gICAgICAgIHNjYWxlOiAwLFxuICAgICAgfSk7XG4gICAgICB0aGlzLmR1bW15LnBvc2l0aW9uLnNldCgwLCAtNTAsIDApO1xuICAgICAgdGhpcy5kdW1teS5zY2FsZS5zZXRTY2FsYXIoMC4wMDEpO1xuICAgICAgdGhpcy5kdW1teS51cGRhdGVNYXRyaXgoKTtcbiAgICAgIHRoaXMucGFydGljbGVNZXNoLnNldE1hdHJpeEF0KGksIHRoaXMuZHVtbXkubWF0cml4KTtcbiAgICAgIHRoaXMucGFydGljbGVNZXNoLnNldENvbG9yQXQoaSwgaW5pdENvbG9yKTtcbiAgICB9XG4gICAgdGhpcy5wYXJ0aWNsZU1lc2guaW5zdGFuY2VNYXRyaXgubmVlZHNVcGRhdGUgPSB0cnVlO1xuICAgIGlmICh0aGlzLnBhcnRpY2xlTWVzaC5pbnN0YW5jZUNvbG9yKSB0aGlzLnBhcnRpY2xlTWVzaC5pbnN0YW5jZUNvbG9yLm5lZWRzVXBkYXRlID0gdHJ1ZTtcbiAgICBzY2VuZS5hZGQodGhpcy5wYXJ0aWNsZU1lc2gpO1xuICB9XG5cbiAgcHVibGljIHJlc2V0KCk6IHZvaWQge1xuICAgIGZvciAoY29uc3QgaCBvZiB0aGlzLmhhemFyZHMpIHRoaXMuZ3JvdXAucmVtb3ZlKGgubWVzaCk7XG4gICAgZm9yIChjb25zdCBjIG9mIHRoaXMuY29sbGVjdGlibGVzKSB0aGlzLmdyb3VwLnJlbW92ZShjLm1lc2gpO1xuICAgIHRoaXMuaGF6YXJkcyA9IFtdO1xuICAgIHRoaXMuY29sbGVjdGlibGVzID0gW107XG4gICAgdGhpcy53YXZlQ291bnQgPSAwO1xuICAgIHRoaXMuc3Bhd25DdXJzb3JaID0gLTQ4O1xuXG4gICAgZm9yIChjb25zdCBwIG9mIHRoaXMucGFydGljbGVzKSB7XG4gICAgICBwLmFjdGl2ZSA9IGZhbHNlO1xuICAgICAgcC5saWZlID0gMDtcbiAgICB9XG5cbiAgICAvLyBQcmUtcG9wdWxhdGUgb3BlbmluZyBzaWdodGxpbmUgd2l0aCBpbnZpdGluZyBzaGFyZHMgYW5kIGZpcnN0IHdhdmVzXG4gICAgdGhpcy5zcGF3blNoYXJkTGluZSgxLCAtMTgsIDUsIDMuMCwgMC43NSk7XG4gICAgd2hpbGUgKHRoaXMuc3Bhd25DdXJzb3JaID4gLTE4MCkge1xuICAgICAgdGhpcy5zcGF3bk5leHRXYXZlKCk7XG4gICAgfVxuICB9XG5cbiAgcHVibGljIHNwYXduQnVyc3QoeDogbnVtYmVyLCB5OiBudW1iZXIsIHo6IG51bWJlciwgY29sb3JIZXg6IG51bWJlciwgY291bnQ6IG51bWJlciwgc3BlZWRTY2FsZSA9IDEuMCk6IHZvaWQge1xuICAgIGNvbnN0IGNvbCA9IG5ldyBUSFJFRS5Db2xvcihjb2xvckhleCk7XG4gICAgbGV0IHNwYXduZWQgPSAwO1xuICAgIGZvciAobGV0IGkgPSAwOyBpIDwgdGhpcy5NQVhfUEFSVElDTEVTICYmIHNwYXduZWQgPCBjb3VudDsgaSsrKSB7XG4gICAgICBjb25zdCBwID0gdGhpcy5wYXJ0aWNsZXNbaV07XG4gICAgICBpZiAocC5hY3RpdmUpIGNvbnRpbnVlO1xuICAgICAgcC5hY3RpdmUgPSB0cnVlO1xuICAgICAgcC54ID0geCArIChNYXRoLnJhbmRvbSgpIC0gMC41KSAqIDAuNDtcbiAgICAgIHAueSA9IHkgKyAoTWF0aC5yYW5kb20oKSAtIDAuNSkgKiAwLjQ7XG4gICAgICBwLnogPSB6ICsgKE1hdGgucmFuZG9tKCkgLSAwLjUpICogMC40O1xuICAgICAgY29uc3QgYW5nbGUgPSBNYXRoLnJhbmRvbSgpICogTWF0aC5QSSAqIDI7XG4gICAgICBjb25zdCBzcGQgPSAoMi41ICsgTWF0aC5yYW5kb20oKSAqIDYuNSkgKiBzcGVlZFNjYWxlO1xuICAgICAgcC52eCA9IE1hdGguY29zKGFuZ2xlKSAqIHNwZDtcbiAgICAgIHAudnkgPSAoMi4wICsgTWF0aC5yYW5kb20oKSAqIDYuNSkgKiBzcGVlZFNjYWxlO1xuICAgICAgcC52eiA9IE1hdGguc2luKGFuZ2xlKSAqIHNwZDtcbiAgICAgIHAubWF4TGlmZSA9IDAuMzUgKyBNYXRoLnJhbmRvbSgpICogMC4zNTtcbiAgICAgIHAubGlmZSA9IHAubWF4TGlmZTtcbiAgICAgIHAuc2NhbGUgPSAwLjcgKyBNYXRoLnJhbmRvbSgpICogMS4xO1xuICAgICAgdGhpcy5wYXJ0aWNsZU1lc2guc2V0Q29sb3JBdChpLCBjb2wpO1xuICAgICAgc3Bhd25lZCsrO1xuICAgIH1cbiAgICBpZiAoc3Bhd25lZCA+IDAgJiYgdGhpcy5wYXJ0aWNsZU1lc2guaW5zdGFuY2VDb2xvcikge1xuICAgICAgdGhpcy5wYXJ0aWNsZU1lc2guaW5zdGFuY2VDb2xvci5uZWVkc1VwZGF0ZSA9IHRydWU7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBzcGF3blRyYWluKGxhbmU6IG51bWJlciwgejogbnVtYmVyLCBtb3Zpbmc6IGJvb2xlYW4pOiB2b2lkIHtcbiAgICBjb25zdCBtZXNoID0gdGhpcy5tb2RlbHMudHJhaW4uY2xvbmUodHJ1ZSk7XG4gICAgbWVzaC5wb3NpdGlvbi5zZXQoTEFORV9YW2xhbmVdLCAwLCB6KTtcbiAgICB0aGlzLmdyb3VwLmFkZChtZXNoKTtcbiAgICB0aGlzLmhhemFyZHMucHVzaCh7XG4gICAgICBpZDogdGhpcy5uZXh0SWQrKyxcbiAgICAgIGtpbmQ6IG1vdmluZyA/ICd0cmFpbl9tb3ZpbmcnIDogJ3RyYWluX3N0YXRpYycsXG4gICAgICBsYW5lLFxuICAgICAgbGFuZXNDb3ZlcmVkOiBbbGFuZV0sXG4gICAgICBtZXNoLFxuICAgICAgeixcbiAgICAgIGxlbmd0aDogMTIuMCxcbiAgICAgIGV4dHJhU3BlZWQ6IG1vdmluZyA/IDE2IDogMCxcbiAgICAgIGxhc2VySGlnaDogZmFsc2UsXG4gICAgICBzbWFzaGVkOiBmYWxzZSxcbiAgICAgIHNtYXNoVng6IDAsXG4gICAgICBzbWFzaFZ5OiAwLFxuICAgICAgc21hc2hWejogMCxcbiAgICAgIHNtYXNoU3BpbjogMCxcbiAgICB9KTtcbiAgfVxuXG4gIHByaXZhdGUgc3Bhd25SYW1wV2l0aFRyYWluKGxhbmU6IG51bWJlciwgejogbnVtYmVyLCB3aXRoTml0cm86IGJvb2xlYW4pOiB2b2lkIHtcbiAgICAvLyBSYW1wIGZyb250IGF0IHogKyA0LjUsIGJhY2sgYXQgeiAtIDQuNSAoaGVpZ2h0IDMuMCksIGZvbGxvd2VkIGltbWVkaWF0ZWx5IGJ5IHN0YXRpb25hcnkgdHJhaW4gY2VudGVyZWQgYXQgeiAtIDEwLjVcbiAgICBjb25zdCByYW1wTWVzaCA9IHRoaXMubW9kZWxzLnRyYWluUmFtcC5jbG9uZSh0cnVlKTtcbiAgICByYW1wTWVzaC5wb3NpdGlvbi5zZXQoTEFORV9YW2xhbmVdLCAwLCB6KTtcbiAgICB0aGlzLmdyb3VwLmFkZChyYW1wTWVzaCk7XG4gICAgdGhpcy5oYXphcmRzLnB1c2goe1xuICAgICAgaWQ6IHRoaXMubmV4dElkKyssXG4gICAgICBraW5kOiAndHJhaW5fcmFtcCcsXG4gICAgICBsYW5lLFxuICAgICAgbGFuZXNDb3ZlcmVkOiBbbGFuZV0sXG4gICAgICBtZXNoOiByYW1wTWVzaCxcbiAgICAgIHosXG4gICAgICBsZW5ndGg6IDkuMCxcbiAgICAgIGV4dHJhU3BlZWQ6IDAsXG4gICAgICBsYXNlckhpZ2g6IGZhbHNlLFxuICAgICAgc21hc2hlZDogZmFsc2UsXG4gICAgICBzbWFzaFZ4OiAwLFxuICAgICAgc21hc2hWeTogMCxcbiAgICAgIHNtYXNoVno6IDAsXG4gICAgICBzbWFzaFNwaW46IDAsXG4gICAgfSk7XG5cbiAgICB0aGlzLnNwYXduVHJhaW4obGFuZSwgeiAtIDEwLjUsIGZhbHNlKTtcblxuICAgIC8vIFJld2FyZCBzaGFyZHMgY2xpbWJpbmcgcmFtcCAmIHJ1bm5pbmcgYWNyb3NzIHJvb2ZcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IDQ7IGkrKykge1xuICAgICAgY29uc3QgZnJhYyA9IGkgLyAzO1xuICAgICAgY29uc3Qgc3ogPSB6ICsgMy4yIC0gZnJhYyAqIDcuMjtcbiAgICAgIGNvbnN0IHN5ID0gMC45ICsgZnJhYyAqIChUUkFJTl9ST09GX1kgLSAwLjE1KTtcbiAgICAgIHRoaXMuc3Bhd25Db2xsZWN0aWJsZSgnc2hhcmQnLCBsYW5lLCBzeSwgc3opO1xuICAgIH1cbiAgICB0aGlzLnNwYXduU2hhcmRMaW5lKGxhbmUsIHogLSA3LjAsIDQsIDIuNiwgVFJBSU5fUk9PRl9ZICsgMC43NSk7XG4gICAgaWYgKHdpdGhOaXRybykge1xuICAgICAgdGhpcy5zcGF3bkNvbGxlY3RpYmxlKCduaXRybycsIGxhbmUsIFRSQUlOX1JPT0ZfWSArIDAuOSwgeiAtIDE0LjUpO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgc3Bhd25CYXJyaWVyKGxhbmU6IG51bWJlciwgejogbnVtYmVyLCBoaWdoOiBib29sZWFuKTogdm9pZCB7XG4gICAgY29uc3QgbWVzaCA9IChoaWdoID8gdGhpcy5tb2RlbHMuYmFycmllckhpZ2ggOiB0aGlzLm1vZGVscy5iYXJyaWVyTG93KS5jbG9uZSh0cnVlKTtcbiAgICBtZXNoLnBvc2l0aW9uLnNldChMQU5FX1hbbGFuZV0sIDAsIHopO1xuICAgIHRoaXMuZ3JvdXAuYWRkKG1lc2gpO1xuICAgIHRoaXMuaGF6YXJkcy5wdXNoKHtcbiAgICAgIGlkOiB0aGlzLm5leHRJZCsrLFxuICAgICAga2luZDogaGlnaCA/ICdiYXJyaWVyX2hpZ2gnIDogJ2JhcnJpZXJfbG93JyxcbiAgICAgIGxhbmUsXG4gICAgICBsYW5lc0NvdmVyZWQ6IFtsYW5lXSxcbiAgICAgIG1lc2gsXG4gICAgICB6LFxuICAgICAgbGVuZ3RoOiAwLjcsXG4gICAgICBleHRyYVNwZWVkOiAwLFxuICAgICAgbGFzZXJIaWdoOiBoaWdoLFxuICAgICAgc21hc2hlZDogZmFsc2UsXG4gICAgICBzbWFzaFZ4OiAwLFxuICAgICAgc21hc2hWeTogMCxcbiAgICAgIHNtYXNoVno6IDAsXG4gICAgICBzbWFzaFNwaW46IDAsXG4gICAgfSk7XG4gIH1cblxuICBwcml2YXRlIHNwYXduUGF0cm9sTGFzZXIobGFuZTogbnVtYmVyLCB6OiBudW1iZXIsIGhpZ2g6IGJvb2xlYW4sIHNwYW5Ud286IGJvb2xlYW4pOiB2b2lkIHtcbiAgICBjb25zdCBob2xkZXIgPSBuZXcgVEhSRUUuR3JvdXAoKTtcbiAgICBjb25zdCBkcm9uZSA9IHRoaXMubW9kZWxzLnBhdHJvbERyb25lLmNsb25lKHRydWUpO1xuICAgIGNvbnN0IGJlYW1ZID0gaGlnaCA/IDEuNDggOiAwLjcyO1xuICAgIGNvbnN0IGRyb25lWSA9IGhpZ2ggPyAyLjE1IDogMS41NTtcblxuICAgIGxldCBsYW5lc0NvdmVyZWQ6IG51bWJlcltdID0gW2xhbmVdO1xuICAgIGxldCBiZWFtQ2VudGVyWCA9IExBTkVfWFtsYW5lXTtcbiAgICBsZXQgYmVhbVdpZHRoID0gMi42NTtcblxuICAgIGlmIChzcGFuVHdvKSB7XG4gICAgICBjb25zdCBvdGhlckxhbmUgPSBsYW5lID09PSAyID8gMSA6IGxhbmUgKyAxO1xuICAgICAgbGFuZXNDb3ZlcmVkID0gW01hdGgubWluKGxhbmUsIG90aGVyTGFuZSksIE1hdGgubWF4KGxhbmUsIG90aGVyTGFuZSldO1xuICAgICAgYmVhbUNlbnRlclggPSAoTEFORV9YW2xhbmVzQ292ZXJlZFswXV0gKyBMQU5FX1hbbGFuZXNDb3ZlcmVkWzFdXSkgKiAwLjU7XG4gICAgICBiZWFtV2lkdGggPSA1LjU1O1xuICAgIH1cblxuICAgIGRyb25lLnBvc2l0aW9uLnNldChiZWFtQ2VudGVyWCwgZHJvbmVZLCAwKTtcbiAgICBob2xkZXIuYWRkKGRyb25lKTtcblxuICAgIC8vIEhvcml6b250YWwgZ2xvd2luZyBsYXNlciBiYXJyaWVyIHByb2plY3RlZCBieSBQYXRyb2wgRHJvbmVcbiAgICBjb25zdCBiZWFtR2VvID0gbmV3IFRIUkVFLkN5bGluZGVyR2VvbWV0cnkoMC4wODUsIDAuMDg1LCBiZWFtV2lkdGgsIDEwKTtcbiAgICBiZWFtR2VvLnJvdGF0ZVooTWF0aC5QSSAvIDIpO1xuICAgIGNvbnN0IGJlYW0gPSBuZXcgVEhSRUUuTWVzaChiZWFtR2VvLCB0aGlzLmxhc2VyTWF0KTtcbiAgICBiZWFtLnBvc2l0aW9uLnNldChiZWFtQ2VudGVyWCwgYmVhbVksIDApO1xuICAgIGJlYW0ubmFtZSA9ICdMYXNlckJlYW0nO1xuICAgIGhvbGRlci5hZGQoYmVhbSk7XG5cbiAgICAvLyBTZWNvbmRhcnkgdGhpbm5lciBiZWFtIGZvciB2aXN1YWwgcmVhZGFiaWxpdHlcbiAgICBjb25zdCBiZWFtMiA9IG5ldyBUSFJFRS5NZXNoKGJlYW1HZW8sIHRoaXMubGFzZXJNYXQpO1xuICAgIGJlYW0yLnBvc2l0aW9uLnNldChiZWFtQ2VudGVyWCwgYmVhbVkgKyAoaGlnaCA/IDAuMzIgOiAtMC4yMiksIDApO1xuICAgIGJlYW0yLnNjYWxlLnNldCgxLCAwLjYsIDAuNik7XG4gICAgaG9sZGVyLmFkZChiZWFtMik7XG5cbiAgICBob2xkZXIucG9zaXRpb24uc2V0KDAsIDAsIHopO1xuICAgIHRoaXMuZ3JvdXAuYWRkKGhvbGRlcik7XG5cbiAgICB0aGlzLmhhemFyZHMucHVzaCh7XG4gICAgICBpZDogdGhpcy5uZXh0SWQrKyxcbiAgICAgIGtpbmQ6ICdwYXRyb2xfbGFzZXInLFxuICAgICAgbGFuZSxcbiAgICAgIGxhbmVzQ292ZXJlZCxcbiAgICAgIG1lc2g6IGhvbGRlcixcbiAgICAgIHosXG4gICAgICBsZW5ndGg6IDAuNzUsXG4gICAgICBleHRyYVNwZWVkOiAwLFxuICAgICAgbGFzZXJIaWdoOiBoaWdoLFxuICAgICAgc21hc2hlZDogZmFsc2UsXG4gICAgICBzbWFzaFZ4OiAwLFxuICAgICAgc21hc2hWeTogMCxcbiAgICAgIHNtYXNoVno6IDAsXG4gICAgICBzbWFzaFNwaW46IDAsXG4gICAgfSk7XG4gIH1cblxuICBwcml2YXRlIHNwYXduQ29sbGVjdGlibGUoa2luZDogQ29sbGVjdGlibGVLaW5kLCBsYW5lOiBudW1iZXIsIHk6IG51bWJlciwgejogbnVtYmVyKTogdm9pZCB7XG4gICAgY29uc3QgdGVtcGxhdGUgPSBraW5kID09PSAnbml0cm8nID8gdGhpcy5tb2RlbHMubml0cm9DZWxsIDogdGhpcy5tb2RlbHMuc2hhcmQ7XG4gICAgY29uc3QgbWVzaCA9IHRlbXBsYXRlLmNsb25lKHRydWUpO1xuICAgIGNvbnN0IHggPSBMQU5FX1hbbGFuZV07XG4gICAgbWVzaC5wb3NpdGlvbi5zZXQoeCwgeSwgeik7XG4gICAgdGhpcy5ncm91cC5hZGQobWVzaCk7XG4gICAgdGhpcy5jb2xsZWN0aWJsZXMucHVzaCh7XG4gICAgICBraW5kLFxuICAgICAgbGFuZSxcbiAgICAgIG1lc2gsXG4gICAgICB4LFxuICAgICAgeSxcbiAgICAgIHosXG4gICAgICBjb2xsZWN0ZWQ6IGZhbHNlLFxuICAgICAgcGhhc2U6IE1hdGgucmFuZG9tKCkgKiBNYXRoLlBJICogMixcbiAgICB9KTtcbiAgfVxuXG4gIHByaXZhdGUgc3Bhd25TaGFyZExpbmUobGFuZTogbnVtYmVyLCBzdGFydFo6IG51bWJlciwgY291bnQ6IG51bWJlciwgc3BhY2luZzogbnVtYmVyLCB5OiBudW1iZXIpOiB2b2lkIHtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IGNvdW50OyBpKyspIHtcbiAgICAgIHRoaXMuc3Bhd25Db2xsZWN0aWJsZSgnc2hhcmQnLCBsYW5lLCB5LCBzdGFydFogLSBpICogc3BhY2luZyk7XG4gICAgfVxuICB9XG5cbiAgcHJpdmF0ZSBzcGF3blNoYXJkSnVtcEFyYyhsYW5lOiBudW1iZXIsIGNlbnRlclo6IG51bWJlcik6IHZvaWQge1xuICAgIGNvbnN0IG9mZnNldHMgPSBbLTMuNiwgLTEuOCwgMCwgMS44LCAzLjZdO1xuICAgIGNvbnN0IGhlaWdodHMgPSBbMC44NSwgMS43NSwgMi4yNSwgMS43NSwgMC44NV07XG4gICAgZm9yIChsZXQgaSA9IDA7IGkgPCBvZmZzZXRzLmxlbmd0aDsgaSsrKSB7XG4gICAgICB0aGlzLnNwYXduQ29sbGVjdGlibGUoJ3NoYXJkJywgbGFuZSwgaGVpZ2h0c1tpXSwgY2VudGVyWiArIG9mZnNldHNbaV0pO1xuICAgIH1cbiAgfVxuXG4gIHByaXZhdGUgc3Bhd25OZXh0V2F2ZSgpOiB2b2lkIHtcbiAgICB0aGlzLndhdmVDb3VudCsrO1xuICAgIGNvbnN0IHogPSB0aGlzLnNwYXduQ3Vyc29yWjtcbiAgICBjb25zdCBwYXR0ZXJuID0gdGhpcy53YXZlQ291bnQgJSA2O1xuICAgIGNvbnN0IGdpdmVOaXRybyA9IHRoaXMud2F2ZUNvdW50ICUgNSA9PT0gMjtcblxuICAgIGlmIChwYXR0ZXJuID09PSAxKSB7XG4gICAgICAvLyBSYW1wICsgU3RhdGlvbmFyeSBUcmFpbiArIGxvdyBiYXJyaWVyIGluIGFkamFjZW50IGxhbmVcbiAgICAgIGNvbnN0IHJhbXBMYW5lID0gTWF0aC5mbG9vcihNYXRoLnJhbmRvbSgpICogMyk7XG4gICAgICBjb25zdCBvdGhlckxhbmVzID0gWzAsIDEsIDJdLmZpbHRlcigobCkgPT4gbCAhPT0gcmFtcExhbmUpO1xuICAgICAgdGhpcy5zcGF3blJhbXBXaXRoVHJhaW4ocmFtcExhbmUsIHosIGdpdmVOaXRybyk7XG4gICAgICB0aGlzLnNwYXduQmFycmllcihvdGhlckxhbmVzWzBdLCB6IC0gNCwgZmFsc2UpO1xuICAgICAgdGhpcy5zcGF3blNoYXJkTGluZShvdGhlckxhbmVzWzFdLCB6ICsgMiwgNSwgMi44LCAwLjc1KTtcbiAgICAgIHRoaXMuc3Bhd25DdXJzb3JaIC09IDM2O1xuICAgIH0gZWxzZSBpZiAocGF0dGVybiA9PT0gMikge1xuICAgICAgLy8gUGF0cm9sIERyb25lIGxhc2VyIGJhcnJpZXIgYWNyb3NzIDIgbGFuZXMgKGhpZ2ggPSBzbGlkZSB1bmRlciwgbG93ID0ganVtcCBvdmVyKSArIGNsZWFyIDNyZCBsYW5lXG4gICAgICBjb25zdCBoaWdoID0gTWF0aC5yYW5kb20oKSA8IDAuNTU7XG4gICAgICBjb25zdCBzdGFydExhbmUgPSBNYXRoLnJhbmRvbSgpIDwgMC41ID8gMCA6IDE7XG4gICAgICB0aGlzLnNwYXduUGF0cm9sTGFzZXIoc3RhcnRMYW5lLCB6LCBoaWdoLCB0cnVlKTtcbiAgICAgIGlmIChoaWdoKSB7XG4gICAgICAgIHRoaXMuc3Bhd25TaGFyZExpbmUoc3RhcnRMYW5lLCB6ICsgMywgNCwgMi40LCAwLjUyKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIHRoaXMuc3Bhd25TaGFyZEp1bXBBcmMoc3RhcnRMYW5lLCB6KTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IGZyZWVMYW5lID0gc3RhcnRMYW5lID09PSAwID8gMiA6IDA7XG4gICAgICBpZiAoZ2l2ZU5pdHJvKSB7XG4gICAgICAgIHRoaXMuc3Bhd25Db2xsZWN0aWJsZSgnbml0cm8nLCBmcmVlTGFuZSwgMC45NSwgeiAtIDIpO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgdGhpcy5zcGF3blNoYXJkTGluZShmcmVlTGFuZSwgeiArIDIsIDQsIDIuOCwgMC43NSk7XG4gICAgICB9XG4gICAgICB0aGlzLnNwYXduQ3Vyc29yWiAtPSAyNjtcbiAgICB9IGVsc2UgaWYgKHBhdHRlcm4gPT09IDMpIHtcbiAgICAgIC8vIE9uY29taW5nIG1vdmluZyB0cmFpbiArIHN0YXRpb25hcnkgdHJhaW4gbGVhdmluZyAxIG9wZW4gbGFuZSAoYWx3YXlzIHBhc3NhYmxlISlcbiAgICAgIGNvbnN0IG9wZW5MYW5lID0gTWF0aC5mbG9vcihNYXRoLnJhbmRvbSgpICogMyk7XG4gICAgICBjb25zdCBibG9ja2VkID0gWzAsIDEsIDJdLmZpbHRlcigobCkgPT4gbCAhPT0gb3BlbkxhbmUpO1xuICAgICAgdGhpcy5zcGF3blRyYWluKGJsb2NrZWRbMF0sIHogLSAyNCwgdHJ1ZSk7IC8vIG9uY29taW5nIVxuICAgICAgdGhpcy5zcGF3blRyYWluKGJsb2NrZWRbMV0sIHogLSA0LCBmYWxzZSk7XG4gICAgICB0aGlzLnNwYXduU2hhcmRMaW5lKG9wZW5MYW5lLCB6ICsgMiwgNiwgMi43LCAwLjc1KTtcbiAgICAgIGlmIChnaXZlTml0cm8pIHtcbiAgICAgICAgdGhpcy5zcGF3bkNvbGxlY3RpYmxlKCduaXRybycsIG9wZW5MYW5lLCAwLjk1LCB6IC0gMTYpO1xuICAgICAgfVxuICAgICAgdGhpcy5zcGF3bkN1cnNvclogLT0gMzQ7XG4gICAgfSBlbHNlIGlmIChwYXR0ZXJuID09PSA0KSB7XG4gICAgICAvLyBTdGFnZ2VyZWQgc2VjdXJpdHkgYmFycmllcnMgKG9uZSBoaWdoLCBvbmUgbG93LCBvbmUgb3BlbilcbiAgICAgIGNvbnN0IGxhbmVzID0gWzAsIDEsIDJdLnNvcnQoKCkgPT4gTWF0aC5yYW5kb20oKSAtIDAuNSk7XG4gICAgICB0aGlzLnNwYXduQmFycmllcihsYW5lc1swXSwgeiwgZmFsc2UpO1xuICAgICAgdGhpcy5zcGF3blNoYXJkSnVtcEFyYyhsYW5lc1swXSwgeik7XG4gICAgICB0aGlzLnNwYXduQmFycmllcihsYW5lc1sxXSwgeiAtIDIsIHRydWUpO1xuICAgICAgdGhpcy5zcGF3blNoYXJkTGluZShsYW5lc1sxXSwgeiArIDIsIDQsIDIuNCwgMC41Mik7XG4gICAgICB0aGlzLnNwYXduQmFycmllcihsYW5lc1syXSwgeiAtIDEyLCBmYWxzZSk7XG4gICAgICB0aGlzLnNwYXduQ3Vyc29yWiAtPSAyODtcbiAgICB9IGVsc2UgaWYgKHBhdHRlcm4gPT09IDUpIHtcbiAgICAgIC8vIERvdWJsZSBQYXRyb2wgRHJvbmUgZ2F1bnRsZXQgKGFsdGVybmF0aW5nIGxvdyAmIGhpZ2ggbGFzZXJzKVxuICAgICAgY29uc3QgbDEgPSBNYXRoLmZsb29yKE1hdGgucmFuZG9tKCkgKiAzKTtcbiAgICAgIGNvbnN0IGwyID0gKGwxICsgMSkgJSAzO1xuICAgICAgdGhpcy5zcGF3blBhdHJvbExhc2VyKGwxLCB6LCBmYWxzZSwgZmFsc2UpO1xuICAgICAgdGhpcy5zcGF3blBhdHJvbExhc2VyKGwyLCB6IC0gOCwgdHJ1ZSwgdHJ1ZSk7XG4gICAgICB0aGlzLnNwYXduU2hhcmRKdW1wQXJjKGwxLCB6KTtcbiAgICAgIGlmIChnaXZlTml0cm8pIHtcbiAgICAgICAgdGhpcy5zcGF3bkNvbGxlY3RpYmxlKCduaXRybycsIChsMSArIDIpICUgMywgMC45NSwgeiAtIDMpO1xuICAgICAgfVxuICAgICAgdGhpcy5zcGF3bkN1cnNvclogLT0gMjg7XG4gICAgfSBlbHNlIHtcbiAgICAgIC8vIFR3aW4gdHJhaW5zIHdpdGggcmFtcCBvbiBvbmUgKyBtb3ZpbmcgdHJhaW4gaW4gbWlkZGxlXG4gICAgICBjb25zdCByYW1wTGFuZSA9IE1hdGgucmFuZG9tKCkgPCAwLjUgPyAwIDogMjtcbiAgICAgIGNvbnN0IG90aGVyRWRnZSA9IHJhbXBMYW5lID09PSAwID8gMiA6IDA7XG4gICAgICB0aGlzLnNwYXduUmFtcFdpdGhUcmFpbihyYW1wTGFuZSwgeiwgZ2l2ZU5pdHJvKTtcbiAgICAgIHRoaXMuc3Bhd25UcmFpbihvdGhlckVkZ2UsIHogLSAyMiwgdHJ1ZSk7XG4gICAgICB0aGlzLnNwYXduQmFycmllcigxLCB6IC0gMTAsIHRydWUpO1xuICAgICAgdGhpcy5zcGF3bkN1cnNvclogLT0gMzg7XG4gICAgfVxuICB9XG5cbiAgLyoqIENvbXB1dGUgdGhlIHdhbGthYmxlIHN1cmZhY2UgaGVpZ2h0IHVuZGVyIHRoZSBwbGF5ZXIgYXQgKHgsIHo9MCkgZ2l2ZW4gY3VycmVudCB5LiAqL1xuICBwdWJsaWMgZ2V0U3VyZmFjZVkocGxheWVyWDogbnVtYmVyLCBwbGF5ZXJZOiBudW1iZXIpOiBudW1iZXIge1xuICAgIGxldCBiZXN0WSA9IDA7XG4gICAgZm9yIChjb25zdCBoIG9mIHRoaXMuaGF6YXJkcykge1xuICAgICAgaWYgKGguc21hc2hlZCkgY29udGludWU7XG4gICAgICBpZiAoaC5raW5kICE9PSAndHJhaW5fc3RhdGljJyAmJiBoLmtpbmQgIT09ICd0cmFpbl9tb3ZpbmcnICYmIGgua2luZCAhPT0gJ3RyYWluX3JhbXAnKSBjb250aW51ZTtcblxuICAgICAgY29uc3QgbHggPSBMQU5FX1hbaC5sYW5lXTtcbiAgICAgIGlmIChNYXRoLmFicyhwbGF5ZXJYIC0gbHgpID4gMS4yNSkgY29udGludWU7XG5cbiAgICAgIGNvbnN0IGhhbGZMZW4gPSBoLmxlbmd0aCAqIDAuNTtcbiAgICAgIGlmICgwIDwgaC56IC0gaGFsZkxlbiAtIDAuMyB8fCAwID4gaC56ICsgaGFsZkxlbiArIDAuMykgY29udGludWU7XG5cbiAgICAgIGlmIChoLmtpbmQgPT09ICd0cmFpbl9yYW1wJykge1xuICAgICAgICAvLyBSYW1wIHNsb3BlcyBmcm9tIHk9MC4yMiBhdCB6ID0gaC56ICsgNC41IChmcm9udCkgdG8geT0zLjA0IGF0IHogPSBoLnogLSA0LjUgKGJhY2spXG4gICAgICAgIGNvbnN0IGZyYWMgPSBUSFJFRS5NYXRoVXRpbHMuY2xhbXAoKGgueiArIGhhbGZMZW4gLSAwKSAvIGgubGVuZ3RoLCAwLCAxKTtcbiAgICAgICAgY29uc3QgcmFtcFkgPSAwLjIgKyBmcmFjICogKFRSQUlOX1JPT0ZfWSAtIDAuMik7XG4gICAgICAgIGlmIChwbGF5ZXJZID49IHJhbXBZIC0gMC44NSkge1xuICAgICAgICAgIGJlc3RZID0gTWF0aC5tYXgoYmVzdFksIHJhbXBZKTtcbiAgICAgICAgfVxuICAgICAgfSBlbHNlIHtcbiAgICAgICAgLy8gVHJhaW4gcm9vZiBhdCB5ID0gVFJBSU5fUk9PRl9ZXG4gICAgICAgIGlmIChwbGF5ZXJZID49IFRSQUlOX1JPT0ZfWSAtIDAuNykge1xuICAgICAgICAgIGJlc3RZID0gTWF0aC5tYXgoYmVzdFksIFRSQUlOX1JPT0ZfWSk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gICAgcmV0dXJuIGJlc3RZO1xuICB9XG5cbiAgcHVibGljIHNtYXNoSGF6YXJkKGg6IEhhemFyZEVudGl0eSk6IHZvaWQge1xuICAgIGlmIChoLnNtYXNoZWQpIHJldHVybjtcbiAgICBoLnNtYXNoZWQgPSB0cnVlO1xuICAgIGNvbnN0IGRpciA9IGgubGFuZSA9PT0gMCA/IC0xIDogaC5sYW5lID09PSAyID8gMSA6IE1hdGgucmFuZG9tKCkgPCAwLjUgPyAtMSA6IDE7XG4gICAgaC5zbWFzaFZ4ID0gZGlyICogKDEwICsgTWF0aC5yYW5kb20oKSAqIDYpO1xuICAgIGguc21hc2hWeSA9IDEwICsgTWF0aC5yYW5kb20oKSAqIDU7XG4gICAgaC5zbWFzaFZ6ID0gLTI2O1xuICAgIGguc21hc2hTcGluID0gKE1hdGgucmFuZG9tKCkgLSAwLjUpICogMTQ7XG4gICAgdGhpcy5zcGF3bkJ1cnN0KExBTkVfWFtoLmxhbmVdLCAxLjUsIGgueiwgMHhmZmI4MjQsIDIyLCAxLjQpO1xuICB9XG5cbiAgcHVibGljIHVwZGF0ZShkdDogbnVtYmVyLCBzcGVlZDogbnVtYmVyLCB0aW1lOiBudW1iZXIpOiB2b2lkIHtcbiAgICAvLyBBZHZhbmNlIHNwYXduIGN1cnNvciB0b3dhcmQgcGxheWVyXG4gICAgdGhpcy5zcGF3bkN1cnNvclogKz0gc3BlZWQgKiBkdDtcbiAgICB3aGlsZSAodGhpcy5zcGF3bkN1cnNvclogPiAtMTg1KSB7XG4gICAgICB0aGlzLnNwYXduTmV4dFdhdmUoKTtcbiAgICB9XG5cbiAgICAvLyBQdWxzZSBwYXRyb2wgbGFzZXIgbWF0ZXJpYWxcbiAgICB0aGlzLmxhc2VyTWF0LmVtaXNzaXZlSW50ZW5zaXR5ID0gMi44ICsgTWF0aC5zaW4odGltZSAqIDE4KSAqIDAuODtcblxuICAgIC8vIE1vdmUgJiByZWN5Y2xlIGhhemFyZHNcbiAgICBmb3IgKGxldCBpID0gdGhpcy5oYXphcmRzLmxlbmd0aCAtIDE7IGkgPj0gMDsgaS0tKSB7XG4gICAgICBjb25zdCBoID0gdGhpcy5oYXphcmRzW2ldO1xuICAgICAgaWYgKGguc21hc2hlZCkge1xuICAgICAgICBoLnNtYXNoVnkgLT0gMjggKiBkdDtcbiAgICAgICAgaC5tZXNoLnBvc2l0aW9uLnggKz0gaC5zbWFzaFZ4ICogZHQ7XG4gICAgICAgIGgubWVzaC5wb3NpdGlvbi55ICs9IGguc21hc2hWeSAqIGR0O1xuICAgICAgICBoLm1lc2gucG9zaXRpb24ueiArPSAoaC5zbWFzaFZ6ICsgc3BlZWQpICogZHQ7XG4gICAgICAgIGgubWVzaC5yb3RhdGlvbi54ICs9IGguc21hc2hTcGluICogZHQ7XG4gICAgICAgIGgubWVzaC5yb3RhdGlvbi56ICs9IGguc21hc2hTcGluICogMC43ICogZHQ7XG4gICAgICAgIGgueiA9IGgubWVzaC5wb3NpdGlvbi56O1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgaC56ICs9IChzcGVlZCArIGguZXh0cmFTcGVlZCkgKiBkdDtcbiAgICAgICAgaC5tZXNoLnBvc2l0aW9uLnogPSBoLno7XG4gICAgICB9XG5cbiAgICAgIGlmIChoLnogPiAyNCB8fCBoLm1lc2gucG9zaXRpb24ueSA8IC0xNSkge1xuICAgICAgICB0aGlzLmdyb3VwLnJlbW92ZShoLm1lc2gpO1xuICAgICAgICB0aGlzLmhhemFyZHMuc3BsaWNlKGksIDEpO1xuICAgICAgfVxuICAgIH1cblxuICAgIC8vIE1vdmUsIGFuaW1hdGUgJiByZWN5Y2xlIGNvbGxlY3RpYmxlc1xuICAgIGZvciAobGV0IGkgPSB0aGlzLmNvbGxlY3RpYmxlcy5sZW5ndGggLSAxOyBpID49IDA7IGktLSkge1xuICAgICAgY29uc3QgYyA9IHRoaXMuY29sbGVjdGlibGVzW2ldO1xuICAgICAgYy56ICs9IHNwZWVkICogZHQ7XG4gICAgICBjLm1lc2gucG9zaXRpb24ueiA9IGMuejtcbiAgICAgIGMubWVzaC5wb3NpdGlvbi55ID0gYy55ICsgTWF0aC5zaW4odGltZSAqIDQuMiArIGMucGhhc2UpICogMC4xNDtcbiAgICAgIGMubWVzaC5yb3RhdGlvbi55ICs9IChjLmtpbmQgPT09ICduaXRybycgPyAzLjIgOiAyLjYpICogZHQ7XG5cbiAgICAgIGlmIChjLmNvbGxlY3RlZCB8fCBjLnogPiAxNCkge1xuICAgICAgICB0aGlzLmdyb3VwLnJlbW92ZShjLm1lc2gpO1xuICAgICAgICB0aGlzLmNvbGxlY3RpYmxlcy5zcGxpY2UoaSwgMSk7XG4gICAgICB9XG4gICAgfVxuXG4gICAgLy8gVXBkYXRlIHBvb2xlZCBwYXJ0aWNsZXNcbiAgICBsZXQgYW55RGlydHkgPSBmYWxzZTtcbiAgICBmb3IgKGxldCBpID0gMDsgaSA8IHRoaXMuTUFYX1BBUlRJQ0xFUzsgaSsrKSB7XG4gICAgICBjb25zdCBwID0gdGhpcy5wYXJ0aWNsZXNbaV07XG4gICAgICBpZiAoIXAuYWN0aXZlKSBjb250aW51ZTtcbiAgICAgIGFueURpcnR5ID0gdHJ1ZTtcbiAgICAgIHAubGlmZSAtPSBkdDtcbiAgICAgIGlmIChwLmxpZmUgPD0gMCkge1xuICAgICAgICBwLmFjdGl2ZSA9IGZhbHNlO1xuICAgICAgICB0aGlzLmR1bW15LnBvc2l0aW9uLnNldCgwLCAtNTAsIDApO1xuICAgICAgICB0aGlzLmR1bW15LnNjYWxlLnNldFNjYWxhcigwLjAwMSk7XG4gICAgICAgIHRoaXMuZHVtbXkudXBkYXRlTWF0cml4KCk7XG4gICAgICAgIHRoaXMucGFydGljbGVNZXNoLnNldE1hdHJpeEF0KGksIHRoaXMuZHVtbXkubWF0cml4KTtcbiAgICAgICAgY29udGludWU7XG4gICAgICB9XG4gICAgICBwLnZ5IC09IDE4ICogZHQ7XG4gICAgICBwLnggKz0gcC52eCAqIGR0O1xuICAgICAgcC55ICs9IHAudnkgKiBkdDtcbiAgICAgIHAueiArPSAocC52eiArIHNwZWVkICogMC40KSAqIGR0O1xuICAgICAgY29uc3QgZnJhYyA9IHAubGlmZSAvIHAubWF4TGlmZTtcbiAgICAgIHRoaXMuZHVtbXkucG9zaXRpb24uc2V0KHAueCwgcC55LCBwLnopO1xuICAgICAgdGhpcy5kdW1teS5yb3RhdGlvbi5zZXQocC5saWZlICogOCwgcC5saWZlICogNiwgMCk7XG4gICAgICB0aGlzLmR1bW15LnNjYWxlLnNldFNjYWxhcihwLnNjYWxlICogZnJhYyk7XG4gICAgICB0aGlzLmR1bW15LnVwZGF0ZU1hdHJpeCgpO1xuICAgICAgdGhpcy5wYXJ0aWNsZU1lc2guc2V0TWF0cml4QXQoaSwgdGhpcy5kdW1teS5tYXRyaXgpO1xuICAgIH1cbiAgICBpZiAoYW55RGlydHkpIHtcbiAgICAgIHRoaXMucGFydGljbGVNZXNoLmluc3RhbmNlTWF0cml4Lm5lZWRzVXBkYXRlID0gdHJ1ZTtcbiAgICB9XG4gIH1cbn1cbiIsICJleHBvcnQgdHlwZSBJbnB1dEFjdGlvbiA9ICdsZWZ0JyB8ICdyaWdodCcgfCAnanVtcCcgfCAnc2xpZGUnIHwgJ3BhdXNlJyB8ICdtdXRlJyB8ICdjb25maXJtJztcblxuZXhwb3J0IGludGVyZmFjZSBJbnB1dENhbGxiYWNrcyB7XG4gIG9uQWN0aW9uKGFjdGlvbjogSW5wdXRBY3Rpb24pOiB2b2lkO1xuICBvblVzZXJHZXN0dXJlKCk6IHZvaWQ7XG59XG5cbmV4cG9ydCBjbGFzcyBJbnB1dENvbnRyb2xsZXIge1xuICBwcml2YXRlIGNhbGxiYWNrczogSW5wdXRDYWxsYmFja3M7XG4gIHByaXZhdGUgdGFyZ2V0RWw6IEhUTUxFbGVtZW50O1xuICBwcml2YXRlIHBvaW50ZXJBY3RpdmUgPSBmYWxzZTtcbiAgcHJpdmF0ZSBzdGFydFggPSAwO1xuICBwcml2YXRlIHN0YXJ0WSA9IDA7XG4gIHByaXZhdGUgc3dpcGVkID0gZmFsc2U7XG4gIHByaXZhdGUgcmVhZG9ubHkgU1dJUEVfVEhSRVNIT0xEID0gMjg7XG5cbiAgLy8gR2FtZXBhZCBlZGdlLWRldGVjdGlvbiBzdGF0ZVxuICBwcml2YXRlIGdwUHJldiA9IHsgbGVmdDogZmFsc2UsIHJpZ2h0OiBmYWxzZSwganVtcDogZmFsc2UsIHNsaWRlOiBmYWxzZSwgcGF1c2U6IGZhbHNlIH07XG5cbiAgY29uc3RydWN0b3IodGFyZ2V0RWw6IEhUTUxFbGVtZW50LCBjYWxsYmFja3M6IElucHV0Q2FsbGJhY2tzKSB7XG4gICAgdGhpcy50YXJnZXRFbCA9IHRhcmdldEVsO1xuICAgIHRoaXMuY2FsbGJhY2tzID0gY2FsbGJhY2tzO1xuXG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ2tleWRvd24nLCB0aGlzLmhhbmRsZUtleURvd24sIHsgcGFzc2l2ZTogZmFsc2UgfSk7XG4gICAgdGFyZ2V0RWwuYWRkRXZlbnRMaXN0ZW5lcigncG9pbnRlcmRvd24nLCB0aGlzLmhhbmRsZVBvaW50ZXJEb3duKTtcbiAgICB0YXJnZXRFbC5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVybW92ZScsIHRoaXMuaGFuZGxlUG9pbnRlck1vdmUpO1xuICAgIHdpbmRvdy5hZGRFdmVudExpc3RlbmVyKCdwb2ludGVydXAnLCB0aGlzLmhhbmRsZVBvaW50ZXJVcCk7XG4gICAgd2luZG93LmFkZEV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJjYW5jZWwnLCB0aGlzLmhhbmRsZVBvaW50ZXJVcCk7XG4gIH1cblxuICBwcml2YXRlIGhhbmRsZUtleURvd24gPSAoZTogS2V5Ym9hcmRFdmVudCk6IHZvaWQgPT4ge1xuICAgIHRoaXMuY2FsbGJhY2tzLm9uVXNlckdlc3R1cmUoKTtcbiAgICBpZiAoZS5yZXBlYXQpIHJldHVybjtcblxuICAgIHN3aXRjaCAoZS5jb2RlKSB7XG4gICAgICBjYXNlICdBcnJvd0xlZnQnOlxuICAgICAgY2FzZSAnS2V5QSc6XG4gICAgICAgIGUucHJldmVudERlZmF1bHQoKTtcbiAgICAgICAgdGhpcy5jYWxsYmFja3Mub25BY3Rpb24oJ2xlZnQnKTtcbiAgICAgICAgYnJlYWs7XG4gICAgICBjYXNlICdBcnJvd1JpZ2h0JzpcbiAgICAgIGNhc2UgJ0tleUQnOlxuICAgICAgICBlLnByZXZlbnREZWZhdWx0KCk7XG4gICAgICAgIHRoaXMuY2FsbGJhY2tzLm9uQWN0aW9uKCdyaWdodCcpO1xuICAgICAgICBicmVhaztcbiAgICAgIGNhc2UgJ0Fycm93VXAnOlxuICAgICAgY2FzZSAnS2V5Vyc6XG4gICAgICAgIGUucHJldmVudERlZmF1bHQoKTtcbiAgICAgICAgdGhpcy5jYWxsYmFja3Mub25BY3Rpb24oJ2p1bXAnKTtcbiAgICAgICAgYnJlYWs7XG4gICAgICBjYXNlICdTcGFjZSc6XG4gICAgICAgIGUucHJldmVudERlZmF1bHQoKTtcbiAgICAgICAgdGhpcy5jYWxsYmFja3Mub25BY3Rpb24oJ2NvbmZpcm0nKTtcbiAgICAgICAgdGhpcy5jYWxsYmFja3Mub25BY3Rpb24oJ2p1bXAnKTtcbiAgICAgICAgYnJlYWs7XG4gICAgICBjYXNlICdBcnJvd0Rvd24nOlxuICAgICAgY2FzZSAnS2V5Uyc6XG4gICAgICAgIGUucHJldmVudERlZmF1bHQoKTtcbiAgICAgICAgdGhpcy5jYWxsYmFja3Mub25BY3Rpb24oJ3NsaWRlJyk7XG4gICAgICAgIGJyZWFrO1xuICAgICAgY2FzZSAnRXNjYXBlJzpcbiAgICAgIGNhc2UgJ0tleVAnOlxuICAgICAgICBlLnByZXZlbnREZWZhdWx0KCk7XG4gICAgICAgIHRoaXMuY2FsbGJhY2tzLm9uQWN0aW9uKCdwYXVzZScpO1xuICAgICAgICBicmVhaztcbiAgICAgIGNhc2UgJ0tleU0nOlxuICAgICAgICBlLnByZXZlbnREZWZhdWx0KCk7XG4gICAgICAgIHRoaXMuY2FsbGJhY2tzLm9uQWN0aW9uKCdtdXRlJyk7XG4gICAgICAgIGJyZWFrO1xuICAgICAgY2FzZSAnRW50ZXInOlxuICAgICAgICB0aGlzLmNhbGxiYWNrcy5vbkFjdGlvbignY29uZmlybScpO1xuICAgICAgICBicmVhaztcbiAgICB9XG4gIH07XG5cbiAgcHJpdmF0ZSBoYW5kbGVQb2ludGVyRG93biA9IChlOiBQb2ludGVyRXZlbnQpOiB2b2lkID0+IHtcbiAgICB0aGlzLmNhbGxiYWNrcy5vblVzZXJHZXN0dXJlKCk7XG4gICAgdGhpcy5wb2ludGVyQWN0aXZlID0gdHJ1ZTtcbiAgICB0aGlzLnN3aXBlZCA9IGZhbHNlO1xuICAgIHRoaXMuc3RhcnRYID0gZS5jbGllbnRYO1xuICAgIHRoaXMuc3RhcnRZID0gZS5jbGllbnRZO1xuICB9O1xuXG4gIHByaXZhdGUgaGFuZGxlUG9pbnRlck1vdmUgPSAoZTogUG9pbnRlckV2ZW50KTogdm9pZCA9PiB7XG4gICAgaWYgKCF0aGlzLnBvaW50ZXJBY3RpdmUgfHwgdGhpcy5zd2lwZWQpIHJldHVybjtcbiAgICBjb25zdCBkeCA9IGUuY2xpZW50WCAtIHRoaXMuc3RhcnRYO1xuICAgIGNvbnN0IGR5ID0gZS5jbGllbnRZIC0gdGhpcy5zdGFydFk7XG4gICAgY29uc3QgYWR4ID0gTWF0aC5hYnMoZHgpO1xuICAgIGNvbnN0IGFkeSA9IE1hdGguYWJzKGR5KTtcblxuICAgIGlmIChhZHggPCB0aGlzLlNXSVBFX1RIUkVTSE9MRCAmJiBhZHkgPCB0aGlzLlNXSVBFX1RIUkVTSE9MRCkgcmV0dXJuO1xuXG4gICAgdGhpcy5zd2lwZWQgPSB0cnVlO1xuICAgIGlmIChhZHggPiBhZHkpIHtcbiAgICAgIHRoaXMuY2FsbGJhY2tzLm9uQWN0aW9uKGR4ID4gMCA/ICdyaWdodCcgOiAnbGVmdCcpO1xuICAgIH0gZWxzZSB7XG4gICAgICB0aGlzLmNhbGxiYWNrcy5vbkFjdGlvbihkeSA8IDAgPyAnanVtcCcgOiAnc2xpZGUnKTtcbiAgICB9XG4gIH07XG5cbiAgcHJpdmF0ZSBoYW5kbGVQb2ludGVyVXAgPSAoKTogdm9pZCA9PiB7XG4gICAgdGhpcy5wb2ludGVyQWN0aXZlID0gZmFsc2U7XG4gICAgdGhpcy5zd2lwZWQgPSBmYWxzZTtcbiAgfTtcblxuICBwdWJsaWMgcG9sbEdhbWVwYWQoKTogdm9pZCB7XG4gICAgY29uc3QgcGFkcyA9IG5hdmlnYXRvci5nZXRHYW1lcGFkcyA/IG5hdmlnYXRvci5nZXRHYW1lcGFkcygpIDogW107XG4gICAgY29uc3QgcGFkID0gcGFkc1swXTtcbiAgICBpZiAoIXBhZCkgcmV0dXJuO1xuXG4gICAgY29uc3QgYXggPSBwYWQuYXhlc1swXSA/PyAwO1xuICAgIGNvbnN0IGF5ID0gcGFkLmF4ZXNbMV0gPz8gMDtcbiAgICBjb25zdCBsZWZ0ID0gYXggPCAtMC41IHx8IEJvb2xlYW4ocGFkLmJ1dHRvbnNbMTRdPy5wcmVzc2VkKTtcbiAgICBjb25zdCByaWdodCA9IGF4ID4gMC41IHx8IEJvb2xlYW4ocGFkLmJ1dHRvbnNbMTVdPy5wcmVzc2VkKTtcbiAgICBjb25zdCBqdW1wID0gYXkgPCAtMC41IHx8IEJvb2xlYW4ocGFkLmJ1dHRvbnNbMF0/LnByZXNzZWQpIHx8IEJvb2xlYW4ocGFkLmJ1dHRvbnNbMTJdPy5wcmVzc2VkKTtcbiAgICBjb25zdCBzbGlkZSA9IGF5ID4gMC41IHx8IEJvb2xlYW4ocGFkLmJ1dHRvbnNbMV0/LnByZXNzZWQpIHx8IEJvb2xlYW4ocGFkLmJ1dHRvbnNbMTNdPy5wcmVzc2VkKTtcbiAgICBjb25zdCBwYXVzZSA9IEJvb2xlYW4ocGFkLmJ1dHRvbnNbOV0/LnByZXNzZWQpO1xuXG4gICAgaWYgKGxlZnQgJiYgIXRoaXMuZ3BQcmV2LmxlZnQpIHRoaXMuY2FsbGJhY2tzLm9uQWN0aW9uKCdsZWZ0Jyk7XG4gICAgaWYgKHJpZ2h0ICYmICF0aGlzLmdwUHJldi5yaWdodCkgdGhpcy5jYWxsYmFja3Mub25BY3Rpb24oJ3JpZ2h0Jyk7XG4gICAgaWYgKGp1bXAgJiYgIXRoaXMuZ3BQcmV2Lmp1bXApIHRoaXMuY2FsbGJhY2tzLm9uQWN0aW9uKCdqdW1wJyk7XG4gICAgaWYgKHNsaWRlICYmICF0aGlzLmdwUHJldi5zbGlkZSkgdGhpcy5jYWxsYmFja3Mub25BY3Rpb24oJ3NsaWRlJyk7XG4gICAgaWYgKHBhdXNlICYmICF0aGlzLmdwUHJldi5wYXVzZSkgdGhpcy5jYWxsYmFja3Mub25BY3Rpb24oJ3BhdXNlJyk7XG5cbiAgICB0aGlzLmdwUHJldiA9IHsgbGVmdCwgcmlnaHQsIGp1bXAsIHNsaWRlLCBwYXVzZSB9O1xuICB9XG5cbiAgcHVibGljIGRpc3Bvc2UoKTogdm9pZCB7XG4gICAgd2luZG93LnJlbW92ZUV2ZW50TGlzdGVuZXIoJ2tleWRvd24nLCB0aGlzLmhhbmRsZUtleURvd24pO1xuICAgIHRoaXMudGFyZ2V0RWwucmVtb3ZlRXZlbnRMaXN0ZW5lcigncG9pbnRlcmRvd24nLCB0aGlzLmhhbmRsZVBvaW50ZXJEb3duKTtcbiAgICB0aGlzLnRhcmdldEVsLnJlbW92ZUV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJtb3ZlJywgdGhpcy5oYW5kbGVQb2ludGVyTW92ZSk7XG4gICAgd2luZG93LnJlbW92ZUV2ZW50TGlzdGVuZXIoJ3BvaW50ZXJ1cCcsIHRoaXMuaGFuZGxlUG9pbnRlclVwKTtcbiAgICB3aW5kb3cucmVtb3ZlRXZlbnRMaXN0ZW5lcigncG9pbnRlcmNhbmNlbCcsIHRoaXMuaGFuZGxlUG9pbnRlclVwKTtcbiAgfVxufVxuIiwgImltcG9ydCAqIGFzIFRIUkVFIGZyb20gJ3RocmVlJztcbmltcG9ydCB0eXBlIHsgRWZmZWN0Q29tcG9zZXIgfSBmcm9tICd0aHJlZS9hZGRvbnMvcG9zdHByb2Nlc3NpbmcvRWZmZWN0Q29tcG9zZXIuanMnO1xuXG5leHBvcnQgaW50ZXJmYWNlIFdhcm11cE9wdGlvbnMge1xuICByZW5kZXJlcjogVEhSRUUuV2ViR0xSZW5kZXJlcjtcbiAgc2NlbmU6IFRIUkVFLlNjZW5lO1xuICBjYW1lcmE6IFRIUkVFLkNhbWVyYTtcbiAgY29tcG9zZXI/OiBFZmZlY3RDb21wb3NlcjtcbiAgZGVmZXJyZWRPYmplY3RzPzogVEhSRUUuT2JqZWN0M0RbXTtcbiAgdGV4dHVyZXM/OiBUSFJFRS5UZXh0dXJlW107XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiB3YXJtdXBTaGFkZXJzKHtcbiAgcmVuZGVyZXIsXG4gIHNjZW5lLFxuICBjYW1lcmEsXG4gIGNvbXBvc2VyLFxuICBkZWZlcnJlZE9iamVjdHMgPSBbXSxcbiAgdGV4dHVyZXMgPSBbXSxcbn06IFdhcm11cE9wdGlvbnMpOiBQcm9taXNlPHZvaWQ+IHtcbiAgY29uc3Qgc2F2ZWRTdGF0ZTogQXJyYXk8e1xuICAgIG9iajogVEhSRUUuT2JqZWN0M0Q7XG4gICAgdmlzaWJsZTogYm9vbGVhbjtcbiAgICBmcnVzdHVtQ3VsbGVkOiBib29sZWFuO1xuICB9PiA9IFtdO1xuXG4gIGNvbnN0IGxpdmVWaXNpYmxlTGlnaHRzID0gbmV3IFNldDxUSFJFRS5MaWdodD4oKTtcbiAgc2NlbmUudHJhdmVyc2VWaXNpYmxlKChvYmopID0+IHtcbiAgICBpZiAob2JqIGluc3RhbmNlb2YgVEhSRUUuTGlnaHQpIGxpdmVWaXNpYmxlTGlnaHRzLmFkZChvYmopO1xuICB9KTtcblxuICBjb25zdCBzdGFnaW5nR3JvdXAgPSBuZXcgVEhSRUUuR3JvdXAoKTtcbiAgc3RhZ2luZ0dyb3VwLm5hbWUgPSAnX1NoYWRlcldhcm11cFN0YWdpbmcnO1xuICBmb3IgKGNvbnN0IG9iaiBvZiBkZWZlcnJlZE9iamVjdHMpIHtcbiAgICBpZiAoIW9iai5wYXJlbnQpIHN0YWdpbmdHcm91cC5hZGQob2JqKTtcbiAgfVxuICBpZiAoc3RhZ2luZ0dyb3VwLmNoaWxkcmVuLmxlbmd0aCA+IDApIHNjZW5lLmFkZChzdGFnaW5nR3JvdXApO1xuXG4gIGNvbnN0IHByZXZUYXJnZXQgPSByZW5kZXJlci5nZXRSZW5kZXJUYXJnZXQoKTtcbiAgY29uc3QgdXNlc09mZnNjcmVlblBhc3MgPVxuICAgIGNvbXBvc2VyICE9PSB1bmRlZmluZWQgJiZcbiAgICBjb21wb3Nlci5wYXNzZXMuZmlsdGVyKChwYXNzKSA9PiBwYXNzLmVuYWJsZWQpLmxlbmd0aCA+IDE7XG5cbiAgdHJ5IHtcbiAgICBzY2VuZS50cmF2ZXJzZSgob2JqKSA9PiB7XG4gICAgICBpZiAob2JqIGluc3RhbmNlb2YgVEhSRUUuTGlnaHQpIHtcbiAgICAgICAgaWYgKG9iai52aXNpYmxlICYmICFsaXZlVmlzaWJsZUxpZ2h0cy5oYXMob2JqKSkge1xuICAgICAgICAgIHNhdmVkU3RhdGUucHVzaCh7XG4gICAgICAgICAgICBvYmosXG4gICAgICAgICAgICB2aXNpYmxlOiBvYmoudmlzaWJsZSxcbiAgICAgICAgICAgIGZydXN0dW1DdWxsZWQ6IG9iai5mcnVzdHVtQ3VsbGVkLFxuICAgICAgICAgIH0pO1xuICAgICAgICAgIG9iai52aXNpYmxlID0gZmFsc2U7XG4gICAgICAgIH1cbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgICAgaWYgKG9iaiBpbnN0YW5jZW9mIFRIUkVFLkNhbWVyYSkgcmV0dXJuO1xuICAgICAgaWYgKCFvYmoudmlzaWJsZSB8fCBvYmouZnJ1c3R1bUN1bGxlZCkge1xuICAgICAgICBzYXZlZFN0YXRlLnB1c2goe1xuICAgICAgICAgIG9iaixcbiAgICAgICAgICB2aXNpYmxlOiBvYmoudmlzaWJsZSxcbiAgICAgICAgICBmcnVzdHVtQ3VsbGVkOiBvYmouZnJ1c3R1bUN1bGxlZCxcbiAgICAgICAgfSk7XG4gICAgICAgIG9iai52aXNpYmxlID0gdHJ1ZTtcbiAgICAgICAgb2JqLmZydXN0dW1DdWxsZWQgPSBmYWxzZTtcbiAgICAgIH1cbiAgICB9KTtcblxuICAgIGZvciAoY29uc3QgdGV4IG9mIHRleHR1cmVzKSByZW5kZXJlci5pbml0VGV4dHVyZSh0ZXgpO1xuXG4gICAgaWYgKHVzZXNPZmZzY3JlZW5QYXNzICYmIGNvbXBvc2VyKSB7XG4gICAgICByZW5kZXJlci5zZXRSZW5kZXJUYXJnZXQoY29tcG9zZXIucmVhZEJ1ZmZlcik7XG4gICAgfVxuICAgIGF3YWl0IHJlbmRlcmVyLmNvbXBpbGVBc3luYyhzY2VuZSwgY2FtZXJhKTtcbiAgICBpZiAodXNlc09mZnNjcmVlblBhc3MpIHJlbmRlcmVyLnNldFJlbmRlclRhcmdldChwcmV2VGFyZ2V0KTtcblxuICAgIGlmIChjb21wb3NlcikgY29tcG9zZXIucmVuZGVyKCk7XG4gICAgZWxzZSByZW5kZXJlci5yZW5kZXIoc2NlbmUsIGNhbWVyYSk7XG5cbiAgICBhd2FpdCBuZXcgUHJvbWlzZTx2b2lkPigocmVzb2x2ZSkgPT4gcmVxdWVzdEFuaW1hdGlvbkZyYW1lKCgpID0+IHJlc29sdmUoKSkpO1xuICB9IGZpbmFsbHkge1xuICAgIGlmICh1c2VzT2Zmc2NyZWVuUGFzcykgcmVuZGVyZXIuc2V0UmVuZGVyVGFyZ2V0KHByZXZUYXJnZXQpO1xuICAgIGZvciAoY29uc3QgZW50cnkgb2Ygc2F2ZWRTdGF0ZSkge1xuICAgICAgZW50cnkub2JqLnZpc2libGUgPSBlbnRyeS52aXNpYmxlO1xuICAgICAgZW50cnkub2JqLmZydXN0dW1DdWxsZWQgPSBlbnRyeS5mcnVzdHVtQ3VsbGVkO1xuICAgIH1cbiAgICBpZiAoc3RhZ2luZ0dyb3VwLnBhcmVudCkge1xuICAgICAgZm9yIChjb25zdCBjaGlsZCBvZiBbLi4uc3RhZ2luZ0dyb3VwLmNoaWxkcmVuXSkgc3RhZ2luZ0dyb3VwLnJlbW92ZShjaGlsZCk7XG4gICAgICBzY2VuZS5yZW1vdmUoc3RhZ2luZ0dyb3VwKTtcbiAgICB9XG4gIH1cbn1cbiIsICJpbXBvcnQgeyBsb2FkQWxsQXNzZXRzIH0gZnJvbSAnLi9hc3NldHMnO1xuaW1wb3J0IHsgTmVvblJhaWxHYW1lIH0gZnJvbSAnLi9nYW1lJztcblxuYXN5bmMgZnVuY3Rpb24gYm9vdHN0cmFwKCk6IFByb21pc2U8dm9pZD4ge1xuICBjb25zdCBjYW52YXMgPSBkb2N1bWVudC5nZXRFbGVtZW50QnlJZCgnZ2FtZS1jYW52YXMnKSBhcyBIVE1MQ2FudmFzRWxlbWVudCB8IG51bGw7XG4gIGlmICghY2FudmFzKSB7XG4gICAgdGhyb3cgbmV3IEVycm9yKCdNaXNzaW5nICNnYW1lLWNhbnZhcyBlbGVtZW50Jyk7XG4gIH1cblxuICAvLyBXYWl0IGZvciBidW5kbGVkIE9GTCBmb250cyAobm9uLWJsb2NraW5nIGZhbGxiYWNrIGlmIGZvbnRzIHRha2UgbG9uZylcbiAgYXdhaXQgUHJvbWlzZS5yYWNlKFtcbiAgICBkb2N1bWVudC5mb250cy5yZWFkeSxcbiAgICBuZXcgUHJvbWlzZSgocmVzb2x2ZSkgPT4gc2V0VGltZW91dChyZXNvbHZlLCAxNTAwKSksXG4gIF0pO1xuXG4gIGNvbnN0IGFzc2V0cyA9IGF3YWl0IGxvYWRBbGxBc3NldHMoKTtcbiAgY29uc3QgZ2FtZSA9IG5ldyBOZW9uUmFpbEdhbWUoY2FudmFzLCBhc3NldHMpO1xuICBhd2FpdCBnYW1lLmluaXQoKTtcbn1cblxuYm9vdHN0cmFwKCkuY2F0Y2goKGVycikgPT4ge1xuICBjb25zb2xlLmVycm9yKCdOZW9uIFJhaWwgUnVubmVyIGJvb3RzdHJhcCBmYWlsZWQ6JywgZXJyKTtcbiAgY29uc3QgZ2F0ZSA9IGRvY3VtZW50LmdldEVsZW1lbnRCeUlkKCdsb2FkaW5nLWdhdGUnKTtcbiAgaWYgKGdhdGUpIHtcbiAgICBnYXRlLnRleHRDb250ZW50ID0gJ0ZBSUxFRCBUTyBJTklUSUFMSVpFIFx1MjAxNCBQTEVBU0UgUkVMT0FEJztcbiAgfVxufSk7XG4iXSwKICAibWFwcGluZ3MiOiAiO0FBQUEsWUFBWSxXQUFXO0FBQ3ZCLFNBQVMsa0JBQWtCOzs7QUMyRDNCLElBQU0sMEJBQTBCO0FBR2hDLElBQU0sbUJBQW1CLG9CQUFJLFFBQTJCO0FBRXhELFNBQVMsZ0JBQThDO0FBQ3JELFNBQVEsV0FBK0M7QUFDekQ7QUFFQSxTQUFTLGdCQUNQLFNBQ0EsSUFDWTtBQUNaLE1BQUksaUJBQWlCLElBQUksT0FBTyxHQUFHO0FBQ2pDLFdBQU8sUUFBUSxPQUFPLElBQUksTUFBTSx3QkFBd0IsQ0FBQztBQUFBLEVBQzNEO0FBQ0EsU0FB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YUFBUyxvQkFBb0Isb0JBQW9CLEtBQUssc0JBQXNCO0FBQzVFLFNBQUssTUFBTSxRQUFRO0FBQ25CLFNBQUssTUFBTSxRQUFRO0FBQ25CLFNBQUssT0FBTyxNQUFNLFFBQVE7QUFDMUIsU0FBSyxTQUFTLFFBQVE7QUFBQSxFQUN4QjtBQUNGOzs7QU9uc0JBLGVBQWUsWUFBMkI7QUFDeEMsUUFBTSxTQUFTLFNBQVMsZUFBZSxhQUFhO0FBQ3BELE1BQUksQ0FBQyxRQUFRO0FBQ1gsVUFBTSxJQUFJLE1BQU0sOEJBQThCO0FBQUEsRUFDaEQ7QUFHQSxRQUFNLFFBQVEsS0FBSztBQUFBLElBQ2pCLFNBQVMsTUFBTTtBQUFBLElBQ2YsSUFBSSxRQUFRLENBQUMsWUFBWSxXQUFXLFNBQVMsSUFBSSxDQUFDO0FBQUEsRUFDcEQsQ0FBQztBQUVELFFBQU0sU0FBUyxNQUFNLGNBQWM7QUFDbkMsUUFBTSxPQUFPLElBQUksYUFBYSxRQUFRLE1BQU07QUFDNUMsUUFBTSxLQUFLLEtBQUs7QUFDbEI7QUFFQSxVQUFVLEVBQUUsTUFBTSxDQUFDLFFBQVE7QUFDekIsVUFBUSxNQUFNLHNDQUFzQyxHQUFHO0FBQ3ZELFFBQU0sT0FBTyxTQUFTLGVBQWUsY0FBYztBQUNuRCxNQUFJLE1BQU07QUFDUixTQUFLLGNBQWM7QUFBQSxFQUNyQjtBQUNGLENBQUM7IiwKICAibmFtZXMiOiBbIlRIUkVFIiwgIlRIUkVFIiwgIlRIUkVFIiwgIlRIUkVFIiwgIlRIUkVFIl0KfQo=
