export type GameScreen = 'title' | 'playing' | 'paused' | 'gameover';

export const LANE_X = [-2.9, 0, 2.9] as const;
export const LANE_WIDTH = 2.9;
export const TRACK_SEGMENT_LEN = 24;
export const NUM_TRACK_SEGMENTS = 9;
export const BASE_SPEED = 24;
export const MAX_SPEED = 46;
export const NITRO_BONUS_SPEED = 18;
export const NITRO_DURATION = 5.5;
export const TRAIN_ROOF_Y = 3.04;

export interface PlayerStateSnapshot {
  lane: number;
  x: number;
  y: number;
  z: number;
  jumping: boolean;
  sliding: boolean;
  nitroTime: number;
  stumbleTimer: number;
}

export interface GameStateSnapshot {
  screen: GameScreen;
  score: number;
  highScore: number;
  distance: number;
  shards: number;
  combo: number;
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
