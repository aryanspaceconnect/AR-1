import {
  clamp,
  OneEuroFilter1D,
  type Handedness,
  type HandKinematicsFrame,
} from './handKinematics.ts';

export type SpatialInteractionPhase =
  | 'IDLE'
  | 'HOVER'
  | 'PRE_PINCH'
  | 'PINCH_HOLD'
  | 'PINCH_DRAG'
  | 'TWO_HAND_ZOOM';

export type SpatialGestureEventType =
  | 'pinch_click'
  | 'double_pinch'
  | 'pinch_drag_start'
  | 'pinch_drag_move'
  | 'pinch_drag_end'
  | 'two_hand_zoom_start'
  | 'two_hand_zoom_update'
  | 'two_hand_zoom_end';

export interface SpatialGestureEvent {
  type: SpatialGestureEventType;
  timestampMs: number;
  /** Exact normalized viewport coordinates [0..1] where thumb & index meet */
  x: number;
  y: number;
  dx?: number;
  dy?: number;
  zoomScale?: number;
  zoomDelta?: number;
  handedness?: Handedness;
}

export interface SpatialCursorState {
  visible: boolean;
  /** Exact smoothed midpoint where thumb tip & index tip meet [0..1] */
  x: number;
  y: number;
  rawX: number;
  rawY: number;
  /** Thumb & index tip normalized positions for visual pinch feedback */
  thumbX: number;
  thumbY: number;
  indexX: number;
  indexY: number;
  /** Pinch closure progress [0 = open, 1 = touching] */
  pinchProgress: number;
  isPinched: boolean;
  phase: SpatialInteractionPhase;
  primaryHand: Handedness | null;
  depthCm: number;
  coasting: boolean;
  twoHandSpan?: {
    leftX: number;
    leftY: number;
    rightX: number;
    rightY: number;
    scale: number;
  } | null;
}

export interface SpatialGestureOutput {
  cursor: SpatialCursorState;
  events: SpatialGestureEvent[];
}

export interface SpatialEngineConfig {
  /** Normalized thumb-index aperture (relative to palm width) to engage pinch */
  pinchEngageThreshold: number;
  /** Hysteresis release threshold (prevents flutter while holding/dragging) */
  pinchReleaseThreshold: number;
  /** Aperture below which cursor visually shows approaching pinch */
  prePinchThreshold: number;
  /** Crisp confirmation window (ms) */
  pinchConfirmMs: number;
  /** Maximum displacement (norm) for a pinch-and-release to count as a tap/click */
  clickMaxMoveNorm: number;
  /** Maximum duration (ms) for a stationary pinch to count as a tap/click */
  maxClickDurationMs: number;
  /** Inter-click window (ms) for double_pinch */
  doublePinchWindowMs: number;
  /** Dropout coasting window (ms) so brief occlusion never drops a dragged item */
  dropoutCoastMaxMs: number;
}

export const DEFAULT_SPATIAL_CONFIG: SpatialEngineConfig = {
  pinchEngageThreshold: 0.38,
  pinchReleaseThreshold: 0.50,
  prePinchThreshold: 0.72,
  pinchConfirmMs: 24,
  clickMaxMoveNorm: 0.024,
  maxClickDurationMs: 460,
  doublePinchWindowMs: 440,
  dropoutCoastMaxMs: 220,
};

interface PerHandState {
  handedness: Handedness;
  lastSeenMs: number;
  filterX: OneEuroFilter1D;
  filterY: OneEuroFilter1D;
  apertureFilter: OneEuroFilter1D;
  smoothX: number;
  smoothY: number;
  thumbX: number;
  thumbY: number;
  indexX: number;
  indexY: number;
  smoothAperture: number;
  smoothDepthCm: number;
  pinchBelowSinceMs: number | null;
  isPinched: boolean;
  pinchStartX: number;
  pinchStartY: number;
  pinchStartMs: number;
  maxMoveDuringPinch: number;
}

function createPerHandState(handedness: Handedness): PerHandState {
  return {
    handedness,
    lastSeenMs: -10_000,
    // High minCutoff + responsive beta so cursor sticks directly to the fingers with zero lag
    filterX: new OneEuroFilter1D(3.4, 1.8, 1.0),
    filterY: new OneEuroFilter1D(3.4, 1.8, 1.0),
    apertureFilter: new OneEuroFilter1D(5.0, 2.5, 1.0),
    smoothX: 0.5,
    smoothY: 0.5,
    thumbX: 0.5,
    thumbY: 0.5,
    indexX: 0.5,
    indexY: 0.5,
    smoothAperture: 1.0,
    smoothDepthCm: 50,
    pinchBelowSinceMs: null,
    isPinched: false,
    pinchStartX: 0.5,
    pinchStartY: 0.5,
    pinchStartMs: 0,
    maxMoveDuringPinch: 0,
  };
}

