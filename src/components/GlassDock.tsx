import { Mic, MicOff, Sparkles, MapPin, ScanEye, SwitchCamera } from 'lucide-react';
import type { EyewearCameraMode, VoiceLiveStatus } from '../engine/glassesStore.ts';

interface GlassDockProps {
  visible: boolean;
  voiceStatus: VoiceLiveStatus;
  micLevel: number;
  aiLevel: number;
  suggestionsEnabled: boolean;
  coachOpen: boolean;
  mapOpen: boolean;
  visionLensActive: boolean;
  cameraMode: EyewearCameraMode;
  onToggleVoice: () => void;
  onToggleCoach: () => void;
  onToggleMap: () => void;
  onToggleLens: () => void;
  onCycleCamera: () => void;
}

export function GlassDock({
  visible,
  voiceStatus,
  micLevel,
  aiLevel,
  suggestionsEnabled,
  coachOpen,
  mapOpen,
  visionLensActive,
  cameraMode,
  onToggleVoice,
  onToggleCoach,
  onToggleMap,
  onToggleLens,
  onCycleCamera,
}: GlassDockProps) {
  if (!visible) return null;

  const voiceActive = voiceStatus === 'live' || voiceStatus === 'connecting';
  const orbScale = 1 + Math.max(micLevel, aiLevel) * 0.45;
  const camLabel =
    cameraMode === 'dual' ? 'Dual' : cameraMode === 'environment' ? 'World' : 'Front';

  return (
    <nav
      aria-label="Spatial eyewear controls"
      className="fixed bottom-6 left-1/2 -translate-x-1/2 z-30 vision-glass-dock rounded-full px-2.5 py-2 flex items-center gap-1.5"
    >
      {/* Voice Live AI button */}
      <button
        type="button"
        data-spatial-interactive="true"
        onClick={onToggleVoice}
        aria-pressed={voiceActive}
        className={`relative flex items-center gap-2 px-4 py-2.5 rounded-full text-[13px] font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 ${
          voiceActive
            ? 'bg-cyan-300/24 text-cyan-50 border border-cyan-300/55 shadow-[0_0_24px_rgba(103,232,249,0.22)]'
            : 'text-white/85 hover:text-white hover:bg-white/12 border border-transparent'
        }`}
      >
        {voiceActive ? (
          <span className="relative flex items-center justify-center w-4 h-4">
            <span
              style={{ transform: `scale(${orbScale.toFixed(2)})` }}
              className="absolute inset-0 rounded-full bg-cyan-300/45 transition-transform duration-75"
            />
            <Mic className="w-4 h-4 relative text-cyan-100" />
          </span>
        ) : (
          <MicOff className="w-4 h-4 text-white/75" />
        )}
        <span>{voiceStatus === 'connecting' ? 'Linking' : voiceActive ? 'Live' : 'Talk'}</span>
      </button>

      {/* Conversation Suggestions / Coach button */}
      <button
        type="button"
        data-spatial-interactive="true"
        onClick={onToggleCoach}
        aria-pressed={coachOpen || suggestionsEnabled}
        className={`flex items-center gap-2 px-4 py-2.5 rounded-full text-[13px] font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 ${
          coachOpen || suggestionsEnabled
            ? 'bg-white/18 text-white border border-white/30'
            : 'text-white/85 hover:text-white hover:bg-white/12 border border-transparent'
        }`}
      >
        <Sparkles className={`w-4 h-4 ${suggestionsEnabled ? 'text-cyan-300' : 'text-white/75'}`} />
        <span>Coach</span>
      </button>

      {/* Spatial Google Map button */}
      <button
        type="button"
        data-spatial-interactive="true"
        onClick={onToggleMap}
        aria-pressed={mapOpen}
        className={`flex items-center gap-2 px-4 py-2.5 rounded-full text-[13px] font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 ${
          mapOpen
            ? 'bg-white/18 text-white border border-white/30'
            : 'text-white/85 hover:text-white hover:bg-white/12 border border-transparent'
        }`}
      >
        <MapPin className={`w-4 h-4 ${mapOpen ? 'text-cyan-300' : 'text-white/75'}`} />
        <span>Map</span>
      </button>

      {/* Vision Lens object reticle toggle */}
      <button
        type="button"
        data-spatial-interactive="true"
        onClick={onToggleLens}
        aria-pressed={visionLensActive}
        className={`flex items-center gap-2 px-4 py-2.5 rounded-full text-[13px] font-medium transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300 ${
          visionLensActive
            ? 'bg-white/18 text-white border border-white/30'
            : 'text-white/85 hover:text-white hover:bg-white/12 border border-transparent'
        }`}
      >
        <ScanEye className={`w-4 h-4 ${visionLensActive ? 'text-cyan-300' : 'text-white/75'}`} />
        <span>Lens</span>
      </button>

      {/* Camera passthrough switcher */}
      <button
        type="button"
        data-spatial-interactive="true"
        onClick={onCycleCamera}
        aria-label={`Switch camera mode (${camLabel})`}
        className="flex items-center gap-1.5 px-3.5 py-2.5 rounded-full text-[13px] font-medium text-white/80 hover:text-white hover:bg-white/12 border border-transparent transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
      >
        <SwitchCamera className="w-4 h-4 text-white/75" />
        <span className="hidden sm:inline">{camLabel}</span>
      </button>
    </nav>
  );
}
