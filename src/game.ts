import * as THREE from 'three';
import { Timer } from 'three/addons/misc/Timer.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { loadState, saveState } from '@pillowfort/web-kit/platform';

import {
  BASE_SPEED,
  LANE_X,
  MAX_SPEED,
  NITRO_BONUS_SPEED,
  NITRO_DURATION,
  TRAIN_ROOF_Y,
  type GameHandle,
  type GameScreen,
  type GameStateSnapshot,
} from './types';
import type { LoadedAssets } from './assets';
import { CyberpunkWorld } from './world';
import { PlayerController } from './player';
import { ObstacleManager } from './obstacles';
import { InputController, type InputAction } from './input';
import { warmupShaders } from './shaderWarmup';

export class NeonRailGame {
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly composer: EffectComposer;
  private readonly bloomPass: UnrealBloomPass;
  private readonly timer = new Timer();

  private readonly assets: LoadedAssets;
  private readonly world: CyberpunkWorld;
  private readonly player: PlayerController;
  private readonly obstacles: ObstacleManager;
  private readonly input: InputController;

  // Game state
  private screen: GameScreen = 'title';
  private score = 0;
  private highScore = 0;
  private distance = 0;
  private shards = 0;
  private shardStreak = 0;
  private combo = 1;
  private speed = BASE_SPEED;
  private elapsed = 0;
  private cause = '';
  private prevLane = 1;
  private audioStarted = false;
  private shakeTime = 0;
  private shakeMag = 0;
  private bannerTimer = 0;
  private simAccumulator = 0;
  private rafId = 0;
  private disposed = false;

  // UI elements
  private readonly elLoadingGate = document.getElementById('loading-gate')!;
  private readonly elHud = document.getElementById('hud')!;
  private readonly elTitle = document.getElementById('title-overlay')!;
  private readonly elPause = document.getElementById('pause-overlay')!;
  private readonly elGameOver = document.getElementById('gameover-overlay')!;
  private readonly elStartBtn = document.getElementById('start-btn') as HTMLButtonElement;
  private readonly elRestartBtn = document.getElementById('restart-btn') as HTMLButtonElement;
  private readonly elResumeBtn = document.getElementById('resume-btn') as HTMLButtonElement;
  private readonly elPauseRestartBtn = document.getElementById('pause-restart-btn') as HTMLButtonElement;
  private readonly elMuteBtn = document.getElementById('mute-btn') as HTMLButtonElement;
  private readonly elPauseBtn = document.getElementById('pause-btn') as HTMLButtonElement;

  private readonly elHudScore = document.getElementById('hud-score')!;
  private readonly elHudDist = document.getElementById('hud-dist')!;
  private readonly elHudShards = document.getElementById('hud-shards')!;
  private readonly elHudCombo = document.getElementById('hud-combo')!;
  private readonly elNitroWrap = document.getElementById('nitro-wrap')!;
  private readonly elNitroFill = document.getElementById('nitro-fill')!;
  private readonly elStatusBanner = document.getElementById('status-banner')!;
  private readonly elTitleBest = document.getElementById('title-best')!;
  private readonly elControlsHint = document.getElementById('controls-hint')!;
  private readonly elGoCause = document.getElementById('gameover-cause')!;
  private readonly elGoScore = document.getElementById('go-score')!;
  private readonly elGoBest = document.getElementById('go-best')!;
  private readonly elGoDist = document.getElementById('go-dist')!;
  private readonly elGoShards = document.getElementById('go-shards')!;

