import * as THREE from 'three';
import { LANE_X, NUM_TRACK_SEGMENTS, TRACK_SEGMENT_LEN } from './types';

function makeNeonSignTexture(label: string, sub: string, primaryHex: string, accentHex: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 192;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = '#070b18';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Border glow
  ctx.strokeStyle = primaryHex;
  ctx.lineWidth = 8;
  ctx.strokeRect(10, 10, canvas.width - 20, canvas.height - 20);

  // Corner accents
  ctx.fillStyle = accentHex;
  ctx.fillRect(22, 22, 18, 8);
  ctx.fillRect(canvas.width - 40, canvas.height - 30, 18, 8);

  // Main text
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 58px sans-serif';
  ctx.fillStyle = primaryHex;
  ctx.fillText(label, canvas.width / 2, 82);

  // Subtext
  ctx.font = 'bold 26px sans-serif';
  ctx.fillStyle = accentHex;
  ctx.fillText(sub, canvas.width / 2, 140);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 2;
  return tex;
}

function createCyberEnvTexture(renderer: THREE.WebGLRenderer): THREE.Texture {
  const envScene = new THREE.Scene();
  const geo = new THREE.SphereGeometry(20, 24, 16);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      varying vec3 vDir;
      void main() {
        float y = vDir.y;
        vec3 col = mix(vec3(0.06, 0.04, 0.14), vec3(0.05, 0.24, 0.42), smoothstep(-0.2, 0.7, y));
        float cyanBand = exp(-pow((vDir.x - 0.55) * 3.0, 2.0)) * 0.7;
        float magBand = exp(-pow((vDir.x + 0.55) * 3.0, 2.0)) * 0.6;
        col += vec3(0.08, 0.85, 1.0) * cyanBand + vec3(1.0, 0.14, 0.58) * magBand;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  envScene.add(new THREE.Mesh(geo, mat));

  const pmrem = new THREE.PMREMGenerator(renderer);
  const rt = pmrem.fromScene(envScene, 0.04);
  geo.dispose();
  mat.dispose();
  pmrem.dispose();
  return rt.texture;
}

export class CyberpunkWorld {
  public readonly group = new THREE.Group();
  public readonly segments: THREE.Group[] = [];
  public readonly skyDome: THREE.Mesh;
  public readonly playerLight: THREE.PointLight;
  public readonly droneLight: THREE.PointLight;
  public readonly dirLight: THREE.DirectionalLight;

  private readonly totalLength = NUM_TRACK_SEGMENTS * TRACK_SEGMENT_LEN;
  private readonly texturesToDispose: THREE.Texture[] = [];

  constructor(
    scene: THREE.Scene,
    renderer: THREE.WebGLRenderer,
    trackAlbedo: THREE.Texture,
    tunnelWallAlbedo: THREE.Texture
  ) {
    // Horizon-matched atmospheric fog
    scene.fog = new THREE.FogExp2(0x070d1e, 0.0085);
    scene.background = new THREE.Color(0x070d1e);

    // PMREM metallic reflections
    const envTex = createCyberEnvTexture(renderer);
    scene.environment = envTex;
    scene.environmentIntensity = 0.65;
    this.texturesToDispose.push(envTex);

    // Atmospheric gradient sky dome visible at far horizon
    const skyGeo = new THREE.SphereGeometry(260, 24, 16);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uZenith: { value: new THREE.Color('#09132e') },
        uHorizon: { value: new THREE.Color('#1d1842') },
        uGround: { value: new THREE.Color('#060914') },
      },
      vertexShader: `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(mat3(modelMatrix) * position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uZenith;
        uniform vec3 uHorizon;
        uniform vec3 uGround;
        varying vec3 vWorldDir;
        void main() {
          float h = clamp(vWorldDir.y, -1.0, 1.0);
          vec3 col = h >= 0.0
            ? mix(uHorizon, uZenith, pow(max(h, 1e-4), 0.55))
            : mix(uHorizon, uGround, pow(max(-h, 1e-4), 0.45));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }
      `,
    });
    this.skyDome = new THREE.Mesh(skyGeo, skyMat);
    scene.add(this.skyDome);

    // Balanced 3-point lighting (constant light count for zero mid-run shader recompiles)
    const hemi = new THREE.HemisphereLight(0x7be0ff, 0x2b1248, 1.35);
    scene.add(hemi);

    this.dirLight = new THREE.DirectionalLight(0xd8f4ff, 2.2);
    this.dirLight.position.set(10, 22, 12);
    this.dirLight.castShadow = true;
    this.dirLight.shadow.mapSize.set(1024, 1024);
    this.dirLight.shadow.camera.near = 2;
    this.dirLight.shadow.camera.far = 65;
    this.dirLight.shadow.camera.left = -16;
    this.dirLight.shadow.camera.right = 16;
    this.dirLight.shadow.camera.top = 24;
    this.dirLight.shadow.camera.bottom = -16;
    this.dirLight.shadow.bias = -0.0005;
    scene.add(this.dirLight);
    scene.add(this.dirLight.target);

    // Opposite-side magenta rim light
    const rimLight = new THREE.DirectionalLight(0xff3ca6, 0.95);
    rimLight.position.set(-14, 10, -18);
    scene.add(rimLight);

    // Two pooled PointLights (always visible=true; intensity modulated)
    this.playerLight = new THREE.PointLight(0x1ee8ff, 10, 16, 1.8);
    this.playerLight.position.set(0, 2.4, 0.5);
    scene.add(this.playerLight);

    this.droneLight = new THREE.PointLight(0xff1e38, 14, 14, 1.8);
    this.droneLight.position.set(0, 1.8, 4.5);
    scene.add(this.droneLight);

    // Shared materials for tunnel segments
    const floorMat = new THREE.MeshStandardMaterial({
      map: trackAlbedo,
      roughness: 0.42,
      metalness: 0.55,
    });
    const wallMat = new THREE.MeshStandardMaterial({
      map: tunnelWallAlbedo,
      roughness: 0.55,
      metalness: 0.6,
    });
    const girderMat = new THREE.MeshStandardMaterial({
      color: 0x161c2e,
      roughness: 0.45,
      metalness: 0.72,
    });
    const railMat = new THREE.MeshStandardMaterial({
      color: 0x7688a8,
      roughness: 0.28,
      metalness: 0.88,
    });
    const cyanGlowMat = new THREE.MeshStandardMaterial({
      color: 0x10e8ff,
      emissive: 0x08d8ff,
      emissiveIntensity: 1.15,
      roughness: 0.25,
    });
    const magGlowMat = new THREE.MeshStandardMaterial({
      color: 0xff2890,
      emissive: 0xff1e84,
      emissiveIntensity: 1.15,
      roughness: 0.25,
    });
    const amberGlowMat = new THREE.MeshStandardMaterial({
      color: 0xffb420,
      emissive: 0xffa010,
      emissiveIntensity: 1.2,
      roughness: 0.25,
    });

    // Original neon transit signs
    const signSpecs: Array<[string, string, string, string]> = [
      ['SECTOR 09', 'MAG-RAIL EXPRESS', '#24f0ff', '#ff3ca6'],
      ['HYPER-LINE', 'HIGH VOLTAGE TRACK', '#ff3ca6', '#ffd24c'],
      ['NEO-GRID', 'TRANSIT AUTHORITY', '#38f8b8', '#24f0ff'],
      ['CAUTION', 'AUTOMATED PATROL', '#ffb81e', '#ff3c66'],
    ];
    const signMats = signSpecs.map(([t, s, c1, c2]) => {
      const tex = makeNeonSignTexture(t, s, c1, c2);
      this.texturesToDispose.push(tex);
      return new THREE.MeshStandardMaterial({
        map: tex,
        emissiveMap: tex,
        emissive: new THREE.Color(0xffffff),
        emissiveIntensity: 1.35,
        roughness: 0.25,
        metalness: 0.15,
      });
    });

    // Shared geometries
    const floorGeo = new THREE.PlaneGeometry(11.6, TRACK_SEGMENT_LEN);
    floorGeo.rotateX(-Math.PI / 2);

    const wallGeo = new THREE.PlaneGeometry(TRACK_SEGMENT_LEN, 8.2);
    const ceilingGeo = new THREE.PlaneGeometry(12.2, TRACK_SEGMENT_LEN);
    ceilingGeo.rotateX(Math.PI / 2);

    const railGeo = new THREE.BoxGeometry(0.11, 0.08, TRACK_SEGMENT_LEN);
    const laneStripGeo = new THREE.BoxGeometry(0.08, 0.03, TRACK_SEGMENT_LEN);
    const pillarGeo = new THREE.BoxGeometry(0.65, 8.2, 0.85);
    const crossBeamGeo = new THREE.BoxGeometry(12.4, 0.65, 0.9);
    const ceilingLightGeo = new THREE.BoxGeometry(3.8, 0.12, 0.36);
    const sideSignGeo = new THREE.PlaneGeometry(4.2, 1.55);
    const gantrySignGeo = new THREE.PlaneGeometry(3.8, 1.35);

    for (let i = 0; i < NUM_TRACK_SEGMENTS; i++) {
      const seg = new THREE.Group();
      seg.position.z = TRACK_SEGMENT_LEN * 0.5 - i * TRACK_SEGMENT_LEN;

      // Track bed floor
      const floor = new THREE.Mesh(floorGeo, floorMat);
      floor.receiveShadow = true;
      seg.add(floor);

      // Twin steel magnetic rails per lane
      for (const lx of LANE_X) {
        const rL = new THREE.Mesh(railGeo, railMat);
        rL.position.set(lx - 0.72, 0.04, 0);
        seg.add(rL);
        const rR = new THREE.Mesh(railGeo, railMat);
        rR.position.set(lx + 0.72, 0.04, 0);
        seg.add(rR);
      }

      // Glowing lane divider strips (between lanes + outer edges)
      for (const sx of [-4.45, -1.45, 1.45, 4.45]) {
        const isEdge = Math.abs(sx) > 3;
        const strip = new THREE.Mesh(laneStripGeo, isEdge ? magGlowMat : cyanGlowMat);
        strip.position.set(sx, 0.02, 0);
        seg.add(strip);
      }

      // Tunnel side walls
      const leftWall = new THREE.Mesh(wallGeo, wallMat);
      leftWall.position.set(-5.8, 4.1, 0);
      leftWall.rotation.y = Math.PI / 2;
      seg.add(leftWall);

      const rightWall = new THREE.Mesh(wallGeo, wallMat);
      rightWall.position.set(5.8, 4.1, 0);
      rightWall.rotation.y = -Math.PI / 2;
      seg.add(rightWall);

      // Dark metallic tunnel ceiling
      const ceiling = new THREE.Mesh(ceilingGeo, girderMat);
      ceiling.position.set(0, 8.1, 0);
      seg.add(ceiling);

      // Two structural overhead gantries per 24m segment
      for (const gz of [-6, 6]) {
        const pL = new THREE.Mesh(pillarGeo, girderMat);
        pL.position.set(-5.45, 4.1, gz);
        seg.add(pL);

        const pR = new THREE.Mesh(pillarGeo, girderMat);
        pR.position.set(5.45, 4.1, gz);
        seg.add(pR);

        const beam = new THREE.Mesh(crossBeamGeo, girderMat);
        beam.position.set(0, 7.65, gz);
        seg.add(beam);

        // Glowing neon ceiling light bar under each gantry
        const lightMat = (i + (gz > 0 ? 1 : 0)) % 2 === 0 ? cyanGlowMat : magGlowMat;
        const cLight = new THREE.Mesh(ceilingLightGeo, lightMat);
        cLight.position.set(0, 7.28, gz);
        seg.add(cLight);

        // Side vertical neon strips on pillars
        const vStripMat = gz > 0 ? cyanGlowMat : amberGlowMat;
        for (const side of [-1, 1]) {
          const vs = new THREE.Mesh(new THREE.BoxGeometry(0.08, 4.4, 0.1), vStripMat);
          vs.position.set(side * 5.08, 3.6, gz);
          seg.add(vs);
        }
      }

      // Glowing cyberpunk signs mounted on walls & overhead gantry
      const leftSign = new THREE.Mesh(sideSignGeo, signMats[i % signMats.length]);
      leftSign.position.set(-5.68, 4.4, 0);
      leftSign.rotation.y = Math.PI / 2;
      seg.add(leftSign);

      const rightSign = new THREE.Mesh(sideSignGeo, signMats[(i + 2) % signMats.length]);
      rightSign.position.set(5.68, 4.4, 0);
      rightSign.rotation.y = -Math.PI / 2;
      seg.add(rightSign);

      if (i % 2 === 0) {
        const overheadSign = new THREE.Mesh(gantrySignGeo, signMats[(i + 1) % signMats.length]);
        overheadSign.position.set(0, 6.45, -5.52);
        seg.add(overheadSign);
      }

      this.segments.push(seg);
      this.group.add(seg);
    }

    scene.add(this.group);
  }

  public update(dt: number, speed: number, playerX: number, playerY: number, nitroActive: boolean, dronePos: THREE.Vector3, time: number): void {
    const moveZ = speed * dt;
    for (const seg of this.segments) {
      seg.position.z += moveZ;
      if (seg.position.z > TRACK_SEGMENT_LEN * 1.15) {
        seg.position.z -= this.totalLength;
      }
    }

    // Keep shadow frustum centered near player
    this.dirLight.position.set(playerX + 10, 22, 12);
    this.dirLight.target.position.set(playerX, 0, -8);

    // Modulate player accent light (cyan normally, blazing gold-magenta in Nitro)
    this.playerLight.position.set(playerX, playerY + 1.8, 0.6);
    if (nitroActive) {
      this.playerLight.color.setHex(0xffb824);
      this.playerLight.intensity = 20 + Math.sin(time * 24) * 4;
    } else {
      this.playerLight.color.setHex(0x18e8ff);
      this.playerLight.intensity = 10;
    }

    // Pursuit drone pulsing crimson light
    this.droneLight.position.set(dronePos.x, dronePos.y + 0.6, dronePos.z);
    this.droneLight.intensity = 12 + Math.sin(time * 14) * 5;
  }

  public dispose(): void {
    for (const tex of this.texturesToDispose) tex.dispose();
  }
}
