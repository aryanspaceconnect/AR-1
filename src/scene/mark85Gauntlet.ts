import * as THREE from 'three';
import type { Handedness, HandKinematicsFrame, Vec3 } from '../vision/handKinematics';
import type { ProceduralTexturePack } from './proceduralTextures';
import type { StoneId } from '../services/decisionTypes';

export interface NanoShaderUniforms {
  uWaveFront: { value: number };
  uAssemblyTime: { value: number };
  uEnergySurge: { value: number };
  uDominantColor: { value: THREE.Color };
  uInvHandMatrix: { value: THREE.Matrix4 };
}

interface BonePhalanxRig {
  group: THREE.Group;
  baseLength: number;
}

export interface Mark85GauntletRig {
  root: THREE.Group;
  handGroup: THREE.Group;
  palmShellGroup: THREE.Group;
  forearmGroup: THREE.Group;
  stoneSockets: Record<StoneId, THREE.Object3D>;
  veinMeshes: THREE.Mesh[];
  repulsorCore: THREE.Mesh;
  repulsorLight: THREE.PointLight;
  uniforms: NanoShaderUniforms;
  getSocketWorldPositions: () => Record<StoneId, Vec3>;
  setHandedness: (handedness: Handedness) => void;
  setHoveredStone: (stoneId: StoneId | null) => void;
  applyKinematics: (frame: HandKinematicsFrame, dtSec: number) => void;
  sampleSurfacePoints: (count: number) => {
    positions: Float32Array;
    normals: Float32Array;
    geodesicY: Float32Array;
    colorMix: Float32Array;
  };
  dispose: () => void;
}

// Reusable scratch math objects (zero per-frame allocations)
const _m4 = new THREE.Matrix4();
const _invRoot = new THREE.Matrix4();
const _quat = new THREE.Quaternion();
const _forearmWorldQuat = new THREE.Quaternion();
const _invHandQuat = new THREE.Quaternion();
const _boneQuat = new THREE.Quaternion();
const _twistQuat = new THREE.Quaternion();
const _pos = new THREE.Vector3();
const _xAxis = new THREE.Vector3();
const _yAxis = new THREE.Vector3();
const _zAxis = new THREE.Vector3();
const _pA = new THREE.Vector3();
const _pB = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _localZ = new THREE.Vector3(0, 0, 1);
const _projZ = new THREE.Vector3();
const _curZ = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _tmpWorld = new THREE.Vector3();

/**
 * Injects the Endgame Mark LXXXV Nanotech Crystallization Wavefront shader into PBR materials.
 */
function injectNanoWaveShader(
  material: THREE.MeshPhysicalMaterial | THREE.MeshStandardMaterial,
  uniforms: NanoShaderUniforms,
  rimTintHex: number,
  cacheTag: string,
): void {
  const rimTint = new THREE.Color(rimTintHex);
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uWaveFront = uniforms.uWaveFront;
    shader.uniforms.uAssemblyTime = uniforms.uAssemblyTime;
    shader.uniforms.uEnergySurge = uniforms.uEnergySurge;
    shader.uniforms.uDominantColor = uniforms.uDominantColor;
    shader.uniforms.uInvHandMatrix = uniforms.uInvHandMatrix;
    shader.uniforms.uRimTint = { value: rimTint };

    shader.vertexShader =
      `uniform mat4 uInvHandMatrix;\nvarying vec3 vNanoHandPos;\n` +
      shader.vertexShader.replace(
        '#include <project_vertex>',
        `
        #include <project_vertex>
        vec4 nanoWorldPos = modelMatrix * vec4(transformed, 1.0);
        vNanoHandPos = (uInvHandMatrix * nanoWorldPos).xyz;
        `,
      );

    shader.fragmentShader =
      `
      uniform float uWaveFront;
      uniform float uAssemblyTime;
      uniform float uEnergySurge;
      uniform vec3 uDominantColor;
      uniform vec3 uRimTint;
      varying vec3 vNanoHandPos;

      float hexHash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      vec2 hexTile(vec2 p) {
        vec2 r = vec2(1.0, 1.7320508);
        vec2 h = r * 0.5;
        vec2 a = mod(p, r) - h;
        vec2 b = mod(p - h, r) - h;
        vec2 gv = dot(a, a) < dot(b, b) ? a : b;
        vec2 id = p - gv;
        vec2 ag = abs(gv);
        float edgeDist = 0.5 - max(dot(ag, normalize(r)), ag.x);
        return vec2(edgeDist, hexHash(floor(id * 2.0 + 0.5)));
      }
      ` +
      shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `
        #include <emissivemap_fragment>
        float normY = clamp((vNanoHandPos.y + 0.185) / 0.385, 0.0, 1.0);
        vec2 hex = hexTile(vec2(vNanoHandPos.x + vNanoHandPos.z * 0.45, vNanoHandPos.y) * 115.0);
        float hexEdge = smoothstep(0.08, 0.015, hex.x);
        float waveCoord = normY + (hex.y - 0.5) * 0.06;
        float revealEdge = uWaveFront - waveCoord;

        if (uWaveFront < 0.995 && revealEdge < 0.0) {
          discard;
        }

        float waveMask = step(uWaveFront, 0.99);
        float waveBand = smoothstep(0.085, 0.0, revealEdge) * waveMask;
        float moltenEdge = (smoothstep(0.022, 0.0, revealEdge) * 1.2 + hexEdge * waveBand * 1.5);
        totalEmissiveRadiance += mix(uRimTint, vec3(1.0, 0.85, 0.48), 0.55) * moltenEdge * 1.85;

        float surgeMask = smoothstep(0.55, 1.8, uEnergySurge);
        float surgePulse = 0.5 + 0.5 * sin(vNanoHandPos.y * 52.0 - uAssemblyTime * 5.0);
        totalEmissiveRadiance += uDominantColor * hexEdge * surgeMask * surgePulse * 0.18;
        `,
      );
  };
  material.customProgramCacheKey = () => `mark85-v3-${cacheTag}`;
}

