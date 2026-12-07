import * as THREE from 'three';
import type { RelicKind } from '../services/decisionTypes';
import type { SpatialRelic } from '../engine/relicPhysics';
import type { ProceduralTexturePack } from './proceduralTextures';

interface RelicMeshEntry {
  group: THREE.Group;
  dissolveUniform: { value: number };
  geometries: THREE.BufferGeometry[];
  materials: THREE.Material[];
}

export interface RelicSceneManager {
  group: THREE.Group;
  sync: (relics: readonly SpatialRelic[], elapsedSec: number) => void;
  dispose: () => void;
}

/**
 * Injects a 3D procedural ash-burn dissolve shader into PBR MeshPhysicalMaterial/MeshStandardMaterial
 * so relics peel away with glowing ember rims right as Blip dust flakes burst off them.
 */
function injectBlipDissolve(
  material: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial,
  dissolveUniform: { value: number },
  cacheTag: string,
): void {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uDissolve = dissolveUniform;
    shader.vertexShader =
      `varying vec3 vDissolvePos;\n` +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `
        #include <begin_vertex>
        vDissolvePos = position;
        `,
      );

    shader.fragmentShader =
      `
      uniform float uDissolve;
      varying vec3 vDissolvePos;

      float dHash(vec3 p) {
        p = fract(p * 0.3183099 + 0.1);
        p *= 17.0;
        return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
      }

      float dNoise(vec3 x) {
        vec3 i = floor(x);
        vec3 f = fract(x);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(mix(dHash(i + vec3(0,0,0)), dHash(i + vec3(1,0,0)), f.x),
              mix(dHash(i + vec3(0,1,0)), dHash(i + vec3(1,1,0)), f.x), f.y),
          mix(mix(dHash(i + vec3(0,0,1)), dHash(i + vec3(1,0,1)), f.x),
              mix(dHash(i + vec3(0,1,1)), dHash(i + vec3(1,1,1)), f.x), f.y), f.z);
      }
      ` +
      shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `
        #include <emissivemap_fragment>
        if (uDissolve > 0.001) {
          float n = dNoise(vDissolvePos * 46.0) * 0.65 + dNoise(vDissolvePos * 115.0) * 0.35;
          float directional = clamp(0.5 - vDissolvePos.x * 7.5 + vDissolvePos.y * 4.0, 0.0, 1.0);
          float threshold = mix(n, directional, 0.42);
          float edge = threshold - uDissolve * 1.15;
          if (edge < 0.0) discard;
          float ember = smoothstep(0.14, 0.0, edge);
          float charZone = smoothstep(0.24, 0.08, edge);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.08, 0.07, 0.07), charZone * 0.85);
          totalEmissiveRadiance += vec3(1.0, 0.46, 0.1) * ember * 3.8;
        }
        `,
      );
  };
  material.customProgramCacheKey = () => `blip-dissolve-${cacheTag}`;
}

