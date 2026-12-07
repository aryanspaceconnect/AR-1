import {
  computeHandKinematics,
  HandKinematicPredictor,
  OneEuroFilter3D,
  type Handedness,
  type HandKinematicsFrame,
  type Vec3,
} from '../vision/handKinematics.ts';
import { MediaPipeHandTracker } from '../vision/mediaPipeTracker.ts';
import { EyewearCameraManager } from '../vision/eyewearCameraManager.ts';
import {
  SpatialGestureEngine,
  type SpatialCursorState,
  type SpatialGestureEvent,
} from '../vision/spatialGestureEngine.ts';
import {
  applyHardwareCameraControls,
  DarkSceneMonitor,
  OpticalVisionRenderer,
  readHardwareOpticalCapabilities,
  splitOpticalZoom,
  type HardwareOpticalCapabilities,
} from '../vision/opticalVisionEngine.ts';
import {
  assessAddresseeLocally,
  type OpticalMode,
  type ParsedDirectCommand,
} from '../services/addresseeEngine.ts';
import { LiveVoiceClient } from '../services/liveVoiceClient.ts';
import {
  requestAddresseeDecision,
  requestGlassesSuggestions,
  requestOpticalDecision,
} from '../services/glassesApi.ts';
import type { LiveToolAction } from '../services/glassesTypes.ts';
import {
  glassesStore,
  type EyewearCameraMode,
  type SpatialRouteSummary,
} from './glassesStore.ts';

interface PerHandFilterBank {
  normFilters: OneEuroFilter3D[];
  worldFilters: OneEuroFilter3D[];
  predictor: HandKinematicPredictor;
  prevFrame: HandKinematicsFrame | null;
}

interface MinimalSpeechRecognitionEvent {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
}

interface MinimalSpeechRecognition {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: MinimalSpeechRecognitionEvent) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function createFilterBank(): PerHandFilterBank {
  return {
    normFilters: Array.from({ length: 21 }, () => new OneEuroFilter3D(2.0, 0.7, 1.0)),
    worldFilters: Array.from({ length: 21 }, () => new OneEuroFilter3D(2.0, 0.7, 1.0)),
    predictor: new HandKinematicPredictor(),
    prevFrame: null,
  };
}

const OPTICAL_MODE_ORDER: OpticalMode[] = ['clear', 'night_thermal', 'depth_edge'];

function formatOpticalModeLabel(mode: OpticalMode): string {
  if (mode === 'night_thermal') return 'Night Thermal';
  if (mode === 'depth_edge') return 'Depth Edge';
  return 'Clear Optics';
}

class GlassesController {
  private displayVideo: HTMLVideoElement | null = null;
  private trackerVideo: HTMLVideoElement | null = null;
  private opticalCanvas: HTMLCanvasElement | null = null;

  private cameraManager = new EyewearCameraManager();
  private opticalRenderer = new OpticalVisionRenderer();
  private darkMonitor = new DarkSceneMonitor(6500);
  private handTracker: MediaPipeHandTracker | null = null;
  private gestureEngine = new SpatialGestureEngine();
  private filterBanks: Record<Handedness, PerHandFilterBank> = {
    Right: createFilterBank(),
    Left: createFilterBank(),
  };

  private hwCaps: HardwareOpticalCapabilities = {
    zoomMin: 1,
    zoomMax: 1,
    supportsZoom: false,
    supportsTorch: false,
    supportsFocusPoint: false,
    exposureMin: 0,
    exposureMax: 0,
    supportsExposure: false,
  };

  private rafId: number | null = null;
  private mounted = false;
  private verifyMode = false;
  private snapshotCanvas: HTMLCanvasElement | null = null;
  private quotaListenerBound = false;

  // Optical smooth interpolation state
  private targetZoom = 1.0;
  private smoothZoom = 1.0;
  private focusNormX = 0.5;
  private focusNormY = 0.5;
  private currentDarkGain = 0;
  private lastPhotometryAtMs = 0;
  private opticalEvalInFlight = false;

  // Ambient speech + AI dialogue state
  private speechRecognition: MinimalSpeechRecognition | null = null;
  private lastAiDialogueAtMs = 0;
  private pendingUserCaption = '';
  private pendingAiCaption = '';
  private pendingVoicePromptQueue: string | null = null;
  private captionClearTimer: number | null = null;
  private whisperClearTimer: number | null = null;
  private coachAbort: AbortController | null = null;

