import {
  computeBoxIoU,
  estimateSubjectDistanceMeters,
  type BackSceneSubject,
  type NormalizedBox,
} from './backSceneDetector.ts';

export interface TrackedObjectState {
  id: string;
  /** User-requested arbitrary object label (e.g. "cup", "laptop", "red car", "person") */
  queryLabel: string;
  /** Live matched label */
  label: string;
  score: number;
  box: NormalizedBox;
  focusX: number;
  focusY: number;
  distanceMeters: number;
  vx: number;
  vy: number;
  source: 'coco' | 'gemini_locate' | 'visual_patch';
  status: 'locked' | 'coasting';
  lastSeenMs: number;
}

const COCO_SYNONYMS: Record<string, string[]> = {
  person: ['person', 'human', 'man', 'woman', 'guy', 'girl', 'someone', 'friend', 'him', 'her'],
  cup: ['cup', 'mug', 'coffee', 'tea', 'glass', 'tumbler'],
  bottle: ['bottle', 'water', 'flask', 'drink'],
  laptop: ['laptop', 'computer', 'macbook', 'notebook', 'pc'],
  'cell phone': ['phone', 'cell phone', 'iphone', 'smartphone', 'mobile'],
  tv: ['tv', 'monitor', 'screen', 'display'],
  keyboard: ['keyboard'],
  mouse: ['mouse'],
  chair: ['chair', 'seat', 'stool'],
  book: ['book', 'journal', 'magazine'],
  backpack: ['backpack', 'bag', 'pack'],
  car: ['car', 'vehicle', 'auto', 'sedan', 'suv'],
  dog: ['dog', 'puppy'],
  cat: ['cat', 'kitten'],
  clock: ['clock', 'watch'],
  'potted plant': ['plant', 'flower', 'pot'],
};

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function normalizeTargetQuery(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\b(?:that|this|the|my|a|an|over there|right there|in front of me)\b/g, ' ')
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function doesDetectionMatchQuery(detectionLabel: string, query: string): boolean {
  const det = detectionLabel.toLowerCase().trim();
  const q = normalizeTargetQuery(query);
  if (!q) return true;
  if (det === q || det.includes(q) || q.includes(det)) return true;

  const syns = COCO_SYNONYMS[det];
  if (syns) {
    for (const s of syns) {
      if (q === s || q.includes(s)) return true;
    }
  }
  return false;
}

/**
 * Pure alpha-beta + IoU tracker capable of tracking ANY named object from COCO detections
 * or open-vocabulary Gemini Vision localization bounding boxes.
 */
