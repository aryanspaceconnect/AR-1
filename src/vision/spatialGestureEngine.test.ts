import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeHandKinematics,
  type Handedness,
  type HandKinematicsFrame,
  type Vec3,
} from './handKinematics.ts';
import {
  computeExactPinchPoint,
  SpatialGestureEngine,
  type SpatialGestureEvent,
} from './spatialGestureEngine.ts';

function makeSyntheticHandFrame(opts: {
  handedness?: Handedness;
  thumbX?: number;
  thumbY?: number;
  indexX?: number;
  indexY?: number;
  centerX?: number;
  centerY?: number;
  depthCm?: number;
  pinchAperture?: number;
  fingerCurl?: number;
  isFist?: boolean;
  timestampMs: number;
}): HandKinematicsFrame {
  const handedness = opts.handedness ?? 'Right';
  const cx = opts.centerX ?? 0.5;
  const cy = opts.centerY ?? 0.54;
  const depthCm = opts.depthCm ?? 50;
  const pinchAperture = opts.pinchAperture ?? 0.95;
  const curl = opts.fingerCurl ?? 0.15;

  const normPoints: Vec3[] = Array.from({ length: 21 }, () => ({ x: cx, y: cy, z: 0 }));
  normPoints[4] = { x: opts.thumbX ?? cx - 0.015, y: opts.thumbY ?? cy - 0.02, z: 0 };
  normPoints[8] = { x: opts.indexX ?? cx + 0.015, y: opts.indexY ?? cy - 0.02, z: 0 };

  const worldZ = -depthCm / 100;
  const worldPoints: Vec3[] = normPoints.map((p) => ({
    x: (p.x - 0.5) * 0.65,
    y: (0.5 - p.y) * 0.65,
    z: worldZ,
  }));

  const fingerObj = {
    mcpFlex: curl,
    mcpAbduct: 0,
    pipFlex: curl,
    dipFlex: curl,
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
      zAxis: { x: 0, y: 0, z: -1 },
      matrix3: [1, 0, 0, 0, 1, 0, 0, 0, -1],
      determinant: 1,
    },
    forearmBasis: {
      xAxis: { x: 1, y: 0, z: 0 },
      yAxis: { x: 0, y: 1, z: 0 },
      zAxis: { x: 0, y: 0, z: -1 },
      matrix3: [1, 0, 0, 0, 1, 0, 0, 0, -1],
      determinant: 1,
    },
    wristPos: worldPoints[0],
    palmCenter: { x: 0, y: 0, z: worldZ },
    dorsalCenter: { x: 0, y: 0, z: worldZ },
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
    fingers: [fingerObj, fingerObj, fingerObj, fingerObj, fingerObj],
    fingerCurlAverage: curl,
    dorsalFacingCamera: -0.8,
    handSpeedCms: 4,
    palmVelocity: { x: 0, y: 0, z: 0 },
    isPinching: pinchAperture < 0.38,
    isOpenPalm: curl < 0.28 && pinchAperture > 0.65,
    isFist: opts.isFist ?? curl > 0.72,
  };
}

test('1. Exact pinch coordinates land precisely at midpoint where thumb tip & index tip meet', () => {
  const frame = makeSyntheticHandFrame({
    thumbX: 0.32,
    thumbY: 0.44,
    indexX: 0.36,
    indexY: 0.40,
    timestampMs: 100,
  });
  const pt = computeExactPinchPoint(frame);
  assert.ok(Math.abs(pt.x - 0.34) < 1e-6);
  assert.ok(Math.abs(pt.y - 0.42) < 1e-6);
  assert.equal(pt.thumbX, 0.32);
  assert.equal(pt.indexY, 0.4);
});

test('2. Open hover emits zero false events and tracks exact finger midpoint cleanly', () => {
  const engine = new SpatialGestureEngine();
  const allEvents: SpatialGestureEvent[] = [];
  let lastX = 0;
  let lastY = 0;

  for (let i = 0; i < 40; i++) {
    const t = i * 16.67;
    const out = engine.update(
      [makeSyntheticHandFrame({ thumbX: 0.62, thumbY: 0.38, indexX: 0.64, indexY: 0.36, pinchAperture: 0.92, timestampMs: t })],
      t,
    );
    allEvents.push(...out.events);
    lastX = out.cursor.x;
    lastY = out.cursor.y;
  }

  assert.equal(allEvents.length, 0);
  assert.ok(Math.abs(lastX - 0.63) < 0.004);
  assert.ok(Math.abs(lastY - 0.37) < 0.004);
});

