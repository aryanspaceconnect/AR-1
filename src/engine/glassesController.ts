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
import { LiveVoiceClient } from '../services/liveVoiceClient.ts';
import { requestGlassesDecision, requestGlassesSuggestions } from '../services/glassesApi.ts';
import type { LiveToolAction } from '../services/glassesTypes.ts';
import { glassesStore, type EyewearCameraMode } from './glassesStore.ts';

interface PerHandFilterBank {
  normFilters: OneEuroFilter3D[];
  worldFilters: OneEuroFilter3D[];
  predictor: HandKinematicPredictor;
  prevFrame: HandKinematicsFrame | null;
}

function createFilterBank(): PerHandFilterBank {
  return {
    normFilters: Array.from({ length: 21 }, () => new OneEuroFilter3D(2.0, 0.7, 1.0)),
    worldFilters: Array.from({ length: 21 }, () => new OneEuroFilter3D(2.0, 0.7, 1.0)),
    predictor: new HandKinematicPredictor(),
    prevFrame: null,
  };
}

class GlassesController {
  private displayVideo: HTMLVideoElement | null = null;
  private trackerVideo: HTMLVideoElement | null = null;
  private cameraManager = new EyewearCameraManager();
  private handTracker: MediaPipeHandTracker | null = null;
  private sceneDetector = new BackSceneDetector();
  private gestureEngine = new SpatialGestureEngine();
  private filterBanks: Record<Handedness, PerHandFilterBank> = {
    Right: createFilterBank(),
    Left: createFilterBank(),
  };

  private rafId: number | null = null;
  private mounted = false;
  private snapshotCanvas: HTMLCanvasElement | null = null;
  private activeDragTarget: 'map' | 'coach' | null = null;
  private lastDecisionAtMs = 0;
  private decisionAbort: AbortController | null = null;
  private pendingUserCaption = '';
  private pendingAiCaption = '';
  private quotaListenerBound = false;

