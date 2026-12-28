import * as THREE from 'three';
import { Timer } from 'three/addons/misc/Timer.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

import {
  BASE_SPEED,
  COMBO_DECAY_TIME,
  LANE_X,
  MAX_SPEED,
  NITRO_BONUS_SPEED,
  SECTOR_LENGTH,
  SECTOR_THEMES,
  TRAIN_ROOF_Y,
  type GameHandle,
  type GameScreen,
  type GameStateSnapshot,
  type SaveData,
  type SkinId,
  type UpgradeKey,
} from './types';
import {
  defaultSaveData,
  getNextUpgradeCost,
  getPowerupDuration,
  getSkinDef,
  loadSaveData,
  persistSaveData,
  SKIN_DEFS,
  UPGRADE_DEFS,
} from './shop';
import type { LoadedAssets } from './assets';
import { CyberpunkWorld } from './world';
import { PlayerController } from './player';
import { ObstacleManager } from './obstacles';
import { InputController, type InputAction } from './input';
import { warmupShaders } from './shaderWarmup';

interface FloatingPopup {
  el: HTMLDivElement;
  worldPos: THREE.Vector3;
  vy: number;
  life: number;
  maxLife: number;
}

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

  // Persistent progression
  private save: SaveData = defaultSaveData();
  private shopReturnScreen: 'title' | 'gameover' = 'title';
  private shopTab: 'upgrades' | 'skins' = 'upgrades';

  // Game state
  private screen: GameScreen = 'title';
  private score = 0;
  private distance = 0;
  private currentSectorIdx = 0;
  private shards = 0;
  private shardStreak = 0;
  private combo = 1;
  private comboTimer = 0;
  private nearMisses = 0;
  private speed = BASE_SPEED;
  private elapsed = 0;
  private cause = '';
  private prevLane = 1;
  private audioStarted = false;
  private shakeTime = 0;
  private shakeMag = 0;
  private hitstopTimer = 0;
  private fovKick = 0;
  private camBank = 0;
  private bannerTimer = 0;
  private simAccumulator = 0;
  private rafId = 0;
  private disposed = false;

  // Pursuit Drone active hazard attack cycle
  private droneAttackCooldown = 9.0;
  private droneTelegraphTimer = 0;
  private droneTelegraphDuration = 1.3;
  private droneTargetLane = 1;

  // Active floating 3D-projected popups
  private popups: FloatingPopup[] = [];
  private readonly projVec = new THREE.Vector3();

  // UI elements
  private readonly elLoadingGate = document.getElementById('loading-gate')!;
  private readonly elHud = document.getElementById('hud')!;
  private readonly elDangerVignette = document.getElementById('danger-vignette')!;
  private readonly elPopupsLayer = document.getElementById('popups-layer')!;
  private readonly elTouchControls = document.getElementById('touch-controls')!;
  private readonly elTitle = document.getElementById('title-overlay')!;
  private readonly elShop = document.getElementById('shop-overlay')!;
  private readonly elPause = document.getElementById('pause-overlay')!;
  private readonly elGameOver = document.getElementById('gameover-overlay')!;

  private readonly elStartBtn = document.getElementById('start-btn') as HTMLButtonElement;
  private readonly elTitleShopBtn = document.getElementById('title-shop-btn') as HTMLButtonElement;
  private readonly elRestartBtn = document.getElementById('restart-btn') as HTMLButtonElement;
  private readonly elGoShopBtn = document.getElementById('go-shop-btn') as HTMLButtonElement;
  private readonly elResumeBtn = document.getElementById('resume-btn') as HTMLButtonElement;
  private readonly elPauseRestartBtn = document.getElementById('pause-restart-btn') as HTMLButtonElement;
  private readonly elBgmBtn = document.getElementById('bgm-btn') as HTMLButtonElement;
  private readonly elSfxBtn = document.getElementById('sfx-btn') as HTMLButtonElement;
  private readonly elPauseBtn = document.getElementById('pause-btn') as HTMLButtonElement;
  private readonly elPauseBgmBtn = document.getElementById('pause-bgm-btn') as HTMLButtonElement;
  private readonly elPauseSfxBtn = document.getElementById('pause-sfx-btn') as HTMLButtonElement;
  private readonly elPauseTouchBtn = document.getElementById('pause-touch-btn') as HTMLButtonElement;

  private readonly elShopShards = document.getElementById('shop-shards')!;
  private readonly elShopList = document.getElementById('shop-list')!;
  private readonly elTabUpgrades = document.getElementById('tab-upgrades') as HTMLButtonElement;
  private readonly elTabSkins = document.getElementById('tab-skins') as HTMLButtonElement;
  private readonly elShopCloseBtn = document.getElementById('shop-close-btn') as HTMLButtonElement;

  private readonly elHudScore = document.getElementById('hud-score')!;
  private readonly elHudDist = document.getElementById('hud-dist')!;
  private readonly elHudSector = document.getElementById('hud-sector')!;
  private readonly elHudShards = document.getElementById('hud-shards')!;
  private readonly elHudCombo = document.getElementById('hud-combo')!;
  private readonly elComboFill = document.getElementById('combo-fill')!;
  private readonly elStatusBanner = document.getElementById('status-banner')!;
  private readonly elTitleBest = document.getElementById('title-best')!;
  private readonly elTitleShards = document.getElementById('title-shards')!;
  private readonly elControlsHint = document.getElementById('controls-hint')!;
  private readonly elGoCause = document.getElementById('gameover-cause')!;
  private readonly elGoScore = document.getElementById('go-score')!;
  private readonly elGoBest = document.getElementById('go-best')!;
  private readonly elGoDist = document.getElementById('go-dist')!;
  private readonly elGoShards = document.getElementById('go-shards')!;
  private readonly elGoMeta = document.getElementById('go-meta')!;

  private readonly elWarnLanes = [
    document.getElementById('warn-lane-0')!,
    document.getElementById('warn-lane-1')!,
    document.getElementById('warn-lane-2')!,
  ];
  private readonly elBarNitro = document.getElementById('bar-nitro')!;
  private readonly elFillNitro = document.getElementById('fill-nitro')!;
  private readonly elBarMagnet = document.getElementById('bar-magnet')!;
  private readonly elFillMagnet = document.getElementById('fill-magnet')!;
  private readonly elBarShield = document.getElementById('bar-shield')!;
  private readonly elFillShield = document.getElementById('fill-shield')!;
  private readonly elBarMult = document.getElementById('bar-mult')!;
  private readonly elFillMult = document.getElementById('fill-mult')!;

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

    // Post-processing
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

    if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) {
      this.elControlsHint.innerHTML =
        '<strong>Swipe Left / Right</strong> Switch &bull; <strong>Swipe Up</strong> Jump &bull; <strong>Swipe Down</strong> Slide';
    }

    this.bindUiEvents();

    window.addEventListener('resize', this.handleResize);
    canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);

    this.handleResize();
    this.registerWindowHandle();
  }

  private bindUiEvents(): void {
    const click = (el: HTMLElement, fn: () => void) => {
      el.addEventListener('click', () => {
        this.unlockAudio();
        fn();
      });
    };

    click(this.elStartBtn, () => {
      this.assets.audio.playSfx('ui');
      this.startRun();
    });
    click(this.elTitleShopBtn, () => {
      this.assets.audio.playSfx('ui');
      this.openShop('title');
    });
    click(this.elRestartBtn, () => {
      this.assets.audio.playSfx('ui');
      this.startRun();
    });
    click(this.elGoShopBtn, () => {
      this.assets.audio.playSfx('ui');
      this.openShop('gameover');
    });
    click(this.elResumeBtn, () => {
      this.assets.audio.playSfx('ui');
      this.resume();
    });
    click(this.elPauseRestartBtn, () => {
      this.assets.audio.playSfx('ui');
      this.startRun();
    });
    click(this.elBgmBtn, () => this.toggleBgm());
    click(this.elSfxBtn, () => this.toggleSfx());
    click(this.elPauseBgmBtn, () => this.toggleBgm());
    click(this.elPauseSfxBtn, () => this.toggleSfx());
    click(this.elPauseTouchBtn, () => {
      this.save.touchButtons = !this.save.touchButtons;
      void persistSaveData(this.save);
      this.syncToggleButtons();
    });
    click(this.elPauseBtn, () => {
      this.assets.audio.playSfx('ui');
      if (this.screen === 'playing') this.pause();
      else if (this.screen === 'paused') this.resume();
    });

    click(this.elTabUpgrades, () => {
      this.assets.audio.playSfx('ui');
      this.shopTab = 'upgrades';
      this.renderShop();
    });
    click(this.elTabSkins, () => {
      this.assets.audio.playSfx('ui');
      this.shopTab = 'skins';
      this.renderShop();
    });
    click(this.elShopCloseBtn, () => {
      this.assets.audio.playSfx('ui');
      this.player.applySkin(getSkinDef(this.save.selectedSkin));
      this.setScreen(this.shopReturnScreen);
    });

    // Optional on-screen touch lane buttons
    const bindTouch = (id: string, action: InputAction) => {
      const btn = document.getElementById(id);
      if (!btn) return;
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        this.unlockAudio();
        this.handleAction(action);
      });
    };
    bindTouch('tc-left', 'left');
    bindTouch('tc-right', 'right');
    bindTouch('tc-jump', 'jump');
    bindTouch('tc-slide', 'slide');
  }

  public async init(): Promise<void> {
    this.save = await loadSaveData();
    this.assets.audio.setBgmMuted(this.save.bgmMuted);
    this.assets.audio.setSfxMuted(this.save.sfxMuted);
    this.player.applySkin(getSkinDef(this.save.selectedSkin));
    this.syncMetaPills();
    this.syncToggleButtons();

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
        ...this.obstacles.getWarmupObjects(),
      ],
      textures: [this.assets.textures.trackAlbedo, this.assets.textures.tunnelWallAlbedo],
    });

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

  private toggleBgm(): void {
    this.assets.audio.toggleBgmMute();
    this.save.bgmMuted = this.assets.audio.isBgmMuted();
    void persistSaveData(this.save);
    this.syncToggleButtons();
  }

  private toggleSfx(): void {
    this.assets.audio.toggleSfxMute();
    this.save.sfxMuted = this.assets.audio.isSfxMuted();
    void persistSaveData(this.save);
    this.syncToggleButtons();
  }

  private syncToggleButtons(): void {
    const bgmOff = this.assets.audio.isBgmMuted();
    const sfxOff = this.assets.audio.isSfxMuted();
    this.elBgmBtn.classList.toggle('muted', bgmOff);
    this.elBgmBtn.textContent = bgmOff ? 'NO BGM' : 'BGM';
    this.elSfxBtn.classList.toggle('muted', sfxOff);
    this.elSfxBtn.textContent = sfxOff ? 'NO SFX' : 'SFX';
    this.elPauseBgmBtn.textContent = bgmOff ? 'BGM OFF' : 'BGM ON';
    this.elPauseBgmBtn.classList.toggle('active', !bgmOff);
    this.elPauseSfxBtn.textContent = sfxOff ? 'SFX OFF' : 'SFX ON';
    this.elPauseSfxBtn.classList.toggle('active', !sfxOff);
    this.elPauseTouchBtn.textContent = this.save.touchButtons ? 'PAD ON' : 'PAD OFF';
    this.elPauseTouchBtn.classList.toggle('active', this.save.touchButtons);
    this.elTouchControls.classList.toggle('visible', this.save.touchButtons && this.screen === 'playing');
  }

  private syncMetaPills(): void {
    this.elTitleBest.textContent = String(this.save.highScore);
    this.elTitleShards.textContent = String(this.save.totalShards);
    this.elShopShards.textContent = String(this.save.totalShards);
  }

  private setScreen(next: GameScreen): void {
    this.screen = next;
    this.elTitle.classList.toggle('visible', next === 'title');
    this.elShop.classList.toggle('visible', next === 'shop');
    this.elPause.classList.toggle('visible', next === 'paused');
    this.elGameOver.classList.toggle('visible', next === 'gameover');
    this.elHud.classList.toggle('visible', next === 'playing' || next === 'paused');
    this.elTouchControls.classList.toggle('visible', this.save.touchButtons && next === 'playing');
    if (next !== 'playing') {
      this.elDangerVignette.style.opacity = '0';
      this.assets.audio.setBgmPlaybackRate(next === 'paused' ? 0.92 : 1.0);
    }
    this.syncHandleState();
  }

  private openShop(from: 'title' | 'gameover'): void {
    this.shopReturnScreen = from;
    this.syncMetaPills();
    this.renderShop();
    this.setScreen('shop');
  }

  private renderShop(): void {
    this.syncMetaPills();
    this.elTabUpgrades.classList.toggle('active', this.shopTab === 'upgrades');
    this.elTabSkins.classList.toggle('active', this.shopTab === 'skins');
    this.elShopList.innerHTML = '';

    if (this.shopTab === 'upgrades') {
      for (const def of UPGRADE_DEFS) {
        const level = this.save.upgrades[def.key] ?? 1;
        const nextCost = getNextUpgradeCost(this.save, def.key);
        const dur = getPowerupDuration(this.save, def.key);

        const row = document.createElement('div');
        row.className = 'shop-item';

        const pips = Array.from({ length: def.maxLevel }, (_, i) =>
          `<span class="pip ${i < level ? 'on' : ''}" style="${i < level ? `background:${def.accent}` : ''}"></span>`
        ).join('');

        row.innerHTML = `
          <div class="shop-item-info">
            <div class="shop-item-title">${def.label} <span style="color:${def.accent};font-size:11px;">${dur.toFixed(1)}s</span></div>
            <div class="shop-item-desc">${def.description}</div>
            <div class="level-pips">${pips}</div>
          </div>
        `;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'buy-btn';
        if (nextCost === null) {
          btn.textContent = 'MAXED';
          btn.classList.add('owned');
          btn.disabled = true;
        } else {
          btn.textContent = `${nextCost} SHD`;
          btn.disabled = this.save.totalShards < nextCost;
          btn.addEventListener('click', () => this.buyUpgrade(def.key));
        }

        row.appendChild(btn);
        this.elShopList.appendChild(row);
      }
    } else {
      for (const skin of SKIN_DEFS) {
        const owned = this.save.ownedSkins.includes(skin.id);
        const equipped = this.save.selectedSkin === skin.id;

        const row = document.createElement('div');
        row.className = 'shop-item';
        row.innerHTML = `
          <div class="skin-swatch" style="background:${skin.swatchCss}"></div>
          <div class="shop-item-info">
            <div class="shop-item-title">${skin.name}</div>
            <div class="shop-item-desc">${equipped ? 'Equipped on Courier' : owned ? 'Owned — tap to equip' : 'Custom armor & visor palette'}</div>
          </div>
        `;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'buy-btn';
        if (equipped) {
          btn.textContent = 'ACTIVE';
          btn.classList.add('owned');
          btn.disabled = true;
        } else if (owned) {
          btn.textContent = 'EQUIP';
          btn.classList.add('equip');
          btn.addEventListener('click', () => this.selectSkin(skin.id));
        } else {
          btn.textContent = `${skin.cost} SHD`;
          btn.disabled = this.save.totalShards < skin.cost;
          btn.addEventListener('click', () => this.buySkin(skin.id));
        }

        row.appendChild(btn);
        this.elShopList.appendChild(row);
      }
    }
  }

  private buyUpgrade(key: UpgradeKey): void {
    const cost = getNextUpgradeCost(this.save, key);
    if (cost === null || this.save.totalShards < cost) {
      this.assets.audio.playTone('error');
      return;
    }
    this.save.totalShards -= cost;
    this.save.upgrades[key] = (this.save.upgrades[key] ?? 1) + 1;
    void persistSaveData(this.save);
    this.assets.audio.playTone('buy');
    this.renderShop();
  }

  private buySkin(id: SkinId): void {
    const skin = getSkinDef(id);
    if (this.save.ownedSkins.includes(id)) {
      this.selectSkin(id);
      return;
    }
    if (this.save.totalShards < skin.cost) {
      this.assets.audio.playTone('error');
      return;
    }
    this.save.totalShards -= skin.cost;
    this.save.ownedSkins.push(id);
    this.save.selectedSkin = id;
    this.player.applySkin(skin);
    void persistSaveData(this.save);
    this.assets.audio.playTone('buy');
    this.renderShop();
  }

  private selectSkin(id: SkinId): void {
    if (!this.save.ownedSkins.includes(id)) return;
    this.save.selectedSkin = id;
    this.player.applySkin(getSkinDef(id));
    void persistSaveData(this.save);
    this.assets.audio.playSfx('ui');
    this.renderShop();
  }

  public startRun(): void {
    this.score = 0;
    this.distance = 0;
    this.currentSectorIdx = 0;
    this.shards = 0;
    this.shardStreak = 0;
    this.combo = 1;
    this.comboTimer = 0;
    this.nearMisses = 0;
    this.speed = BASE_SPEED;
    this.cause = '';
    this.prevLane = 1;
    this.shakeTime = 0;
    this.hitstopTimer = 0;
    this.fovKick = 0;
    this.bannerTimer = 0;
    this.droneAttackCooldown = 9.0;
    this.droneTelegraphTimer = 0;
    this.elStatusBanner.classList.remove('visible');
    this.clearPopups();

    this.world.setSector(0);
    this.player.reset();
    this.player.applySkin(getSkinDef(this.save.selectedSkin));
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
    this.addShake(0.38, 0.48);
    this.obstacles.spawnBurst(this.player.x, this.player.y + 1.0, 0, 0xff2458, 30, 1.35);

    this.save.totalShards += this.shards;
    if (this.score > this.save.highScore) {
      this.save.highScore = Math.floor(this.score);
    }
    void persistSaveData(this.save);

    this.elGoCause.textContent = reason;
    this.elGoScore.textContent = String(Math.floor(this.score));
    this.elGoBest.textContent = String(this.save.highScore);
    this.elGoDist.textContent = `${Math.floor(this.distance)}m`;
    this.elGoShards.textContent = `+${this.shards}`;
    this.elGoMeta.textContent = `${this.nearMisses} • ${this.save.totalShards}`;
    this.syncMetaPills();

    this.setScreen('gameover');
  }

  private showBanner(text: string, style: 'nitro' | 'danger' | 'sector' | 'default', duration = 1.6): void {
    this.elStatusBanner.textContent = text;
    this.elStatusBanner.classList.remove('nitro', 'danger', 'sector');
    if (style !== 'default') this.elStatusBanner.classList.add(style);
    this.elStatusBanner.classList.add('visible');
    this.bannerTimer = duration;
  }

  private spawnPopup(text: string, color: string, x: number, y: number, z: number): void {
    if (this.popups.length >= 12) {
      const oldest = this.popups.shift()!;
      oldest.el.remove();
    }
    const el = document.createElement('div');
    el.className = 'float-popup';
    el.textContent = text;
    el.style.color = color;
    this.elPopupsLayer.appendChild(el);
    this.popups.push({
      el,
      worldPos: new THREE.Vector3(x, y, z),
      vy: 2.3,
      life: 0.78,
      maxLife: 0.78,
    });
  }

  private clearPopups(): void {
    for (const p of this.popups) p.el.remove();
    this.popups = [];
  }

  private updatePopups(dt: number): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const p = this.popups[i];
      p.life -= dt;
      if (p.life <= 0) {
        p.el.remove();
        this.popups.splice(i, 1);
        continue;
      }
      p.worldPos.y += p.vy * dt;
      this.projVec.copy(p.worldPos).project(this.camera);
      const sx = (this.projVec.x * 0.5 + 0.5) * w;
      const sy = (-this.projVec.y * 0.5 + 0.5) * h;
      const frac = p.life / p.maxLife;
      p.el.style.left = `${sx.toFixed(1)}px`;
      p.el.style.top = `${sy.toFixed(1)}px`;
      p.el.style.opacity = `${Math.min(1, frac * 1.4).toFixed(2)}`;
      p.el.style.transform = `translate(-50%, -50%) scale(${(0.85 + (1 - frac) * 0.28).toFixed(2)})`;
    }
  }

  private addShake(duration: number, magnitude: number): void {
    this.shakeTime = Math.max(this.shakeTime, duration);
    this.shakeMag = Math.max(this.shakeMag, magnitude);
  }

  private getScoreMultiplier(): number {
    return this.combo * (this.player.multiplierTimer > 0 ? 2 : 1);
  }

  private refreshCombo(increment = 0): void {
    if (increment > 0) {
      this.shardStreak += increment;
      this.combo = Math.min(8, 1 + Math.floor(this.shardStreak / 5));
    }
    this.comboTimer = COMBO_DECAY_TIME;
  }

  private handleAction(action: InputAction): void {
    if (action === 'mute') {
      this.toggleBgm();
      this.toggleSfx();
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

  private updateDroneAttacks(dt: number): void {
    // Wait until player reaches 100m before Pursuit Drone fires active EMP strikes
    if (this.distance < 100 || this.player.nitroTimer > 0) {
      this.droneTelegraphTimer = 0;
      this.player.setDroneTelegraph(false, this.player.lane, 0);
      this.obstacles.setDroneTelegraphVisual(false, this.player.lane, 0, this.elapsed);
      return;
    }

    if (this.droneTelegraphTimer > 0) {
      this.droneTelegraphTimer -= dt;
      const frac = 1 - Math.max(0, this.droneTelegraphTimer) / this.droneTelegraphDuration;
      this.player.setDroneTelegraph(true, this.droneTargetLane, frac);
      this.obstacles.setDroneTelegraphVisual(true, this.droneTargetLane, frac, this.elapsed);

      if (this.droneTelegraphTimer <= 0) {
        this.obstacles.spawnDroneStrike(this.droneTargetLane);
        this.assets.audio.playTone('drone_fire');
        this.addShake(0.14, 0.16);
        this.player.setDroneTelegraph(false, this.droneTargetLane, 0);
        this.obstacles.setDroneTelegraphVisual(false, this.droneTargetLane, 0, this.elapsed);
        this.droneAttackCooldown = this.player.stumbleTimer > 0 ? 6.5 : 10.5 + Math.random() * 4.5;
      }
      return;
    }

    this.droneAttackCooldown -= dt;
    if (this.droneAttackCooldown <= 0) {
      this.droneTargetLane = this.player.lane;
      this.droneTelegraphTimer = this.droneTelegraphDuration;
      this.assets.audio.playTone('drone_lock');
      this.showBanner('DRONE LOCK! DODGE!', 'danger', 1.25);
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
    if (this.fovKick > 0) {
      this.fovKick = Math.max(0, this.fovKick - dt * 16);
    }

    const isPlaying = this.screen === 'playing';
    const isNitro = this.player.nitroTimer > 0;

    if (isPlaying) {
      // Micro hitstop freeze-frame on heavy smash / shield break
      if (this.hitstopTimer > 0) {
        this.hitstopTimer -= dt;
        this.updatePopups(dt * 0.35);
        return;
      }

      // Dynamic music intensity scaling for Nitro Overdrive
      const targetRate = isNitro ? 1.12 : 1.0 + Math.min(0.05, this.distance * 0.00004);
      this.assets.audio.setBgmPlaybackRate(targetRate);

      // Progressive speed ramp with distance + Nitro surge
      const baseTarget = Math.min(MAX_SPEED, BASE_SPEED + this.distance * 0.015);
      const targetSpeed = baseTarget + (isNitro ? NITRO_BONUS_SPEED : 0);
      this.speed += (targetSpeed - this.speed) * Math.min(1, 5 * dt);

      const distDelta = this.speed * dt;
      this.distance += distDelta;
      this.score += distDelta * 2.2 * this.getScoreMultiplier();

      // Evolving sector transition every SECTOR_LENGTH meters
      const nextSector = Math.floor(this.distance / SECTOR_LENGTH);
      if (nextSector !== this.currentSectorIdx) {
        this.currentSectorIdx = nextSector;
        const theme = SECTOR_THEMES[nextSector % SECTOR_THEMES.length];
        this.world.setSector(nextSector);
        this.assets.audio.playTone('sector');
        this.showBanner(`${theme.name}: ${theme.subtitle}`, 'sector', 2.2);
        this.spawnPopup(`${theme.name}`, theme.cssAccent, this.player.x, this.player.y + 2.3, -2);
      }

      // Combo decay timer
      if (this.combo > 1) {
        this.comboTimer -= dt;
        if (this.comboTimer <= 0) {
          this.combo = Math.max(1, this.combo - 1);
          this.shardStreak = (this.combo - 1) * 5;
          this.comboTimer = this.combo > 1 ? COMBO_DECAY_TIME * 0.65 : 0;
        }
      }

      const surfaceY = this.obstacles.getSurfaceY(this.player.x, this.player.y);
      const bufferedJump = this.player.update(dt, this.speed, true, this.elapsed, surfaceY);
      if (bufferedJump) {
        this.assets.audio.playSfx('jump', { jitter: 0.06 });
      }

      if (this.player.magnetTimer > 0) {
        this.obstacles.pullShardsToward(this.player.x, this.player.y, dt);
      }

      this.updateDroneAttacks(dt);
      this.obstacles.update(dt, this.speed, this.elapsed);

      if (isNitro && Math.random() < 0.65) {
        this.obstacles.spawnBurst(this.player.x, this.player.y + 0.85, 0.5, 0xffb824, 1, 0.5);
      }

      this.checkCollisions();
      this.updateHud();
      this.updatePopups(dt);
    } else {
      const idleSpeed = this.screen === 'title' ? 14 : this.screen === 'shop' ? 6 : 0;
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
    const scoreMul = this.getScoreMultiplier();

    // 1. Collectibles
    for (const c of this.obstacles.collectibles) {
      if (c.collected) continue;
      const pullTol = this.player.magnetTimer > 0 && c.kind === 'shard' ? 1.8 : 1.15;
      if (Math.abs(c.z) > 1.45) continue;
      if (Math.abs(c.x - this.player.x) > pullTol) continue;
      if (c.y < hb.minY - 0.6 || c.y > hb.maxY + 0.75) continue;

      c.collected = true;
      if (c.kind === 'shard') {
        this.shards++;
        this.refreshCombo(1);
        const pts = 100 * this.getScoreMultiplier();
        this.score += pts;
        this.assets.audio.playSfx('shard', { rate: 0.96 + Math.min(0.28, this.combo * 0.03), jitter: 0.03 });
        this.obstacles.spawnBurst(c.x, c.y + 0.3, c.z, 0x1ee8ff, 8, 0.8);
      } else if (c.kind === 'nitro') {
        this.player.activateNitro(getPowerupDuration(this.save, 'nitro'));
        const pts = 300 * scoreMul;
        this.score += pts;
        this.assets.audio.playSfx('nitro');
        this.obstacles.spawnBurst(c.x, c.y + 0.4, c.z, 0xffb824, 18, 1.2);
        this.showBanner('NITRO OVERDRIVE!', 'nitro', 1.8);
        this.spawnPopup(`NITRO +${pts}`, '#ffd46a', c.x, c.y + 1.1, 0);
        this.addShake(0.2, 0.16);
        this.fovKick = 6;
      } else if (c.kind === 'magnet') {
        this.player.activateMagnet(getPowerupDuration(this.save, 'magnet'));
        this.assets.audio.playTone('magnet');
        this.obstacles.spawnBurst(c.x, c.y + 0.4, c.z, 0x30e8ff, 14, 1.0);
        this.spawnPopup('MAGNET!', '#6ef0ff', c.x, c.y + 1.1, 0);
      } else if (c.kind === 'shield') {
        this.player.activateShield(getPowerupDuration(this.save, 'shield'));
        this.assets.audio.playTone('shield');
        this.obstacles.spawnBurst(c.x, c.y + 0.4, c.z, 0x38f8b8, 14, 1.0);
        this.spawnPopup('SHIELD UP!', '#75ffd0', c.x, c.y + 1.1, 0);
      } else if (c.kind === 'multiplier') {
        this.player.activateMultiplier(getPowerupDuration(this.save, 'multiplier'));
        this.assets.audio.playTone('multiplier');
        this.obstacles.spawnBurst(c.x, c.y + 0.4, c.z, 0xff4fa8, 14, 1.0);
        this.spawnPopup('2X SCORE!', '#ff8bc8', c.x, c.y + 1.1, 0);
      }
    }

    // 2. Hazards + Near-miss rewards
    for (const h of this.obstacles.hazards) {
      if (h.smashed) continue;
      if (h.kind === 'train_ramp') continue;

      const halfLen = h.length * 0.5;

      // Check close side-lane near-miss as hazard passes z=0
      if (!h.nearMissed && h.z > 0.2 && h.z < halfLen + 1.6) {
        let closestDist = 99;
        for (const lc of h.lanesCovered) {
          closestDist = Math.min(closestDist, Math.abs(this.player.x - LANE_X[lc]));
        }
        if (closestDist >= 1.1 && closestDist < 3.15 && Math.abs(this.player.y - 0) < 2.2) {
          h.nearMissed = true;
          this.nearMisses++;
          this.refreshCombo(1);
          const bonus = 150 * this.getScoreMultiplier();
          this.score += bonus;
          this.fovKick = Math.max(this.fovKick, 3.2);
          this.assets.audio.playTone('nearmiss');
          this.spawnPopup(`NEAR MISS +${bonus}`, '#7effd4', this.player.x, this.player.y + 2.0, 0);
          this.obstacles.spawnBurst(this.player.x, this.player.y + 0.9, -0.5, 0x38f8b8, 6, 0.7);
        }
      }

      if (hb.maxZ < h.z - halfLen || hb.minZ > h.z + halfLen) continue;

      let laneHit = false;
      for (const lc of h.lanesCovered) {
        if (Math.abs(this.player.x - LANE_X[lc]) < 1.08) {
          laneHit = true;
          break;
        }
      }
      if (!laneHit) continue;

      // Vertical clearance checks
      if (h.kind === 'train_static' || h.kind === 'train_moving') {
        if (hb.minY >= TRAIN_ROOF_Y - 0.55) continue;
      } else if (h.kind === 'barrier_low') {
        if (hb.minY >= 0.88) continue;
      } else if (h.kind === 'barrier_high') {
        if (hb.maxY <= 1.18 || hb.minY >= 2.7) continue;
      } else if (h.kind === 'patrol_laser') {
        if (h.laserHigh && hb.maxY <= 1.18) continue;
        if (!h.laserHigh && hb.minY >= 0.90) continue;
      } else if (h.kind === 'drone_strike') {
        if (hb.minY >= 1.55) continue;
      }

      // Collision! Nitro smashes straight through
      if (isNitro) {
        this.obstacles.smashHazard(h);
        const pts = 250 * this.getScoreMultiplier();
        this.score += pts;
        this.assets.audio.playSfx('smash', { jitter: 0.08 });
        this.addShake(0.2, 0.24);
        this.hitstopTimer = 0.038;
        this.fovKick = 5.5;
        this.spawnPopup(`SMASH +${pts}`, '#ffd46a', LANE_X[h.lane], 1.9, -0.5);
        continue;
      }

      // Shield absorbs one fatal impact cleanly!
      if (this.player.consumeShield()) {
        this.obstacles.smashHazard(h);
        this.assets.audio.playTone('shield_break');
        this.addShake(0.28, 0.34);
        this.hitstopTimer = 0.05;
        this.obstacles.spawnBurst(this.player.x, this.player.y + 1.0, 0, 0x38f8b8, 22, 1.3);
        this.spawnPopup('SHIELD SAVED!', '#75ffd0', this.player.x, this.player.y + 2.1, 0);
        this.showBanner('SHIELD ABSORBED IMPACT!', 'sector', 1.4);
        continue;
      }

      // Check glancing side-scrape on a train
      const isTrain = h.kind === 'train_static' || h.kind === 'train_moving';
      const isSideScrape =
        isTrain &&
        this.prevLane !== this.player.lane &&
        h.z > -halfLen + 1.2 &&
        h.z < halfLen - 0.8;

      if (isSideScrape) {
        this.player.lane = this.prevLane;
        this.shardStreak = 0;
        this.combo = 1;
        this.comboTimer = 0;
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
      } else if (h.kind === 'drone_strike') {
        this.assets.audio.playTone('drone_fire');
        this.triggerGameOver('EMP DRONE STRIKE');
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

    const baseFov = isPortrait ? Math.min(78, 58 / Math.pow(aspect, 0.30)) : 60;
    const targetFov = baseFov + (isNitro ? 10 : 0) + this.fovKick;
    if (Math.abs(this.camera.fov - targetFov) > 0.05) {
      this.camera.fov = THREE.MathUtils.damp(this.camera.fov, targetFov, 7, dt);
      this.camera.updateProjectionMatrix();
    }

    if (this.screen === 'title') {
      const sway = Math.sin(this.elapsed * 0.65) * 1.1;
      this.camera.position.set(sway, 3.05, isPortrait ? 7.4 : 6.0);
      this.camera.rotation.z = THREE.MathUtils.damp(this.camera.rotation.z, 0, 6, dt);
      this.camera.lookAt(0, 1.35, -10);
      return;
    }

    if (this.screen === 'shop') {
      const orbit = Math.sin(this.elapsed * 0.7) * 0.65;
      this.camera.position.x = THREE.MathUtils.damp(this.camera.position.x, orbit, 5, dt);
      this.camera.position.y = THREE.MathUtils.damp(this.camera.position.y, 1.85, 5, dt);
      this.camera.position.z = THREE.MathUtils.damp(this.camera.position.z, 4.1, 5, dt);
      this.camera.lookAt(0, 0.85, 0);
      return;
    }

    const baseZ = isPortrait ? 7.8 : 6.5;
    const targetX = this.player.x * 0.56;
    const targetY = this.player.y + (isPortrait ? 4.1 : 3.55);

    this.camera.position.x = THREE.MathUtils.damp(this.camera.position.x, targetX, 10, dt);
    this.camera.position.y = THREE.MathUtils.damp(this.camera.position.y, targetY, 8, dt);
    this.camera.position.z = THREE.MathUtils.damp(this.camera.position.z, baseZ, 6, dt);

    let sx = 0;
    let sy = 0;
    if (this.shakeTime > 0) {
      const decay = Math.min(1, this.shakeTime * 3.5);
      sx = (Math.random() - 0.5) * this.shakeMag * decay;
      sy = (Math.random() - 0.5) * this.shakeMag * decay;
    }

    // Subtle dynamic camera banking into lane switches
    const targetBank = THREE.MathUtils.clamp((this.player.x - LANE_X[this.player.lane]) * 0.025, -0.05, 0.05);
    this.camBank = THREE.MathUtils.damp(this.camBank, targetBank, 9, dt);

    this.camera.lookAt(this.player.x * 0.3 + sx, this.player.y + 1.35 + sy, -15);
    this.camera.rotation.z += this.camBank;
  }

  private updateHud(): void {
    this.elHudScore.textContent = String(Math.floor(this.score));
    this.elHudDist.textContent = `${Math.floor(this.distance)}m`;
    this.elHudSector.textContent = SECTOR_THEMES[this.currentSectorIdx % SECTOR_THEMES.length].id;
    this.elHudShards.textContent = String(this.shards);
    const totalMul = this.getScoreMultiplier();
    this.elHudCombo.textContent = `x${totalMul}`;

    const comboPct = this.combo > 1 ? Math.max(0, Math.min(100, (this.comboTimer / COMBO_DECAY_TIME) * 100)) : 0;
    this.elComboFill.style.width = `${comboPct.toFixed(1)}%`;

    // Oncoming train lane warning chevrons
    const incoming = this.obstacles.getIncomingTrainLanes();
    for (let i = 0; i < 3; i++) {
      this.elWarnLanes[i].classList.toggle('active', incoming[i]);
    }

    // Active power-up bars
    const setBar = (wrap: HTMLElement, fill: HTMLElement, timer: number, maxDur: number) => {
      if (timer > 0) {
        wrap.classList.add('active');
        fill.style.width = `${Math.max(0, Math.min(100, (timer / maxDur) * 100)).toFixed(1)}%`;
      } else {
        wrap.classList.remove('active');
      }
    };
    setBar(this.elBarNitro, this.elFillNitro, this.player.nitroTimer, getPowerupDuration(this.save, 'nitro'));
    setBar(this.elBarMagnet, this.elFillMagnet, this.player.magnetTimer, getPowerupDuration(this.save, 'magnet'));
    setBar(this.elBarShield, this.elFillShield, this.player.shieldTimer, getPowerupDuration(this.save, 'shield'));
    setBar(this.elBarMult, this.elFillMult, this.player.multiplierTimer, getPowerupDuration(this.save, 'multiplier'));

    // Screen-edge crimson danger vignette when Pursuit Drone closes or locks on
    if (this.player.stumbleTimer > 0 || this.droneTelegraphTimer > 0) {
      const pulse = 0.45 + Math.abs(Math.sin(this.elapsed * 9)) * 0.45;
      this.elDangerVignette.style.opacity = `${(this.droneTelegraphTimer > 0 ? pulse * 0.9 : pulse * 0.62).toFixed(2)}`;
    } else {
      this.elDangerVignette.style.opacity = '0';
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
      highScore: this.save.highScore,
      totalShards: this.save.totalShards,
      distance: Math.floor(this.distance),
      sector: this.currentSectorIdx + 1,
      shards: this.shards,
      combo: this.getScoreMultiplier(),
      comboTimer: Math.round(this.comboTimer * 100) / 100,
      nearMisses: this.nearMisses,
      speed: Math.round(this.speed * 10) / 10,
      lives: this.screen === 'gameover' ? 0 : this.player.shieldTimer > 0 ? 3 : this.player.stumbleTimer > 0 ? 1 : 2,
      cause: this.cause,
      player: {
        lane: this.player.lane,
        x: Math.round(this.player.x * 100) / 100,
        y: Math.round(this.player.y * 100) / 100,
        z: 0,
        jumping: !this.player.isGrounded,
        sliding: this.player.slideTimer > 0,
        nitroTime: Math.round(this.player.nitroTimer * 100) / 100,
        magnetTime: Math.round(this.player.magnetTimer * 100) / 100,
        shieldTime: Math.round(this.player.shieldTimer * 100) / 100,
        multiplierTime: Math.round(this.player.multiplierTimer * 100) / 100,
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
          this.player.activateNitro(getPowerupDuration(this.save, 'nitro'));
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
    this.clearPopups();
    this.input.dispose();
    this.world.dispose();
    this.assets.audio.dispose();
    this.renderer.dispose();
  }
}
