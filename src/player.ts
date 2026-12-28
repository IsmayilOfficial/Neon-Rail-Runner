import * as THREE from 'three';
import {
  COYOTE_TIME,
  JUMP_BUFFER_TIME,
  LANE_X,
  SLIDE_BUFFER_TIME,
} from './types';
import type { SkinDef } from './shop';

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

interface ClonedCourierMat {
  mat: THREE.MeshStandardMaterial;
  role: 'body' | 'trim' | 'emissive' | 'other';
}

export class PlayerController {
  public readonly group = new THREE.Group();
  public readonly courierModel: THREE.Group;
  public readonly pursuitDrone: THREE.Group;
  public readonly contactShadow: THREE.Mesh;
  public readonly nitroAura: THREE.Mesh;
  public readonly magnetAura: THREE.Group;
  public readonly shieldAura: THREE.Group;
  public readonly multiplierAura: THREE.Group;
  public readonly droneChargeOrb: THREE.Mesh;

  private readonly parts: CourierParts;
  private readonly courierMats: ClonedCourierMat[] = [];
  private readonly shieldShellMat: THREE.MeshStandardMaterial;
  private readonly shieldWireMat: THREE.MeshBasicMaterial;
  private readonly magnetRingMat: THREE.MeshBasicMaterial;
  private readonly multRingMat: THREE.MeshBasicMaterial;

  public lane = 1; // 0 = left, 1 = center, 2 = right
  public x = 0;
  public y = 0;
  public vy = 0;
  public groundY = 0;
  public isGrounded = true;

  // Power-up & state timers
  public slideTimer = 0;
  public nitroTimer = 0;
  public magnetTimer = 0;
  public shieldTimer = 0;
  public multiplierTimer = 0;
  public stumbleTimer = 0;
  public invincibleTimer = 0;

  // Game feel buffers
  private coyoteTimer = COYOTE_TIME;
  private jumpBufferTimer = 0;
  private slideBufferTimer = 0;

  private runPhase = 0;
  private tiltZ = 0;
  private droneX = 0;
  private droneY = 1.6;
  private droneZ = 5.4;
  private droneAimX = 0;
  private droneAiming = false;
  private droneChargeFrac = 0;

  // Physics tuning
  private readonly GRAVITY = -36;
  private readonly JUMP_VEL = 14.1;
  private readonly SLIDE_DURATION = 0.62;
  private readonly LANE_LERP_SPEED = 18;

