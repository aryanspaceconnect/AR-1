import type { SpatialCursorState } from '../vision/spatialGestureEngine.ts';
import type { SpatialOverlayItem } from '../vision/spatialGrid.ts';
import type { TrackedObjectState } from '../vision/universalTracker.ts';
import type { EyeGazeState } from '../vision/eyeGazeTracker.ts';
import type { DeviceImuSnapshot } from '../sensors/deviceSensorEngine.ts';
import type { NeuralDepthState } from '../vision/neuralDepthEngine.ts';
import type { AddresseeRoute, OpticalMode, VocalAcousticAnalysis } from '../services/addresseeEngine.ts';
import type {
  ConversationSuggestionChip,
  SpatialAppId,
} from '../services/glassesTypes.ts';
import {
  loadLocalFiles,
  loadLocalMemories,
  loadLocalMessages,
  loadLocalProfile,
  type HuxMemoryItemData,
  type HuxMessageItemData,
  type HuxUserProfileData,
  type HuxWorkspaceFileData,
} from '../services/huxPersistence.ts';

export type EyewearCameraMode = 'environment' | 'selfie' | 'dual';
export type VoiceLiveStatus = 'idle' | 'connecting' | 'live' | 'error';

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

export interface GlassesStoreState {
  cameraMode: EyewearCameraMode;
  isDisplayMirrored: boolean;
  cameraActive: boolean;
  hasDualCameras: boolean;
  cameraError: string | null;

  /** Strictly real optical capabilities: clear passthrough vs real neural depth prediction */
  opticalMode: OpticalMode;
  neuralDepth: NeuralDepthState;
  autoZoomActive: boolean;
  zoomLevel: number;
  zoomHudVisible: boolean;
  torchOn: boolean;
  focusPoint: OpticalFocusLock | null;

  /** Universal real-time object tracking (any named object via COCO + Gemini Vision locate) */
  objectTrackingActive: boolean;
  objectTrackQuery: string;
  trackedObject: TrackedObjectState | null;
  trackPromptOpen: boolean;

  /** Exact finger-midpoint spatial pinch cursor */
  cursor: SpatialCursorState;
  handTrackerReady: boolean;

  /** Front-camera MediaPipe FaceLandmarker iris & head-pose gaze */
  gaze: EyeGazeState;

  /** Real device IMU fusion (accelerometer + gyroscope + orientation) */
  imu: DeviceImuSnapshot;

  /** Virtual 12x8 Spatial Grid frameless interactive overlays (HTML / SVG from Scan) */
  spatialOverlays: SpatialOverlayItem[];
  activeGrabItemId: string | null;
  scanning: boolean;

  /** Frameless auto-scrolling Liquid Glass file reader */
  openReaderFileId: string | null;
  readerAutoScroll: boolean;
  readerScrollSpeed: number;
  fileShelfOpen: boolean;

  /** Wearer profile, cloud sync, files, persistent memories, messages */
  userProfile: HuxUserProfileData;
  onboardingOpen: boolean;
  firebaseConnected: boolean;
  firebaseUid: string | null;
  vocalSignature: VocalAcousticAnalysis;
  workspaceFiles: HuxWorkspaceFileData[];
  memories: HuxMemoryItemData[];
  messages: HuxMessageItemData[];
  agentBusy: boolean;
  lastWebSources: Array<{ title: string; uri: string }>;

  /** Ambient wake-word listener + Gemini Live voice */
  ambientSpeechActive: boolean;
  lastAddresseeRoute: AddresseeRoute | null;
  voiceStatus: VoiceLiveStatus;
  voiceError: string | null;
  micLevel: number;
  aiLevel: number;
  liveUserCaption: string;
  liveAiCaption: string;
  conversationTurns: ConversationTurn[];

  /** Silent whisper coach (during human-to-human conversation) */
  suggestionsEnabled: boolean;
  whisper: string;
  suggestions: ConversationSuggestionChip[];

  /** Optional subtle command prompt bar */
  commandPromptOpen: boolean;

  /** Brief transient confirmation */
  notice: string | null;
}

type Listener = () => void;

const INITIAL_CURSOR: SpatialCursorState = {
  visible: false,
  x: 0.5,
  y: 0.5,
  rawX: 0.5,
  rawY: 0.5,
  thumbX: 0.5,
  thumbY: 0.5,
  indexX: 0.5,
  indexY: 0.5,
  pinchProgress: 0,
  isPinched: false,
  phase: 'IDLE',
  primaryHand: null,
  depthCm: 50,
  coasting: false,
  twoHandSpan: null,
};

const INITIAL_GAZE: EyeGazeState = {
  active: false,
  x: 0.5,
  y: 0.5,
  headYawDeg: 0,
  headPitchDeg: 0,
  isBlinking: false,
  confidence: 0,
};

