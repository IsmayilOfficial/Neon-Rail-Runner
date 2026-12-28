<div align="center">

<img src="docs/screenshots/sector09_chase.jpg" alt="Neon Rail Runner Hero Banner" width="100%" />

# ⚡ NEON RAIL RUNNER

**A high-speed 3D cyberpunk endless runner built with TypeScript, Three.js, and WebGL2.**  
Outrun the Pursuit Drone across three electrified transit rails, surf train rooftops, smash through hazards with Nitro Overdrive, evolve through shifting neon sectors, and unlock gear in the persistent Shard Shop.

<p>
  <img src="https://img.shields.io/badge/Three.js-000000?style=for-the-badge&logo=threedotjs&logoColor=24f0ff" alt="Three.js" />
  <img src="https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Vite-646CFF?style=for-the-badge&logo=vite&logoColor=white" alt="Vite" />
  <img src="https://img.shields.io/badge/WebGL2-990000?style=for-the-badge&logo=webgl&logoColor=white" alt="WebGL2" />
  <img src="https://img.shields.io/badge/License-Apache_2.0-24f0ff?style=for-the-badge" alt="License Apache 2.0" />
</p>

<p>
  <a href="#-gameplay-video--preview">Video Preview</a> •
  <a href="#-screenshots">Screenshots</a> •
  <a href="#-features">Features</a> •
  <a href="#-game-logic--architecture">Game Logic</a> •
  <a href="#-controls">Controls</a> •
  <a href="#-tech-stack--tools">Tech Stack</a> •
  <a href="#-getting-started">Run Locally</a> •
  <a href="#-author">Author</a>
</p>

</div>

---

## 🎬 Gameplay Video & Preview

> **Watch the animated preview below**, or open the **full 720p H.264 showcase video with soundtrack**:  
> ▶️ **[`docs/media/gameplay_showcase.mp4`](docs/media/gameplay_showcase.mp4)** *(1280×720 • 30fps • AAC Cyberpunk BGM)*

<div align="center">

<img src="docs/media/gameplay_showcase.gif" alt="Neon Rail Runner Showcase Reel" width="760" />

<video src="docs/media/gameplay_showcase.mp4" controls muted loop width="760" poster="docs/screenshots/sector09_chase.jpg">
  Your browser/viewer does not support inline MP4 playback. <a href="docs/media/gameplay_showcase.mp4">Download the showcase video (MP4)</a>.
</video>

</div>

<sub>*Preview reel and screenshots are stylized visual showcases highlighting the game's sectors, power-ups, drone attacks, and mechanics.*</sub>

---

## 📸 Screenshots

<table>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/sector09_chase.jpg" alt="Sector 09 Cyber Transit" width="100%" />
      <br /><strong>Sector 09 — Cyber Transit</strong><br />
      <sub>Cyan/magenta rails with the Pursuit Drone closing in.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/nitro_overdrive.jpg" alt="Nitro Overdrive Smash" width="100%" />
      <br /><strong>Nitro Overdrive — Barrier Smash</strong><br />
      <sub>Blaze straight through hazards with hitstop, sparks, and speedlines.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <img src="docs/screenshots/sector14_foundry.jpg" alt="Sector 14 Solar Foundry" width="100%" />
      <br /><strong>Sector 14 — Solar Foundry</strong><br />
      <sub>Aegis Shield bubble, ramp climb, and oncoming express warning beacon.</sub>
    </td>
    <td width="50%" align="center">
      <img src="docs/screenshots/sector22_biogrid.jpg" alt="Sector 22 Bio-Grid Lab" width="100%" />
      <br /><strong>Sector 22 — Bio-Grid Lab</strong><br />
      <sub>Patrol Drone laser slide, Magnet shard pull, and EMP drone strike.</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <img src="docs/screenshots/sector31_void.jpg" alt="Sector 31 Void Overpass" width="82%" />
      <br /><strong>Sector 31 — Void Overpass</strong><br />
      <sub>Rooftop train leaps, arcing shard trails, and 2X Score Multiplier halo.</sub>
    </td>
  </tr>
</table>

---

## ✨ Features

- **Precision 3-Lane Runner Feel** — Responsive lane snapping (`LANE_LERP_SPEED = 18`), dynamic camera banking, **coyote time** (`0.14s`), **jump/slide input buffering** (`0.15s`), fast-fall aerial slam into slide, and micro **hitstop** freeze-frames on heavy impacts.
- **Four Upgradeable Power-Ups** — Procedural multi-part 3D pickups:
  - **Nitro Overdrive**: High-speed surge that smashes straight through trains, barriers, lasers, and EMP bolts while shaking off the Pursuit Drone.
  - **Shard Magnet**: Twin-ring magnetic field that pulls nearby shards across all three rails.
  - **Aegis Shield**: Translucent hex-wireframe energy dome that absorbs one fatal hit and shatters with brief invincibility.
  - **2X Overclock**: Doubles all distance, shard, smash, and near-miss score gains.
