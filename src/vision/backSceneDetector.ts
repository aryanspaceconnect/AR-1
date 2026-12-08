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

export interface TrackedPersonState {
  id: string;
  label: string;
  score: number;
  box: NormalizedBox;
  /** Optical focus target on upper torso / head [0..1] */
  focusX: number;
  focusY: number;
  /** Estimated metric distance in meters via pinhole human-height model */
  distanceMeters: number;
  /** Velocity vector in normalized viewport units per second */
  vx: number;
  vy: number;
  /** Lock status: 'locked' when actively matched, 'coasting' during brief occlusion */
  status: 'locked' | 'coasting';
  lastSeenMs: number;
}

const WASM_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm';
const OBJECT_MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite';

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Computes Intersection-over-Union (IoU) between two normalized bounding boxes.
 */
export function computeBoxIoU(a: NormalizedBox, b: NormalizedBox): number {
  const xA = Math.max(a.x, b.x);
  const yA = Math.max(a.y, b.y);
  const xB = Math.min(a.x + a.w, b.x + b.w);
  const yB = Math.min(a.y + a.h, b.y + b.h);
  const interW = Math.max(0, xB - xA);
  const interH = Math.max(0, yB - yA);
  const interArea = interW * interH;
  if (interArea <= 0) return 0;
  const unionArea = a.w * a.h + b.w * b.h - interArea;
  return unionArea > 0 ? interArea / unionArea : 0;
}

/**
 * Estimates metric distance in meters from a normalized bounding box height
 * using a calibrated pinhole lens approximation for human/torso framing.
 */
export function estimateSubjectDistanceMeters(box: NormalizedBox): number {
  const effectiveH = Math.max(0.06, box.h);
  const rawMeters = 0.68 / effectiveH;
  return Number(clamp(rawMeters, 0.4, 8.5).toFixed(1));
}

/**
 * First-principles Kalman-like Alpha-Beta + IoU Person & Subject Tracker.
 * Locks onto the primary person (or target label) in the camera frame, smooths jitter,
 * computes upper-torso optical focus coordinates, and coasts smoothly across brief occlusions.
 */
