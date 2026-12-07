import type { SpatialCursorState } from '../vision/spatialGestureEngine.ts';
import type { BackSceneSubject } from '../vision/backSceneDetector.ts';
import type {
  ConversationSuggestionChip,
  GlassesContextIntent,
  SpatialAppId,
} from '../services/glassesTypes.ts';

export type EyewearCameraMode = 'selfie' | 'environment' | 'dual';
export type VoiceLiveStatus = 'idle' | 'connecting' | 'live' | 'error';

export interface SpatialWindowRect {
  /** Normalized top-left X [0..1] */
  x: number;
  /** Normalized top-left Y [0..1] */
  y: number;
  /** Scale multiplier from two-hand pinch-zoom or Z-depth push [0.78..1.35] */
  scale: number;
  visible: boolean;
  zIndex: number;
}

export interface ConversationTurn {
  id: string;
  speaker: 'user' | 'assistant' | 'other';
  text: string;
  timestamp: number;
}

export interface SpatialRouteSummary {
  destinationName: string;
  destinationAddress: string;
  distanceText: string;
  durationText: string;
  nextStep: string;
  travelMode: 'WALKING' | 'DRIVING';
}

export interface GlassesStoreState {
  cameraMode: EyewearCameraMode;
  cameraActive: boolean;
  hasDualCameras: boolean;
  cameraError: string | null;

  /** Hand-ray spatial cursor state (hidden when no hand is raised) */
  cursor: SpatialCursorState;
  handTrackerReady: boolean;

  /** Minimal floating dock visibility (can be toggled by wrist-flip palm glance) */
  dockVisible: boolean;

  /** Floating spatial glass windows */
  windows: Record<'map' | 'coach', SpatialWindowRect>;
  draggingWindow: 'map' | 'coach' | null;

  /** Live Vision Lens object detection reticles */
  visionLensActive: boolean;
  detectedSubjects: BackSceneSubject[];

  /** Real-time Gemini Live voice + vision */
  voiceStatus: VoiceLiveStatus;
  voiceError: string | null;
  micLevel: number;
  aiLevel: number;
  liveUserCaption: string;
  liveAiCaption: string;
  conversationTurns: ConversationTurn[];

  /** Toggleable Live Conversation Coach & Decision Engine */
  suggestionsEnabled: boolean;
  suggestionsLoading: boolean;
  activeIntent: GlassesContextIntent;
  whisper: string;
  suggestions: ConversationSuggestionChip[];
  suggestedPlaceQuery: string | null;

  /** Spatial Map live state */
  userLocation: { lat: number; lng: number } | null;
  locationLabel: string;
  mapSearchQuery: string;
  mapZoomStepSignal: { seq: number; delta: number };
  routeSummary: SpatialRouteSummary | null;
  mapsQuotaExceeded: boolean;

  /** Brief transient glass toast (e.g. voice tool executed or swipe feedback) */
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
    cameraMode: 'selfie',
    cameraActive: false,
    hasDualCameras: false,
    cameraError: null,

    cursor: INITIAL_CURSOR,
    handTrackerReady: false,

    dockVisible: true,

    windows: {
      map: { x: 0.56, y: 0.1, scale: 1.0, visible: false, zIndex: 21 },
      coach: { x: 0.04, y: 0.12, scale: 1.0, visible: false, zIndex: 20 },
    },
    draggingWindow: null,

    visionLensActive: false,
    detectedSubjects: [],

    voiceStatus: 'idle',
    voiceError: null,
    micLevel: 0,
    aiLevel: 0,
    liveUserCaption: '',
    liveAiCaption: '',
    conversationTurns: [],

    suggestionsEnabled: false,
    suggestionsLoading: false,
    activeIntent: 'stay_silent',
    whisper: '',
    suggestions: [],
    suggestedPlaceQuery: null,

    userLocation: null,
    locationLabel: 'San Francisco',
    mapSearchQuery: '',
    mapZoomStepSignal: { seq: 0, delta: 0 },
    routeSummary: null,
    mapsQuotaExceeded: false,

    notice: null,
  };
}

class GlassesStore {
  private state: GlassesStoreState = createInitialState();
  private listeners = new Set<Listener>();
  private zCounter = 25;
  private noticeTimer: number | null = null;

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

  showNotice(message: string, durationMs = 2600): void {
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

  focusWindow(id: 'map' | 'coach'): void {
    this.zCounter += 1;
    const prev = this.state.windows[id];
    this.state = {
      ...this.state,
      windows: {
        ...this.state.windows,
        [id]: { ...prev, zIndex: this.zCounter },
      },
    };
    this.emit();
  }

  setWindowVisible(id: 'map' | 'coach', visible: boolean): void {
    this.zCounter += 1;
    const prev = this.state.windows[id];
    this.state = {
      ...this.state,
      windows: {
        ...this.state.windows,
        [id]: { ...prev, visible, zIndex: visible ? this.zCounter : prev.zIndex },
      },
    };
    this.emit();
  }

  moveWindowBy(id: 'map' | 'coach', dxNorm: number, dyNorm: number): void {
    const prev = this.state.windows[id];
    const nextX = Math.max(0.02, Math.min(0.72, prev.x + dxNorm));
    const nextY = Math.max(0.04, Math.min(0.66, prev.y + dyNorm));
    this.state = {
      ...this.state,
      windows: {
        ...this.state.windows,
        [id]: { ...prev, x: nextX, y: nextY },
      },
    };
    this.emit();
  }

  scaleWindowBy(id: 'map' | 'coach', deltaScale: number): void {
    const prev = this.state.windows[id];
    const nextScale = Math.max(0.8, Math.min(1.28, prev.scale + deltaScale));
    this.state = {
      ...this.state,
      windows: {
        ...this.state.windows,
        [id]: { ...prev, scale: nextScale },
      },
    };
    this.emit();
  }

  nudgeMapZoom(delta: number): void {
    this.state = {
      ...this.state,
      mapZoomStepSignal: {
        seq: this.state.mapZoomStepSignal.seq + 1,
        delta,
      },
    };
    this.emit();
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
    if (this.state.windows.map.visible) apps.push('map');
    if (this.state.windows.coach.visible || this.state.suggestionsEnabled) apps.push('coach');
    if (this.state.visionLensActive) apps.push('lens');
    return apps;
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

export const glassesStore = new GlassesStore();
