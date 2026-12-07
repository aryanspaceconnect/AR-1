import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeFramePhotometry,
  DarkSceneMonitor,
  splitOpticalZoom,
} from './opticalVisionEngine.ts';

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

test('1. Rec.709 Photometry accurately separates pitch-dark room from bright daylight', () => {
  const darkBuf = makeSolidRgba(32, 18, 12, 14, 18);
  const brightBuf = makeSolidRgba(32, 18, 210, 215, 220);

  const dark = computeFramePhotometry(darkBuf, 32, 18);
  const bright = computeFramePhotometry(brightBuf, 32, 18);

  assert.ok(dark.meanLuma < 0.08, `Expected dark meanLuma < 0.08, got ${dark.meanLuma}`);
  assert.equal(dark.darkPixelRatio, 1);
  assert.ok(dark.estimatedLux < 10);

  assert.ok(bright.meanLuma > 0.8, `Expected bright meanLuma > 0.8, got ${bright.meanLuma}`);
  assert.equal(bright.darkPixelRatio, 0);
  assert.ok(bright.estimatedLux > 650);
});

test('2. Edge contrast distinguishes high-structure scene from flat dark wall', () => {
  const flat = makeSolidRgba(32, 18, 30, 30, 30);
  const striped = new Uint8ClampedArray(32 * 18 * 4);
  for (let y = 0; y < 18; y++) {
    for (let x = 0; x < 32; x++) {
      const val = (x + y) % 2 === 0 ? 18 : 195;
      const off = (y * 32 + x) * 4;
      striped[off] = val;
      striped[off + 1] = val;
      striped[off + 2] = val;
      striped[off + 3] = 255;
    }
  }

  const pFlat = computeFramePhotometry(flat, 32, 18);
  const pStriped = computeFramePhotometry(striped, 32, 18);

  assert.equal(pFlat.edgeContrast, 0);
  assert.ok(pStriped.edgeContrast > 0.7, `Expected high edge contrast, got ${pStriped.edgeContrast}`);
});

test('3. DarkSceneMonitor hysteresis prevents flicker oscillation on brief shadow dips', () => {
  const monitor = new DarkSceneMonitor(6000);
  const dim = { meanLuma: 0.16, darkPixelRatio: 0.65, highlightRatio: 0, edgeContrast: 0.1, estimatedLux: 20 };
  const mid = { meanLuma: 0.25, darkPixelRatio: 0.45, highlightRatio: 0, edgeContrast: 0.2, estimatedLux: 60 };
  const bright = { meanLuma: 0.55, darkPixelRatio: 0.1, highlightRatio: 0, edgeContrast: 0.3, estimatedLux: 320 };

  // Single brief shadow dip must NOT immediately flip into dark state
  const r1 = monitor.evaluate(dim, 1000);
  assert.equal(r1.suggestedLocalState, 'unchanged');
  assert.equal(monitor.getIsDark(), false);

  // Returns to mid-band -> resets streak
  const r2 = monitor.evaluate(mid, 2000);
  assert.equal(r2.suggestedLocalState, 'unchanged');

  // Two consecutive dark samples -> cleanly transitions into dark + requests server Decisions API check
  monitor.evaluate(dim, 3000);
  const r4 = monitor.evaluate(dim, 4000);
  assert.equal(r4.suggestedLocalState, 'dark');
  assert.equal(r4.shouldEvaluateServer, true);
  assert.equal(monitor.getIsDark(), true);

  // Mid-band stays locked dark (hysteresis deadband)
  const r5 = monitor.evaluate(mid, 5000);
  assert.equal(r5.suggestedLocalState, 'unchanged');
  assert.equal(monitor.getIsDark(), true);

  // Two consecutive bright samples cleanly return to bright
  monitor.evaluate(bright, 11000);
  const r7 = monitor.evaluate(bright, 12000);
  assert.equal(r7.suggestedLocalState, 'bright');
  assert.equal(r7.shouldEvaluateServer, true);
  assert.equal(monitor.getIsDark(), false);
});

test('4. Hybrid hardware + WebGL2 optical zoom split prioritizes hardware resolution smoothly', () => {
  // Phone camera with 1x..3x hardware zoom requesting 4.5x total
  const hybrid = splitOpticalZoom(4.5, { supportsZoom: true, zoomMin: 1, zoomMax: 3 });
  assert.equal(hybrid.hardwareZoom, 3);
  assert.ok(Math.abs(hybrid.shaderZoom - 1.5) < 0.001);
  assert.ok(Math.abs(hybrid.hardwareZoom * hybrid.shaderZoom - 4.5) < 0.001);

  // Desktop webcam with no hardware zoom requesting 2.4x -> 100% shader zoom
  const softwareOnly = splitOpticalZoom(2.4, { supportsZoom: false, zoomMin: 1, zoomMax: 1 });
  assert.equal(softwareOnly.hardwareZoom, 1);
  assert.ok(Math.abs(softwareOnly.shaderZoom - 2.4) < 0.001);
});