function buildCompositeRelic(
  kind: RelicKind,
  textures: ProceduralTexturePack,
  isSoftwareGl: boolean,
): RelicMeshEntry {
  const group = new THREE.Group();
  const dissolveUniform = { value: 0 };
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    geometries.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    materials.push(m);
    return m;
  };

  if (kind === 'arc_reactor') {
    // Multi-part Stark Mark 85 Triangular/Circular Nanotech Arc Reactor
    const outerRingMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0x9aa4b2,
        metalness: 0.92,
        roughness: 0.24,
        bumpMap: textures.nanoMetalBump,
        bumpScale: 0.001,
      }),
    );
    const copperCoilMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0xd48e48,
        metalness: 0.9,
        roughness: 0.32,
      }),
    );
    const coreMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xe6fbff,
        emissive: 0x38d9ff,
        emissiveIntensity: 2.6,
        roughness: 0.1,
        metalness: 0.1,
      }),
    );
    injectBlipDissolve(outerRingMat, dissolveUniform, 'arc-ring');
    injectBlipDissolve(copperCoilMat, dissolveUniform, 'arc-coil');
    injectBlipDissolve(coreMat, dissolveUniform, 'arc-core');

    const outerTorus = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.036, 0.0065, 14, 32)), outerRingMat);
    const innerGlowRing = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.025, 0.0038, 12, 28)), coreMat);
    const coreDisc = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.015, 0.015, 0.012, 6)), coreMat);
    coreDisc.rotation.x = Math.PI / 2;
    group.add(outerTorus, innerGlowRing, coreDisc);

    // 10 radial copper palladium coils around the ring
    const coilGeo = trackGeo(new THREE.BoxGeometry(0.0065, 0.014, 0.016));
    for (let i = 0; i < 10; i++) {
      const a = (Math.PI * 2 * i) / 10;
      const coil = new THREE.Mesh(coilGeo, copperCoilMat);
      coil.position.set(Math.cos(a) * 0.035, Math.sin(a) * 0.035, 0);
      coil.rotation.z = a;
      group.add(coil);
    }
  } else if (kind === 'tesseract') {
    // Space Stone Tesseract Hypercube: translucent azure outer cube + glowing cosmic core + corner titanium lattice
    const glassMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0x2ec4ff,
        emissive: 0x0b7cff,
        emissiveIntensity: 0.95,
        metalness: 0.1,
        roughness: 0.08,
        clearcoat: 1.0,
        transparent: true,
        opacity: isSoftwareGl ? 0.65 : 0.78,
        ior: 1.75,
      }),
    );
    const coreMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xdff6ff,
        emissive: 0x4fd1ff,
        emissiveIntensity: 3.1,
        roughness: 0.1,
      }),
    );
    const frameMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0x89cfff,
        metalness: 0.85,
        roughness: 0.22,
      }),
    );
    injectBlipDissolve(glassMat, dissolveUniform, 'tess-glass');
    injectBlipDissolve(coreMat, dissolveUniform, 'tess-core');
    injectBlipDissolve(frameMat, dissolveUniform, 'tess-frame');

    const outerCube = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(0.056, 0.056, 0.056)), glassMat);
    const innerOct = new THREE.Mesh(trackGeo(new THREE.OctahedronGeometry(0.022, 0)), coreMat);
    const frameRing1 = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.038, 0.0022, 8, 4)), frameMat);
    frameRing1.rotation.z = Math.PI / 4;
    const frameRing2 = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.038, 0.0022, 8, 4)), frameMat);
    frameRing2.rotation.y = Math.PI / 2;
    frameRing2.rotation.x = Math.PI / 4;
    group.add(outerCube, innerOct, frameRing1, frameRing2);
  } else if (kind === 'agamotto_seal') {
    // Eye of Agamotto / Kamar-Taj Time Relic (concentric golden brass rings + emerald Time core)
    const brassMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0xd9a841,
        metalness: 0.92,
        roughness: 0.25,
        bumpMap: textures.nanoMetalBump,
        bumpScale: 0.001,
      }),
    );
    const emeraldMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0x4dff88,
        emissive: 0x10e85c,
        emissiveIntensity: 2.8,
        roughness: 0.08,
      }),
    );
    injectBlipDissolve(brassMat, dissolveUniform, 'aga-brass');
    injectBlipDissolve(emeraldMat, dissolveUniform, 'aga-emerald');

    const outerRing = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.04, 0.0038, 12, 32)), brassMat);
    const innerRing = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.028, 0.0026, 10, 24)), emeraldMat);
    innerRing.rotation.x = 0.45;
    const squareFrame = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.033, 0.002, 8, 4)), brassMat);
    const eyeCore = new THREE.Mesh(trackGeo(new THREE.OctahedronGeometry(0.015, 1)), emeraldMat);
    eyeCore.scale.set(0.75, 1.25, 0.65);
    group.add(outerRing, innerRing, squareFrame, eyeCore);
  } else if (kind === 'quantum_core') {
    // Stark-Pym Quantum Gyroscopic Core
    const titaniumMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0xb6beca,
        metalness: 0.92,
        roughness: 0.2,
      }),
    );
    const crimsonMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0x9b111b,
        metalness: 0.88,
        roughness: 0.18,
        clearcoat: 1.0,
      }),
    );
    const plasmaMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xffd580,
        emissive: 0xff8c1a,
        emissiveIntensity: 2.6,
        roughness: 0.12,
      }),
    );
    injectBlipDissolve(titaniumMat, dissolveUniform, 'q-ti');
    injectBlipDissolve(crimsonMat, dissolveUniform, 'q-cr');
    injectBlipDissolve(plasmaMat, dissolveUniform, 'q-pl');

    const gyro1 = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.039, 0.0034, 12, 32)), titaniumMat);
    const gyro2 = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.031, 0.0034, 12, 28)), crimsonMat);
    gyro2.rotation.x = Math.PI / 3;
    const gyro3 = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.023, 0.0025, 10, 24)), titaniumMat);
    gyro3.rotation.y = Math.PI / 3;
    const nucleus = new THREE.Mesh(trackGeo(new THREE.IcosahedronGeometry(0.014, 0)), plasmaMat);
    group.add(gyro1, gyro2, gyro3, nucleus);
  } else {
    // Nanotech Obsidian-Crimson Monolith Relic (breaks into dramatic Blip ash)
    const obsidianMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0x262932,
        metalness: 0.82,
        roughness: 0.42,
        bumpMap: textures.nanoMetalBump,
        bumpScale: 0.002,
      }),
    );
    const goldBandMat = trackMat(
      new THREE.MeshPhysicalMaterial({
        color: 0xd9ab4c,
        metalness: 0.94,
        roughness: 0.22,
      }),
    );
    const powerCoreMat = trackMat(
      new THREE.MeshStandardMaterial({
        color: 0xd07aff,
        emissive: 0xa238ff,
        emissiveIntensity: 2.5,
        roughness: 0.12,
      }),
    );
    injectBlipDissolve(obsidianMat, dissolveUniform, 'mono-obs');
    injectBlipDissolve(goldBandMat, dissolveUniform, 'mono-gold');
    injectBlipDissolve(powerCoreMat, dissolveUniform, 'mono-pwr');

    const body = new THREE.Mesh(trackGeo(new THREE.OctahedronGeometry(0.038, 0)), obsidianMat);
    body.scale.set(0.82, 1.35, 0.82);
    const collar = new THREE.Mesh(trackGeo(new THREE.TorusGeometry(0.033, 0.0038, 8, 6)), goldBandMat);
    collar.rotation.x = Math.PI / 2;
    const coreCrystal = new THREE.Mesh(trackGeo(new THREE.IcosahedronGeometry(0.019, 0)), powerCoreMat);
    group.add(body, collar, coreCrystal);
  }

  group.traverse((obj) => {
    if (obj instanceof THREE.Mesh) obj.renderOrder = 3;
  });

  return { group, dissolveUniform, geometries, materials };
}

