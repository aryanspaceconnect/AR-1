import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { glassesStore } from './engine/glassesStore.ts';
import { glassesController } from './engine/glassesController.ts';
import { TeslaMinimalNavHud } from './components/TeslaMinimalNavHud.tsx';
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
  const [fallbackSpeechInput, setFallbackSpeechInput] = useState('');

  // React 19 ref callback wrapped in useCallback (strictly zero useEffect!)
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
  const opticalLabel =
    state.opticalMode === 'night_thermal'
      ? 'Night Thermal'
      : state.opticalMode === 'depth_edge'
        ? 'Depth Edge'
        : null;

  return (
    <main className="relative w-screen h-screen overflow-hidden bg-[#05070c] select-none">
      {/* Case A Google Maps Platform quota notice (persists at root even if map unmounts) */}
      {state.mapsQuotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      {/* Full-bleed 60 FPS WebGL2 optical passthrough viewport (back camera default) */}
      <div ref={attachStageRef} className="fixed inset-0 w-full h-full">
        <div
          className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_40%,rgba(24,38,58,0.42)_0%,rgba(5,7,12,0.98)_76%)]"
          aria-hidden="true"
        />

        {/* Hidden source videos feeding WebGL2 optical shaders & MediaPipe hand tracker */}
        <video
          ref={displayVideoRef}
          playsInline
          muted
          autoPlay
          className="hidden"
        />
        <video
          ref={trackerVideoRef}
          playsInline
          muted
          autoPlay
          className="hidden"
        />

        {/* Real-time WebGL2 optical canvas (Clear / Night Thermal / Depth Edge + Optical Zoom) */}
        <canvas
          ref={opticalCanvasRef}
          className={`absolute inset-0 w-full h-full block transition-opacity duration-300 ${
            state.cameraActive ? 'opacity-100' : 'opacity-0'
          }`}
        />

        {/* Whisper-light edge vignette so translucent optical typography stays legible in sunlight */}
        <div
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_center,transparent_64%,rgba(0,0,0,0.34)_100%)]"
          aria-hidden="true"
        />
      </div>

      {/* Tesla-Minimalist Turn-by-Turn Navigation HUD (invisible unless navigating via voice) */}
      <TeslaMinimalNavHud
        visible={state.navActive}
        userLocation={state.userLocation}
        destinationQuery={state.navDestinationQuery}
        routeSummary={state.routeSummary}
      />

      {/* Quiet optical mode tag — appears ONLY when Night Thermal or Depth Edge is active */}
      {opticalLabel && (
        <div className="fixed top-6 left-1/2 -translate-x-1/2 z-20 px-3.5 py-1 rounded-full vision-glass-soft pointer-events-none flex items-center gap-2">
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              state.opticalMode === 'night_thermal' ? 'bg-amber-300' : 'bg-sky-300'
            }`}
          />
          <span className="text-[11.5px] font-medium text-white/90 tracking-tight">
            {opticalLabel}
          </span>
        </div>
      )}

      {/* Translucent AI spoken caption OR silent conversation whisper (completely invisible when quiet) */}
      {(activeCaption || (state.suggestionsEnabled && state.whisper)) && (
        <div className="fixed bottom-9 left-1/2 -translate-x-1/2 z-25 max-w-[min(540px,88vw)] px-5 py-2.5 rounded-full vision-glass pointer-events-none">
          <p className="text-[13.5px] font-medium text-white/95 text-center leading-snug line-clamp-2">
            {activeCaption || state.whisper}
          </p>
        </div>
      )}

      {/* Brief transient feedback whisper — automatically lifts above active caption/whisper so they never collide */}
      {state.notice && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed left-1/2 -translate-x-1/2 z-25 px-4 py-1.5 rounded-full vision-glass-soft text-[12px] font-medium text-white/90 pointer-events-none transition-all duration-200 ${
            activeCaption || (state.suggestionsEnabled && state.whisper)
              ? 'bottom-24'
              : 'bottom-9'
          }`}
        >
          {state.notice}
        </div>
      )}

      {/* Non-intrusive permission note ONLY if hardware access failed */}
      {(state.cameraError || state.voiceError) && (
        <div className="fixed top-6 left-1/2 -translate-x-1/2 z-40 max-w-[min(420px,90vw)] px-4 py-2.5 rounded-2xl vision-glass text-[12.5px] text-white/90 text-center">
          {state.voiceError || state.cameraError}
        </div>
      )}

      {/* Pure optical hand cursor, autofocus lock bracket & zoom readout */}
      <SpatialCursorOverlay
        cursor={state.cursor}
        focusPoint={state.focusPoint}
        zoomLevel={state.zoomLevel}
        zoomHudVisible={state.zoomHudVisible}
      />

      {/* Barely visible bottom-edge hairline for OPTIONAL screen fallback (zero visible buttons by default) */}
      {!state.screenTouchSheetOpen && (
        <div
          role="button"
          tabIndex={0}
          aria-label="Open optional screen controls"
          onClick={() => glassesController.toggleScreenTouchSheet(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              glassesController.toggleScreenTouchSheet(true);
            }
          }}
          className="fixed bottom-2.5 left-1/2 -translate-x-1/2 z-35 w-24 h-5 flex items-end justify-center pb-1 cursor-pointer group focus:outline-none"
        >
          <span className="w-10 h-1 rounded-full bg-white/20 group-hover:bg-white/55 transition-colors" />
        </div>
      )}

      {/* Optional screen fallback drawer — completely hidden unless explicitly tapped from bottom hairline */}
      {state.screenTouchSheetOpen && (
        <>
          <div
            className="fixed inset-0 z-35"
            onClick={() => glassesController.toggleScreenTouchSheet(false)}
          />
          <div className="fixed bottom-5 left-1/2 -translate-x-1/2 z-40 w-[min(460px,92vw)] rounded-[24px] vision-glass p-4 flex flex-col gap-3">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const q = fallbackSpeechInput.trim();
                if (!q) return;
                setFallbackSpeechInput('');
                void glassesController.processSpokenUtterance(q);
                glassesController.toggleScreenTouchSheet(false);
              }}
              className="flex items-center gap-2 px-3 py-2 rounded-2xl bg-white/8 border border-white/10"
            >
              <input
                type="text"
                value={fallbackSpeechInput}
                onChange={(e) => setFallbackSpeechInput(e.target.value)}
                placeholder="Speak or type command (e.g. Navigate to Ferry Building)..."
                className="flex-1 bg-transparent text-[13px] text-white placeholder:text-white/45 focus:outline-none"
              />
              <button
                type="submit"
                data-spatial-interactive="true"
                className="px-3 py-1 rounded-full bg-white/16 hover:bg-white/25 text-[12px] font-medium text-white"
              >
                Send
              </button>
            </form>

            <div className="grid grid-cols-3 gap-2 text-[12px] text-white/90">
              <button
                type="button"
                data-spatial-interactive="true"
                onClick={() => {
                  void glassesController.toggleVoiceLive();
                  glassesController.toggleScreenTouchSheet(false);
                }}
                className="px-3 py-2 rounded-2xl bg-white/10 hover:bg-white/18 transition-colors"
              >
                {state.voiceStatus === 'live' ? 'Stop Voice' : 'Live Voice'}
              </button>
              <button
                type="button"
                data-spatial-interactive="true"
                onClick={() => {
                  glassesController.cycleOpticalMode(1);
                }}
                className="px-3 py-2 rounded-2xl bg-white/10 hover:bg-white/18 transition-colors"
              >
                Optics: {state.opticalMode === 'clear' ? 'Clear' : state.opticalMode === 'night_thermal' ? 'Thermal' : 'Depth'}
              </button>
              <button
                type="button"
                data-spatial-interactive="true"
                onClick={() => {
                  void glassesController.triggerAiAutoZoom();
                  glassesController.toggleScreenTouchSheet(false);
                }}
                className="px-3 py-2 rounded-2xl bg-white/10 hover:bg-white/18 transition-colors"
              >
                Auto Zoom
              </button>
              <button
                type="button"
                data-spatial-interactive="true"
                onClick={() => {
                  void glassesController.switchCameraMode();
                }}
                className="px-3 py-2 rounded-2xl bg-white/10 hover:bg-white/18 transition-colors"
              >
                Camera: {state.cameraMode === 'environment' ? 'Back' : state.cameraMode === 'selfie' ? 'Front' : 'Dual'}
              </button>
              <button
                type="button"
                data-spatial-interactive="true"
                onClick={() => {
                  glassesController.toggleSuggestions();
                }}
                className="px-3 py-2 rounded-2xl bg-white/10 hover:bg-white/18 transition-colors"
              >
                Whispers: {state.suggestionsEnabled ? 'On' : 'Off'}
              </button>
              <button
                type="button"
                data-spatial-interactive="true"
                onClick={() => {
                  if (state.navActive) {
                    glassesController.endNavigation();
                  } else {
                    glassesController.startNavigation('Ferry Building San Francisco');
                  }
                  glassesController.toggleScreenTouchSheet(false);
                }}
                className="px-3 py-2 rounded-2xl bg-white/10 hover:bg-white/18 transition-colors"
              >
                {state.navActive ? 'End Nav' : 'Demo Route'}
              </button>
            </div>
          </div>
        </>
      )}
    </main>
  );
}
