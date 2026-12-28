import * as THREE from 'three';
import { LANE_X, TRAIN_ROOF_Y } from './types';
import type { LoadedModels } from './assets';

export type HazardKind = 'train_static' | 'train_moving' | 'train_ramp' | 'barrier_low' | 'barrier_high' | 'patrol_laser';

export interface HazardEntity {
  id: number;
  kind: HazardKind;
  lane: number; // primary lane (0..2)
  lanesCovered: number[]; // for patrol lasers spanning 1-2 lanes
  mesh: THREE.Object3D;
  z: number;
  length: number;
  extraSpeed: number; // >0 for oncoming trains
  laserHigh: boolean; // for patrol_laser: true = slide under, false = jump over
  smashed: boolean;
  smashVx: number;
  smashVy: number;
  smashVz: number;
  smashSpin: number;
}

export type CollectibleKind = 'shard' | 'nitro';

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

export class ObstacleManager {
  public readonly group = new THREE.Group();
  public hazards: HazardEntity[] = [];
  public collectibles: CollectibleEntity[] = [];

  private readonly models: LoadedModels;
  private nextId = 1;
  private spawnCursorZ = -48;
  private waveCount = 0;

  // Shared laser beam geometry & glowing material
  private readonly laserMat: THREE.MeshStandardMaterial;

  // Pooled InstancedMesh particles (zero runtime material cloning)
  private readonly MAX_PARTICLES = 120;
  private readonly particles: Particle[] = [];
  private readonly particleMesh: THREE.InstancedMesh;
  private readonly dummy = new THREE.Object3D();

