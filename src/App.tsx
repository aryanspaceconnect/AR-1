import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { glassesStore } from './engine/glassesStore.ts';
import { glassesController } from './engine/glassesController.ts';
import { HuxOnboardingModal } from './components/HuxOnboardingModal.tsx';
import { LiquidGlassHud } from './components/LiquidGlassHud.tsx';
import { SpatialCursorOverlay } from './components/SpatialCursorOverlay.tsx';

export default function App() {
  const state = useSyncExternalStore(
    glassesStore.subscribe,
    glassesStore.getSnapshot,
    glassesStore.getSnapshot,
  );

  const displayVideoRef = useRef<HTMLVideoElement | null>(null);
  const trackerVideoRef = useRef<HTMLVideoElement | null>(null);
  const opticalCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [commandInput, setCommandInput] = useState('');

  // React 19 ref callback (strictly zero useEffect!)
  const attachStageRef = useCallback((container: HTMLDivElement | null) => {
    if (!container) return;
    const displayEl = displayVideoRef.current;
    const trackerEl = trackerVideoRef.current;
    const canvasEl = opticalCanvasRef.current;
    if (displayEl && trackerEl && canvasEl) {
      glassesController.attachStage(displayEl, trackerEl, canvasEl);
    }
    return () => {
      glassesController.attachStage(null, null, null);
    };
  }, []);

  const activeCaption = state.liveAiCaption || state.liveUserCaption;

  return (
    <main className="relative h-screen w-screen select-none overflow-hidden bg-[#07090d]">
      {/* Full-bleed WebGL2 rear-camera world passthrough + real neural depth viewport */}
      <div ref={attachStageRef} className="fixed inset-0 h-full w-full">
        <div className="absolute inset-0 bg-[#07090d]" aria-hidden="true" />

        <video ref={displayVideoRef} playsInline muted autoPlay className="hidden" />
        <video ref={trackerVideoRef} playsInline muted autoPlay className="hidden" />

        <canvas
          ref={opticalCanvasRef}
          className={`absolute inset-0 block h-full w-full transition-opacity duration-300 ${
            state.cameraActive ? 'opacity-100' : 'opacity-0'
          }`}
        />

        <div
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_center,transparent_68%,rgba(0,0,0,0.34)_100%)]"
          aria-hidden="true"
        />
      </div>

      {/* Onboarding calibration (zero icons, Liquid Glass) */}
      <HuxOnboardingModal />

      {/* Apple Vision Pro Liquid Glass HUD: 1-word top capsule, right-hand depth scale, spatial grid overlays, auto-scroll reader */}
      <LiquidGlassHud />

      {/* Translucent live voice caption OR silent whisper */}
      {(activeCaption || (state.suggestionsEnabled && state.whisper)) && !state.openReaderFileId && (
        <div
          data-testid="hux-live-caption-bar"
          className="pointer-events-none fixed bottom-9 left-1/2 z-25 max-w-[min(520px,84vw)] -translate-x-1/2 rounded-full px-5 py-2 liquid-glass-pill"
        >
          <p className="line-clamp-1 text-center text-[13px] font-medium text-white">
            {activeCaption || state.whisper}
          </p>
        </div>
      )}

      {/* Brief 1-word notice */}
      {state.notice && (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none fixed bottom-16 left-1/2 z-25 -translate-x-1/2 rounded-full px-4 py-1 text-[12px] font-medium text-white liquid-glass-pill"
        >
          {state.notice}
        </div>
      )}

      {/* Non-intrusive hardware permission message */}
      {(state.cameraError || state.voiceError) && (
        <div className="fixed bottom-16 left-1/2 z-40 max-w-[min(380px,88vw)] -translate-x-1/2 rounded-full px-4 py-1.5 text-center text-xs text-white/90 liquid-glass-pill">
          {state.voiceError || state.cameraError}
        </div>
      )}

      {/* Universal tracking lock, iris gaze halo, and exact finger pinch-midpoint reticle */}
      <SpatialCursorOverlay
        cursor={state.cursor}
        gaze={state.gaze}
        focusPoint={state.focusPoint}
        trackedObject={state.trackedObject}
        zoomLevel={state.zoomLevel}
        zoomHudVisible={state.zoomHudVisible}
      />

      {/* Whisper-quiet bottom hairline to open single-line voice/text input */}
      {!state.commandPromptOpen && !state.onboardingOpen && (
        <div
          role="button"
          tabIndex={0}
          aria-label="Prompt"
          onClick={() => glassesController.toggleCommandPrompt(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              glassesController.toggleCommandPrompt(true);
            }
          }}
          className="group fixed bottom-2.5 left-1/2 z-35 flex h-5 w-24 -translate-x-1/2 cursor-pointer items-end justify-center pb-1 focus:outline-none"
        >
          <span className="h-1 w-12 rounded-full bg-white/25 transition-colors group-hover:bg-white/65" />
        </div>
      )}

      {/* Single-line Liquid Glass command bar (voice fallback) */}
      {state.commandPromptOpen && (
        <>
          <div
            className="fixed inset-0 z-35"
            onClick={() => glassesController.toggleCommandPrompt(false)}
          />
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const q = commandInput.trim();
              if (!q) return;
              setCommandInput('');
              void glassesController.processSpokenUtterance(q);
              glassesController.toggleCommandPrompt(false);
            }}
            className="fixed bottom-6 left-1/2 z-40 flex w-[min(420px,88vw)] -translate-x-1/2 items-center gap-2 rounded-full px-4 py-2 liquid-glass-pill"
          >
            <input
              type="text"
              autoFocus
              value={commandInput}
              onChange={(e) => setCommandInput(e.target.value)}
              placeholder='Hey HUX, scan that · track cup · show field notes...'
              className="flex-1 bg-transparent text-[13px] text-white placeholder:text-white/45 focus:outline-none"
            />
            <button
              type="submit"
              data-spatial-interactive="true"
              className="rounded-full bg-white/22 px-3.5 py-1 text-[12px] font-medium text-white transition hover:bg-white/32"
            >
              Send
            </button>
          </form>
        </>
      )}
    </main>
  );
}