  constructor(canvas: HTMLCanvasElement, assets: LoadedAssets) {
    this.canvas = canvas;
    this.assets = assets;

    // Renderer
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    // Scene & Camera
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(60, window.innerWidth / Math.max(1, window.innerHeight), 0.1, 320);
    this.camera.position.set(0, 3.65, 6.6);
    this.camera.lookAt(0, 1.35, -14);

    // Post-processing: RenderPass + half-res UnrealBloomPass + OutputPass
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(1, Math.floor(window.innerWidth * 0.5)), Math.max(1, Math.floor(window.innerHeight * 0.5))),
      0.22,
      0.36,
      0.94
    );
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    // World, Player, Obstacles
    this.world = new CyberpunkWorld(
      this.scene,
      this.renderer,
      assets.textures.trackAlbedo,
      assets.textures.tunnelWallAlbedo
    );
    this.player = new PlayerController(this.scene, assets.models.courier, assets.models.pursuitDrone);
    this.obstacles = new ObstacleManager(this.scene, assets.models);
    this.obstacles.reset();

    // Input
    this.input = new InputController(canvas, {
      onAction: (action) => this.handleAction(action),
      onUserGesture: () => this.unlockAudio(),
    });

    // Device-aware control copy
    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) {
      this.elControlsHint.innerHTML =
        '<strong>Swipe Left / Right</strong> Switch Lanes &bull; <strong>Swipe Up</strong> Jump &bull; <strong>Swipe Down</strong> Slide';
    }

    // Bind UI buttons
    this.elStartBtn.addEventListener('click', () => {
      this.unlockAudio();
      this.assets.audio.playSfx('ui');
      this.startRun();
    });
    this.elRestartBtn.addEventListener('click', () => {
      this.unlockAudio();
      this.assets.audio.playSfx('ui');
      this.startRun();
    });
    this.elResumeBtn.addEventListener('click', () => {
      this.unlockAudio();
      this.assets.audio.playSfx('ui');
      this.resume();
    });
    this.elPauseRestartBtn.addEventListener('click', () => {
      this.unlockAudio();
      this.assets.audio.playSfx('ui');
      this.startRun();
    });
    this.elMuteBtn.addEventListener('click', () => {
      this.unlockAudio();
      this.toggleMute();
    });
    this.elPauseBtn.addEventListener('click', () => {
      this.unlockAudio();
      this.assets.audio.playSfx('ui');
      if (this.screen === 'playing') this.pause();
      else if (this.screen === 'paused') this.resume();
    });

    // Resize & context loss
    window.addEventListener('resize', this.handleResize);
    canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    this.handleResize();
    this.updateMuteButton();
    this.registerWindowHandle();
  }

  public async init(): Promise<void> {
    // Load persisted high score
    const savedBest = await loadState<number>('high_score', 0);
    if (Number.isFinite(savedBest) && savedBest > 0) {
      this.highScore = Math.floor(savedBest);
      this.elTitleBest.textContent = String(this.highScore);
    }

    // Warm up WebGL2 shaders & EffectComposer passes behind loading gate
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
        this.assets.models.nitroCell,
      ],
      textures: [this.assets.textures.trackAlbedo, this.assets.textures.tunnelWallAlbedo],
    });

    // Mark ready and show title screen over live animated world
    this.elLoadingGate.setAttribute('data-gate', 'ready');
    this.elStartBtn.setAttribute('data-gate', 'ready');
    this.elStartBtn.disabled = false;
    this.setScreen('title');

    this.timer.reset();
    this.rafId = requestAnimationFrame(this.loop);
  }

  private unlockAudio(): void {
    this.assets.audio.unlock();
    if (!this.audioStarted) {
      this.audioStarted = true;
      this.assets.audio.playBgm('bgm', { loop: true, volume: 0.42, fadeMs: 500 });
    }
  }

  private toggleMute(): void {
    this.assets.audio.toggleMute();
    this.updateMuteButton();
  }

  private updateMuteButton(): void {
    this.elMuteBtn.textContent = this.assets.audio.isMuted() ? 'OFF' : 'SFX';
  }

  private setScreen(next: GameScreen): void {
    this.screen = next;
    this.elTitle.classList.toggle('visible', next === 'title');
    this.elPause.classList.toggle('visible', next === 'paused');
    this.elGameOver.classList.toggle('visible', next === 'gameover');
    this.elHud.classList.toggle('visible', next === 'playing' || next === 'paused');
    this.syncHandleState();
  }

  public startRun(): void {
    this.score = 0;
    this.distance = 0;
    this.shards = 0;
    this.shardStreak = 0;
    this.combo = 1;
    this.speed = BASE_SPEED;
    this.cause = '';
    this.prevLane = 1;
    this.shakeTime = 0;
    this.bannerTimer = 0;
    this.elStatusBanner.classList.remove('visible');

    this.player.reset();
    this.obstacles.reset();
    this.setScreen('playing');
    this.updateHud();
  }

  public pause(): void {
    if (this.screen === 'playing') {
      this.setScreen('paused');
    }
  }

  public resume(): void {
    if (this.screen === 'paused') {
      this.timer.reset();
      this.setScreen('playing');
    }
  }

  private triggerGameOver(reason: string): void {
    if (this.screen !== 'playing') return;
    this.cause = reason;
    this.assets.audio.playSfx('gameover');
    this.addShake(0.35, 0.45);
    this.obstacles.spawnBurst(this.player.x, this.player.y + 1.0, 0, 0xff2458, 28, 1.3);

    if (this.score > this.highScore) {
      this.highScore = Math.floor(this.score);
      void saveState('high_score', this.highScore);
    }

    this.elGoCause.textContent = reason;
    this.elGoScore.textContent = String(Math.floor(this.score));
    this.elGoBest.textContent = String(this.highScore);
    this.elGoDist.textContent = `${Math.floor(this.distance)}m`;
    this.elGoShards.textContent = String(this.shards);
    this.elTitleBest.textContent = String(this.highScore);

    this.setScreen('gameover');
  }

  private showBanner(text: string, style: 'nitro' | 'danger' | 'default', duration = 1.6): void {
    this.elStatusBanner.textContent = text;
    this.elStatusBanner.classList.remove('nitro', 'danger');
    if (style !== 'default') this.elStatusBanner.classList.add(style);
    this.elStatusBanner.classList.add('visible');
    this.bannerTimer = duration;
  }

  private addShake(duration: number, magnitude: number): void {
    this.shakeTime = Math.max(this.shakeTime, duration);
    this.shakeMag = Math.max(this.shakeMag, magnitude);
  }

  private handleAction(action: InputAction): void {
    if (action === 'mute') {
      this.toggleMute();
      return;
    }
    if (action === 'pause') {
      if (this.screen === 'playing') this.pause();
      else if (this.screen === 'paused') this.resume();
      return;
    }
    if (action === 'confirm') {
      if (this.screen === 'title' && !this.elStartBtn.disabled) {
        this.assets.audio.playSfx('ui');
        this.startRun();
        return;
      }
      if (this.screen === 'gameover') {
        this.assets.audio.playSfx('ui');
        this.startRun();
        return;
      }
    }

    if (this.screen !== 'playing') return;

    if (action === 'left') {
      this.prevLane = this.player.lane;
      if (this.player.moveLane(-1)) {
        this.assets.audio.playSfx('lane', { jitter: 0.08 });
      }
    } else if (action === 'right') {
      this.prevLane = this.player.lane;
      if (this.player.moveLane(1)) {
        this.assets.audio.playSfx('lane', { jitter: 0.08 });
      }
    } else if (action === 'jump') {
      if (this.player.jump()) {
        this.assets.audio.playSfx('jump', { jitter: 0.06 });
      }
    } else if (action === 'slide') {
      if (this.player.slide()) {
        this.assets.audio.playSfx('slide', { jitter: 0.06 });
      }
    }
  }

  private stepSimulation(dt: number): void {
    this.elapsed += dt;

    if (this.bannerTimer > 0) {
      this.bannerTimer -= dt;
      if (this.bannerTimer <= 0) {
        this.elStatusBanner.classList.remove('visible');
      }
    }
    if (this.shakeTime > 0) {
      this.shakeTime = Math.max(0, this.shakeTime - dt);
    }

    const isPlaying = this.screen === 'playing';
    const isNitro = this.player.nitroTimer > 0;

    if (isPlaying) {
      // Progressive speed ramp with distance + Nitro surge
      const baseTarget = Math.min(MAX_SPEED, BASE_SPEED + this.distance * 0.015);
      const targetSpeed = baseTarget + (isNitro ? NITRO_BONUS_SPEED : 0);
      this.speed += (targetSpeed - this.speed) * Math.min(1, 5 * dt);

      const distDelta = this.speed * dt;
      this.distance += distDelta;
      this.score += distDelta * 2.2 * this.combo;

      const surfaceY = this.obstacles.getSurfaceY(this.player.x, this.player.y);
      this.player.update(dt, this.speed, true, this.elapsed, surfaceY);
      this.obstacles.update(dt, this.speed, this.elapsed);

      // Nitro speed streak particles behind Courier
      if (isNitro && Math.random() < 0.65) {
        this.obstacles.spawnBurst(this.player.x, this.player.y + 0.85, 0.5, 0xffb824, 1, 0.5);
      }

      this.checkCollisions();
      this.updateHud();
    } else {
      // Gentle idle world motion on Title screen
      const idleSpeed = this.screen === 'title' ? 14 : 0;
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

  private checkCollisions(): void {
    const hb = this.player.getHitbox();
    const isNitro = this.player.nitroTimer > 0;

    // 1. Collectibles
    for (const c of this.obstacles.collectibles) {
      if (c.collected) continue;
      if (Math.abs(c.z) > 1.35) continue;
      if (Math.abs(c.x - this.player.x) > 1.15) continue;
      if (c.y < hb.minY - 0.5 || c.y > hb.maxY + 0.65) continue;

      c.collected = true;
      if (c.kind === 'shard') {
        this.shards++;
        this.shardStreak++;
        this.combo = Math.min(8, 1 + Math.floor(this.shardStreak / 5));
        this.score += 100 * this.combo;
        this.assets.audio.playSfx('shard', { rate: 0.96 + Math.min(0.28, this.combo * 0.03), jitter: 0.03 });
        this.obstacles.spawnBurst(c.x, c.y + 0.3, c.z, 0x1ee8ff, 8, 0.8);
      } else {
        this.player.activateNitro();
        this.score += 300 * this.combo;
        this.assets.audio.playSfx('nitro');
        this.obstacles.spawnBurst(c.x, c.y + 0.4, c.z, 0xffb824, 18, 1.2);
        this.showBanner('NITRO OVERDRIVE!', 'nitro', 2.0);
        this.addShake(0.2, 0.16);
      }
    }

    // 2. Hazards
    for (const h of this.obstacles.hazards) {
      if (h.smashed) continue;
      const halfLen = h.length * 0.5;
      if (hb.maxZ < h.z - halfLen || hb.minZ > h.z + halfLen) continue;

      if (h.kind === 'train_ramp') continue; // Ramps are walkable surfaces!

      // Check lateral overlap
      let laneHit = false;
      for (const lc of h.lanesCovered) {
        if (Math.abs(this.player.x - LANE_X[lc]) < 1.08) {
          laneHit = true;
          break;
        }
      }
      if (!laneHit) continue;

      // Check vertical clearance
      if (h.kind === 'train_static' || h.kind === 'train_moving') {
        if (hb.minY >= TRAIN_ROOF_Y - 0.55) continue; // Running on roof!
      } else if (h.kind === 'barrier_low') {
        if (hb.minY >= 0.88) continue; // Jumped cleanly over!
      } else if (h.kind === 'barrier_high') {
        if (hb.maxY <= 1.18 || hb.minY >= 2.7) continue; // Slid cleanly under!
      } else if (h.kind === 'patrol_laser') {
        if (h.laserHigh && hb.maxY <= 1.18) continue; // Slid under high laser!
        if (!h.laserHigh && hb.minY >= 0.90) continue; // Jumped over low laser!
      }

      // Collision occurred! If Nitro is active, smash straight through!
      if (isNitro) {
        this.obstacles.smashHazard(h);
        this.score += 250 * this.combo;
        this.assets.audio.playSfx('smash', { jitter: 0.08 });
        this.addShake(0.18, 0.22);
        this.showBanner(`SMASH +${250 * this.combo}!`, 'nitro', 0.9);
        continue;
      }

      // Check glancing side-scrape on a train (when switching lanes into the side of a train)
      const isTrain = h.kind === 'train_static' || h.kind === 'train_moving';
      const isSideScrape =
        isTrain &&
        this.prevLane !== this.player.lane &&
        h.z > -halfLen + 1.2 &&
        h.z < halfLen - 0.8;

      if (isSideScrape) {
        // Bounce back to previous safe lane & stumble!
        this.player.lane = this.prevLane;
        this.shardStreak = 0;
        this.combo = 1;
        const caught = this.player.triggerStumble();
        if (caught) {
          this.triggerGameOver('CAUGHT BY PURSUIT DRONE');
          return;
        }
        this.assets.audio.playSfx('stumble');
        this.addShake(0.24, 0.28);
        this.obstacles.spawnBurst(this.player.x, this.player.y + 1.0, 0, 0xff5533, 14, 1.0);
        this.showBanner('PURSUIT DRONE CLOSING!', 'danger', 2.0);
        if (navigator.vibrate) navigator.vibrate(25);
        continue;
      }

      // Fatal direct collision
      if (h.kind === 'patrol_laser') {
        this.assets.audio.playSfx('laser');
        this.triggerGameOver('LASER INTERCEPT');
      } else if (isTrain) {
        this.triggerGameOver('TRAIN COLLISION');
      } else {
        this.triggerGameOver('SECURITY BARRIER IMPACT');
      }
      return;
    }
  }

  private updateCamera(dt: number): void {
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    const isPortrait = aspect < 1.0;
    const isNitro = this.player.nitroTimer > 0;

    // Responsive FOV so all 3 lanes are clearly visible in both portrait & landscape
    const baseFov = isPortrait ? Math.min(78, 58 / Math.pow(aspect, 0.30)) : 60;
    const targetFov = baseFov + (isNitro ? 10 : 0);
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, 6 * dt);
      this.camera.updateProjectionMatrix();
    }

    if (this.screen === 'title') {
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

  private updateHud(): void {
    this.elHudScore.textContent = String(Math.floor(this.score));
    this.elHudDist.textContent = `${Math.floor(this.distance)}m`;
    this.elHudShards.textContent = String(this.shards);
    this.elHudCombo.textContent = `x${this.combo}`;

    if (this.player.nitroTimer > 0) {
      this.elNitroWrap.classList.add('active');
      const pct = Math.max(0, Math.min(100, (this.player.nitroTimer / NITRO_DURATION) * 100));
      this.elNitroFill.style.width = `${pct.toFixed(1)}%`;
    } else {
      this.elNitroWrap.classList.remove('active');
      this.elNitroFill.style.width = '0%';
    }
  }

  private loop = (timeMs: number): void => {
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

  private handleResize = (): void => {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.bloomPass.setSize(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5)));
  };

  private handleContextLost = (e: Event): void => {
    e.preventDefault();
    if (this.screen === 'playing') this.pause();
  };

  private handleVisibilityChange = (): void => {
    if (document.hidden && this.screen === 'playing') {
      this.pause();
    }
  };

  private buildSnapshot(): GameStateSnapshot {
    return {
      screen: this.screen,
      score: Math.floor(this.score),
      highScore: this.highScore,
      distance: Math.floor(this.distance),
      shards: this.shards,
      combo: this.combo,
      speed: Math.round(this.speed * 10) / 10,
      lives: this.screen === 'gameover' ? 0 : this.player.stumbleTimer > 0 ? 1 : 2,
      cause: this.cause,
      player: {
        lane: this.player.lane,
        x: Math.round(this.player.x * 100) / 100,
        y: Math.round(this.player.y * 100) / 100,
        z: 0,
        jumping: !this.player.isGrounded,
        sliding: this.player.slideTimer > 0,
        nitroTime: Math.round(this.player.nitroTimer * 100) / 100,
        stumbleTimer: Math.round(this.player.stumbleTimer * 100) / 100,
      },
    };
  }

  private syncHandleState(): void {
    if (window.game) {
      window.game.state = this.buildSnapshot();
    }
  }

  private registerWindowHandle(): void {
    const handle: GameHandle = {
      state: this.buildSnapshot(),
      sim: (seconds: number) => {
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
      moveLane: (delta: -1 | 1) => {
        if (this.screen === 'playing') {
          this.prevLane = this.player.lane;
          this.player.moveLane(delta);
        }
      },
      jump: () => {
        if (this.screen === 'playing') this.player.jump();
      },
      slide: () => {
        if (this.screen === 'playing') this.player.slide();
      },
      activateNitro: () => {
        if (this.screen === 'playing') {
          this.player.activateNitro();
          this.showBanner('NITRO OVERDRIVE!', 'nitro', 2.0);
        }
      },
    };
    window.game = handle;
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.input.dispose();
    this.world.dispose();
    this.assets.audio.dispose();
    this.renderer.dispose();
  }
}