  constructor(scene: THREE.Scene, models: LoadedModels) {
    this.models = models;
    scene.add(this.group);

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

  public reset(): void {
    for (const h of this.hazards) this.group.remove(h.mesh);
    for (const c of this.collectibles) this.group.remove(c.mesh);
    this.hazards = [];
    this.collectibles = [];
    this.waveCount = 0;
    this.spawnCursorZ = -48;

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

  public spawnBurst(x: number, y: number, z: number, colorHex: number, count: number, speedScale = 1.0): void {
    const col = new THREE.Color(colorHex);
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
      this.particleMesh.setColorAt(i, col);
      spawned++;
    }
    if (spawned > 0 && this.particleMesh.instanceColor) {
      this.particleMesh.instanceColor.needsUpdate = true;
    }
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
      smashVx: 0,
      smashVy: 0,
      smashVz: 0,
      smashSpin: 0,
    });
  }

  private spawnRampWithTrain(lane: number, z: number, withNitro: boolean): void {
    // Ramp front at z + 4.5, back at z - 4.5 (height 3.0), followed immediately by stationary train centered at z - 10.5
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
    if (withNitro) {
      this.spawnCollectible('nitro', lane, TRAIN_ROOF_Y + 0.9, z - 14.5);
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

    // Horizontal glowing laser barrier projected by Patrol Drone
    const beamGeo = new THREE.CylinderGeometry(0.085, 0.085, beamWidth, 10);
    beamGeo.rotateZ(Math.PI / 2);
    const beam = new THREE.Mesh(beamGeo, this.laserMat);
    beam.position.set(beamCenterX, beamY, 0);
    beam.name = 'LaserBeam';
    holder.add(beam);

    // Secondary thinner beam for visual readability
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
      smashVx: 0,
      smashVy: 0,
      smashVz: 0,
      smashSpin: 0,
    });
  }

  private spawnCollectible(kind: CollectibleKind, lane: number, y: number, z: number): void {
    const template = kind === 'nitro' ? this.models.nitroCell : this.models.shard;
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
    const giveNitro = this.waveCount % 5 === 2;

    if (pattern === 1) {
      // Ramp + Stationary Train + low barrier in adjacent lane
      const rampLane = Math.floor(Math.random() * 3);
      const otherLanes = [0, 1, 2].filter((l) => l !== rampLane);
      this.spawnRampWithTrain(rampLane, z, giveNitro);
      this.spawnBarrier(otherLanes[0], z - 4, false);
      this.spawnShardLine(otherLanes[1], z + 2, 5, 2.8, 0.75);
      this.spawnCursorZ -= 36;
    } else if (pattern === 2) {
      // Patrol Drone laser barrier across 2 lanes (high = slide under, low = jump over) + clear 3rd lane
      const high = Math.random() < 0.55;
      const startLane = Math.random() < 0.5 ? 0 : 1;
      this.spawnPatrolLaser(startLane, z, high, true);
      if (high) {
        this.spawnShardLine(startLane, z + 3, 4, 2.4, 0.52);
      } else {
        this.spawnShardJumpArc(startLane, z);
      }
      const freeLane = startLane === 0 ? 2 : 0;
      if (giveNitro) {
        this.spawnCollectible('nitro', freeLane, 0.95, z - 2);
      } else {
        this.spawnShardLine(freeLane, z + 2, 4, 2.8, 0.75);
      }
      this.spawnCursorZ -= 26;
    } else if (pattern === 3) {
      // Oncoming moving train + stationary train leaving 1 open lane (always passable!)
      const openLane = Math.floor(Math.random() * 3);
      const blocked = [0, 1, 2].filter((l) => l !== openLane);
      this.spawnTrain(blocked[0], z - 24, true); // oncoming!
      this.spawnTrain(blocked[1], z - 4, false);
      this.spawnShardLine(openLane, z + 2, 6, 2.7, 0.75);
      if (giveNitro) {
        this.spawnCollectible('nitro', openLane, 0.95, z - 16);
      }
      this.spawnCursorZ -= 34;
    } else if (pattern === 4) {
      // Staggered security barriers (one high, one low, one open)
      const lanes = [0, 1, 2].sort(() => Math.random() - 0.5);
      this.spawnBarrier(lanes[0], z, false);
      this.spawnShardJumpArc(lanes[0], z);
      this.spawnBarrier(lanes[1], z - 2, true);
      this.spawnShardLine(lanes[1], z + 2, 4, 2.4, 0.52);
      this.spawnBarrier(lanes[2], z - 12, false);
      this.spawnCursorZ -= 28;
    } else if (pattern === 5) {
      // Double Patrol Drone gauntlet (alternating low & high lasers)
      const l1 = Math.floor(Math.random() * 3);
      const l2 = (l1 + 1) % 3;
      this.spawnPatrolLaser(l1, z, false, false);
      this.spawnPatrolLaser(l2, z - 8, true, true);
      this.spawnShardJumpArc(l1, z);
      if (giveNitro) {
        this.spawnCollectible('nitro', (l1 + 2) % 3, 0.95, z - 3);
      }
      this.spawnCursorZ -= 28;
    } else {
      // Twin trains with ramp on one + moving train in middle
      const rampLane = Math.random() < 0.5 ? 0 : 2;
      const otherEdge = rampLane === 0 ? 2 : 0;
      this.spawnRampWithTrain(rampLane, z, giveNitro);
      this.spawnTrain(otherEdge, z - 22, true);
      this.spawnBarrier(1, z - 10, true);
      this.spawnCursorZ -= 38;
    }
  }

  /** Compute the walkable surface height under the player at (x, z=0) given current y. */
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
        // Ramp slopes from y=0.22 at z = h.z + 4.5 (front) to y=3.04 at z = h.z - 4.5 (back)
        const frac = THREE.MathUtils.clamp((h.z + halfLen - 0) / h.length, 0, 1);
        const rampY = 0.2 + frac * (TRAIN_ROOF_Y - 0.2);
        if (playerY >= rampY - 0.85) {
          bestY = Math.max(bestY, rampY);
        }
      } else {
        // Train roof at y = TRAIN_ROOF_Y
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
    this.spawnBurst(LANE_X[h.lane], 1.5, h.z, 0xffb824, 22, 1.4);
  }

  public update(dt: number, speed: number, time: number): void {
    // Advance spawn cursor toward player
    this.spawnCursorZ += speed * dt;
    while (this.spawnCursorZ > -185) {
      this.spawnNextWave();
    }

    // Pulse patrol laser material
    this.laserMat.emissiveIntensity = 2.8 + Math.sin(time * 18) * 0.8;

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
      c.mesh.rotation.y += (c.kind === 'nitro' ? 3.2 : 2.6) * dt;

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