export function updateTrackedPersonState(
  detections: BackSceneSubject[],
  prevTrack: TrackedPersonState | null,
  nowMs: number,
  preferredFocusPoint?: { x: number; y: number },
  targetLabel = 'person',
): TrackedPersonState | null {
  const candidates = detections.filter(
    (d) =>
      d.label.toLowerCase() === targetLabel.toLowerCase() ||
      (targetLabel === 'person' && d.score >= 0.4),
  );

  // Prioritize 'person' detections when available
  const personCandidates = candidates.filter((d) => d.label.toLowerCase() === 'person');
  const pool = personCandidates.length > 0 ? personCandidates : candidates;

  if (pool.length === 0) {
    // Coast using velocity prediction for up to 750ms before dropping lock
    if (prevTrack && nowMs - prevTrack.lastSeenMs <= 750) {
      const dtSec = clamp((nowMs - prevTrack.lastSeenMs) / 1000, 0, 0.75);
      const cx = clamp(prevTrack.box.cx + prevTrack.vx * dtSec, 0.1, 0.9);
      const cy = clamp(prevTrack.box.cy + prevTrack.vy * dtSec, 0.1, 0.9);
      const box: NormalizedBox = {
        ...prevTrack.box,
        cx,
        cy,
        x: clamp(cx - prevTrack.box.w * 0.5, 0, 1 - prevTrack.box.w),
        y: clamp(cy - prevTrack.box.h * 0.5, 0, 1 - prevTrack.box.h),
      };
      return {
        ...prevTrack,
        box,
        focusX: clamp(box.cx, 0.08, 0.92),
        focusY: clamp(box.y + box.h * 0.32, 0.08, 0.92),
        status: 'coasting',
      };
    }
    return null;
  }

  let bestMatch: BackSceneSubject = pool[0];
  if (prevTrack) {
    // Match against previous track using combined IoU + centroid proximity
    let bestAssociationScore = -Infinity;
    for (const cand of pool) {
      const iou = computeBoxIoU(prevTrack.box, cand.box);
      const dist = Math.hypot(cand.box.cx - prevTrack.box.cx, cand.box.cy - prevTrack.box.cy);
      const assocScore = iou * 2.2 - dist * 1.4 + cand.score * 0.4;
      if (assocScore > bestAssociationScore) {
        bestAssociationScore = assocScore;
        bestMatch = cand;
      }
    }
  } else {
    // Initial lock-on: choose candidate closest to preferred focus point (or center of lens)
    const refX = preferredFocusPoint?.x ?? 0.5;
    const refY = preferredFocusPoint?.y ?? 0.5;
    let bestInitScore = -Infinity;
    for (const cand of pool) {
      const distToCenter = Math.hypot(cand.box.cx - refX, cand.box.cy - refY);
      const areaBonus = Math.sqrt(cand.box.w * cand.box.h) * 0.6;
      const initScore = cand.score + areaBonus - distToCenter * 0.85;
      if (initScore > bestInitScore) {
        bestInitScore = initScore;
        bestMatch = cand;
      }
    }
  }

  if (!prevTrack) {
    const box = bestMatch.box;
    return {
      id: bestMatch.id,
      label: bestMatch.label,
      score: bestMatch.score,
      box,
      focusX: clamp(box.cx, 0.08, 0.92),
      focusY: clamp(box.y + box.h * 0.32, 0.08, 0.92),
      distanceMeters: estimateSubjectDistanceMeters(box),
      vx: 0,
      vy: 0,
      status: 'locked',
      lastSeenMs: nowMs,
    };
  }

  // Smooth bounding box and velocity via alpha-beta filter
  const dtSec = Math.max(0.016, Math.min(0.5, (nowMs - prevTrack.lastSeenMs) / 1000));
  const alpha = 0.58;
  const beta = 0.25;

  const rawVx = (bestMatch.box.cx - prevTrack.box.cx) / dtSec;
  const rawVy = (bestMatch.box.cy - prevTrack.box.cy) / dtSec;
  const vx = clamp(prevTrack.vx * (1 - beta) + rawVx * beta, -1.5, 1.5);
  const vy = clamp(prevTrack.vy * (1 - beta) + rawVy * beta, -1.5, 1.5);

  const w = prevTrack.box.w * (1 - alpha) + bestMatch.box.w * alpha;
  const h = prevTrack.box.h * (1 - alpha) + bestMatch.box.h * alpha;
  const cx = prevTrack.box.cx * (1 - alpha) + bestMatch.box.cx * alpha;
  const cy = prevTrack.box.cy * (1 - alpha) + bestMatch.box.cy * alpha;
  const smoothedBox: NormalizedBox = {
    x: clamp(cx - w * 0.5, 0, 1 - w),
    y: clamp(cy - h * 0.5, 0, 1 - h),
    w,
    h,
    cx,
    cy,
  };

  return {
    id: prevTrack.id,
    label: bestMatch.label,
    score: bestMatch.score,
    box: smoothedBox,
    focusX: clamp(smoothedBox.cx, 0.08, 0.92),
    focusY: clamp(smoothedBox.y + smoothedBox.h * 0.32, 0.08, 0.92),
    distanceMeters: estimateSubjectDistanceMeters(smoothedBox),
    vx,
    vy,
    status: 'locked',
    lastSeenMs: nowMs,
  };
}

/**
 * Real-time MediaPipe EfficientDet-Lite0 object/person detector for the camera feed
 * so people and subjects in view can be locked onto, tracked continuously, and auto-focused.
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
          scoreThreshold: 0.38,
        });
      } catch {
        this.detector = await ObjectDetector.createFromOptions(vision, {
          baseOptions: {
            modelAssetPath: OBJECT_MODEL_URL,
            delegate: 'CPU',
          },
          runningMode: 'VIDEO',
          maxResults: 6,
          scoreThreshold: 0.38,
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

    // Throttle detection to ~10 Hz (100ms) for responsive person tracking
    if (nowMs - this.lastDetectMs < 100 || videoEl.currentTime === this.lastVideoTime) {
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
