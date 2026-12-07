import * as THREE from 'three';
import type { StoneId } from '../services/decisionTypes';
import type { StonePhysicsEntry } from '../engine/stoneInteraction';
import type { Mark85GauntletRig } from './mark85Gauntlet';

export interface StoneSpec {
  id: StoneId;
  label: string;
  colorHex: number;
  emissiveHex: number;
  radius: number;
  aspectY: number;
  lockOrder: number;
  spiralRadius: number;
  spiralTurns: number;
  initialAngle: number;
}

export const INFINITY_STONE_SPECS: readonly StoneSpec[] = [
  {
    id: 'power',
    label: 'Power',
    colorHex: 0x9b26ff,
    emissiveHex: 0x6a00d6,
    radius: 0.0074,
    aspectY: 1.26,
    lockOrder: 0,
    spiralRadius: 0.14,
    spiralTurns: 2.3,
    initialAngle: 0.4,
  },
  {
    id: 'space',
    label: 'Space',
    colorHex: 0x0ea5ff,
    emissiveHex: 0x0058cc,
    radius: 0.0076,
    aspectY: 1.28,
    lockOrder: 1,
    spiralRadius: 0.15,
    spiralTurns: 2.5,
    initialAngle: 1.4,
  },
  {
    id: 'reality',
    label: 'Reality',
    colorHex: 0xf2182d,
    emissiveHex: 0xb80016,
    radius: 0.0074,
    aspectY: 1.25,
    lockOrder: 2,
    spiralRadius: 0.145,
    spiralTurns: 2.4,
    initialAngle: 2.5,
  },
  {
    id: 'soul',
    label: 'Soul',
    colorHex: 0xff7b0f,
    emissiveHex: 0xd94800,
    radius: 0.007,
    aspectY: 1.22,
    lockOrder: 3,
    spiralRadius: 0.135,
    spiralTurns: 2.2,
    initialAngle: 3.6,
  },
  {
    id: 'time',
    label: 'Time',
    colorHex: 0x16db58,
    emissiveHex: 0x008f30,
    radius: 0.0076,
    aspectY: 1.28,
    lockOrder: 4,
    spiralRadius: 0.15,
    spiralTurns: 2.6,
    initialAngle: 4.8,
  },
  {
    id: 'mind',
    label: 'Mind',
    colorHex: 0xfac81e,
    emissiveHex: 0xd17e00,
    radius: 0.0132,
    aspectY: 1.32,
    lockOrder: 5,
    spiralRadius: 0.19,
    spiralTurns: 3.0,
    initialAngle: 5.7,
  },
];

export const STONE_COLOR_MAP: Record<StoneId, number> = {
  power: 0x9b26ff,
  space: 0x0ea5ff,
  reality: 0xf2182d,
  soul: 0xff7b0f,
  time: 0x16db58,
  mind: 0xfac81e,
};

interface StoneRuntime {
  spec: StoneSpec;
  group: THREE.Group;
  crystalMesh: THREE.Mesh;
  auraMesh: THREE.Mesh;
  crystalMat: THREE.MeshPhysicalMaterial;
  auraMat: THREE.ShaderMaterial;
  arcLine: THREE.Line;
  arcGeo: THREE.BufferGeometry;
  arcMat: THREE.LineBasicMaterial;
  tetherLine: THREE.Line;
  tetherGeo: THREE.BufferGeometry;
  tetherMat: THREE.LineBasicMaterial;
  lockProgress: number;
  lockedSequenceDone: boolean;
}

export interface InfinityStoneSystem {
  update: (
    dtSec: number,
    elapsedSec: number,
    gauntletAssembled: number,
    dominantStone: StoneId,
    snapCharge: number,
    stonePhysics: readonly StonePhysicsEntry[],
    onStoneLocked?: (stone: StoneSpec) => void,
  ) => { lockedCount: number; totalEnergy: number; sequenceReady: boolean };
  triggerSurgeFlash: (stoneId: StoneId, intensity: number) => void;
  completeInstantly: () => void;
  resetSequence: () => void;
  dispose: () => void;
}

