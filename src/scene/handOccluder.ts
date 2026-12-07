import * as THREE from 'three';
import type { HandKinematicsFrame } from '../vision/handKinematics';

export interface HandDepthOccluder {
  root: THREE.Group;
  update: (frame: HandKinematicsFrame | null, dtSec: number) => void;
  dispose: () => void;
}

const BONE_SEGMENTS: ReadonlyArray<{ a: number; b: number; rA: number; rB: number }> = [
  // Thumb
  { a: 0, b: 1, rA: 0.021, rB: 0.0185 },
  { a: 1, b: 2, rA: 0.0175, rB: 0.0148 },
  { a: 2, b: 3, rA: 0.0142, rB: 0.012 },
  { a: 3, b: 4, rA: 0.0118, rB: 0.01 },
  // Index
  { a: 0, b: 5, rA: 0.0205, rB: 0.0155 },
  { a: 5, b: 6, rA: 0.014, rB: 0.012 },
  { a: 6, b: 7, rA: 0.0118, rB: 0.0102 },
  { a: 7, b: 8, rA: 0.01, rB: 0.0086 },
  // Middle
  { a: 0, b: 9, rA: 0.0215, rB: 0.016 },
  { a: 9, b: 10, rA: 0.0145, rB: 0.0124 },
  { a: 10, b: 11, rA: 0.012, rB: 0.0104 },
  { a: 11, b: 12, rA: 0.0102, rB: 0.0088 },
  // Ring
  { a: 0, b: 13, rA: 0.0205, rB: 0.015 },
  { a: 13, b: 14, rA: 0.0138, rB: 0.0118 },
  { a: 14, b: 15, rA: 0.0114, rB: 0.01 },
  { a: 15, b: 16, rA: 0.0098, rB: 0.0084 },
  // Pinky
  { a: 0, b: 17, rA: 0.0195, rB: 0.014 },
  { a: 17, b: 18, rA: 0.0125, rB: 0.0106 },
  { a: 18, b: 19, rA: 0.0104, rB: 0.009 },
  { a: 19, b: 20, rA: 0.009, rB: 0.0078 },
  // Transverse metacarpal bridge bars sealing palm silhouette solidly
  { a: 5, b: 9, rA: 0.0155, rB: 0.016 },
  { a: 9, b: 13, rA: 0.016, rB: 0.015 },
  { a: 13, b: 17, rA: 0.015, rB: 0.014 },
  { a: 1, b: 5, rA: 0.0185, rB: 0.0155 },
  { a: 0, b: 2, rA: 0.021, rB: 0.0148 },
];

const _pA = new THREE.Vector3();
const _pB = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _quat = new THREE.Quaternion();
const _xAxis = new THREE.Vector3();
const _yAxis = new THREE.Vector3();
const _zAxis = new THREE.Vector3();
const _basisMat = new THREE.Matrix4();

/**
 * Dual-Pass Anatomical Foreground Hand Depth Occluder + Stencil-Masked Contact AO Shadow:
 * 1. Pass 0 (`renderOrder = 0`): Invisible depth mask writes foreground hand Z into depth buffer so
 *    the `<video>` background shines through while hiding the 3D gauntlet behind the real hand.
 * 2. Pass 2.5 (`renderOrder = 2.5`): Slightly dilated contact-shadow silhouette masked with `stencil == 1`
 *    so it casts a natural soft depth shadow EXCLUSIVELY onto the visible Mark 85 armor bordering the real hand!
 */
