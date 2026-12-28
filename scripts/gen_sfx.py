#!/usr/bin/env python3
"""Generate crisp, layered cyberpunk SFX WAV files for Neon Rail Runner."""
import os
import wave
import numpy as np

SR = 44100
OUT_DIR = "assets/audio"
os.makedirs(OUT_DIR, exist_ok=True)


def save_wav(filename: str, data: np.ndarray) -> None:
    peak = np.max(np.abs(data))
    if peak > 0:
        data = data / max(peak, 1.0) * 0.88
    pcm = np.clip(data * 32767.0, -32768, 32767).astype(np.int16)
    path = os.path.join(OUT_DIR, filename)
    with wave.open(path, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())


def env_exp(t: np.ndarray, attack: float, decay: float) -> np.ndarray:
    att = np.clip(t / max(attack, 1e-5), 0.0, 1.0)
    dec = np.exp(-np.maximum(t - attack, 0.0) / max(decay, 1e-5))
    return att * dec


def gen_lane() -> np.ndarray:
    dur = 0.14
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    freq = 280.0 + 620.0 * (t / dur) ** 0.7
    phase = 2.0 * np.pi * np.cumsum(freq) / SR
    tone = np.sin(phase) * 0.55 + np.sin(phase * 2.0) * 0.2
    rng = np.random.default_rng(1)
    noise = rng.normal(0, 1, len(t))
    # simple moving-average high-pass swoosh
    hp = noise - np.convolve(noise, np.ones(8) / 8, mode="same")
    e = env_exp(t, 0.008, 0.045)
    return (tone + hp * 0.25) * e


def gen_jump() -> np.ndarray:
    dur = 0.26
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    freq = 180.0 * (3.6 ** (t / dur))
    phase = 2.0 * np.pi * np.cumsum(freq) / SR
    sig = np.sin(phase) * 0.65 + np.tanh(np.sin(phase * 0.5) * 1.6) * 0.25
    # servo chirp overtone
    chirp = np.sin(2.0 * np.pi * (880.0 + 440.0 * t / dur) * t) * 0.18 * env_exp(t, 0.005, 0.06)
    return (sig * env_exp(t, 0.01, 0.09) + chirp) * 0.9


def gen_slide() -> np.ndarray:
    dur = 0.30
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    rng = np.random.default_rng(2)
    noise = rng.normal(0, 1, len(t))
    # band-shaped metallic slide whoosh
    lp1 = np.convolve(noise, np.ones(5) / 5, mode="same")
    lp2 = np.convolve(noise, np.ones(24) / 24, mode="same")
    bp = lp1 - lp2
    freq = 360.0 * np.exp(-t * 5.0) + 95.0
    phase = 2.0 * np.pi * np.cumsum(freq) / SR
    sub = np.sin(phase) * 0.35
    e = env_exp(t, 0.015, 0.12)
    return (bp * 1.1 + sub) * e


def gen_shard() -> np.ndarray:
    dur = 0.24
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    # bright cyberpunk crystalline arpeggio ding (E6 -> B6)
    f1 = 1318.5
    f2 = 1975.5
    s1 = (np.sin(2 * np.pi * f1 * t) + 0.35 * np.sin(2 * np.pi * f1 * 2 * t)) * env_exp(t, 0.004, 0.07)
    t2 = np.maximum(t - 0.045, 0.0)
    mask2 = (t >= 0.045).astype(float)
    s2 = (np.sin(2 * np.pi * f2 * t2) + 0.3 * np.sin(2 * np.pi * f2 * 2 * t2)) * env_exp(t2, 0.004, 0.09) * mask2
    return (s1 * 0.6 + s2 * 0.7)


