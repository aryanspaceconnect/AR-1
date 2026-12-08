import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { glassesStore } from '../engine/glassesStore.ts';
import { glassesController } from '../engine/glassesController.ts';
import {
  applyImuParallax,
  DEFAULT_SPATIAL_GRID_CONFIG,
  type SpatialOverlayItem,
} from '../vision/spatialGrid.ts';
import { DEPTH_SCALE_STOPS } from '../vision/opticalVisionEngine.ts';

function wrapSvgAsTransparentSrcDoc(svgMarkup: string): string {
  const trimmed = svgMarkup.trim();
  if (/^<!doctype|^<html/i.test(trimmed)) return trimmed;
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  html, body {
    margin: 0;
    padding: 0;
    width: 100%;
    height: 100%;
    background: transparent;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  svg {
    width: 100%;
    height: 100%;
    display: block;
  }
</style>
</head>
<body>${trimmed}</body>
</html>`;
}

function buildOverlaySrcDoc(item: SpatialOverlayItem): string {
  if (item.kind === 'svg') {
    return wrapSvgAsTransparentSrcDoc(item.content);
  }
  return item.content;
}

function singleWord(text: string, fallback = 'Item'): string {
  const first = text
    .trim()
    .replace(/[^a-zA-Z0-9.-]+/g, ' ')
    .trim()
    .split(/\s+/)[0];
  return (first || fallback).slice(0, 14);
}

export function LiquidGlassHud() {
  const state = useSyncExternalStore(
    glassesStore.subscribe,
    glassesStore.getSnapshot,
    glassesStore.getSnapshot,
  );

  const [trackInput, setTrackInput] = useState('');
  const [shelfMode, setShelfMode] = useState<'files' | 'memory'>('files');
  const draggingOverlayRef = useRef<string | null>(null);

  // React 19 ref callback for smooth auto-scrolling file reader (strictly ZERO useEffect!)
  const readerScrollRef = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    let rafId = 0;
    let lastTs = performance.now();
    let fractional = 0;

    const step = (now: number) => {
      rafId = window.requestAnimationFrame(step);
      const dt = Math.min(0.08, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;

      const snap = glassesStore.getSnapshot();
      if (!snap.openReaderFileId || !snap.readerAutoScroll) return;

      const maxScroll = el.scrollHeight - el.clientHeight;
      if (maxScroll <= 2) return;

      // Smooth reading velocity: 28 px/sec at 1.0x speed
      fractional += 28 * snap.readerScrollSpeed * dt;
      if (fractional >= 0.5) {
        const whole = Math.floor(fractional);
        fractional -= whole;
        const nextTop = el.scrollTop + whole;
        if (nextTop >= maxScroll) {
          el.scrollTop = maxScroll;
        } else {
          el.scrollTop = nextTop;
        }
      }
    };

    rafId = window.requestAnimationFrame(step);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, []);

  if (state.onboardingOpen) return null;

  const isLive = state.voiceStatus === 'live' || state.voiceStatus === 'connecting';
  const isDepth = state.opticalMode === 'depth_map';
  const isTracking = state.objectTrackingActive;
  const openFile = state.openReaderFileId
    ? state.workspaceFiles.find((f) => f.fileId === state.openReaderFileId) ?? null
    : null;

  const gridCols = DEFAULT_SPATIAL_GRID_CONFIG.cols;
  const gridRows = DEFAULT_SPATIAL_GRID_CONFIG.rows;

  return (
    <div className="pointer-events-none fixed inset-0 z-20 select-none overflow-hidden">
      {/* Subtle 12x8 Virtual Spatial Grid anchors — visible ONLY while actively dragging an overlay */}
      {state.activeGrabItemId && (
        <div
          data-testid="virtual-spatial-grid"
          className="pointer-events-none fixed inset-0 z-15"
          style={{
            paddingLeft: `${DEFAULT_SPATIAL_GRID_CONFIG.marginX * 100}%`,
            paddingRight: `${DEFAULT_SPATIAL_GRID_CONFIG.marginX * 100}%`,
            paddingTop: `${DEFAULT_SPATIAL_GRID_CONFIG.marginY * 100}%`,
            paddingBottom: `${DEFAULT_SPATIAL_GRID_CONFIG.marginY * 100}%`,
          }}
        >
          <div
            className="grid h-full w-full"
            style={{
              gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))`,
              gridTemplateRows: `repeat(${gridRows}, minmax(0, 1fr))`,
            }}
          >
            {Array.from({ length: gridCols * gridRows }).map((_, idx) => (
              <div key={idx} className="flex items-center justify-center">
                <span className="h-1 w-1 rounded-full bg-white/30" />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Top-center Apple Vision Pro Liquid Glass Capsule — ZERO icons, STRICTLY 1-word labels */}
      <nav
        aria-label="HUX controls"
        data-testid="liquid-glass-capsule"
        className="pointer-events-auto fixed top-5 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-full px-1.5 py-1.5 liquid-glass-pill"
      >
        <button
          type="button"
          data-spatial-interactive="true"
          data-testid="hud-btn-live"
          onClick={() => void glassesController.toggleVoiceLive()}
          className={`rounded-full px-3.5 py-1.5 text-[12px] font-medium tracking-tight transition ${
            isLive
              ? 'bg-emerald-400/28 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.45)]'
              : 'text-white/80 hover:bg-white/12 hover:text-white'
          }`}
        >
          Live
        </button>

        <button
          type="button"
          data-spatial-interactive="true"
          data-testid="hud-btn-depth"
          onClick={() => glassesController.toggleDepthMode()}
          className={`rounded-full px-3.5 py-1.5 text-[12px] font-medium tracking-tight transition ${
            isDepth
              ? 'bg-white/24 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.48)]'
              : 'text-white/80 hover:bg-white/12 hover:text-white'
          }`}
        >
          Depth
        </button>

        <button
          type="button"
          data-spatial-interactive="true"
          data-testid="hud-btn-scan"
          disabled={state.scanning}
          onClick={() => void glassesController.performSpatialScan()}
          className={`rounded-full px-3.5 py-1.5 text-[12px] font-medium tracking-tight transition ${
            state.scanning
              ? 'bg-emerald-400/24 text-emerald-100'
              : 'text-white/80 hover:bg-white/12 hover:text-white'
          }`}
        >
          {state.scanning ? 'Scanning' : 'Scan'}
        </button>

        <button
          type="button"
          data-spatial-interactive="true"
          data-testid="hud-btn-track"
          onClick={() => {
            if (isTracking) {
              glassesController.stopObjectTracking();
            } else {
              glassesController.toggleTrackPrompt();
            }
          }}
          className={`rounded-full px-3.5 py-1.5 text-[12px] font-medium tracking-tight transition ${
            isTracking || state.trackPromptOpen
              ? 'bg-emerald-400/28 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.45)]'
              : 'text-white/80 hover:bg-white/12 hover:text-white'
          }`}
        >
          {isTracking ? 'Stop' : 'Track'}
        </button>

        <button
          type="button"
          data-spatial-interactive="true"
          data-testid="hud-btn-files"
          onClick={() => glassesController.toggleFileShelf()}
          className={`rounded-full px-3.5 py-1.5 text-[12px] font-medium tracking-tight transition ${
            state.fileShelfOpen || openFile
              ? 'bg-white/24 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.48)]'
              : 'text-white/80 hover:bg-white/12 hover:text-white'
          }`}
        >
          Files
        </button>
      </nav>

      {/* Minimal universal Track target input (only when user taps Track) */}
      {state.trackPromptOpen && (
        <form
          data-testid="track-target-form"
          onSubmit={(e) => {
            e.preventDefault();
            const q = trackInput.trim();
            if (!q) return;
            setTrackInput('');
            void glassesController.startObjectTracking(q);
          }}
          className="pointer-events-auto fixed top-20 left-1/2 z-30 flex w-[min(320px,84vw)] -translate-x-1/2 items-center gap-2 rounded-full px-3.5 py-2 liquid-glass-pill"
        >
          <input
            type="text"
            value={trackInput}
            onChange={(e) => setTrackInput(e.target.value)}
            placeholder="cup, laptop, person..."
            autoFocus
            className="flex-1 bg-transparent text-[13px] text-white placeholder:text-white/45 focus:outline-none"
          />
          <button
            type="submit"
            data-spatial-interactive="true"
            className="rounded-full bg-white/22 px-3 py-1 text-[12px] font-medium text-white transition hover:bg-white/32"
          >
            Lock
          </button>
        </form>
      )}

      {/* Minimal Files & Memories popover (only when user taps Files) */}
      {state.fileShelfOpen && (
        <div
          data-testid="files-shelf-popover"
          className="pointer-events-auto fixed top-20 left-1/2 z-30 w-[min(340px,86vw)] -translate-x-1/2 rounded-3xl p-3.5 liquid-glass-sheet"
        >
          <div className="mb-2.5 flex items-center justify-between px-1">
            <div className="flex items-center gap-1">
              <button
                type="button"
                data-spatial-interactive="true"
                onClick={() => setShelfMode('files')}
                className={`rounded-full px-3 py-1 text-[12px] font-medium transition ${
                  shelfMode === 'files' ? 'bg-white/20 text-white' : 'text-white/60 hover:text-white'
                }`}
              >
                Files
              </button>
              <button
                type="button"
                data-spatial-interactive="true"
                onClick={() => setShelfMode('memory')}
                className={`rounded-full px-3 py-1 text-[12px] font-medium transition ${
                  shelfMode === 'memory'
                    ? 'bg-white/20 text-white'
                    : 'text-white/60 hover:text-white'
                }`}
              >
                Memory
              </button>
            </div>
            <button
              type="button"
              data-spatial-interactive="true"
              onClick={() => glassesController.toggleFileShelf(false)}
              className="rounded-full px-2.5 py-1 text-[12px] text-white/65 transition hover:bg-white/12 hover:text-white"
            >
              Close
            </button>
          </div>

          {shelfMode === 'files' ? (
            <div className="max-h-60 space-y-1 overflow-y-auto reader-scroll-hide">
              {state.workspaceFiles.map((file) => (
                <button
                  key={file.fileId}
                  type="button"
                  data-spatial-interactive="true"
                  data-testid={`file-item-${file.fileId}`}
                  onClick={() => glassesController.openFileById(file.fileId)}
                  className="flex w-full items-center justify-between rounded-2xl px-3 py-2 text-left text-[13px] text-white/90 transition hover:bg-white/12"
                >
                  <span className="truncate font-medium">{file.name}</span>
                  <span className="ml-2 font-mono text-[10px] text-white/50">{file.language}</span>
                </button>
              ))}
              {state.workspaceFiles.length === 0 && (
                <div className="px-3 py-4 text-center text-[12px] text-white/50">Empty</div>
              )}
            </div>
          ) : (
            <div className="max-h-60 space-y-1.5 overflow-y-auto reader-scroll-hide">
              {state.memories.map((mem) => (
                <div
                  key={mem.memoryId}
                  className="rounded-2xl bg-white/[0.06] px-3 py-2 text-left"
                >
                  <div className="text-[12px] font-medium text-white">{mem.subject}</div>
                  <div className="mt-0.5 line-clamp-2 text-[11px] leading-relaxed text-white/68">
                    {mem.summary}
                  </div>
                </div>
              ))}
              {state.memories.length === 0 && (
                <div className="px-3 py-4 text-center text-[12px] text-white/50">Empty</div>
              )}
            </div>
          )}
        </div>
      )}

      {/* RIGHT-HAND PURE VERTICAL GRADIENT DEPTH SCALE BAR — zero boxes, zero icons, crisp distance ticks */}
      {isDepth && (
        <aside
          aria-label="Depth scale"
          data-testid="depth-gradient-scale"
          className="pointer-events-none fixed top-1/2 right-5 z-25 flex -translate-y-1/2 flex-col items-end gap-2"
        >
          {state.neuralDepth.status === 'loading' && (
            <span className="font-mono text-[11px] tabular-nums text-white/80 drop-shadow">
              {Math.max(1, Math.round(state.neuralDepth.progress))}%
            </span>
          )}

          <div className="flex items-stretch gap-2.5">
            {/* Crisp right-aligned metric ticks */}
            <div className="flex h-52 flex-col justify-between py-0.5 text-right font-mono text-[11px] font-medium tabular-nums text-white/90 drop-shadow-[0_1px_4px_rgba(0,0,0,0.85)]">
              {DEPTH_SCALE_STOPS.map((stop) => (
                <span key={stop.label}>{stop.label}</span>
              ))}
            </div>

            {/* Pure vertical luminous gradient bar synced 1:1 with neuralDepthColormap */}
            <div
              className="h-52 w-2 rounded-full shadow-[0_0_20px_rgba(0,0,0,0.45),inset_0_0_0_0.5px_rgba(255,255,255,0.42)]"
              style={{
                background:
                  'linear-gradient(180deg, #F59E0B 0%, #10B981 34%, #38BDF8 68%, #1E293B 100%)',
              }}
            />
          </div>
        </aside>
      )}

      {/* FRAMELESS VIRTUAL SPATIAL GRID INTERACTIVE HTML / SVG OVERLAYS */}
      {state.spatialOverlays.map((item) => {
        const pos = applyImuParallax(item.x, item.y, state.imu.parallaxX, state.imu.parallaxY);
        const isGrabbed = state.activeGrabItemId === item.id;

        return (
          <div
            key={item.id}
            data-testid={`spatial-overlay-${item.id}`}
            data-grid-col={item.col}
            data-grid-row={item.row}
            className={`pointer-events-auto fixed flex flex-col transition-all duration-150 ${
              isGrabbed ? 'scale-[1.015]' : ''
            } ${openFile ? 'opacity-25 blur-[2px]' : ''}`}
            style={{
              left: `${pos.x * 100}%`,
              top: `${pos.y * 100}%`,
              width: `${item.w * 100}%`,
              height: `${item.h * 100}%`,
              zIndex: 20 + item.zIndex,
              opacity: openFile ? 0.22 : item.opacity,
            }}
          >
            {/* Whisper-light frameless top grab handle + 1-word Close */}
            <div
              data-spatial-interactive="true"
              data-testid={`overlay-drag-handle-${item.id}`}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                draggingOverlayRef.current = item.id;
                const vw = window.innerWidth || 1280;
                const vh = window.innerHeight || 720;
                glassesController.beginOverlayPointerGrab(item.id, e.clientX / vw, e.clientY / vh);
              }}
              onPointerMove={(e) => {
                if (draggingOverlayRef.current !== item.id) return;
                const vw = window.innerWidth || 1280;
                const vh = window.innerHeight || 720;
                glassesController.moveOverlayPointerGrab(e.clientX / vw, e.clientY / vh);
              }}
              onPointerUp={() => {
                if (draggingOverlayRef.current !== item.id) return;
                draggingOverlayRef.current = null;
                glassesController.endOverlayPointerGrab();
              }}
              onPointerCancel={() => {
                if (draggingOverlayRef.current !== item.id) return;
                draggingOverlayRef.current = null;
                glassesController.endOverlayPointerGrab();
              }}
              className="mb-1.5 flex cursor-grab items-center justify-between px-3 active:cursor-grabbing"
            >
              <span className="rounded-full px-2.5 py-0.5 text-[11px] font-medium text-white/90 liquid-glass-subtle">
                {singleWord(item.title, 'Scan')}
              </span>

              {/* Apple Vision Pro style subtle grab bar */}
              <span
                className={`h-1 w-12 rounded-full transition-colors ${
                  isGrabbed ? 'bg-emerald-300' : 'bg-white/45'
                }`}
              />

              <button
                type="button"
                data-spatial-interactive="true"
                onClick={(e) => {
                  e.stopPropagation();
                  glassesController.removeSpatialOverlay(item.id);
                }}
                className="rounded-full px-2.5 py-0.5 text-[11px] font-medium text-white/85 liquid-glass-subtle transition hover:bg-white/22 hover:text-white"
              >
                Close
              </button>
            </div>

            {/* Translucent Liquid Glass interactive HTML / SVG canvas directly over the world */}
            <div
              className={`relative flex-1 overflow-hidden rounded-[26px] bg-[#0a0e16]/30 backdrop-blur-xl ${
                isGrabbed
                  ? 'ring-1 ring-emerald-300/75 shadow-[0_24px_60px_rgba(0,0,0,0.48)]'
                  : 'ring-1 ring-white/18 shadow-[0_18px_44px_rgba(0,0,0,0.34)]'
              }`}
            >
              <iframe
                title={item.title}
                sandbox="allow-scripts"
                srcDoc={buildOverlaySrcDoc(item)}
                className="h-full w-full border-0 bg-transparent"
                style={{ pointerEvents: isGrabbed ? 'none' : 'auto' }}
              />
            </div>
          </div>
        );
      })}

      {/* FRAMELESS AUTO-SCROLLING LIQUID GLASS FILE READER */}
      {openFile && (
        <section
          aria-label="File reader"
          data-testid="liquid-glass-reader"
          className="pointer-events-auto fixed top-20 bottom-16 left-1/2 z-40 flex w-[min(600px,86vw)] -translate-x-1/2 flex-col rounded-[32px] p-6 liquid-glass-sheet"
          style={{ opacity: Math.max(0.72, state.userProfile.hudOpacity) }}
        >
          <div className="mb-4 flex items-center justify-between border-b border-white/12 pb-3">
            <span className="truncate text-[15px] font-semibold tracking-tight text-white">
              {openFile.name}
            </span>
            <button
              type="button"
              data-spatial-interactive="true"
              data-testid="reader-btn-close"
              onClick={() => glassesController.closeFileReader()}
              className="rounded-full px-3.5 py-1 text-[12px] font-medium text-white/90 liquid-glass-subtle transition hover:bg-white/22 hover:text-white"
            >
              Close
            </button>
          </div>

          <div
            ref={readerScrollRef}
            data-testid="reader-scroll-viewport"
            className="reader-scroll-hide flex-1 space-y-3 overflow-y-auto pr-1 text-[15px] leading-[1.72] text-white/88"
          >
            {openFile.language === 'markdown' ? (
              openFile.content.split('\n').map((rawLine, idx) => {
                const line = rawLine.trim();
                if (!line) return <div key={idx} className="h-1" />;
                if (line.startsWith('# ')) {
                  return (
                    <h2 key={idx} className="text-[20px] font-semibold tracking-tight text-white">
                      {line.slice(2)}
                    </h2>
                  );
                }
                if (line.startsWith('## ')) {
                  return (
                    <h3 key={idx} className="pt-2 text-[16px] font-semibold tracking-tight text-white">
                      {line.slice(3)}
                    </h3>
                  );
                }
                if (line.startsWith('- ')) {
                  return (
                    <p key={idx} className="pl-3 text-[14px] text-white/85">
                      · {line.slice(2)}
                    </p>
                  );
                }
                return (
                  <p key={idx} className="text-[14.5px] text-white/85">
                    {line}
                  </p>
                );
              })
            ) : (
              <pre className="whitespace-pre-wrap font-mono text-[13px] leading-relaxed text-white/88">
                {openFile.content}
              </pre>
            )}
            <div className="h-24" />
          </div>

          {/* 1-word Auto-Scroll cadence pill */}
          <div className="mt-4 flex items-center justify-center gap-1.5">
            <div className="flex items-center gap-1 rounded-full px-1.5 py-1 liquid-glass-pill">
              <button
                type="button"
                data-spatial-interactive="true"
                data-testid="reader-btn-slower"
                onClick={() => glassesController.controlReaderScroll('slower')}
                className="rounded-full px-3 py-1 text-[12px] font-medium text-white/85 transition hover:bg-white/15 hover:text-white"
              >
                Slower
              </button>
              <button
                type="button"
                data-spatial-interactive="true"
                data-testid="reader-btn-toggle-scroll"
                onClick={() =>
                  glassesController.controlReaderScroll(
                    state.readerAutoScroll ? 'pause' : 'resume',
                  )
                }
                className="rounded-full bg-white/18 px-3.5 py-1 text-[12px] font-medium text-white transition hover:bg-white/28"
              >
                {state.readerAutoScroll ? 'Pause' : 'Play'}
              </button>
              <button
                type="button"
                data-spatial-interactive="true"
                data-testid="reader-btn-faster"
                onClick={() => glassesController.controlReaderScroll('faster')}
                className="rounded-full px-3 py-1 text-[12px] font-medium text-white/85 transition hover:bg-white/15 hover:text-white"
              >
                Faster
              </button>
              <span
                data-testid="reader-speed-readout"
                className="px-2.5 font-mono text-[11px] tabular-nums text-emerald-300"
              >
                {state.readerScrollSpeed.toFixed(1)}×
              </span>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
