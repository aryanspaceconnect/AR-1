import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveHandRoles, StoneInteractionEngine } from './stoneInteraction';
import type { StoneId } from '../services/decisionTypes';
import type { Handedness, HandKinematicsFrame, Vec3 } from '../vision/handKinematics';

function makeExtractorHand(
  handedness: Handedness,
  pinchPos: Vec3,
  pinching: boolean,
  curlOverride?: number,
): HandKinematicsFrame {
  const worldPoints = Array.from({ length: 21 }, () => ({ ...pinchPos }));
  worldPoints[4] = { x: pinchPos.x - 0.004, y: pinchPos.y, z: pinchPos.z };
  worldPoints[8] = { x: pinchPos.x + 0.004, y: pinchPos.y, z: pinchPos.z };
  const normPoints = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  const f = { mcpFlex: 0.2, mcpAbduct: 0, pipFlex: 0.2, dipFlex: 0.2, curl: 0.2 };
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
    worldPoints,
    normPoints,
    denseManifold: {
      wristRadial: pinchPos,
      wristUlnar: pinchPos,
      metacarpalMids: [pinchPos, pinchPos, pinchPos, pinchPos],
      phalanxMidpoints: Array.from({ length: 15 }, () => ({ ...pinchPos })),
      thenarCenter: pinchPos,
      hypothenarCenter: pinchPos,
    },
    predictedFingers: [false, false, false, false, false],
    basis,
    forearmBasis: basis,
    wristPos: { x: pinchPos.x, y: pinchPos.y - 0.1, z: pinchPos.z },
    palmCenter: { x: pinchPos.x, y: pinchPos.y - 0.03, z: pinchPos.z },
    dorsalCenter: { x: pinchPos.x, y: pinchPos.y - 0.03, z: pinchPos.z + 0.02 },
    depthCm: Math.abs(pinchPos.z) * 100,
    palmLengthCm: 9.5,
    palmWidthCm: 8.2,
    handAspectRatio: 1.15,
    worldScale: 1.0,
    fingertipDistanceMatrix: Array.from({ length: 5 }, () => [0, 0.5, 0.8, 1.0, 1.2]),
    pinchApertureNorm: pinching ? 0.18 : 0.92,
    snapApertureNorm: 0.9,
    indexToWristNorm: 1.6,
    middleToWristNorm: 1.7,
    pinchPoint: { ...pinchPos },
    indexAimNorm: { x: 0.5, y: 0.5, z: 0 },
    fingers: [f, f, f, f, f],
    fingerCurlAverage: curlOverride ?? (pinching ? 0.45 : 0.15),
    dorsalFacingCamera: 1,
    handSpeedCms: 0,
    palmVelocity: { x: 0, y: 0, z: 0 },
    isPinching: pinching,
    isOpenPalm: !pinching,
    isFist: false,
  };
}

function makeSockets(origin: Vec3): Record<StoneId, Vec3> {
  return {
    mind: { x: origin.x, y: origin.y, z: origin.z },
    power: { x: origin.x - 0.03, y: origin.y + 0.04, z: origin.z },
    space: { x: origin.x - 0.01, y: origin.y + 0.045, z: origin.z },
    reality: { x: origin.x + 0.01, y: origin.y + 0.042, z: origin.z },
    soul: { x: origin.x + 0.03, y: origin.y + 0.035, z: origin.z },
    time: { x: origin.x - 0.045, y: origin.y - 0.005, z: origin.z },
  };
}