  constructor(scene: THREE.Scene, courierTemplate: THREE.Group, pursuitDroneTemplate: THREE.Group) {
    this.courierModel = courierTemplate.clone(true);
    this.group.add(this.courierModel);

    // Clone courier materials so skins can dynamically recolor cleanly
    this.courierModel.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial) {
        const cloned = obj.material.clone();
        obj.material = cloned;
        const name = (cloned.name || obj.name || '').toLowerCase();
        const isEmissive = cloned.emissive.getHex() !== 0x000000 && cloned.emissiveIntensity > 0.2;
        if (isEmissive || name.includes('glow') || name.includes('visor') || name.includes('neon') || name.includes('cyan')) {
          this.courierMats.push({ mat: cloned, role: 'emissive' });
        } else if (name.includes('accent') || name.includes('trim') || name.includes('stripe') || name.includes('mag')) {
          this.courierMats.push({ mat: cloned, role: 'trim' });
        } else {
          const lum = cloned.color.r * 0.299 + cloned.color.g * 0.587 + cloned.color.b * 0.114;
          this.courierMats.push({ mat: cloned, role: lum < 0.42 ? 'body' : 'trim' });
        }
      }
    });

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
    const auraGeo = new THREE.TorusGeometry(0.72, 0.055, 10, 32);
    auraGeo.rotateX(Math.PI / 2);
    const auraMat = new THREE.MeshBasicMaterial({
      color: 0xffb824,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.nitroAura = new THREE.Mesh(auraGeo, auraMat);
    this.nitroAura.position.y = 0.25;
    this.group.add(this.nitroAura);

    // Magnet Aura: twin tilted cyan pull rings
    this.magnetAura = new THREE.Group();
    this.magnetAura.position.y = 0.95;
    this.magnetRingMat = new THREE.MeshBasicMaterial({
      color: 0x30e8ff,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mRing1 = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.03, 8, 32), this.magnetRingMat);
    mRing1.rotation.x = Math.PI * 0.36;
    const mRing2 = new THREE.Mesh(new THREE.TorusGeometry(1.12, 0.025, 8, 32), this.magnetRingMat);
    mRing2.rotation.x = -Math.PI * 0.36;
    this.magnetAura.add(mRing1, mRing2);
    this.magnetAura.visible = false;
    this.group.add(this.magnetAura);

    // Aegis Shield Aura: translucent dome + hex wireframe cage
    this.shieldAura = new THREE.Group();
    this.shieldAura.position.y = 0.95;
    this.shieldShellMat = new THREE.MeshStandardMaterial({
      color: 0x26f5b4,
      emissive: 0x16d89e,
      emissiveIntensity: 0.9,
      transparent: true,
      opacity: 0.18,
      roughness: 0.15,
      metalness: 0.1,
      depthWrite: false,
      side: THREE.FrontSide,
    });
    this.shieldWireMat = new THREE.MeshBasicMaterial({
      color: 0x6dffcf,
      wireframe: true,
      transparent: true,
      opacity: 0.32,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const sGeo = new THREE.IcosahedronGeometry(1.06, 1);
    this.shieldAura.add(new THREE.Mesh(sGeo, this.shieldShellMat));
    this.shieldAura.add(new THREE.Mesh(sGeo, this.shieldWireMat));
    this.shieldAura.visible = false;
    this.group.add(this.shieldAura);

    // Multiplier Aura: glowing magenta/gold upper ring
    this.multiplierAura = new THREE.Group();
    this.multiplierAura.position.y = 1.98;
    this.multRingMat = new THREE.MeshBasicMaterial({
      color: 0xff4fa8,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const mulRing = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.032, 8, 24), this.multRingMat);
    mulRing.rotation.x = Math.PI / 2;
    this.multiplierAura.add(mulRing);
    this.multiplierAura.visible = false;
    this.group.add(this.multiplierAura);

    // Pursuit Drone hovering behind the Courier
    this.pursuitDrone = pursuitDroneTemplate.clone(true);
    this.pursuitDrone.position.set(0, this.droneY, this.droneZ);

    // Charging EMP orb attached under the Pursuit Drone nose
    this.droneChargeOrb = new THREE.Mesh(
      new THREE.SphereGeometry(0.28, 12, 10),
      new THREE.MeshBasicMaterial({
        color: 0xff3050,
        transparent: true,
        opacity: 0.0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    this.droneChargeOrb.position.set(0, -0.32, -0.65);
    this.pursuitDrone.add(this.droneChargeOrb);

    scene.add(this.pursuitDrone);
    scene.add(this.group);
  }

  public applySkin(skin: SkinDef): void {
    for (const entry of this.courierMats) {
      if (entry.role === 'body') {
        entry.mat.color.setHex(skin.bodyHex);
      } else if (entry.role === 'trim') {
        entry.mat.color.setHex(skin.trimHex);
      } else if (entry.role === 'emissive') {
        entry.mat.color.setHex(skin.trimHex);
        entry.mat.emissive.setHex(skin.emissiveHex);
        entry.mat.emissiveIntensity = Math.max(1.2, entry.mat.emissiveIntensity);
      }
    }
    const auraMat = this.nitroAura.material as THREE.MeshBasicMaterial;
    auraMat.color.setHex(skin.auraHex);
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
    this.magnetTimer = 0;
    this.shieldTimer = 0;
    this.multiplierTimer = 0;
    this.stumbleTimer = 0;
    this.invincibleTimer = 0;
    this.coyoteTimer = COYOTE_TIME;
    this.jumpBufferTimer = 0;
    this.slideBufferTimer = 0;
    this.runPhase = 0;
    this.tiltZ = 0;
    this.droneX = 0;
    this.droneY = 1.65;
    this.droneZ = 5.4;
    this.droneAiming = false;
    this.droneChargeFrac = 0;

    this.group.position.set(this.x, this.y, 0);
    this.group.rotation.set(0, 0, 0);
    this.pursuitDrone.position.set(this.droneX, this.droneY, this.droneZ);
    this.magnetAura.visible = false;
    this.shieldAura.visible = false;
    this.multiplierAura.visible = false;
  }

  public setDroneTelegraph(aiming: boolean, lane: number, chargeFrac: number): void {
    this.droneAiming = aiming;
    this.droneAimX = LANE_X[lane] ?? 0;
    this.droneChargeFrac = chargeFrac;
  }

  public moveLane(delta: -1 | 1): boolean {
    const next = Math.max(0, Math.min(2, this.lane + delta));
    if (next === this.lane) return false;
    this.lane = next;
    return true;
  }

  /** Requests a jump; supports coyote time & input buffering for responsive platforming. */
  public jump(): boolean {
    if (this.isGrounded || this.coyoteTimer > 0 || this.y <= this.groundY + 0.16) {
      this.executeJump();
      return true;
    }
    this.jumpBufferTimer = JUMP_BUFFER_TIME;
    return false;
  }

  private executeJump(): void {
    this.vy = this.JUMP_VEL;
    this.isGrounded = false;
    this.coyoteTimer = 0;
    this.jumpBufferTimer = 0;
    this.slideTimer = 0;
    this.slideBufferTimer = 0;
  }

  /** Requests a slide; fast-falls if airborne and buffers slide on landing. */
  public slide(): boolean {
    if (!this.isGrounded) {
      this.vy = Math.min(this.vy, -26);
      this.slideBufferTimer = SLIDE_BUFFER_TIME;
      this.slideTimer = this.SLIDE_DURATION;
      return true;
    }
    this.slideTimer = this.SLIDE_DURATION;
    this.slideBufferTimer = 0;
    return true;
  }

  public activateNitro(duration: number): void {
    this.nitroTimer = Math.max(this.nitroTimer, duration);
    this.stumbleTimer = 0;
  }

  public activateMagnet(duration: number): void {
    this.magnetTimer = Math.max(this.magnetTimer, duration);
  }

  public activateShield(duration: number): void {
    this.shieldTimer = Math.max(this.shieldTimer, duration);
  }

  public activateMultiplier(duration: number): void {
    this.multiplierTimer = Math.max(this.multiplierTimer, duration);
  }

  /** Consumes active shield if present to absorb a fatal impact. */
  public consumeShield(): boolean {
    if (this.shieldTimer > 0) {
      this.shieldTimer = 0;
      this.invincibleTimer = Math.max(this.invincibleTimer, 1.15);
      this.shieldAura.visible = false;
      return true;
    }
    return false;
  }

  /** Returns true if this stumble is fatal (Pursuit Drone already right behind player). */
  public triggerStumble(): boolean {
    if (this.nitroTimer > 0 || this.invincibleTimer > 0) return false;
    if (this.shieldTimer > 0) {
      this.consumeShield();
      return false;
    }
    if (this.stumbleTimer > 0) {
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

  public update(dt: number, speed: number, playing: boolean, time: number, surfaceY: number): boolean {
    const prevGrounded = this.isGrounded;
    this.groundY = surfaceY;
    let bufferedJumpFired = false;

    // Timers
    if (this.slideTimer > 0) this.slideTimer = Math.max(0, this.slideTimer - dt);
    if (this.nitroTimer > 0) this.nitroTimer = Math.max(0, this.nitroTimer - dt);
    if (this.magnetTimer > 0) this.magnetTimer = Math.max(0, this.magnetTimer - dt);
    if (this.shieldTimer > 0) this.shieldTimer = Math.max(0, this.shieldTimer - dt);
    if (this.multiplierTimer > 0) this.multiplierTimer = Math.max(0, this.multiplierTimer - dt);
    if (this.stumbleTimer > 0) this.stumbleTimer = Math.max(0, this.stumbleTimer - dt);
    if (this.invincibleTimer > 0) this.invincibleTimer = Math.max(0, this.invincibleTimer - dt);
    if (this.jumpBufferTimer > 0) this.jumpBufferTimer = Math.max(0, this.jumpBufferTimer - dt);
    if (this.slideBufferTimer > 0) this.slideBufferTimer = Math.max(0, this.slideBufferTimer - dt);

    // Smooth lane X interpolation
    const targetX = LANE_X[this.lane];
    const dx = targetX - this.x;
    this.x += dx * Math.min(1, this.LANE_LERP_SPEED * dt);

    // Vertical physics with coyote time + buffered landing jump/slide
    if (playing) {
      this.vy += this.GRAVITY * dt;
      this.y += this.vy * dt;
      if (this.y <= this.groundY) {
        this.y = this.groundY;
        this.vy = 0;
        this.isGrounded = true;
        this.coyoteTimer = COYOTE_TIME;

        if (!prevGrounded) {
          if (this.jumpBufferTimer > 0) {
            this.executeJump();
            bufferedJumpFired = true;
          } else if (this.slideBufferTimer > 0) {
            this.slideTimer = this.SLIDE_DURATION;
            this.slideBufferTimer = 0;
          }
        }
      } else {
        this.isGrounded = false;
        this.coyoteTimer = Math.max(0, this.coyoteTimer - dt);
      }
    } else {
      this.y = 0;
      this.vy = 0;
      this.isGrounded = true;
      this.coyoteTimer = COYOTE_TIME;
    }

    // Banking into lane switch
    const desiredTilt = THREE.MathUtils.clamp(-dx * 0.16, -0.32, 0.32);
    this.tiltZ = THREE.MathUtils.damp(this.tiltZ, desiredTilt, 14, dt);

    this.group.position.set(this.x, this.y, 0);
    this.group.rotation.z = this.tiltZ;

    // Subtle flicker during brief post-shield/stumble invincibility
    if (this.invincibleTimer > 0 && playing) {
      this.courierModel.visible = Math.floor(time * 22) % 2 === 0;
    } else {
      this.courierModel.visible = true;
    }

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

    // Magnet pull aura
    if (this.magnetTimer > 0) {
      this.magnetAura.visible = true;
      this.magnetRingMat.opacity = 0.48 + Math.sin(time * 12) * 0.16;
      this.magnetAura.rotation.y += dt * 4.5;
      this.magnetAura.rotation.z = Math.sin(time * 3) * 0.2;
    } else {
      this.magnetAura.visible = false;
    }

    // Shield energy dome
    if (this.shieldTimer > 0) {
      this.shieldAura.visible = true;
      const blink = this.shieldTimer < 2.2 ? (Math.sin(time * 20) > 0 ? 1 : 0.35) : 1;
      this.shieldShellMat.opacity = 0.16 * blink;
      this.shieldWireMat.opacity = 0.34 * blink;
      this.shieldAura.rotation.y += dt * 1.4;
      this.shieldAura.rotation.x += dt * 0.6;
    } else {
      this.shieldAura.visible = false;
    }

    // 2X Multiplier halo
    if (this.multiplierTimer > 0) {
      this.multiplierAura.visible = true;
      this.multRingMat.opacity = 0.62 + Math.sin(time * 14) * 0.18;
      this.multiplierAura.rotation.y += dt * 6;
    } else {
      this.multiplierAura.visible = false;
    }

    // Procedural articulated limb animation
    this.animateCourier(dt, speed, playing, time);

    // Pursuit Drone follow, hover & attack telegraph positioning
    const targetDroneX = this.droneAiming ? this.droneAimX : this.x;
    const targetDroneZ = !playing
      ? 4.6
      : this.droneAiming
      ? 3.1
      : this.nitroTimer > 0
      ? 8.5
      : this.stumbleTimer > 0
      ? 2.15
      : 5.5;
    const targetDroneY =
      this.y +
      (this.droneAiming ? 2.45 : this.stumbleTimer > 0 ? 1.45 : 1.75) +
      Math.sin(time * 5.2) * 0.16;

    this.droneX = THREE.MathUtils.damp(this.droneX, targetDroneX, this.droneAiming ? 10 : 6.5, dt);
    this.droneY = THREE.MathUtils.damp(this.droneY, targetDroneY, 6.0, dt);
    this.droneZ = THREE.MathUtils.damp(this.droneZ, targetDroneZ, 4.5, dt);

    this.pursuitDrone.position.set(this.droneX, this.droneY, this.droneZ);
    this.pursuitDrone.rotation.z = THREE.MathUtils.clamp((this.droneX - targetDroneX) * 0.25, -0.35, 0.35);
    this.pursuitDrone.rotation.x = this.droneAiming ? -0.26 : this.stumbleTimer > 0 ? -0.18 : -0.06;

    const orbMat = this.droneChargeOrb.material as THREE.MeshBasicMaterial;
    if (this.droneAiming) {
      const s = 0.55 + this.droneChargeFrac * 1.45;
      this.droneChargeOrb.scale.setScalar(s);
      orbMat.opacity = 0.45 + this.droneChargeFrac * 0.55;
    } else {
      orbMat.opacity = 0;
    }

    return bufferedJumpFired;
  }

  private animateCourier(dt: number, speed: number, playing: boolean, time: number): void {
    const { hips, torso, head, armL, armR, legL, legR } = this.parts;
    if (!hips || !torso || !armL || !armR || !legL || !legR) return;

    if (!playing) {
      // Idle ready stance on title / shop screen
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
