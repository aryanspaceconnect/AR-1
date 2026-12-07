import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeHandKinematics,
  type Handedness,
  type HandKinematicsFrame,
  type Vec3,
} from './handKinematics.ts';
import {
  SpatialGestureEngine,
  computeErgonomicRayPoint,
  type SpatialGestureEvent,
} from './spatialGestureEngine.ts';

function makeSyntheticHandFrame(opts: {
  handedness?: Handedness;
  centerX?: number;
  centerY?: number;
  depthCm?: number;
  pinchAperture?: number;
  fingerCurl?: number;
  dorsalFacing?: number;
  handSpeedCms?: number;
  isFist?: boolean;
  isOpenPalm?: boolean;
  indexPipDriftY?: number;
  timestampMs: number;
}): HandKinematicsFrame {
  const handedness = opts.handedness ?? 'Right';
  const cx = opts.centerX ?? 0.5;
  const cy = opts.centerY ?? 0.54;
  const depthCm = opts.depthCm ?? 54;
  const pinchAperture = opts.pinchAperture ?? 0.95;
  const curl = opts.fingerCurl ?? 0.15;
  const dorsalFacing = opts.dorsalFacing ?? -0.8;
  const handSpeedCms = opts.handSpeedCms ?? 4;
  const pipDriftY = opts.indexPipDriftY ?? 0;

  const normPoints: Vec3[] = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));
  normPoints[0] = { x: cx, y: cy + 0.12, z: 0 };
  normPoints[1] = { x: cx - 0.04, y: cy + 0.09, z: 0 };
  normPoints[2] = { x: cx - 0.06, y: cy + 0.05, z: 0 };
  normPoints[3] = { x: cx - 0.07, y: cy + 0.01, z: 0 };
  normPoints[4] = { x: cx - 0.05, y: cy - 0.03, z: 0 };
  normPoints[5] = { x: cx - 0.03, y: cy, z: 0 };
  normPoints[6] = { x: cx - 0.03, y: cy - 0.05 + pipDriftY, z: 0 };
  normPoints[7] = { x: cx - 0.03, y: cy - 0.09 + pipDriftY * 1.4, z: 0 };
  normPoints[8] = { x: cx - 0.03, y: cy - 0.12 + pipDriftY * 1.8, z: 0 };
  normPoints[9] = { x: cx, y: cy - 0.005, z: 0 };
  normPoints[10] = { x: cx, y: cy - 0.06, z: 0 };
  normPoints[11] = { x: cx, y: cy - 0.10, z: 0 };
  normPoints[12] = { x: cx, y: cy - 0.14, z: 0 };
  normPoints[13] = { x: cx + 0.03, y: cy, z: 0 };
  normPoints[14] = { x: cx + 0.03, y: cy - 0.05, z: 0 };
  normPoints[15] = { x: cx + 0.03, y: cy - 0.09, z: 0 };
  normPoints[16] = { x: cx + 0.03, y: cy - 0.12, z: 0 };
  normPoints[17] = { x: cx + 0.055, y: cy + 0.015, z: 0 };
  normPoints[18] = { x: cx + 0.055, y: cy - 0.03, z: 0 };
  normPoints[19] = { x: cx + 0.055, y: cy - 0.06, z: 0 };
  normPoints[20] = { x: cx + 0.055, y: cy - 0.085, z: 0 };

  const worldZ = -depthCm / 100;
  const worldX = (cx - 0.5) * 0.7;
  const worldY = (0.5 - cy) * 0.5;
  const worldPoints: Vec3[] = normPoints.map((p) => ({
    x: worldX + (p.x - cx) * 0.65,
    y: worldY + (cy - p.y) * 0.65,
    z: worldZ,
  }));

  const fingerObj = {
    mcpFlex: curl * 1.1,
    mcpAbduct: 0,
    pipFlex: curl * 1.3,
    dipFlex: curl * 0.9,
    curl,
  };

  return {
    handedness,
    timestampMs: opts.timestampMs,
    worldPoints,
    normPoints,
    denseManifold: {
      wristRadial: worldPoints[0],
      wristUlnar: worldPoints[0],
      metacarpalMids: [worldPoints[5], worldPoints[9], worldPoints[13], worldPoints[17]],
      phalanxMidpoints: [],
      thenarCenter: worldPoints[2],
      hypothenarCenter: worldPoints[17],
    },
    predictedFingers: [false, false, false, false, false],
    basis: {
      xAxis: { x: 1, y: 0, z: 0 },
      yAxis: { x: 0, y: 1, z: 0 },
      zAxis: { x: 0, y: 0, z: dorsalFacing },
      matrix3: [1, 0, 0, 0, 1, 0, 0, 0, dorsalFacing],
      determinant: 1,
    },
    forearmBasis: {
      xAxis: { x: 1, y: 0, z: 0 },
      yAxis: { x: 0, y: 1, z: 0 },
      zAxis: { x: 0, y: 0, z: dorsalFacing },
      matrix3: [1, 0, 0, 0, 1, 0, 0, 0, dorsalFacing],
      determinant: 1,
    },
    wristPos: worldPoints[0],
    palmCenter: { x: worldX, y: worldY, z: worldZ },
    dorsalCenter: { x: worldX, y: worldY, z: worldZ },
    depthCm,
    palmLengthCm: 9.5,
    palmWidthCm: 8.2,
    handAspectRatio: 1.15,
    worldScale: 1,
    fingertipDistanceMatrix: Array.from({ length: 5 }, () => [0, 0, 0, 0, 0]),
    pinchApertureNorm: pinchAperture,
    snapApertureNorm: 0.95,
    indexToWristNorm: 1.7,
    middleToWristNorm: 1.8,
    pinchPoint: worldPoints[8],
    indexAimNorm: normPoints[8],
    fingers: [
      { ...fingerObj, curl: pinchAperture < 0.45 ? 0.55 : 0.2 },
      { ...fingerObj, curl: pinchAperture < 0.45 ? 0.6 : curl },
      fingerObj,
      fingerObj,
      fingerObj,
    ],
    fingerCurlAverage: curl,
    dorsalFacingCamera: dorsalFacing,
    handSpeedCms,
    palmVelocity: { x: handSpeedCms / 100, y: 0, z: 0 },
    isPinching: pinchAperture < 0.39,
    isOpenPalm: opts.isOpenPalm ?? (curl < 0.28 && pinchAperture > 0.65),
    isFist: opts.isFist ?? curl > 0.68,
  };
}

