import {
  clamp,
  OneEuroFilter1D,
  v3,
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
  | 'two_hand_zoom_end'
  | 'swipe_left'
  | 'swipe_right'
  | 'palm_glance'
  | 'depth_push';

export interface SpatialGestureEvent {
  type: SpatialGestureEventType;
  timestampMs: number;
  /** Normalized viewport screen coordinates [0..1] */
  x: number;
  y: number;
  /** Incremental drag delta in normalized viewport units */
  dx?: number;
  dy?: number;
  /** Relative scale factor for two-hand zoom (1.0 = anchor distance) */
  zoomScale?: number;
  /** Incremental scale step since last zoom frame */
  zoomDelta?: number;
  /** Relative depth change in cm (negative = pulled closer, positive = pushed away) */
  depthDeltaCm?: number;
  /** Primary hand executing the gesture */
  handedness?: Handedness;
}

export interface SpatialCursorState {
  visible: boolean;
  /** Stabilized viewport-normalized coordinates [0..1] */
  x: number;
  y: number;
  /** Raw unfiltered aiming coordinates before stabilization */
  rawX: number;
  rawY: number;
  /** Pinch closure progress [0 = open, 1 = fully pinched] */
  pinchProgress: number;
  /** Whether a pinch is actively engaged */
  isPinched: boolean;
  /** Active phase of the spatial state machine */
  phase: SpatialInteractionPhase;
  /** Active dominant hand driving cursor */
  primaryHand: Handedness | null;
  /** Smoothed metric depth of primary hand in cm */
  depthCm: number;
  /** True when coasting across a transient MediaPipe tracking dropout */
  coasting: boolean;
  /** Two-hand normalized anchor points when two-hand zoom is active */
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
  /** Pinch aperture threshold to engage pinch (normalized by palm length) */
  pinchEngageThreshold: number;
  /** Pinch aperture threshold to release pinch (hysteresis gap prevents chatter) */
  pinchReleaseThreshold: number;
  /** Aperture below which cursor enters anti-drift pre-pinch damping */
  prePinchThreshold: number;
  /** Minimum consecutive ms below engage threshold before confirming pinch */
  pinchConfirmMs: number;
  /** Warmup duration (ms) after fresh hand entry before gestures can trigger */
  entryWarmupMs: number;
  /** Maximum palm speed (cm/s) allowed to initiate a pinch (blocks fast swipe false clicks) */
  maxPinchInitiateSpeedCms: number;
  /** Normalized viewport distance beyond which PINCH_HOLD transitions to PINCH_DRAG */
  dragStartThresholdNorm: number;
  /** Maximum duration (ms) for a stationary pinch to qualify as a crisp click */
  maxClickDurationMs: number;
  /** Cooldown (ms) after click to prevent single-pinch bounce triggers */
  clickCooldownMs: number;
  /** Maximum inter-click interval (ms) to classify as a deliberate double_pinch */
  doublePinchWindowMs: number;
  /** Maximum normalized screen distance between two pinches to qualify as double_pinch */
  doublePinchMaxDistNorm: number;
  /** Maximum tracking dropout duration (ms) to coast smoothly before releasing */
  dropoutCoastMaxMs: number;
  /** Horizontal normalized velocity (widths/sec) required for open-palm air swipe */
  swipeVelocityThreshold: number;
  /** Minimum horizontal displacement (normalized width) for swipe */
  swipeDistanceThreshold: number;
  /** Cooldown (ms) after swipe to absorb return-swing recoil */
  swipeCooldownMs: number;
  /** Hold duration (ms) after a wrist flip into open palm facing wearer to trigger glance */
  palmGlanceHoldMs: number;
  /** Cooldown (ms) after palm glance */
  palmGlanceCooldownMs: number;
}

export const DEFAULT_SPATIAL_CONFIG: SpatialEngineConfig = {
  pinchEngageThreshold: 0.35,
  pinchReleaseThreshold: 0.48,
  prePinchThreshold: 0.62,
  pinchConfirmMs: 36,
  entryWarmupMs: 140,
  maxPinchInitiateSpeedCms: 46,
  dragStartThresholdNorm: 0.026,
  maxClickDurationMs: 680,
  clickCooldownMs: 135,
  doublePinchWindowMs: 440,
  doublePinchMaxDistNorm: 0.085,
  dropoutCoastMaxMs: 220,
  swipeVelocityThreshold: 1.25,
  swipeDistanceThreshold: 0.14,
  swipeCooldownMs: 620,
  palmGlanceHoldMs: 360,
  palmGlanceCooldownMs: 1300,
};

interface PerHandTrackerState {
  handedness: Handedness;
  firstSeenMs: number;
  lastSeenMs: number;
  reacquiredAtMs: number;
  cursorFilterX: OneEuroFilter1D;
  cursorFilterY: OneEuroFilter1D;
  depthFilter: OneEuroFilter1D;
  apertureFilter: OneEuroFilter1D;
  smoothX: number;
  smoothY: number;
  vx: number;
  vy: number;
  smoothDepthCm: number;
  smoothAperture: number;
  /** Pinch confirmation accumulator */
  pinchBelowSinceMs: number | null;
  isPinched: boolean;
  pinchAnchorX: number;
  pinchAnchorY: number;
  pinchStartMs: number;
  pinchStartDepthCm: number;
  lastDepthPushEmittedCm: number;
  /** Pre-pinch anchor lock to absorb thumb-index closure drift */
  prePinchLockX: number | null;
  prePinchLockY: number | null;
  prePinchPalmRefX: number;
  prePinchPalmRefY: number;
  /** Swipe tracking window */
  swipeStartX: number;
  swipeStartY: number;
  swipeStartMs: number;
  swipePeakVx: number;
  swipeTracking: boolean;
  /** Dynamic wrist-flip palm glance tracker (prevents stationary hover false triggers!) */
  sawNonPalmarRecentlyMs: number;
  palmGlanceArmed: boolean;
  palmGlanceStartMs: number | null;
  lastFrame: HandKinematicsFrame | null;
}

function createPerHandState(handedness: Handedness): PerHandTrackerState {
  return {
    handedness,
    firstSeenMs: -10_000,
    lastSeenMs: -10_000,
    reacquiredAtMs: -10_000,
    cursorFilterX: new OneEuroFilter1D(1.35, 0.85, 1.0),
    cursorFilterY: new OneEuroFilter1D(1.35, 0.85, 1.0),
    depthFilter: new OneEuroFilter1D(1.1, 0.25, 1.0),
    apertureFilter: new OneEuroFilter1D(4.2, 2.2, 1.0),
    smoothX: 0.5,
    smoothY: 0.5,
    vx: 0,
    vy: 0,
    smoothDepthCm: 55,
    smoothAperture: 1.0,
    pinchBelowSinceMs: null,
    isPinched: false,
    pinchAnchorX: 0.5,
    pinchAnchorY: 0.5,
    pinchStartMs: 0,
    pinchStartDepthCm: 55,
    lastDepthPushEmittedCm: 0,
    prePinchLockX: null,
    prePinchLockY: null,
    prePinchPalmRefX: 0.5,
    prePinchPalmRefY: 0.5,
    swipeStartX: 0.5,
    swipeStartY: 0.5,
    swipeStartMs: 0,
    swipePeakVx: 0,
    swipeTracking: false,
    sawNonPalmarRecentlyMs: -10_000,
    palmGlanceArmed: false,
    palmGlanceStartMs: null,
    lastFrame: null,
  };
}

/**
 * Computes a mechanically decoupled, ergonomically comfortable spatial aim point
 * from the hand's rigid metacarpal chassis rather than flexible fingertips,
 * preventing pinch closure from dragging the cursor off small UI targets.
 */
export function computeErgonomicRayPoint(frame: HandKinematicsFrame): { x: number; y: number } {
  const wrist = frame.normPoints[0];
  const indexMcp = frame.normPoints[5];
  const middleMcp = frame.normPoints[9];
  const indexPip = frame.normPoints[6];

  const chassisX = indexMcp.x * 0.5 + middleMcp.x * 0.28 + wrist.x * 0.12 + indexPip.x * 0.1;
  const chassisY = indexMcp.y * 0.5 + middleMcp.y * 0.28 + wrist.y * 0.12 + indexPip.y * 0.1;

  const palmSpanY = Math.hypot(middleMcp.x - wrist.x, middleMcp.y - wrist.y);
  const liftY = clamp(palmSpanY * 0.42, 0.03, 0.11);

  const depthGain = clamp(frame.depthCm / 54, 0.88, 1.38);
  const reachGain = 1.24 * depthGain;

  const centeredX = (chassisX - 0.5) * reachGain + 0.5;
  const centeredY = (chassisY - liftY - 0.5) * reachGain + 0.5;

  return {
    x: clamp(centeredX, 0.02, 0.98),
    y: clamp(centeredY, 0.02, 0.98),
  };
}

/**
 * Compensates pinhole depth for oblique hand foreshortening and clamps implausible jumps.
 */
export function computeStabilizedDepthCm(
  frame: HandKinematicsFrame,
  prevDepthCm: number,
  dtSec: number,
): number {
  const faceConfidence = clamp(Math.abs(frame.dorsalFacingCamera), 0.25, 1.0);
  const rawDepth = clamp(frame.depthCm, 18, 150);

  const maxStep = Math.max(4, 180 * clamp(dtSec, 1 / 120, 0.1));
  const clampedTarget = clamp(rawDepth, prevDepthCm - maxStep, prevDepthCm + maxStep);

  const trustWeight = faceConfidence < 0.45 ? 0.22 : 0.85;
  return prevDepthCm + (clampedTarget - prevDepthCm) * trustWeight;
}

/**
 * Production Spatial Hand-Eye Interaction & Gesture State Machine for Smart Glasses (v2 hardened).
 *
 * Hardened algorithmic guarantees:
 * 1. Pre-Pinch Anchor Lock: decouples fingertip pinch closure from cursor position (< 2px drift).
 * 2. Entry Warmup Gate (140ms): rejects distorted landmarks when a hand first enters camera view.
 * 3. Smooth Dropout Coasting & Anti-Teleport Re-Acquisition: survives 50-220ms MediaPipe dropouts
 *    mid-drag without dropping windows AND ramps back smoothly without velocity spikes.
 * 4. Dynamic Wrist-Flip Palm Glance: requires a genuine dorsal/neutral -> palm-up rotation transition
 *    so stationary open-palm hovering NEVER falsely toggles the dock.
 * 5. Strict Gesture Mutexes: fast ballistic swipes never misfire clicks; recoil swings never double-swipe;
 *    tight fists never pinch; two-hand pinch cleanly supersedes single-hand drag into smooth 3D zoom.
 */
export class SpatialGestureEngine {
  private readonly cfg: SpatialEngineConfig;
  private readonly hands: Record<Handedness, PerHandTrackerState> = {
    Right: createPerHandState('Right'),
    Left: createPerHandState('Left'),
  };

  private primaryHand: Handedness | null = null;
  private phase: SpatialInteractionPhase = 'IDLE';
  private dragActive = false;
  private lastDragX = 0.5;
  private lastDragY = 0.5;
  private lastClickMs = -10_000;
  private lastClickX = 0.5;
  private lastClickY = 0.5;
  private lastDoublePinchMs = -10_000;
  private lastSwipeMs = -10_000;
  private lastGlanceMs = -10_000;

  // Two-hand zoom state
  private twoHandActive = false;
  private twoHandAnchorDist = 0.25;
  private twoHandPrevScale = 1.0;
  private twoHandScaleFilter = new OneEuroFilter1D(2.0, 0.35, 1.0);

  constructor(config?: Partial<SpatialEngineConfig>) {
    this.cfg = { ...DEFAULT_SPATIAL_CONFIG, ...config };
  }

  reset(): void {
    this.hands.Right = createPerHandState('Right');
    this.hands.Left = createPerHandState('Left');
    this.primaryHand = null;
    this.phase = 'IDLE';
    this.dragActive = false;
    this.twoHandActive = false;
    this.twoHandAnchorDist = 0.25;
    this.twoHandPrevScale = 1.0;
    this.twoHandScaleFilter.reset();
    this.lastClickMs = -10_000;
    this.lastClickX = 0.5;
    this.lastClickY = 0.5;
    this.lastDoublePinchMs = -10_000;
    this.lastSwipeMs = -10_000;
    this.lastGlanceMs = -10_000;
  }

  update(frames: HandKinematicsFrame[], timestampMs: number): SpatialGestureOutput {
    const events: SpatialGestureEvent[] = [];
    const frameByHand: Partial<Record<Handedness, HandKinematicsFrame>> = {};

    for (const f of frames) {
      const existing = frameByHand[f.handedness];
      if (!existing || f.depthCm < existing.depthCm) {
        frameByHand[f.handedness] = f;
      }
    }

    // 1. Update per-hand kinematics, smoothing, and pinch hysteresis (or dropout coasting)
    for (const side of ['Right', 'Left'] as const) {
      const state = this.hands[side];
      const frame = frameByHand[side];

      if (frame) {
        this.updateTrackedHand(state, frame, timestampMs);
      } else {
        this.updateMissingHand(state, timestampMs);
      }
    }

    // 2. Determine active visible hands (either freshly tracked or within coast window)
    const rightActive = timestampMs - this.hands.Right.lastSeenMs <= this.cfg.dropoutCoastMaxMs;
    const leftActive = timestampMs - this.hands.Left.lastSeenMs <= this.cfg.dropoutCoastMaxMs;

    // 3. Two-Hand Pinch-Spread Zoom takes strict priority over single-hand drag
    if (rightActive && leftActive && this.hands.Right.isPinched && this.hands.Left.isPinched) {
      if (this.dragActive) {
        this.dragActive = false;
        events.push({
          type: 'pinch_drag_end',
          timestampMs,
          x: this.lastDragX,
          y: this.lastDragY,
          handedness: this.primaryHand ?? 'Right',
        });
      }

      const rx = this.hands.Right.smoothX;
      const ry = this.hands.Right.smoothY;
      const lx = this.hands.Left.smoothX;
      const ly = this.hands.Left.smoothY;
      const midX = (rx + lx) * 0.5;
      const midY = (ry + ly) * 0.5;

      const screenSpan = Math.max(0.05, Math.hypot(rx - lx, ry - ly));
      const worldSpan =
        this.hands.Right.lastFrame && this.hands.Left.lastFrame
          ? Math.max(
              0.04,
              v3.dist(this.hands.Right.lastFrame.palmCenter, this.hands.Left.lastFrame.palmCenter),
            )
          : screenSpan * 0.6;
      const fusedSpan = screenSpan * 0.65 + worldSpan * 0.35;

      if (!this.twoHandActive) {
        this.twoHandActive = true;
        this.twoHandAnchorDist = Math.max(0.06, fusedSpan);
        this.twoHandPrevScale = 1.0;
        this.twoHandScaleFilter.reset();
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
        const rawScale = clamp(fusedSpan / this.twoHandAnchorDist, 0.35, 3.2);
        const smoothScale = this.twoHandScaleFilter.filter(rawScale, timestampMs);
        const zoomDelta = smoothScale - this.twoHandPrevScale;
        this.twoHandPrevScale = smoothScale;
        this.phase = 'TWO_HAND_ZOOM';

        if (Math.abs(zoomDelta) > 0.004) {
          events.push({
            type: 'two_hand_zoom_update',
            timestampMs,
            x: midX,
            y: midY,
            zoomScale: smoothScale,
            zoomDelta,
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
          pinchProgress: 1,
          isPinched: true,
          phase: 'TWO_HAND_ZOOM',
          primaryHand: this.primaryHand ?? 'Right',
          depthCm: (this.hands.Right.smoothDepthCm + this.hands.Left.smoothDepthCm) * 0.5,
          coasting: !frameByHand.Right || !frameByHand.Left,
          twoHandSpan: {
            leftX: lx,
            leftY: ly,
            rightX: rx,
            rightY: ry,
            scale: this.twoHandPrevScale,
          },
        },
        events,
      };
    }

    if (this.twoHandActive) {
      this.twoHandActive = false;
      const midX = (this.hands.Right.smoothX + this.hands.Left.smoothX) * 0.5;
      const midY = (this.hands.Right.smoothY + this.hands.Left.smoothY) * 0.5;
      events.push({
        type: 'two_hand_zoom_end',
        timestampMs,
        x: midX,
        y: midY,
        zoomScale: this.twoHandPrevScale,
      });
      this.lastClickMs = timestampMs;
      this.hands.Right.pinchStartMs = timestampMs - this.cfg.maxClickDurationMs - 100;
      this.hands.Left.pinchStartMs = timestampMs - this.cfg.maxClickDurationMs - 100;
    }

    // 4. Select primary hand with sticky hysteresis
    this.primaryHand = this.selectPrimaryHand(rightActive, leftActive);

    if (!this.primaryHand) {
      if (this.dragActive) {
        this.dragActive = false;
        events.push({
          type: 'pinch_drag_end',
          timestampMs,
          x: this.lastDragX,
          y: this.lastDragY,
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
          pinchProgress: 0,
          isPinched: false,
          phase: 'IDLE',
          primaryHand: null,
          depthCm: 55,
          coasting: false,
          twoHandSpan: null,
        },
        events,
      };
    }

    const active = this.hands[this.primaryHand];
    const activeFrame = frameByHand[this.primaryHand];
    const coasting = !activeFrame;

    // 5. Evaluate single-hand interactions
    this.evaluatePrimaryInteractions(active, activeFrame ?? null, timestampMs, events);

    const pinchProgress = clamp(
      (this.cfg.prePinchThreshold - active.smoothAperture) /
        Math.max(this.cfg.prePinchThreshold - this.cfg.pinchEngageThreshold, 0.05),
      0,
      1,
    );

    const rawAim = activeFrame
      ? computeErgonomicRayPoint(activeFrame)
      : { x: active.smoothX, y: active.smoothY };

    return {
      cursor: {
        visible: true,
        x: active.smoothX,
        y: active.smoothY,
        rawX: rawAim.x,
        rawY: rawAim.y,
        pinchProgress: active.isPinched ? 1 : pinchProgress,
        isPinched: active.isPinched,
        phase: this.phase,
        primaryHand: this.primaryHand,
        depthCm: active.smoothDepthCm,
        coasting,
        twoHandSpan: null,
      },
      events,
    };
  }

  private selectPrimaryHand(rightActive: boolean, leftActive: boolean): Handedness | null {
    if (!rightActive && !leftActive) return null;
    if (rightActive && !leftActive) return 'Right';
    if (!rightActive && leftActive) return 'Left';

    // Strict lock: never hijack primary hand while actively pinched or dragging
    if (this.primaryHand && (this.hands[this.primaryHand].isPinched || this.dragActive)) {
      return this.primaryHand;
    }

    if (this.hands.Right.isPinched && !this.hands.Left.isPinched) return 'Right';
    if (this.hands.Left.isPinched && !this.hands.Right.isPinched) return 'Left';

    // Ignore passive resting hand at bottom edge of frame
    const rightResting =
      this.hands.Right.smoothY > 0.88 && (this.hands.Right.lastFrame?.handSpeedCms ?? 0) < 6;
    const leftResting =
      this.hands.Left.smoothY > 0.88 && (this.hands.Left.lastFrame?.handSpeedCms ?? 0) < 6;
    if (rightResting && !leftResting) return 'Left';
    if (leftResting && !rightResting) return 'Right';

    if (this.primaryHand) {
      const other: Handedness = this.primaryHand === 'Right' ? 'Left' : 'Right';
      if (this.hands[other].smoothDepthCm + 12 < this.hands[this.primaryHand].smoothDepthCm) {
        return other;
      }
      return this.primaryHand;
    }

    return 'Right';
  }

  private updateTrackedHand(
    state: PerHandTrackerState,
    frame: HandKinematicsFrame,
    timestampMs: number,
  ): void {
    const gapMs = timestampMs - state.lastSeenMs;
    const isFreshAppearance = gapMs > this.cfg.dropoutCoastMaxMs;
    const isDropoutReacquire = !isFreshAppearance && gapMs > 45;
    const dtSec = isFreshAppearance ? 1 / 60 : clamp(gapMs / 1000, 1 / 240, 0.15);

    const rawAim = computeErgonomicRayPoint(frame);
    const prevX = state.smoothX;
    const prevY = state.smoothY;
    const rawAperture = clamp(frame.pinchApertureNorm, 0.05, 2.2);

    if (isFreshAppearance) {
      state.firstSeenMs = timestampMs;
      state.reacquiredAtMs = -10_000;
      state.cursorFilterX.reset();
      state.cursorFilterY.reset();
      state.depthFilter.reset();
      state.apertureFilter.reset();
      state.smoothAperture = state.apertureFilter.filter(rawAperture, timestampMs);
      state.smoothDepthCm = state.depthFilter.filter(clamp(frame.depthCm, 18, 150), timestampMs);
      state.smoothX = state.cursorFilterX.filter(rawAim.x, timestampMs);
      state.smoothY = state.cursorFilterY.filter(rawAim.y, timestampMs);
      state.vx = 0;
      state.vy = 0;
      state.pinchBelowSinceMs = null;
      state.prePinchLockX = null;
      state.prePinchLockY = null;
      state.swipeTracking = false;
      state.palmGlanceArmed = false;
      state.palmGlanceStartMs = null;
      state.sawNonPalmarRecentlyMs = frame.dorsalFacingCamera > -0.25 ? timestampMs : -10_000;
    } else {
      if (isDropoutReacquire) {
        state.reacquiredAtMs = timestampMs;
        // Re-seed filters cleanly at current coasted position so there's zero teleport spike
        state.cursorFilterX.reset();
        state.cursorFilterY.reset();
        state.cursorFilterX.filter(prevX, timestampMs - 16);
        state.cursorFilterY.filter(prevY, timestampMs - 16);
      }

      state.smoothAperture = state.apertureFilter.filter(rawAperture, timestampMs);
      const stabilizedDepth = computeStabilizedDepthCm(frame, state.smoothDepthCm, dtSec);
      state.smoothDepthCm = state.depthFilter.filter(stabilizedDepth, timestampMs);

      // Smooth rate-limited re-acquisition target over 160ms so cursor never teleports after dropout
      let aimTargetX = rawAim.x;
      let aimTargetY = rawAim.y;
      const sinceReacquire = timestampMs - state.reacquiredAtMs;
      if (sinceReacquire >= 0 && sinceReacquire < 160) {
        const frameScale = isDropoutReacquire ? 1 : clamp(dtSec * 60, 0.5, 1.5);
        const maxSlew = (0.02 + (sinceReacquire / 160) * 0.014) * frameScale;
        const dx = aimTargetX - prevX;
        const dy = aimTargetY - prevY;
        const dist = Math.hypot(dx, dy);
        if (dist > maxSlew) {
          aimTargetX = prevX + (dx / dist) * maxSlew;
          aimTargetY = prevY + (dy / dist) * maxSlew;
        }
      }

      let filteredX = state.cursorFilterX.filter(aimTargetX, timestampMs);
      let filteredY = state.cursorFilterY.filter(aimTargetY, timestampMs);

      // Micro-tremor deadband (~2.5px at 1440px = 0.0018) when hovering slowly
      const rawStep = Math.hypot(filteredX - prevX, filteredY - prevY);
      if (rawStep < 0.0018 && !state.isPinched) {
        filteredX = prevX;
        filteredY = prevY;
      }

      // ANTI-PINCH-DRIFT ("Pinch-Lock Anchor")
      const palmNormX = frame.normPoints[9].x;
      const palmNormY = frame.normPoints[9].y;

      if (!state.isPinched && state.smoothAperture < this.cfg.prePinchThreshold) {
        if (state.prePinchLockX === null || state.prePinchLockY === null) {
          state.prePinchLockX = prevX;
          state.prePinchLockY = prevY;
          state.prePinchPalmRefX = palmNormX;
          state.prePinchPalmRefY = palmNormY;
        }
        const palmShift = Math.hypot(
          palmNormX - state.prePinchPalmRefX,
          palmNormY - state.prePinchPalmRefY,
        );
        if (palmShift < 0.024) {
          const closureRatio = clamp(
            (state.smoothAperture - this.cfg.pinchEngageThreshold) /
              Math.max(this.cfg.prePinchThreshold - this.cfg.pinchEngageThreshold, 0.05),
            0,
            1,
          );
          const damping = Math.pow(closureRatio, 1.8) * 0.25;
          filteredX = state.prePinchLockX + (filteredX - state.prePinchLockX) * damping;
          filteredY = state.prePinchLockY + (filteredY - state.prePinchLockY) * damping;
        } else {
          state.prePinchLockX = filteredX;
          state.prePinchLockY = filteredY;
          state.prePinchPalmRefX = palmNormX;
          state.prePinchPalmRefY = palmNormY;
        }
      } else if (!state.isPinched) {
        state.prePinchLockX = null;
        state.prePinchLockY = null;
      }

      state.smoothX = clamp(filteredX, 0.015, 0.985);
      state.smoothY = clamp(filteredY, 0.015, 0.985);

      const instVx = (state.smoothX - prevX) / dtSec;
      const instVy = (state.smoothY - prevY) / dtSec;
      const velAlpha = 1 - Math.exp(-14 * dtSec);
      state.vx = state.vx + (instVx - state.vx) * velAlpha;
      state.vy = state.vy + (instVy - state.vy) * velAlpha;
    }

    // Track wrist-flip transition for deliberate Palm-Glance (dorsal/neutral -> palmar facing wearer)
    if (frame.dorsalFacingCamera > -0.22) {
      state.sawNonPalmarRecentlyMs = timestampMs;
      state.palmGlanceArmed = true;
      state.palmGlanceStartMs = null;
    }

    // Pinch hysteresis + warmup gate + velocity gating + tight-fist rejection
    const warmedUp = timestampMs - state.firstSeenMs >= this.cfg.entryWarmupMs;
    const inSwipeRefractory = timestampMs - this.lastSwipeMs < 320;
    const handTooFastForPinch = frame.handSpeedCms > this.cfg.maxPinchInitiateSpeedCms;
    const isTightFist = frame.isFist && frame.fingers[2].curl > 0.72 && frame.fingers[3].curl > 0.72;

    if (!state.isPinched) {
      if (
        warmedUp &&
        state.smoothAperture <= this.cfg.pinchEngageThreshold &&
        !handTooFastForPinch &&
        !inSwipeRefractory &&
        !isTightFist
      ) {
        if (state.pinchBelowSinceMs === null) {
          state.pinchBelowSinceMs = timestampMs;
        }
        if (timestampMs - state.pinchBelowSinceMs >= this.cfg.pinchConfirmMs) {
          state.isPinched = true;
          state.pinchAnchorX = state.prePinchLockX ?? state.smoothX;
          state.pinchAnchorY = state.prePinchLockY ?? state.smoothY;
          state.smoothX = state.pinchAnchorX;
          state.smoothY = state.pinchAnchorY;
          state.pinchStartMs = timestampMs;
          state.pinchStartDepthCm = state.smoothDepthCm;
          state.lastDepthPushEmittedCm = 0;
          state.swipeTracking = false;
          state.palmGlanceStartMs = null;
          state.palmGlanceArmed = false;
        }
      } else {
        state.pinchBelowSinceMs = null;
      }
    } else {
      if (state.smoothAperture >= this.cfg.pinchReleaseThreshold) {
        state.isPinched = false;
        state.pinchBelowSinceMs = null;
        state.prePinchLockX = null;
        state.prePinchLockY = null;
      }
    }

    state.lastSeenMs = timestampMs;
    state.lastFrame = frame;
  }

  private updateMissingHand(state: PerHandTrackerState, timestampMs: number): void {
    const missingMs = timestampMs - state.lastSeenMs;
    if (missingMs <= this.cfg.dropoutCoastMaxMs && state.lastSeenMs > 0) {
      const dtSec = 1 / 60;
      const decay = Math.exp(-9 * dtSec);
      state.vx *= decay;
      state.vy *= decay;
      state.smoothX = clamp(state.smoothX + state.vx * dtSec, 0.015, 0.985);
      state.smoothY = clamp(state.smoothY + state.vy * dtSec, 0.015, 0.985);
    } else {
      state.isPinched = false;
      state.pinchBelowSinceMs = null;
      state.prePinchLockX = null;
      state.prePinchLockY = null;
      state.swipeTracking = false;
      state.palmGlanceStartMs = null;
      state.palmGlanceArmed = false;
      state.vx = 0;
      state.vy = 0;
    }
  }

  private evaluatePrimaryInteractions(
    state: PerHandTrackerState,
    frame: HandKinematicsFrame | null,
    timestampMs: number,
    events: SpatialGestureEvent[],
  ): void {
    const wasPinchPhase = this.phase === 'PINCH_HOLD' || this.phase === 'PINCH_DRAG';

    // A. Active Pinch (PINCH_HOLD -> PINCH_DRAG + Z-depth push)
    if (state.isPinched) {
      const distFromAnchor = Math.hypot(
        state.smoothX - state.pinchAnchorX,
        state.smoothY - state.pinchAnchorY,
      );
      const depthDeltaCm = state.smoothDepthCm - state.pinchStartDepthCm;

      if (!this.dragActive) {
        if (distFromAnchor >= this.cfg.dragStartThresholdNorm) {
          this.dragActive = true;
          this.phase = 'PINCH_DRAG';
          this.lastDragX = state.smoothX;
          this.lastDragY = state.smoothY;
          events.push({
            type: 'pinch_drag_start',
            timestampMs,
            x: state.pinchAnchorX,
            y: state.pinchAnchorY,
            dx: state.smoothX - state.pinchAnchorX,
            dy: state.smoothY - state.pinchAnchorY,
            depthDeltaCm,
            handedness: state.handedness,
          });
        } else {
          this.phase = 'PINCH_HOLD';
        }
      } else {
        this.phase = 'PINCH_DRAG';
        const dx = state.smoothX - this.lastDragX;
        const dy = state.smoothY - this.lastDragY;

        if (Math.abs(dx) > 0.0005 || Math.abs(dy) > 0.0005) {
          this.lastDragX = state.smoothX;
          this.lastDragY = state.smoothY;
          events.push({
            type: 'pinch_drag_move',
            timestampMs,
            x: state.smoothX,
            y: state.smoothY,
            dx,
            dy,
            depthDeltaCm,
            handedness: state.handedness,
          });
        }

        if (Math.abs(depthDeltaCm - state.lastDepthPushEmittedCm) >= 4.5) {
          state.lastDepthPushEmittedCm = depthDeltaCm;
          events.push({
            type: 'depth_push',
            timestampMs,
            x: state.smoothX,
            y: state.smoothY,
            depthDeltaCm,
            handedness: state.handedness,
          });
        }
      }
      return;
    }

    // B. Pinch release
    if (wasPinchPhase) {
      if (this.dragActive) {
        this.dragActive = false;
        events.push({
          type: 'pinch_drag_end',
          timestampMs,
          x: state.smoothX,
          y: state.smoothY,
          depthDeltaCm: state.smoothDepthCm - state.pinchStartDepthCm,
          handedness: state.handedness,
        });
      } else {
        const holdDurationMs = timestampMs - state.pinchStartMs;
        const sinceLastClick = timestampMs - this.lastClickMs;
        const canClick = sinceLastClick >= this.cfg.clickCooldownMs;
        if (holdDurationMs <= this.cfg.maxClickDurationMs && canClick) {
          const clickDist = Math.hypot(
            state.pinchAnchorX - this.lastClickX,
            state.pinchAnchorY - this.lastClickY,
          );
          const isDouble =
            sinceLastClick <= this.cfg.doublePinchWindowMs &&
            clickDist <= this.cfg.doublePinchMaxDistNorm &&
            timestampMs - this.lastDoublePinchMs >= 650;

          if (isDouble) {
            this.lastDoublePinchMs = timestampMs;
            this.lastClickMs = -10_000;
            events.push({
              type: 'double_pinch',
              timestampMs,
              x: state.pinchAnchorX,
              y: state.pinchAnchorY,
              handedness: state.handedness,
            });
          } else {
            this.lastClickMs = timestampMs;
            this.lastClickX = state.pinchAnchorX;
            this.lastClickY = state.pinchAnchorY;
            events.push({
              type: 'pinch_click',
              timestampMs,
              x: state.pinchAnchorX,
              y: state.pinchAnchorY,
              handedness: state.handedness,
            });
          }
        }
      }
    }

    // C. Hover / Pre-Pinch
    this.phase = state.smoothAperture < this.cfg.prePinchThreshold ? 'PRE_PINCH' : 'HOVER';

    if (!frame) return;

    const warmedUp = timestampMs - state.firstSeenMs >= this.cfg.entryWarmupMs;
    const recentlyReacquired = timestampMs - state.reacquiredAtMs < 110;

    // D. Open-palm ballistic lateral air-swipe detection
    const canSwipe =
      warmedUp &&
      !recentlyReacquired &&
      timestampMs - this.lastSwipeMs >= this.cfg.swipeCooldownMs &&
      frame.fingerCurlAverage < 0.45 &&
      state.smoothAperture > this.cfg.prePinchThreshold;

    if (canSwipe) {
      const absVx = Math.abs(state.vx);
      const absVy = Math.abs(state.vy);
      const isHorizontalMotion = absVx > 0.55 && absVx > absVy * 1.9;

      if (isHorizontalMotion) {
        if (!state.swipeTracking) {
          state.swipeTracking = true;
          state.swipeStartX = state.smoothX;
          state.swipeStartY = state.smoothY;
          state.swipeStartMs = timestampMs;
          state.swipePeakVx = state.vx;
        } else {
          if (Math.sign(state.vx) !== Math.sign(state.swipePeakVx)) {
            state.swipeStartX = state.smoothX;
            state.swipeStartY = state.smoothY;
            state.swipeStartMs = timestampMs;
            state.swipePeakVx = state.vx;
          } else if (Math.abs(state.vx) > Math.abs(state.swipePeakVx)) {
            state.swipePeakVx = state.vx;
          }

          const dispX = state.smoothX - state.swipeStartX;
          const dispY = state.smoothY - state.swipeStartY;
          const elapsed = timestampMs - state.swipeStartMs;

          if (
            elapsed >= 45 &&
            elapsed <= 420 &&
            Math.abs(dispX) >= this.cfg.swipeDistanceThreshold &&
            Math.abs(dispX) > Math.abs(dispY) * 2.0 &&
            Math.abs(state.swipePeakVx) >= this.cfg.swipeVelocityThreshold
          ) {
            this.lastSwipeMs = timestampMs;
            state.swipeTracking = false;
            events.push({
              type: dispX > 0 ? 'swipe_right' : 'swipe_left',
              timestampMs,
              x: state.smoothX,
              y: state.smoothY,
              dx: dispX,
              handedness: state.handedness,
            });
            return;
          }
        }
      } else {
        state.swipeTracking = false;
      }
    } else {
      state.swipeTracking = false;
    }

    // E. Deliberate Wrist-Flip Palm Glance:
    // Must have transitioned from dorsal/neutral orientation within the last 1.2s into a steady
    // open palm facing the wearer, so normal open-hand hovering NEVER triggers false dock toggles!
    const palmFacingWearer =
      warmedUp &&
      state.palmGlanceArmed &&
      timestampMs - state.sawNonPalmarRecentlyMs <= 1400 &&
      frame.isOpenPalm &&
      frame.dorsalFacingCamera < -0.64 &&
      frame.handSpeedCms < 22 &&
      timestampMs - this.lastGlanceMs >= this.cfg.palmGlanceCooldownMs;

    if (palmFacingWearer) {
      if (state.palmGlanceStartMs === null) {
        state.palmGlanceStartMs = timestampMs;
      } else if (timestampMs - state.palmGlanceStartMs >= this.cfg.palmGlanceHoldMs) {
        this.lastGlanceMs = timestampMs;
        state.palmGlanceStartMs = null;
        state.palmGlanceArmed = false;
        events.push({
          type: 'palm_glance',
          timestampMs,
          x: state.smoothX,
          y: state.smoothY,
          handedness: state.handedness,
        });
      }
    } else {
      state.palmGlanceStartMs = null;
    }
  }
}
