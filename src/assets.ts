import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { createAudio, type AudioManager } from '@pillowfort/web-kit/audio';

export interface LoadedModels {
  courier: THREE.Group;
  train: THREE.Group;
  trainRamp: THREE.Group;
  pursuitDrone: THREE.Group;
  patrolDrone: THREE.Group;
  barrierLow: THREE.Group;
  barrierHigh: THREE.Group;
  shard: THREE.Group;
  nitroCell: THREE.Group;
}

export interface LoadedAssets {
  models: LoadedModels;
  textures: {
    trackAlbedo: THREE.Texture;
    tunnelWallAlbedo: THREE.Texture;
  };
  audio: AudioManager;
}

function loadGlb(loader: GLTFLoader, url: string, castShadow: boolean, receiveShadow: boolean): Promise<THREE.Group> {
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
      undefined,
      (err) => reject(new Error(`Failed to load ${url}: ${String(err)}`))
    );
  });
}

function loadTexture(loader: THREE.TextureLoader, url: string, repeatX: number, repeatY: number): Promise<THREE.Texture> {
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
      undefined,
      (err) => reject(new Error(`Failed to load texture ${url}: ${String(err)}`))
    );
  });
}

export async function loadAllAssets(): Promise<LoadedAssets> {
  const gltfLoader = new GLTFLoader();
  const texLoader = new THREE.TextureLoader();

  const audio = createAudio({
    bgmVolume: 0.42,
    sfxVolume: 0.72,
    muteStorageKey: 'neon_rail_runner_muted',
    defaultSfxMinGapMs: 40,
  });

  // Start audio loading alongside 3D models & textures
  const audioPromise = audio.load({
    bgm: 'assets/audio/bgm_cyberpunk.mp3',
    lane: 'assets/audio/sfx_lane.wav',
    jump: 'assets/audio/sfx_jump.wav',
    slide: 'assets/audio/sfx_slide.wav',
    shard: 'assets/audio/sfx_shard.wav',
    nitro: 'assets/audio/sfx_nitro.wav',
    smash: 'assets/audio/sfx_smash.wav',
    stumble: 'assets/audio/sfx_stumble.wav',
    laser: 'assets/audio/sfx_laser.wav',
    gameover: 'assets/audio/sfx_gameover.wav',
    ui: 'assets/audio/sfx_ui.wav',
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
    tunnelWallAlbedo,
  ] = await Promise.all([
    loadGlb(gltfLoader, 'assets/models/courier.glb', true, true),
    loadGlb(gltfLoader, 'assets/models/train.glb', true, true),
    loadGlb(gltfLoader, 'assets/models/train_ramp.glb', true, true),
    loadGlb(gltfLoader, 'assets/models/pursuit_drone.glb', false, false),
    loadGlb(gltfLoader, 'assets/models/patrol_drone.glb', false, false),
    loadGlb(gltfLoader, 'assets/models/barrier_low.glb', true, true),
    loadGlb(gltfLoader, 'assets/models/barrier_high.glb', true, true),
    loadGlb(gltfLoader, 'assets/models/shard.glb', false, false),
    loadGlb(gltfLoader, 'assets/models/nitro_cell.glb', false, false),
    loadTexture(texLoader, 'assets/textures/track_albedo.png', 3, 4),
    loadTexture(texLoader, 'assets/textures/tunnel_wall_albedo.png', 3, 1.5),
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
      nitroCell,
    },
    textures: {
      trackAlbedo,
      tunnelWallAlbedo,
    },
    audio,
  };
}