  private readonly voiceClient = new LiveVoiceClient({
    onStatusChange: (status, error) => {
      glassesStore.patch({
        voiceStatus: status,
        voiceError: error ?? null,
      });
      if (status === 'live') {
        glassesStore.showNotice('AURA Voice is listening');
      }
    },
    onInputTranscript: (chunk) => {
      this.pendingUserCaption = (this.pendingUserCaption + ' ' + chunk).trim().slice(-220);
      glassesStore.patch({ liveUserCaption: this.pendingUserCaption });
    },
    onOutputTranscript: (chunk) => {
      this.pendingAiCaption = (this.pendingAiCaption + ' ' + chunk).trim().slice(-240);
      glassesStore.patch({ liveAiCaption: this.pendingAiCaption });
    },
    onTurnComplete: () => {
      const userLine = this.pendingUserCaption.trim();
      const aiLine = this.pendingAiCaption.trim();
      if (userLine) {
        glassesStore.appendTurn('user', userLine);
      }
      if (aiLine) {
        glassesStore.appendTurn('assistant', aiLine);
      }
      this.pendingUserCaption = '';
      this.pendingAiCaption = '';

      if (glassesStore.getSnapshot().suggestionsEnabled && (userLine || aiLine)) {
        void this.evaluateLiveContext(userLine || aiLine, false);
      }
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

  attachVideos(displayVideo: HTMLVideoElement | null, trackerVideo: HTMLVideoElement | null): void {
    this.displayVideo = displayVideo;
    this.trackerVideo = trackerVideo;
    this.bindQuotaListener();

    if (!displayVideo || !trackerVideo) {
      this.dispose();
      return;
    }

    if (this.mounted) return;
    this.mounted = true;

    const verifyMode =
      typeof window !== 'undefined' &&
      new URLSearchParams(window.location.search).get('verify') === '1';

    this.exposeVerifyHooks();
    this.requestInitialGeolocation();

    if (verifyMode) {
      glassesStore.patch({
        cameraActive: false,
        handTrackerReady: true,
        userLocation: { lat: 37.7897, lng: -122.4014 },
        locationLabel: 'San Francisco',
      });
      return;
    }

    void this.bootHardwarePipelines();
  }

  private async bootHardwarePipelines(): Promise<void> {
    if (!this.displayVideo || !this.trackerVideo) return;

    const camRes = await this.cameraManager.start(
      glassesStore.getSnapshot().cameraMode,
      this.displayVideo,
      this.trackerVideo,
    );

    glassesStore.patch({
      cameraActive: camRes.ok,
      cameraMode: camRes.mode,
      hasDualCameras: camRes.hasDualCameras,
      cameraError: camRes.ok ? null : camRes.error ?? 'Unable to open camera.',
    });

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
      glassesStore.patch({
        userLocation: { lat: 37.7897, lng: -122.4014 },
        locationLabel: 'San Francisco',
      });
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        glassesStore.patch({
          userLocation: {
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
          },
          locationLabel: 'Current location',
        });
      },
      () => {
        if (!glassesStore.getSnapshot().userLocation) {
          glassesStore.patch({
            userLocation: { lat: 37.7897, lng: -122.4014 },
            locationLabel: 'San Francisco',
          });
        }
      },
      { enableHighAccuracy: false, timeout: 6000, maximumAge: 60_000 },
    );
  }

  async cycleCameraMode(): Promise<void> {
    if (!this.displayVideo || !this.trackerVideo) return;
    const state = glassesStore.getSnapshot();
    const order: EyewearCameraMode[] = state.hasDualCameras
      ? ['selfie', 'environment', 'dual']
      : ['selfie', 'environment'];
    const nextMode = order[(order.indexOf(state.cameraMode) + 1) % order.length];

    const res = await this.cameraManager.start(nextMode, this.displayVideo, this.trackerVideo);
    glassesStore.patch({
      cameraActive: res.ok,
      cameraMode: res.mode,
      hasDualCameras: res.hasDualCameras,
      cameraError: res.ok ? null : res.error ?? null,
    });
    if (res.ok) {
      const label =
        res.mode === 'dual'
          ? 'Dual-cam: Rear view + Front hand control'
          : res.mode === 'environment'
            ? 'World passthrough camera'
            : 'Front camera active';
      glassesStore.showNotice(label);
    }
  }

  async toggleVoiceLive(): Promise<void> {
    const status = glassesStore.getSnapshot().voiceStatus;
    if (status === 'live' || status === 'connecting') {
      this.voiceClient.disconnect();
      return;
    }
    await this.voiceClient.connect(() => this.displayVideo);
  }

  toggleSuggestions(force?: boolean): void {
    const prev = glassesStore.getSnapshot().suggestionsEnabled;
    const next = typeof force === 'boolean' ? force : !prev;
    glassesStore.patch({ suggestionsEnabled: next });
    if (next) {
      glassesStore.setWindowVisible('coach', true);
      glassesStore.showNotice('Conversation suggestions on');
    } else {
      glassesStore.patch({
        suggestions: [],
        whisper: '',
        suggestedPlaceQuery: null,
      });
      glassesStore.showNotice('Conversation suggestions off');
    }
  }

  toggleMap(force?: boolean, searchQuery?: string): void {
    const prev = glassesStore.getSnapshot().windows.map.visible;
    const next = typeof force === 'boolean' ? force : !prev;
    glassesStore.setWindowVisible('map', next);
    if (typeof searchQuery === 'string' && searchQuery.trim()) {
      glassesStore.patch({ mapSearchQuery: searchQuery.trim() });
    }
  }

  toggleCoachWindow(force?: boolean): void {
    const prev = glassesStore.getSnapshot().windows.coach.visible;
    const next = typeof force === 'boolean' ? force : !prev;
    glassesStore.setWindowVisible('coach', next);
    if (next && !glassesStore.getSnapshot().suggestionsEnabled) {
      glassesStore.patch({ suggestionsEnabled: true });
    }
  }

  toggleVisionLens(force?: boolean): void {
    const prev = glassesStore.getSnapshot().visionLensActive;
    const next = typeof force === 'boolean' ? force : !prev;
    glassesStore.patch({
      visionLensActive: next,
      detectedSubjects: next ? glassesStore.getSnapshot().detectedSubjects : [],
    });
    if (next) {
      void this.sceneDetector.ensureInitialized();
      glassesStore.showNotice('Vision lens scanning scene');
    } else {
      this.sceneDetector.clearCache();
    }
  }

  openSuggestedPlace(query: string): void {
    const clean = query.trim();
    if (!clean) return;
    glassesStore.setWindowVisible('map', true);
    glassesStore.patch({ mapSearchQuery: clean });
    glassesStore.showNotice(`Searching map for ${clean}`);
  }

  useSuggestionChip(text: string): void {
    const clean = text.trim();
    if (!clean) return;
    glassesStore.appendTurn('user', clean);
    glassesStore.patch({ liveUserCaption: clean });
    if (this.voiceClient.isConnected()) {
      this.voiceClient.sendTextTurn(clean);
    }
    glassesStore.showNotice('Sent to conversation');
  }

  async submitTranscriptForCoach(utterance: string, speaker: 'other' | 'user' = 'other'): Promise<void> {
    const clean = utterance.trim();
    if (!clean) return;
    glassesStore.appendTurn(speaker, clean);
    if (!glassesStore.getSnapshot().suggestionsEnabled) {
      glassesStore.patch({ suggestionsEnabled: true });
    }
    glassesStore.setWindowVisible('coach', true);
    await this.evaluateLiveContext(clean, true);
  }

  async scanCurrentSceneForInsight(): Promise<void> {
    glassesStore.setWindowVisible('coach', true);
    if (!glassesStore.getSnapshot().suggestionsEnabled) {
      glassesStore.patch({ suggestionsEnabled: true });
    }
    const subjects = glassesStore.getSnapshot().detectedSubjects.map((s) => s.label);
    const prompt =
      subjects.length > 0
        ? `Wearer is looking at: ${subjects.join(', ')}. Give a brief helpful observation.`
        : 'Wearer requested a quick visual observation of what is in front of them.';
    await this.evaluateLiveContext(prompt, true);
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
    const dataUrl = this.snapshotCanvas.toDataURL('image/jpeg', 0.62);
    return dataUrl.split(',')[1];
  }

  async evaluateLiveContext(transcript: string, forceGenerate: boolean): Promise<void> {
    const now = Date.now();
    if (!forceGenerate && now - this.lastDecisionAtMs < 2400) return;
    this.lastDecisionAtMs = now;

    if (this.decisionAbort) {
      this.decisionAbort.abort();
    }
    const abort = new AbortController();
    this.decisionAbort = abort;

    const snap = glassesStore.getSnapshot();
    const detectedObjects = snap.detectedSubjects.map((s) => s.label);
    const recentTurns = snap.conversationTurns.slice(-6).map((t) => ({
      speaker: t.speaker,
      text: t.text,
    }));
    const frameBase64 = this.captureLowResFrameBase64();

    glassesStore.patch({ suggestionsLoading: true });

    try {
      // Stage 1: Calibrated real-time decision routing via gemini-decision-1
      const decision = await requestGlassesDecision(
        {
          transcript,
          recentTurns,
          detectedObjects,
          activeApps: glassesStore.getActiveApps(),
          suggestionsEnabled: snap.suggestionsEnabled,
          frameBase64,
        },
        abort.signal,
      );

      glassesStore.patch({ activeIntent: decision.contextIntent.choice });

      if (!forceGenerate && !decision.shouldSuggest.passed && decision.contextIntent.choice === 'stay_silent') {
        glassesStore.patch({ suggestionsLoading: false });
        return;
      }

      // Stage 2: Generate crisp live reply suggestions & contextual whisper via gemini-4-hydrogen
      const suggestionRes = await requestGlassesSuggestions(
        {
          transcript,
          recentTurns,
          detectedObjects,
          contextIntent: decision.contextIntent.choice,
          frameBase64,
        },
        abort.signal,
      );

      glassesStore.patch({
        suggestionsLoading: false,
        whisper: suggestionRes.whisper,
        suggestions: suggestionRes.suggestions,
        suggestedPlaceQuery: suggestionRes.suggestedPlaceQuery ?? null,
      });
    } catch (err: unknown) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      glassesStore.patch({
        suggestionsLoading: false,
        whisper: err instanceof Error ? err.message : 'Unable to refresh suggestions.',
      });
    }
  }