def gen_nitro() -> np.ndarray:
    dur = 0.65
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    # rising turbine + power chord sweep
    f_base = 110.0 * (4.0 ** (t / dur))
    p1 = 2 * np.pi * np.cumsum(f_base) / SR
    p2 = 2 * np.pi * np.cumsum(f_base * 1.5) / SR
    p3 = 2 * np.pi * np.cumsum(f_base * 2.0) / SR
    chord = (np.tanh(np.sin(p1) * 2.0) * 0.45 + np.sin(p2) * 0.3 + np.sin(p3) * 0.25)
    rng = np.random.default_rng(3)
    whoosh = np.convolve(rng.normal(0, 1, len(t)), np.ones(10) / 10, mode="same") * 0.35
    e = env_exp(t, 0.04, 0.32)
    return (chord + whoosh) * e


def gen_smash() -> np.ndarray:
    dur = 0.34
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    # punchy metallic shatter & bass boom during nitro smash
    f_boom = 140.0 * np.exp(-t * 14.0) + 42.0
    p_boom = 2 * np.pi * np.cumsum(f_boom) / SR
    boom = np.tanh(np.sin(p_boom) * 2.4) * env_exp(t, 0.003, 0.11)
    rng = np.random.default_rng(4)
    crunch = rng.normal(0, 1, len(t))
    crunch = (crunch - np.convolve(crunch, np.ones(6) / 6, mode="same")) * env_exp(t, 0.002, 0.07)
    ring = np.sin(2 * np.pi * 640 * t) * np.sin(2 * np.pi * 910 * t) * env_exp(t, 0.003, 0.09)
    return boom * 0.8 + crunch * 0.55 + ring * 0.3


def gen_stumble() -> np.ndarray:
    dur = 0.28
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    f = 190.0 * np.exp(-t * 8.0) + 65.0
    p = 2 * np.pi * np.cumsum(f) / SR
    thud = np.tanh(np.sin(p) * 2.2) * env_exp(t, 0.004, 0.09)
    buzz = np.sign(np.sin(2 * np.pi * 120 * t)) * 0.22 * env_exp(t, 0.005, 0.08)
    return thud * 0.75 + buzz


def gen_laser() -> np.ndarray:
    dur = 0.22
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    f = 1200.0 * np.exp(-t * 9.0) + 260.0
    p = 2 * np.pi * np.cumsum(f) / SR
    sig = np.tanh(np.sin(p) * 2.5) * 0.5 + np.sin(p * 2.0) * 0.25
    return sig * env_exp(t, 0.005, 0.09)


def gen_gameover() -> np.ndarray:
    dur = 0.75
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    # descending cyber power-down + impact
    f1 = 220.0 * np.exp(-t * 3.2) + 45.0
    p1 = 2 * np.pi * np.cumsum(f1) / SR
    powerdown = np.tanh(np.sin(p1) * 2.0) * 0.55 * env_exp(t, 0.01, 0.38)
    f2 = 330.0 * np.exp(-t * 4.5) + 60.0
    p2 = 2 * np.pi * np.cumsum(f2) / SR
    dissonance = np.sin(p2) * 0.35 * env_exp(t, 0.01, 0.30)
    rng = np.random.default_rng(5)
    impact = np.convolve(rng.normal(0, 1, len(t)), np.ones(8) / 8, mode="same") * env_exp(t, 0.002, 0.12) * 0.6
    return powerdown + dissonance + impact


def gen_ui() -> np.ndarray:
    dur = 0.10
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    s = np.sin(2 * np.pi * 880 * t) * 0.6 + np.sin(2 * np.pi * 1320 * t) * 0.3
    return s * env_exp(t, 0.003, 0.03)


if __name__ == "__main__":
    sounds = {
        "sfx_lane.wav": gen_lane(),
        "sfx_jump.wav": gen_jump(),
        "sfx_slide.wav": gen_slide(),
        "sfx_shard.wav": gen_shard(),
        "sfx_nitro.wav": gen_nitro(),
        "sfx_smash.wav": gen_smash(),
        "sfx_stumble.wav": gen_stumble(),
        "sfx_laser.wav": gen_laser(),
        "sfx_gameover.wav": gen_gameover(),
        "sfx_ui.wav": gen_ui(),
    }
    for name, wav in sounds.items():
        save_wav(name, wav)
        print(f"Wrote {OUT_DIR}/{name} ({len(wav)/SR:.2f}s)")