- **Active Pursuit Drone AI** — Hovers closer after side-scrapes, pulses a screen-edge danger vignette, and telegraphs **EMP Plasma Strikes** down your lane every ~10–15s past `100m` with a floor warning strip and lock-on audio.
- **Evolving Tunnel Sectors** — Smoothly blends fog, horizon sky dome gradients, hemisphere/rim lights, and rail emissives every **250m** across 4 neon themes (`Sector 09 Cyber Transit`, `Sector 14 Solar Foundry`, `Sector 22 Bio-Grid Lab`, `Sector 31 Void Overpass`).
- **Oncoming Train Warnings & Near-Misses** — Diegetic pulsing floor warning strips plus HUD lane danger chevrons (`! L` / `! C` / `! R`), and tight side-dodges reward **NEAR MISS +150** popups and combo refreshes.
- **Persistent Shard Shop** — Bank shards every run (`localStorage`) to upgrade all 4 power-up durations up to **Level 5** and unlock **5 live-previewed Courier armor skins**.
- **Dynamic Audio & Minimal HUD** — Web Audio API mixer with separate **BGM / SFX** toggles, smooth **Nitro music tempo & filter boost** (`1.0x → 1.12x`), procedural tone SFX, decaying combo bar, floating 3D-projected score popups, and an optional on-screen touch pad.

---

## 🧠 Game Logic & Architecture

### Simulation Loop (`src/game.ts`)

The engine runs a decoupled **fixed-timestep simulation** (`FIXED_DT = 1/60s`) inside `requestAnimationFrame` with clamped frame delta (`≤ 0.05s`) and smooth exponential damping (`THREE.MathUtils.damp`) for camera tracking, banking, FOV kicks, and sector palette transitions.

```mermaid
flowchart TD
    A[Player Input<br/>Keyboard / Touch / Gamepad] --> B[InputController]
    B --> C[Fixed-Timestep Loop<br/>dt = 1/60s]
    C --> D{Screen State}
    D -->|title / shop| E[Idle Tunnel Scroll +<br/>Skin Preview Camera]
    D -->|playing| F[Speed Ramp & Distance]
    F --> G[Sector Check<br/>every 250m]
    F --> H[PlayerController Physics<br/>Coyote Time & Buffers]
    F --> I[Pursuit Drone AI<br/>Telegraph → EMP Strike]
    F --> J[ObstacleManager<br/>Wave Spawner & Magnet Pull]
    H & I & J --> K[Collision & Near-Miss Resolver]
    K --> L{Hit Result}
    L -->|Nitro Active| M[Smash Hazard + Hitstop + Burst]
    L -->|Shield Active| N[Absorb Hit + Invincible 1.15s]
    L -->|Side Scrape| O[Bounce Lane + Drone Closes]
    L -->|Fatal Hit| P[Game Over + Bank Shards]
    M & N & O & F --> Q[CyberpunkWorld Update<br/>Fog, Sky, Speedlines]
    Q --> R[EffectComposer<br/>RenderPass → Bloom → OutputPass]
```

### Physics & Game Feel Constants (`src/types.ts`, `src/player.ts`)

| Constant | Value | Purpose |
| :--- | :--- | :--- |
| `LANE_X` | `[-2.9, 0, 2.9]` | World X coordinates for Left, Center, and Right rails |
| `BASE_SPEED` / `MAX_SPEED` | `24` → `48 u/s` | Forward speed ramps via `min(48, 24 + distance * 0.015)` |
| `NITRO_BONUS_SPEED` | `+18 u/s` | Added speed during active Nitro Overdrive |
| `GRAVITY` / `JUMP_VEL` | `-36` / `14.1 u/s` | Snappy arc tuned to clear low barriers & climb ramps |
| `COYOTE_TIME` | `0.14s` | Grace window to jump after stepping off a train roof |
| `JUMP_BUFFER_TIME` | `0.15s` | Queues a jump pressed slightly before landing |
| `SLIDE_BUFFER_TIME` | `0.15s` | Queues a slide on touchdown after fast-falling (`vy ≤ -26`) |
| `COMBO_DECAY_TIME` | `4.5s` | Drops combo down 1 tier if no shard or near-miss occurs |
| `SECTOR_LENGTH` | `250m` | Distance interval between evolving neon sector transitions |
| `TRAIN_ROOF_Y` | `3.04m` | Walkable rooftop elevation matched by train ramps |

