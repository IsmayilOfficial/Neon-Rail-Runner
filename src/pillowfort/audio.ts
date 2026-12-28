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

export type ToneSfxKind =
  | 'magnet'
  | 'shield'
  | 'shield_break'
  | 'multiplier'
  | 'nearmiss'
  | 'drone_lock'
  | 'drone_fire'
  | 'sector'
  | 'buy'
  | 'error';

export interface AudioManager {
  load(manifest: Record<string, string>): Promise<void>;
  unlock(): void;
  playSfx(key: string, options?: PlaySfxOptions): void;
  playTone(kind: ToneSfxKind): void;
  playBgm(key: string, options?: PlayBgmOptions): void;
  stopBgm(fadeMs?: number): void;
  setBgmPlaybackRate(rate: number): void;
  setBgmMuted(muted: boolean): void;
  setSfxMuted(muted: boolean): void;
  isBgmMuted(): boolean;
  isSfxMuted(): boolean;
  toggleBgmMute(): void;
  toggleSfxMute(): void;
  toggleMute(): void;
  isMuted(): boolean;
  dispose(): void;
}

class WebAudioManager implements AudioManager {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private bgmGain: GainNode | null = null;
  private bgmFilter: BiquadFilterNode | null = null;

  private buffers = new Map<string, AudioBuffer>();
  private lastSfxTimes = new Map<string, number>();

  private currentBgmSource: AudioBufferSourceNode | null = null;
  private currentBgmGain: GainNode | null = null;
  private currentBgmKey: string | null = null;

  private bgmMuted = false;
  private sfxMuted = false;
  private bgmBaseVolume = 0.42;
  private sfxBaseVolume = 0.72;
  private muteStorageKey: string;
  private defaultSfxMinGapMs: number;
  private targetBgmRate = 1.0;

  constructor(options: CreateAudioOptions = {}) {
    this.bgmBaseVolume = options.bgmVolume ?? 0.42;
    this.sfxBaseVolume = options.sfxVolume ?? 0.72;
    this.muteStorageKey = options.muteStorageKey ?? 'pillowfort_muted';
    this.defaultSfxMinGapMs = options.defaultSfxMinGapMs ?? 30;

    try {
      const legacyMuted = localStorage.getItem(this.muteStorageKey) === 'true';
      const savedBgm = localStorage.getItem(`${this.muteStorageKey}_bgm`);
      const savedSfx = localStorage.getItem(`${this.muteStorageKey}_sfx`);
      this.bgmMuted = savedBgm !== null ? savedBgm === 'true' : legacyMuted;
      this.sfxMuted = savedSfx !== null ? savedSfx === 'true' : legacyMuted;
    } catch {
      this.bgmMuted = false;
      this.sfxMuted = false;
    }
  }

  private initContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    try {
      const AudioCtxClass =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtxClass) return null;
      this.ctx = new AudioCtxClass();

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.setValueAtTime(1, this.ctx.currentTime);
      this.masterGain.connect(this.ctx.destination);

      this.sfxGain = this.ctx.createGain();
      this.sfxGain.gain.setValueAtTime(this.sfxMuted ? 0 : this.sfxBaseVolume, this.ctx.currentTime);
      this.sfxGain.connect(this.masterGain);

      this.bgmFilter = this.ctx.createBiquadFilter();
      this.bgmFilter.type = 'lowpass';
      this.bgmFilter.frequency.setValueAtTime(14000, this.ctx.currentTime);
      this.bgmFilter.Q.setValueAtTime(0.7, this.ctx.currentTime);

      this.bgmGain = this.ctx.createGain();
      this.bgmGain.gain.setValueAtTime(this.bgmMuted ? 0 : this.bgmBaseVolume, this.ctx.currentTime);
      this.bgmFilter.connect(this.bgmGain);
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
    if (this.sfxMuted) return;
    const ctx = this.initContext();
    if (!ctx) return;

    const buffer = this.buffers.get(key);
    if (!buffer) return;

    const now = performance.now();
    const last = this.lastSfxTimes.get(key) ?? 0;
    if (now - last < this.defaultSfxMinGapMs) return;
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

