import test from 'node:test';
import assert from 'node:assert/strict';
import { RelicPhysicsEngine } from './relicPhysics';
import type { Handedness, HandKinematicsFrame, Vec3 } from '../vision/handKinematics';

function mockHandFrame(
  handedness: Handedness,
  palmCenter: Vec3,
  opts?: { pinching?: boolean; curl?: number; velocity?: Vec3 },
): HandKinematicsFrame {
  const curl = opts?.curl ?? 0.15;
  const finger = { mcpFlex: curl, mcpAbduct: 0, pipFlex: curl, dipFlex: curl * 0.7, curl };
  const basis = {
    xAxis: { x: 1, y: 0, z: 0 },
    yAxis: { x: 0, y: 1, z: 0 },
    zAxis: { x: 0, y: 0, z: 1 },
    matrix3: [1, 0, 0, 0, 1, 0, 0, 0, 1] as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ],
    determinant: 1,
  };
  return {
    handedness,
    timestampMs: 1000,
    worldPoints: Array.from({ length: 21 }, () => ({ ...palmCenter })),
    normPoints: Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5, z: 0 })),
    denseManifold: {
      wristRadial: palmCenter,
      wristUlnar: palmCenter,
      metacarpalMids: [palmCenter, palmCenter, palmCenter, palmCenter],
      phalanxMidpoints: Array.from({ length: 15 }, () => ({ ...palmCenter })),
      thenarCenter: palmCenter,
      hypothenarCenter: palmCenter,
    },
    predictedFingers: [false, false, false, false, false],
    basis,
    forearmBasis: basis,
    wristPos: { x: palmCenter.x, y: palmCenter.y - 0.05, z: palmCenter.z },
    palmCenter,
    dorsalCenter: { x: palmCenter.x, y: palmCenter.y, z: palmCenter.z + 0.02 },
    depthCm: Math.abs(palmCenter.z) * 100,
    palmLengthCm: 9.5,
    palmWidthCm: 8.2,
    handAspectRatio: 1.15,
    worldScale: 1.0,
    fingertipDistanceMatrix: Array.from({ length: 5 }, () => [0, 0.5, 0.8, 1.0, 1.2]),
    pinchApertureNorm: opts?.pinching ? 0.22 : 0.85,
    snapApertureNorm: 0.9,
    indexToWristNorm: 1.6,
    middleToWristNorm: 1.7,
    pinchPoint: { ...palmCenter },
    indexAimNorm: { x: 0.5, y: 0.5, z: 0 },
    fingers: [finger, finger, finger, finger, finger],
    fingerCurlAverage: curl,
    dorsalFacingCamera: 1,
    handSpeedCms: 0,
    palmVelocity: opts?.velocity ?? { x: 0, y: 0, z: 0 },
    isPinching: Boolean(opts?.pinching),
    isOpenPalm: curl < 0.25,
    isFist: curl > 0.7,
  };
}

test('RelicPhysicsEngine spawns, grasps with right hand, and transfers smoothly to left hand', () => {
  const engine = new RelicPhysicsEngine();
  const relic = engine.spawnRelic({ x: 0.0, y: 0.0, z: -0.5 }, 'arc_reactor');
  assert.equal(engine.getActiveCount(), 1);
  assert.equal(relic.state, 'FREE');

  const rightGrab = mockHandFrame('Right', { x: 0.0, y: 0.0, z: -0.45 }, { pinching: true, curl: 0.65 });
  const ev1 = engine.step(0.016, rightGrab, null);
  assert.ok(ev1.some((e) => e.type === 'grabbed' && e.hand === 'Right'));
  assert.equal(engine.getRelics()[0].state, 'HELD_RIGHT');

  const leftCatch = mockHandFrame('Left', { x: 0.08, y: 0.0, z: -0.45 }, { pinching: true, curl: 0.65 });
  const ev2 = engine.step(0.016, rightGrab, leftCatch);
  assert.ok(ev2.some((e) => e.type === 'transferred' && e.hand === 'Left'));
  assert.equal(engine.getRelics()[0].state, 'TRANSFERRING');

  for (let i = 0; i < 15; i++) {
    engine.step(0.032, rightGrab, leftCatch);
  }
  assert.equal(engine.getRelics()[0].state, 'HELD_LEFT');
});

test('RelicPhysicsEngine Blip disintegration dissolves and prunes targeted relics', () => {
  const engine = new RelicPhysicsEngine();
  engine.spawnRelic({ x: -0.1, y: 0.05, z: -0.5 }, 'tesseract');
  engine.spawnRelic({ x: 0.12, y: 0.05, z: -0.5 }, 'nanotech_monolith');
  assert.equal(engine.getActiveCount(), 2);

  const affected = engine.triggerBlip({ x: 0, y: 0, z: -0.48 }, 1.0);
  assert.equal(affected.length, 2);
  assert.equal(engine.getActiveCount(), 0, 'dissolving relics are no longer intact');

  let dustedCount = 0;
  for (let i = 0; i < 80; i++) {
    const evs = engine.step(0.05, null, null);
    dustedCount += evs.filter((e) => e.type === 'dusted').length;
  }
  assert.equal(dustedCount, 2);
  assert.equal(engine.getRelics().length, 0);
});