test('StoneInteractionEngine allows right hand to pull Mind stone from left gauntlet and leave it floating in air', () => {
  const engine = new StoneInteractionEngine();
  const sockets = makeSockets({ x: -0.1, y: 0.0, z: -0.45 });
  assert.equal(engine.getLockedCount(), 6);

  const grab = makeExtractorHand('Right', sockets.mind, true);
  const ev1 = engine.step(0.016, sockets, grab, true);
  assert.ok(ev1.some((e) => e.type === 'extracted' && e.stoneId === 'mind'));
  assert.equal(engine.getStone('mind').state, 'HELD');
  assert.equal(engine.getLockedCount(), 5);

  const carry = makeExtractorHand('Right', { x: 0.06, y: 0.06, z: -0.42 }, true);
  for (let i = 0; i < 12; i++) {
    engine.step(0.02, sockets, carry, true);
  }
  assert.equal(engine.getStone('mind').state, 'HELD');

  const release = makeExtractorHand('Right', { x: 0.06, y: 0.06, z: -0.42 }, false);
  const ev2 = engine.step(0.016, sockets, release, true);
  assert.ok(ev2.some((e) => e.type === 'placed_in_air' && e.stoneId === 'mind'));
  assert.equal(engine.getStone('mind').state, 'FLOATING');
  assert.ok(engine.getStone('mind').worldPosition.x > 0.04);

  const reGrab = makeExtractorHand('Right', engine.getStone('mind').worldPosition, true);
  const ev3 = engine.step(0.016, sockets, reGrab, true);
  assert.ok(ev3.some((e) => e.type === 'picked_up' && e.stoneId === 'mind'));

  const returnToSocket = makeExtractorHand('Right', sockets.mind, true);
  let redocked = false;
  for (let i = 0; i < 20; i++) {
    const evs = engine.step(0.025, sockets, returnToSocket, true);
    if (evs.some((e) => e.type === 're_docked' && e.stoneId === 'mind')) {
      redocked = true;
      break;
    }
  }
  assert.equal(redocked, true);
  assert.equal(engine.getStone('mind').state, 'LOCKED');
  assert.equal(engine.getLockedCount(), 6);

  // Keeping fingers pinched right over neighboring Space stone after re-docking MUST NOT accidentally pull Space out!
  const hoverOverSpaceStillPinched = makeExtractorHand('Right', sockets.space, true);
  for (let i = 0; i < 20; i++) {
    const accEv = engine.step(0.04, sockets, hoverOverSpaceStillPinched, true);
    assert.equal(
      accEv.some((e) => e.type === 'extracted'),
      false,
      'must not chain-extract another stone before user opens pinch',
    );
  }
  assert.equal(engine.getLockedCount(), 6);
});

test('StoneInteractionEngine enforces depth gating and allows palm-center cup pickup of floating stone', () => {
  const engine = new StoneInteractionEngine();
  const sockets = makeSockets({ x: -0.1, y: 0.0, z: -0.45 });

  // Pinching 16cm closer in depth (same X/Y as mind socket) must NOT pull mind stone out
  const farFront = makeExtractorHand('Right', { x: sockets.mind.x, y: sockets.mind.y, z: -0.25 }, true);
  const evMiss = engine.step(0.016, sockets, farFront, true);
  assert.equal(evMiss.length, 0, 'depth mismatch >8cm must reject socket extraction');

  // Floating stone placed in air can be scooped cleanly using palm-center cup grasp
  const airPos = { x: 0.05, y: 0.04, z: -0.42 };
  engine.extractStoneToAir('space', airPos);
  const palmScoop = makeExtractorHand('Right', { x: 0.05, y: 0.07, z: -0.42 }, false, 0.72);
  // palmCenter is at airPos (y = 0.07 - 0.03 = 0.04)
  const evScoop = engine.step(0.016, sockets, palmScoop, true);
  assert.ok(evScoop.some((e) => e.type === 'picked_up' && e.stoneId === 'space'));
});

test('resolveHandRoles keeps gauntlet on Left hand when Right hand enters to extract stones', () => {
  const r1 = resolveHandRoles(null, false, true, 9999, 0);
  assert.equal(r1.gauntletSide, 'Left');
  assert.equal(r1.extractorSide, null);

  const r2 = resolveHandRoles(r1.gauntletSide, true, true, 0, 0);
  assert.equal(r2.gauntletSide, 'Left');
  assert.equal(r2.extractorSide, 'Right');
});