export function createRelicSceneManager(
  scene: THREE.Scene,
  textures: ProceduralTexturePack,
  isSoftwareGl: boolean,
): RelicSceneManager {
  const group = new THREE.Group();
  group.name = 'SpatialRelicsGroup';
  scene.add(group);

  const entries = new Map<number, RelicMeshEntry>();

  const sync = (relics: readonly SpatialRelic[], elapsedSec: number) => {
    const aliveIds = new Set<number>();

    for (const relic of relics) {
      aliveIds.add(relic.id);
      let entry = entries.get(relic.id);
      if (!entry) {
        entry = buildCompositeRelic(relic.kind, textures, isSoftwareGl);
        group.add(entry.group);
        entries.set(relic.id, entry);
      }

      entry.group.position.set(relic.position.x, relic.position.y, relic.position.z);
      entry.group.rotation.set(relic.rotation.x, relic.rotation.y, relic.rotation.z);
      const pulse = relic.state === 'TRANSFERRING' ? 1.15 : 1 + Math.sin(elapsedSec * 3 + relic.id) * 0.04;
      entry.group.scale.setScalar(relic.scale * pulse);
      entry.dissolveUniform.value = relic.dissolveProgress;

      // Subtle internal gyroscope child motion
      if (entry.group.children.length > 2) {
        entry.group.children[1].rotation.z = elapsedSec * 1.8;
      }
    }

    // Dispose removed / fully dusted relics
    for (const [id, entry] of entries.entries()) {
      if (!aliveIds.has(id)) {
        group.remove(entry.group);
        for (const g of entry.geometries) g.dispose();
        for (const m of entry.materials) m.dispose();
        entries.delete(id);
      }
    }
  };

  const dispose = () => {
    for (const entry of entries.values()) {
      group.remove(entry.group);
      for (const g of entry.geometries) g.dispose();
      for (const m of entry.materials) m.dispose();
    }
    entries.clear();
    scene.remove(group);
  };

  return { group, sync, dispose };
}