  private readonly voiceClient = new LiveVoiceClient({
    onStatusChange: (status, error) => {
      glassesStore.patch({
        voiceStatus: status,
        voiceError: error ?? null,
      });
      if (status === 'live') {
        this.lastAiDialogueAtMs = Date.now();
        this.stopAmbientSpeech();
        if (this.pendingVoicePromptQueue) {
          const prompt = this.pendingVoicePromptQueue;
          this.pendingVoicePromptQueue = null;
          this.voiceClient.sendTextTurn(prompt);
        }
      } else if (status === 'idle' && this.mounted && !this.verifyMode) {
        this.startAmbientSpeech();
      }
    },
    onInputTranscript: (chunk) => {
      this.pendingUserCaption = (this.pendingUserCaption + ' ' + chunk).trim().slice(-220);
      glassesStore.patch({ liveUserCaption: this.pendingUserCaption });
    },
    onOutputTranscript: (chunk) => {
      this.lastAiDialogueAtMs = Date.now();
      this.pendingAiCaption = (this.pendingAiCaption + ' ' + chunk).trim().slice(-240);
      glassesStore.patch({ liveAiCaption: this.pendingAiCaption });
    },
    onTurnComplete: () => {
      const userLine = this.pendingUserCaption.trim();
      const aiLine = this.pendingAiCaption.trim();
      if (userLine) glassesStore.appendTurn('user', userLine);
      if (aiLine) glassesStore.appendTurn('assistant', aiLine);
      this.pendingUserCaption = '';
      this.pendingAiCaption = '';
      this.scheduleCaptionFade(5500);
    },
    onToolAction: (action) => {
      this.handleVoiceToolAction(action);
    },
    onAudioLevels: (micLevel, aiLevel) => {
      glassesStore.patch({ micLevel, aiLevel });
    },
  });

  bindQuotaListener(): void {
    if (this.quotaListenerBound || typeof window === 'undefined') return;
    this.quotaListenerBound = true;
    window.addEventListener('gmp-quota-exceeded', () => {
      glassesStore.patch({ mapsQuotaExceeded: true });
    });
  }

  attachStage(
    displayVideo: HTMLVideoElement | null,
    trackerVideo: HTMLVideoElement | null,
    opticalCanvas: HTMLCanvasElement | null,
  ): void {
    this.displayVideo = displayVideo;
    this.trackerVideo = trackerVideo;
    this.opticalCanvas = opticalCanvas;
    this.bindQuotaListener();

    if (!displayVideo || !trackerVideo || !opticalCanvas) {
      this.dispose();
      return;
    }

    if (this.mounted) return;
    this.mounted = true;

    this.opticalRenderer.attach(opticalCanvas);

    this.verifyMode =
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('verify') === '1';

    this.exposeVerifyHooks();
    this.requestInitialGeolocation();

    if (this.verifyMode) {
      glassesStore.patch({
        cameraMode: 'environment',
        cameraActive: true,
        handTrackerReady: true,
        ambientSpeechActive: true,
        userLocation: { lat: 37.7897, lng: -122.4014 },
      });
      this.renderVerifyCanvas();
      return;
    }

    void this.bootHardwarePipelines();
  }

  private renderVerifyCanvas(): void {
    if (!this.verifyMode) return;
    const snap = glassesStore.getSnapshot();
    this.opticalRenderer.renderSyntheticVerificationScene({
      mode: snap.opticalMode,
      shaderZoom: snap.zoomLevel,
      focusX: this.focusNormX,
      focusY: this.focusNormY,
      mirrorX: snap.isDisplayMirrored,
      timeSec: performance.now() / 1000,
      darkGain: snap.isDarkScene ? 0.85 : 0.2,
    });
  }

  private async bootHardwarePipelines(): Promise<void> {
    if (!this.displayVideo || !this.trackerVideo) return;

    // Default to rear world-facing camera ('environment')
    const camRes = await this.cameraManager.start(
      glassesStore.getSnapshot().cameraMode,
      this.displayVideo,
      this.trackerVideo,
    );

    this.hwCaps = readHardwareOpticalCapabilities(camRes.displayTrack);

    glassesStore.patch({
      cameraActive: camRes.ok,
      cameraMode: camRes.mode,
      hasDualCameras: camRes.hasDualCameras,
      isDisplayMirrored: camRes.isMirrored,
      cameraError: camRes.ok ? null : camRes.error ?? 'Unable to open camera.',
    });

    // Start ambient hands-free speech listener immediately (zero buttons required)
    this.startAmbientSpeech();

    try {
      this.handTracker = new MediaPipeHandTracker();
      const status = await this.handTracker.initialize();
      glassesStore.patch({ handTrackerReady: status.ready });
    } catch {
      glassesStore.patch({ handTrackerReady: false });
    }

    if (this.mounted && this.rafId === null) {
      this.rafId = window.requestAnimationFrame(this.tick);
    }
  }

