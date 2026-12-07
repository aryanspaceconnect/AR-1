import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeHandKinematics,
  computeInterHandOcclusion,
  computePinholeDepthCm,
  HandKinematicPredictor,
  OneEuroFilter3D,
  SnapDetector,
  solveTwoBoneIK,
  v3,
  type Handedness,
  type Vec3,
} from './handKinematics';

function makeTestHand(
  handedness: Handedness,
  opts?: {
    scalePx?: number;
    centerX?: number;
    thumbTip?: Vec3;
    indexTip?: Vec3;
    middleTip?: Vec3;
    middleCurl?: number;
    ringCurl?: number;
    pinkyCurl?: number;
  },
): { norm: Vec3[]; world: Vec3[] } {
  const s = handedness === 'Right' ? 1 : -1;
  const w: Vec3[] = new Array(21);
  w[0] = { x: 0, y: 0, z: 0 };
  w[1] = { x: s * 0.032, y: -0.024, z: 0.004 };
  w[2] = { x: s * 0.052, y: -0.048, z: 0.008 };
  w[3] = { x: s * 0.068, y: -0.072, z: 0.01 };
  w[4] = opts?.thumbTip ?? { x: s * 0.08, y: -0.095, z: 0.012 };

  // Index (5..8)
  w[5] = { x: s * 0.032, y: -0.094, z: 0 };
  w[6] = { x: s * 0.036, y: -0.132, z: 0 };
  w[7] = { x: s * 0.038, y: -0.157, z: 0 };
  w[8] = opts?.indexTip ?? { x: s * 0.039, y: -0.178, z: 0 };

  // Middle (9..12)
  const mc = opts?.middleCurl ?? 0;
  w[9] = { x: s * 0.01, y: -0.098, z: 0 };
  w[10] = { x: s * 0.011, y: -0.098 - 0.043 * Math.cos(mc), z: 0.043 * Math.sin(mc) };
  w[11] = { x: s * 0.011, y: w[10].y - 0.028 * Math.cos(mc * 2), z: w[10].z + 0.028 * Math.sin(mc * 2) };
  w[12] =
    opts?.middleTip ??
    { x: s * 0.011, y: w[11].y - 0.022 * Math.cos(mc * 2.5), z: w[11].z + 0.022 * Math.sin(mc * 2.5) };

  // Ring (13..16)
  const rc = opts?.ringCurl ?? 0;
  w[13] = { x: -s * 0.012, y: -0.094, z: 0 };
  w[14] = { x: -s * 0.013, y: -0.094 - 0.038 * Math.cos(rc), z: 0.038 * Math.sin(rc) };
  w[15] = { x: -s * 0.013, y: w[14].y - 0.025 * Math.cos(rc * 2), z: w[14].z + 0.025 * Math.sin(rc * 2) };
  w[16] = { x: -s * 0.013, y: w[15].y - 0.02 * Math.cos(rc * 2.6), z: w[15].z + 0.02 * Math.sin(rc * 2.6) };

  // Pinky (17..20)
  const pc = opts?.pinkyCurl ?? 0;
  w[17] = { x: -s * 0.034, y: -0.086, z: 0 };
  w[18] = { x: -s * 0.036, y: -0.086 - 0.031 * Math.cos(pc), z: 0.031 * Math.sin(pc) };
  w[19] = { x: -s * 0.036, y: w[18].y - 0.02 * Math.cos(pc * 2), z: w[18].z + 0.02 * Math.sin(pc * 2) };
  w[20] = { x: -s * 0.036, y: w[19].y - 0.017 * Math.cos(pc * 2.6), z: w[19].z + 0.017 * Math.sin(pc * 2.6) };

  const scale = opts?.scalePx ?? 1.8;
  const cx = opts?.centerX ?? 0.5;
  const norm = w.map((p) => ({
    x: cx + p.x * scale,
    y: 0.65 + p.y * scale,
    z: p.z,
  }));

  return { norm, world: w };
}