test('1. Noisy 60fps micro-tremor open-hand hover for 1.5s stays steady with ZERO false gestures', () => {
  const engine = new SpatialGestureEngine();
  const samplesX: number[] = [];
  const samplesY: number[] = [];
  const allEvents: SpatialGestureEvent[] = [];

  for (let i = 0; i < 90; i++) {
    const t = i * 16.67;
    const jitterX = Math.sin(i * 1.9) * 0.0042;
    const jitterY = Math.cos(i * 2.3) * 0.0042;
    const frame = makeSyntheticHandFrame({
      centerX: 0.5 + jitterX,
      centerY: 0.54 + jitterY,
      pinchAperture: 0.9,
      dorsalFacing: -0.82,
      isOpenPalm: true,
      timestampMs: t,
    });
    const out = engine.update([frame], t);
    allEvents.push(...out.events);
    if (i >= 10) {
      samplesX.push(out.cursor.x);
      samplesY.push(out.cursor.y);
    }
  }

  const meanX = samplesX.reduce((a, b) => a + b, 0) / samplesX.length;
  const meanY = samplesY.reduce((a, b) => a + b, 0) / samplesY.length;
  const rms = Math.sqrt(
    samplesX.reduce((acc, x, idx) => acc + (x - meanX) ** 2 + (samplesY[idx] - meanY) ** 2, 0) /
      samplesX.length,
  );

  assert.equal(allEvents.length, 0, `No gesture events should fire during stationary hover, got ${JSON.stringify(allEvents)}`);
  assert.ok(rms < 0.0032, `Expected low hover RMS jitter (<0.0032), got ${rms.toFixed(5)}`);
});

