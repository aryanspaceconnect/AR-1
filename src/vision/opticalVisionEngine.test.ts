import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeFramePhotometry,
  DEPTH_SCALE_STOPS,
  splitOpticalZoom,
} from './opticalVisionEngine.ts';
import {
  createTrackedObjectFromLocate,
  doesDetectionMatchQuery,
  normalizeTargetQuery,
  updateUniversalTrackedObject,
} from './universalTracker.ts';
import { computeIrisGazeFromLandmarks } from './eyeGazeTracker.ts';

function makeSolidRgba(w: number, h: number, r: number, g: number, b: number): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    buf[i * 4] = r;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = b;
    buf[i * 4 + 3] = 255;
  }
  return buf;
}

test('1. Rec.709 Photometry accurately separates dark vs daylight scenes', () => {
  const dark = computeFramePhotometry(makeSolidRgba(32, 18, 12, 14, 18), 32, 18);
  const bright = computeFramePhotometry(makeSolidRgba(32, 18, 210, 215, 220), 32, 18);
  assert.ok(dark.meanLuma < 0.08);
  assert.ok(bright.meanLuma > 0.8);
});

test('2. Hybrid hardware + shader zoom split prioritizes hardware resolution', () => {
  const hybrid = splitOpticalZoom(4.5, { supportsZoom: true, zoomMin: 1, zoomMax: 3 });
  assert.equal(hybrid.hardwareZoom, 3);
  assert.ok(Math.abs(hybrid.shaderZoom - 1.5) < 0.001);
});

test('3. Neural depth right-hand gradient scale has exact 4 distance stops (0.5m..5m+)', () => {
  assert.equal(DEPTH_SCALE_STOPS.length, 4);
  assert.equal(DEPTH_SCALE_STOPS[0].label, '0.5m');
  assert.equal(DEPTH_SCALE_STOPS[3].label, '5m+');
});

test('4. Universal Object Tracker matches arbitrary queries (cup, laptop, person) & coasts across occlusion', () => {
  assert.equal(normalizeTargetQuery('that coffee mug over there'), 'coffee mug');
  assert.equal(doesDetectionMatchQuery('cup', 'my coffee mug'), true);
  assert.equal(doesDetectionMatchQuery('laptop', 'the macbook'), true);
  assert.equal(doesDetectionMatchQuery('person', 'cup'), false);

  const det1 = [
    { id: 'cup_0', label: 'cup', score: 0.92, box: { x: 0.2, y: 0.5, w: 0.1, h: 0.14, cx: 0.25, cy: 0.57 } },
    { id: 'person_0', label: 'person', score: 0.96, box: { x: 0.4, y: 0.2, w: 0.2, h: 0.5, cx: 0.5, cy: 0.45 } },
  ];
  const t1 = updateUniversalTrackedObject(det1, null, 'that coffee cup', 1000);
  assert.ok(t1);
  assert.equal(t1.label, 'cup');
  assert.equal(t1.status, 'locked');

  const t2 = updateUniversalTrackedObject([], t1, 'that coffee cup', 1300);
  assert.ok(t2);
  assert.equal(t2.status, 'coasting');

  const located = createTrackedObjectFromLocate({
    queryLabel: 'desk lamp',
    label: 'Lamp',
    x: 0.62,
    y: 0.28,
    w: 0.14,
    h: 0.24,
    distanceMeters: 1.8,
    nowMs: 1500,
  });
  assert.equal(located.source, 'gemini_locate');
  assert.equal(located.label, 'Lamp');
  assert.equal(located.distanceMeters, 1.8);
});

test('5. Front-camera MediaPipe FaceLandmarker iris + head-pose gaze stays centered for neutral gaze', () => {
  const lm = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  lm[33] = { x: 0.35, y: 0.45, z: 0 };
  lm[133] = { x: 0.45, y: 0.45, z: 0 };
  lm[159] = { x: 0.4, y: 0.43, z: 0 };
  lm[145] = { x: 0.4, y: 0.47, z: 0 };
  lm[468] = { x: 0.4, y: 0.45, z: 0 };

  lm[362] = { x: 0.55, y: 0.45, z: 0 };
  lm[263] = { x: 0.65, y: 0.45, z: 0 };
  lm[386] = { x: 0.6, y: 0.43, z: 0 };
  lm[374] = { x: 0.6, y: 0.47, z: 0 };
  lm[473] = { x: 0.6, y: 0.45, z: 0 };

  lm[1] = { x: 0.5, y: 0.52, z: 0 };
  lm[234] = { x: 0.28, y: 0.5, z: 0 };
  lm[454] = { x: 0.72, y: 0.5, z: 0 };
  lm[10] = { x: 0.5, y: 0.25, z: 0 };
  lm[152] = { x: 0.5, y: 0.79, z: 0 };

  const gaze = computeIrisGazeFromLandmarks(lm, true);
  assert.ok(gaze);
  assert.ok(Math.abs(gaze.x - 0.5) < 0.05);
  assert.ok(Math.abs(gaze.y - 0.5) < 0.05);
});