  private handleVoiceToolAction(action: LiveToolAction): void {
    if (action.name === 'open_spatial_map') {
      const query = typeof action.args.query === 'string' ? action.args.query : undefined;
      this.toggleMap(true, query);
      glassesStore.showNotice(query ? `Map: ${query}` : 'Opened Spatial Map');
    } else if (action.name === 'toggle_conversation_coach') {
      const enabled = Boolean(action.args.enabled);
      this.toggleSuggestions(enabled);
    } else if (action.name === 'toggle_vision_lens') {
      const enabled = Boolean(action.args.enabled);
      this.toggleVisionLens(enabled);
    }
  }

  private tick = (nowMs: number): void => {
    if (!this.mounted) return;
    this.rafId = window.requestAnimationFrame(this.tick);

    const state = glassesStore.getSnapshot();
    const trackingVideo =
      state.cameraMode === 'dual' && this.trackerVideo && this.trackerVideo.readyState >= 2
        ? this.trackerVideo
        : this.displayVideo;

    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;

    // 1. Track hands & compute spatial gestures
    if (this.handTracker && trackingVideo && trackingVideo.readyState >= 2) {
      const rawHands = this.handTracker.detect(trackingVideo, nowMs);
      if (rawHands !== null) {
        const mirrorX = state.cameraMode !== 'environment';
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

    // 2. Run Vision Lens object detection ONLY when explicitly enabled
    if (state.visionLensActive && this.displayVideo && this.displayVideo.readyState >= 2) {
      const subjects = this.sceneDetector.detect(this.displayVideo, nowMs);
      if (subjects !== state.detectedSubjects) {
        glassesStore.patch({ detectedSubjects: subjects });
      }
    }
  };

  dispatchSpatialGestureEvent(evt: SpatialGestureEvent): void {
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const px = evt.x * vw;
    const py = evt.y * vh;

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
      return;
    }

    if (evt.type === 'pinch_drag_start') {
      const els = document.elementsFromPoint(px, py);
      for (const el of els) {
        const winEl = el.closest('[data-spatial-window]') as HTMLElement | null;
        const winId = winEl?.getAttribute('data-spatial-window');
        if (winId === 'map' || winId === 'coach') {
          this.activeDragTarget = winId;
          glassesStore.focusWindow(winId);
          glassesStore.patch({ draggingWindow: winId });
          if (evt.dx || evt.dy) {
            glassesStore.moveWindowBy(winId, evt.dx ?? 0, evt.dy ?? 0);
          }
          return;
        }
      }
      return;
    }

    if (evt.type === 'pinch_drag_move') {
      if (this.activeDragTarget && (evt.dx || evt.dy)) {
        glassesStore.moveWindowBy(this.activeDragTarget, evt.dx ?? 0, evt.dy ?? 0);
      }
      return;
    }

    if (evt.type === 'depth_push') {
      if (this.activeDragTarget && typeof evt.depthDeltaCm === 'number') {
        // Pulling closer (negative depthDeltaCm) scales window slightly up; pushing away scales down
        const scaleNudge = evt.depthDeltaCm < 0 ? 0.035 : -0.035;
        glassesStore.scaleWindowBy(this.activeDragTarget, scaleNudge);
      }
      return;
    }

    if (evt.type === 'pinch_drag_end') {
      this.activeDragTarget = null;
      glassesStore.patch({ draggingWindow: null });
      return;
    }

    if (evt.type === 'two_hand_zoom_update' && typeof evt.zoomDelta === 'number') {
      const snap = glassesStore.getSnapshot();
      if (snap.windows.map.visible) {
        glassesStore.nudgeMapZoom(evt.zoomDelta * 3.2);
      } else if (snap.windows.coach.visible) {
        glassesStore.scaleWindowBy('coach', evt.zoomDelta * 0.4);
      }
      return;
    }

    if (evt.type === 'swipe_left') {
      const mapVisible = glassesStore.getSnapshot().windows.map.visible;
      glassesStore.setWindowVisible('map', !mapVisible);
      glassesStore.showNotice(!mapVisible ? 'Spatial Map opened' : 'Spatial Map tucked away');
      return;
    }

    if (evt.type === 'swipe_right') {
      const coachVisible = glassesStore.getSnapshot().windows.coach.visible;
      this.toggleCoachWindow(!coachVisible);
      glassesStore.showNotice(!coachVisible ? 'Conversation Coach opened' : 'Conversation Coach tucked away');
      return;
    }

    if (evt.type === 'palm_glance') {
      const nextDock = !glassesStore.getSnapshot().dockVisible;
      glassesStore.patch({ dockVisible: nextDock });
      if (nextDock) {
        glassesStore.showNotice('Dock revealed');
      }
    }
  }

  private exposeVerifyHooks(): void {
    if (typeof window === 'undefined') return;
    (window as unknown as Record<string, unknown>).__GLASSES_VERIFY__ = {
      setCursor: (cursor: Partial<SpatialCursorState>) => {
        glassesStore.patch({
          cursor: { ...glassesStore.getSnapshot().cursor, ...cursor },
        });
      },
      openMap: (query?: string) => this.toggleMap(true, query),
      openCoachDemo: () => {
        glassesStore.setWindowVisible('coach', true);
        glassesStore.patch({
          suggestionsEnabled: true,
          activeIntent: 'conversation_reply',
          liveUserCaption: 'Are we still meeting near Embarcadero for coffee before the design review?',
          whisper: 'Confirm timing and offer to share walking route.',
          suggestions: [
            { id: 'v1', text: 'Yes, I can be at Blue Bottle Ferry Building in ten minutes.', tone: 'direct' },
            { id: 'v2', text: 'Sounds good—want me to grab your usual before you arrive?', tone: 'warm' },
            { id: 'v3', text: 'Should we review the spatial gesture slides while we walk?', tone: 'question' },
          ],
          suggestedPlaceQuery: 'Blue Bottle Coffee Ferry Building San Francisco',
        });
      },
      setVisionSubjects: () => {
        glassesStore.patch({
          visionLensActive: true,
          detectedSubjects: [
            {
              id: 'laptop_0',
              label: 'laptop',
              score: 0.91,
              box: { x: 0.34, y: 0.36, w: 0.24, h: 0.28, cx: 0.46, cy: 0.5 },
            },
          ],
        });
      },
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
    this.decisionAbort?.abort();
    this.voiceClient.disconnect();
    this.cameraManager.stopAll(this.displayVideo, this.trackerVideo);
    this.handTracker?.dispose();
    this.handTracker = null;
    this.sceneDetector.dispose();
    this.gestureEngine.reset();
    this.displayVideo = null;
    this.trackerVideo = null;
  }
}

export const glassesController = new GlassesController();
