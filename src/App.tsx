import { useCallback, useRef, useSyncExternalStore } from 'react';
import { glassesStore } from './engine/glassesStore.ts';
import { glassesController } from './engine/glassesController.ts';
import { GlassDock } from './components/GlassDock.tsx';
import { SpatialMapWindow } from './components/SpatialMapWindow.tsx';
import { ConversationCoachWindow } from './components/ConversationCoachWindow.tsx';
import { SpatialCursorOverlay } from './components/SpatialCursorOverlay.tsx';

export default function App() {
  const state = useSyncExternalStore(
    glassesStore.subscribe,
    glassesStore.getSnapshot,
    glassesStore.getSnapshot,
  );

  const displayVideoRef = useRef<HTMLVideoElement | null>(null);
  const trackerVideoRef = useRef<HTMLVideoElement | null>(null);

  const attachStageRef = useCallback((container: HTMLDivElement | null) => {
    if (!container) return;
    const displayEl = displayVideoRef.current;
    const trackerEl = trackerVideoRef.current;
    if (displayEl && trackerEl) {
      glassesController.attachVideos(displayEl, trackerEl);
    }
    return () => {
      glassesController.attachVideos(null, null);
    };
  }, []);

  const mirrorDisplay = state.cameraMode === 'selfie';
  const liveSubtitle = state.liveAiCaption || state.liveUserCaption;

  return (
    <main className="relative w-screen h-screen overflow-hidden bg-[#06080d]">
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

      {/* Full-bleed optical passthrough camera canvas */}
      <div
        ref={attachStageRef}
        className="fixed inset-0 w-full h-full"
      >
        {/* Subtle optical vignette backdrop when camera is initializing or unavailable */}
        <div
          className="absolute inset-0 bg-[radial-gradient(ellipse_at_50%_35%,rgba(30,45,68,0.45)_0%,rgba(6,8,13,0.96)_72%)]"
          aria-hidden="true"
        />

        <video
          ref={displayVideoRef}
          playsInline
          muted
          autoPlay
          className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-500 ${
            state.cameraActive ? 'opacity-100' : 'opacity-0'
          } ${mirrorDisplay ? '-scale-x-100' : ''}`}
        />

        {/* Hidden front camera tracker video for dual-camera split-stream mode */}
        <video
          ref={trackerVideoRef}
          playsInline
          muted
          autoPlay
          className="hidden"
        />

        {/* Subtle optical edge vignette for HUD legibility over bright sunlit scenes */}
        <div
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_center,transparent_58%,rgba(0,0,0,0.44)_100%)]"
          aria-hidden="true"
        />
      </div>

      {/* Minimal whisper caption bar — visible ONLY while Voice Live is actively speaking/listening */}
      {state.voiceStatus === 'live' && liveSubtitle && (
        <div className="fixed top-6 left-1/2 -translate-x-1/2 z-30 max-w-[min(560px,88vw)] px-5 py-2.5 rounded-full vision-glass pointer-events-none">
          <p className="text-[13.5px] font-medium text-white/95 text-center leading-snug line-clamp-2">
            {liveSubtitle}
          </p>
        </div>
      )}

      {/* Brief transient glass notice (e.g. voice action or gesture feedback) */}
      {state.notice && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-24 left-1/2 -translate-x-1/2 z-30 px-4 py-1.5 rounded-full vision-glass-soft text-[12.5px] font-medium text-white/95 pointer-events-none"
        >
          {state.notice}
        </div>
      )}

      {/* Non-intrusive camera/voice permission error prompt */}
      {(state.cameraError || state.voiceError) && (
        <div className="fixed top-6 left-1/2 -translate-x-1/2 z-40 max-w-[min(460px,90vw)] px-4 py-3 rounded-2xl vision-glass flex items-center justify-between gap-4">
          <p className="text-[12.5px] text-white/90">
            {state.voiceError || state.cameraError}
          </p>
          <button
            type="button"
            data-spatial-interactive="true"
            onClick={() => {
              if (state.voiceError) {
                glassesStore.patch({ voiceError: null });
              } else {
                glassesStore.patch({ cameraError: null });
                void glassesController.cycleCameraMode();
              }
            }}
            className="px-3 py-1 rounded-full bg-white/15 hover:bg-white/25 text-[12px] font-medium text-white shrink-0 transition-colors"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Floating Spatial Conversation Coach & Live Suggestions Window */}
      <ConversationCoachWindow
        rect={state.windows.coach}
        isHandDragging={state.draggingWindow === 'coach'}
        suggestionsEnabled={state.suggestionsEnabled}
        suggestionsLoading={state.suggestionsLoading}
        whisper={state.whisper}
        suggestions={state.suggestions}
        suggestedPlaceQuery={state.suggestedPlaceQuery}
        liveUserCaption={state.liveUserCaption}
        liveAiCaption={state.liveAiCaption}
        turns={state.conversationTurns}
        onToggleSuggestions={() => glassesController.toggleSuggestions()}
        onUseSuggestion={(text) => glassesController.useSuggestionChip(text)}
        onOpenPlace={(query) => glassesController.openSuggestedPlace(query)}
        onSubmitUtterance={(text) => void glassesController.submitTranscriptForCoach(text)}
        onScanScene={() => void glassesController.scanCurrentSceneForInsight()}
        onClose={() => glassesStore.setWindowVisible('coach', false)}
      />

      {/* Floating Spatial Google Map Window */}
      <SpatialMapWindow
        rect={state.windows.map}
        isHandDragging={state.draggingWindow === 'map'}
        userLocation={state.userLocation}
        searchQuery={state.mapSearchQuery}
        zoomStepSignal={state.mapZoomStepSignal}
        routeSummary={state.routeSummary}
        onClose={() => glassesStore.setWindowVisible('map', false)}
      />

      {/* Optical hand-ray spatial cursor + Vision Lens reticles */}
      <SpatialCursorOverlay
        cursor={state.cursor}
        visionLensActive={state.visionLensActive}
        subjects={state.detectedSubjects}
        mirrorX={mirrorDisplay}
        onInspectSubject={(label) => {
          void glassesController.submitTranscriptForCoach(
            `I'm looking at a ${label}. Give me a quick helpful note about it.`,
            'user',
          );
        }}
      />

      {/* Minimal floating Apple visionOS Glass Dock */}
      <GlassDock
        visible={state.dockVisible}
        voiceStatus={state.voiceStatus}
        micLevel={state.micLevel}
        aiLevel={state.aiLevel}
        suggestionsEnabled={state.suggestionsEnabled}
        coachOpen={state.windows.coach.visible}
        mapOpen={state.windows.map.visible}
        visionLensActive={state.visionLensActive}
        cameraMode={state.cameraMode}
        onToggleVoice={() => void glassesController.toggleVoiceLive()}
        onToggleCoach={() => glassesController.toggleCoachWindow()}
        onToggleMap={() => glassesController.toggleMap()}
        onToggleLens={() => glassesController.toggleVisionLens()}
        onCycleCamera={() => void glassesController.cycleCameraMode()}
      />
    </main>
  );
}