### Collision & Clearance Rules (`src/game.ts`, `src/obstacles.ts`)

The Courier hitbox has half-width `0.34m`, Z-span `±0.35m`, standing height `1.68m`, and sliding height `0.72m`:

| Hazard | Lane Coverage | Safe Clearance | Special Interaction |
| :--- | :--- | :--- | :--- |
| **Static Train** | 1 lane (`len = 12m`) | `minY ≥ 2.49m` (roof) | Side-scrape bounces to safe lane & triggers stumble |
| **Oncoming Train** | 1 lane (`+16 u/s`) | `minY ≥ 2.49m` (roof) | Triggers floor warning strip + HUD lane chevron |
| **Train Ramp** | 1 lane (`len = 9m`) | Walkable slope | Interpolates `y` smoothly from `0.2m → 3.04m` |
| **Low Barrier** | 1 lane (`len = 0.7m`) | `minY ≥ 0.88m` (jump) | Jump cleanly over with arcing shard trail |
| **High Barrier** | 1 lane (`len = 0.7m`) | `maxY ≤ 1.18m` (slide) | Slide underneath or leap above `2.7m` |
| **Patrol Laser** | 1 or 2 lanes | High: slide / Low: jump | Projected by hovering Patrol Drone with pulsing glow |
| **EMP Drone Strike** | 1 lane (`+28 u/s`) | `minY ≥ 1.55m` or dodge | Telegraphed `1.3s` ahead by Pursuit Drone charge orb |

> **Near-Miss Detection:** Passing a hazard in an adjacent lane (`1.1 ≤ |x - laneX| < 3.15`) at track level (`y < 2.2`) awards **`NEAR MISS +150 × multiplier`**, refreshes the combo decay timer, triggers an FOV kick, and emits emerald sparks.

### Scoring Formula

```text
Distance Score / frame = (speed × dt) × 2.2 × combo × (isMultiplierActive ? 2 : 1)
Shard Collected        = +100 × totalMultiplier    (every 5 streak shards raises combo, max x8)
Near Miss Bonus        = +150 × totalMultiplier    (+1 combo streak)
Nitro Pickup           = +300 × totalMultiplier
Nitro Hazard Smash     = +250 × totalMultiplier    (+ 0.038s hitstop)
```

### Procedural Wave Generator (`src/obstacles.ts`)

Waves cycle through **6 guaranteed-passable patterns** (never blocking all 3 lanes without a ramp or dodge window):
1. **Ramp + Stationary Train** + low barrier + open shard lane
2. **Dual-Lane Patrol Drone Laser** (high or low) + clear third lane
3. **Oncoming Moving Train + Stationary Train** + guaranteed open lane
4. **Staggered Security Barriers** (low / high / spaced low)
5. **Double Patrol Drone Gauntlet** (alternating low & high lasers)
6. **Twin Edge Trains** (ramp on one side, oncoming on the other, high barrier in center)

### Shard Shop Economy (`src/shop.ts`)

| Upgrade | Base Duration | Bonus / Level | Max (Lv 5) | Upgrade Costs (Shards) |
| :--- | :---: | :---: | :---: | :--- |
| **Nitro Cell** | `5.5s` | `+1.4s` | `11.1s` | `60 → 120 → 220 → 360` |
| **Shard Magnet** | `8.0s` | `+2.0s` | `16.0s` | `50 → 110 → 200 → 340` |
| **Aegis Shield** | `10.0s` | `+2.5s` | `20.0s` | `70 → 140 → 240 → 380` |
| **2X Overclock** | `9.0s` | `+2.0s` | `17.0s` | `65 → 130 → 230 → 370` |

**Unlockable Courier Skins:** `Apex Cyan` (Free) • `Crimson Pulse` (150) • `Solar Ronin` (280) • `Phantom Mint` (420) • `Void Spectre` (650).

---

## 🎮 Controls

| Action | Keyboard | Touch / Mobile | Gamepad |
| :--- | :--- | :--- | :--- |
| **Switch Left** | `A` / `←` | Swipe Left (or `<` pad) | Left Stick / D-Pad Left |
| **Switch Right** | `D` / `→` | Swipe Right (or `>` pad) | Left Stick / D-Pad Right |
| **Jump** | `W` / `↑` / `Space` | Swipe Up (or `^` pad) | `A` / Cross / D-Pad Up |
| **Slide / Fast-Fall** | `S` / `↓` | Swipe Down (or `v` pad) | `B` / Circle / D-Pad Down |
| **Pause / Resume** | `P` / `Esc` | `II` button | Start |
| **Mute All** | `M` | Separate `BGM` / `SFX` buttons | — |

---

## 🛠 Tech Stack & Tools

<div align="center">

