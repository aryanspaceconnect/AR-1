import { FilesetResolver, ObjectDetector } from '@mediapipe/tasks-vision';

export interface NormalizedBox {
  /** Normalized left edge [0..1] in display viewport space */
  x: number;
  /** Normalized top edge [0..1] in display viewport space */
  y: number;
  /** Normalized width [0..1] */
  w: number;
  /** Normalized height [0..1] */
  h: number;
  /** Normalized center */
  cx: number;
  cy: number;
}

export interface BackSceneSubject {
  id: string;
  label: string;
  score: number;
  box: NormalizedBox;
}

const WASM_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm';
const OBJECT_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite';

/**
 * Real-time MediaPipe EfficientDet-Lite0 object/person detector for the back-camera feed
 * in Dual-Camera mode so subjects walking or positioned in the rear view can be targeted and acted on.
 */
export class BackSceneDetector {
  private detector: ObjectDetector | null = null;
  private initializing: Promise<void> | null = null;
  private disposed = false;
  private lastDetectMs = -10_000;
  private lastVideoTime = -1;
  private cachedSubjects: BackSceneSubject[] = [];

  async ensureInitialized(): Promise<void> {
    if (this.detector || this.disposed) return;
    if (this.initializing) return this.initializing;

    this.initializing = (async () => {
      const vision = await FilesetResolver.forVisionTasks(WASM_CDN);
      if (this.disposed) return;

      try {
        this.detector = await ObjectDetector.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: OBJECT_MODEL_URL,
            delegate: 'GPU',
          },
          runningMode: 'VIDEO',
          maxResults: 6,
          scoreThreshold: 0.42,
        });
      } catch {
        this.detector = await ObjectDetector.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: OBJECT_MODEL_URL,
            delegate: 'CPU',
          },
          runningMode: 'VIDEO',
          maxResults: 6,
          scoreThreshold: 0.42,
        });
      }
    })();

    return this.initializing;
  }

  detect(videoEl: HTMLVideoElement, nowMs: number): BackSceneSubject[] {
    if (this.disposed || !this.detector) {
      void this.ensureInitialized();
      return this.cachedSubjects;
    }

    if (videoEl.readyState < 2 || videoEl.videoWidth === 0 || videoEl.videoHeight === 0) {
      return this.cachedSubjects;
    }

    // Throttle detection to ~7 Hz (140ms) to preserve smooth 60fps Three.js rendering
    if (nowMs - this.lastDetectMs < 140 || videoEl.currentTime === this.lastVideoTime) {
      return this.cachedSubjects;
    }
    this.lastDetectMs = nowMs;
    this.lastVideoTime = videoEl.currentTime;

    try {
      const result = this.detector.detectForVideo(videoEl, nowMs);
      const vw = videoEl.videoWidth;
      const vh = videoEl.videoHeight;
      const subjects: BackSceneSubject[] = [];

      for (let i = 0; i < (result.detections?.length ?? 0); i++) {
        const det = result.detections[i];
        const bb = det.boundingBox;
        const cat = det.categories?.[0];
        if (!bb || !cat) continue;

        const x = Math.max(0, Math.min(1, bb.originX / vw));
        const y = Math.max(0, Math.min(1, bb.originY / vh));
        const w = Math.max(0.04, Math.min(1 - x, bb.width / vw));
        const h = Math.max(0.04, Math.min(1 - y, bb.height / vh));

        subjects.push({
          id: `${cat.categoryName}_${i}`,
          label: cat.categoryName,
          score: cat.score,
          box: {
            x,
            y,
            w,
            h,
            cx: x + w * 0.5,
            cy: y + h * 0.5,
          },
        });
      }

      this.cachedSubjects = subjects;
      return subjects;
    } catch {
      return this.cachedSubjects;
    }
  }

  clearCache(): void {
    this.cachedSubjects = [];
  }

  dispose(): void {
    this.disposed = true;
    if (this.detector) {
      try {
        this.detector.close();
      } catch {
        // Ignore teardown error
      }
      this.detector = null;
    }
  }
}
