import type { SpatialCursorState } from '../vision/spatialGestureEngine.ts';
import type { AddresseeRoute, OpticalMode } from '../services/addresseeEngine.ts';
import type {
  ConversationSuggestionChip,
  SpatialAppId,
} from '../services/glassesTypes.ts';

export type EyewearCameraMode = 'environment' | 'selfie' | 'dual';
export type VoiceLiveStatus = 'idle' | 'connecting' | 'live' | 'error';
export type NavManeuverKind = 'straight' | 'left' | 'right' | 'uturn' | 'arrive';

export interface ConversationTurn {
  id: string;
  speaker: 'user' | 'assistant' | 'other';
  text: string;
  timestamp: number;
}

export interface OpticalFocusLock {
  x: number;
  y: number;
  lockedAtMs: number;
}

export interface SpatialRouteSummary {
  destinationName: string;
  destinationAddress: string;
  distanceText: string;
  durationText: string;
  stepDistanceText: string;
  nextStep: string;
  maneuver: NavManeuverKind;
  travelMode: 'WALKING' | 'DRIVING';
}

export interface GlassesStoreState {
  /** Default rear world-facing camera; front camera for face tasks */
  cameraMode: EyewearCameraMode;
  isDisplayMirrored: boolean;
  cameraActive: boolean;
  hasDualCameras: boolean;
  cameraError: string | null;

  /** Optical vision shader & hardware controls */
  opticalMode: OpticalMode;
  autoOpticalEnabled: boolean;
  isDarkScene: boolean;
  zoomLevel: number;
  zoomHudVisible: boolean;
  torchOn: boolean;
  focusPoint: OpticalFocusLock | null;

  /** Hand-ray spatial cursor state (invisible until a hand is raised) */
  cursor: SpatialCursorState;
  handTrackerReady: boolean;

  /** Ambient hands-free speech addressee listener + Gemini Live voice */
  ambientSpeechActive: boolean;
  lastAddresseeRoute: AddresseeRoute | null;
  voiceStatus: VoiceLiveStatus;
  voiceError: string | null;
  micLevel: number;
  aiLevel: number;
  liveUserCaption: string;
  liveAiCaption: string;
  conversationTurns: ConversationTurn[];

  /** Silent whisper coach (only surfaces whispers during human conversation when enabled) */
  suggestionsEnabled: boolean;
  whisper: string;
  suggestions: ConversationSuggestionChip[];

  /** Tesla-minimalist turn-by-turn navigation (invisible unless actively navigating) */
  navActive: boolean;
  navDestinationQuery: string;
  userLocation: { lat: number; lng: number } | null;
  routeSummary: SpatialRouteSummary | null;
  mapsQuotaExceeded: boolean;

  /** Optional hidden screen-edge fallback drawer (always false by default) */
  screenTouchSheetOpen: boolean;

  /** Brief transient glass whisper confirmation */
  notice: string | null;
}

type Listener = () => void;

const INITIAL_CURSOR: SpatialCursorState = {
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
};

function createInitialState(): GlassesStoreState {
  return {
    cameraMode: 'environment',
    isDisplayMirrored: false,
    cameraActive: false,
    hasDualCameras: false,
    cameraError: null,

    opticalMode: 'clear',
    autoOpticalEnabled: true,
    isDarkScene: false,
    zoomLevel: 1.0,
    zoomHudVisible: false,
    torchOn: false,
    focusPoint: null,

    cursor: INITIAL_CURSOR,
    handTrackerReady: false,

    ambientSpeechActive: false,
    lastAddresseeRoute: null,
    voiceStatus: 'idle',
    voiceError: null,
    micLevel: 0,
    aiLevel: 0,
    liveUserCaption: '',
    liveAiCaption: '',
    conversationTurns: [],

    suggestionsEnabled: false,
    whisper: '',
    suggestions: [],

    navActive: false,
    navDestinationQuery: '',
    userLocation: null,
    routeSummary: null,
    mapsQuotaExceeded: false,

    screenTouchSheetOpen: false,
    notice: null,
  };
}

class GlassesStore {
  private state: GlassesStoreState = createInitialState();
  private listeners = new Set<Listener>();
  private noticeTimer: number | null = null;
  private zoomHudTimer: number | null = null;
  private focusTimer: number | null = null;

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): GlassesStoreState => this.state;

  patch(partial: Partial<GlassesStoreState>): void {
    this.state = { ...this.state, ...partial };
    this.emit();
  }

  showNotice(message: string, durationMs = 2400): void {
    if (this.noticeTimer !== null) {
      window.clearTimeout(this.noticeTimer);
    }
    this.state = { ...this.state, notice: message };
    this.emit();
    this.noticeTimer = window.setTimeout(() => {
      this.noticeTimer = null;
      this.state = { ...this.state, notice: null };
      this.emit();
    }, durationMs);
  }

  pulseZoomHud(zoomLevel: number, durationMs = 2200): void {
    if (this.zoomHudTimer !== null) {
      window.clearTimeout(this.zoomHudTimer);
    }
    const clamped = Math.max(1.0, Math.min(6.0, zoomLevel));
    this.state = {
      ...this.state,
      zoomLevel: clamped,
      zoomHudVisible: clamped > 1.04,
    };
    this.emit();
    if (clamped > 1.04) {
      this.zoomHudTimer = window.setTimeout(() => {
        this.zoomHudTimer = null;
        this.state = { ...this.state, zoomHudVisible: false };
        this.emit();
      }, durationMs);
    }
  }

  pulseFocusPoint(x: number, y: number, durationMs = 2200): void {
    if (this.focusTimer !== null) {
      window.clearTimeout(this.focusTimer);
    }
    this.state = {
      ...this.state,
      focusPoint: { x, y, lockedAtMs: Date.now() },
    };
    this.emit();
    this.focusTimer = window.setTimeout(() => {
      this.focusTimer = null;
      this.state = { ...this.state, focusPoint: null };
      this.emit();
    }, durationMs);
  }

  appendTurn(speaker: 'user' | 'assistant' | 'other', text: string): void {
    const clean = text.trim();
    if (!clean) return;
    const next: ConversationTurn = {
      id: `turn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      speaker,
      text: clean,
      timestamp: Date.now(),
    };
    this.state = {
      ...this.state,
      conversationTurns: [...this.state.conversationTurns.slice(-9), next],
    };
    this.emit();
  }

  getActiveApps(): SpatialAppId[] {
    const apps: SpatialAppId[] = [];
    if (this.state.navActive) apps.push('map');
    if (this.state.suggestionsEnabled) apps.push('coach');
    if (this.state.opticalMode !== 'clear' || this.state.zoomLevel > 1.05) apps.push('optical');
    return apps;
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export const glassesStore = new GlassesStore();