<p>
  <img src="https://skillicons.dev/icons?i=ts,threejs,vite,nodejs,html,css,blender,python,git" alt="Languages and Tools Icons" />
</p>

| Category | Technologies & Tools |
| :--- | :--- |
| **Core Language** | TypeScript (`ES2022`, strict mode) |
| **3D Engine & Post-FX** | Three.js (`WebGL2`, `GLTFLoader`, `EffectComposer`, `UnrealBloomPass`, `ACESFilmicToneMapping`, `PMREMGenerator`) |
| **Custom Shaders** | GLSL `ShaderMaterial` (gradient sky dome, contact shadow decal) |
| **Build & Tooling** | Vite 6, Node.js 22, npm |
| **Audio** | Web Audio API (decoded MP3/WAV pool, dynamic playback rate & low-pass filter, procedural synth SFX) |
| **UI & Typography** | HTML5, CSS3, Bundled OFL Fonts (`Audiowide`, `Chakra Petch`) |
| **Persistence** | Browser `localStorage` (high score, shard bank, upgrades, skins, audio/pad prefs) |
| **3D & Audio Pipelines** | Blender + Python (`scripts/build_models.py`, `scripts/gen_sfx.py`), FFmpeg (showcase media) |

</div>

---

## 📁 Project Structure

```text
Neon-Rail-Runner/
├── index.html                  # App shell, HUD, overlays, Shard Shop UI & styles
├── package.json                # Vite + TypeScript scripts and dependencies
├── vite.config.ts              # Dev server, asset streaming & alias config
├── tsconfig.json               # TypeScript compiler configuration
├── src/
│   ├── main.ts                 # Bootstrap, font wait & asset loader entry
│   ├── game.ts                 # Main loop, collisions, camera, Drone AI, Shop & HUD
│   ├── player.ts               # Physics, coyote time, buffers, skins & power-up auras
│   ├── obstacles.ts            # Wave spawner, procedural pickups, warnings & particles
│   ├── world.ts                # Infinite tunnel, evolving sector palettes & speedlines
│   ├── input.ts                # Keyboard, pointer swipe & gamepad controller
│   ├── shop.ts                 # Upgrade/skin definitions & localStorage persistence
│   ├── assets.ts               # GLB model, texture & audio manifest loader
│   ├── shaderWarmup.ts         # Pre-run WebGL2 shader compilation helper
│   ├── types.ts                # Shared constants, sector themes & snapshots
│   └── pillowfort/
│       ├── audio.ts            # Web Audio manager (BGM/SFX mix + synth tones)
│       └── platform.ts         # localStorage state adapter
├── assets/
│   ├── models/                 # 9 GLB assets (courier, train, ramp, drones, barriers, pickups)
│   ├── textures/               # Track, tunnel wall & train hull albedo PNGs
│   ├── audio/                  # Cyberpunk BGM + 10 WAV sound effects
│   └── fonts/                  # Audiowide & Chakra Petch (OFL)
├── scripts/
│   ├── build_models.py         # Blender procedural GLB asset pipeline
│   └── gen_sfx.py              # Python procedural sound effect generator
└── docs/
    ├── screenshots/            # High-res showcase screenshots
    └── media/                  # gameplay_showcase.mp4 & gameplay_showcase.gif
```

---

## 🚀 Getting Started

### Prerequisites
- **Node.js** 18+ (Node 22 recommended)
- **npm**

### Run Locally

```bash
# 1. Clone the repository
git clone https://github.com/IsmayilOfficial/Neon-Rail-Runner.git
cd Neon-Rail-Runner

# 2. Install dependencies
npm install

# 3. Start development server (http://localhost:3000)
npm run dev
```

### Build & Lint

```bash
# Type-check with TypeScript
npm run lint

# Build production bundle into dist/
npm run build

# Preview production build
npm run preview
```

---

## 👤 Author

<div align="center">

### **IsmayilOfficial**

<p>
  <a href="https://github.com/IsmayilOfficial">
    <img src="https://img.shields.io/badge/GitHub-IsmayilOfficial-181717?style=for-the-badge&logo=github&logoColor=white" alt="GitHub IsmayilOfficial" />
  </a>
  <a href="https://github.com/IsmayilOfficial/Neon-Rail-Runner">
    <img src="https://img.shields.io/badge/Repo-Neon--Rail--Runner-24f0ff?style=for-the-badge&logo=github&logoColor=060914" alt="Repository" />
  </a>
</p>

Licensed under the **[Apache License 2.0](LICENSE)**.  
Third-party dependency licenses are documented in [`LICENSES.txt`](LICENSES.txt) and bundled fonts in [`assets/fonts/OFL.txt`](assets/fonts/OFL.txt).

</div>
