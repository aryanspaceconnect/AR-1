export interface DeviceImuSnapshot {
  available: boolean;
  /** Compass yaw / pitch / roll in degrees */
  alphaDeg: number;
  betaDeg: number;
  gammaDeg: number;
  /** Angular velocity (deg/sec) from gyroscope */
  yawRateDps: number;
  pitchRateDps: number;
  /** Linear motion magnitude in m/s^2 (gravity removed) */
  linearMotionMs2: number;
  /** True when wearer's head is steady enough for crisp optical reading */
  isSteady: boolean;
  /** True when walking/moving rhythmically */
  isWalking: boolean;
  /** Smooth spatial inertia offset [-0.075..0.075] for world-locked glass parallax */
  parallaxX: number;
  parallaxY: number;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function wrapDeltaDeg(delta: number): number {
  let d = ((delta + 180) % 360 + 360) % 360 - 180;
  if (d < -180) d += 360;
  return d;
}

/**
 * Pure first-principles Accelerometer + Gyroscope + Orientation IMU fusion engine.
 * Separates linear acceleration from gravity via low-pass filtering and computes
 * world-stabilized spatial parallax for floating Liquid Glass elements.
 */
export class ImuSensorFusion {
  private available = false;
  private initializedOrient = false;
  private alphaDeg = 0;
  private betaDeg = 0;
  private gammaDeg = 0;
  private yawRateDps = 0;
  private pitchRateDps = 0;

  // Low-pass gravity vector estimate (m/s^2)
  private gravX = 0;
  private gravY = 0;
  private gravZ = 9.81;
  private linearMotionMs2 = 0;

  // World-stabilized glass parallax with gentle spring-back centering
  private parallaxX = 0;
  private parallaxY = 0;
  private lastOrientMs = 0;

  ingestOrientation(alpha: number | null, beta: number | null, gamma: number | null, nowMs: number): DeviceImuSnapshot {
    if (alpha === null && beta === null && gamma === null) {
      return this.getSnapshot();
    }
    this.available = true;
    const a = Number.isFinite(alpha) ? (alpha as number) : this.alphaDeg;
    const b = Number.isFinite(beta) ? (beta as number) : this.betaDeg;
    const g = Number.isFinite(gamma) ? (gamma as number) : this.gammaDeg;

    if (!this.initializedOrient) {
      this.initializedOrient = true;
      this.alphaDeg = a;
      this.betaDeg = b;
      this.gammaDeg = g;
      this.lastOrientMs = nowMs;
      return this.getSnapshot();
    }

    const dtSec = clamp((nowMs - this.lastOrientMs) / 1000, 0.008, 0.25);
    this.lastOrientMs = nowMs;

    const dAlpha = wrapDeltaDeg(a - this.alphaDeg);
    const dBeta = clamp(b - this.betaDeg, -45, 45);
    this.alphaDeg = a;
    this.betaDeg = b;
    this.gammaDeg = g;

    this.yawRateDps = this.yawRateDps * 0.7 + (dAlpha / dtSec) * 0.3;
    this.pitchRateDps = this.pitchRateDps * 0.7 + (dBeta / dtSec) * 0.3;

    // Head turns left/right/up/down induce opposite inertia parallax on floating overlays,
    // then gently spring back to center so HUD remains comfortably inside the field of view.
    const decay = Math.exp(-3.2 * dtSec);
    this.parallaxX = clamp(this.parallaxX * decay + dAlpha * 0.0018, -0.075, 0.075);
    this.parallaxY = clamp(this.parallaxY * decay - dBeta * 0.0018, -0.065, 0.065);

    return this.getSnapshot();
  }

  ingestMotion(params: {
    ax?: number | null;
    ay?: number | null;
    az?: number | null;
    rotAlpha?: number | null;
    rotBeta?: number | null;
  }): DeviceImuSnapshot {
    const ax = params.ax ?? 0;
    const ay = params.ay ?? 0;
    const az = params.az ?? 9.81;
    if (
      params.ax !== null &&
      params.ax !== undefined &&
      Number.isFinite(ax) &&
      Number.isFinite(ay) &&
      Number.isFinite(az)
    ) {
      this.available = true;
      // Low-pass filter gravity vector
      const gAlpha = 0.84;
      this.gravX = gAlpha * this.gravX + (1 - gAlpha) * ax;
      this.gravY = gAlpha * this.gravY + (1 - gAlpha) * ay;
      this.gravZ = gAlpha * this.gravZ + (1 - gAlpha) * az;

      const linX = ax - this.gravX;
      const linY = ay - this.gravY;
      const linZ = az - this.gravZ;
      const mag = Math.hypot(linX, linY, linZ);
      this.linearMotionMs2 = this.linearMotionMs2 * 0.72 + mag * 0.28;
    }

    if (typeof params.rotAlpha === 'number' && Number.isFinite(params.rotAlpha)) {
      this.available = true;
      this.yawRateDps = this.yawRateDps * 0.65 + params.rotAlpha * 0.35;
    }
    if (typeof params.rotBeta === 'number' && Number.isFinite(params.rotBeta)) {
      this.available = true;
      this.pitchRateDps = this.pitchRateDps * 0.65 + params.rotBeta * 0.35;
    }

    return this.getSnapshot();
  }

  getSnapshot(): DeviceImuSnapshot {
    const angularSpeed = Math.hypot(this.yawRateDps, this.pitchRateDps);
    const isSteady = this.linearMotionMs2 < 0.75 && angularSpeed < 18;
    const isWalking = this.linearMotionMs2 >= 1.35;
    return {
      available: this.available,
      alphaDeg: Number(this.alphaDeg.toFixed(1)),
      betaDeg: Number(this.betaDeg.toFixed(1)),
      gammaDeg: Number(this.gammaDeg.toFixed(1)),
      yawRateDps: Number(this.yawRateDps.toFixed(1)),
      pitchRateDps: Number(this.pitchRateDps.toFixed(1)),
      linearMotionMs2: Number(this.linearMotionMs2.toFixed(2)),
      isSteady,
      isWalking,
      parallaxX: Number(this.parallaxX.toFixed(4)),
      parallaxY: Number(this.parallaxY.toFixed(4)),
    };
  }

  reset(): void {
    this.initializedOrient = false;
    this.yawRateDps = 0;
    this.pitchRateDps = 0;
    this.linearMotionMs2 = 0;
    this.parallaxX = 0;
    this.parallaxY = 0;
  }
}

/**
 * Browser DeviceOrientation + DeviceMotion hardware listener wrapper.
 */
export class DeviceSensorEngine {
  private readonly fusion = new ImuSensorFusion();
  private started = false;

  private readonly onOrientation = (ev: DeviceOrientationEvent) => {
    this.fusion.ingestOrientation(ev.alpha, ev.beta, ev.gamma, performance.now());
  };

  private readonly onMotion = (ev: DeviceMotionEvent) => {
    const acc = ev.accelerationIncludingGravity ?? ev.acceleration;
    const rot = ev.rotationRate;
    this.fusion.ingestMotion({
      ax: acc?.x ?? null,
      ay: acc?.y ?? null,
      az: acc?.z ?? null,
      rotAlpha: rot?.alpha ?? null,
      rotBeta: rot?.beta ?? null,
    });
  };

  async start(): Promise<void> {
    if (this.started || typeof window === 'undefined') return;
    this.started = true;

    // Request iOS Safari motion permission if exposed (must be user-gesture safe, ignore if denied)
    const devOrient = DeviceOrientationEvent as unknown as {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    };
    if (typeof devOrient?.requestPermission === 'function') {
      try {
        await devOrient.requestPermission();
      } catch {
        // Ignore if called outside gesture
      }
    }

    window.addEventListener('deviceorientation', this.onOrientation, { passive: true });
    window.addEventListener('devicemotion', this.onMotion, { passive: true });
  }

  getSnapshot(): DeviceImuSnapshot {
    return this.fusion.getSnapshot();
  }

  stop(): void {
    if (!this.started || typeof window === 'undefined') return;
    this.started = false;
    window.removeEventListener('deviceorientation', this.onOrientation);
    window.removeEventListener('devicemotion', this.onMotion);
    this.fusion.reset();
  }
}
