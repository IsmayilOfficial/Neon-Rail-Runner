export interface CreateAudioOptions {
  bgmVolume?: number;
  sfxVolume?: number;
  muteStorageKey?: string;
  defaultSfxMinGapMs?: number;
}

export interface PlaySfxOptions {
  rate?: number;
  jitter?: number;
  volume?: number;
}

export interface PlayBgmOptions {
  loop?: boolean;
  volume?: number;
  fadeMs?: number;
}

export interface AudioManager {
  load(manifest: Record<string, string>): Promise<void>;
  unlock(): void;
  playSfx(key: string, options?: PlaySfxOptions): void;
  playBgm(key: string, options?: PlayBgmOptions): void;
  stopBgm(fadeMs?: number): void;
  toggleMute(): void;
  isMuted(): boolean;
  dispose(): void;
}

class WebAudioManager implements AudioManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private bgmGain: GainNode | null = null;

  private buffers = new Map<string, AudioBuffer>();
  private lastSfxTimes = new Map<string, number>();

  private currentBgmSource: AudioBufferSourceNode | null = null;
  private currentBgmGain: GainNode | null = null;
  private currentBgmKey: string | null = null;

  private muted = false;
  private bgmBaseVolume = 0.42;
  private sfxBaseVolume = 0.72;
  private muteStorageKey: string;
  private defaultSfxMinGapMs: number;

  constructor(options: CreateAudioOptions = {}) {
    this.bgmBaseVolume = options.bgmVolume ?? 0.42;
    this.sfxBaseVolume = options.sfxVolume ?? 0.72;
    this.muteStorageKey = options.muteStorageKey ?? 'pillowfort_muted';
    this.defaultSfxMinGapMs = options.defaultSfxMinGapMs ?? 30;

    try {
      this.muted = localStorage.getItem(this.muteStorageKey) === 'true';
    } catch {
      this.muted = false;
    }
  }

  private initContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    try {
      const AudioCtxClass = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtxClass) return null;
      this.ctx = new AudioCtxClass();

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.setValueAtTime(this.muted ? 0 : 1, this.ctx.currentTime);
      this.masterGain.connect(this.ctx.destination);

      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.setValueAtTime(this.sfxBaseVolume, this.ctx.currentTime);
      this.sfxGain.connect(this.masterGain);

      this.bgmGain = this.ctx.createGain();
      this.bgmGain.gain.setValueAtTime(this.bgmBaseVolume, this.ctx.currentTime);
      this.bgmGain.connect(this.masterGain);

      return this.ctx;
    } catch (e) {
      console.warn('[Audio] Failed to initialize AudioContext:', e);
      return null;
    }
  }

  public async load(manifest: Record<string, string>): Promise<void> {
    const ctx = this.initContext();
    const entries = Object.entries(manifest);

    await Promise.all(
      entries.map(async ([key, url]) => {
        try {
          const res = await fetch(url);
          if (!res.ok) {
            console.warn(`[Audio] Failed to fetch sound "${key}" at "${url}": HTTP ${res.status}`);
            return;
          }
          const arrayBuffer = await res.arrayBuffer();
          if (ctx) {
            const audioBuffer = await ctx.decodeAudioData(arrayBuffer);
            this.buffers.set(key, audioBuffer);
          }
        } catch (err) {
          console.warn(`[Audio] Error loading audio asset "${key}":`, err);
        }
      })
    );
  }

  public unlock(): void {
    const ctx = this.initContext();
    if (ctx && ctx.state === 'suspended') {
      ctx.resume().catch((err) => console.warn('[Audio] Unlock resume failed:', err));
    }
  }

  public playSfx(key: string, options: PlaySfxOptions = {}): void {
    if (this.muted) return;
    const ctx = this.initContext();
    if (!ctx) return;

    const buffer = this.buffers.get(key);
    if (!buffer) return;

    const now = performance.now();
    const last = this.lastSfxTimes.get(key) ?? 0;
    if (now - last < this.defaultSfxMinGapMs) {
      return;
    }
    this.lastSfxTimes.set(key, now);

    try {
      const source = ctx.createBufferSource();
      source.buffer = buffer;

      const rate = options.rate ?? 1.0;
      const jitter = options.jitter ?? 0.0;
      const finalRate = jitter > 0 ? rate * (1 + (Math.random() - 0.5) * 2 * jitter) : rate;
      source.playbackRate.setValueAtTime(Math.max(0.1, finalRate), ctx.currentTime);

      if (options.volume !== undefined && options.volume !== 1.0) {
        const gainNode = ctx.createGain();
        gainNode.gain.setValueAtTime(Math.max(0, options.volume), ctx.currentTime);
        source.connect(gainNode);
        if (this.sfxGain) gainNode.connect(this.sfxGain);
      } else if (this.sfxGain) {
        source.connect(this.sfxGain);
      } else if (this.masterGain) {
        source.connect(this.masterGain);
      }

      source.start(0);
    } catch (err) {
      console.warn(`[Audio] Failed to play SFX "${key}":`, err);
    }
  }

  public playBgm(key: string, options: PlayBgmOptions = {}): void {
    const ctx = this.initContext();
    if (!ctx) return;

    if (this.currentBgmKey === key && this.currentBgmSource) {
      return; // Already playing this track
    }

    const buffer = this.buffers.get(key);
    if (!buffer) return;

    this.stopBgm(options.fadeMs ?? 300);

    try {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = options.loop ?? true;

      const trackGain = ctx.createGain();
      const targetVolume = options.volume ?? this.bgmBaseVolume;
      const fadeDuration = (options.fadeMs ?? 500) / 1000;

      if (fadeDuration > 0) {
        trackGain.gain.setValueAtTime(0.0001, ctx.currentTime);
        trackGain.gain.linearRampToValueAtTime(targetVolume, ctx.currentTime + fadeDuration);
      } else {
        trackGain.gain.setValueAtTime(targetVolume, ctx.currentTime);
      }

      if (this.bgmGain) {
        trackGain.connect(this.bgmGain);
      } else if (this.masterGain) {
        trackGain.connect(this.masterGain);
      }

      source.connect(trackGain);
      source.start(0);

      this.currentBgmSource = source;
      this.currentBgmGain = trackGain;
      this.currentBgmKey = key;
    } catch (err) {
      console.warn(`[Audio] Failed to play BGM "${key}":`, err);
    }
  }

  public stopBgm(fadeMs = 300): void {
    if (!this.currentBgmSource || !this.ctx) return;
    const ctx = this.ctx;
    const oldSource = this.currentBgmSource;
    const oldGain = this.currentBgmGain;
    const fadeDuration = fadeMs / 1000;

    this.currentBgmSource = null;
    this.currentBgmGain = null;
    this.currentBgmKey = null;

    try {
      if (oldGain && fadeDuration > 0) {
        oldGain.gain.setValueAtTime(oldGain.gain.value, ctx.currentTime);
        oldGain.gain.linearRampToValueAtTime(0.0001, ctx.currentTime + fadeDuration);
        setTimeout(() => {
          try {
            oldSource.stop();
            oldSource.disconnect();
          } catch {
            // Already stopped
          }
        }, fadeMs + 50);
      } else {
        oldSource.stop();
        oldSource.disconnect();
      }
    } catch {
      // Ignore
    }
  }

  public toggleMute(): void {
    this.muted = !this.muted;
    try {
      localStorage.setItem(this.muteStorageKey, String(this.muted));
    } catch {
      // Ignore
    }

    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setValueAtTime(this.muted ? 0 : 1, this.ctx.currentTime);
    }
  }

  public isMuted(): boolean {
    return this.muted;
  }

  public dispose(): void {
    this.stopBgm(0);
    if (this.ctx && this.ctx.state !== 'closed') {
      this.ctx.close().catch(() => {});
    }
    this.buffers.clear();
    this.lastSfxTimes.clear();
  }
}

export function createAudio(options: CreateAudioOptions = {}): AudioManager {
  return new WebAudioManager(options);
}