test('2. Anti-Pinch-Drift: closing thumb+index lands click within 0.0065 of hover aim', () => {
  const engine = new SpatialGestureEngine();
  let t = 0;
  let aimX = 0;
  let aimY = 0;

  for (let i = 0; i < 20; i++) {
    t += 16.67;
    const out = engine.update(
      [makeSyntheticHandFrame({ centerX: 0.52, centerY: 0.56, pinchAperture: 0.92, timestampMs: t })],
      t,
    );
    aimX = out.cursor.x;
    aimY = out.cursor.y;
  }

  const clickEvents: SpatialGestureEvent[] = [];
  const apertures = [0.72, 0.58, 0.48, 0.39, 0.32, 0.28, 0.26, 0.29, 0.38, 0.54, 0.8];
  for (let i = 0; i < apertures.length; i++) {
    t += 20;
    const closure = Math.max(0, 1 - apertures[i]);
    const out = engine.update(
      [
        makeSyntheticHandFrame({
          centerX: 0.52 + closure * 0.006,
          centerY: 0.56 + closure * 0.008,
          pinchAperture: apertures[i],
          indexPipDriftY: closure * 0.035,
          timestampMs: t,
        }),
      ],
      t,
    );
    clickEvents.push(...out.events.filter((e) => e.type === 'pinch_click'));
  }

  assert.equal(clickEvents.length, 1, `Expected exactly 1 pinch_click, got ${clickEvents.length}`);
  const drift = Math.hypot(clickEvents[0].x - aimX, clickEvents[0].y - aimY);
  assert.ok(drift < 0.0065, `Expected pinch click drift < 0.0065, got ${drift.toFixed(5)}`);
});

test('3. Entry warmup gate + single-frame pinch glitch rejection', () => {
  const engine = new SpatialGestureEngine();
  const events: SpatialGestureEvent[] = [];
  let t = 0;

  // First 100ms of hand entry has collapsed landmarks (aperture 0.18) -> MUST NOT click!
  for (let i = 0; i < 5; i++) {
    t += 20;
    events.push(...engine.update([makeSyntheticHandFrame({ pinchAperture: 0.18, timestampMs: t })], t).events);
  }
  // Normal open hover past warmup + 1-frame spike glitch
  for (let i = 0; i < 15; i++) {
    t += 20;
    const glitch = i === 10;
    events.push(
      ...engine.update([makeSyntheticHandFrame({ pinchAperture: glitch ? 0.12 : 0.92, timestampMs: t })], t).events,
    );
  }

  assert.equal(events.length, 0, `Entry noise + 1-frame glitch must not emit events, got ${JSON.stringify(events)}`);
});

test('4. Fast ballistic swipe fires swipe_right, blocks recoil double-swipe, and NEVER false-clicks', () => {
  const engine = new SpatialGestureEngine();
  const events: SpatialGestureEvent[] = [];
  let t = 0;

  // Warm up on left side
  for (let i = 0; i < 12; i++) {
    t += 16.67;
    engine.update(
      [makeSyntheticHandFrame({ centerX: 0.25, centerY: 0.55, pinchAperture: 0.9, handSpeedCms: 5, timestampMs: t })],
      t,
    );
  }

  // Fast swipe right with brief aperture dip mid-motion
  for (let i = 1; i <= 12; i++) {
    t += 16.67;
    const x = 0.25 + (i / 12) * 0.42;
    const out = engine.update(
      [
        makeSyntheticHandFrame({
          centerX: x,
          centerY: 0.55 + Math.sin(i) * 0.004,
          pinchAperture: i === 5 || i === 6 ? 0.28 : 0.88,
          handSpeedCms: 92,
          fingerCurl: 0.15,
          timestampMs: t,
        }),
      ],
      t,
    );
    events.push(...out.events);
  }

  // Immediate recoil swing back left
  for (let i = 1; i <= 12; i++) {
    t += 16.67;
    const x = 0.67 - (i / 12) * 0.4;
    const out = engine.update(
      [
        makeSyntheticHandFrame({
          centerX: x,
          centerY: 0.55,
          pinchAperture: 0.9,
          handSpeedCms: 88,
          fingerCurl: 0.15,
          timestampMs: t,
        }),
      ],
      t,
    );
    events.push(...out.events);
  }

  const swipes = events.filter((e) => e.type === 'swipe_right' || e.type === 'swipe_left');
  const clicks = events.filter((e) => e.type === 'pinch_click');

  assert.equal(clicks.length, 0, 'Fast swipe must NEVER fire a pinch_click');
  assert.equal(swipes.length, 1, `Expected 1 swipe (recoil suppressed), got ${JSON.stringify(swipes)}`);
  assert.equal(swipes[0].type, 'swipe_right');
});