export function updateUniversalTrackedObject(
  detections: readonly BackSceneSubject[],
  prevTrack: TrackedObjectState | null,
  queryLabel: string,
  nowMs: number,
  preferredFocus?: { x: number; y: number },
): TrackedObjectState | null {
  const cleanQuery = normalizeTargetQuery(queryLabel) || 'object';
  const matched = detections.filter((d) => doesDetectionMatchQuery(d.label, cleanQuery));

  if (matched.length === 0) {
    // Coast smoothly using velocity prediction (up to 1.4s for open-vocabulary locks)
    if (prevTrack && nowMs - prevTrack.lastSeenMs <= 1400) {
      const dtSec = clamp((nowMs - prevTrack.lastSeenMs) / 1000, 0, 1.4);
      const cx = clamp(prevTrack.box.cx + prevTrack.vx * dtSec, 0.08, 0.92);
      const cy = clamp(prevTrack.box.cy + prevTrack.vy * dtSec, 0.08, 0.92);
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
        focusY: clamp(box.cy, 0.08, 0.92),
        status: 'coasting',
      };
    }
    return prevTrack && prevTrack.source !== 'coco' ? prevTrack : null;
  }

  let best = matched[0];
  if (prevTrack) {
    let bestScore = -Infinity;
    for (const cand of matched) {
      const iou = computeBoxIoU(prevTrack.box, cand.box);
      const dist = Math.hypot(cand.box.cx - prevTrack.box.cx, cand.box.cy - prevTrack.box.cy);
      const score = iou * 2.4 - dist * 1.3 + cand.score * 0.4;
      if (score > bestScore) {
        bestScore = score;
        best = cand;
      }
    }
  } else {
    const refX = preferredFocus?.x ?? 0.5;
    const refY = preferredFocus?.y ?? 0.5;
    let bestScore = -Infinity;
    for (const cand of matched) {
      const dist = Math.hypot(cand.box.cx - refX, cand.box.cy - refY);
      const score = cand.score + Math.sqrt(cand.box.w * cand.box.h) * 0.5 - dist * 0.9;
      if (score > bestScore) {
        bestScore = score;
        best = cand;
      }
    }
  }

  if (!prevTrack) {
    const b = best.box;
    return {
      id: best.id,
      queryLabel: cleanQuery,
      label: best.label,
      score: best.score,
      box: b,
      focusX: clamp(b.cx, 0.08, 0.92),
      focusY: clamp(b.y + b.h * 0.42, 0.08, 0.92),
      distanceMeters: estimateSubjectDistanceMeters(b),
      vx: 0,
      vy: 0,
      source: 'coco',
      status: 'locked',
      lastSeenMs: nowMs,
    };
  }

  const dtSec = clamp((nowMs - prevTrack.lastSeenMs) / 1000, 0.016, 0.5);
  const alpha = 0.56;
  const beta = 0.24;
  const vx = clamp(prevTrack.vx * (1 - beta) + ((best.box.cx - prevTrack.box.cx) / dtSec) * beta, -1.6, 1.6);
  const vy = clamp(prevTrack.vy * (1 - beta) + ((best.box.cy - prevTrack.box.cy) / dtSec) * beta, -1.6, 1.6);

  const w = prevTrack.box.w * (1 - alpha) + best.box.w * alpha;
  const h = prevTrack.box.h * (1 - alpha) + best.box.h * alpha;
  const cx = prevTrack.box.cx * (1 - alpha) + best.box.cx * alpha;
  const cy = prevTrack.box.cy * (1 - alpha) + best.box.cy * alpha;
  const box: NormalizedBox = {
    x: clamp(cx - w * 0.5, 0, 1 - w),
    y: clamp(cy - h * 0.5, 0, 1 - h),
    w,
    h,
    cx,
    cy,
  };

  return {
    id: prevTrack.id,
    queryLabel: cleanQuery,
    label: best.label,
    score: best.score,
    box,
    focusX: clamp(box.cx, 0.08, 0.92),
    focusY: clamp(box.y + box.h * 0.42, 0.08, 0.92),
    distanceMeters: estimateSubjectDistanceMeters(box),
    vx,
    vy,
    source: 'coco',
    status: 'locked',
    lastSeenMs: nowMs,
  };
}

/**
 * Creates a universal tracked object directly from a Gemini Vision open-vocabulary
 * bounding box response (`/api/hux/locate`) so ANY real-world item can be locked onto.
 */
export function createTrackedObjectFromLocate(params: {
  queryLabel: string;
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  distanceMeters?: number;
  nowMs: number;
}): TrackedObjectState {
  const x = clamp(params.x, 0.01, 0.92);
  const y = clamp(params.y, 0.01, 0.92);
  const w = clamp(params.w, 0.06, 1 - x);
  const h = clamp(params.h, 0.06, 1 - y);
  const box: NormalizedBox = {
    x,
    y,
    w,
    h,
    cx: x + w * 0.5,
    cy: y + h * 0.5,
  };
  return {
    id: `locate_${Date.now()}`,
    queryLabel: normalizeTargetQuery(params.queryLabel) || params.label,
    label: params.label.trim().slice(0, 24) || 'Object',
    score: 0.93,
    box,
    focusX: clamp(box.cx, 0.08, 0.92),
    focusY: clamp(box.cy, 0.08, 0.92),
    distanceMeters:
      typeof params.distanceMeters === 'number' && Number.isFinite(params.distanceMeters)
        ? clamp(params.distanceMeters, 0.3, 12)
        : estimateSubjectDistanceMeters(box),
    vx: 0,
    vy: 0,
    source: 'gemini_locate',
    status: 'locked',
    lastSeenMs: params.nowMs,
  };
}
