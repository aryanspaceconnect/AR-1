import type { SpatialCursorState } from '../vision/spatialGestureEngine.ts';
import type { BackSceneSubject } from '../vision/backSceneDetector.ts';

interface SpatialCursorOverlayProps {
  cursor: SpatialCursorState;
  visionLensActive: boolean;
  subjects: BackSceneSubject[];
  mirrorX: boolean;
  onInspectSubject: (label: string) => void;
}

export function SpatialCursorOverlay({
  cursor,
  visionLensActive,
  subjects,
  mirrorX,
  onInspectSubject,
}: SpatialCursorOverlayProps) {
  const radius = 15;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference * (1 - cursor.pinchProgress);

  return (
    <>
      {/* Scene Vision Lens reticles sit at z-10: over live camera feed, BEHIND floating spatial windows */}
      {visionLensActive && subjects.length > 0 && (
        <div className="fixed inset-0 pointer-events-none z-10 overflow-hidden">
          {subjects.map((subj) => {
            const leftPct = (mirrorX ? 1 - (subj.box.x + subj.box.w) : subj.box.x) * 100;
            const topPct = subj.box.y * 100;
            const widthPct = subj.box.w * 100;
            const heightPct = subj.box.h * 100;

            return (
              <div
                key={subj.id}
                style={{
                  left: `${leftPct.toFixed(2)}%`,
                  top: `${topPct.toFixed(2)}%`,
                  width: `${widthPct.toFixed(2)}%`,
                  height: `${heightPct.toFixed(2)}%`,
                }}
                className="absolute transition-[left,top,width,height] duration-150 ease-out"
              >
                <span className="absolute top-0 left-0 w-3.5 h-3.5 border-t-2 border-l-2 border-cyan-300/80 rounded-tl-md" />
                <span className="absolute top-0 right-0 w-3.5 h-3.5 border-t-2 border-r-2 border-cyan-300/80 rounded-tr-md" />
                <span className="absolute bottom-0 left-0 w-3.5 h-3.5 border-b-2 border-l-2 border-cyan-300/80 rounded-bl-md" />
                <span className="absolute bottom-0 right-0 w-3.5 h-3.5 border-b-2 border-r-2 border-cyan-300/80 rounded-br-md" />

                <button
                  type="button"
                  data-spatial-interactive="true"
                  onClick={() => onInspectSubject(subj.label)}
                  className="pointer-events-auto absolute -top-8 left-0 px-2.5 py-1 rounded-full vision-glass-soft text-[12px] font-medium text-white/95 hover:bg-white/20 transition-colors capitalize"
                >
                  {subj.label}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Hand-ray spatial cursor + two-hand zoom tether sit at z-50: always crisp above floating glass windows */}
      <div className="fixed inset-0 pointer-events-none z-50 overflow-hidden">
        {cursor.visible && cursor.twoHandSpan && (
          <svg className="absolute inset-0 w-full h-full">
            <line
              x1={`${cursor.twoHandSpan.leftX * 100}%`}
              y1={`${cursor.twoHandSpan.leftY * 100}%`}
              x2={`${cursor.twoHandSpan.rightX * 100}%`}
              y2={`${cursor.twoHandSpan.rightY * 100}%`}
              stroke="rgba(103, 232, 249, 0.55)"
              strokeWidth="1.5"
              strokeDasharray="4 4"
            />
            <circle
              cx={`${cursor.twoHandSpan.leftX * 100}%`}
              cy={`${cursor.twoHandSpan.leftY * 100}%`}
              r="7"
              fill="rgba(103, 232, 249, 0.35)"
              stroke="#67E8F9"
              strokeWidth="1.5"
            />
            <circle
              cx={`${cursor.twoHandSpan.rightX * 100}%`}
              cy={`${cursor.twoHandSpan.rightY * 100}%`}
              r="7"
              fill="rgba(103, 232, 249, 0.35)"
              stroke="#67E8F9"
              strokeWidth="1.5"
            />
          </svg>
        )}

        {cursor.visible && (
          <div
            style={{
              left: `${(cursor.x * 100).toFixed(2)}%`,
              top: `${(cursor.y * 100).toFixed(2)}%`,
              transform: 'translate(-50%, -50%)',
            }}
            className="absolute will-change-[left,top]"
          >
            <svg
              width="40"
              height="40"
              viewBox="0 0 40 40"
              className={`transition-transform duration-100 ${cursor.isPinched ? 'scale-90' : 'scale-100'}`}
            >
              <circle
                cx="20"
                cy="20"
                r={radius}
                fill={cursor.isPinched ? 'rgba(103, 232, 249, 0.22)' : 'rgba(255, 255, 255, 0.06)'}
                stroke="rgba(255, 255, 255, 0.42)"
                strokeWidth="1.4"
              />
              {cursor.pinchProgress > 0.04 && (
                <circle
                  cx="20"
                  cy="20"
                  r={radius}
                  fill="none"
                  stroke="#67E8F9"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeDasharray={circumference}
                  strokeDashoffset={strokeDashoffset}
                  transform="rotate(-90 20 20)"
                />
              )}
              <circle
                cx="20"
                cy="20"
                r={cursor.isPinched ? 3.5 : 2.2}
                fill={cursor.isPinched ? '#67E8F9' : '#FFFFFF'}
              />
            </svg>
          </div>
        )}
      </div>
    </>
  );
}