  private requestInitialGeolocation(): void {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      glassesStore.patch({ userLocation: { lat: 37.7897, lng: -122.4014 } });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        glassesStore.patch({
          userLocation: {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
          },
        });
      },
      () => {
        if (!glassesStore.getSnapshot().userLocation) {
          glassesStore.patch({ userLocation: { lat: 37.7897, lng: -122.4014 } });
        }
      },
      { enableHighAccuracy: false, timeout: 6000, maximumAge: 60_000 },
    );
  }

  private startAmbientSpeech(): void {
    if (typeof window === 'undefined' || this.speechRecognition) return;
    if (glassesStore.getSnapshot().voiceStatus === 'live') return;

    const SpeechRecCtor = (
      window as unknown as {
        SpeechRecognition?: new () => MinimalSpeechRecognition;
        webkitSpeechRecognition?: new () => MinimalSpeechRecognition;
      }
    ).SpeechRecognition ||
      (
        window as unknown as {
          webkitSpeechRecognition?: new () => MinimalSpeechRecognition;
        }
      ).webkitSpeechRecognition;

    if (!SpeechRecCtor) return;

    try {
      const rec = new SpeechRecCtor();
      rec.continuous = true;
      rec.interimResults = false;
      rec.lang = 'en-US';

      rec.onresult = (event) => {
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const item = event.results[i];
          if (item?.isFinal && item[0]?.transcript) {
            void this.processSpokenUtterance(item[0].transcript);
          }
        }
      };

      rec.onerror = (evt) => {
        if (evt.error === 'not-allowed' || evt.error === 'service-not-allowed') {
          this.speechRecognition = null;
          glassesStore.patch({ ambientSpeechActive: false });
        }
      };

      rec.onend = () => {
        if (
          this.mounted &&
          !this.verifyMode &&
          this.speechRecognition === rec &&
          glassesStore.getSnapshot().voiceStatus === 'idle'
        ) {
          try {
            rec.start();
          } catch {
            // Browser throttled restart
          }
        }
      };

      rec.start();
      this.speechRecognition = rec;
      glassesStore.patch({ ambientSpeechActive: true });
    } catch {
      glassesStore.patch({ ambientSpeechActive: false });
    }
  }

  private stopAmbientSpeech(): void {
    const rec = this.speechRecognition;
    this.speechRecognition = null;
    if (rec) {
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        // Ignore stop error
      }
    }
    glassesStore.patch({ ambientSpeechActive: false });
  }

  private scheduleCaptionFade(delayMs: number): void {
    if (this.captionClearTimer !== null) {
      window.clearTimeout(this.captionClearTimer);
    }
    this.captionClearTimer = window.setTimeout(() => {
      this.captionClearTimer = null;
      glassesStore.patch({ liveUserCaption: '', liveAiCaption: '' });
    }, delayMs);
  }

  private scheduleWhisperFade(delayMs: number): void {
    if (this.whisperClearTimer !== null) {
      window.clearTimeout(this.whisperClearTimer);
    }
    this.whisperClearTimer = window.setTimeout(() => {
      this.whisperClearTimer = null;
      glassesStore.patch({ whisper: '', suggestions: [] });
    }, delayMs);
  }

  /**
   * Two-Stage High-Accuracy Speech Addressee Disambiguation & Execution:
   * - Stage 1 (<1ms): Deterministic command / wake-word / personal-AI / human-dyadic classifier
   * - Stage 2 (~450ms): Calibrated `gemini-decision-1` for gray-zone utterances
   *
   * Example:
   *   "Hey, what is in my calendar today? Can you please tell me?" -> AI assistant
   *   "Hey, are you free today?" -> Human conversation (stays completely silent!)
   */
  async processSpokenUtterance(rawText: string): Promise<{
    route: string;
    addressedToAi: boolean;
    stage: 1 | 2;
  }> {
    const text = rawText.trim();
    if (!text) return { route: 'ambient_ignore', addressedToAi: false, stage: 1 };

    const snap = glassesStore.getSnapshot();
    const activeAiDialogueAgeMs = Date.now() - this.lastAiDialogueAtMs;

    // Stage 1: Deterministic first-principles classification
    const local = assessAddresseeLocally(text, {
      activeAiDialogueAgeMs,
      personInView: false,
    });

    if (local.resolvedLocally) {
      glassesStore.patch({ lastAddresseeRoute: local.route });

      if (local.route === 'ambient_ignore') {
        return { route: 'ambient_ignore', addressedToAi: false, stage: 1 };
      }

      if (local.command) {
        await this.executeDirectCommand(local.command);
        return { route: local.route, addressedToAi: true, stage: 1 };
      }

      if (local.route === 'ai_assistant') {
        await this.routeToVoiceAi(local.cleanedUtterance);
        return { route: 'ai_assistant', addressedToAi: true, stage: 1 };
      }

      // Human-to-human speech: NEVER interrupt aloud!
      glassesStore.appendTurn('other', local.cleanedUtterance);
      if (snap.suggestionsEnabled) {
        void this.fetchSilentCoachWhisper(local.cleanedUtterance);
      }
      return { route: 'human_conversation', addressedToAi: false, stage: 1 };
    }

    // Stage 2: Gray-zone utterance -> calibrated `gemini-decision-1`
    try {
      const frameBase64 = this.captureLowResFrameBase64();
      const recentTurns = snap.conversationTurns.slice(-6).map((t) => ({
        speaker: t.speaker,
        text: t.text,
      }));

      const decision = await requestAddresseeDecision({
        utterance: text,
        recentTurns,
        activeVoiceSession: snap.voiceStatus === 'live',
        frameBase64,
      });

      const route = decision.route.choice;
      glassesStore.patch({ lastAddresseeRoute: route });

      if (decision.addressedToAi.passed) {
        if (route === 'navigation') {
          this.startNavigation(text);
        } else {
          await this.routeToVoiceAi(text);
        }
        return { route, addressedToAi: true, stage: 2 };
      }

      if (route === 'human_conversation') {
        glassesStore.appendTurn('other', text);
        if (snap.suggestionsEnabled) {
          void this.fetchSilentCoachWhisper(text);
        }
      }
      return { route, addressedToAi: false, stage: 2 };
    } catch {
      // Fail-safe: never rudely interrupt human speech on network failure
      return { route: 'human_conversation', addressedToAi: false, stage: 2 };
    }
  }

  private async routeToVoiceAi(prompt: string): Promise<void> {
    this.lastAiDialogueAtMs = Date.now();
    glassesStore.appendTurn('user', prompt);
    glassesStore.patch({ liveUserCaption: prompt });

    if (this.voiceClient.isConnected()) {
      this.voiceClient.sendTextTurn(prompt);
      return;
    }

    this.pendingVoicePromptQueue = prompt;
    if (!this.verifyMode) {
      await this.voiceClient.connect(() => this.displayVideo);
    }
  }

  private async fetchSilentCoachWhisper(utterance: string): Promise<void> {
    this.coachAbort?.abort();
    const abort = new AbortController();
    this.coachAbort = abort;

    try {
      const snap = glassesStore.getSnapshot();
      const res = await requestGlassesSuggestions(
        {
          transcript: utterance,
          recentTurns: snap.conversationTurns.slice(-6).map((t) => ({
            speaker: t.speaker,
            text: t.text,
          })),
          contextIntent: 'conversation_reply',
          frameBase64: this.captureLowResFrameBase64(),
        },
        abort.signal,
      );
      glassesStore.patch({
        whisper: res.whisper,
        suggestions: res.suggestions,
      });
      this.scheduleWhisperFade(9000);
    } catch {
      // Quietly ignore if aborted or busy
    }
  }

  private async executeDirectCommand(cmd: ParsedDirectCommand): Promise<void> {
    if (cmd.kind === 'set_optical_mode' && cmd.opticalMode) {
      this.setOpticalMode(cmd.opticalMode, false);
      return;
    }
    if (cmd.kind === 'zoom_in') {
      const next = cmd.zoomTarget ?? Math.min(6, glassesStore.getSnapshot().zoomLevel + 1.0);
      this.setCameraZoom(next);
      return;
    }
    if (cmd.kind === 'zoom_out') {
      const next = Math.max(1.0, glassesStore.getSnapshot().zoomLevel - 1.0);
      this.setCameraZoom(next);
      return;
    }
    if (cmd.kind === 'zoom_reset') {
      this.setCameraZoom(1.0);
      return;
    }
    if (cmd.kind === 'auto_zoom') {
      await this.triggerAiAutoZoom();
      return;
    }
    if (cmd.kind === 'toggle_torch' && typeof cmd.enabled === 'boolean') {
      this.setTorch(cmd.enabled);
      return;
    }
    if (cmd.kind === 'switch_camera' && cmd.cameraMode) {
      await this.switchCameraMode(cmd.cameraMode);
      return;
    }
    if (cmd.kind === 'start_navigation' && cmd.destination) {
      this.startNavigation(cmd.destination);
      return;
    }
    if (cmd.kind === 'end_navigation') {
      this.endNavigation();
      return;
    }
    if (cmd.kind === 'toggle_coach' && typeof cmd.enabled === 'boolean') {
      this.toggleSuggestions(cmd.enabled);
    }
  }

  setOpticalMode(mode: OpticalMode, triggeredAutomatically = false): void {
    const prev = glassesStore.getSnapshot().opticalMode;
    glassesStore.patch({
      opticalMode: mode,
      autoOpticalEnabled: triggeredAutomatically ? true : glassesStore.getSnapshot().autoOpticalEnabled,
    });
    if (prev !== mode) {
      glassesStore.showNotice(
        triggeredAutomatically
          ? `Dark room · ${formatOpticalModeLabel(mode)}`
          : formatOpticalModeLabel(mode),
      );
    }
    if (this.verifyMode) {
      this.renderVerifyCanvas();
    }
  }

  cycleOpticalMode(direction: 1 | -1 = 1): void {
    const cur = glassesStore.getSnapshot().opticalMode;
    const idx = OPTICAL_MODE_ORDER.indexOf(cur);
    const next =
      OPTICAL_MODE_ORDER[(idx + direction + OPTICAL_MODE_ORDER.length) % OPTICAL_MODE_ORDER.length];
    this.setOpticalMode(next, false);
  }

  setCameraZoom(zoom: number, focus?: { x: number; y: number }): void {
    const clamped = Math.max(1.0, Math.min(6.0, zoom));
    this.targetZoom = clamped;
    if (focus) {
      this.focusNormX = Math.max(0.08, Math.min(0.92, focus.x));
      this.focusNormY = Math.max(0.08, Math.min(0.92, focus.y));
      glassesStore.pulseFocusPoint(this.focusNormX, this.focusNormY);
    } else if (clamped <= 1.05) {
      this.focusNormX = 0.5;
      this.focusNormY = 0.5;
    }

    const split = splitOpticalZoom(clamped, this.hwCaps);
    void applyHardwareCameraControls(this.cameraManager.getDisplayTrack(), this.hwCaps, {
      hardwareZoom: split.hardwareZoom,
      focusPoint: focus ?? undefined,
    });

    glassesStore.pulseZoomHud(clamped);
    if (this.verifyMode) {
      this.smoothZoom = clamped;
      this.renderVerifyCanvas();
    }
  }

  lockOpticalFocus(x: number, y: number): void {
    this.focusNormX = Math.max(0.06, Math.min(0.94, x));
    this.focusNormY = Math.max(0.06, Math.min(0.94, y));
    glassesStore.pulseFocusPoint(this.focusNormX, this.focusNormY);
    void applyHardwareCameraControls(this.cameraManager.getDisplayTrack(), this.hwCaps, {
      focusPoint: { x: this.focusNormX, y: this.focusNormY },
    });
    if (this.verifyMode) {
      this.renderVerifyCanvas();
    }
  }

  async triggerAiAutoZoom(userQuery = 'Read or focus on the central subject'): Promise<void> {
    const snap = glassesStore.getSnapshot();
    glassesStore.pulseFocusPoint(0.5, 0.5);

    try {
      const frameBase64 = this.captureLowResFrameBase64();
      const decision = await requestOpticalDecision({
        meanLuma: snap.isDarkScene ? 0.14 : 0.52,
        darkPixelRatio: snap.isDarkScene ? 0.72 : 0.12,
        edgeContrast: 0.35,
        estimatedLux: snap.isDarkScene ? 12 : 280,
        currentMode: snap.opticalMode,
        currentZoom: snap.zoomLevel,
        userQuery,
        frameBase64,
      });

      const nextZoom = decision.autoZoomNeeded.passed
        ? decision.recommendedZoom
        : Math.min(3.0, Math.max(2.2, snap.zoomLevel + 1.2));
      this.setCameraZoom(nextZoom, { x: 0.5, y: 0.5 });
      glassesStore.showNotice(`Auto-Zoom ${nextZoom.toFixed(1)}×`);
    } catch {
      this.setCameraZoom(2.4, { x: 0.5, y: 0.5 });
      glassesStore.showNotice('Auto-Zoom 2.4×');
    }
  }

  setTorch(enabled: boolean): void {
    glassesStore.patch({ torchOn: enabled });
    void applyHardwareCameraControls(this.cameraManager.getDisplayTrack(), this.hwCaps, {
      torch: enabled,
    });
    glassesStore.showNotice(enabled ? 'Light on' : 'Light off');
  }

  async switchCameraMode(targetMode?: EyewearCameraMode): Promise<void> {
    if (!this.displayVideo || !this.trackerVideo) return;
    const state = glassesStore.getSnapshot();
    const order: EyewearCameraMode[] = state.hasDualCameras
      ? ['environment', 'selfie', 'dual']
      : ['environment', 'selfie'];
    const nextMode =
      targetMode ?? order[(order.indexOf(state.cameraMode) + 1) % order.length];

    const res = await this.cameraManager.start(nextMode, this.displayVideo, this.trackerVideo);
    this.hwCaps = readHardwareOpticalCapabilities(res.displayTrack);

    glassesStore.patch({
      cameraActive: res.ok,
      cameraMode: res.mode,
      hasDualCameras: res.hasDualCameras,
      isDisplayMirrored: res.isMirrored,
      cameraError: res.ok ? null : res.error ?? null,
    });
    if (res.ok) {
      const label =
        res.mode === 'environment'
          ? 'Rear world camera'
          : res.mode === 'selfie'
            ? 'Front face camera'
            : 'Dual camera active';
      glassesStore.showNotice(label);
    }
  }

  startNavigation(destination: string): void {
    const clean = destination.trim();
    if (!clean) return;
    glassesStore.patch({
      navActive: true,
      navDestinationQuery: clean,
    });
    glassesStore.showNotice(`Navigating to ${clean}`);
  }

  endNavigation(): void {
    glassesStore.patch({
      navActive: false,
      navDestinationQuery: '',
      routeSummary: null,
    });
    glassesStore.showNotice('Navigation ended');
  }

  async toggleVoiceLive(): Promise<void> {
    const status = glassesStore.getSnapshot().voiceStatus;
    if (status === 'live' || status === 'connecting') {
      this.voiceClient.disconnect();
      glassesStore.showNotice('Voice paused');
      return;
    }
    this.stopAmbientSpeech();
    await this.voiceClient.connect(() => this.displayVideo);
  }

  toggleSuggestions(force?: boolean): void {
    const prev = glassesStore.getSnapshot().suggestionsEnabled;
    const next = typeof force === 'boolean' ? force : !prev;
    glassesStore.patch({
      suggestionsEnabled: next,
      whisper: next ? glassesStore.getSnapshot().whisper : '',
      suggestions: next ? glassesStore.getSnapshot().suggestions : [],
    });
    glassesStore.showNotice(next ? 'Silent whispers on' : 'Silent whispers off');
  }

  toggleScreenTouchSheet(force?: boolean): void {
    const prev = glassesStore.getSnapshot().screenTouchSheetOpen;
    const next = typeof force === 'boolean' ? force : !prev;
    glassesStore.patch({ screenTouchSheetOpen: next });
  }

  private handleVoiceToolAction(action: LiveToolAction): void {
    if (action.name === 'navigate_to_place') {
      const dest = typeof action.args.destination === 'string' ? action.args.destination : '';
      if (dest) this.startNavigation(dest);
    } else if (action.name === 'end_navigation') {
      this.endNavigation();
    } else if (action.name === 'set_optical_mode') {
      const m = action.args.mode;
      if (m === 'clear' || m === 'night_thermal' || m === 'depth_edge') {
        this.setOpticalMode(m, false);
      }
    } else if (action.name === 'set_camera_zoom') {
      const z = typeof action.args.zoom === 'number' ? action.args.zoom : 1.0;
      const autoFocus = Boolean(action.args.autoFocus);
      this.setCameraZoom(z, autoFocus ? { x: 0.5, y: 0.5 } : undefined);
    } else if (action.name === 'switch_camera') {
      const m = action.args.mode;
      if (m === 'environment' || m === 'selfie' || m === 'dual') {
        void this.switchCameraMode(m);
      }
    } else if (action.name === 'toggle_torch') {
      this.setTorch(Boolean(action.args.enabled));
    } else if (action.name === 'toggle_conversation_coach') {
      this.toggleSuggestions(Boolean(action.args.enabled));
    }
  }

  private captureLowResFrameBase64(): string | undefined {
    const video = this.displayVideo;
    if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      return undefined;
    }
    if (!this.snapshotCanvas) {
      this.snapshotCanvas = document.createElement('canvas');
    }
    const targetW = 384;
    const scale = targetW / video.videoWidth;
    const targetH = Math.max(160, Math.round(video.videoHeight * scale));
    this.snapshotCanvas.width = targetW;
    this.snapshotCanvas.height = targetH;
    const ctx = this.snapshotCanvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.drawImage(video, 0, 0, targetW, targetH);
    const dataUrl = this.snapshotCanvas.toDataURL('image/jpeg', 0.6);
    return dataUrl.split(',')[1];
  }

  private async evaluateDarkSceneWithDecisionsApi(
    meanLuma: number,
    darkPixelRatio: number,
    edgeContrast: number,
    estimatedLux: number,
    localSuggestion: 'dark' | 'bright',
  ): Promise<void> {
    if (this.opticalEvalInFlight) return;
    this.opticalEvalInFlight = true;
    const snap = glassesStore.getSnapshot();

    try {
      const frameBase64 = this.captureLowResFrameBase64();
      const decision = await requestOpticalDecision({
        meanLuma,
        darkPixelRatio,
        edgeContrast,
        estimatedLux,
        currentMode: snap.opticalMode,
        currentZoom: snap.zoomLevel,
        frameBase64,
      });

      glassesStore.patch({ isDarkScene: decision.isDarkEnvironment.passed });

      if (glassesStore.getSnapshot().autoOpticalEnabled) {
        if (decision.isDarkEnvironment.passed && snap.opticalMode === 'clear') {
          const darkMode =
            decision.recommendedMode.choice === 'depth_edge' ? 'depth_edge' : 'night_thermal';
          this.setOpticalMode(darkMode, true);
          void applyHardwareCameraControls(this.cameraManager.getDisplayTrack(), this.hwCaps, {
            exposureBoost: 0.78,
          });
        } else if (!decision.isDarkEnvironment.passed && snap.opticalMode !== 'clear') {
          this.setOpticalMode('clear', true);
          void applyHardwareCameraControls(this.cameraManager.getDisplayTrack(), this.hwCaps, {
            exposureBoost: 0.5,
          });
        }
      }
    } catch {
      // Pure photometric fallback if server temporarily busy
      if (glassesStore.getSnapshot().autoOpticalEnabled) {
        if (localSuggestion === 'dark' && snap.opticalMode === 'clear') {
          this.setOpticalMode('night_thermal', true);
        } else if (localSuggestion === 'bright' && snap.opticalMode !== 'clear') {
          this.setOpticalMode('clear', true);
        }
      }
    } finally {
      this.opticalEvalInFlight = false;
    }
  }

  private tick = (nowMs: number): void => {
    if (!this.mounted) return;
    this.rafId = window.requestAnimationFrame(this.tick);

    const state = glassesStore.getSnapshot();

    // Smoothly glide optical zoom toward target without stepping jitter
    this.smoothZoom += (this.targetZoom - this.smoothZoom) * 0.22;
    if (Math.abs(this.targetZoom - this.smoothZoom) < 0.005) {
      this.smoothZoom = this.targetZoom;
    }

    // 1. Render 60 FPS WebGL2 optical passthrough (clear / night_thermal / depth_edge + zoom)
    if (this.displayVideo && this.displayVideo.readyState >= 2) {
      const split = splitOpticalZoom(this.smoothZoom, this.hwCaps);
      this.opticalRenderer.renderVideo(this.displayVideo, {
        mode: state.opticalMode,
        shaderZoom: split.shaderZoom,
        focusX: this.focusNormX,
        focusY: this.focusNormY,
        mirrorX: state.isDisplayMirrored,
        timeSec: nowMs / 1000,
        darkGain: this.currentDarkGain,
      });

      // 2. Real-time photometric darkness monitor (~1 Hz) -> Decisions API auto night-vision
      if (nowMs - this.lastPhotometryAtMs >= 1150) {
        this.lastPhotometryAtMs = nowMs;
        const photo = this.opticalRenderer.sampleVideoPhotometry(this.displayVideo);
        if (photo) {
          this.currentDarkGain = Math.max(0, Math.min(1, (0.35 - photo.meanLuma) / 0.28));
          const evalRes = this.darkMonitor.evaluate(photo, nowMs);
          if (evalRes.shouldEvaluateServer && evalRes.suggestedLocalState !== 'unchanged') {
            void this.evaluateDarkSceneWithDecisionsApi(
              photo.meanLuma,
              photo.darkPixelRatio,
              photo.edgeContrast,
              photo.estimatedLux,
              evalRes.suggestedLocalState,
            );
          }
        }
      }
    }

    // 3. Track hands & dispatch 100% gesture controls
    const trackingVideo =
      state.cameraMode === 'dual' && this.trackerVideo && this.trackerVideo.readyState >= 2
        ? this.trackerVideo
        : this.displayVideo;

    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;

    if (this.handTracker && trackingVideo && trackingVideo.readyState >= 2) {
      const rawHands = this.handTracker.detect(trackingVideo, nowMs);
      if (rawHands !== null) {
        const mirrorX = state.cameraMode === 'selfie' || state.cameraMode === 'dual';
        const kinematicFrames: HandKinematicsFrame[] = [];

        for (const raw of rawHands) {
          const bank = this.filterBanks[raw.handedness];
          const smoothedNorm: Vec3[] = raw.landmarks.map((p, idx) =>
            bank.normFilters[idx].filter(p, nowMs),
          );
          const smoothedWorld: Vec3[] = raw.worldLandmarks.map((p, idx) =>
            bank.worldFilters[idx].filter(p, nowMs),
          );
          const frame = computeHandKinematics(
            smoothedNorm,
            smoothedWorld,
            raw.handedness,
            nowMs,
            vw,
            vh,
            bank.prevFrame,
            50,
            mirrorX,
            bank.predictor,
          );
          bank.prevFrame = frame;
          kinematicFrames.push(frame);
        }

        const gestureOut = this.gestureEngine.update(kinematicFrames, nowMs);
        glassesStore.patch({ cursor: gestureOut.cursor });

        for (const evt of gestureOut.events) {
          this.dispatchSpatialGestureEvent(evt);
        }
      }
    }
  };

  dispatchSpatialGestureEvent(evt: SpatialGestureEvent): void {
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const px = evt.x * vw;
    const py = evt.y * vh;

    // 1. Crisp Double-Pinch -> Toggle hands-free AI Voice conversation
    if (evt.type === 'double_pinch') {
      void this.toggleVoiceLive();
      return;
    }

    // 2. Single Pinch -> Activate fallback item if open, otherwise lock optical autofocus at (x, y)
    if (evt.type === 'pinch_click') {
      const els = document.elementsFromPoint(px, py);
      for (const el of els) {
        const interactive = el.closest('[data-spatial-interactive]') as HTMLElement | null;
        if (interactive) {
          interactive.click();
          interactive.classList.add('spatial-pinch-flash');
          window.setTimeout(() => interactive.classList.remove('spatial-pinch-flash'), 220);
          return;
        }
      }
      this.lockOpticalFocus(evt.x, evt.y);
      return;
    }

    // 3. Two-Hand Pinch-Spread -> Smooth optical hardware + WebGL2 camera zoom (1.0x..6.0x)
    if (evt.type === 'two_hand_zoom_update' && typeof evt.zoomDelta === 'number') {
      const nextZoom = glassesStore.getSnapshot().zoomLevel + evt.zoomDelta * 2.4;
      this.setCameraZoom(nextZoom);
      return;
    }

    // 4. Open-Palm Lateral Air-Swipe -> Cycle Clear <-> Night Thermal <-> Depth Edge optics
    if (evt.type === 'swipe_left') {
      this.cycleOpticalMode(1);
      return;
    }

    if (evt.type === 'swipe_right') {
      this.cycleOpticalMode(-1);
      return;
    }

    // 5. Deliberate Wrist-Flip Palm Glance -> Toggle Silent Conversation Whisper Coach
    if (evt.type === 'palm_glance') {
      this.toggleSuggestions();
    }
  }

  private exposeVerifyHooks(): void {
    if (typeof window === 'undefined') return;
    (window as unknown as Record<string, unknown>).__GLASSES_VERIFY__ = {
      setOpticalMode: (mode: OpticalMode, dark = false) => {
        glassesStore.patch({ opticalMode: mode, isDarkScene: dark });
        this.renderVerifyCanvas();
      },
      setZoom: (zoom: number, fx = 0.5, fy = 0.5) => {
        this.setCameraZoom(zoom, { x: fx, y: fy });
      },
      setCursor: (cursor: Partial<SpatialCursorState>) => {
        glassesStore.patch({
          cursor: { ...glassesStore.getSnapshot().cursor, ...cursor },
        });
      },
      setNavDemo: (route: SpatialRouteSummary, query = 'Ferry Building San Francisco') => {
        glassesStore.patch({
          navActive: true,
          navDestinationQuery: query,
          routeSummary: route,
        });
      },
      clearNav: () => this.endNavigation(),
      setWhisperDemo: (whisper: string, liveAiCaption = '') => {
        glassesStore.patch({
          suggestionsEnabled: Boolean(whisper),
          whisper,
          liveAiCaption,
          voiceStatus: liveAiCaption ? 'live' : 'idle',
        });
      },
      speakUtterance: (text: string) => this.processSpokenUtterance(text),
      triggerGesture: (evt: SpatialGestureEvent) => this.dispatchSpatialGestureEvent(evt),
      getState: () => glassesStore.getSnapshot(),
    };
  }

  dispose(): void {
    this.mounted = false;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.captionClearTimer !== null) {
      window.clearTimeout(this.captionClearTimer);
      this.captionClearTimer = null;
    }
    if (this.whisperClearTimer !== null) {
      window.clearTimeout(this.whisperClearTimer);
      this.whisperClearTimer = null;
    }
    this.coachAbort?.abort();
    this.stopAmbientSpeech();
    this.voiceClient.disconnect();
    this.opticalRenderer.dispose();
    this.cameraManager.stopAll(this.displayVideo, this.trackerVideo);
    this.handTracker?.dispose();
    this.handTracker = null;
    this.gestureEngine.reset();
    this.darkMonitor.reset();
    this.displayVideo = null;
    this.trackerVideo = null;
    this.opticalCanvas = null;
  }
}

export const glassesController = new GlassesController();