const INITIAL_IMU: DeviceImuSnapshot = {
  available: false,
  alphaDeg: 0,
  betaDeg: 0,
  gammaDeg: 0,
  yawRateDps: 0,
  pitchRateDps: 0,
  linearMotionMs2: 0,
  isSteady: true,
  isWalking: false,
  parallaxX: 0,
  parallaxY: 0,
};

const INITIAL_NEURAL_DEPTH: NeuralDepthState = {
  status: 'idle',
  progress: 0,
  backend: null,
  error: null,
  centerMeters: null,
  inferenceMs: 0,
};

const SEEDED_FIELD_NOTES: HuxWorkspaceFileData = {
  fileId: 'file_hux_field_notes',
  ownerId: 'local_wearer',
  name: 'field-notes.md',
  language: 'markdown',
  pinnedToHud: false,
  opacity: 0.88,
  updatedAtMs: Date.now(),
  content: `# HUX Optical Field Brief

## 1. Spatial Grid & Direct Manipulation
Pinch directly where your thumb and index fingertip meet to grab any projected overlay on the 12x8 virtual spatial grid. Move your fingers naturally in mid-air to reposition it 1:1 with zero jump, then open your fingers to snap cleanly into place.

## 2. World Scan & Living Overlays
Say "Scan that" or tap Scan to inspect whatever sits in your field of view. HUX captures the rear camera frame, stores a persistent memory in your cloud journal, and projects a frameless interactive SVG or HTML instrument directly over the real subject.

## 3. Universal Object Lock
Name any object around you — "Track that cup", "Focus on the laptop", or "Track that person". Real-time COCO detection pairs with open-vocabulary visual grounding to hold an optical lock with live metric distance estimation.

## 4. Neural Monocular Depth
Activate Depth to run Depth Anything V2 Small directly inside a browser WebGPU/WASM worker. The right-hand gradient scale maps real per-pixel relative depth from 0.5m amber foreground through 1.5m emerald and 3.0m sky to 5m+ deep slate.

## 5. Hands-Free Auto-Scroll Reading
While reading any stored document or scanned note, control cadence effortlessly by voice:
- "Scroll faster" increases cadence in clean increments.
- "Scroll slower" softens the reading pace.
- "Scroll speed 2" locks directly to 2.0x.
- "Pause scroll" freezes the sheet; "Resume scroll" continues.
- "Close file" clears your optical field instantly.

## 6. Sensor Fusion & Eye Gaze
Front-camera iris and head-pose tracking cooperates with accelerometer and gyroscope sensor fusion so projected glass stays calm, legible, and gently stabilized as you move through your space.

## 7. Live Voice Intelligence
Say "Hey HUX" or "Activate" at any moment to open full-duplex Gemini Live voice with live rear-camera vision and direct control over scanning, tracking, depth, files, and memory.`,
};

function shouldAutoStartWithoutModal(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  return params.get('verify') === '1' || params.get('autostart') === '1';
}

function createInitialState(): GlassesStoreState {
  const initialProfile = loadLocalProfile('local_wearer');
  const localFiles = loadLocalFiles();
  const seededFiles = localFiles.length > 0 ? localFiles : [SEEDED_FIELD_NOTES];
  const localMemories = loadLocalMemories();
  const localMessages = loadLocalMessages();
  const bypassModal = shouldAutoStartWithoutModal();

  return {
    cameraMode: 'environment',
    isDisplayMirrored: false,
    cameraActive: false,
    hasDualCameras: false,
    cameraError: null,

    opticalMode: 'clear',
    neuralDepth: INITIAL_NEURAL_DEPTH,
    autoZoomActive: false,
    zoomLevel: 1.0,
    zoomHudVisible: false,
    torchOn: false,
    focusPoint: null,

    objectTrackingActive: false,
    objectTrackQuery: '',
    trackedObject: null,
    trackPromptOpen: false,

    cursor: INITIAL_CURSOR,
    handTrackerReady: false,

    gaze: INITIAL_GAZE,
    imu: INITIAL_IMU,

    spatialOverlays: [],
    activeGrabItemId: null,
    scanning: false,

    openReaderFileId: null,
    readerAutoScroll: true,
    readerScrollSpeed: 1.0,
    fileShelfOpen: false,

    userProfile: initialProfile,
    onboardingOpen: bypassModal ? false : !initialProfile.onboardingCompleted,
    firebaseConnected: false,
    firebaseUid: null,
    vocalSignature: {
      pitchHz: initialProfile.voicePitchHz || 145,
      energyRms: initialProfile.voiceEnergyRms || 0.05,
      zeroCrossingRate: 0.08,
      tone: 'calm',
      speakerMatchScore: 1.0,
    },
    workspaceFiles: seededFiles,
    memories: localMemories,
    messages: localMessages,
    agentBusy: false,
    lastWebSources: [],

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

    commandPromptOpen: false,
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

  showNotice(message: string, durationMs = 2200): void {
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

  pulseFocusPoint(x: number, y: number, durationMs = 2000): void {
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
    if (this.state.spatialOverlays.length > 0) apps.push('overlay');
    if (this.state.openReaderFileId) apps.push('reader');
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
