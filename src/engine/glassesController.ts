import {
  computeHandKinematics,
  HandKinematicPredictor,
  OneEuroFilter3D,
  type Handedness,
  type HandKinematicsFrame,
  type Vec3,
} from '../vision/handKinematics.ts';
import { MediaPipeHandTracker } from '../vision/mediaPipeTracker.ts';
import { BackSceneDetector } from '../vision/backSceneDetector.ts';
import { EyewearCameraManager } from '../vision/eyewearCameraManager.ts';
import {
  SpatialGestureEngine,
  type SpatialCursorState,
  type SpatialGestureEvent,
} from '../vision/spatialGestureEngine.ts';
import {
  beginSpatialGridGrab,
  createSpatialOverlayAtRegion,
  moveSpatialGridGrab,
  releaseSpatialGridGrab,
  type SpatialGridGrabState,
  type SpatialOverlayItem,
} from '../vision/spatialGrid.ts';
import { EyeGazeTracker } from '../vision/eyeGazeTracker.ts';
import { DeviceSensorEngine } from '../sensors/deviceSensorEngine.ts';
import { NeuralDepthEngine } from '../vision/neuralDepthEngine.ts';
import {
  applyHardwareCameraControls,
  OpticalVisionRenderer,
  readHardwareOpticalCapabilities,
  splitOpticalZoom,
  type HardwareOpticalCapabilities,
} from '../vision/opticalVisionEngine.ts';
import {
  createTrackedObjectFromLocate,
  normalizeTargetQuery,
  updateUniversalTrackedObject,
  type TrackedObjectState,
} from '../vision/universalTracker.ts';
import {
  analyzeVocalSignature,
  assessAddresseeLocally,
  type OpticalMode,
  type ParsedDirectCommand,
  type ScrollControlAction,
} from '../services/addresseeEngine.ts';
import { LiveVoiceClient } from '../services/liveVoiceClient.ts';
import {
  requestAddresseeDecision,
  requestGlassesSuggestions,
  requestHuxAgentExecution,
  requestLocateObject,
  requestOpticalDecision,
  requestSpatialScan,
} from '../services/glassesApi.ts';
import type { LiveToolAction } from '../services/glassesTypes.ts';
import {
  getCurrentUid,
  signInWithGooglePopup,
  subscribeToAuth,
  testConnection,
} from '../services/firebaseClient.ts';
import {
  deleteWorkspaceFile,
  fetchMemoriesFromFirestore,
  fetchUserWorkspaceFromFirestore,
  findFileByVoiceQuery,
  loadLocalFiles,
  loadLocalMemories,
  loadLocalMessages,
  loadLocalProfile,
  persistMemoryItem,
  persistMessageItem,
  persistUserProfile,
  persistWorkspaceFile,
  type EyeComfortZone,
  type HuxMemoryCategory,
  type HuxMemoryItemData,
  type HuxMessageItemData,
  type HuxUserProfileData,
  type HuxWorkspaceFileData,
  type HuxWorkspaceLanguage,
} from '../services/huxPersistence.ts';
import { glassesStore, type EyewearCameraMode } from './glassesStore.ts';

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
    normFilters: Array.from({ length: 21 }, () => new OneEuroFilter3D(2.6, 1.2, 1.0)),
    worldFilters: Array.from({ length: 21 }, () => new OneEuroFilter3D(2.6, 1.2, 1.0)),
    predictor: new HandKinematicPredictor(),
    prevFrame: null,
  };
}

class GlassesController {
  private displayVideo: HTMLVideoElement | null = null;
  private trackerVideo: HTMLVideoElement | null = null;
  private opticalCanvas: HTMLCanvasElement | null = null;

  private cameraManager = new EyewearCameraManager();
  private opticalRenderer = new OpticalVisionRenderer();
  private neuralDepthEngine = new NeuralDepthEngine((depthState) => {
    glassesStore.patch({ neuralDepth: depthState });
    if (this.verifyMode) {
      this.renderVerifyCanvas();
    }
  });
  private handTracker: MediaPipeHandTracker | null = null;
  private eyeGazeTracker = new EyeGazeTracker();
  private sensorEngine = new DeviceSensorEngine();
  private sceneDetector = new BackSceneDetector();
  private gestureEngine = new SpatialGestureEngine();
  private filterBanks: Record<Handedness, PerHandFilterBank> = {
    Right: createFilterBank(),
    Left: createFilterBank(),
  };

  private activeGrab: SpatialGridGrabState | null = null;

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

  private targetZoom = 1.0;
  private smoothZoom = 1.0;
  private focusNormX = 0.5;
  private focusNormY = 0.5;
  private lastAutoZoomEvalAtMs = 0;
  private autoZoomEvalInFlight = false;
  private lastVocalSampleAtMs = 0;
  private lastImuEmitMs = 0;
  private lastGazeEmitMs = 0;

  private unsubAuth: (() => void) | null = null;

  private speechRecognition: MinimalSpeechRecognition | null = null;
  private lastAiDialogueAtMs = 0;
  private pendingUserCaption = '';
  private pendingAiCaption = '';
  private pendingVoicePromptQueue: string | null = null;
  private captionClearTimer: number | null = null;
  private whisperClearTimer: number | null = null;
  private coachAbort: AbortController | null = null;
  private agentAbort: AbortController | null = null;
  private scanAbort: AbortController | null = null;
  private locateAbort: AbortController | null = null;