test('5. Tight fist clench never triggers false pinch click or drag', () => {
  const engine = new SpatialGestureEngine();
  const events: SpatialGestureEvent[] = [];
  let t = 0;

  for (let i = 0; i < 35; i++) {
    t += 20;
    const fist = i >= 12 && i <= 22;
    const out = engine.update(
      [
        makeSyntheticHandFrame({
          pinchAperture: fist ? 0.22 : 0.9,
          fingerCurl: fist ? 0.88 : 0.15,
          isFist: fist,
          timestampMs: t,
        }),
      ],
      t,
    );
    events.push(...out.events);
  }

  assert.equal(events.length, 0, `Tight fist should emit zero pinch events, got ${JSON.stringify(events)}`);
});

test('6. Mid-drag 120ms MediaPipe dropout coasts smoothly with zero teleport spike on re-acquisition', () => {
  const engine = new SpatialGestureEngine();
  const events: SpatialGestureEvent[] = [];
  let t = 0;

  // Warmup hover & engage pinch at x=0.35
  for (let i = 0; i < 10; i++) {
    t += 20;
    engine.update([makeSyntheticHandFrame({ centerX: 0.35, pinchAperture: 0.9, timestampMs: t })], t);
  }
  for (let i = 0; i < 5; i++) {
    t += 20;
    events.push(
      ...engine.update([makeSyntheticHandFrame({ centerX: 0.35, pinchAperture: 0.22, timestampMs: t })], t).events,
    );
  }

  // Drag right to x=0.52
  let lastCursorX = 0.35;
  for (let i = 1; i <= 10; i++) {
    t += 20;
    const out = engine.update(
      [makeSyntheticHandFrame({ centerX: 0.35 + i * 0.017, pinchAperture: 0.22, timestampMs: t })],
      t,
    );
    lastCursorX = out.cursor.x;
    events.push(...out.events);
  }

  // 120ms complete tracking dropout
  for (let i = 0; i < 6; i++) {
    t += 20;
    const out = engine.update([], t);
    lastCursorX = out.cursor.x;
    events.push(...out.events);
    assert.equal(out.cursor.coasting, true);
    assert.equal(out.cursor.isPinched, true);
  }

  // Hand reappears displaced forward at x=0.62 -> verify smooth ramp (no single-frame teleport!)
  let maxReacquireJump = 0;
  for (let i = 1; i <= 8; i++) {
    t += 20;
    const out = engine.update(
      [makeSyntheticHandFrame({ centerX: 0.62 + i * 0.012, pinchAperture: 0.22, timestampMs: t })],
      t,
    );
    maxReacquireJump = Math.max(maxReacquireJump, Math.abs(out.cursor.x - lastCursorX));
    lastCursorX = out.cursor.x;
    events.push(...out.events);
  }

  // Release pinch cleanly
  for (let i = 0; i < 4; i++) {
    t += 20;
    events.push(
      ...engine.update([makeSyntheticHandFrame({ centerX: 0.72, pinchAperture: 0.85, timestampMs: t })], t).events,
    );
  }

  assert.equal(events.filter((e) => e.type === 'pinch_drag_start').length, 1);
  assert.equal(events.filter((e) => e.type === 'pinch_drag_end').length, 1);
  assert.ok(maxReacquireJump < 0.04, `Re-acquisition jump must be damped (<0.04), got ${maxReacquireJump.toFixed(4)}`);
});

