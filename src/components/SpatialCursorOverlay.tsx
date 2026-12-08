import type { SpatialCursorState } from '../vision/spatialGestureEngine.ts';
import type { TrackedObjectState } from '../vision/universalTracker.ts';
import type { EyeGazeState } from '../vision/eyeGazeTracker.ts';
import type { OpticalFocusLock } from '../engine/glassesStore.ts';

interface SpatialCursorOverlayProps {
  cursor: SpatialCursorState;
  gaze: EyeGazeState;
  focusPoint: OpticalFocusLock | null;
  trackedObject: TrackedObjectState | null;
  zoomLevel: number;
  zoomHudVisible: boolean;
}

function firstWord(label: string): string {
  const clean = label.trim().split(/\s+/)[0] || 'Target';
  return clean.charAt(0).toUpperCase() + clean.slice(1).toLowerCase();
}

/**
 * Pure optical spatial overlays — zero icons, max 1-word tags:
 * 1. Universal Object Tracking lock frame + metric distance.
 * 2. Subtle front-camera iris gaze ring when active.
 * 3. Exact finger pinch-midpoint reticle right where thumb tip & index tip meet.
 * 4. Brief optical zoom numeral while zoomed > 1.04x.
 */
export function SpatialCursorOverlay({
  cursor,
  gaze,
  focusPoint,
  trackedObject,
  zoomLevel,
  zoomHudVisible,
}: SpatialCursorOverlayProps) {
  const ringScale = 1 - cursor.pinchProgress * 0.36;
  const ringOpacity = cursor.coasting ? 0.48 : 0.96;

  return (
    <div className="pointer-events-none fixed inset-0 z-25 overflow-hidden">
      {/* Universal Object Tracking Reticle (ANY named object) */}
      {trackedObject && (
        <div
          data-testid="object-tracking-reticle"
          className="absolute transition-all duration-100"
          style={{
            left: `${trackedObject.box.x * 100}%`,
            top: `${trackedObject.box.y * 100}%`,
            width: `${trackedObject.box.w * 100}%`,
            height: `${trackedObject.box.h * 100}%`,
          }}
        >
          <span className="absolute top-0 left-0 h-5 w-5 rounded-tl-xl border-t-2 border-l-2 border-emerald-300/95" />
          <span className="absolute top-0 right-0 h-5 w-5 rounded-tr-xl border-t-2 border-r-2 border-emerald-300/95" />
          <span className="absolute bottom-0 left-0 h-5 w-5 rounded-bl-xl border-b-2 border-l-2 border-emerald-300/95" />
          <span className="absolute bottom-0 right-0 h-5 w-5 rounded-br-xl border-b-2 border-r-2 border-emerald-300/95" />

          {/* Clean Liquid Glass pill: 1-word subject + metric distance */}
          <div className="absolute -top-8 left-0 flex items-center gap-2 rounded-full px-3 py-0.5 text-[11px] font-medium text-white liquid-glass-pill">
            <span>{firstWord(trackedObject.label)}</span>
            <span className="font-mono tabular-nums text-emerald-300">
              {trackedObject.distanceMeters.toFixed(1)}m
            </span>
          </div>
        </div>
      )}

      {/* Transient optical autofocus bracket */}
      {focusPoint && !trackedObject && (
        <div
          className="absolute -translate-x-1/2 -translate-y-1/2 transition-transform duration-150"
          style={{
            left: `${focusPoint.x * 100}%`,
            top: `${focusPoint.y * 100}%`,
          }}
        >
          <div className="relative h-14 w-14">
            <span className="absolute top-0 left-0 h-3 w-3 rounded-tl-md border-t-2 border-l-2 border-white/85" />
            <span className="absolute top-0 right-0 h-3 w-3 rounded-tr-md border-t-2 border-r-2 border-white/85" />
            <span className="absolute bottom-0 left-0 h-3 w-3 rounded-bl-md border-b-2 border-l-2 border-white/85" />
            <span className="absolute bottom-0 right-0 h-3 w-3 rounded-br-md border-b-2 border-r-2 border-white/85" />
          </div>
        </div>
      )}

      {/* Subtle Front-Camera Eye Gaze Halo */}
      {gaze.active && !cursor.visible && (
        <div
          data-testid="eye-gaze-ring"
          className="absolute -translate-x-1/2 -translate-y-1/2 transition-all duration-75"
          style={{
            left: `${gaze.x * 100}%`,
            top: `${gaze.y * 100}%`,
            opacity: gaze.isBlinking ? 0.15 : 0.42,
          }}
        >
          <div className="h-10 w-10 rounded-full border border-white/40 bg-white/[0.04]" />
        </div>
      )}

      {/* Two-hand optical zoom span */}
      {cursor.twoHandSpan && (
        <svg className="absolute inset-0 h-full w-full">
          <line
            x1={`${cursor.twoHandSpan.leftX * 100}%`}
            y1={`${cursor.twoHandSpan.leftY * 100}%`}
            x2={`${cursor.twoHandSpan.rightX * 100}%`}
            y2={`${cursor.twoHandSpan.rightY * 100}%`}
            stroke="rgba(255,255,255,0.6)"
            strokeWidth="1.5"
            strokeDasharray="4 6"
          />
          <circle
            cx={`${cursor.twoHandSpan.leftX * 100}%`}
            cy={`${cursor.twoHandSpan.leftY * 100}%`}
            r="5"
            fill="rgba(52,211,153,0.9)"
          />
          <circle
            cx={`${cursor.twoHandSpan.rightX * 100}%`}
            cy={`${cursor.twoHandSpan.rightY * 100}%`}
            r="5"
            fill="rgba(52,211,153,0.9)"
          />
        </svg>
      )}

      {/* Minimal translucent zoom numeral (ONLY briefly while zoomed > 1.04x) */}
      {zoomHudVisible && zoomLevel > 1.04 && (
        <div className="fixed bottom-6 right-6 rounded-full px-3.5 py-1 font-mono text-xs tabular-nums text-white liquid-glass-pill">
          {zoomLevel.toFixed(1)}×
        </div>
      )}

      {/* Exact Finger Pinch-Midpoint Reticle (right where thumb & index tips meet) */}
      {cursor.visible && (
        <>
          {!cursor.isPinched && (
            <>
              <div
                className="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/55"
                style={{ left: `${cursor.thumbX * 100}%`, top: `${cursor.thumbY * 100}%` }}
              />
              <div
                className="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/55"
                style={{ left: `${cursor.indexX * 100}%`, top: `${cursor.indexY * 100}%` }}
              />
            </>
          )}
          <div
            data-testid="exact-pinch-cursor"
            className="absolute -translate-x-1/2 -translate-y-1/2 will-change-transform"
            style={{
              left: `${cursor.x * 100}%`,
              top: `${cursor.y * 100}%`,
              opacity: ringOpacity,
            }}
          >
            <div
              className={`flex h-9 w-9 items-center justify-center rounded-full border transition-colors duration-75 ${
                cursor.isPinched
                  ? 'border-emerald-300 bg-emerald-400/30 shadow-[0_0_24px_rgba(52,211,153,0.75)]'
                  : 'border-white/80 bg-white/12 shadow-[0_0_18px_rgba(255,255,255,0.24)]'
              }`}
              style={{ transform: `scale(${ringScale})` }}
            >
              <div
                className={`rounded-full transition-all duration-75 ${
                  cursor.isPinched ? 'h-2.5 w-2.5 bg-white' : 'h-1.5 w-1.5 bg-white/90'
                }`}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