/**
 * Exact pinch coordinates directly where the user's thumb tip (landmark 4)
 * and index fingertip (landmark 8) meet in normalized viewport space.
 * Zero artificial reach scaling, zero offset drift.
 */
export function computeExactPinchPoint(frame: HandKinematicsFrame): {
  x: number;
  y: number;
  thumbX: number;
  thumbY: number;
  indexX: number;
  indexY: number;
} {
  const thumb = frame.normPoints[4];
  const index = frame.normPoints[8];
  const tx = clamp(thumb.x, 0.01, 0.99);
  const ty = clamp(thumb.y, 0.01, 0.99);
  const ix = clamp(index.x, 0.01, 0.99);
  const iy = clamp(index.y, 0.01, 0.99);
  return {
    x: (tx + ix) * 0.5,
    y: (ty + iy) * 0.5,
    thumbX: tx,
    thumbY: ty,
    indexX: ix,
    indexY: iy,
  };
}

/**
 * Clean, first-principles Spatial Pinch & Virtual Grid Drag Engine (Apple Vision Pro precision).
 *
 * - Cursor position is ALWAYS the exact midpoint where thumb tip & index tip meet.
 * - Pinching immediately grabs whatever virtual grid element is at that exact point (or gaze target).
 * - Moving the pinched fingers translates the element 1:1 with zero effort.
 * - Releasing snaps cleanly to the virtual grid (or fires pinch_click / double_pinch if stationary).
 * - Pinching with both hands smoothly controls optical zoom.
 */
export class SpatialGestureEngine {
  private readonly cfg: SpatialEngineConfig;
  private readonly hands: Record<Handedness, PerHandState> = {
    Right: createPerHandState('Right'),
    Left: createPerHandState('Left'),
  };

  private primaryHand: Handedness | null = null;
  private phase: SpatialInteractionPhase = 'IDLE';
  private grabActive = false;
  private lastGrabX = 0.5;
  private lastGrabY = 0.5;
  private lastClickMs = -10_000;
  private lastClickX = 0.5;
  private lastClickY = 0.5;

  private twoHandActive = false;
  private twoHandAnchorDist = 0.25;
  private twoHandPrevScale = 1.0;

  constructor(config?: Partial<SpatialEngineConfig>) {
    this.cfg = { ...DEFAULT_SPATIAL_CONFIG, ...config };
  }

  reset(): void {
    this.hands.Right = createPerHandState('Right');
    this.hands.Left = createPerHandState('Left');
    this.primaryHand = null;
    this.phase = 'IDLE';
    this.grabActive = false;
    this.twoHandActive = false;
    this.twoHandAnchorDist = 0.25;
    this.twoHandPrevScale = 1.0;
    this.lastClickMs = -10_000;
  }