test('7. Two-hand pinch-spread zoom scales smoothly and emits zero accidental clicks on release', () => {
  const engine = new SpatialGestureEngine();
  const events: SpatialGestureEvent[] = [];
  let t = 0;

  // Warm up both hands
  for (let i = 0; i < 10; i++) {
    t += 20;
    engine.update(
      [
        makeSyntheticHandFrame({ handedness: 'Left', centerX: 0.4, pinchAperture: 0.85, timestampMs: t }),
        makeSyntheticHandFrame({ handedness: 'Right', centerX: 0.6, pinchAperture: 0.85, timestampMs: t }),
      ],
      t,
    );
  }

  // Pinch both hands at span 0.20
  for (let i = 0; i < 6; i++) {
    t += 20;
    events.push(
      ...engine.update(
        [
          makeSyntheticHandFrame({ handedness: 'Left', centerX: 0.4, pinchAperture: 0.2, timestampMs: t }),
          makeSyntheticHandFrame({ handedness: 'Right', centerX: 0.6, pinchAperture: 0.2, timestampMs: t }),
        ],
        t,
      ).events,
    );
  }

  // Spread hands apart smoothly to span 0.52
  let maxScale = 1.0;
  for (let i = 1; i <= 15; i++) {
    t += 20;
    const delta = (i / 15) * 0.16;
    const out = engine.update(
      [
        makeSyntheticHandFrame({ handedness: 'Left', centerX: 0.4 - delta, pinchAperture: 0.2, timestampMs: t }),
        makeSyntheticHandFrame({ handedness: 'Right', centerX: 0.6 + delta, pinchAperture: 0.2, timestampMs: t }),
      ],
      t,
    );
    events.push(...out.events);
    if (out.cursor.twoHandSpan) {
      maxScale = Math.max(maxScale, out.cursor.twoHandSpan.scale);
    }
  }

  // Release both hands
  for (let i = 0; i < 5; i++) {
    t += 20;
    events.push(
      ...engine.update(
        [
          makeSyntheticHandFrame({ handedness: 'Left', centerX: 0.24, pinchAperture: 0.9, timestampMs: t }),
          makeSyntheticHandFrame({ handedness: 'Right', centerX: 0.76, pinchAperture: 0.9, timestampMs: t }),
        ],
        t,
      ).events,
    );
  }

  assert.equal(events.filter((e) => e.type === 'two_hand_zoom_start').length, 1);
  assert.equal(events.filter((e) => e.type === 'two_hand_zoom_end').length, 1);
  assert.ok(maxScale > 1.55, `Expected zoom scale > 1.55, got ${maxScale.toFixed(3)}`);
  assert.equal(events.filter((e) => e.type === 'pinch_click').length, 0);
});

test('8. Oblique hand foreshortening depth spike is heavily damped', () => {
  const engine = new SpatialGestureEngine();
  let t = 0;

  for (let i = 0; i < 15; i++) {
    t += 16.67;
    engine.update([makeSyntheticHandFrame({ depthCm: 52, dorsalFacing: -0.85, timestampMs: t })], t);
  }

  let maxDepth = 52;
  for (let i = 0; i < 5; i++) {
    t += 16.67;
    const out = engine.update([makeSyntheticHandFrame({ depthCm: 118, dorsalFacing: -0.2, timestampMs: t })], t);
    maxDepth = Math.max(maxDepth, out.cursor.depthCm);
  }

  assert.ok(maxDepth < 68, `Expected oblique depth spike damped below 68cm, got ${maxDepth.toFixed(1)}cm`);
});

