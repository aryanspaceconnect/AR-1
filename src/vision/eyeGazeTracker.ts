import { FaceLandmarker, FilesetResolver } from '@mediapipe/tasks-vision';
import { clamp, OneEuroFilter1D } from './handKinematics.ts';

export interface EyeGazeState {
  active: boolean;
  /** Normalized screen gaze target [0..1] */
  x: number;
  y: number;
  /** Estimated head yaw / pitch in degrees */
  headYawDeg: number;
  headPitchDeg: number;
  /** True during blink so gaze target freezes instead of dipping down */
  isBlinking: boolean;
  confidence: number;
}

interface Landmark3D {
  x: number;
  y: number;
  z: number;
}

const WASM_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm';
const FACE_LANDMARKER_MODEL =
  'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';

/**
 * Pure first-principles iris + head-pose gaze estimator from MediaPipe 478 face landmarks.
 * Uses left iris (468), right iris (473), eye corners (33/133, 362/263), eyelids (159/145, 386/374),
 * and nose-to-temple geometry (1, 234, 454) to project wearer gaze onto [0..1] lens coordinates.
 */
export function computeIrisGazeFromLandmarks(
  landmarks: readonly Landmark3D[],
  mirrorHorizontal = true,
): { x: number; y: number; headYawDeg: number; headPitchDeg: number } | null {
  if (landmarks.length < 474) return null;

  const leftOuter = landmarks[33];
  const leftInner = landmarks[133];
  const leftTop = landmarks[159];
  const leftBottom = landmarks[145];
  const leftIris = landmarks[468];

  const rightInner = landmarks[362];
  const rightOuter = landmarks[263];
  const rightTop = landmarks[386];
  const rightBottom = landmarks[374];
  const rightIris = landmarks[473];

  const noseTip = landmarks[1];
  const leftTemple = landmarks[234];
  const rightTemple = landmarks[454];
  const forehead = landmarks[10];
  const chin = landmarks[152];

  const leftEyeW = Math.max(0.005, Math.abs(leftInner.x - leftOuter.x));
  const rightEyeW = Math.max(0.005, Math.abs(rightOuter.x - rightInner.x));
  const leftIrisRatioX = clamp((leftIris.x - Math.min(leftOuter.x, leftInner.x)) / leftEyeW, 0, 1);
  const rightIrisRatioX = clamp((rightIris.x - Math.min(rightInner.x, rightOuter.x)) / rightEyeW, 0, 1);
  const meanIrisX = (leftIrisRatioX + rightIrisRatioX) * 0.5;

  const leftEyeH = Math.max(0.003, Math.abs(leftBottom.y - leftTop.y));
  const rightEyeH = Math.max(0.003, Math.abs(rightBottom.y - rightTop.y));
  const leftIrisRatioY = clamp((leftIris.y - Math.min(leftTop.y, leftBottom.y)) / leftEyeH, 0, 1);
  const rightIrisRatioY = clamp((rightIris.y - Math.min(rightTop.y, rightBottom.y)) / rightEyeH, 0, 1);
  const meanIrisY = (leftIrisRatioY + rightIrisRatioY) * 0.5;

  // Head yaw & pitch from face plane symmetry
  const faceW = Math.max(0.05, Math.abs(rightTemple.x - leftTemple.x));
  const faceCenterX = (leftTemple.x + rightTemple.x) * 0.5;
  const yawNorm = clamp((noseTip.x - faceCenterX) / (faceW * 0.5), -1, 1);

  const faceH = Math.max(0.06, Math.abs(chin.y - forehead.y));
  const faceCenterY = (forehead.y + chin.y) * 0.5;
  const pitchNorm = clamp((noseTip.y - faceCenterY) / (faceH * 0.5), -1, 1);

  // Fuse iris deflection (centered at 0.5) with head pose deflection
  const rawGazeX = 0.5 + (meanIrisX - 0.5) * 1.65 + yawNorm * 0.35;
  const rawGazeY = 0.5 + (meanIrisY - 0.5) * 1.45 + pitchNorm * 0.3;

  const x = clamp(mirrorHorizontal ? 1 - rawGazeX : rawGazeX, 0.04, 0.96);
  const y = clamp(rawGazeY, 0.04, 0.96);

  return {
    x,
    y,
    headYawDeg: Number((yawNorm * 35 * (mirrorHorizontal ? -1 : 1)).toFixed(1)),
    headPitchDeg: Number((pitchNorm * 28).toFixed(1)),
  };
}

