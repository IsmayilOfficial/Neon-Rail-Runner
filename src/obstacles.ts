import * as THREE from 'three';
import { LANE_X, TRAIN_ROOF_Y } from './types';
import type { LoadedModels } from './assets';

export type HazardKind =
  | 'train_static'
  | 'train_moving'
  | 'train_ramp'
  | 'barrier_low'
  | 'barrier_high'
  | 'patrol_laser'
  | 'drone_strike';

export interface HazardEntity {
  id: number;
  kind: HazardKind;
  lane: number;
  lanesCovered: number[];
  mesh: THREE.Object3D;
  z: number;
  length: number;
  extraSpeed: number;
  laserHigh: boolean;
  smashed: boolean;
  nearMissed: boolean;
  smashVx: number;
  smashVy: number;
  smashVz: number;
  smashSpin: number;
}

export type CollectibleKind = 'shard' | 'nitro' | 'magnet' | 'shield' | 'multiplier';

export interface CollectibleEntity {
  kind: CollectibleKind;
  lane: number;
  mesh: THREE.Object3D;
  x: number;
  y: number;
  z: number;
  collected: boolean;
  phase: number;
}

interface Particle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  maxLife: number;
  scale: number;
}

function createMagnetPickup(): THREE.Group {
  const g = new THREE.Group();
  const metalMat = new THREE.MeshStandardMaterial({
    color: 0x20324e,
    metalness: 0.85,
    roughness: 0.22,
  });
  const cyanMat = new THREE.MeshStandardMaterial({
    color: 0x20f0ff,
    emissive: 0x10d8ff,
    emissiveIntensity: 2.2,
    roughness: 0.2,
  });
  const redMat = new THREE.MeshStandardMaterial({
    color: 0xff2e68,
    emissive: 0xff1e56,
    emissiveIntensity: 1.9,
    roughness: 0.2,
  });

  // Curved U-shaped core
  const arc = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.11, 10, 20, Math.PI), metalMat);
  arc.rotation.z = Math.PI;
  arc.position.y = 0.08;
  g.add(arc);

  // Two pole legs
  const legGeo = new THREE.CylinderGeometry(0.11, 0.11, 0.26, 10);
  const legL = new THREE.Mesh(legGeo, cyanMat);
  legL.position.set(-0.32, 0.2, 0);
  const legR = new THREE.Mesh(legGeo, redMat);
  legR.position.set(0.32, 0.2, 0);
  g.add(legL, legR);

  // Outer rotating orbital ring
  const halo = new THREE.Mesh(
    new THREE.TorusGeometry(0.56, 0.025, 8, 28),
    new THREE.MeshBasicMaterial({
      color: 0x38e8ff,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  halo.rotation.x = Math.PI * 0.4;
  g.add(halo);
  return g;
}

function createShieldPickup(): THREE.Group {
  const g = new THREE.Group();
  const coreMat = new THREE.MeshStandardMaterial({
    color: 0x38f8b8,
    emissive: 0x18e09e,
    emissiveIntensity: 2.0,
    roughness: 0.15,
    metalness: 0.35,
  });
  const ringMat = new THREE.MeshStandardMaterial({
    color: 0x90ffe0,
    metalness: 0.88,
    roughness: 0.18,
  });

  const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.34, 0), coreMat);
  g.add(core);

  const ring1 = new THREE.Mesh(new THREE.TorusGeometry(0.52, 0.04, 8, 24), ringMat);
  ring1.rotation.x = Math.PI * 0.32;
  const ring2 = new THREE.Mesh(new THREE.TorusGeometry(0.52, 0.04, 8, 24), ringMat);
  ring2.rotation.y = Math.PI * 0.5;
  ring2.rotation.x = -Math.PI * 0.28;
  g.add(ring1, ring2);
  return g;
}