test('computeHandBasis produces a proper right-handed SO(3) rotation with outward dorsal normal', () => {
  for (const handedness of ['Right', 'Left'] as const) {
    const { norm, world } = makeTestHand(handedness);
    const frame = computeHandKinematics(norm, world, handedness, 1000, 1280, 720);
    const { xAxis, yAxis, zAxis, determinant } = frame.basis;

    assert.ok(Math.abs(determinant - 1) < 1e-4, `determinant should be +1, got ${determinant}`);
    assert.ok(Math.abs(v3.dot(xAxis, yAxis)) < 1e-4, 'xAxis and yAxis must be orthogonal');
    assert.ok(Math.abs(v3.dot(yAxis, zAxis)) < 1e-4, 'yAxis and zAxis must be orthogonal');
    assert.ok(Math.abs(v3.dot(xAxis, zAxis)) < 1e-4, 'xAxis and zAxis must be orthogonal');
    assert.ok(zAxis.z > 0.9, `dorsal zAxis should point toward camera (+Z), got ${zAxis.z}`);
    assert.ok(yAxis.y > 0.9, `distal yAxis should point upward (+Y), got ${yAxis.y}`);
    assert.ok(Math.abs(frame.forearmBasis.determinant - 1) < 1e-4, 'forearmBasis must be proper SO(3)');
  }
});

test('computePinholeDepthCm scales inversely with apparent pixel span', () => {
  const nearHand = makeTestHand('Right', { scalePx: 2.8 });
  const farHand = makeTestHand('Right', { scalePx: 1.4 });

  const near = computePinholeDepthCm(nearHand.norm, nearHand.world, 1280, 720, 50);
  const far = computePinholeDepthCm(farHand.norm, farHand.world, 1280, 720, 50);

  assert.ok(near.depthCm < far.depthCm, 'closer hand must yield smaller depthCm');
  const ratio = far.depthCm / near.depthCm;
  assert.ok(Math.abs(ratio - 2.0) < 0.15, `halving pixel size should ~double depth, got ratio ${ratio}`);
});

test('computeInterHandOcclusion identifies overlapping closer hand accurately', () => {
  const frontRight = makeTestHand('Right', { scalePx: 2.5, centerX: 0.5 });
  const backLeft = makeTestHand('Left', { scalePx: 1.6, centerX: 0.5 });

  const fRight = computeHandKinematics(frontRight.norm, frontRight.world, 'Right', 1000, 1280, 720);
  const fLeft = computeHandKinematics(backLeft.norm, backLeft.world, 'Left', 1000, 1280, 720);

  const occ = computeInterHandOcclusion(fRight, fLeft);
  assert.equal(occ.closerHand, 'Right');
  assert.ok(occ.overlapScore > 0.4, `expected strong screen overlap, got ${occ.overlapScore}`);
  assert.ok(occ.depthDeltaCm > 10, `expected >10cm depth gap, got ${occ.depthDeltaCm}`);
});

test('HandKinematicPredictor predicts occluded/collapsed finger naturally without collapsing', () => {
  const predictor = new HandKinematicPredictor();
  const clean = makeTestHand('Right', { ringCurl: 0.35 });
  const f1 = computeHandKinematics(clean.norm, clean.world, 'Right', 1000, 1280, 720, null, 50, true, predictor);
  assert.equal(f1.predictedFingers[3], false);

  // Now simulate occluded ring finger where MediaPipe collapsed joints 14..16 onto knuckle 13
  const occluded = makeTestHand('Right');
  occluded.world[14] = { ...occluded.world[13] };
  occluded.world[15] = { ...occluded.world[13] };
  occluded.world[16] = { ...occluded.world[13] };
  const f2 = computeHandKinematics(occluded.norm, occluded.world, 'Right', 1033, 1280, 720, f1, 50, true, predictor);

  assert.equal(f2.predictedFingers[3], true, 'collapsed ring finger should be flagged as predicted');
  const reconstructedProxLen = v3.dist(f2.worldPoints[13], f2.worldPoints[14]);
  assert.ok(
    reconstructedProxLen > 0.025,
    `predicted proximal bone length must remain anatomical (>2.5cm), got ${reconstructedProxLen}`,
  );
});

test('solveTwoBoneIK accurately satisfies segment lengths and reaches target', () => {
  const root = { x: 0, y: 0, z: 0 };
  const target = { x: 0.25, y: 0.35, z: -0.1 };
  const l1 = 0.28;
  const l2 = 0.26;
  const pole = { x: 0.1, y: 0.15, z: -0.5 };

  const ik = solveTwoBoneIK(root, target, l1, l2, pole);
  assert.equal(ik.reachable, true);
  assert.ok(Math.abs(v3.dist(root, ik.midJoint) - l1) < 1e-4, 'upper segment length mismatch');
  assert.ok(Math.abs(v3.dist(ik.midJoint, ik.endJoint) - l2) < 1e-4, 'lower segment length mismatch');
  assert.ok(v3.dist(ik.endJoint, target) < 1e-4, 'end joint must reach target');
});