function createExtrudedPlate(
  points: Array<[number, number]>,
  depth: number,
  bevelThickness = 0.002,
  bevelSize = 0.0018,
): THREE.ExtrudeGeometry {
  const shape = new THREE.Shape();
  points.forEach(([x, y], idx) => {
    if (idx === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  });
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness,
    bevelSize,
    bevelSegments: 3,
    steps: 1,
  });
  geo.center();
  return geo;
}

const FINGER_CHAINS: ReadonlyArray<{
  indices: [number, number, number, number];
  widths: [number, number, number];
  isThumb: boolean;
}> = [
  { indices: [1, 2, 3, 4], widths: [0.0215, 0.0178, 0.0148], isThumb: true },
  { indices: [5, 6, 7, 8], widths: [0.0172, 0.015, 0.013], isThumb: false },
  { indices: [9, 10, 11, 12], widths: [0.018, 0.0156, 0.0134], isThumb: false },
  { indices: [13, 14, 15, 16], widths: [0.0168, 0.0146, 0.0126], isThumb: false },
  { indices: [17, 18, 19, 20], widths: [0.0148, 0.013, 0.0112], isThumb: false },
];

/**
 * Builds Tony Stark's Avengers: Endgame Mark LXXXV Nano Gauntlet with:
 * - Sculpted overlapping lamellar finger armor plates (wider anatomical fit, zero stick-gaps)
 * - Decoupled forearm bracer via 2-bone IK wrist gimbal (wrist bends naturally without swinging forearm)
 * - Dense metacarpal dorsal ribs & thenar thumb saddle armor
 * - Stencil-write marking so foreground hand occluder casts subtle contact AO solely onto armor
 */