const _tmpVec = new THREE.Vector3();
const _tmpQuat = new THREE.Quaternion();

/**
 * Six faceted cosmic Infinity Stones supporting BOTH:
 * 1. Helical orbital lock-in onto the Mark 85 Gauntlet sockets, and
 * 2. Real-time physical extraction by the user's opposite hand into world space (HELD / FLOATING in air)
 *    with a glowing cosmic energy tether back to the empty socket until placed in mid-air.
 */
export function createInfinityStoneSystem(
  scene: THREE.Scene,
  gauntlet: Mark85GauntletRig,
  isSoftwareGl: boolean,
): InfinityStoneSystem {
  const geometries: THREE.BufferGeometry[] = [];
  const materials: THREE.Material[] = [];

  // World-space container for all 6 stones + cosmic tethers (renderOrder = 3 so depth occluder masks them cleanly)
  const worldContainer = new THREE.Group();
  worldContainer.name = 'InfinityStonesWorldContainer';
  scene.add(worldContainer);

  const gemGeo = new THREE.OctahedronGeometry(1, 1);
  const posAttr = gemGeo.getAttribute('position');
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);
    const facet = 1 + 0.1 * Math.sin(x * 7.1 + y * 5.3) * Math.cos(z * 6.7);
    posAttr.setXYZ(i, x * 0.82 * facet, y * facet, z * 0.58 * facet);
  }
  gemGeo.computeVertexNormals();
  geometries.push(gemGeo);

  const auraGeo = new THREE.SphereGeometry(1.42, 16, 16);
  geometries.push(auraGeo);

  const runtimes: StoneRuntime[] = INFINITY_STONE_SPECS.map((spec) => {
    const group = new THREE.Group();
    group.visible = false;
    worldContainer.add(group);

    // Rich deep jewel crystal material (crisp facet definition, zero washed-out pastel!)
    const crystalMat = new THREE.MeshPhysicalMaterial({
      color: spec.colorHex,
      emissive: spec.emissiveHex,
      emissiveIntensity: 0.44,
      metalness: 0.16,
      roughness: 0.14,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      ior: 2.35,
      transmission: isSoftwareGl ? 0 : 0.35,
      thickness: 0.02,
      attenuationColor: new THREE.Color(spec.colorHex),
    });
    materials.push(crystalMat);

    const crystalMesh = new THREE.Mesh(gemGeo, crystalMat);
    crystalMesh.scale.set(spec.radius, spec.radius * spec.aspectY, spec.radius * 0.95);
    crystalMesh.renderOrder = 3;
    group.add(crystalMesh);

    const auraMat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(spec.colorHex) },
        uTime: { value: 0 },
        uIntensity: { value: 0.7 },
      },
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vViewPos;
        void main() {
          vNormal = normalize(normalMatrix * normal);
          vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
          vViewPos = -mvPos.xyz;
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: `
        uniform vec3 uColor;
        uniform float uTime;
        uniform float uIntensity;
        varying vec3 vNormal;
        varying vec3 vViewPos;
        void main() {
          vec3 vDir = normalize(vViewPos);
          float rim = pow(1.0 - max(0.0, dot(vDir, vNormal)), 2.8);
          float pulse = 0.85 + 0.15 * sin(uTime * 6.0 + rim * 3.5);
          float alpha = clamp(rim * 0.58 * uIntensity * pulse, 0.0, 0.72);
          gl_FragColor = vec4(uColor * (1.15 + rim * 1.1), alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    materials.push(auraMat);

    const auraMesh = new THREE.Mesh(auraGeo, auraMat);
    auraMesh.scale.set(spec.radius, spec.radius * spec.aspectY, spec.radius);
    auraMesh.renderOrder = 3;
    group.add(auraMesh);

    // Vein lightning arc across gauntlet when stone is locked
    const arcSegments = 14;
    const arcGeo = new THREE.BufferGeometry();
    arcGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((arcSegments + 1) * 3), 3));
    geometries.push(arcGeo);
    const arcMat = new THREE.LineBasicMaterial({
      color: spec.colorHex,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
    });
    materials.push(arcMat);
    const arcLine = new THREE.Line(arcGeo, arcMat);
    arcLine.frustumCulled = false;
    arcLine.renderOrder = 3;
    gauntlet.handGroup.add(arcLine);

    // Extraction cosmic tether connecting HELD stone back to empty socket
    const tetherSegments = 16;
    const tetherGeo = new THREE.BufferGeometry();
    tetherGeo.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array((tetherSegments + 1) * 3), 3),
    );
    geometries.push(tetherGeo);
    const tetherMat = new THREE.LineBasicMaterial({
      color: spec.colorHex,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
    });
    materials.push(tetherMat);
    const tetherLine = new THREE.Line(tetherGeo, tetherMat);
    tetherLine.frustumCulled = false;
    tetherLine.renderOrder = 3;
    worldContainer.add(tetherLine);

    return {
      spec,
      group,
      crystalMesh,
      auraMesh,
      crystalMat,
      auraMat,
      arcLine,
      arcGeo,
      arcMat,
      tetherLine,
      tetherGeo,
      tetherMat,
      lockProgress: 0,
      lockedSequenceDone: false,
    };
  });

  const cosmicLight = new THREE.PointLight(0xfac81e, 0, 0.5);
  cosmicLight.position.set(0, 0.055, 0.065);
  gauntlet.handGroup.add(cosmicLight);

  let surgeTimer = 0;
  let surgeBoost = 0;
  const activeSurgeColor = new THREE.Color(0xfac81e);
  let sequenceElapsed = 0;

  const mindLocalAnchor = new THREE.Vector3(0, 0.048, 0.021);
  const wristLocalAnchor = new THREE.Vector3(0, -0.065, 0.032);

  const updateArc = (
    geo: THREE.BufferGeometry,
    start: THREE.Vector3,
    end: THREE.Vector3,
    amp: number,
    elapsedSec: number,
    seedOffset: number,
  ) => {
    const attr = geo.getAttribute('position') as THREE.BufferAttribute;
    const segs = attr.count - 1;
    const seed = Math.floor(elapsedSec * 26) + seedOffset * 17;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const env = Math.sin(t * Math.PI);
      const bx = THREE.MathUtils.lerp(start.x, end.x, t);
      const by = THREE.MathUtils.lerp(start.y, end.y, t);
      const bz = THREE.MathUtils.lerp(start.z, end.z, t);
      attr.setXYZ(
        i,
        bx + Math.sin(i * 4.3 + seed * 1.7) * amp * env,
        by + Math.cos(i * 5.7 + seed * 2.1) * amp * env * 0.6,
        bz + Math.abs(Math.sin(i * 3.1 + seed * 2.9)) * amp * env,
      );
    }
    attr.needsUpdate = true;
  };

  const _startW = new THREE.Vector3();
  const _endW = new THREE.Vector3();

  const update = (
    dtSec: number,
    elapsedSec: number,
    gauntletAssembled: number,
    dominantStone: StoneId,
    snapCharge: number,
    stonePhysics: readonly StonePhysicsEntry[],
    onStoneLocked?: (stone: StoneSpec) => void,
  ) => {
    if (gauntletAssembled > 0.68) {
      sequenceElapsed += dtSec;
    } else {
      sequenceElapsed = Math.max(0, sequenceElapsed - dtSec * 2.0);
    }

    surgeTimer = Math.max(0, surgeTimer - dtSec);
    surgeBoost *= Math.exp(-3.2 * dtSec);

    let lockedCount = 0;
    let sequenceReadyCount = 0;
    const dominantHex = STONE_COLOR_MAP[dominantStone] ?? 0xfac81e;

    const physMap = new Map<StoneId, StonePhysicsEntry>();
    for (const sp of stonePhysics) physMap.set(sp.id, sp);

    for (const rt of runtimes) {
      const phys = physMap.get(rt.spec.id);
      const startDelay = rt.spec.lockOrder * 0.16;
      const travelDur = 0.52;
      const rawU = THREE.MathUtils.clamp((sequenceElapsed - startDelay) / travelDur, 0, 1);

      rt.lockProgress = rawU;
      if (rawU >= 1) sequenceReadyCount++;

      // If stone has been extracted (HELD or FLOATING in mid-air), render it directly in world space even if gauntlet moved!
      if (phys && (phys.state === 'HELD' || phys.state === 'FLOATING')) {
        rt.group.visible = true;
        const hoverBob = phys.state === 'FLOATING' ? Math.sin(elapsedSec * 2.4 + rt.spec.lockOrder) * 0.008 : 0;
        rt.group.position.set(
          phys.worldPosition.x,
          phys.worldPosition.y + hoverBob,
          phys.worldPosition.z,
        );
        rt.group.quaternion.identity();
        // Clean jewel scale when held or floating in mid-air
        rt.group.scale.setScalar(phys.state === 'HELD' ? 1.18 : 1.24);
        rt.crystalMesh.rotation.set(
          elapsedSec * 0.7,
          elapsedSec * 1.45 + rt.spec.lockOrder,
          elapsedSec * 0.35,
        );

        rt.crystalMat.emissiveIntensity = 0.56 + Math.sin(elapsedSec * 5 + rt.spec.lockOrder) * 0.12;
        rt.auraMat.uniforms.uTime.value = elapsedSec;
        rt.auraMat.uniforms.uIntensity.value = phys.state === 'HELD' ? 1.05 : 0.85;
        rt.arcMat.opacity = 0;

        // Draw shimmering cosmic energy tether while being pulled out from socket
        if (phys.state === 'HELD' && gauntlet.root.visible) {
          rt.tetherMat.opacity = 0.65 * (1 - phys.pullTension * 0.4);
          _startW.set(phys.socketWorldPos.x, phys.socketWorldPos.y, phys.socketWorldPos.z);
          _endW.copy(rt.group.position);
          updateArc(rt.tetherGeo, _startW, _endW, 0.011, elapsedSec, rt.spec.lockOrder);
        } else {
          rt.tetherMat.opacity = 0;
        }
        continue;
      }

      rt.tetherMat.opacity = 0;

      if (rawU <= 0.001 || !gauntlet.root.visible) {
        rt.group.visible = false;
        rt.arcMat.opacity = 0;
        rt.lockedSequenceDone = false;
        continue;
      }

      rt.group.visible = true;
      const socket = gauntlet.stoneSockets[rt.spec.id];
      socket.getWorldPosition(_tmpVec);
      socket.getWorldQuaternion(_tmpQuat);

      const u = 1 - Math.pow(1 - rawU, 3);
      const r = rt.spec.spiralRadius * Math.exp(-3.6 * u) * (1 - u);
      const theta = rt.spec.initialAngle + Math.PI * 2 * rt.spec.spiralTurns * u + 1.5 * u * u;
      const zLift = (1 - u) * 0.14 + Math.sin(u * Math.PI) * 0.03 * (1 - u * 0.6);

      // Offset in socket's local plane transformed to world space
      const localOffset = new THREE.Vector3(Math.cos(theta) * r, Math.sin(theta) * r, 0.0032 + zLift);
      localOffset.applyQuaternion(_tmpQuat);
      rt.group.position.copy(_tmpVec).add(localOffset);
      rt.group.quaternion.copy(_tmpQuat);

      const spinRem = (1 - u) * 12;
      rt.crystalMesh.rotation.set(
        spinRem * 0.4,
        spinRem + (rawU >= 1 ? Math.sin(elapsedSec * 1.4 + rt.spec.lockOrder) * 0.08 : 0),
        spinRem * 0.3,
      );

      const lockPop =
        rawU >= 1
          ? 1 + Math.exp(-(sequenceElapsed - startDelay - travelDur) * 9) * 0.2
          : 0.48 + 0.52 * u;
      rt.group.scale.setScalar(lockPop * gauntlet.palmShellGroup.scale.y);

      if (rawU >= 1 && !rt.lockedSequenceDone) {
        rt.lockedSequenceDone = true;
        surgeTimer = 0.5;
        surgeBoost = Math.max(surgeBoost, rt.spec.id === 'mind' ? 1.25 : 0.75);
        activeSurgeColor.setHex(rt.spec.colorHex);
        onStoneLocked?.(rt.spec);
      }

      if (rt.lockedSequenceDone) lockedCount++;

      const isDominant = rt.spec.id === dominantStone;
      const pulse =
        0.42 +
        Math.sin(elapsedSec * 4.2 + rt.spec.lockOrder * 1.1) * 0.1 +
        (isDominant ? 0.16 : 0) +
        snapCharge * 0.55 +
        surgeBoost * 0.35;

      rt.crystalMat.emissiveIntensity = pulse;
      rt.auraMat.uniforms.uTime.value = elapsedSec;
      rt.auraMat.uniforms.uIntensity.value =
        (rt.lockedSequenceDone ? 0.38 : 0.78) + (isDominant ? 0.16 : 0) + snapCharge * 0.55 + surgeBoost * 0.3;

      const arcPower = Math.max(
        rawU > 0.72 && rawU < 1.0 ? 0.85 : 0,
        surgeBoost * 0.75,
        snapCharge * 0.85,
      );

      if (arcPower > 0.08) {
        rt.arcMat.opacity = THREE.MathUtils.clamp(arcPower, 0, 0.85);
        const socketLocal = socket.position;
        const target = rt.spec.id === 'mind' ? wristLocalAnchor : mindLocalAnchor;
        updateArc(rt.arcGeo, socketLocal, target, 0.007 + snapCharge * 0.008, elapsedSec, rt.spec.lockOrder);
      } else {
        rt.arcMat.opacity = 0;
      }
    }

    const totalEnergy = THREE.MathUtils.clamp(
      (lockedCount / 6) * 0.45 + snapCharge * 0.9 + surgeBoost * 0.6,
      0,
      2.0,
    );

    const targetColor = surgeTimer > 0 ? activeSurgeColor : new THREE.Color(dominantHex);
    gauntlet.uniforms.uDominantColor.value.lerp(targetColor, Math.min(1, dtSec * 7));
    gauntlet.uniforms.uEnergySurge.value = totalEnergy;

    for (const vein of gauntlet.veinMeshes) {
      const m = vein.material as THREE.MeshStandardMaterial;
      m.emissive.copy(gauntlet.uniforms.uDominantColor.value);
      m.emissiveIntensity = 0.14 + totalEnergy * 1.35;
    }

    cosmicLight.color.copy(gauntlet.uniforms.uDominantColor.value);
    cosmicLight.intensity = totalEnergy * 0.32;

    return {
      lockedCount,
      totalEnergy,
      sequenceReady: sequenceReadyCount === 6,
    };
  };

  const triggerSurgeFlash = (stoneId: StoneId, intensity: number) => {
    activeSurgeColor.setHex(STONE_COLOR_MAP[stoneId] ?? 0xfac81e);
    surgeTimer = 0.85;
    surgeBoost = Math.max(surgeBoost, intensity);
  };

  const completeInstantly = () => {
    sequenceElapsed = 4.0;
  };

  const resetSequence = () => {
    sequenceElapsed = 0;
    surgeTimer = 0;
    surgeBoost = 0;
    for (const rt of runtimes) {
      rt.lockedSequenceDone = false;
      rt.lockProgress = 0;
      rt.group.visible = false;
      rt.arcMat.opacity = 0;
      rt.tetherMat.opacity = 0;
    }
  };

  const dispose = () => {
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    scene.remove(worldContainer);
  };

  return { update, triggerSurgeFlash, completeInstantly, resetSequence, dispose };
}