test('9. Pinch hysteresis defeats boundary chatter (0.33 <-> 0.43 oscillation)', () => {
  const engine = new SpatialGestureEngine();
  const events: SpatialGestureEvent[] = [];
  let t = 0;

  // Warmup
  for (let i = 0; i < 10; i++) {
    t += 20;
    engine.update([makeSyntheticHandFrame({ pinchAperture: 0.9, timestampMs: t })], t);
  }
  // Engage cleanly
  for (let i = 0; i < 5; i++) {
    t += 20;
    events.push(...engine.update([makeSyntheticHandFrame({ pinchAperture: 0.26, timestampMs: t })], t).events);
  }
  // Oscillate inside hysteresis deadband
  for (let i = 0; i < 20; i++) {
    t += 20;
    const ap = i % 2 === 0 ? 0.33 : 0.43;
    const out = engine.update([makeSyntheticHandFrame({ pinchAperture: ap, timestampMs: t })], t);
    events.push(...out.events);
    assert.equal(out.cursor.isPinched, true, 'Pinch must stay locked inside hysteresis band');
  }

  assert.equal(events.filter((e) => e.type === 'pinch_click').length, 0);
});

test('10. Dynamic Wrist-Flip Palm Glance triggers ONLY after dorsal->palmar flip + hold', () => {
  const engine = new SpatialGestureEngine();
  const events: SpatialGestureEvent[] = [];
  let t = 0;

  // Start with dorsal / neutral orientation (back of hand facing camera)
  for (let i = 0; i < 12; i++) {
    t += 20;
    events.push(
      ...engine.update(
        [makeSyntheticHandFrame({ isOpenPalm: true, dorsalFacing: 0.45, handSpeedCms: 6, timestampMs: t })],
        t,
      ).events,
    );
  }

  // Flip wrist to open palm facing wearer and hold steadily for 420ms
  for (let i = 0; i < 24; i++) {
    t += 20;
    events.push(
      ...engine.update(
        [makeSyntheticHandFrame({ isOpenPalm: true, dorsalFacing: -0.84, handSpeedCms: 5, timestampMs: t })],
        t,
      ).events,
    );
  }

  assert.equal(
    events.filter((e) => e.type === 'palm_glance').length,
    1,
    `Expected exactly 1 palm_glance after wrist flip, got ${JSON.stringify(events)}`,
  );
});

test('11. Primary hand stays strictly locked on dragging Right hand even when Left enters closer', () => {
  const engine = new SpatialGestureEngine();
  let t = 0;

  // Warmup + engage drag with Right hand at depth 60cm
  for (let i = 0; i < 10; i++) {
    t += 20;
    engine.update([makeSyntheticHandFrame({ handedness: 'Right', centerX: 0.4, depthCm: 60, pinchAperture: 0.9, timestampMs: t })], t);
  }
  for (let i = 0; i < 5; i++) {
    t += 20;
    engine.update([makeSyntheticHandFrame({ handedness: 'Right', centerX: 0.4, depthCm: 60, pinchAperture: 0.22, timestampMs: t })], t);
  }
  // Begin dragging right, then Left hand enters much closer at 35cm (unpinched)
  for (let i = 1; i <= 8; i++) {
    t += 20;
    const frames = [
      makeSyntheticHandFrame({ handedness: 'Right', centerX: 0.4 + i * 0.015, depthCm: 60, pinchAperture: 0.22, timestampMs: t }),
    ];
    if (i >= 4) {
      frames.push(
        makeSyntheticHandFrame({ handedness: 'Left', centerX: 0.25, depthCm: 35, pinchAperture: 0.9, timestampMs: t }),
      );
    }
    const out = engine.update(frames, t);
    assert.equal(out.cursor.primaryHand, 'Right', 'Closer unpinched Left hand must NEVER hijack Right drag');
  }
});