  public playTone(kind: ToneSfxKind): void {
    if (this.sfxMuted) return;
    const ctx = this.initContext();
    if (!ctx || !this.sfxGain) return;

    const now = ctx.currentTime;
    const playNote = (
      freqStart: number,
      freqEnd: number,
      duration: number,
      type: OscillatorType,
      vol: number,
      delay = 0
    ) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freqStart, now + delay);
      if (freqEnd !== freqStart) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + delay + duration);
      }
      gain.gain.setValueAtTime(0.0001, now + delay);
      gain.gain.linearRampToValueAtTime(vol, now + delay + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + duration);
      osc.connect(gain);
      gain.connect(this.sfxGain!);
      osc.start(now + delay);
      osc.stop(now + delay + duration + 0.02);
    };

    try {
      switch (kind) {
        case 'magnet':
          playNote(320, 740, 0.14, 'triangle', 0.24, 0);
          playNote(480, 960, 0.18, 'sine', 0.22, 0.07);
          break;
        case 'shield':
          playNote(260, 520, 0.18, 'sine', 0.24, 0);
          playNote(520, 780, 0.26, 'triangle', 0.2, 0.08);
          break;
        case 'shield_break':
          playNote(720, 140, 0.28, 'sawtooth', 0.26, 0);
          playNote(1120, 220, 0.18, 'square', 0.12, 0.03);
          break;
        case 'multiplier':
          playNote(440, 660, 0.12, 'triangle', 0.24, 0);
          playNote(660, 880, 0.14, 'triangle', 0.24, 0.07);
          playNote(880, 1320, 0.22, 'sine', 0.22, 0.14);
          break;
        case 'nearmiss':
          playNote(620, 1180, 0.12, 'sine', 0.18, 0);
          break;
        case 'drone_lock':
          playNote(880, 880, 0.07, 'square', 0.1, 0);
          playNote(1040, 1040, 0.07, 'square', 0.1, 0.12);
          break;
        case 'drone_fire':
          playNote(560, 95, 0.26, 'sawtooth', 0.24, 0);
          break;
        case 'sector':
          playNote(220, 440, 0.22, 'triangle', 0.18, 0);
          playNote(330, 660, 0.28, 'sine', 0.18, 0.1);
          playNote(554, 880, 0.34, 'sine', 0.16, 0.2);
          break;
        case 'buy':
          playNote(523, 784, 0.12, 'triangle', 0.22, 0);
          playNote(784, 1046, 0.2, 'sine', 0.22, 0.08);
          break;
        case 'error':
          playNote(200, 140, 0.14, 'sawtooth', 0.15, 0);
          break;
      }
    } catch {
      // Ignore audio synth errors on constrained browsers
    }
  }

  public playBgm(key: string, options: PlayBgmOptions = {}): void {
    const ctx = this.initContext();
    if (!ctx) return;

    if (this.currentBgmKey === key && this.currentBgmSource) return;

    const buffer = this.buffers.get(key);
    if (!buffer) return;

    this.stopBgm(options.fadeMs ?? 300);

    try {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = options.loop ?? true;
      source.playbackRate.setValueAtTime(this.targetBgmRate, ctx.currentTime);

      const trackGain = ctx.createGain();
      const targetVolume = options.volume ?? this.bgmBaseVolume;
      const fadeDuration = (options.fadeMs ?? 500) / 1000;

      if (fadeDuration > 0) {
        trackGain.gain.setValueAtTime(0.0001, ctx.currentTime);
        trackGain.gain.linearRampToValueAtTime(targetVolume, ctx.currentTime + fadeDuration);
      } else {
        trackGain.gain.setValueAtTime(targetVolume, ctx.currentTime);
      }

      if (this.bgmFilter) {
        trackGain.connect(this.bgmFilter);
      } else if (this.bgmGain) {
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

  public setBgmPlaybackRate(rate: number): void {
    const clamped = Math.max(0.75, Math.min(1.35, rate));
    this.targetBgmRate = clamped;
    if (this.ctx && this.currentBgmSource) {
      try {
        this.currentBgmSource.playbackRate.setTargetAtTime(clamped, this.ctx.currentTime, 0.2);
      } catch {
        // Fallback direct set
        this.currentBgmSource.playbackRate.value = clamped;
      }
    }
    if (this.ctx && this.bgmFilter) {
      const freq = clamped > 1.05 ? 18500 : clamped < 0.96 ? 1400 : 12000;
      try {
        this.bgmFilter.frequency.setTargetAtTime(freq, this.ctx.currentTime, 0.22);
      } catch {
        // Ignore
      }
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

  public setBgmMuted(muted: boolean): void {
    this.bgmMuted = muted;
    try {
      localStorage.setItem(`${this.muteStorageKey}_bgm`, String(muted));
    } catch {
      // Ignore
    }
    if (this.bgmGain && this.ctx) {
      this.bgmGain.gain.setValueAtTime(muted ? 0 : this.bgmBaseVolume, this.ctx.currentTime);
    }
  }

  public setSfxMuted(muted: boolean): void {
    this.sfxMuted = muted;
    try {
      localStorage.setItem(`${this.muteStorageKey}_sfx`, String(muted));
    } catch {
      // Ignore
    }
    if (this.sfxGain && this.ctx) {
      this.sfxGain.gain.setValueAtTime(muted ? 0 : this.sfxBaseVolume, this.ctx.currentTime);
    }
  }

  public isBgmMuted(): boolean {
    return this.bgmMuted;
  }

  public isSfxMuted(): boolean {
    return this.sfxMuted;
  }

  public toggleBgmMute(): void {
    this.setBgmMuted(!this.bgmMuted);
  }

  public toggleSfxMute(): void {
    this.setSfxMuted(!this.sfxMuted);
  }

  public toggleMute(): void {
    const next = !(this.bgmMuted && this.sfxMuted);
    this.setBgmMuted(next);
    this.setSfxMuted(next);
  }

  public isMuted(): boolean {
    return this.bgmMuted && this.sfxMuted;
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
