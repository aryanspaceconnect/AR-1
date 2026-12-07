import type { SpatialCursorState } from '../vision/spatialGestureEngine.ts';
import type { OpticalFocusLock } from '../engine/glassesStore.ts';

interface SpatialCursorOverlayProps {
  cursor: SpatialCursorState;
  focusPoint: OpticalFocusLock | null;
  zoomLevel: number;
  zoomHudVisible: boolean;
}

/**
 * Pure optical spatial overlays — zero unnecessary object-tagging boxes.
 * Surfaces ONLY when the wearer raises a hand, locks optical focus, or zooms.
 */
export function SpatialCursorOverlay({
  cursor,
  focusPoint,
  zoomLevel,
  zoomHudVisible,
}: SpatialCursorOverlayProps) {
  const ringScale = 1 - cursor.pinchProgress * 0.34;
  const ringOpacity = cursor.coasting ? 0.52 : 0.94;

  return (
    <div className="pointer-events-none fixed inset-0 z-30 overflow-hidden">
      {/* Transient optical autofocus bracket (fades away cleanly after focus lock) */}
      {focusPoint && (
        <div
          className="absolute -translate-x-1/2 -translate-y-1/2 transition-transform duration-150"
          style={{
            left: `${focusPoint.x * 100}%`,
            top: `${focusPoint.y * 100}%`,
          }}
        >
          <div className="w-16 h-16 relative">
            <span className="absolute top-0 left-0 w-3.5 h-3.5 border-t-2 border-l-2 border-amber-300/95 rounded-tl-md" />
            <span className="absolute top-0 right-0 w-3.5 h-3.5 border-t-2 border-r-2 border-amber-300/95 rounded-tr-md" />
            <span className="absolute bottom-0 left-0 w-3.5 h-3.5 border-b-2 border-l-2 border-amber-300/95 rounded-bl-md" />
            <span className="absolute bottom-0 right-0 w-3.5 h-3.5 border-b-2 border-r-2 border-amber-300/95 rounded-br-md" />
            <span className="absolute inset-0 m-auto w-1.5 h-1.5 rounded-full bg-amber-200/90" />
          </div>
        </div>
      )}

      {/* Two-hand optical zoom bridge line + live magnification readout */}
      {cursor.twoHandSpan && (
        <svg className="absolute inset-0 w-full h-full">
          <line
            x1={`${cursor.twoHandSpan.leftX * 100}%`}
            y1={`${cursor.twoHandSpan.leftY * 100}%`}
            x2={`${cursor.twoHandSpan.rightX * 100}%`}
            y2={`${cursor.twoHandSpan.rightY * 100}%`}
            stroke="rgba(255,255,255,0.68)"
            strokeWidth="1.5"
            strokeDasharray="4 6"
          />
          <circle
            cx={`${cursor.twoHandSpan.leftX * 100}%`}
            cy={`${cursor.twoHandSpan.leftY * 100}%`}
            r="6"
            fill="rgba(56,189,248,0.9)"
          />
          <circle
            cx={`${cursor.twoHandSpan.rightX * 100}%`}
            cy={`${cursor.twoHandSpan.rightY * 100}%`}
            r="6"
            fill="rgba(56,189,248,0.9)"
          />
        </svg>
      )}

      {/* Minimal translucent zoom readout (ONLY briefly while actively zoomed > 1.04x) */}
      {zoomHudVisible && zoomLevel > 1.04 && (
        <div className="fixed top-6 right-6 px-3.5 py-1.5 rounded-full vision-glass-soft text-[12.5px] font-mono tabular-nums text-white/95">
          {zoomLevel.toFixed(1)}×
        </div>
      )}

      {/* Precision Hand-Ray Spatial Cursor (hidden completely when no hand is raised) */}
      {cursor.visible && (
        <div
          className="absolute -translate-x-1/2 -translate-y-1/2 will-change-transform"
          style={{
            left: `${cursor.x * 100}%`,
            top: `${cursor.y * 100}%`,
            opacity: ringOpacity,
          }}
        >
          <div
            className={`w-9 h-9 rounded-full border transition-colors duration-100 flex items-center justify-center ${
              cursor.isPinched
                ? 'border-sky-300 bg-sky-300/25 shadow-[0_0_22px_rgba(56,189,248,0.65)]'
                : 'border-white/75 bg-white/10 shadow-[0_0_16px_rgba(255,255,255,0.22)]'
            }`}
            style={{
              transform: `scale(${ringScale})`,
            }}
          >
            <div
              className={`rounded-full transition-all duration-75 ${
                cursor.isPinched
                  ? 'w-2.5 h-2.5 bg-white'
                  : 'w-1.5 h-1.5 bg-white/90'
              }`}
            />
          </div>
        </div>
      )}
    </div>
  );
}