test('12. Ergonomic ray projection bounds + full computeHandKinematics pipeline integration', () => {
  const closeHand = makeSyntheticHandFrame({ centerX: 0.05, centerY: 0.95, depthCm: 25, timestampMs: 100 });
  const farHand = makeSyntheticHandFrame({ centerX: 0.95, centerY: 0.05, depthCm: 120, timestampMs: 120 });
  const p1 = computeErgonomicRayPoint(closeHand);
  const p2 = computeErgonomicRayPoint(farHand);
  assert.ok(p1.x >= 0.02 && p1.x <= 0.98 && p1.y >= 0.02 && p1.y <= 0.98);
  assert.ok(p2.x >= 0.02 && p2.x <= 0.98 && p2.y >= 0.02 && p2.y <= 0.98);

  const engine = new SpatialGestureEngine();
  const norm: Vec3[] = Array.from({ length: 21 }, (_, idx) => ({
    x: 0.5 + ((idx % 5) - 2) * 0.02,
    y: 0.55 - Math.floor(idx / 5) * 0.04,
    z: 0,
  }));
  const world: Vec3[] = norm.map((p) => ({
    x: (p.x - 0.5) * 0.5,
    y: (0.5 - p.y) * 0.5,
    z: 0,
  }));
  const frame = computeHandKinematics(norm, world, 'Right', 1000, 1280, 720, null, 50, true);
  const out = engine.update([frame], 1000);
  assert.equal(out.cursor.visible, true);
  assert.ok(Number.isFinite(out.cursor.x) && Number.isFinite(out.cursor.y));
});

test('13. Deliberate double-pinch emits double_pinch while slow or far-apart pinches stay single clicks', () => {
  const engine = new SpatialGestureEngine();
  const events: SpatialGestureEvent[] = [];
  let t = 0;

  // Warm up
  for (let i = 0; i < 10; i++) {
    t += 20;
    engine.update([makeSyntheticHandFrame({ centerX: 0.5, centerY: 0.52, pinchAperture: 0.9, timestampMs: t })], t);
  }

  // First crisp pinch (100ms hold + clean open release)
  for (const ap of [0.24, 0.22, 0.20, 0.20, 0.22, 0.72, 0.88, 0.92]) {
    t += 20;
    events.push(
      ...engine.update([makeSyntheticHandFrame({ centerX: 0.5, centerY: 0.52, pinchAperture: ap, timestampMs: t })], t).events,
    );
  }

  // Brief open gap (~100ms) then second crisp pinch at same position
  for (let i = 0; i < 4; i++) {
    t += 20;
    events.push(
      ...engine.update([makeSyntheticHandFrame({ centerX: 0.505, centerY: 0.52, pinchAperture: 0.92, timestampMs: t })], t).events,
    );
  }
  for (const ap of [0.24, 0.22, 0.20, 0.20, 0.22, 0.75, 0.90, 0.92]) {
    t += 20;
    events.push(
      ...engine.update([makeSyntheticHandFrame({ centerX: 0.505, centerY: 0.52, pinchAperture: ap, timestampMs: t })], t).events,
    );
  }

  const doublePinches = events.filter((e) => e.type === 'double_pinch');
  assert.equal(doublePinches.length, 1, `Expected exactly 1 double_pinch, got ${JSON.stringify(events)}`);

  // Slow distant pinch 900ms later must NOT trigger double_pinch
  for (let i = 0; i < 45; i++) {
    t += 20;
    engine.update([makeSyntheticHandFrame({ centerX: 0.72, centerY: 0.45, pinchAperture: 0.9, timestampMs: t })], t);
  }
  const lateEvents: SpatialGestureEvent[] = [];
  for (const ap of [0.24, 0.22, 0.20, 0.20, 0.22, 0.75, 0.90, 0.92]) {
    t += 20;
    lateEvents.push(
      ...engine.update([makeSyntheticHandFrame({ centerX: 0.72, centerY: 0.45, pinchAperture: ap, timestampMs: t })], t).events,
    );
  }
  assert.equal(lateEvents.filter((e) => e.type === 'double_pinch').length, 0);
  assert.equal(lateEvents.filter((e) => e.type === 'pinch_click').length, 1);
});