export function createMark85Gauntlet(
  textures: ProceduralTexturePack,
  isSoftwareGl: boolean,
  initialHandedness: Handedness = 'Right',
): Mark85GauntletRig {
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];
  const veinMeshes: THREE.Mesh[] = [];
  let currentHandedness: Handedness = initialHandedness;
  let hoveredStoneId: StoneId | null = null;

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };

  const uniforms: NanoShaderUniforms = {
    uWaveFront: { value: -0.1 },
    uAssemblyTime: { value: 0 },
    uEnergySurge: { value: 0 },
    uDominantColor: { value: new THREE.Color(0xfac81e) },
    uInvHandMatrix: { value: new THREE.Matrix4() },
  };

  const crimsonMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x8a0d16,
      metalness: 0.88,
      roughness: 0.28,
      clearcoat: 0.45,
      clearcoatRoughness: 0.24,
      envMapIntensity: 0.72,
      bumpMap: textures.nanoMetalBump,
      bumpScale: 0.0012,
      roughnessMap: textures.nanoRoughnessMap,
      side: THREE.DoubleSide,
    }),
  );

  const deepCrimsonMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x56070d,
      metalness: 0.88,
      roughness: 0.32,
      clearcoat: 0.65,
      bumpMap: textures.nanoMetalBump,
      bumpScale: 0.0014,
      side: THREE.DoubleSide,
    }),
  );

  const goldMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0xc89234,
      metalness: 0.92,
      roughness: 0.31,
      anisotropy: isSoftwareGl ? 0 : 0.65,
      clearcoat: 0.42,
      clearcoatRoughness: 0.24,
      bumpMap: textures.nanoMetalBump,
      bumpScale: 0.0009,
      side: THREE.DoubleSide,
    }),
  );

  const titaniumSilverMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x6e7785,
      metalness: 0.9,
      roughness: 0.35,
      bumpMap: textures.nanoMetalBump,
      bumpScale: 0.0014,
      side: THREE.DoubleSide,
    }),
  );

  const darkUnderframeMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x181c24,
      metalness: 0.78,
      roughness: 0.56,
      bumpMap: textures.nanoMetalBump,
      bumpScale: 0.0016,
      side: THREE.DoubleSide,
    }),
  );

  const veinMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x2d120c,
      emissive: 0xffa630,
      emissiveIntensity: 0.15,
      metalness: 0.6,
      roughness: 0.24,
      side: THREE.DoubleSide,
    }),
  );

  const repulsorMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xdff8ff,
      emissive: 0x38cfff,
      emissiveIntensity: 1.9,
      roughness: 0.1,
      metalness: 0.1,
    }),
  );

  injectNanoWaveShader(crimsonMat, uniforms, 0xff9f2e, 'crimson');
  injectNanoWaveShader(deepCrimsonMat, uniforms, 0xff7722, 'deep-crimson');
  injectNanoWaveShader(goldMat, uniforms, 0xffe382, 'gold');
  injectNanoWaveShader(titaniumSilverMat, uniforms, 0x7dd3fc, 'titanium');
  injectNanoWaveShader(darkUnderframeMat, uniforms, 0xff8833, 'underframe');
  injectNanoWaveShader(veinMat, uniforms, 0xffc857, 'vein');
  injectNanoWaveShader(repulsorMat, uniforms, 0x38cfff, 'repulsor');

  // Enable stencil write on all gauntlet materials so foreground hand AO shadow affects ONLY the armor
  for (const m of materials) {
    m.stencilWrite = true;
    m.stencilRef = 1;
    m.stencilFunc = THREE.AlwaysStencilFunc;
    m.stencilZPass = THREE.ReplaceStencilOp;
  }

  const root = new THREE.Group();
  root.name = 'Mark85GauntletRoot';

  const handGroup = new THREE.Group();
  root.add(handGroup);

  const palmShellGroup = new THREE.Group();
  handGroup.add(palmShellGroup);

  // =========================================================================
  // 1. DECOUPLED FOREARM BRACER & WRIST GIMBAL (Articulates independently at wrist!)
  // =========================================================================
  const forearmGroup = new THREE.Group();
  handGroup.add(forearmGroup);

  const forearmCore = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.036, 0.045, 0.165, 22)),
    darkUnderframeMat,
  );
  forearmCore.position.set(0, -0.092, 0);
  forearmCore.scale.set(1.14, 1, 0.74);
  forearmGroup.add(forearmCore);

  const dorsalForearm = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.0395, 0.0485, 0.152, 22, 1, true, -Math.PI * 0.42, Math.PI * 0.84)),
    crimsonMat,
  );
  dorsalForearm.position.set(0, -0.094, 0);
  dorsalForearm.scale.set(1.13, 1, 0.75);
  forearmGroup.add(dorsalForearm);

  const palmarForearm = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.0385, 0.0465, 0.148, 22, 1, true, Math.PI * 0.58, Math.PI * 0.84)),
    deepCrimsonMat,
  );
  palmarForearm.position.set(0, -0.096, 0);
  palmarForearm.scale.set(1.11, 1, 0.75);
  forearmGroup.add(palmarForearm);

  for (let idx = 0; idx < 3; idx++) {
    const yOff = -0.044 - idx * 0.042;
    const wS = 1 + idx * 0.08;
    const plate = new THREE.Mesh(
      trackGeo(
        createExtrudedPlate(
          [
            [-0.02 * wS, -0.017],
            [0.02 * wS, -0.017],
            [0.015 * wS, 0.014],
            [0, 0.022],
            [-0.015 * wS, 0.014],
          ],
          0.0045,
          0.0016,
          0.0014,
        ),
      ),
      idx === 1 ? goldMat : crimsonMat,
    );
    plate.position.set(0, yOff, 0.0305 + idx * 0.002);
    plate.rotation.x = -0.08;
    forearmGroup.add(plate);
  }

  for (const s of [-1, 1]) {
    const rail = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(0.0085, 0.0105, 0.132, 10)),
      titaniumSilverMat,
    );
    rail.position.set(s * 0.043, -0.092, 0.002);
    rail.rotation.z = s * -0.055;
    rail.scale.set(0.75, 1, 1.35);
    forearmGroup.add(rail);

    const goldRib = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.0045, 0.122, 0.006)),
      goldMat,
    );
    goldRib.position.set(s * 0.032, -0.092, 0.024);
    goldRib.rotation.z = s * -0.055;
    forearmGroup.add(goldRib);
  }

  const forearmEndCuff = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(0.0435, 0.0042, 12, 28)),
    titaniumSilverMat,
  );
  forearmEndCuff.position.set(0, -0.17, 0);
  forearmEndCuff.rotation.x = Math.PI / 2;
  forearmEndCuff.scale.set(1.13, 0.75, 1);
  forearmGroup.add(forearmEndCuff);

  // Spherical wrist gimbal ball joint (keeps wrist connected seamlessly at up to ±55 deg bend!)
  const wristBall = new THREE.Mesh(
    trackGeo(new THREE.SphereGeometry(0.036, 18, 14)),
    darkUnderframeMat,
  );
  wristBall.position.set(0, -0.002, 0);
  wristBall.scale.set(1.06, 0.85, 0.6);
  forearmGroup.add(wristBall);

  const wristRing1 = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(0.0365, 0.0044, 12, 28)),
    titaniumSilverMat,
  );
  wristRing1.position.set(0, -0.015, 0);
  wristRing1.rotation.x = Math.PI / 2;
  wristRing1.scale.set(1.15, 0.72, 1);
  forearmGroup.add(wristRing1);

  const wristRing2 = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(0.0375, 0.0032, 12, 28)),
    goldMat,
  );
  wristRing2.position.set(0, -0.003, 0);
  wristRing2.rotation.x = Math.PI / 2;
  wristRing2.scale.set(1.15, 0.73, 1);
  forearmGroup.add(wristRing2);

  // =========================================================================
  // 2. ANATOMICAL CURVED METACARPAL CARAPACE + THENAR THUMB ARMOR
  // =========================================================================
  const palmCore = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.045, 0.037, 0.095, 22)),
    darkUnderframeMat,
  );
  palmCore.position.set(0, 0.047, 0);
  palmCore.scale.set(1.08, 1, 0.36);
  palmShellGroup.add(palmCore);

  const dorsalCarapace = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.046, 0.038, 0.091, 24, 1, true, -Math.PI * 0.44, Math.PI * 0.88)),
    crimsonMat,
  );
  dorsalCarapace.position.set(0, 0.049, 0.0015);
  dorsalCarapace.scale.set(1.08, 1, 0.39);
  palmShellGroup.add(dorsalCarapace);

  const centralShield = new THREE.Mesh(
    trackGeo(
      createExtrudedPlate(
        [
          [-0.025, -0.034],
          [0.025, -0.034],
          [0.034, 0.012],
          [0.025, 0.039],
          [-0.025, 0.039],
          [-0.034, 0.012],
        ],
        0.006,
        0.0024,
        0.0022,
      ),
    ),
    crimsonMat,
  );
  centralShield.position.set(0, 0.048, 0.0165);
  palmShellGroup.add(centralShield);

  for (const s of [-1, 1]) {
    const flankPlate = new THREE.Mesh(
      trackGeo(
        createExtrudedPlate(
          [
            [0, -0.028],
            [0.017, -0.02],
            [0.019, 0.022],
            [0.003, 0.03],
          ],
          0.0045,
          0.0016,
          0.0014,
        ),
      ),
      deepCrimsonMat,
    );
    flankPlate.position.set(s * 0.028, 0.05, 0.0145);
    flankPlate.scale.x = s;
    flankPlate.rotation.y = s * 0.28;
    palmShellGroup.add(flankPlate);

    const goldTendon = new THREE.Mesh(
      trackGeo(new THREE.BoxGeometry(0.0042, 0.044, 0.0048)),
      goldMat,
    );
    goldTendon.position.set(s * 0.022, 0.062, 0.0185);
    goldTendon.rotation.z = s * -0.3;
    palmShellGroup.add(goldTendon);
  }

  // Curved Knuckle Crest Bridge
  const knuckleCrest = new THREE.Mesh(
    trackGeo(
      new THREE.CylinderGeometry(0.0115, 0.0115, 0.078, 16, 1, true, -Math.PI * 0.45, Math.PI * 0.9),
    ),
    goldMat,
  );
  knuckleCrest.position.set(0, 0.088, 0.0075);
  knuckleCrest.rotation.z = Math.PI / 2;
  knuckleCrest.scale.set(1.05, 1, 0.72);
  palmShellGroup.add(knuckleCrest);

  const knuckleUnderBridge = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.01, 0.01, 0.08, 14)),
    crimsonMat,
  );
  knuckleUnderBridge.position.set(0, 0.087, 0.0055);
  knuckleUnderBridge.rotation.z = Math.PI / 2;
  knuckleUnderBridge.scale.set(1.0, 1, 0.72);
  palmShellGroup.add(knuckleUnderBridge);

  // Palmar Armor Matrix & Stark Repulsor Emitter (-Z face)
  const palmarCarapace = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.045, 0.037, 0.09, 22, 1, true, Math.PI * 0.56, Math.PI * 0.88)),
    titaniumSilverMat,
  );
  palmarCarapace.position.set(0, 0.047, -0.0015);
  palmarCarapace.scale.set(1.07, 1, 0.37);
  palmShellGroup.add(palmarCarapace);

  for (const s of [-1, 1]) {
    const palmArch = new THREE.Mesh(
      trackGeo(
        createExtrudedPlate(
          [
            [0, -0.026],
            [0.009, -0.018],
            [0.011, 0.018],
            [0.002, 0.026],
            [-0.003, 0.0],
          ],
          0.003,
          0.0012,
          0.001,
        ),
      ),
      goldMat,
    );
    palmArch.position.set(s * 0.025, 0.048, -0.0155);
    palmArch.scale.x = s;
    palmArch.rotation.y = s * -0.22;
    palmShellGroup.add(palmArch);
  }

  const repulsorBezel = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(0.016, 0.003, 12, 28)),
    goldMat,
  );
  repulsorBezel.position.set(0, 0.048, -0.0175);
  palmShellGroup.add(repulsorBezel);

  const repulsorInnerRing = new THREE.Mesh(
    trackGeo(new THREE.TorusGeometry(0.0115, 0.0016, 10, 24)),
    titaniumSilverMat,
  );
  repulsorInnerRing.position.set(0, 0.048, -0.0185);
  palmShellGroup.add(repulsorInnerRing);

  const repulsorCore = new THREE.Mesh(
    trackGeo(new THREE.CircleGeometry(0.0108, 24)),
    repulsorMat,
  );
  repulsorCore.position.set(0, 0.048, -0.019);
  repulsorCore.rotation.y = Math.PI;
  palmShellGroup.add(repulsorCore);

  const repulsorLight = new THREE.PointLight(0x6adfff, 0.25, 0.32);
  repulsorLight.position.set(0, 0.048, -0.042);
  palmShellGroup.add(repulsorLight);

  // Thenar thumb metacarpal bridge (0 -> 1) so thumb connects seamlessly into wrist & palm!
  const thumbSaddleGroup = new THREE.Group();
  handGroup.add(thumbSaddleGroup);
  const thumbSaddleCore = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.0155, 0.0185, 0.032, 14)),
    darkUnderframeMat,
  );
  thumbSaddleCore.position.set(0, 0.016, 0);
  thumbSaddleCore.scale.set(1.15, 1, 0.78);
  thumbSaddleGroup.add(thumbSaddleCore);

  const thumbSaddlePlate = new THREE.Mesh(
    trackGeo(new THREE.CylinderGeometry(0.0165, 0.0195, 0.028, 14, 1, true, -Math.PI * 0.45, Math.PI * 0.9)),
    crimsonMat,
  );
  thumbSaddlePlate.position.set(0, 0.016, 0.001);
  thumbSaddlePlate.scale.set(1.15, 1, 0.82);
  thumbSaddleGroup.add(thumbSaddlePlate);

  // 4 Dorsal Metacarpal Tendon Ribs anchored using DenseHandManifold
  const metacarpalRibs = [0, 1, 2, 3].map(() => {
    const rib = new THREE.Mesh(
      trackGeo(
        createExtrudedPlate(
          [
            [-0.0042, -0.016],
            [0.0042, -0.016],
            [0.0052, 0.016],
            [-0.0052, 0.016],
          ],
          0.0038,
          0.0014,
          0.0012,
        ),
      ),
      deepCrimsonMat,
    );
    handGroup.add(rib);
    return rib;
  });

  // =========================================================================
  // 3. SIX INFINITY STONE CONTAINMENT SOCKETS (With Hover Target Ring)
  // =========================================================================
  const socketBezels: Record<StoneId, THREE.Mesh> = {} as Record<StoneId, THREE.Mesh>;

  function buildStoneSocket(id: StoneId, radius: number, isCenterMind: boolean): THREE.Group {
    const socket = new THREE.Group();

    const bezelMat = trackMat(goldMat.clone());
    bezelMat.stencilWrite = true;
    bezelMat.stencilRef = 1;
    bezelMat.stencilFunc = THREE.AlwaysStencilFunc;
    bezelMat.stencilZPass = THREE.ReplaceStencilOp;

    const bezel = new THREE.Mesh(
      trackGeo(new THREE.TorusGeometry(radius, radius * 0.24, 12, isCenterMind ? 28 : 18)),
      bezelMat,
    );
    if (isCenterMind) bezel.scale.set(0.86, 1.2, 1.0);
    socket.add(bezel);
    socketBezels[id] = bezel;

    if (isCenterMind) {
      const outerIris = new THREE.Mesh(
        trackGeo(new THREE.TorusGeometry(radius * 1.24, radius * 0.13, 10, 28)),
        titaniumSilverMat,
      );
      outerIris.scale.set(0.88, 1.18, 1.0);
      outerIris.position.z = -0.001;
      socket.add(outerIris);
    }

    const well = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(radius * 0.85, radius * 0.96, 0.004, isCenterMind ? 24 : 14)),
      darkUnderframeMat,
    );
    well.rotation.x = Math.PI / 2;
    well.position.z = 0.0002;
    if (isCenterMind) well.scale.set(0.86, 1, 1.2);
    socket.add(well);

    const clawCount = isCenterMind ? 6 : 4;
    const clawGeo = trackGeo(new THREE.BoxGeometry(radius * 0.22, radius * 0.42, radius * 0.38));
    for (let c = 0; c < clawCount; c++) {
      const a = (Math.PI * 2 * c) / clawCount + Math.PI / clawCount;
      const claw = new THREE.Mesh(clawGeo, isCenterMind ? goldMat : titaniumSilverMat);
      claw.position.set(
        Math.cos(a) * radius * (isCenterMind ? 0.92 : 1.04),
        Math.sin(a) * radius * (isCenterMind ? 1.24 : 1.04),
        0.0028,
      );
      claw.rotation.z = a;
      socket.add(claw);
    }

    return socket;
  }

  const mindSocket = buildStoneSocket('mind', 0.015, true);
  mindSocket.position.set(0, 0.048, 0.0225);
  palmShellGroup.add(mindSocket);

  const powerSocket = buildStoneSocket('power', 0.008, false);
  const spaceSocket = buildStoneSocket('space', 0.0082, false);
  const realitySocket = buildStoneSocket('reality', 0.008, false);
  const soulSocket = buildStoneSocket('soul', 0.0076, false);
  const timeSocket = buildStoneSocket('time', 0.0082, false);
  handGroup.add(powerSocket, spaceSocket, realitySocket, soulSocket, timeSocket);

  const stoneSockets: Record<StoneId, THREE.Object3D> = {
    mind: mindSocket,
    power: powerSocket,
    space: spaceSocket,
    reality: realitySocket,
    soul: soulSocket,
    time: timeSocket,
  };

  // Recessed energy channels along dorsal palm
  const addEnergyVein = (
    pts: THREE.Vector3[],
    radius = 0.0011,
    parent: THREE.Object3D = palmShellGroup,
  ) => {
    const curve = new THREE.CatmullRomCurve3(pts);
    const tubeGeo = trackGeo(new THREE.TubeGeometry(curve, 12, radius, 6, false));
    const mesh = new THREE.Mesh(tubeGeo, veinMat);
    parent.add(mesh);
    veinMeshes.push(mesh);
  };

  const veinTargets: Array<[number, number, number]> = [
    [-0.03, 0.088, 0.0185],
    [-0.01, 0.091, 0.019],
    [0.011, 0.089, 0.019],
    [0.031, 0.083, 0.0175],
  ];
  for (const [vx, vy, vz] of veinTargets) {
    const startX = vx * 0.35;
    const startY = 0.048 + (vy - 0.048) * 0.38;
    addEnergyVein([
      new THREE.Vector3(startX, startY, 0.019),
      new THREE.Vector3(vx * 0.62, 0.048 + (vy - 0.048) * 0.65, 0.0195),
      new THREE.Vector3(vx, vy, vz),
    ]);
  }
  const thumbVeinGroup = new THREE.Group();
  palmShellGroup.add(thumbVeinGroup);
  addEnergyVein(
    [
      new THREE.Vector3(-0.012, 0.044, 0.019),
      new THREE.Vector3(-0.024, 0.04, 0.0185),
      new THREE.Vector3(-0.036, 0.036, 0.014),
    ],
    0.0011,
    thumbVeinGroup,
  );
  addEnergyVein([
    new THREE.Vector3(0, 0.028, 0.019),
    new THREE.Vector3(0, 0.006, 0.019),
    new THREE.Vector3(0, -0.045, 0.031),
    new THREE.Vector3(0, -0.145, 0.034),
  ]);

  // =========================================================================
  // 4. SCULPTED OVERLAPPING LAMELLAR PHALANX ARMOR (Zero Stick Look!)
  // =========================================================================
  const buildSculptedPhalanxRig = (width: number, segmentIdx: 0 | 1 | 2, isThumb: boolean): BonePhalanxRig => {
    const group = new THREE.Group();
    const baseLen = 0.032;
    const r = width * 0.54;

    // Smooth dark under-suit articular joint capsule
    const jointSphere = new THREE.Mesh(
      trackGeo(new THREE.SphereGeometry(r * 0.98, 14, 12)),
      darkUnderframeMat,
    );
    jointSphere.scale.set(1.06, 0.95, 0.86);
    group.add(jointSphere);

    // Titanium lateral knuckle hinge pins
    const hingePin = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(r * 0.78, r * 0.78, width * 1.06, 12)),
      titaniumSilverMat,
    );
    hingePin.rotation.z = Math.PI / 2;
    group.add(hingePin);

    // Full anatomical inner phalanx core spanning cleanly past distal knuckle (zero gap on bend!)
    const innerCore = new THREE.Mesh(
      trackGeo(new THREE.CylinderGeometry(r * 0.82, r * 0.96, baseLen * 1.02, 16)),
      darkUnderframeMat,
    );
    innerCore.position.set(0, baseLen * 0.5, 0);
    innerCore.scale.set(1.06, 1, 0.84);
    group.add(innerCore);

    // Overlapping sculpted beveled dorsal shield plate (extends 1.08x over distal knuckle like real Mark 85 armor!)
    const plateMat = segmentIdx === 1 && !isThumb ? goldMat : crimsonMat;
    const dorsalPlate = new THREE.Mesh(
      trackGeo(
        createExtrudedPlate(
          [
            [-r * 0.88, -baseLen * 0.44],
            [r * 0.88, -baseLen * 0.44],
            [r * (segmentIdx === 2 ? 0.68 : 0.92), baseLen * 0.36],
            [0, baseLen * 0.52],
            [-r * (segmentIdx === 2 ? 0.68 : 0.92), baseLen * 0.36],
          ],
          r * 0.55,
          r * 0.16,
          r * 0.14,
        ),
      ),
      plateMat,
    );
    dorsalPlate.position.set(0, baseLen * 0.52, r * 0.52);
    group.add(dorsalPlate);

    // Curved lateral wrap cowls hugging both sides of the finger
    const wrapCowl = new THREE.Mesh(
      trackGeo(
        new THREE.CylinderGeometry(
          r * (segmentIdx === 2 ? 0.82 : 0.96),
          r * 1.08,
          baseLen * 0.88,
          16,
          1,
          true,
          -Math.PI * 0.54,
          Math.PI * 1.08,
        ),
      ),
      segmentIdx === 1 && !isThumb ? crimsonMat : deepCrimsonMat,
    );
    wrapCowl.position.set(0, baseLen * 0.48, r * 0.04);
    wrapCowl.scale.set(1.08, 1, 0.86);
    group.add(wrapCowl);

    // Subtle distal gold chevron trim over knuckle fold
    const knuckleCowl = new THREE.Mesh(
      trackGeo(
        new THREE.CylinderGeometry(
          r * 0.94,
          r * 1.02,
          baseLen * 0.22,
          14,
          1,
          true,
          -Math.PI * 0.46,
          Math.PI * 0.92,
        ),
      ),
      segmentIdx === 1 ? crimsonMat : goldMat,
    );
    knuckleCowl.position.set(0, baseLen * 0.9, r * 0.12);
    group.add(knuckleCowl);

    // Palmar sculpted titanium grip pad (-Z side)
    const palmarPad = new THREE.Mesh(
      trackGeo(
        new THREE.CylinderGeometry(
          r * 0.86,
          r * 0.92,
          baseLen * 0.72,
          14,
          1,
          true,
          Math.PI * 0.6,
          Math.PI * 0.8,
        ),
      ),
      titaniumSilverMat,
    );
    palmarPad.position.set(0, baseLen * 0.5, -r * 0.04);
    group.add(palmarPad);

    // Tapered armored fingertip shield on distal segment
    if (segmentIdx === 2) {
      const tipCap = new THREE.Mesh(
        trackGeo(new THREE.SphereGeometry(r * 0.86, 14, 12)),
        crimsonMat,
      );
      tipCap.position.set(0, baseLen * 0.96, 0);
      tipCap.scale.set(1.04, 1.18, 0.82);
      group.add(tipCap);
    }

    handGroup.add(group);
    return { group, baseLength: baseLen };
  };

  const phalanxRigs: BonePhalanxRig[][] = FINGER_CHAINS.map((chain) => [
    buildSculptedPhalanxRig(chain.widths[0], 0, chain.isThumb),
    buildSculptedPhalanxRig(chain.widths[1], 1, chain.isThumb),
    buildSculptedPhalanxRig(chain.widths[2], 2, chain.isThumb),
  ]);

  // Enforce renderOrder = 2 & stencil write on ALL Gauntlet meshes
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.renderOrder = 2;
    }
  });

  const smoothedLocalPts: THREE.Vector3[] = Array.from({ length: 21 }, () => new THREE.Vector3());
  let initializedPts = false;

  const setHandedness = (handedness: Handedness) => {
    currentHandedness = handedness;
  };

  const setHoveredStone = (stoneId: StoneId | null) => {
    hoveredStoneId = stoneId;
  };

  const applyKinematics = (frame: HandKinematicsFrame, dtSec: number) => {
    if (frame.handedness !== currentHandedness) {
      currentHandedness = frame.handedness;
    }

    const alpha = initializedPts ? 1 - Math.exp(-24 * Math.min(dtSec, 0.08)) : 1;

    // 1. Anchor root to tracked wrist & hand SO(3) basis
    _pos.set(frame.wristPos.x, frame.wristPos.y, frame.wristPos.z);
    if (!initializedPts) root.position.copy(_pos);
    else root.position.lerp(_pos, alpha);

    _xAxis.set(frame.basis.xAxis.x, frame.basis.xAxis.y, frame.basis.xAxis.z);
    _yAxis.set(frame.basis.yAxis.x, frame.basis.yAxis.y, frame.basis.yAxis.z);
    _zAxis.set(frame.basis.zAxis.x, frame.basis.zAxis.y, frame.basis.zAxis.z);
    _m4.makeBasis(_xAxis, _yAxis, _zAxis);
    _quat.setFromRotationMatrix(_m4);
    if (!initializedPts) root.quaternion.copy(_quat);
    else root.quaternion.slerp(_quat, alpha);

    root.scale.set(1, 1, 1);
    root.updateMatrixWorld(true);
    _invRoot.copy(root.matrixWorld).invert();

    // Decoupled Forearm Rotation: transform forearmBasis into hand-local space so wrist flexion bends cleanly at the gimbal!
    _xAxis.set(frame.forearmBasis.xAxis.x, frame.forearmBasis.xAxis.y, frame.forearmBasis.xAxis.z);
    _yAxis.set(frame.forearmBasis.yAxis.x, frame.forearmBasis.yAxis.y, frame.forearmBasis.yAxis.z);
    _zAxis.set(frame.forearmBasis.zAxis.x, frame.forearmBasis.zAxis.y, frame.forearmBasis.zAxis.z);
    _m4.makeBasis(_xAxis, _yAxis, _zAxis);
    _forearmWorldQuat.setFromRotationMatrix(_m4);
    _invHandQuat.copy(root.quaternion).invert();
    forearmGroup.quaternion.multiplyQuaternions(_invHandQuat, _forearmWorldQuat);

    // 2. Transform all 21 tracked world landmarks into handGroup local coordinates
    for (let i = 0; i < 21; i++) {
      const wp = frame.worldPoints[i];
      _tmpWorld.set(wp.x, wp.y, wp.z).applyMatrix4(_invRoot);
      if (!initializedPts) smoothedLocalPts[i].copy(_tmpWorld);
      else smoothedLocalPts[i].lerp(_tmpWorld, alpha);
    }
    initializedPts = true;

    // 3. Scale Palm Carapace & Forearm to match real tracked palm width & length
    const realPalmLen = Math.max(smoothedLocalPts[0].distanceTo(smoothedLocalPts[9]), 0.055);
    const realPalmWid = Math.max(smoothedLocalPts[5].distanceTo(smoothedLocalPts[17]), 0.048);
    const scaleY = realPalmLen / 0.095;
    const scaleX = realPalmWid / 0.072;
    const scaleZ = (scaleX + scaleY) * 0.5;

    palmShellGroup.scale.set(scaleX, scaleY, scaleZ);
    forearmGroup.scale.set(scaleX * 0.96, scaleY, scaleZ);

    // Anchor Thumb Metacarpal Bridge (0 -> 1)
    _pA.copy(smoothedLocalPts[0]);
    _pB.copy(smoothedLocalPts[1]);
    _dir.subVectors(_pB, _pA);
    const thumbMetaLen = Math.max(_dir.length(), 0.02);
    _dir.multiplyScalar(1 / thumbMetaLen);
    thumbSaddleGroup.position.copy(_pA);
    thumbSaddleGroup.quaternion.setFromUnitVectors(_up, _dir);
    thumbSaddleGroup.scale.set(scaleX * 0.95, thumbMetaLen / 0.032, scaleZ * 0.95);

    // Anchor 4 Dorsal Metacarpal Tendon Ribs connecting Wrist -> Index/Middle/Ring/Pinky MCPs
    const mcpIndices = [5, 9, 13, 17] as const;
    for (let m = 0; m < 4; m++) {
      const rib = metacarpalRibs[m];
      _pA.copy(smoothedLocalPts[0]);
      _pB.copy(smoothedLocalPts[mcpIndices[m]]);
      _dir.subVectors(_pB, _pA);
      const len = Math.max(_dir.length(), 0.04);
      _dir.multiplyScalar(1 / len);
      rib.position.copy(_pA).addScaledVector(_dir, len * 0.56);
      rib.position.z += 0.016 * scaleZ;
      rib.quaternion.setFromUnitVectors(_up, _dir);
      rib.scale.set(scaleX, len / 0.075, scaleZ);
    }

    // 4. Bone-Vector Lock all 15 Sculpted Phalanx Segments onto tracked joint pairs
    for (let f = 0; f < 5; f++) {
      const chain = FINGER_CHAINS[f].indices;
      for (let s = 0; s < 3; s++) {
        const rig = phalanxRigs[f][s];
        _pA.copy(smoothedLocalPts[chain[s]]);
        _pB.copy(smoothedLocalPts[chain[s + 1]]);
        _dir.subVectors(_pB, _pA);
        const boneLen = Math.max(_dir.length(), 0.012);
        _dir.multiplyScalar(1 / boneLen);

        rig.group.position.copy(_pA);
        _boneQuat.setFromUnitVectors(_up, _dir);

        _curZ.copy(_localZ).applyQuaternion(_boneQuat);
        const targetNormal =
          f === 0
            ? _projZ.set(currentHandedness === 'Right' ? -0.55 : 0.55, 0.15, 0.82).normalize()
            : _projZ.copy(_localZ);
        targetNormal.addScaledVector(_dir, -targetNormal.dot(_dir));
        if (targetNormal.lengthSq() > 1e-5) {
          targetNormal.normalize();
          _curZ.addScaledVector(_dir, -_curZ.dot(_dir)).normalize();
          const dot = THREE.MathUtils.clamp(_curZ.dot(targetNormal), -1, 1);
          const cross = _xAxis.crossVectors(_curZ, targetNormal);
          const twistAngle = Math.atan2(cross.dot(_dir), dot);
          _twistQuat.setFromAxisAngle(_dir, twistAngle);
          _boneQuat.premultiply(_twistQuat);
        }

        rig.group.quaternion.copy(_boneQuat);
        const widthScale = scaleX * 0.96;
        rig.group.scale.set(widthScale, boneLen / rig.baseLength, widthScale);
      }
    }

    // 5. Anchor 5 Knuckle/Thumb Sockets + Hover Highlight
    const zOffset = 0.019 * scaleZ;
    const placeKnuckleSocket = (
      socket: THREE.Object3D,
      jointIdx: number,
      tiltX: number,
      tiltY: number,
      extraZ = 0,
    ) => {
      const jp = smoothedLocalPts[jointIdx];
      socket.position.set(jp.x, jp.y - 0.002 * scaleY, jp.z + zOffset + extraZ);
      socket.rotation.set(tiltX, tiltY, 0);
      socket.scale.setScalar((scaleX + scaleY) * 0.5);
    };

    const sideSign = currentHandedness === 'Right' ? -1 : 1;
    thumbVeinGroup.scale.x = -sideSign;
    placeKnuckleSocket(powerSocket, 5, -0.14, sideSign * 0.14, 0.0005);
    placeKnuckleSocket(spaceSocket, 9, -0.14, 0, 0.002);
    placeKnuckleSocket(realitySocket, 13, -0.14, -sideSign * 0.08, 0.0005);
    placeKnuckleSocket(soulSocket, 17, -0.14, -sideSign * 0.22);

    const thumb1 = smoothedLocalPts[1];
    const thumb2 = smoothedLocalPts[2];
    timeSocket.position.set(
      (thumb1.x + thumb2.x) * 0.5 + sideSign * 0.005 * scaleX,
      (thumb1.y + thumb2.y) * 0.5,
      (thumb1.z + thumb2.z) * 0.5 + 0.0165 * scaleZ,
    );
    timeSocket.rotation.set(0.05, sideSign * 0.65, -sideSign * 0.22);
    timeSocket.scale.setScalar((scaleX + scaleY) * 0.5);

    // Subtle bezel pulse when opposite hand hovers accurately over a stone socket
    for (const id of ['power', 'space', 'reality', 'soul', 'time', 'mind'] as const) {
      const bm = socketBezels[id].material as THREE.MeshPhysicalMaterial;
      if (hoveredStoneId === id) {
        bm.emissive.setHex(0xffe082);
        bm.emissiveIntensity = 0.85;
      } else {
        bm.emissive.setHex(0x000000);
        bm.emissiveIntensity = 0;
      }
    }

    handGroup.updateMatrixWorld(true);
    uniforms.uInvHandMatrix.value.copy(handGroup.matrixWorld).invert();
  };

  const getSocketWorldPositions = (): Record<StoneId, Vec3> => {
    handGroup.updateMatrixWorld(true);
    const out = {} as Record<StoneId, Vec3>;
    for (const id of ['power', 'space', 'reality', 'soul', 'time', 'mind'] as const) {
      stoneSockets[id].getWorldPosition(_tmpWorld);
      out[id] = { x: _tmpWorld.x, y: _tmpWorld.y, z: _tmpWorld.z };
    }
    return out;
  };

  const sampleSurfacePoints = (count: number) => {
    handGroup.updateMatrixWorld(true);
    const meshes: THREE.Mesh[] = [];
    handGroup.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.geometry && obj.visible) {
        meshes.push(obj);
      }
    });

    const positions = new Float32Array(count * 3);
    const normals = new Float32Array(count * 3);
    const geodesicY = new Float32Array(count);
    const colorMix = new Float32Array(count);

    const invRootMat = handGroup.matrixWorld.clone().invert();
    const localMat = new THREE.Matrix4();
    const normMat = new THREE.Matrix3();
    const tmpP = new THREE.Vector3();
    const tmpN = new THREE.Vector3();

    let seed = 4242;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let i = 0; i < count; i++) {
      const mesh = meshes[Math.floor(rand() * meshes.length)];
      const posAttr = mesh.geometry.getAttribute('position');
      const normAttr = mesh.geometry.getAttribute('normal');
      if (!posAttr || posAttr.count === 0) continue;

      const vIdx = Math.floor(rand() * posAttr.count);
      tmpP.fromBufferAttribute(posAttr, vIdx);
      if (normAttr) tmpN.fromBufferAttribute(normAttr, vIdx);
      else tmpN.set(0, 0, 1);

      localMat.multiplyMatrices(invRootMat, mesh.matrixWorld);
      normMat.getNormalMatrix(localMat);
      tmpP.applyMatrix4(localMat);
      tmpN.applyMatrix3(normMat).normalize();

      positions[i * 3] = tmpP.x;
      positions[i * 3 + 1] = tmpP.y;
      positions[i * 3 + 2] = tmpP.z;

      normals[i * 3] = tmpN.x;
      normals[i * 3 + 1] = tmpN.y;
      normals[i * 3 + 2] = tmpN.z;

      geodesicY[i] = THREE.MathUtils.clamp((tmpP.y + 0.185) / 0.385, 0, 1);

      if (mesh.material === goldMat) colorMix[i] = 0.5;
      else if (mesh.material === titaniumSilverMat) colorMix[i] = 1.0;
      else colorMix[i] = 0.0;
    }

    return { positions, normals, geodesicY, colorMix };
  };

  const dispose = () => {
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
  };

  return {
    root,
    handGroup,
    palmShellGroup,
    forearmGroup,
    stoneSockets,
    veinMeshes,
    repulsorCore,
    repulsorLight,
    uniforms,
    getSocketWorldPositions,
    setHandedness,
    setHoveredStone,
    applyKinematics,
    sampleSurfacePoints,
    dispose,
  };
}
