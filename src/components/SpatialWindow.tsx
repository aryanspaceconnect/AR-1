import type { ReactNode, PointerEvent as ReactPointerEvent } from 'react';
import { useRef } from 'react';
import { X } from 'lucide-react';
import { glassesStore, type SpatialWindowRect } from '../engine/glassesStore.ts';

interface SpatialWindowProps {
  id: 'map' | 'coach';
  title: string;
  rect: SpatialWindowRect;
  widthClass: string;
  isHandDragging: boolean;
  headerRight?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}

export function SpatialWindow({
  id,
  title,
  rect,
  widthClass,
  isHandDragging,
  headerRight,
  onClose,
  children,
}: SpatialWindowProps) {
  const dragOriginRef = useRef<{ x: number; y: number } | null>(null);

  if (!rect.visible) return null;

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, input, a')) return;
    glassesStore.focusWindow(id);
    dragOriginRef.current = { x: e.clientX, y: e.clientY };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragOriginRef.current) return;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const dx = (e.clientX - dragOriginRef.current.x) / vw;
    const dy = (e.clientY - dragOriginRef.current.y) / vh;
    dragOriginRef.current = { x: e.clientX, y: e.clientY };
    glassesStore.moveWindowBy(id, dx, dy);
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragOriginRef.current) {
      dragOriginRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
  };

  return (
    <section
      data-spatial-window={id}
      onMouseDown={() => glassesStore.focusWindow(id)}
      style={{
        left: `${(rect.x * 100).toFixed(2)}%`,
        top: `${(rect.y * 100).toFixed(2)}%`,
        zIndex: rect.zIndex,
        transform: `scale(${rect.scale.toFixed(3)})`,
        transformOrigin: 'top left',
      }}
      className={`fixed ${widthClass} max-w-[92vw] vision-glass rounded-[28px] overflow-hidden transition-shadow duration-200 ${
        isHandDragging ? 'ring-2 ring-cyan-300/60 shadow-[0_32px_90px_rgba(0,0,0,0.6)]' : ''
      }`}
    >
      {/* VisionOS translucent top window grab bar */}
      <div
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="flex items-center justify-between gap-3 px-5 py-3.5 cursor-grab active:cursor-grabbing border-b border-white/10"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className="w-8 h-1 rounded-full bg-white/30 shrink-0"
            aria-hidden="true"
          />
          <h2 className="text-[14px] font-medium tracking-[-0.01em] text-white/95 truncate">
            {title}
          </h2>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {headerRight}
          <button
            type="button"
            data-spatial-interactive="true"
            onClick={onClose}
            aria-label={`Close ${title}`}
            className="w-7 h-7 rounded-full flex items-center justify-center bg-white/10 hover:bg-white/20 text-white/80 hover:text-white transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <div className="relative">{children}</div>
    </section>
  );
}
