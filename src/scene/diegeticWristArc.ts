import * as THREE from 'three';
import type { StoneId } from '../services/decisionTypes';
import type { Mark85GauntletRig } from './mark85Gauntlet';
import { STONE_COLOR_MAP } from './infinityStones';

export interface DiegeticWristArc {
  update: (
    elapsedSec: number,
    assemblyProgress: number,
    dominantStone: StoneId,
    snapCharge: number,
    depthCm: number,
    blipScoreNorm: number,
  ) => void;
  dispose: () => void;
}

/**
 * Purely diegetic 3D holographic radial ring hovering cleanly around the Mark 85 wrist cuff.
 * Encodes depth proximity, dominant Gemini Decision stone resonance, and snap charge in 3D space
 * without placing any 2D HTML chrome or telemetry boxes on the camera viewport.
 */
export function createDiegeticWristArc(gauntlet: Mark85GauntletRig): DiegeticWristArc {
  const group = new THREE.Group();
  group.position.set(0, -0.022, 0);
  group.rotation.x = Math.PI / 2;
  gauntlet.handGroup.add(group);

  const outerGeo = new THREE.RingGeometry(0.052, 0.0555, 48, 1, 0, Math.PI * 1.45);
  const innerGeo = new THREE.RingGeometry(0.046, 0.0478, 36, 1, 0.4, Math.PI * 0.95);
  const chargeGeo = new THREE.RingGeometry(0.058, 0.062, 48, 1);

  const outerMat = new THREE.MeshBasicMaterial({
    color: 0xffda3b,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const innerMat = new THREE.MeshBasicMaterial({
    color: 0x7dd3fc,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const chargeMat = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const outerArc = new THREE.Mesh(outerGeo, outerMat);
  const innerArc = new THREE.Mesh(innerGeo, innerMat);
  const chargeRing = new THREE.Mesh(chargeGeo, chargeMat);
  outerArc.renderOrder = 2;
  innerArc.renderOrder = 2;
  chargeRing.renderOrder = 2;
  group.add(outerArc, innerArc, chargeRing);

  const targetColor = new THREE.Color(0xffda3b);

  const update = (
    elapsedSec: number,
    assemblyProgress: number,
    dominantStone: StoneId,
    snapCharge: number,
    depthCm: number,
    blipScoreNorm: number,
  ) => {
    const visibleFactor = THREE.MathUtils.smoothstep(assemblyProgress, 0.55, 0.95);
    targetColor.setHex(STONE_COLOR_MAP[dominantStone] ?? 0xffda3b);
    outerMat.color.lerp(targetColor, 0.14);
    chargeMat.color.lerp(targetColor, 0.2);

    outerMat.opacity = visibleFactor * (0.28 + blipScoreNorm * 0.28 + snapCharge * 0.35);
    innerMat.opacity = visibleFactor * 0.24;
    chargeMat.opacity = visibleFactor * snapCharge * 0.78;

    // Spin speed subtly modulated by depth proximity
    const proximityRate = THREE.MathUtils.clamp((90 - depthCm) / 60, 0.3, 1.8);
    outerArc.rotation.z = elapsedSec * 0.65 * proximityRate;
    innerArc.rotation.z = -elapsedSec * 1.15;
    const scalePulse = 1 + snapCharge * 0.18;
    chargeRing.scale.setScalar(scalePulse);
  };

  const dispose = () => {
    outerGeo.dispose();
    innerGeo.dispose();
    chargeGeo.dispose();
    outerMat.dispose();
    innerMat.dispose();
    chargeMat.dispose();
    gauntlet.handGroup.remove(group);
  };

  return { update, dispose };
}