test('3. Pinch-drag start -> 1:1 move -> release snaps cleanly without firing pinch_click', () => {
  const engine = new SpatialGestureEngine();
  const events: SpatialGestureEvent[] = [];
  let t = 0;

  // Hover at (0.30, 0.40)
  for (let i = 0; i < 6; i++) {
    t += 20;
    engine.update([makeSyntheticHandFrame({ thumbX: 0.3, thumbY: 0.4, indexX: 0.3, indexY: 0.4, pinchAperture: 0.9, timestampMs: t })], t);
  }
  // Pinch hold
  for (let i = 0; i < 4; i++) {
    t += 20;
    events.push(
      ...engine.update([makeSyntheticHandFrame({ thumbX: 0.3, thumbY: 0.4, indexX: 0.3, indexY: 0.4, pinchAperture: 0.22, timestampMs: t })], t).events,
    );
  }
  // Drag right to (0.68, 0.42)
  for (let i = 1; i <= 12; i++) {
    t += 20;
    const x = 0.3 + (i / 12) * 0.38;
    const y = 0.4 + (i / 12) * 0.02;
    events.push(
      ...engine.update([makeSyntheticHandFrame({ thumbX: x, thumbY: y, indexX: x, indexY: y, pinchAperture: 0.22, timestampMs: t })], t).events,
    );
  }
  // Release
  for (let i = 0; i < 4; i++) {
    t += 20;
    events.push(
      ...engine.update([makeSyntheticHandFrame({ thumbX: 0.68, thumbY: 0.42, indexX: 0.68, indexY: 0.42, pinchAperture: 0.88, timestampMs: t })], t).events,
    );
  }

  assert.equal(events.filter((e) => e.type === 'pinch_drag_start').length, 1);
  assert.ok(events.filter((e) => e.type === 'pinch_drag_move').length >= 6);
  assert.equal(events.filter((e) => e.type === 'pinch_drag_end').length, 1);
  assert.equal(events.filter((e) => e.type === 'pinch_click').length, 0);
});

test('4. Stationary pinch tap fires pinch_click; rapid double-pinch fires double_pinch', () => {
  const engine = new SpatialGestureEngine();
  const events: SpatialGestureEvent[] = [];
  let t = 0;

  for (let i = 0; i < 6; i++) {
    t += 20;
    engine.update([makeSyntheticHandFrame({ thumbX: 0.5, thumbY: 0.5, indexX: 0.5, indexY: 0.5, pinchAperture: 0.9, timestampMs: t })], t);
  }
  for (const ap of [0.22, 0.2, 0.2, 0.2, 0.85, 0.92]) {
    t += 20;
    events.push(
      ...engine.update([makeSyntheticHandFrame({ thumbX: 0.5, thumbY: 0.5, indexX: 0.5, indexY: 0.5, pinchAperture: ap, timestampMs: t })], t).events,
    );
  }
  assert.equal(events.filter((e) => e.type === 'pinch_click').length, 1);

  for (const ap of [0.22, 0.2, 0.2, 0.2, 0.85, 0.92]) {
    t += 20;
    events.push(
      ...engine.update([makeSyntheticHandFrame({ thumbX: 0.5, thumbY: 0.5, indexX: 0.5, indexY: 0.5, pinchAperture: ap, timestampMs: t })], t).events,
    );
  }
  assert.equal(events.filter((e) => e.type === 'double_pinch').length, 1);
});

test('5. Tight fist clench never fires pinch events', () => {
  const engine = new SpatialGestureEngine();
  const events: SpatialGestureEvent[] = [];
  let t = 0;

  for (let i = 0; i < 20; i++) {
    t += 20;
    const fist = i >= 5 && i <= 14;
    events.push(
      ...engine.update([makeSyntheticHandFrame({ pinchAperture: fist ? 0.2 : 0.9, fingerCurl: fist ? 0.9 : 0.15, isFist: fist, timestampMs: t })], t).events,
    );
  }
  assert.equal(events.length, 0);
});

test('6. Two-hand pinch-spread zoom scales smoothly and emits zero accidental clicks', () => {
  const engine = new SpatialGestureEngine();
  const events: SpatialGestureEvent[] = [];
  let t = 0;

  for (let i = 0; i < 5; i++) {
    t += 20;
    engine.update(
      [
        makeSyntheticHandFrame({ handedness: 'Left', thumbX: 0.4, indexX: 0.4, pinchAperture: 0.2, timestampMs: t }),
        makeSyntheticHandFrame({ handedness: 'Right', thumbX: 0.6, indexX: 0.6, pinchAperture: 0.2, timestampMs: t }),
      ],
      t,
    );
  }

  let maxScale = 1.0;
  for (let i = 1; i <= 12; i++) {
    t += 20;
    const d = (i / 12) * 0.16;
    const out = engine.update(
      [
        makeSyntheticHandFrame({ handedness: 'Left', thumbX: 0.4 - d, indexX: 0.4 - d, pinchAperture: 0.2, timestampMs: t }),
        makeSyntheticHandFrame({ handedness: 'Right', thumbX: 0.6 + d, indexX: 0.6 + d, pinchAperture: 0.2, timestampMs: t }),
      ],
      t,
    );
    events.push(...out.events);
    if (out.cursor.twoHandSpan) maxScale = Math.max(maxScale, out.cursor.twoHandSpan.scale);
  }

  assert.ok(maxScale > 1.5, `Expected scale > 1.5, got ${maxScale}`);
  assert.equal(events.filter((e) => e.type === 'pinch_click').length, 0);
});

test('7. Full computeHandKinematics pipeline produces valid exact pinch cursor', () => {
  const engine = new SpatialGestureEngine();
  const norm: Vec3[] = Array.from({ length: 21 }, (_, idx) => ({
    x: 0.5 + ((idx % 5) - 2) * 0.02,
    y: 0.55 - Math.floor(idx / 5) * 0.04,
    z: 0,
  }));
  const world: Vec3[] = norm.map((p) => ({ x: (p.x - 0.5) * 0.5, y: (0.5 - p.y) * 0.5, z: 0 }));
  const frame = computeHandKinematics(norm, world, 'Right', 1000, 1280, 720, null, 50, true);
  const out = engine.update([frame], 1000);
  assert.equal(out.cursor.visible, true);
  assert.ok(Number.isFinite(out.cursor.x) && Number.isFinite(out.cursor.y));
});