export function createHandDepthOccluder(scene: THREE.Scene): HandDepthOccluder {
  const root = new THREE.Group();
  root.name = 'ForegroundHandDepthOccluder';
  root.visible = false;
  scene.add(root);

  const depthOnlyMat = new THREE.MeshBasicMaterial({
    colorWrite: false,
    depthWrite: true,
    depthTest: true,
    side: THREE.DoubleSide,
  });

  // Contact AO shadow material: ONLY renders onto pixels where Gauntlet armor drew (stencilRef === 1)!
  // Note: Three.js requires stencilWrite: true to enable GL_STENCIL_TEST; stencilWriteMask: 0x00 keeps buffer read-only.
  const contactAoMat = new THREE.MeshBasicMaterial({
    color: 0x04060a,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    depthTest: false,
    stencilWrite: true,
    stencilWriteMask: 0x00,
    stencilRef: 1,
    stencilFunc: THREE.EqualStencilFunc,
    stencilFail: THREE.KeepStencilOp,
    stencilZFail: THREE.KeepStencilOp,
    stencilZPass: THREE.KeepStencilOp,
  });

  const geometries: THREE.BufferGeometry[] = [];
  const unitCylGeo = new THREE.CylinderGeometry(1, 1, 1, 12);
  const jointGeo = new THREE.SphereGeometry(1, 10, 10);
  const palmPlateGeo = new THREE.CylinderGeometry(0.047, 0.041, 0.098, 16);
  const forearmGeo = new THREE.CylinderGeometry(0.039, 0.05, 0.27, 16);
  geometries.push(unitCylGeo, jointGeo, palmPlateGeo, forearmGeo);

  const depthBones = BONE_SEGMENTS.map(() => {
    const m = new THREE.Mesh(unitCylGeo, depthOnlyMat);
    m.renderOrder = 0;
    m.frustumCulled = false;
    root.add(m);
    return m;
  });

  const aoBones = BONE_SEGMENTS.map(() => {
    const m = new THREE.Mesh(unitCylGeo, contactAoMat);
    m.renderOrder = 2.5;
    m.frustumCulled = false;
    root.add(m);
    return m;
  });

  const depthJoints = Array.from({ length: 21 }, () => {
    const m = new THREE.Mesh(jointGeo, depthOnlyMat);
    m.renderOrder = 0;
    m.frustumCulled = false;
    root.add(m);
    return m;
  });

  const depthPalm = new THREE.Mesh(palmPlateGeo, depthOnlyMat);
  depthPalm.renderOrder = 0;
  depthPalm.frustumCulled = false;
  root.add(depthPalm);

  const aoPalm = new THREE.Mesh(palmPlateGeo, contactAoMat);
  aoPalm.renderOrder = 2.5;
  aoPalm.frustumCulled = false;
  root.add(aoPalm);

  const depthForearm = new THREE.Mesh(forearmGeo, depthOnlyMat);
  depthForearm.renderOrder = 0;
  depthForearm.frustumCulled = false;
  root.add(depthForearm);

  const smoothedPts: THREE.Vector3[] = Array.from({ length: 21 }, () => new THREE.Vector3());
  let initialized = false;

  const update = (frame: HandKinematicsFrame | null, dtSec: number) => {
    if (!frame) {
      root.visible = false;
      initialized = false;
      return;
    }

    root.visible = true;
    const alpha = initialized ? 1 - Math.exp(-26 * Math.min(dtSec, 0.08)) : 1;
    initialized = true;

    for (let i = 0; i < 21; i++) {
      const target = frame.worldPoints[i];
      _pA.set(target.x, target.y, target.z);
      smoothedPts[i].lerp(_pA, alpha);
    }

    const s = frame.worldScale;

    for (let i = 0; i < 21; i++) {
      const m = depthJoints[i];
      m.position.copy(smoothedPts[i]);
      const isTip = i === 4 || i === 8 || i === 12 || i === 16 || i === 20;
      const r = (i === 0 ? 0.024 : isTip ? 0.0092 : 0.0138) * s;
      m.scale.setScalar(r);
    }

    for (let i = 0; i < BONE_SEGMENTS.length; i++) {
      const seg = BONE_SEGMENTS[i];
      const dMesh = depthBones[i];
      const aMesh = aoBones[i];
      _pA.copy(smoothedPts[seg.a]);
      _pB.copy(smoothedPts[seg.b]);

      _dir.subVectors(_pB, _pA);
      const len = Math.max(_dir.length(), 1e-4);
      _dir.multiplyScalar(1 / len);

      _quat.setFromUnitVectors(_up, _dir);
      const rad = ((seg.rA + seg.rB) * 0.5) * s;

      dMesh.position.copy(_pA).addScaledVector(_dir, len * 0.5);
      dMesh.quaternion.copy(_quat);
      dMesh.scale.set(rad, len, rad * 0.9);

      // Slightly dilated silhouette for stencil-masked soft AO rim around foreground hand edges
      aMesh.position.copy(dMesh.position);
      aMesh.quaternion.copy(_quat);
      aMesh.scale.set(rad * 1.24, len * 1.03, rad * 1.05);
    }

    _xAxis.set(frame.basis.xAxis.x, frame.basis.xAxis.y, frame.basis.xAxis.z);
    _yAxis.set(frame.basis.yAxis.x, frame.basis.yAxis.y, frame.basis.yAxis.z);
    _zAxis.set(frame.basis.zAxis.x, frame.basis.zAxis.y, frame.basis.zAxis.z);
    _basisMat.makeBasis(_xAxis, _yAxis, _zAxis);
    _quat.setFromRotationMatrix(_basisMat);

    depthPalm.position.set(frame.palmCenter.x, frame.palmCenter.y, frame.palmCenter.z);
    depthPalm.quaternion.copy(_quat);
    depthPalm.scale.set(1.08 * s, 1.0 * s, 0.38 * s);

    aoPalm.position.copy(depthPalm.position);
    aoPalm.quaternion.copy(_quat);
    aoPalm.scale.set(1.2 * s, 1.06 * s, 0.44 * s);

    // Forearm depth mask follows decoupled forearm basis!
    _xAxis.set(frame.forearmBasis.xAxis.x, frame.forearmBasis.xAxis.y, frame.forearmBasis.xAxis.z);
    _yAxis.set(frame.forearmBasis.yAxis.x, frame.forearmBasis.yAxis.y, frame.forearmBasis.yAxis.z);
    _zAxis.set(frame.forearmBasis.zAxis.x, frame.forearmBasis.zAxis.y, frame.forearmBasis.zAxis.z);
    _basisMat.makeBasis(_xAxis, _yAxis, _zAxis);
    _quat.setFromRotationMatrix(_basisMat);

    depthForearm.position.set(
      smoothedPts[0].x - _yAxis.x * 0.135 * s,
      smoothedPts[0].y - _yAxis.y * 0.135 * s,
      smoothedPts[0].z - _yAxis.z * 0.135 * s,
    );
    depthForearm.quaternion.copy(_quat);
    depthForearm.scale.set(1.14 * s, 1.0 * s, 0.8 * s);
  };

  const dispose = () => {
    for (const g of geometries) g.dispose();
    depthOnlyMat.dispose();
    contactAoMat.dispose();
    scene.remove(root);
  };

  return { root, update, dispose };
}