function createMultiplierPickup(): THREE.Group {
  const g = new THREE.Group();
  const goldMat = new THREE.MeshStandardMaterial({
    color: 0xffd24c,
    emissive: 0xff9e1c,
    emissiveIntensity: 1.9,
    metalness: 0.75,
    roughness: 0.2,
  });
  const magMat = new THREE.MeshStandardMaterial({
    color: 0xff3ca6,
    emissive: 0xff2494,
    emissiveIntensity: 2.1,
    roughness: 0.2,
  });

  // Crossed X crystal representing 2X score
  const barGeo = new THREE.BoxGeometry(0.68, 0.14, 0.14);
  const b1 = new THREE.Mesh(barGeo, goldMat);
  b1.rotation.z = Math.PI / 4;
  const b2 = new THREE.Mesh(barGeo, magMat);
  b2.rotation.z = -Math.PI / 4;
  g.add(b1, b2);

  const halo = new THREE.Mesh(
    new THREE.TorusGeometry(0.56, 0.032, 8, 6),
    goldMat
  );
  g.add(halo);
  return g;
}

function createDroneStrikeMesh(): THREE.Group {
  const g = new THREE.Group();
  const coreMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
  });
  const glowMat = new THREE.MeshStandardMaterial({
    color: 0xff2052,
    emissive: 0xff1644,
    emissiveIntensity: 3.6,
    transparent: true,
    opacity: 0.9,
    roughness: 0.1,
  });

  // Energy spear / bolt hurtling down the lane
  const core = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 3.8, 10), coreMat);
  core.rotation.x = Math.PI / 2;
  core.position.y = 0.85;
  g.add(core);

  const outer = new THREE.Mesh(new THREE.CylinderGeometry(0.38, 0.38, 4.2, 12), glowMat);
  outer.rotation.x = Math.PI / 2;
  outer.position.y = 0.85;
  g.add(outer);

  // Two shockwave rings
  const ringGeo = new THREE.TorusGeometry(0.68, 0.06, 8, 20);
  const r1 = new THREE.Mesh(ringGeo, glowMat);
  r1.position.set(0, 0.85, -1.2);
  const r2 = new THREE.Mesh(ringGeo, glowMat);
  r2.position.set(0, 0.85, 1.0);
  g.add(r1, r2);
  return g;
}

export class ObstacleManager {
  public readonly group = new THREE.Group();
  public hazards: HazardEntity[] = [];
  public collectibles: CollectibleEntity[] = [];

  private readonly models: LoadedModels;
  private readonly magnetTemplate: THREE.Group;
  private readonly shieldTemplate: THREE.Group;
  private readonly multiplierTemplate: THREE.Group;
  private readonly droneStrikeTemplate: THREE.Group;
  private readonly warningStrips: THREE.Mesh[] = [];
  private readonly warningMat: THREE.MeshBasicMaterial;
  private readonly droneTargetStrip: THREE.Mesh;
  private readonly droneTargetMat: THREE.MeshBasicMaterial;

  private nextId = 1;
  private spawnCursorZ = -48;
  private waveCount = 0;

  // Shared laser beam geometry & glowing material
  private readonly laserMat: THREE.MeshStandardMaterial;

  // Pooled InstancedMesh particles (zero runtime material cloning)
  private readonly MAX_PARTICLES = 150;
  private readonly particles: Particle[] = [];
  private readonly particleMesh: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();
  private readonly tempColor = new THREE.Color();