test('OneEuroFilter3D dampens high-frequency jitter while tracking large displacement', () => {
  const filter = new OneEuroFilter3D();
  let last = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < 12; i++) {
    const jitter = (i % 2 === 0 ? 1 : -1) * 0.01;
    last = filter.filter({ x: jitter, y: 0, z: -0.5 }, i * 16);
  }
  assert.ok(Math.abs(last.x) < 0.004, `jitter should be attenuated, got ${last.x}`);

  const moved = filter.filter({ x: 0.4, y: 0, z: -0.5 }, 220);
  assert.ok(moved.x > 0.15, `rapid motion should pass filter without heavy lag, got ${moved.x}`);
});

test('SnapDetector transitions IDLE -> COCKED -> SNAPPED for Middle finger AND Index finger on BOTH hands', () => {
  // 1. Right-hand Middle finger snap
  const rightDetector = new SnapDetector(2000);
  const openR = makeTestHand('Right');
  const f1 = computeHandKinematics(openR.norm, openR.world, 'Right', 1000, 1280, 720);
  assert.equal(rightDetector.update(f1).phase, 'IDLE');

  const cockedMid = makeTestHand('Right', {
    thumbTip: { x: 0.025, y: -0.145, z: 0.04 },
    middleTip: { x: 0.022, y: -0.152, z: 0.04 },
    ringCurl: 1.0,
    pinkyCurl: 1.1,
  });
  const f2 = computeHandKinematics(cockedMid.norm, cockedMid.world, 'Right', 1080, 1280, 720, f1);
  assert.equal(rightDetector.update(f2).phase, 'COCKED');

  const snappedMid = makeTestHand('Right', {
    thumbTip: { x: 0.082, y: -0.115, z: 0.01 },
    middleTip: { x: 0.01, y: -0.075, z: 0.045 },
    ringCurl: 1.0,
    pinkyCurl: 1.1,
  });
  const f3 = computeHandKinematics(snappedMid.norm, snappedMid.world, 'Right', 1160, 1280, 720, f2);
  const resMid = rightDetector.update(f3);
  assert.equal(resMid.triggered, true);
  assert.equal(resMid.snappedFinger, 'middle');

  // Cooldown check
  const f4 = computeHandKinematics(snappedMid.norm, snappedMid.world, 'Right', 1300, 1280, 720, f3);
  assert.equal(rightDetector.update(f4).triggered, false);

  // 2. Left-hand Index (first finger) snap!
  const leftDetector = new SnapDetector(2000);
  const openL = makeTestHand('Left');
  const l1 = computeHandKinematics(openL.norm, openL.world, 'Left', 2000, 1280, 720);
  assert.equal(leftDetector.update(l1).phase, 'IDLE');

  const cockedIdx = makeTestHand('Left', {
    thumbTip: { x: -0.038, y: -0.145, z: 0.035 },
    indexTip: { x: -0.036, y: -0.15, z: 0.035 },
    middleCurl: 0.9,
    ringCurl: 1.0,
    pinkyCurl: 1.1,
  });
  const l2 = computeHandKinematics(cockedIdx.norm, cockedIdx.world, 'Left', 2080, 1280, 720, l1);
  assert.equal(leftDetector.update(l2).phase, 'COCKED');

  const snappedIdx = makeTestHand('Left', {
    thumbTip: { x: -0.082, y: -0.105, z: 0.01 },
    indexTip: { x: -0.03, y: -0.072, z: 0.04 },
    middleCurl: 0.9,
    ringCurl: 1.0,
    pinkyCurl: 1.1,
  });
  const l3 = computeHandKinematics(snappedIdx.norm, snappedIdx.world, 'Left', 2160, 1280, 720, l2);
  const resIdx = leftDetector.update(l3);
  assert.equal(resIdx.triggered, true, 'Left-hand first-finger (index) snap must trigger');
  assert.equal(resIdx.snappedFinger, 'index');
});
