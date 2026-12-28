import * as THREE from 'three';
import { LANE_X, NITRO_DURATION } from './types';

export interface CourierParts {
  root: THREE.Object3D;
  hips: THREE.Object3D | null;
  torso: THREE.Object3D | null;
  head: THREE.Object3D | null;
  armL: THREE.Object3D | null;
  armR: THREE.Object3D | null;
  legL: THREE.Object3D | null;
  legR: THREE.Object3D | null;
}

export class PlayerController {
  public readonly group = new THREE.Group();
  public readonly courierModel: THREE.Group;
  public readonly pursuitDrone: THREE.Group;
  public readonly contactShadow: THREE.Mesh;
  public readonly nitroAura: THREE.Mesh;

  private readonly parts: CourierParts;

  public lane = 1; // 0 = left, 1 = center, 2 = right
  public x = 0;
  public y = 0;
  public vy = 0;
  public groundY = 0;
  public isGrounded = true;
  public slideTimer = 0;
  public nitroTimer = 0;
  public stumbleTimer = 0;
  public invincibleTimer = 0;

  private runPhase = 0;
  private tiltZ = 0;
  private droneX = 0;
  private droneY = 1.6;
  private droneZ = 5.4;

  // Physics tuning
  private readonly GRAVITY = -36;
  private readonly JUMP_VEL = 13.8;
  private readonly SLIDE_DURATION = 0.62;
  private readonly LANE_LERP_SPEED = 17;