/**
 * Front-camera real-time MediaPipe FaceLandmarker iris & eye-gaze tracker.
 */
export class EyeGazeTracker {
  private landmarker: FaceLandmarker | null = null;
  private initializing: Promise<void> | null = null;
  private disposed = false;
  private filterX = new OneEuroFilter1D(1.8, 0.9, 1.0);
  private filterY = new OneEuroFilter1D(1.8, 0.9, 1.0);
  private lastDetectMs = -10_000;
  private lastVideoTime = -1;
  private latestState: EyeGazeState = {
    active: false,
    x: 0.5,
    y: 0.5,
    headYawDeg: 0,
    headPitchDeg: 0,
    isBlinking: false,
    confidence: 0,
  };

  async initialize(): Promise<boolean> {
    if (this.landmarker) return true;
    if (this.disposed) return false;
    if (this.initializing) {
      await this.initializing;
      return Boolean(this.landmarker);
    }

    this.initializing = (async () => {
      try {
        const vision = await FilesetResolver.forVisionTasks(WASM_CDN);
        if (this.disposed) return;
        try {
          this.landmarker = await FaceLandmarker.createFromOptions(vision, {
            baseOptions: { modelAssetPath: FACE_LANDMARKER_MODEL, delegate: 'GPU' },
            runningMode: 'VIDEO',
            numFaces: 1,
            outputFaceBlendshapes: true,
          });
        } catch {
          this.landmarker = await FaceLandmarker.createFromOptions(vision, {
            baseOptions: { modelAssetPath: FACE_LANDMARKER_MODEL, delegate: 'CPU' },
            runningMode: 'VIDEO',
            numFaces: 1,
            outputFaceBlendshapes: true,
          });
        }
      } catch {
        this.landmarker = null;
      }
    })();

    await this.initializing;
    return Boolean(this.landmarker);
  }

  detect(videoEl: HTMLVideoElement, nowMs: number, mirrorHorizontal = true): EyeGazeState {
    if (this.disposed || !this.landmarker) {
      return this.latestState;
    }
    if (videoEl.readyState < 2 || videoEl.videoWidth === 0 || videoEl.videoHeight === 0) {
      return this.latestState;
    }
    // Run eye tracking at ~18 Hz (every 55ms) for smooth gaze with minimal CPU overhead
    if (nowMs - this.lastDetectMs < 55 || videoEl.currentTime === this.lastVideoTime) {
      return this.latestState;
    }
    this.lastDetectMs = nowMs;
    this.lastVideoTime = videoEl.currentTime;

    try {
      const res = this.landmarker.detectForVideo(videoEl, nowMs);
      const face = res.faceLandmarks?.[0];
      if (!face) {
        this.latestState = { ...this.latestState, active: false, confidence: 0 };
        return this.latestState;
      }

      let blinkScore = 0;
      const cats = res.faceBlendshapes?.[0]?.categories;
      if (cats) {
        for (const c of cats) {
          if (c.categoryName === 'eyeBlinkLeft' || c.categoryName === 'eyeBlinkRight') {
            blinkScore = Math.max(blinkScore, c.score);
          }
        }
      }
      const isBlinking = blinkScore > 0.58;

      const raw = computeIrisGazeFromLandmarks(face, mirrorHorizontal);
      if (!raw) return this.latestState;

      // Freeze gaze coordinates during blinks so eyelid closure never jerks gaze downward
      const smoothX = isBlinking ? this.latestState.x : clamp(this.filterX.filter(raw.x, nowMs), 0.04, 0.96);
      const smoothY = isBlinking ? this.latestState.y : clamp(this.filterY.filter(raw.y, nowMs), 0.04, 0.96);

      this.latestState = {
        active: true,
        x: smoothX,
        y: smoothY,
        headYawDeg: raw.headYawDeg,
        headPitchDeg: raw.headPitchDeg,
        isBlinking,
        confidence: isBlinking ? 0.5 : 0.92,
      };
      return this.latestState;
    } catch {
      return this.latestState;
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.landmarker) {
      try {
        this.landmarker.close();
      } catch {
        // Ignore teardown error
      }
      this.landmarker = null;
    }
  }
}
