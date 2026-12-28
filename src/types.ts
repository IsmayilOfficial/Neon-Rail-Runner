export type GameScreen = 'title' | 'playing' | 'paused' | 'gameover' | 'shop';

export const LANE_X = [-2.9, 0, 2.9] as const;
export const LANE_WIDTH = 2.9;
export const TRACK_SEGMENT_LEN = 24;
export const NUM_TRACK_SEGMENTS = 9;
export const BASE_SPEED = 24;
export const MAX_SPEED = 48;
export const NITRO_BONUS_SPEED = 18;
export const NITRO_DURATION = 5.5;
export const MAGNET_DURATION = 8.0;
export const SHIELD_DURATION = 10.0;
export const MULTIPLIER_DURATION = 9.0;
export const TRAIN_ROOF_Y = 3.04;

// Game feel tuning
export const COYOTE_TIME = 0.14;
export const JUMP_BUFFER_TIME = 0.15;
export const SLIDE_BUFFER_TIME = 0.15;
export const COMBO_DECAY_TIME = 4.5;
export const SECTOR_LENGTH = 250;

export type UpgradeKey = 'nitro' | 'magnet' | 'shield' | 'multiplier';
export type SkinId = 'cyber_cyan' | 'crimson_pulse' | 'solar_gold' | 'phantom_mint' | 'violet_void';

export interface SaveData {
  highScore: number;
  totalShards: number;
  upgrades: Record<UpgradeKey, number>;
  ownedSkins: SkinId[];
  selectedSkin: SkinId;
  touchButtons: boolean;
  bgmMuted: boolean;
  sfxMuted: boolean;
}

export interface SectorTheme {
  id: string;
  name: string;
  subtitle: string;
  fogHex: number;
  zenithHex: string;
  horizonHex: string;
  groundHex: string;
  primaryGlowHex: number;
  secondaryGlowHex: number;
  accentGlowHex: number;
  rimHex: number;
  hemiSkyHex: number;
  hemiGroundHex: number;
  cssAccent: string;
}

export const SECTOR_THEMES: SectorTheme[] = [
  {
    id: '09',
    name: 'SECTOR 09',
    subtitle: 'CYBER TRANSIT',
    fogHex: 0x070d1e,
    zenithHex: '#09132e',
    horizonHex: '#1d1842',
    groundHex: '#060914',
    primaryGlowHex: 0x10e8ff,
    secondaryGlowHex: 0xff2890,
    accentGlowHex: 0xffb420,
    rimHex: 0xff3ca6,
    hemiSkyHex: 0x7be0ff,
    hemiGroundHex: 0x2b1248,
    cssAccent: '#24f0ff',
  },
  {
    id: '14',
    name: 'SECTOR 14',
    subtitle: 'SOLAR FOUNDRY',
    fogHex: 0x1a0b0e,
    zenithHex: '#240c14',
    horizonHex: '#461a14',
    groundHex: '#0e0506',
    primaryGlowHex: 0xff9d1c,
    secondaryGlowHex: 0xff2a48,
    accentGlowHex: 0xffe066,
    rimHex: 0xff5a1f,
    hemiSkyHex: 0xffc680,
    hemiGroundHex: 0x3b0f18,
    cssAccent: '#ffb82e',
  },
  {
    id: '22',
    name: 'SECTOR 22',
    subtitle: 'BIO-GRID LAB',
    fogHex: 0x051714,
    zenithHex: '#052220',
    horizonHex: '#0c3b36',
    groundHex: '#030d0b',
    primaryGlowHex: 0x20f5a0,
    secondaryGlowHex: 0x16c8ff,
    accentGlowHex: 0xd8ff3c,
    rimHex: 0x00ffaa,
    hemiSkyHex: 0x80ffe2,
    hemiGroundHex: 0x0a292f,
    cssAccent: '#38f8b8',
  },
  {
    id: '31',
    name: 'SECTOR 31',
    subtitle: 'VOID OVERPASS',
    fogHex: 0x100822,
    zenithHex: '#150830',
    horizonHex: '#35124c',
    groundHex: '#080312',
    primaryGlowHex: 0xb65cff,
    secondaryGlowHex: 0xff2e9a,
    accentGlowHex: 0x4ae8ff,
    rimHex: 0xc24dff,
    hemiSkyHex: 0xd69cff,
    hemiGroundHex: 0x2a0c38,
    cssAccent: '#c47dff',
  },
];

export interface PlayerStateSnapshot {
  lane: number;
  x: number;
  y: number;
  z: number;
  jumping: boolean;
  sliding: boolean;
  nitroTime: number;
  magnetTime: number;
  shieldTime: number;
  multiplierTime: number;
  stumbleTimer: number;
}

export interface GameStateSnapshot {
  screen: GameScreen;
  score: number;
  highScore: number;
  totalShards: number;
  distance: number;
  sector: number;
  shards: number;
  combo: number;
  comboTimer: number;
  nearMisses: number;
  speed: number;
  lives: number;
  cause: string;
  player: PlayerStateSnapshot;
}

export interface GameHandle {
  state: GameStateSnapshot;
  sim(seconds: number): void;
  pause(): void;
  resume(): void;
  start(): void;
  restart(): void;
  moveLane(delta: -1 | 1): void;
  jump(): void;
  slide(): void;
  activateNitro(): void;
}

declare global {
  interface Window {
    game?: GameHandle;
  }
}