  update(frames: HandKinematicsFrame[], timestampMs: number): SpatialGestureOutput {
    const events: SpatialGestureEvent[] = [];
    const byHand: Partial<Record<Handedness, HandKinematicsFrame>> = {};

    for (const f of frames) {
      if (!byHand[f.handedness] || f.depthCm < byHand[f.handedness]!.depthCm) {
        byHand[f.handedness] = f;
      }
    }

    for (const side of ['Right', 'Left'] as const) {
      const st = this.hands[side];
      const frame = byHand[side];
      if (frame) {
        this.updateHand(st, frame, timestampMs);
      } else if (timestampMs - st.lastSeenMs > this.cfg.dropoutCoastMaxMs) {
        st.isPinched = false;
        st.pinchBelowSinceMs = null;
      }
    }

    const rightVisible = timestampMs - this.hands.Right.lastSeenMs <= this.cfg.dropoutCoastMaxMs;
    const leftVisible = timestampMs - this.hands.Left.lastSeenMs <= this.cfg.dropoutCoastMaxMs;

    // Two-hand pinch-spread zoom
    if (rightVisible && leftVisible && this.hands.Right.isPinched && this.hands.Left.isPinched) {
      if (this.grabActive) {
        this.grabActive = false;
        events.push({
          type: 'pinch_drag_end',
          timestampMs,
          x: this.lastGrabX,
          y: this.lastGrabY,
          handedness: this.primaryHand ?? 'Right',
        });
      }

      const rx = this.hands.Right.smoothX;
      const ry = this.hands.Right.smoothY;
      const lx = this.hands.Left.smoothX;
      const ly = this.hands.Left.smoothY;
      const midX = (rx + lx) * 0.5;
      const midY = (ry + ly) * 0.5;
      const span = Math.max(0.05, Math.hypot(rx - lx, ry - ly));

      if (!this.twoHandActive) {
        this.twoHandActive = true;
        this.twoHandAnchorDist = span;
        this.twoHandPrevScale = 1.0;
        this.phase = 'TWO_HAND_ZOOM';
        events.push({
          type: 'two_hand_zoom_start',
          timestampMs,
          x: midX,
          y: midY,
          zoomScale: 1.0,
          zoomDelta: 0,
        });
      } else {
        const scale = clamp(span / this.twoHandAnchorDist, 0.4, 3.5);
        const delta = scale - this.twoHandPrevScale;
        this.twoHandPrevScale = scale;
        this.phase = 'TWO_HAND_ZOOM';
        if (Math.abs(delta) > 0.005) {
          events.push({
            type: 'two_hand_zoom_update',
            timestampMs,
            x: midX,
            y: midY,
            zoomScale: scale,
            zoomDelta: delta,
          });
        }
      }

      return {
        cursor: {
          visible: true,
          x: midX,
          y: midY,
          rawX: midX,
          rawY: midY,
          thumbX: rx,
          thumbY: ry,
          indexX: lx,
          indexY: ly,
          pinchProgress: 1,
          isPinched: true,
          phase: 'TWO_HAND_ZOOM',
          primaryHand: this.primaryHand ?? 'Right',
          depthCm: (this.hands.Right.smoothDepthCm + this.hands.Left.smoothDepthCm) * 0.5,
          coasting: !byHand.Right || !byHand.Left,
          twoHandSpan: { leftX: lx, leftY: ly, rightX: rx, rightY: ry, scale: this.twoHandPrevScale },
        },
        events,
      };
    }

    if (this.twoHandActive) {
      this.twoHandActive = false;
      events.push({
        type: 'two_hand_zoom_end',
        timestampMs,
        x: (this.hands.Right.smoothX + this.hands.Left.smoothX) * 0.5,
        y: (this.hands.Right.smoothY + this.hands.Left.smoothY) * 0.5,
        zoomScale: this.twoHandPrevScale,
      });
    }

    // Select active hand (sticky while pinched)
    this.primaryHand = this.selectPrimaryHand(rightVisible, leftVisible);
    if (!this.primaryHand) {
      if (this.grabActive) {
        this.grabActive = false;
        events.push({
          type: 'pinch_drag_end',
          timestampMs,
          x: this.lastGrabX,
          y: this.lastGrabY,
        });
      }
      this.phase = 'IDLE';
      return {
        cursor: {
          visible: false,
          x: 0.5,
          y: 0.5,
          rawX: 0.5,
          rawY: 0.5,
          thumbX: 0.5,
          thumbY: 0.5,
          indexX: 0.5,
          indexY: 0.5,
          pinchProgress: 0,
          isPinched: false,
          phase: 'IDLE',
          primaryHand: null,
          depthCm: 50,
          coasting: false,
          twoHandSpan: null,
        },
        events,
      };
    }

    const active = this.hands[this.primaryHand];
    const activeFrame = byHand[this.primaryHand];

    // Exact pinch-grab-move-release lifecycle
    if (active.isPinched) {
      if (!this.grabActive) {
        this.grabActive = true;
        this.lastGrabX = active.smoothX;
        this.lastGrabY = active.smoothY;
        this.phase = 'PINCH_HOLD';
        events.push({
          type: 'pinch_drag_start',
          timestampMs,
          x: active.smoothX,
          y: active.smoothY,
          dx: 0,
          dy: 0,
          handedness: active.handedness,
        });
      } else {
        const dx = active.smoothX - this.lastGrabX;
        const dy = active.smoothY - this.lastGrabY;
        const distFromStart = Math.hypot(
          active.smoothX - active.pinchStartX,
          active.smoothY - active.pinchStartY,
        );
        if (distFromStart > active.maxMoveDuringPinch) {
          active.maxMoveDuringPinch = distFromStart;
        }
        this.phase = active.maxMoveDuringPinch > this.cfg.clickMaxMoveNorm ? 'PINCH_DRAG' : 'PINCH_HOLD';

        if (Math.abs(dx) > 0.0004 || Math.abs(dy) > 0.0004) {
          this.lastGrabX = active.smoothX;
          this.lastGrabY = active.smoothY;
          events.push({
            type: 'pinch_drag_move',
            timestampMs,
            x: active.smoothX,
            y: active.smoothY,
            dx,
            dy,
            handedness: active.handedness,
          });
        }
      }
    } else if (this.grabActive) {
      this.grabActive = false;
      events.push({
        type: 'pinch_drag_end',
        timestampMs,
        x: active.smoothX,
        y: active.smoothY,
        handedness: active.handedness,
      });

      const holdMs = timestampMs - active.pinchStartMs;
      if (active.maxMoveDuringPinch <= this.cfg.clickMaxMoveNorm && holdMs <= this.cfg.maxClickDurationMs) {
        const sinceLast = timestampMs - this.lastClickMs;
        const clickDist = Math.hypot(active.pinchStartX - this.lastClickX, active.pinchStartY - this.lastClickY);
        if (sinceLast <= this.cfg.doublePinchWindowMs && clickDist <= 0.09) {
          this.lastClickMs = -10_000;
          events.push({
            type: 'double_pinch',
            timestampMs,
            x: active.pinchStartX,
            y: active.pinchStartY,
            handedness: active.handedness,
          });
        } else {
          this.lastClickMs = timestampMs;
          this.lastClickX = active.pinchStartX;
          this.lastClickY = active.pinchStartY;
          events.push({
            type: 'pinch_click',
            timestampMs,
            x: active.pinchStartX,
            y: active.pinchStartY,
            handedness: active.handedness,
          });
        }
      }
      this.phase = 'HOVER';
    } else {
      this.phase = active.smoothAperture < this.cfg.prePinchThreshold ? 'PRE_PINCH' : 'HOVER';
    }

    const pinchProgress = clamp(
      (this.cfg.prePinchThreshold - active.smoothAperture) /
        Math.max(this.cfg.prePinchThreshold - this.cfg.pinchEngageThreshold, 0.05),
      0,
      1,
    );
    const rawPt = activeFrame
      ? computeExactPinchPoint(activeFrame)
      : { x: active.smoothX, y: active.smoothY };

    return {
      cursor: {
        visible: true,
        x: active.smoothX,
        y: active.smoothY,
        rawX: rawPt.x,
        rawY: rawPt.y,
        thumbX: active.thumbX,
        thumbY: active.thumbY,
        indexX: active.indexX,
        indexY: active.indexY,
        pinchProgress: active.isPinched ? 1 : pinchProgress,
        isPinched: active.isPinched,
        phase: this.phase,
        primaryHand: this.primaryHand,
        depthCm: active.smoothDepthCm,
        coasting: !activeFrame,
        twoHandSpan: null,
      },
      events,
    };
  }

