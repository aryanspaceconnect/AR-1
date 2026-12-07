import { FilesetResolver, HandLandmarker, type HandLandmarkerResult } from '@mediapipe/tasks-vision';
import type { Handedness, Vec3 } from './handKinematics';

export interface RawTrackedHand {
  handedness: Handedness;
  score: number;
  landmarks: Vec3[];
  worldLandmarks: Vec3[];
}

export interface TrackerInitStatus {
  delegate: 'GPU' | 'CPU';
  ready: boolean;
}

const WASM_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm';
const HAND_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';

export class MediaPipeHandTracker {
  private landmarker: HandLandmarker | null = null;
  private lastVideoTime = -1;
  private disposed = false;

  async initialize(): Promise<TrackerInitStatus> {
    const vision = await FilesetResolver.forVisionTasks(WASM_CDN);

    try {
      this.landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: HAND_MODEL_URL,
          delegate: 'GPU',
        },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.55,
        minTrackingConfidence: 0.5,
      });
      return { delegate: 'GPU', ready: true };
    } catch {
      // Fallback gracefully to WASM CPU delegate if WebGL delegate fails on software GPU
      this.landmarker = await HandLandmarker.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath: HAND_MODEL_URL,
          delegate: 'CPU',
        },
        runningMode: 'VIDEO',
        numHands: 2,
        minHandDetectionConfidence: 0.55,
        minHandPresenceConfidence: 0.55,
        minTrackingConfidence: 0.5,
      });
      return { delegate: 'CPU', ready: true };
    }
  }

  detect(video: HTMLVideoElement, timestampMs: number): RawTrackedHand[] | null {
    if (this.disposed || !this.landmarker) return null;
    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      return null;
    }
    if (video.currentTime === this.lastVideoTime) {
      return null;
    }
    this.lastVideoTime = video.currentTime;

    let result: HandLandmarkerResult;
    try {
      result = this.landmarker.detectForVideo(video, timestampMs);
    } catch {
      return null;
    }

    if (!result.landmarks || result.landmarks.length === 0) {
      return [];
    }

    const hands: RawTrackedHand[] = [];
    for (let i = 0; i < result.landmarks.length; i++) {
      const lm = result.landmarks[i];
      const wlm = result.worldLandmarks?.[i];
      if (!lm || lm.length < 21 || !wlm || wlm.length < 21) continue;

      const rawLabel = result.handednesses?.[i]?.[0]?.categoryName ?? 'Right';
      const score = result.handednesses?.[i]?.[0]?.score ?? 0.9;
      // MediaPipe reports handedness assuming a non-mirrored selfie camera, where the user's
      // physical Right hand appears labeled as "Left" in raw unmirrored video frames.
      const handedness: Handedness = rawLabel === 'Left' ? 'Right' : 'Left';

      hands.push({
        handedness,
        score,
        landmarks: lm.map((p) => ({ x: p.x, y: p.y, z: p.z })),
        worldLandmarks: wlm.map((p) => ({ x: p.x, y: p.y, z: p.z })),
      });
    }

    return hands;
  }

  dispose(): void {
    this.disposed = true;
    if (this.landmarker) {
      try {
        this.landmarker.close();
      } catch {
        // Ignore teardown errors
      }
      this.landmarker = null;
    }
  }
}
