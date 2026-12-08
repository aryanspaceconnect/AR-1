import test from 'node:test';
import assert from 'node:assert/strict';
import { ImuSensorFusion } from './deviceSensorEngine.ts';

test('1. ImuSensorFusion handles 359->1 deg yaw wrap-around without spike and bounds glass parallax', () => {
  const imu = new ImuSensorFusion();
  imu.ingestOrientation(359, 10, 0, 1000);
  const snap = imu.ingestOrientation(1, 10, 0, 1050);

  assert.equal(snap.available, true);
  assert.ok(Math.abs(snap.parallaxX) < 0.05, `Wrap-around must not spike parallax, got ${snap.parallaxX}`);
  assert.ok(snap.yawRateDps > 0 && snap.yawRateDps < 60);
});

test('2. ImuSensorFusion separates static gravity from linear walking acceleration', () => {
  const imu = new ImuSensorFusion();
  for (let i = 0; i < 15; i++) {
    imu.ingestMotion({ ax: 0, ay: 0, az: 9.81 });
  }
  const steadySnap = imu.getSnapshot();
  assert.equal(steadySnap.isSteady, true);
  assert.equal(steadySnap.isWalking, false);

  for (let i = 0; i < 10; i++) {
    imu.ingestMotion({ ax: i % 2 === 0 ? 3.4 : -3.4, ay: 1.8, az: 9.81 });
  }
  const movingSnap = imu.getSnapshot();
  assert.equal(movingSnap.isWalking, true);
  assert.equal(movingSnap.isSteady, false);
});