  // Strictly Gemini Live for voice (zero browser window.speechSynthesis)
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
      } else if ((status === 'idle' || status === 'error') && this.mounted && !this.verifyMode) {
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
      this.scheduleCaptionFade(5000);
    },
    onToolAction: (action) => {
      this.handleVoiceToolAction(action);
    },
    onAudioLevels: (micLevel, aiLevel) => {
      glassesStore.patch({ micLevel, aiLevel });
    },
    onVocalSamples: (pcm, sampleRate) => {
      const now = performance.now();
      if (now - this.lastVocalSampleAtMs < 320) return;
      this.lastVocalSampleAtMs = now;
      const profile = glassesStore.getSnapshot().userProfile;
      const sig = analyzeVocalSignature(pcm, sampleRate, profile);
      glassesStore.patch({ vocalSignature: sig });
    },
  });

  attachStage(
    displayVideo: HTMLVideoElement | null,
    trackerVideo: HTMLVideoElement | null,
    opticalCanvas: HTMLCanvasElement | null,
  ): void {
    this.displayVideo = displayVideo;
    this.trackerVideo = trackerVideo;
    this.opticalCanvas = opticalCanvas;

    if (!displayVideo || !trackerVideo || !opticalCanvas) {
      this.dispose();
      return;
    }

    if (this.mounted) return;
    this.mounted = true;

    this.opticalRenderer.attach(opticalCanvas);
    this.bootPersistenceSync();

    this.verifyMode =
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('verify') === '1';

    this.exposeVerifyHooks();

    if (this.verifyMode) {
      glassesStore.patch({
        cameraMode: 'environment',
        cameraActive: true,
        handTrackerReady: true,
        ambientSpeechActive: true,
        onboardingOpen: false,
      });
      this.renderVerifyCanvas();
      return;
    }

    void this.bootHardwarePipelines();
  }

  private bootPersistenceSync(): void {
    void testConnection();

    const initialUid = getCurrentUid() ?? 'local_wearer';
    const localProfile = loadLocalProfile(initialUid);
    const localFiles = loadLocalFiles();
    const localMemories = loadLocalMemories();
    const localMessages = loadLocalMessages();
    const params =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const bypassModal = params?.get('verify') === '1' || params?.get('autostart') === '1';

    glassesStore.patch({
      userProfile: localProfile,
      onboardingOpen: bypassModal ? false : !localProfile.onboardingCompleted,
      workspaceFiles:
        localFiles.length > 0 ? localFiles : glassesStore.getSnapshot().workspaceFiles,
      memories: localMemories,
      messages: localMessages,
    });

    this.unsubAuth = subscribeToAuth((user) => {
      if (!user) {
        glassesStore.patch({
          firebaseConnected: false,
          firebaseUid: null,
        });
        return;
      }

      glassesStore.patch({
        firebaseConnected: true,
        firebaseUid: user.uid,
      });

      void Promise.all([fetchUserWorkspaceFromFirestore(), fetchMemoriesFromFirestore()]).then(
        ([workspace, memories]) => {
          if (workspace.profile) {
            glassesStore.patch({
              userProfile: workspace.profile,
              onboardingOpen: bypassModal ? false : !workspace.profile.onboardingCompleted,
            });
          }
          if (workspace.files.length > 0) {
            glassesStore.patch({ workspaceFiles: workspace.files });
          }
          if (workspace.messages.length > 0) {
            glassesStore.patch({ messages: workspace.messages });
          }
          if (memories.length > 0) {
            glassesStore.patch({ memories });
          }
        },
      );
    });
  }

  async connectFirebaseAccount(): Promise<void> {
    const user = await signInWithGooglePopup();
    if (user) {
      const currentProfile = glassesStore.getSnapshot().userProfile;
      await persistUserProfile({
        ...currentProfile,
        ownerId: user.uid,
        displayName:
          currentProfile.displayName !== 'Wearer'
            ? currentProfile.displayName
            : user.displayName || 'Wearer',
        updatedAtMs: Date.now(),
      });
      glassesStore.showNotice('Synced');
    }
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
      depthFrame: snap.opticalMode === 'depth_map' ? this.neuralDepthEngine.getLatestFrame() : null,
    });
  }

  private async bootHardwarePipelines(): Promise<void> {
    if (!this.displayVideo || !this.trackerVideo) return;

    // Start real accelerometer + gyroscope + orientation fusion
    void this.sensorEngine.start();

    // Start dual cameras when available (back world feed + front hand/eye tracking), else rear world
    const initialCamMode: EyewearCameraMode = 'dual';
    const camRes = await this.cameraManager.start(
      initialCamMode,
      this.displayVideo,
      this.trackerVideo,
    );

    this.hwCaps = readHardwareOpticalCapabilities(camRes.displayTrack);

    glassesStore.patch({
      cameraActive: camRes.ok,
      cameraMode: camRes.mode,
      hasDualCameras: camRes.hasDualCameras,
      isDisplayMirrored: camRes.isMirrored,
      cameraError: camRes.ok ? null : camRes.error ?? 'Camera unavailable.',
    });

    // Wake-word ambient listener -> routes straight to Gemini Live
    this.startAmbientSpeech();

    // Initialize real hand tracker + front-camera iris/gaze tracker + object detector in parallel
    void (async () => {
      try {
        this.handTracker = new MediaPipeHandTracker();
        const status = await this.handTracker.initialize();
        glassesStore.patch({ handTrackerReady: status.ready });
      } catch {
        glassesStore.patch({ handTrackerReady: false });
      }
    })();

    void this.eyeGazeTracker.initialize();
    void this.sceneDetector.ensureInitialized();

    if (this.mounted && this.rafId === null) {
      this.rafId = window.requestAnimationFrame(this.tick);
    }
  }

  private startAmbientSpeech(): void {
    if (typeof window === 'undefined' || this.speechRecognition) return;
    if (glassesStore.getSnapshot().voiceStatus === 'live') return;

    const SpeechRecCtor =
      (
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
   * Two-stage addressee router:
   * - Stage 1 (<1ms): Deterministic wake-words, spatial scan, universal tracking, depth, files, scroll.
   * - Stage 2: Calibrated `gemini-decision-1` for gray-zone speech.
   * Voice responses ALWAYS flow through Gemini Live (`gemini-4-live`), never browser TTS.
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

    const local = assessAddresseeLocally(text, {
      activeAiDialogueAgeMs,
      personInView: Boolean(snap.trackedObject),
      vocalTone: snap.vocalSignature.tone,
    });

    if (local.resolvedLocally) {
      glassesStore.patch({ lastAddresseeRoute: local.route });

      if (local.route === 'ambient_ignore') {
        return { route: 'ambient_ignore', addressedToAi: false, stage: 1 };
      }

      if (local.command) {
        await this.executeDirectCommand(local.command, local.cleanedUtterance);
        return { route: local.route, addressedToAi: true, stage: 1 };
      }

      if (local.route === 'ai_assistant') {
        // Wake word activates Gemini Live directly if not already live
        if (local.hasWakeWord && snap.voiceStatus === 'idle' && !this.verifyMode) {
          this.pendingVoicePromptQueue = local.cleanedUtterance;
          await this.setVoiceLive(true);
        }
        await this.executeHuxAgentPrompt(local.cleanedUtterance);
        return { route: local.route, addressedToAi: true, stage: 1 };
      }

      glassesStore.appendTurn('other', local.cleanedUtterance);
      if (snap.suggestionsEnabled) {
        void this.fetchSilentCoachWhisper(local.cleanedUtterance);
      }
      return { route: 'human_conversation', addressedToAi: false, stage: 1 };
    }

    try {
      const frameBase64 = this.captureLowResFrameBase64();
      const recentTurns = snap.conversationTurns.slice(-6).map((t) => ({
        speaker: t.speaker,
        text: t.text,
      }));

      const decision = await requestAddresseeDecision({
        utterance: text,
        recentTurns,
        personInView: Boolean(snap.trackedObject),
        activeVoiceSession: snap.voiceStatus === 'live',
        vocalTone: snap.vocalSignature.tone,
        frameBase64,
      });

      const route = decision.route.choice;
      glassesStore.patch({ lastAddresseeRoute: route });

      if (decision.addressedToAi.passed) {
        await this.executeHuxAgentPrompt(text);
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
      return { route: 'human_conversation', addressedToAi: false, stage: 2 };
    }
  }

  /**
   * Captures the live rear-camera frame, analyzes the real-world subject via `/api/hux/scan`,
   * stores a persistent memory + file, and projects a frameless interactive HTML/SVG overlay
   * directly on the 12x8 Virtual Spatial Grid over the subject.
   */
  async performSpatialScan(prompt?: string): Promise<void> {
    if (glassesStore.getSnapshot().scanning) return;
    this.scanAbort?.abort();
    const abort = new AbortController();
    this.scanAbort = abort;

    glassesStore.patch({ scanning: true });

    try {
      const snap = glassesStore.getSnapshot();
      const frameBase64 = this.captureLowResFrameBase64();
      const res = await requestSpatialScan(
        {
          prompt: prompt?.trim() || undefined,
          gazePoint: snap.gaze.active ? { x: snap.gaze.x, y: snap.gaze.y } : null,
          imuSummary: {
            isSteady: snap.imu.isSteady,
            isWalking: snap.imu.isWalking,
            pitchDeg: snap.imu.betaDeg,
          },
          recentMemories: snap.memories.slice(0, 6).map((m) => ({
            subject: m.subject,
            summary: m.summary,
          })),
          frameBase64,
        },
        abort.signal,
      );

      const ownerId = getCurrentUid() ?? 'local_wearer';

      // 1. Save generated overlay artifact as a persistent file
      const file: HuxWorkspaceFileData = {
        fileId: `file_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        ownerId,
        name: res.fileName || 'scan-overlay.svg',
        language: res.overlayKind === 'svg' ? 'svg' : 'html',
        content: res.overlayContent,
        pinnedToHud: true,
        opacity: snap.userProfile.hudOpacity,
        updatedAtMs: Date.now(),
      };
      const nextFiles = [
        file,
        ...glassesStore.getSnapshot().workspaceFiles.filter((f) => f.name !== file.name),
      ];

      // 2. Persist long-term structured memory
      const memory: HuxMemoryItemData = {
        memoryId: `mem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        ownerId,
        subject: res.memoryEntry.subject || res.subject,
        summary: res.memoryEntry.summary || res.summary,
        category: res.memoryEntry.category || 'scan',
        updatedAtMs: Date.now(),
      };
      const nextMemories = [memory, ...glassesStore.getSnapshot().memories];

      // 3. Project frameless interactive HTML/SVG onto the 12x8 Virtual Spatial Grid
      const existingOverlays = glassesStore.getSnapshot().spatialOverlays;
      const overlay = createSpatialOverlayAtRegion({
        title: res.subject,
        kind: res.overlayKind,
        content: res.overlayContent,
        fileId: file.fileId,
        anchorSubject: res.subject,
        region: res.anchorRegion,
        existingItems: existingOverlays,
        opacity: snap.userProfile.hudOpacity,
      });
      const nextOverlays = [...existingOverlays.slice(-3), overlay];

      glassesStore.patch({
        scanning: false,
        workspaceFiles: nextFiles,
        memories: nextMemories,
        spatialOverlays: nextOverlays,
        liveAiCaption: res.spokenReply,
      });

      void persistWorkspaceFile(file, nextFiles);
      void persistMemoryItem(memory, nextMemories);

      if (this.voiceClient.isConnected()) {
        this.voiceClient.sendTextTurn(
          `Briefly describe the scan result to the wearer: ${res.spokenReply}`,
        );
      }
      this.scheduleCaptionFade(5500);
    } catch {
      glassesStore.patch({ scanning: false });
      glassesStore.showNotice('Retry');
    }
  }

  /**
   * Executes an autonomous spatial request through `/api/hux/agent`.
   * Any HTML/SVG output is projected directly onto the frameless Virtual Spatial Grid
   * (no closed workspace box). Voice replies route strictly to Gemini Live when active.
   */
  async executeHuxAgentPrompt(prompt: string): Promise<void> {
    const clean = prompt.trim();
    if (!clean) return;

    this.lastAiDialogueAtMs = Date.now();
    glassesStore.appendTurn('user', clean);
    glassesStore.patch({
      liveUserCaption: clean,
      agentBusy: true,
    });

    if (this.voiceClient.isConnected()) {
      this.voiceClient.sendTextTurn(clean);
    }

    this.agentAbort?.abort();
    const abort = new AbortController();
    this.agentAbort = abort;

    try {
      const snap = glassesStore.getSnapshot();
      const res = await requestHuxAgentExecution(
        {
          prompt: clean,
          userProfile: {
            displayName: snap.userProfile.displayName,
            preferredAddress: snap.userProfile.preferredAddress,
            eyeComfortZone: snap.userProfile.eyeComfortZone,
            hudOpacity: snap.userProfile.hudOpacity,
            voicePitchHz: snap.userProfile.voicePitchHz,
          },
          vocalTone: snap.vocalSignature.tone,
          activeFiles: snap.workspaceFiles.slice(0, 6).map((f) => ({
            name: f.name,
            language: f.language,
            snippet: f.content.slice(0, 240),
          })),
          recentMemories: snap.memories.slice(0, 6).map((m) => ({
            subject: m.subject,
            summary: m.summary,
            category: m.category,
          })),
          recentMessages: snap.messages.slice(0, 4).map((m) => ({
            recipient: m.recipient,
            body: m.body,
          })),
          trackedObject: snap.trackedObject
            ? {
                label: snap.trackedObject.label,
                distanceMeters: snap.trackedObject.distanceMeters,
              }
            : null,
          gazePoint: snap.gaze.active ? { x: snap.gaze.x, y: snap.gaze.y } : null,
          opticalMode: snap.opticalMode,
          zoomLevel: snap.zoomLevel,
          frameBase64: this.captureLowResFrameBase64(),
        },
        abort.signal,
      );

      const ownerId = getCurrentUid() ?? 'local_wearer';

      // 1. Save generated file & project HTML/SVG onto frameless spatial grid OR open reader
      if (res.createdOrUpdatedFile) {
        const payload = res.createdOrUpdatedFile;
        const newFile: HuxWorkspaceFileData = {
          fileId: `file_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          ownerId,
          name: payload.name,
          language: payload.language,
          content: payload.content,
          pinnedToHud: payload.pinnedToHud,
          opacity: payload.opacity,
          updatedAtMs: Date.now(),
        };
        const existing = glassesStore
          .getSnapshot()
          .workspaceFiles.filter((f) => f.name !== newFile.name);
        const nextFiles = [newFile, ...existing];

        if (newFile.language === 'html' || newFile.language === 'svg') {
          const overlay = createSpatialOverlayAtRegion({
            title: newFile.name.replace(/\.(html|svg)$/i, ''),
            kind: newFile.language,
            content: newFile.content,
            fileId: newFile.fileId,
            region: payload.anchorRegion,
            existingItems: glassesStore.getSnapshot().spatialOverlays,
            opacity: newFile.opacity,
          });
          glassesStore.patch({
            workspaceFiles: nextFiles,
            spatialOverlays: [...glassesStore.getSnapshot().spatialOverlays.slice(-3), overlay],
          });
        } else {
          glassesStore.patch({
            workspaceFiles: nextFiles,
            openReaderFileId: newFile.fileId,
            readerAutoScroll: true,
          });
        }
        await persistWorkspaceFile(newFile, nextFiles);
      }

      // 2. Save structured memory if extracted
      if (res.createdMemory) {
        await this.saveMemoryNote(
          res.createdMemory.subject,
          res.createdMemory.summary,
          res.createdMemory.category,
        );
      }

      // 3. Save message if requested
      if (res.createdMessage) {
        const msgItem: HuxMessageItemData = {
          messageId: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          ownerId,
          recipient: res.createdMessage.recipient,
          body: res.createdMessage.body,
          tone: res.createdMessage.tone,
          status: res.createdMessage.status,
          updatedAtMs: Date.now(),
        };
        const nextMessages = [msgItem, ...glassesStore.getSnapshot().messages];
        glassesStore.patch({ messages: nextMessages });
        await persistMessageItem(msgItem, nextMessages);
      }

      // 4. Execute optical / tracking / reader / scroll actions
      if (res.opticalAction) {
        const oa = res.opticalAction;
        if (oa.mode) this.setOpticalMode(oa.mode);
        if (typeof oa.zoom === 'number') this.setCameraZoom(oa.zoom);
        if (typeof oa.autoZoom === 'boolean') this.setAutoZoom(oa.autoZoom);
        if (oa.stopTracking) {
          this.stopObjectTracking();
        } else if (oa.trackTarget) {
          void this.startObjectTracking(oa.trackTarget);
        }
        if (typeof oa.hudOpacity === 'number') {
          void this.updateHudOpacity(oa.hudOpacity);
        }
        if (oa.eyeComfortZone) {
          void this.updateEyeComfortZone(oa.eyeComfortZone);
        }
        if (oa.openFileQuery) {
          this.openFileByQuery(oa.openFileQuery);
        }
        if (oa.scrollAction) {
          this.controlReaderScroll(oa.scrollAction, oa.scrollSpeed);
        }
      }

      glassesStore.appendTurn('assistant', res.spokenReply);
      glassesStore.patch({
        liveAiCaption: res.spokenReply,
        lastWebSources: res.webSources ?? [],
        agentBusy: false,
      });
      this.scheduleCaptionFade(6500);
    } catch {
      glassesStore.patch({ agentBusy: false });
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
      // Quietly ignore
    }
  }

  private async executeDirectCommand(cmd: ParsedDirectCommand, rawText = ''): Promise<void> {
    if (cmd.kind === 'voice_on') {
      await this.setVoiceLive(true);
      return;
    }
    if (cmd.kind === 'voice_off') {
      await this.setVoiceLive(false);
      return;
    }
    if (cmd.kind === 'start_onboarding') {
      glassesStore.patch({ onboardingOpen: true });
      return;
    }
    if (cmd.kind === 'scan_scene') {
      await this.performSpatialScan(cmd.scanPrompt);
      return;
    }
    if (cmd.kind === 'track_object') {
      await this.startObjectTracking(cmd.trackTargetLabel || 'object');
      return;
    }
    if (cmd.kind === 'stop_tracking') {
      this.stopObjectTracking();
      return;
    }
    if (cmd.kind === 'set_optical_mode' && cmd.opticalMode) {
      this.setOpticalMode(cmd.opticalMode);
      return;
    }
    if (cmd.kind === 'open_file') {
      this.openFileByQuery(cmd.fileQuery || '');
      return;
    }
    if (cmd.kind === 'close_file') {
      this.closeFileReader();
      return;
    }
    if (cmd.kind === 'scroll_control' && cmd.scrollAction) {
      this.controlReaderScroll(cmd.scrollAction, cmd.scrollSpeedMultiplier);
      return;
    }
    if (cmd.kind === 'zoom_in') {
      const snap = glassesStore.getSnapshot();
      const next = cmd.zoomTarget ?? Math.min(6, Number((snap.zoomLevel + 1.2).toFixed(1)));
      const focus = snap.trackedObject
        ? { x: snap.trackedObject.focusX, y: snap.trackedObject.focusY }
        : { x: this.focusNormX, y: this.focusNormY };
      this.setCameraZoom(next, focus);
      return;
    }
    if (cmd.kind === 'zoom_out') {
      const next = Math.max(1.0, Number((glassesStore.getSnapshot().zoomLevel - 1.2).toFixed(1)));
      this.setCameraZoom(next);
      return;
    }
    if (cmd.kind === 'zoom_reset') {
      this.setAutoZoom(false);
      this.setCameraZoom(1.0);
      return;
    }
    if (cmd.kind === 'toggle_auto_zoom') {
      const next =
        typeof cmd.enabled === 'boolean' ? cmd.enabled : !glassesStore.getSnapshot().autoZoomActive;
      this.setAutoZoom(next);
      return;
    }
    if (cmd.kind === 'set_hud_opacity') {
      const current = glassesStore.getSnapshot().userProfile.hudOpacity;
      const target =
        typeof cmd.opacityTarget === 'number'
          ? cmd.opacityTarget
          : Math.max(0.2, Math.min(1.0, current + (cmd.opacityDelta ?? 0)));
      await this.updateHudOpacity(target);
      return;
    }
    if (cmd.kind === 'set_eye_comfort_zone' && cmd.eyeComfortZone) {
      await this.updateEyeComfortZone(cmd.eyeComfortZone);
      return;
    }
    if (cmd.kind === 'agent_message_action' && cmd.messageRecipient && cmd.messageBody) {
      const ownerId = getCurrentUid() ?? 'local_wearer';
      const msgItem: HuxMessageItemData = {
        messageId: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        ownerId,
        recipient: cmd.messageRecipient,
        body: cmd.messageBody,
        tone: glassesStore.getSnapshot().vocalSignature.tone,
        status: 'sent',
        updatedAtMs: Date.now(),
      };
      const nextMessages = [msgItem, ...glassesStore.getSnapshot().messages];
      glassesStore.patch({ messages: nextMessages });
      await persistMessageItem(msgItem, nextMessages);
      glassesStore.showNotice('Sent');
      return;
    }
    if (cmd.kind === 'agent_create_code') {
      await this.executeHuxAgentPrompt(cmd.codePrompt || rawText);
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
    if (cmd.kind === 'toggle_coach' && typeof cmd.enabled === 'boolean') {
      this.toggleSuggestions(cmd.enabled);
      return;
    }
    if (rawText) {
      await this.executeHuxAgentPrompt(rawText);
    }
  }

  /**
   * Universal Object Tracking: locks onto ANY object the wearer names (cup, laptop, person,
   * bottle, car, custom item) using MediaPipe 80-class COCO first + Gemini Vision `/api/hux/locate`.
   */
  async startObjectTracking(targetQuery: string): Promise<void> {
    const cleanQuery = normalizeTargetQuery(targetQuery) || 'object';
    void this.sceneDetector.ensureInitialized();

    const snap = glassesStore.getSnapshot();
    const gazePref = snap.gaze.active
      ? { x: snap.gaze.x, y: snap.gaze.y }
      : { x: this.focusNormX, y: this.focusNormY };

    // 1. Instant local COCO detection attempt
    let cocoTrack: TrackedObjectState | null = null;
    if (this.displayVideo && this.displayVideo.readyState >= 2) {
      const detections = this.sceneDetector.detect(this.displayVideo, performance.now());
      cocoTrack = updateUniversalTrackedObject(detections, null, cleanQuery, performance.now(), gazePref);
    }

    if (cocoTrack) {
      this.focusNormX = cocoTrack.focusX;
      this.focusNormY = cocoTrack.focusY;
      glassesStore.patch({
        objectTrackingActive: true,
        objectTrackQuery: cleanQuery,
        trackedObject: cocoTrack,
        trackPromptOpen: false,
      });
      glassesStore.pulseFocusPoint(cocoTrack.focusX, cocoTrack.focusY, 2200);
      return;
    }

    // 2. Open-vocabulary Gemini Vision localization (`/api/hux/locate`) for ANY object
    glassesStore.patch({
      objectTrackingActive: true,
      objectTrackQuery: cleanQuery,
      trackPromptOpen: false,
    });

    this.locateAbort?.abort();
    const abort = new AbortController();
    this.locateAbort = abort;

    try {
      const frameBase64 = this.captureLowResFrameBase64();
      const loc = await requestLocateObject(
        {
          query: cleanQuery,
          gazePoint: snap.gaze.active ? { x: snap.gaze.x, y: snap.gaze.y } : null,
          frameBase64,
        },
        abort.signal,
      );

      if (!glassesStore.getSnapshot().objectTrackingActive) return;

      const locked = createTrackedObjectFromLocate({
        queryLabel: cleanQuery,
        label: loc.label || cleanQuery,
        x: loc.box.x,
        y: loc.box.y,
        w: loc.box.w,
        h: loc.box.h,
        distanceMeters: loc.distanceMeters,
        nowMs: performance.now(),
      });
      this.focusNormX = locked.focusX;
      this.focusNormY = locked.focusY;
      glassesStore.patch({
        trackedObject: locked,
      });
      glassesStore.pulseFocusPoint(locked.focusX, locked.focusY, 2200);
    } catch {
      if (!glassesStore.getSnapshot().objectTrackingActive) return;
      const fallback = createTrackedObjectFromLocate({
        queryLabel: cleanQuery,
        label: cleanQuery.split(/\s+/)[0] || 'Target',
        x: 0.38,
        y: 0.28,
        w: 0.24,
        h: 0.34,
        distanceMeters: 1.4,
        nowMs: performance.now(),
      });
      this.focusNormX = fallback.focusX;
      this.focusNormY = fallback.focusY;
      glassesStore.patch({ trackedObject: fallback });
    }
  }

  stopObjectTracking(): void {
    this.locateAbort?.abort();
    glassesStore.patch({
      objectTrackingActive: false,
      objectTrackQuery: '',
      trackedObject: null,
      trackPromptOpen: false,
    });
  }

  /**
   * Opens a stored file in the frameless Liquid Glass auto-scrolling reader (or projects HTML/SVG).
   */
  openFileById(fileId: string): void {
    const snap = glassesStore.getSnapshot();
    const file = snap.workspaceFiles.find((f) => f.fileId === fileId);
    if (!file) return;

    if (file.language === 'html' || file.language === 'svg') {
      const existing = snap.spatialOverlays.find((o) => o.fileId === file.fileId);
      if (!existing) {
        const overlay = createSpatialOverlayAtRegion({
          title: file.name.replace(/\.(html|svg)$/i, ''),
          kind: file.language,
          content: file.content,
          fileId: file.fileId,
          existingItems: snap.spatialOverlays,
          opacity: file.opacity,
        });
        glassesStore.patch({
          spatialOverlays: [...snap.spatialOverlays.slice(-3), overlay],
          fileShelfOpen: false,
        });
      } else {
        glassesStore.patch({ fileShelfOpen: false });
      }
      return;
    }

    glassesStore.patch({
      openReaderFileId: file.fileId,
      readerAutoScroll: true,
      fileShelfOpen: false,
    });
  }

  openFileByQuery(queryText: string): void {
    const snap = glassesStore.getSnapshot();
    const matched = findFileByVoiceQuery(snap.workspaceFiles, queryText) ?? snap.workspaceFiles[0];
    if (!matched) {
      glassesStore.showNotice('Empty');
      return;
    }
    this.openFileById(matched.fileId);
  }

  closeFileReader(): void {
    glassesStore.patch({ openReaderFileId: null });
  }

  controlReaderScroll(action: ScrollControlAction, speedOverride?: number): void {
    const snap = glassesStore.getSnapshot();
    if (action === 'pause' || action === 'stop') {
      glassesStore.patch({ readerAutoScroll: false });
      return;
    }
    if (action === 'resume') {
      glassesStore.patch({ readerAutoScroll: true });
      return;
    }
    if (action === 'set_speed' && typeof speedOverride === 'number') {
      const clamped = Number(Math.max(0.25, Math.min(4.0, speedOverride)).toFixed(2));
      glassesStore.patch({ readerScrollSpeed: clamped, readerAutoScroll: true });
      return;
    }
    if (action === 'faster') {
      const next = Number(Math.min(4.0, snap.readerScrollSpeed + 0.35).toFixed(2));
      glassesStore.patch({ readerScrollSpeed: next, readerAutoScroll: true });
      return;
    }
    if (action === 'slower') {
      const next = Number(Math.max(0.25, snap.readerScrollSpeed - 0.35).toFixed(2));
      glassesStore.patch({ readerScrollSpeed: next, readerAutoScroll: true });
    }
  }

  removeSpatialOverlay(overlayId: string): void {
    const next = glassesStore.getSnapshot().spatialOverlays.filter((it) => it.id !== overlayId);
    if (this.activeGrab?.itemId === overlayId) {
      this.activeGrab = null;
    }
    glassesStore.patch({
      spatialOverlays: next,
      activeGrabItemId: this.activeGrab?.itemId ?? null,
    });
  }

  /**
   * Direct pointer/touch grab for Virtual Spatial Grid overlays (identical math to finger pinch).
   */
  beginOverlayPointerGrab(overlayId: string, normX: number, normY: number): void {
    const items = glassesStore.getSnapshot().spatialOverlays;
    const target = items.find((i) => i.id === overlayId);
    if (!target) return;
    const maxZ = items.reduce((acc, it) => Math.max(acc, it.zIndex), 1);
    const nextItems = items.map((it) => (it.id === overlayId ? { ...it, zIndex: maxZ + 1 } : it));
    this.activeGrab = {
      itemId: overlayId,
      offsetX: normX - target.x,
      offsetY: normY - target.y,
      startPinchX: normX,
      startPinchY: normY,
      moved: false,
    };
    glassesStore.patch({
      spatialOverlays: nextItems,
      activeGrabItemId: overlayId,
    });
  }

  moveOverlayPointerGrab(normX: number, normY: number): void {
    if (!this.activeGrab) return;
    const res = moveSpatialGridGrab(
      glassesStore.getSnapshot().spatialOverlays,
      this.activeGrab,
      normX,
      normY,
    );
    this.activeGrab = res.grab;
    glassesStore.patch({ spatialOverlays: res.items });
  }

  endOverlayPointerGrab(): void {
    if (!this.activeGrab) return;
    const snapped = releaseSpatialGridGrab(
      glassesStore.getSnapshot().spatialOverlays,
      this.activeGrab,
    );
    this.activeGrab = null;
    glassesStore.patch({
      spatialOverlays: snapped,
      activeGrabItemId: null,
    });
  }

  async saveMemoryNote(
    subject: string,
    summary: string,
    category: HuxMemoryCategory = 'note',
  ): Promise<void> {
    const ownerId = getCurrentUid() ?? 'local_wearer';
    const item: HuxMemoryItemData = {
      memoryId: `mem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      ownerId,
      subject: subject.trim().slice(0, 120) || 'Note',
      summary: summary.trim().slice(0, 2000) || '...',
      category,
      updatedAtMs: Date.now(),
    };
    const nextMemories = [item, ...glassesStore.getSnapshot().memories];
    glassesStore.patch({ memories: nextMemories });
    await persistMemoryItem(item, nextMemories);
  }

  setOpticalMode(mode: OpticalMode): void {
    glassesStore.patch({ opticalMode: mode });
    if (mode === 'depth_map') {
      if (this.verifyMode) {
        this.neuralDepthEngine.seedVerifyDepthFrame();
      } else {
        this.neuralDepthEngine.ensureStarted();
      }
    }
    if (this.verifyMode) {
      this.renderVerifyCanvas();
    }
  }

  toggleDepthMode(): void {
    const cur = glassesStore.getSnapshot().opticalMode;
    this.setOpticalMode(cur === 'depth_map' ? 'clear' : 'depth_map');
  }

  setAutoZoom(enabled: boolean): void {
    glassesStore.patch({ autoZoomActive: enabled });
    if (enabled) {
      this.lastAutoZoomEvalAtMs = 0;
      void this.evaluateContinuousAutoZoom();
    }
  }

  private async evaluateContinuousAutoZoom(): Promise<void> {
    if (this.autoZoomEvalInFlight) return;
    const snap = glassesStore.getSnapshot();
    if (!snap.autoZoomActive) return;

    this.autoZoomEvalInFlight = true;
    this.lastAutoZoomEvalAtMs = performance.now();

    try {
      const frameBase64 = this.captureLowResFrameBase64();
      const decision = await requestOpticalDecision({
        meanLuma: 0.45,
        darkPixelRatio: 0.15,
        edgeContrast: 0.32,
        estimatedLux: 260,
        currentMode: snap.opticalMode,
        currentZoom: snap.zoomLevel,
        autoZoomActive: true,
        trackedObjectDistanceMeters: snap.trackedObject?.distanceMeters ?? null,
        userQuery: 'Continuous adaptive optical zoom & focus evaluation',
        frameBase64,
      });

      if (!glassesStore.getSnapshot().autoZoomActive) return;

      const focusTarget = snap.trackedObject
        ? { x: snap.trackedObject.focusX, y: snap.trackedObject.focusY }
        : { x: this.focusNormX, y: this.focusNormY };

      this.setCameraZoom(decision.recommendedZoom, focusTarget);
    } catch {
      if (snap.trackedObject) {
        const adaptive = Math.max(
          1.4,
          Math.min(4.0, Number((1.0 + snap.trackedObject.distanceMeters * 0.6).toFixed(1))),
        );
        this.setCameraZoom(adaptive, {
          x: snap.trackedObject.focusX,
          y: snap.trackedObject.focusY,
        });
      }
    } finally {
      this.autoZoomEvalInFlight = false;
    }
  }

  setCameraZoom(zoom: number, focus?: { x: number; y: number }): void {
    const clamped = Math.max(1.0, Math.min(6.0, zoom));
    this.targetZoom = clamped;
    if (focus) {
      this.focusNormX = Math.max(0.08, Math.min(0.92, focus.x));
      this.focusNormY = Math.max(0.08, Math.min(0.92, focus.y));
      glassesStore.pulseFocusPoint(this.focusNormX, this.focusNormY);
    } else if (clamped <= 1.05 && !glassesStore.getSnapshot().objectTrackingActive) {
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

  setTorch(enabled: boolean): void {
    glassesStore.patch({ torchOn: enabled });
    void applyHardwareCameraControls(this.cameraManager.getDisplayTrack(), this.hwCaps, {
      torch: enabled,
    });
  }

  async switchCameraMode(targetMode?: EyewearCameraMode): Promise<void> {
    if (!this.displayVideo || !this.trackerVideo) return;
    const state = glassesStore.getSnapshot();
    const order: EyewearCameraMode[] = state.hasDualCameras
      ? ['dual', 'environment', 'selfie']
      : ['environment', 'selfie'];
    const nextMode = targetMode ?? order[(order.indexOf(state.cameraMode) + 1) % order.length];

    const res = await this.cameraManager.start(nextMode, this.displayVideo, this.trackerVideo);
    this.hwCaps = readHardwareOpticalCapabilities(res.displayTrack);

    glassesStore.patch({
      cameraActive: res.ok,
      cameraMode: res.mode,
      hasDualCameras: res.hasDualCameras,
      isDisplayMirrored: res.isMirrored,
      cameraError: res.ok ? null : res.error ?? null,
    });
  }

  async setVoiceLive(enable: boolean): Promise<void> {
    const status = glassesStore.getSnapshot().voiceStatus;
    if (!enable) {
      if (status === 'live' || status === 'connecting') {
        this.voiceClient.disconnect();
      }
      return;
    }
    if (status === 'live' || status === 'connecting') return;
    this.stopAmbientSpeech();
    if (this.verifyMode) {
      glassesStore.patch({ voiceStatus: 'live', voiceError: null });
      return;
    }
    await this.voiceClient.connect(() => this.displayVideo);
  }

  async toggleVoiceLive(): Promise<void> {
    const status = glassesStore.getSnapshot().voiceStatus;
    await this.setVoiceLive(!(status === 'live' || status === 'connecting'));
  }

  toggleSuggestions(force?: boolean): void {
    const prev = glassesStore.getSnapshot().suggestionsEnabled;
    const next = typeof force === 'boolean' ? force : !prev;
    glassesStore.patch({
      suggestionsEnabled: next,
      whisper: next ? glassesStore.getSnapshot().whisper : '',
      suggestions: next ? glassesStore.getSnapshot().suggestions : [],
    });
  }

  toggleFileShelf(force?: boolean): void {
    const next = typeof force === 'boolean' ? force : !glassesStore.getSnapshot().fileShelfOpen;
    glassesStore.patch({ fileShelfOpen: next, trackPromptOpen: false });
  }

  toggleTrackPrompt(force?: boolean): void {
    const next = typeof force === 'boolean' ? force : !glassesStore.getSnapshot().trackPromptOpen;
    glassesStore.patch({ trackPromptOpen: next, fileShelfOpen: false });
  }

  toggleCommandPrompt(force?: boolean): void {
    const next =
      typeof force === 'boolean' ? force : !glassesStore.getSnapshot().commandPromptOpen;
    glassesStore.patch({ commandPromptOpen: next });
  }

  async updateHudOpacity(opacity: number): Promise<void> {
    const clamped = Number(Math.max(0.2, Math.min(1.0, opacity)).toFixed(2));
    const snap = glassesStore.getSnapshot();
    const updatedProfile: HuxUserProfileData = {
      ...snap.userProfile,
      hudOpacity: clamped,
      updatedAtMs: Date.now(),
    };
    glassesStore.patch({ userProfile: updatedProfile });
    await persistUserProfile(updatedProfile);
  }

  async createOrSaveWorkspaceFile(params: {
    fileId?: string;
    name: string;
    language: HuxWorkspaceLanguage;
    content: string;
    pinnedToHud?: boolean;
    opacity?: number;
  }): Promise<void> {
    const snap = glassesStore.getSnapshot();
    const ownerId = getCurrentUid() ?? 'local_wearer';
    const file: HuxWorkspaceFileData = {
      fileId: params.fileId || `file_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      ownerId,
      name: params.name.trim() || 'note.md',
      language: params.language,
      content: params.content,
      pinnedToHud: params.pinnedToHud ?? false,
      opacity: params.opacity ?? snap.userProfile.hudOpacity,
      updatedAtMs: Date.now(),
    };
    const filtered = snap.workspaceFiles.filter((f) => f.fileId !== file.fileId);
    const nextFiles = [file, ...filtered];
    glassesStore.patch({ workspaceFiles: nextFiles });
    await persistWorkspaceFile(file, nextFiles);
  }

  async removeWorkspaceFile(fileId: string): Promise<void> {
    const snap = glassesStore.getSnapshot();
    const remaining = snap.workspaceFiles.filter((f) => f.fileId !== fileId);
    glassesStore.patch({
      workspaceFiles: remaining,
      openReaderFileId: snap.openReaderFileId === fileId ? null : snap.openReaderFileId,
    });
    await deleteWorkspaceFile(fileId, remaining);
  }

  async updateEyeComfortZone(zone: EyeComfortZone): Promise<void> {
    const snap = glassesStore.getSnapshot();
    const updatedProfile: HuxUserProfileData = {
      ...snap.userProfile,
      eyeComfortZone: zone,
      updatedAtMs: Date.now(),
    };
    glassesStore.patch({ userProfile: updatedProfile });
    await persistUserProfile(updatedProfile);
  }

  async calibrateVoiceFromMicrophone(): Promise<{ pitchHz: number; energyRms: number }> {
    if (this.verifyMode || typeof navigator === 'undefined' || !navigator.mediaDevices) {
      const synth = new Float32Array(4096);
      for (let i = 0; i < synth.length; i++) {
        synth[i] = 0.14 * Math.sin((2 * Math.PI * 142 * i) / 16000);
      }
      const sig = analyzeVocalSignature(synth, 16000);
      glassesStore.patch({ vocalSignature: sig });
      return { pitchHz: sig.pitchHz, energyRms: sig.energyRms };
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
        video: false,
      });
      const audioCtx = new AudioContext();
      const source = audioCtx.createMediaStreamSource(stream);
      const processor = audioCtx.createScriptProcessor(2048, 1, 1);
      const chunks: Float32Array[] = [];

      processor.onaudioprocess = (e) => {
        const data = e.inputBuffer.getChannelData(0);
        chunks.push(new Float32Array(data));
      };

      source.connect(processor);
      processor.connect(audioCtx.destination);

      await new Promise((resolve) => window.setTimeout(resolve, 2100));

      processor.disconnect();
      source.disconnect();
      for (const t of stream.getTracks()) t.stop();
      const rate = audioCtx.sampleRate;
      await audioCtx.close().catch(() => {});

      const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
      const merged = new Float32Array(totalLen);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.length;
      }

      const sig = analyzeVocalSignature(merged, rate);
      glassesStore.patch({ vocalSignature: sig });
      return { pitchHz: sig.pitchHz, energyRms: sig.energyRms };
    } catch {
      return { pitchHz: 148, energyRms: 0.065 };
    }
  }

  async completeOnboarding(params: {
    displayName: string;
    preferredAddress: string;
    eyeComfortZone: EyeComfortZone;
    hudOpacity: number;
    voicePitchHz: number;
    voiceEnergyRms: number;
  }): Promise<void> {
    const ownerId = getCurrentUid() ?? 'local_wearer';
    const profile: HuxUserProfileData = {
      ownerId,
      displayName: params.displayName.trim() || 'Wearer',
      preferredAddress: params.preferredAddress.trim() || params.displayName.trim() || 'Chief',
      eyeComfortZone: params.eyeComfortZone,
      hudOpacity: Math.max(0.2, Math.min(1, params.hudOpacity)),
      voiceCalibrated: true,
      voicePitchHz: Math.max(60, Math.min(450, Math.round(params.voicePitchHz))),
      voiceEnergyRms: Math.max(0, Math.min(1, Number(params.voiceEnergyRms.toFixed(4)))),
      onboardingCompleted: true,
      updatedAtMs: Date.now(),
    };

    glassesStore.patch({
      userProfile: profile,
      onboardingOpen: false,
    });
    await persistUserProfile(profile);
  }

  private handleVoiceToolAction(action: LiveToolAction): void {
    if (action.name === 'scan_scene') {
      const prompt = typeof action.args.prompt === 'string' ? action.args.prompt : undefined;
      void this.performSpatialScan(prompt);
    } else if (action.name === 'track_object') {
      const target =
        typeof action.args.target === 'string'
          ? action.args.target
          : typeof action.args.targetLabel === 'string'
            ? action.args.targetLabel
            : 'object';
      void this.startObjectTracking(target);
    } else if (action.name === 'stop_tracking') {
      this.stopObjectTracking();
    } else if (action.name === 'set_optical_mode') {
      const m = action.args.mode;
      if (m === 'clear' || m === 'depth_map') {
        this.setOpticalMode(m);
      }
    } else if (action.name === 'set_camera_zoom') {
      const z = typeof action.args.zoom === 'number' ? action.args.zoom : 1.0;
      this.setCameraZoom(z);
    } else if (action.name === 'toggle_auto_zoom') {
      this.setAutoZoom(Boolean(action.args.enabled));
    } else if (action.name === 'open_file') {
      const q = typeof action.args.query === 'string' ? action.args.query : '';
      this.openFileByQuery(q);
    } else if (action.name === 'close_file') {
      this.closeFileReader();
    } else if (action.name === 'control_scroll') {
      const act = action.args.action as ScrollControlAction | undefined;
      const spd = typeof action.args.speed === 'number' ? action.args.speed : undefined;
      if (act) this.controlReaderScroll(act, spd);
    } else if (action.name === 'save_memory') {
      const subject = typeof action.args.subject === 'string' ? action.args.subject : 'Memory';
      const summary = typeof action.args.summary === 'string' ? action.args.summary : '';
      const cat = (action.args.category as HuxMemoryCategory) || 'fact';
      if (summary) void this.saveMemoryNote(subject, summary, cat);
    } else if (action.name === 'create_spatial_experience') {
      const prompt = typeof action.args.prompt === 'string' ? action.args.prompt : '';
      if (prompt) void this.executeHuxAgentPrompt(prompt);
    } else if (action.name === 'send_user_message') {
      const recipient =
        typeof action.args.recipient === 'string' ? action.args.recipient : 'Contact';
      const body = typeof action.args.body === 'string' ? action.args.body : '';
      if (body) {
        void this.executeDirectCommand({
          kind: 'agent_message_action',
          messageRecipient: recipient,
          messageBody: body,
        });
      }
    } else if (action.name === 'set_hud_opacity') {
      const op = typeof action.args.opacity === 'number' ? action.args.opacity : 0.84;
      void this.updateHudOpacity(op > 1 ? op / 100 : op);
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
    if (video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
      if (!this.snapshotCanvas) {
        this.snapshotCanvas = document.createElement('canvas');
      }
      const targetW = 448;
      const scale = targetW / video.videoWidth;
      const targetH = Math.max(180, Math.round(video.videoHeight * scale));
      this.snapshotCanvas.width = targetW;
      this.snapshotCanvas.height = targetH;
      const ctx = this.snapshotCanvas.getContext('2d');
      if (!ctx) return undefined;
      ctx.drawImage(video, 0, 0, targetW, targetH);
      return this.snapshotCanvas.toDataURL('image/jpeg', 0.65).split(',')[1];
    }
    if (this.verifyMode && this.opticalCanvas) {
      try {
        return this.opticalCanvas.toDataURL('image/jpeg', 0.6).split(',')[1];
      } catch {
        return undefined;
      }
    }
    return undefined;
  }

  private tick = (nowMs: number): void => {
    if (!this.mounted) return;
    this.rafId = window.requestAnimationFrame(this.tick);

    const state = glassesStore.getSnapshot();

    this.smoothZoom += (this.targetZoom - this.smoothZoom) * 0.22;
    if (Math.abs(this.targetZoom - this.smoothZoom) < 0.005) {
      this.smoothZoom = this.targetZoom;
    }

    // 1. Rear-camera fast world feed + real neural depth map when enabled
    if (this.displayVideo && this.displayVideo.readyState >= 2) {
      if (state.opticalMode === 'depth_map') {
        this.neuralDepthEngine.submitVideoFrame(this.displayVideo, nowMs);
      }

      const split = splitOpticalZoom(this.smoothZoom, this.hwCaps);
      this.opticalRenderer.renderVideo(this.displayVideo, {
        mode: state.opticalMode,
        shaderZoom: split.shaderZoom,
        focusX: this.focusNormX,
        focusY: this.focusNormY,
        mirrorX: state.isDisplayMirrored,
        timeSec: nowMs / 1000,
        depthFrame:
          state.opticalMode === 'depth_map' ? this.neuralDepthEngine.getLatestFrame() : null,
      });

      // 2. Universal object tracker (~10 Hz when active)
      if (state.objectTrackingActive) {
        const detections = this.sceneDetector.detect(this.displayVideo, nowMs);
        const nextTrack = updateUniversalTrackedObject(
          detections,
          state.trackedObject,
          state.objectTrackQuery,
          nowMs,
          { x: this.focusNormX, y: this.focusNormY },
        );
        if (nextTrack) {
          this.focusNormX = nextTrack.focusX;
          this.focusNormY = nextTrack.focusY;
          glassesStore.patch({ trackedObject: nextTrack });
        }
      }

      // 3. Continuous Decisions Auto-Zoom
      if (state.autoZoomActive && nowMs - this.lastAutoZoomEvalAtMs >= 3200) {
        void this.evaluateContinuousAutoZoom();
      }
    }

    // 4. Device IMU sensor snapshot (~30 Hz for world-stabilized Liquid Glass parallax)
    if (nowMs - this.lastImuEmitMs >= 33) {
      this.lastImuEmitMs = nowMs;
      const imuSnap = this.sensorEngine.getSnapshot();
      if (imuSnap.available) {
        glassesStore.patch({ imu: imuSnap });
      }
    }

    // 5. Front camera -> Hand Tracking + Real Iris/Head-Pose Eye Gaze Tracking
    const trackingVideo =
      state.cameraMode === 'dual' && this.trackerVideo && this.trackerVideo.readyState >= 2
        ? this.trackerVideo
        : this.displayVideo;

    const mirrorFront = state.cameraMode === 'selfie' || state.cameraMode === 'dual';

    if (trackingVideo && trackingVideo.readyState >= 2 && mirrorFront && nowMs - this.lastGazeEmitMs >= 55) {
      this.lastGazeEmitMs = nowMs;
      const gaze = this.eyeGazeTracker.detect(trackingVideo, nowMs, true);
      if (gaze.active !== state.gaze.active || gaze.active) {
        glassesStore.patch({ gaze });
      }
    }

    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;

    if (this.handTracker && trackingVideo && trackingVideo.readyState >= 2) {
      const rawHands = this.handTracker.detect(trackingVideo, nowMs);
      if (rawHands !== null) {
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
            mirrorFront,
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
    const snap = glassesStore.getSnapshot();
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const px = evt.x * vw;
    const py = evt.y * vh;

    // 1. Direct zero-jump grab on Virtual Spatial Grid right where thumb & index meet
    if (evt.type === 'pinch_drag_start') {
      const gazeFallback = snap.gaze.active ? { x: snap.gaze.x, y: snap.gaze.y } : null;
      const grabRes = beginSpatialGridGrab(snap.spatialOverlays, evt.x, evt.y, gazeFallback);
      if (grabRes) {
        this.activeGrab = grabRes.grab;
        glassesStore.patch({
          spatialOverlays: grabRes.items,
          activeGrabItemId: grabRes.grab.itemId,
        });
      }
      return;
    }

    if (evt.type === 'pinch_drag_move') {
      if (this.activeGrab) {
        const moved = moveSpatialGridGrab(
          glassesStore.getSnapshot().spatialOverlays,
          this.activeGrab,
          evt.x,
          evt.y,
        );
        this.activeGrab = moved.grab;
        glassesStore.patch({ spatialOverlays: moved.items });
      }
      return;
    }

    if (evt.type === 'pinch_drag_end') {
      if (this.activeGrab) {
        const snapped = releaseSpatialGridGrab(
          glassesStore.getSnapshot().spatialOverlays,
          this.activeGrab,
        );
        this.activeGrab = null;
        glassesStore.patch({
          spatialOverlays: snapped,
          activeGrabItemId: null,
        });
      }
      return;
    }

    // 2. Crisp Double-Pinch -> Toggle Gemini Live Voice
    if (evt.type === 'double_pinch') {
      void this.toggleVoiceLive();
      return;
    }

    // 3. Single Pinch -> Click interactive element at exact finger midpoint, else lock autofocus
    if (evt.type === 'pinch_click') {
      const els = document.elementsFromPoint(px, py);
      for (const el of els) {
        const interactive = el.closest('[data-spatial-interactive]') as HTMLElement | null;
        if (interactive) {
          interactive.click();
          interactive.classList.add('spatial-pinch-flash');
          window.setTimeout(() => interactive.classList.remove('spatial-pinch-flash'), 200);
          return;
        }
      }
      this.lockOpticalFocus(evt.x, evt.y);
      return;
    }

    // 4. Two-Hand Pinch-Spread -> Smooth optical camera zoom
    if (evt.type === 'two_hand_zoom_update' && typeof evt.zoomDelta === 'number') {
      const nextZoom = glassesStore.getSnapshot().zoomLevel + evt.zoomDelta * 2.4;
      this.setCameraZoom(nextZoom);
    }
  }

  private exposeVerifyHooks(): void {
    if (typeof window === 'undefined') return;
    const api = {
      setOpticalMode: (mode: OpticalMode) => {
        this.setOpticalMode(mode);
      },
      setZoom: (zoom: number, fx = 0.5, fy = 0.5) => {
        this.setCameraZoom(zoom, { x: fx, y: fy });
      },
      trackObject: (label: string, box?: { x: number; y: number; w: number; h: number }, dist = 1.2) => {
        const tracked = createTrackedObjectFromLocate({
          queryLabel: label,
          label,
          x: box?.x ?? 0.14,
          y: box?.y ?? 0.44,
          w: box?.w ?? 0.11,
          h: box?.h ?? 0.16,
          distanceMeters: dist,
          nowMs: performance.now(),
        });
        this.focusNormX = tracked.focusX;
        this.focusNormY = tracked.focusY;
        glassesStore.patch({
          objectTrackingActive: true,
          objectTrackQuery: label,
          trackedObject: tracked,
        });
        this.renderVerifyCanvas();
      },
      stopTracking: () => this.stopObjectTracking(),
      seedVerifyScanOverlay: (kind: 'svg' | 'html' = 'svg') => {
        const svgContent = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 220" width="100%" height="100%">
  <defs>
    <linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#34D399" stop-opacity="0.9"/>
      <stop offset="100%" stop-color="#38BDF8" stop-opacity="0.9"/>
    </linearGradient>
  </defs>
  <rect x="8" y="8" width="344" height="204" rx="22" fill="rgba(255,255,255,0.06)" stroke="rgba(255,255,255,0.28)" stroke-width="1.2"/>
  <circle cx="96" cy="110" r="56" fill="none" stroke="rgba(255,255,255,0.16)" stroke-width="1.5"/>
  <circle cx="96" cy="110" r="56" fill="none" stroke="url(#g)" stroke-width="4" stroke-dasharray="258 94" stroke-linecap="round" transform="rotate(-90 96 110)"/>
  <text x="96" y="108" text-anchor="middle" fill="#F8FAFC" font-family="Plus Jakarta Sans, sans-serif" font-size="22" font-weight="600">1.3m</text>
  <text x="96" y="128" text-anchor="middle" fill="rgba(241,245,249,0.72)" font-family="Plus Jakarta Sans, sans-serif" font-size="11">Ceramic</text>
  <text x="176" y="76" fill="#F8FAFC" font-family="Plus Jakarta Sans, sans-serif" font-size="17" font-weight="600">Studio Mug</text>
  <text x="176" y="104" fill="rgba(241,245,249,0.78)" font-family="Plus Jakarta Sans, sans-serif" font-size="12">Volume · 340 ml</text>
  <text x="176" y="128" fill="rgba(241,245,249,0.78)" font-family="Plus Jakarta Sans, sans-serif" font-size="12">Surface · Matte Glaze</text>
  <text x="176" y="152" fill="#34D399" font-family="Plus Jakarta Sans, sans-serif" font-size="12">Saved to Memory</text>
</svg>`;
        const htmlContent = `<!doctype html><html><head><style>
body{margin:0;background:transparent;color:#f8fafc;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;}
.box{width:94%;padding:18px;border-radius:20px;background:rgba(255,255,255,0.09);border:1px solid rgba(255,255,255,0.26);backdrop-filter:blur(24px);}
.t{font-size:16px;font-weight:600;margin-bottom:8px;}
.m{font-size:12px;color:rgba(248,250,252,0.78);line-height:1.5;}
</style></head><body><div class="box"><div class="t">Studio Subject</div><div class="m">Anchored on spatial grid at 1.3m. Pinch anywhere to reposition.</div></div></body></html>`;

        const overlay = createSpatialOverlayAtRegion({
          id: 'verify_scan_overlay',
          title: 'Mug',
          kind,
          content: kind === 'svg' ? svgContent : htmlContent,
          anchorSubject: 'Studio Mug',
          region: { x: 0.14, y: 0.22, w: 0.32, h: 0.34 },
          existingItems: glassesStore.getSnapshot().spatialOverlays,
        });
        glassesStore.patch({
          spatialOverlays: [overlay],
        });
        return overlay;
      },
      simulatePinchGrabDrag: (startX: number, startY: number, endX: number, endY: number) => {
        const now = performance.now();
        this.dispatchSpatialGestureEvent({
          type: 'pinch_drag_start',
          timestampMs: now,
          x: startX,
          y: startY,
        });
        this.dispatchSpatialGestureEvent({
          type: 'pinch_drag_move',
          timestampMs: now + 32,
          x: (startX + endX) * 0.5,
          y: (startY + endY) * 0.5,
        });
        this.dispatchSpatialGestureEvent({
          type: 'pinch_drag_move',
          timestampMs: now + 64,
          x: endX,
          y: endY,
        });
        this.dispatchSpatialGestureEvent({
          type: 'pinch_drag_end',
          timestampMs: now + 96,
          x: endX,
          y: endY,
        });
        return glassesStore.getSnapshot().spatialOverlays;
      },
      openFile: (query = 'field notes') => this.openFileByQuery(query),
      closeFile: () => this.closeFileReader(),
      controlScroll: (action: ScrollControlAction, speed?: number) =>
        this.controlReaderScroll(action, speed),
      setCursor: (cursor: Partial<SpatialCursorState>) => {
        glassesStore.patch({
          cursor: { ...glassesStore.getSnapshot().cursor, ...cursor },
        });
      },
      setOnboardingOpen: (open: boolean) => {
        glassesStore.patch({ onboardingOpen: open });
      },
      speakUtterance: (text: string) => this.processSpokenUtterance(text),
      getState: () => glassesStore.getSnapshot(),
    };
    (window as unknown as Record<string, unknown>).__GLASSES_VERIFY__ = api;
    (window as unknown as Record<string, unknown>).__huxVerify = api;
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
    this.unsubAuth?.();
    this.coachAbort?.abort();
    this.agentAbort?.abort();
    this.scanAbort?.abort();
    this.locateAbort?.abort();
    this.stopAmbientSpeech();
    this.voiceClient.disconnect();
    this.neuralDepthEngine.dispose();
    this.eyeGazeTracker.dispose();
    this.sensorEngine.stop();
    this.opticalRenderer.dispose();
    this.cameraManager.stopAll(this.displayVideo, this.trackerVideo);
    this.handTracker?.dispose();
    this.handTracker = null;
    this.sceneDetector.dispose();
    this.gestureEngine.reset();
    this.activeGrab = null;
    this.displayVideo = null;
    this.trackerVideo = null;
    this.opticalCanvas = null;
  }
}

export const glassesController = new GlassesController();