  constructor(scene: THREE.Scene, models: LoadedModels) {
    this.models = models;
    scene.add(this.group);

    this.magnetTemplate = createMagnetPickup();
    this.shieldTemplate = createShieldPickup();
    this.multiplierTemplate = createMultiplierPickup();
    this.droneStrikeTemplate = createDroneStrikeMesh();

    // Pre-build 3 diegetic floor warning strips for oncoming trains
    const warnGeo = new THREE.PlaneGeometry(2.15, 72);
    warnGeo.rotateX(-Math.PI / 2);
    this.warningMat = new THREE.MeshBasicMaterial({
      color: 0xff2848,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    });
    for (let i = 0; i < 3; i++) {
      const strip = new THREE.Mesh(warnGeo, this.warningMat.clone());
      strip.position.set(LANE_X[i], 0.045, -36);
      strip.visible = false;
      this.warningStrips.push(strip);
      scene.add(strip);
    }

    // Telegraph strip for Pursuit Drone EMP strike
    const dGeo = new THREE.PlaneGeometry(2.35, 36);
    dGeo.rotateX(-Math.PI / 2);
    this.droneTargetMat = new THREE.MeshBasicMaterial({
      color: 0xff1e56,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    });
    this.droneTargetStrip = new THREE.Mesh(dGeo, this.droneTargetMat);
    this.droneTargetStrip.position.set(0, 0.06, -12);
    this.droneTargetStrip.visible = false;
    scene.add(this.droneTargetStrip);

    this.laserMat = new THREE.MeshStandardMaterial({
      color: 0xff1678,
      emissive: 0xff1066,
      emissiveIntensity: 3.4,
      roughness: 0.15,
      transparent: true,
      opacity: 0.92,
    });

    const pGeo = new THREE.OctahedronGeometry(0.14, 0);
    const pMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.particleMesh = new THREE.InstancedMesh(pGeo, pMat, this.MAX_PARTICLES);
    this.particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.particleMesh.frustumCulled = false;

    const initColor = new THREE.Color(0x24f0ff);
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
        scale: 0,
      });
      this.dummy.position.set(0, -50, 0);
      this.dummy.scale.setScalar(0.001);
      this.dummy.updateMatrix();
      this.particleMesh.setMatrixAt(i, this.dummy.matrix);
      this.particleMesh.setColorAt(i, initColor);
    }
    this.particleMesh.instanceMatrix.needsUpdate = true;
    if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;
    scene.add(this.particleMesh);
  }

  public getWarmupObjects(): THREE.Object3D[] {
    return [
      this.magnetTemplate,
      this.shieldTemplate,
      this.multiplierTemplate,
      this.droneStrikeTemplate,
    ];
  }

  public reset(): void {
    for (const h of this.hazards) this.group.remove(h.mesh);
    for (const c of this.collectibles) this.group.remove(c.mesh);
    this.hazards = [];
    this.collectibles = [];
    this.waveCount = 0;
    this.spawnCursorZ = -48;

    for (const strip of this.warningStrips) strip.visible = false;
    this.droneTargetStrip.visible = false;

    for (const p of this.particles) {
      p.active = false;
      p.life = 0;
    }

    // Pre-populate opening sightline with inviting shards and first waves
    this.spawnShardLine(1, -18, 5, 3.0, 0.75);
    while (this.spawnCursorZ > -180) {
      this.spawnNextWave();
    }
  }

  public setDroneTelegraphVisual(active: boolean, lane: number, chargeFrac: number, time: number): void {
    if (!active) {
      this.droneTargetStrip.visible = false;
      return;
    }
    this.droneTargetStrip.visible = true;
    this.droneTargetStrip.position.x = LANE_X[lane] ?? 0;
    const pulse = 0.5 + Math.abs(Math.sin(time * (14 + chargeFrac * 18))) * 0.5;
    this.droneTargetMat.opacity = (0.18 + chargeFrac * 0.34) * pulse;
  }

  public spawnDroneStrike(lane: number): void {
    const mesh = this.droneStrikeTemplate.clone(true);
    mesh.position.set(LANE_X[lane], 0, -56);
    this.group.add(mesh);
    this.hazards.push({
      id: this.nextId++,
      kind: 'drone_strike',
      lane,
      lanesCovered: [lane],
      mesh,
      z: -56,
      length: 4.2,
      extraSpeed: 28,
      laserHigh: false,
      smashed: false,
      nearMissed: false,
      smashVx: 0,
      smashVy: 0,
      smashVz: 0,
      smashSpin: 0,
    });
  }

  public spawnBurst(x: number, y: number, z: number, colorHex: number, count: number, speedScale = 1.0): void {
    this.tempColor.setHex(colorHex);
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
      p.vy = (2.0 + Math.random() * 6.5) * speedScale;
      p.vz = Math.sin(angle) * spd;
      p.maxLife = 0.35 + Math.random() * 0.35;
      p.life = p.maxLife;
      p.scale = 0.7 + Math.random() * 1.1;
      this.particleMesh.setColorAt(i, this.tempColor);
      spawned++;
    }
    if (spawned > 0 && this.particleMesh.instanceColor) {
      this.particleMesh.instanceColor.needsUpdate = true;
    }
  }

  /** Pulls nearby uncollected shards smoothly toward player while Magnet power-up is active. */
  public pullShardsToward(playerX: number, playerY: number, dt: number): void {
    const pullFactor = 1 - Math.exp(-16 * dt);
    for (const c of this.collectibles) {
      if (c.collected || c.kind !== 'shard') continue;
      if (c.z > 2.2 || c.z < -18) continue;
      const dx = playerX - c.x;
      const dy = playerY + 0.9 - c.y;
      if (Math.abs(dx) < 8.5) {
        c.x += dx * pullFactor;
        c.y += dy * pullFactor;
        c.z += (0 - c.z) * (1 - Math.exp(-6 * dt));
        c.mesh.position.x = c.x;
        c.mesh.position.y = c.y;
        c.mesh.position.z = c.z;
      }
    }
  }

  /** Returns which lanes currently have oncoming moving trains approaching. */
  public getIncomingTrainLanes(): [boolean, boolean, boolean] {
    const lanes: [boolean, boolean, boolean] = [false, false, false];
    for (const h of this.hazards) {
      if (h.smashed || h.kind !== 'train_moving') continue;
      if (h.z < -8 && h.z > -155) {
        lanes[h.lane] = true;
      }
    }
    return lanes;
  }

  private spawnTrain(lane: number, z: number, moving: boolean): void {
    const mesh = this.models.train.clone(true);
    mesh.position.set(LANE_X[lane], 0, z);
    this.group.add(mesh);
    this.hazards.push({
      id: this.nextId++,
      kind: moving ? 'train_moving' : 'train_static',
      lane,
      lanesCovered: [lane],
      mesh,
      z,
      length: 12.0,
      extraSpeed: moving ? 16 : 0,
      laserHigh: false,
      smashed: false,
      nearMissed: false,
      smashVx: 0,
      smashVy: 0,
      smashVz: 0,
      smashSpin: 0,
    });
  }

  private pickPowerupKind(): CollectibleKind {
    const r = Math.random();
    if (r < 0.28) return 'nitro';
    if (r < 0.56) return 'magnet';
    if (r < 0.80) return 'shield';
    return 'multiplier';
  }

  private spawnRampWithTrain(lane: number, z: number, withPowerup: boolean): void {
    const rampMesh = this.models.trainRamp.clone(true);
    rampMesh.position.set(LANE_X[lane], 0, z);
    this.group.add(rampMesh);
    this.hazards.push({
      id: this.nextId++,
      kind: 'train_ramp',
      lane,
      lanesCovered: [lane],
      mesh: rampMesh,
      z,
      length: 9.0,
      extraSpeed: 0,
      laserHigh: false,
      smashed: false,
      nearMissed: true,
      smashVx: 0,
      smashVy: 0,
      smashVz: 0,
      smashSpin: 0,
    });

    this.spawnTrain(lane, z - 10.5, false);

    // Reward shards climbing ramp & running across roof
    for (let i = 0; i < 4; i++) {
      const frac = i / 3;
      const sz = z + 3.2 - frac * 7.2;
      const sy = 0.9 + frac * (TRAIN_ROOF_Y - 0.15);
      this.spawnCollectible('shard', lane, sy, sz);
    }
    this.spawnShardLine(lane, z - 7.0, 4, 2.6, TRAIN_ROOF_Y + 0.75);
    if (withPowerup) {
      this.spawnCollectible(this.pickPowerupKind(), lane, TRAIN_ROOF_Y + 0.95, z - 14.5);
    }
  }

  private spawnBarrier(lane: number, z: number, high: boolean): void {
    const mesh = (high ? this.models.barrierHigh : this.models.barrierLow).clone(true);
    mesh.position.set(LANE_X[lane], 0, z);
    this.group.add(mesh);
    this.hazards.push({
      id: this.nextId++,
      kind: high ? 'barrier_high' : 'barrier_low',
      lane,
      lanesCovered: [lane],
      mesh,
      z,
      length: 0.7,
      extraSpeed: 0,
      laserHigh: high,
      smashed: false,
      nearMissed: false,
      smashVx: 0,
      smashVy: 0,
      smashVz: 0,
      smashSpin: 0,
    });
  }

  private spawnPatrolLaser(lane: number, z: number, high: boolean, spanTwo: boolean): void {
    const holder = new THREE.Group();
    const drone = this.models.patrolDrone.clone(true);
    const beamY = high ? 1.48 : 0.72;
    const droneY = high ? 2.15 : 1.55;

    let lanesCovered: number[] = [lane];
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

    const beamGeo = new THREE.CylinderGeometry(0.085, 0.085, beamWidth, 10);
    beamGeo.rotateZ(Math.PI / 2);
    const beam = new THREE.Mesh(beamGeo, this.laserMat);
    beam.position.set(beamCenterX, beamY, 0);
    beam.name = 'LaserBeam';
    holder.add(beam);

    const beam2 = new THREE.Mesh(beamGeo, this.laserMat);
    beam2.position.set(beamCenterX, beamY + (high ? 0.32 : -0.22), 0);
    beam2.scale.set(1, 0.6, 0.6);
    holder.add(beam2);

    holder.position.set(0, 0, z);
    this.group.add(holder);

    this.hazards.push({
      id: this.nextId++,
      kind: 'patrol_laser',
      lane,
      lanesCovered,
      mesh: holder,
      z,
      length: 0.75,
      extraSpeed: 0,
      laserHigh: high,
      smashed: false,
      nearMissed: false,
      smashVx: 0,
      smashVy: 0,
      smashVz: 0,
      smashSpin: 0,
    });
  }

  private spawnCollectible(kind: CollectibleKind, lane: number, y: number, z: number): void {
    let template: THREE.Group;
    switch (kind) {
      case 'nitro':
        template = this.models.nitroCell;
        break;
      case 'magnet':
        template = this.magnetTemplate;
        break;
      case 'shield':
        template = this.shieldTemplate;
        break;
      case 'multiplier':
        template = this.multiplierTemplate;
        break;
      default:
        template = this.models.shard;
    }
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
      phase: Math.random() * Math.PI * 2,
    });
  }

  private spawnShardLine(lane: number, startZ: number, count: number, spacing: number, y: number): void {
    for (let i = 0; i < count; i++) {
      this.spawnCollectible('shard', lane, y, startZ - i * spacing);
    }
  }

  private spawnShardJumpArc(lane: number, centerZ: number): void {
    const offsets = [-3.6, -1.8, 0, 1.8, 3.6];
    const heights = [0.85, 1.75, 2.25, 1.75, 0.85];
    for (let i = 0; i < offsets.length; i++) {
      this.spawnCollectible('shard', lane, heights[i], centerZ + offsets[i]);
    }
  }

  private spawnNextWave(): void {
    this.waveCount++;
    const z = this.spawnCursorZ;
    const pattern = this.waveCount % 6;
    const givePowerup = this.waveCount % 3 === 1 || this.waveCount === 2;

    if (pattern === 1) {
      const rampLane = Math.floor(Math.random() * 3);
      const otherLanes = [0, 1, 2].filter((l) => l !== rampLane);
      this.spawnRampWithTrain(rampLane, z, givePowerup);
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
      if (givePowerup) {
        this.spawnCollectible(this.pickPowerupKind(), freeLane, 0.98, z - 2);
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
      if (givePowerup) {
        this.spawnCollectible(this.pickPowerupKind(), openLane, 0.98, z - 16);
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
      if (givePowerup) {
        this.spawnCollectible(this.pickPowerupKind(), (l1 + 2) % 3, 0.98, z - 3);
      }
      this.spawnCursorZ -= 28;
    } else {
      const rampLane = Math.random() < 0.5 ? 0 : 2;
      const otherEdge = rampLane === 0 ? 2 : 0;
      this.spawnRampWithTrain(rampLane, z, givePowerup);
      this.spawnTrain(otherEdge, z - 22, true);
      this.spawnBarrier(1, z - 10, true);
      this.spawnCursorZ -= 38;
    }
  }

  public getSurfaceY(playerX: number, playerY: number): number {
    let bestY = 0;
    for (const h of this.hazards) {
      if (h.smashed) continue;
      if (h.kind !== 'train_static' && h.kind !== 'train_moving' && h.kind !== 'train_ramp') continue;

      const lx = LANE_X[h.lane];
      if (Math.abs(playerX - lx) > 1.25) continue;

      const halfLen = h.length * 0.5;
      if (0 < h.z - halfLen - 0.3 || 0 > h.z + halfLen + 0.3) continue;

      if (h.kind === 'train_ramp') {
        const frac = THREE.MathUtils.clamp((h.z + halfLen - 0) / h.length, 0, 1);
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

  public smashHazard(h: HazardEntity): void {
    if (h.smashed) return;
    h.smashed = true;
    const dir = h.lane === 0 ? -1 : h.lane === 2 ? 1 : Math.random() < 0.5 ? -1 : 1;
    h.smashVx = dir * (10 + Math.random() * 6);
    h.smashVy = 10 + Math.random() * 5;
    h.smashVz = -26;
    h.smashSpin = (Math.random() - 0.5) * 14;
    this.spawnBurst(LANE_X[h.lane], 1.5, h.z, 0xffb824, 24, 1.45);
  }

  public update(dt: number, speed: number, time: number): void {
    this.spawnCursorZ += speed * dt;
    while (this.spawnCursorZ > -185) {
      this.spawnNextWave();
    }

    this.laserMat.emissiveIntensity = 2.8 + Math.sin(time * 18) * 0.8;

    // Update diegetic warning floor strips for oncoming trains
    const incoming = this.getIncomingTrainLanes();
    const warnPulse = 0.14 + Math.abs(Math.sin(time * 16)) * 0.2;
    for (let i = 0; i < 3; i++) {
      this.warningStrips[i].visible = incoming[i];
      if (incoming[i]) {
        (this.warningStrips[i].material as THREE.MeshBasicMaterial).opacity = warnPulse;
      }
    }

    // Move & recycle hazards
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
        if (h.kind === 'drone_strike') {
          h.mesh.rotation.z += dt * 10;
        }
      }

      if (h.z > 24 || h.mesh.position.y < -15) {
        this.group.remove(h.mesh);
        this.hazards.splice(i, 1);
      }
    }

    // Move, animate & recycle collectibles
    for (let i = this.collectibles.length - 1; i >= 0; i--) {
      const c = this.collectibles[i];
      c.z += speed * dt;
      c.mesh.position.z = c.z;
      c.mesh.position.y = c.y + Math.sin(time * 4.2 + c.phase) * 0.14;
      c.mesh.rotation.y += (c.kind === 'shard' ? 2.6 : 3.2) * dt;

      if (c.collected || c.z > 14) {
        this.group.remove(c.mesh);
        this.collectibles.splice(i, 1);
      }
    }

    // Update pooled particles
    let anyDirty = false;
    for (let i = 0; i < this.MAX_PARTICLES; i++) {
      const p = this.particles[i];
      if (!p.active) continue;
      anyDirty = true;
      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        this.dummy.position.set(0, -50, 0);
        this.dummy.scale.setScalar(0.001);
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
}