  private selectPrimaryHand(rightVisible: boolean, leftVisible: boolean): Handedness | null {
    if (!rightVisible && !leftVisible) return null;
    if (rightVisible && !leftVisible) return 'Right';
    if (!rightVisible && leftVisible) return 'Left';
    if (this.primaryHand && (this.hands[this.primaryHand].isPinched || this.grabActive)) {
      return this.primaryHand;
    }
    if (this.hands.Right.isPinched && !this.hands.Left.isPinched) return 'Right';
    if (this.hands.Left.isPinched && !this.hands.Right.isPinched) return 'Left';
    return this.primaryHand ?? 'Right';
  }

  private updateHand(state: PerHandState, frame: HandKinematicsFrame, timestampMs: number): void {
    const fresh = timestampMs - state.lastSeenMs > this.cfg.dropoutCoastMaxMs;
    const pt = computeExactPinchPoint(frame);
    const rawAperture = clamp(frame.pinchApertureNorm, 0.04, 2.2);

    state.thumbX = pt.thumbX;
    state.thumbY = pt.thumbY;
    state.indexX = pt.indexX;
    state.indexY = pt.indexY;
    state.smoothDepthCm = clamp(frame.depthCm, 18, 140);

    if (fresh) {
      state.filterX.reset();
      state.filterY.reset();
      state.apertureFilter.reset();
      state.smoothX = state.filterX.filter(pt.x, timestampMs);
      state.smoothY = state.filterY.filter(pt.y, timestampMs);
      state.smoothAperture = state.apertureFilter.filter(rawAperture, timestampMs);
      state.pinchBelowSinceMs = null;
      state.isPinched = false;
    } else {
      state.smoothX = clamp(state.filterX.filter(pt.x, timestampMs), 0.01, 0.99);
      state.smoothY = clamp(state.filterY.filter(pt.y, timestampMs), 0.01, 0.99);
      state.smoothAperture = state.apertureFilter.filter(rawAperture, timestampMs);
    }

    const isTightFist = frame.isFist && frame.fingers[2].curl > 0.78 && frame.fingers[3].curl > 0.78;

    if (!state.isPinched) {
      if (state.smoothAperture <= this.cfg.pinchEngageThreshold && !isTightFist) {
        if (state.pinchBelowSinceMs === null) {
          state.pinchBelowSinceMs = timestampMs;
        }
        if (timestampMs - state.pinchBelowSinceMs >= this.cfg.pinchConfirmMs) {
          state.isPinched = true;
          state.pinchStartX = state.smoothX;
          state.pinchStartY = state.smoothY;
          state.pinchStartMs = timestampMs;
          state.maxMoveDuringPinch = 0;
        }
      } else {
        state.pinchBelowSinceMs = null;
      }
    } else if (state.smoothAperture >= this.cfg.pinchReleaseThreshold) {
      state.isPinched = false;
      state.pinchBelowSinceMs = null;
    }

    state.lastSeenMs = timestampMs;
  }
}