  constructor(scene: THREE.Scene, courierTemplate: THREE.Group, pursuitDroneTemplate: THREE.Group) {
    this.courierModel = courierTemplate.clone(true);
    this.group.add(this.courierModel);

    this.parts = {
      root: this.courierModel,
      hips: this.courierModel.getObjectByName('Hips') ?? null,
      torso: this.courierModel.getObjectByName('Torso') ?? null,
      head: this.courierModel.getObjectByName('Head') ?? null,
      armL: this.courierModel.getObjectByName('ArmL') ?? null,
      armR: this.courierModel.getObjectByName('ArmR') ?? null,
      legL: this.courierModel.getObjectByName('LegL') ?? null,
      legR: this.courierModel.getObjectByName('LegR') ?? null,
    };

    // Grounded contact shadow decal beneath Courier
    const shadowGeo = new THREE.PlaneGeometry(1.4, 1.4);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      uniforms: { uOpacity: { value: 0.55 } },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uOpacity;
        varying vec2 vUv;
        void main() {
          float d = length(vUv - 0.5) * 2.0;
          float alpha = (1.0 - smoothstep(0.15, 1.0, d)) * uOpacity;
          gl_FragColor = vec4(0.02, 0.03, 0.08, alpha);
        }
      `,
    });
    this.contactShadow = new THREE.Mesh(shadowGeo, shadowMat);
    this.contactShadow.position.y = 0.03;
    scene.add(this.contactShadow);

    // Nitro Overdrive sleek energy ring halo around Courier
    const auraGeo = new THREE.TorusGeometry(0.68, 0.05, 10, 28);
    auraGeo.rotateX(Math.PI / 2);
    const auraMat = new THREE.MeshBasicMaterial({
      color: 0xffb824,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.nitroAura = new THREE.Mesh(auraGeo, auraMat);
    this.nitroAura.position.y = 0.22;
    this.group.add(this.nitroAura);

    // Pursuit Drone hovering behind the Courier
    this.pursuitDrone = pursuitDroneTemplate.clone(true);
    this.pursuitDrone.position.set(0, this.droneY, this.droneZ);
    scene.add(this.pursuitDrone);

    scene.add(this.group);
  }

  public reset(): void {
    this.lane = 1;
    this.x = LANE_X[1];
    this.y = 0;
    this.vy = 0;
    this.groundY = 0;
    this.isGrounded = true;
    this.slideTimer = 0;
    this.nitroTimer = 0;
    this.stumbleTimer = 0;
    this.invincibleTimer = 0;
    this.runPhase = 0;
    this.tiltZ = 0;
    this.droneX = 0;
    this.droneY = 1.65;
    this.droneZ = 5.4;

    this.group.position.set(this.x, this.y, 0);
    this.group.rotation.set(0, 0, 0);
    this.pursuitDrone.position.set(this.droneX, this.droneY, this.droneZ);
  }

  public moveLane(delta: -1 | 1): boolean {
    const next = Math.max(0, Math.min(2, this.lane + delta));
    if (next === this.lane) return false;
    this.lane = next;
    return true;
  }

  public jump(): boolean {
    if (this.isGrounded || this.y <= this.groundY + 0.14) {
      this.vy = this.JUMP_VEL;
      this.isGrounded = false;
      this.slideTimer = 0;
      return true;
    }
    return false;
  }

  public slide(): boolean {
    if (!this.isGrounded) {
      // Fast-fall slam into slide!
      this.vy = Math.min(this.vy, -24);
      this.slideTimer = this.SLIDE_DURATION;
      return true;
    }
    this.slideTimer = this.SLIDE_DURATION;
    return true;
  }

  public activateNitro(): void {
    this.nitroTimer = NITRO_DURATION;
    this.stumbleTimer = 0; // Shakes off the Pursuit Drone!
  }

  /** Returns true if this stumble is fatal (Pursuit Drone already right behind player). */
  public triggerStumble(): boolean {
    if (this.nitroTimer > 0 || this.invincibleTimer > 0) return false;
    if (this.stumbleTimer > 0) {
      // Second stumble while Pursuit Drone is closing -> caught!
      this.droneZ = 1.25;
      return true;
    }
    this.stumbleTimer = 7.0;
    this.invincibleTimer = 0.9;
    return false;
  }

  public getHitbox(): { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number } {
    const halfW = 0.34;
    const height = this.slideTimer > 0 && this.isGrounded ? 0.72 : 1.68;
    return {
      minX: this.x - halfW,
      maxX: this.x + halfW,
      minY: this.y,
      maxY: this.y + height,
      minZ: -0.35,
      maxZ: 0.35,
    };
  }

  public update(dt: number, speed: number, playing: boolean, time: number, surfaceY: number): void {
    this.groundY = surfaceY;

    // Timers
    if (this.slideTimer > 0) this.slideTimer = Math.max(0, this.slideTimer - dt);
    if (this.nitroTimer > 0) this.nitroTimer = Math.max(0, this.nitroTimer - dt);
    if (this.stumbleTimer > 0) this.stumbleTimer = Math.max(0, this.stumbleTimer - dt);
    if (this.invincibleTimer > 0) this.invincibleTimer = Math.max(0, this.invincibleTimer - dt);

    // Smooth lane X interpolation
    const targetX = LANE_X[this.lane];
    const dx = targetX - this.x;
    this.x += dx * Math.min(1, this.LANE_LERP_SPEED * dt);

    // Vertical physics
    if (playing) {
      this.vy += this.GRAVITY * dt;
      this.y += this.vy * dt;
      if (this.y <= this.groundY) {
        this.y = this.groundY;
        this.vy = 0;
        this.isGrounded = true;
      } else {
        this.isGrounded = false;
      }
    } else {
      this.y = 0;
      this.vy = 0;
      this.isGrounded = true;
    }

    // Banking into lane switch
    const desiredTilt = THREE.MathUtils.clamp(-dx * 0.16, -0.32, 0.32);
    this.tiltZ += (desiredTilt - this.tiltZ) * Math.min(1, 14 * dt);

    this.group.position.set(this.x, this.y, 0);
    this.group.rotation.z = this.tiltZ;

    // Contact shadow follows player X & groundY
    const heightAboveGround = Math.max(0, this.y - this.groundY);
    const shadowScale = Math.max(0.35, 1.0 - heightAboveGround * 0.18);
    this.contactShadow.position.set(this.x, this.groundY + 0.03, 0);
    this.contactShadow.scale.set(shadowScale, 1, shadowScale);

    // Nitro energy aura
    const auraMat = this.nitroAura.material as THREE.MeshBasicMaterial;
    if (this.nitroTimer > 0) {
      auraMat.opacity = 0.72 + Math.sin(time * 24) * 0.2;
      this.nitroAura.rotation.y += dt * 8;
    } else {
      auraMat.opacity = 0;
    }

    // Procedural articulated limb animation
    this.animateCourier(dt, speed, playing, time);

    // Pursuit Drone follow & hover behavior
    const targetDroneZ = !playing
      ? 4.6
      : this.nitroTimer > 0
      ? 8.5
      : this.stumbleTimer > 0
      ? 2.15
      : 5.5;
    const targetDroneY = this.y + (this.stumbleTimer > 0 ? 1.45 : 1.75) + Math.sin(time * 5.2) * 0.16;

    this.droneX += (this.x - this.droneX) * Math.min(1, 6.5 * dt);
    this.droneY += (targetDroneY - this.droneY) * Math.min(1, 6.0 * dt);
    this.droneZ += (targetDroneZ - this.droneZ) * Math.min(1, 4.5 * dt);

    this.pursuitDrone.position.set(this.droneX, this.droneY, this.droneZ);
    this.pursuitDrone.rotation.z = THREE.MathUtils.clamp((this.droneX - this.x) * 0.25, -0.35, 0.35);
    this.pursuitDrone.rotation.x = this.stumbleTimer > 0 ? -0.18 : -0.06;
  }

  private animateCourier(dt: number, speed: number, playing: boolean, time: number): void {
    const { hips, torso, head, armL, armR, legL, legR } = this.parts;
    if (!hips || !torso || !armL || !armR || !legL || !legR) return;

    if (!playing) {
      // Idle ready stance on title screen
      const breathe = Math.sin(time * 3.0);
      hips.position.y = 0.92 + breathe * 0.02;
      hips.rotation.x = 0.04;
      torso.rotation.x = 0.08;
      legL.rotation.x = -0.08;
      legR.rotation.x = 0.08;
      armL.rotation.x = 0.15;
      armR.rotation.x = -0.15;
      if (head) head.rotation.y = Math.sin(time * 1.4) * 0.15;
      return;
    }

    const isSliding = this.slideTimer > 0 && this.isGrounded;
    const isAirborne = !this.isGrounded;

    if (isSliding) {
      // Low cyber-slide pose
      hips.position.y = 0.36;
      hips.rotation.x = -1.12;
      torso.rotation.x = 0.28;
      legL.rotation.x = 0.25;
      legR.rotation.x = -0.55;
      armL.rotation.x = 0.6;
      armR.rotation.x = -0.6;
      if (head) head.rotation.x = 0.55;
      return;
    }

    if (head) head.rotation.set(0, 0, 0);

    if (isAirborne) {
      // Dynamic mid-air jump pose
      hips.position.y = 0.94;
      hips.rotation.x = 0.12;
      torso.rotation.x = 0.16;
      legL.rotation.x = -0.65;
      legR.rotation.x = 0.45;
      armL.rotation.x = -0.85;
      armR.rotation.x = 0.55;
      return;
    }

    // High-energy sprint cycle scaled by forward speed
    this.runPhase += dt * (speed * 0.48);
    const s = Math.sin(this.runPhase);
    const c = Math.cos(this.runPhase);

    hips.position.y = 0.92 + Math.abs(c) * 0.07;
    hips.rotation.x = 0.08;
    torso.rotation.x = this.nitroTimer > 0 ? 0.32 : 0.18;

    const legAmp = this.nitroTimer > 0 ? 1.05 : 0.85;
    legL.rotation.x = s * legAmp;
    legR.rotation.x = -s * legAmp;
    armL.rotation.x = -s * 0.78;
    armR.rotation.x = s * 0.78;
  }
}
