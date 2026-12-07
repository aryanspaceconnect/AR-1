import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GauntletAudioEngine } from '../audio/gauntletAudio';
import { createBackSelectionScene } from '../scene/backSelectionScene';
import { createBlipDisintegrationSystem } from '../scene/blipDisintegration';
import { createDiegeticWristArc } from '../scene/diegeticWristArc';
import { createHandDepthOccluder } from '../scene/handOccluder';
import { createInfinityStoneSystem, STONE_COLOR_MAP } from '../scene/infinityStones';
import { createMark85Gauntlet } from '../scene/mark85Gauntlet';
import { createNanoParticleSwarm } from '../scene/nanoParticles';
import { createProceduralTextures } from '../scene/proceduralTextures';
import { createRelicSceneManager } from '../scene/relicMeshes';
import { DecisionClient } from '../services/decisionClient';
import type {
  DecisionEventType,
  KinematicTelemetryPayload,
  RelicKind,
  StoneId,
  SubjectIntentAction,
} from '../services/decisionTypes';
import { BackSceneDetector, type BackSceneSubject } from '../vision/backSceneDetector';
import { CameraStreamManager } from '../vision/cameraManager';
import {
  computeHandKinematics,
  HandKinematicPredictor,
  OneEuroFilter3D,
  SnapDetector,
  v3,
  type Handedness,
  type HandKinematicsFrame,
  type Vec3,
} from '../vision/handKinematics';
import { MediaPipeHandTracker, type RawTrackedHand } from '../vision/mediaPipeTracker';
import type { CameraStreamMode, GauntletStore } from './gauntletStore';
import { RelicPhysicsEngine } from './relicPhysics';
import {
  resolveHandRoles,
  StoneInteractionEngine,
  type StonePhysicsEntry,
} from './stoneInteraction';

const CAMERA_VERTICAL_FOV = 50;

function detectSoftwareWebGL(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export interface SyntheticPoseConfig {
  mode:
    | 'dorsal'
    | 'palm'
    | 'assembly_mid'
    | 'two_hand_transfer'
    | 'snap_blip'
    | 'horizontal_left'
    | 'occlusion_overlap'
    | 'stone_in_air'
    | 'dual_select'
    | 'dual_disintegrate'
    | 'dual_portal';
  assemblyOverride?: number;
}

/**
 * Generates anatomically calibrated 21-point normalized + metric world hand landmarks
 * for deterministic automated browser verification (feeds directly into the real
 * computeHandKinematics -> Mark85Gauntlet / HandDepthOccluder -> Shaders pipeline).
 */
function buildAnatomicalVerifyHand(
  handedness: Handedness,
  centerNormX: number,
  centerNormY: number,
  facing: 'dorsal' | 'palm',
  fingerCurl: number,
  options: { snapCocked?: boolean; rollRad?: number; depthM?: number } = {},
): RawTrackedHand {
  const { snapCocked = false, rollRad = 0, depthM = 0.42 } = options;
  const s = handedness === 'Right' ? 1 : -1;
  const w: Vec3[] = new Array(21);
  const latDir = (facing === 'dorsal' ? 1 : -1) * s;
  const depthDir = facing === 'dorsal' ? 1 : -1;

  w[0] = { x: 0, y: 0, z: 0 };

  const thumbCurl = snapCocked ? 0.65 : fingerCurl * 0.65;
  w[1] = { x: latDir * 0.032, y: -0.024, z: depthDir * 0.006 };
  w[2] = { x: latDir * 0.052, y: -0.048, z: depthDir * 0.01 };
  w[3] = {
    x: latDir * (0.068 - thumbCurl * 0.035),
    y: -0.072 - thumbCurl * 0.012,
    z: depthDir * (0.014 + thumbCurl * 0.025),
  };
  w[4] = {
    x: latDir * (0.079 - thumbCurl * 0.055),
    y: -0.092 - thumbCurl * 0.008,
    z: depthDir * (0.016 + thumbCurl * 0.042),
  };

  const fingerSpecs = [
    { xBase: 0.031, yBase: -0.092, lens: [0.038, 0.025, 0.021], splay: 0.014, curlMul: 1.0 },
    { xBase: 0.009, yBase: -0.096, lens: [0.043, 0.028, 0.022], splay: 0.002, curlMul: snapCocked ? 0.85 : 1.0 },
    { xBase: -0.013, yBase: -0.093, lens: [0.039, 0.026, 0.021], splay: -0.008, curlMul: snapCocked ? 1.15 : 1.0 },
    { xBase: -0.034, yBase: -0.086, lens: [0.031, 0.021, 0.018], splay: -0.018, curlMul: snapCocked ? 1.2 : 1.0 },
  ];

  fingerSpecs.forEach((f, idx) => {
    const baseIdx = 5 + idx * 4;
    const c = Math.min(1, fingerCurl * f.curlMul);
    const mcp: Vec3 = { x: latDir * f.xBase, y: f.yBase, z: 0 };
    const a1 = c * 1.15;
    const a2 = a1 + c * 1.25;
    const a3 = a2 + c * 0.85;

    const pip: Vec3 = {
      x: mcp.x + latDir * f.splay * 0.4,
      y: mcp.y - f.lens[0] * Math.cos(a1),
      z: mcp.z + depthDir * f.lens[0] * Math.sin(a1),
    };
    const dip: Vec3 = {
      x: pip.x + latDir * f.splay * 0.3,
      y: pip.y - f.lens[1] * Math.cos(a2),
      z: pip.z + depthDir * f.lens[1] * Math.sin(a2),
    };
    const tip: Vec3 = {
      x: dip.x + latDir * f.splay * 0.2,
      y: dip.y - f.lens[2] * Math.cos(a3),
      z: dip.z + depthDir * f.lens[2] * Math.sin(a3),
    };
    w[baseIdx] = mcp;
    w[baseIdx + 1] = pip;
    w[baseIdx + 2] = dip;
    w[baseIdx + 3] = tip;
  });

  // Apply in-plane roll rotation around wrist for horizontal / tilted hand poses
  if (Math.abs(rollRad) > 1e-4) {
    const cosR = Math.cos(rollRad);
    const sinR = Math.sin(rollRad);
    for (let i = 0; i < 21; i++) {
      const rx = w[i].x * cosR - w[i].y * sinR;
      const ry = w[i].x * sinR + w[i].y * cosR;
      w[i] = { x: rx, y: ry, z: w[i].z };
    }
  }

  // Exact pinhole projection onto normalized [0..1] coordinates at depthM
  const scaleX = 1 / (depthM * 1.49);
  const scaleY = 1 / (depthM * 0.93);
  const landmarks: Vec3[] = w.map((pt) => ({
    x: centerNormX + pt.x * scaleX,
    y: centerNormY + pt.y * scaleY,
    z: pt.z,
  }));

  return {
    handedness,
    score: 0.99,
    landmarks,
    worldLandmarks: w,
  };
}

export interface GauntletControllerHandle {
  enableCamera: () => Promise<void>;
  switchCameraMode: (mode?: CameraStreamMode) => Promise<void>;
  triggerManualSnap: () => void;
  triggerManualSpawn: () => void;
  replayAssembly: () => void;
  dispose: () => void;
}

declare global {
  interface Window {
    __GAUNTLET_VERIFY__?: {
      setPose: (config: SyntheticPoseConfig | null) => void;
      spawnRelic: (kind?: RelicKind) => void;
      triggerSnap: () => void;
      triggerHandoff: () => void;
      extractStoneToAir: (stoneId: StoneId, pos?: Vec3) => void;
      getStoneStates: () => StonePhysicsEntry[];
      getState: () => ReturnType<GauntletStore['getSnapshot']>;
    };
  }
}

export function mountGauntletController(
  viewportEl: HTMLDivElement,
  videoEl: HTMLVideoElement,
  trackerVideoEl: HTMLVideoElement,
  canvasHostEl: HTMLDivElement,
  store: GauntletStore,
): GauntletControllerHandle {
  let disposed = false;
  let frameId = 0;
  const cameraManager = new CameraStreamManager();
  let activeCameraMode: CameraStreamMode = 'selfie';
  const isSoftwareGl = detectSoftwareWebGL();

  // =========================================================================
  // 1. THREE.JS WEBGL2 AR RENDERER (WITH STENCIL BUFFER) & STUDIO ENVIRONMENT
  // =========================================================================
  const renderer = new THREE.WebGLRenderer({
    alpha: true,
    stencil: true,
    antialias: !isSoftwareGl,
    powerPreference: 'high-performance',
  });
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;
  const getPixelRatio = () => (isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 2));
  renderer.setPixelRatio(getPixelRatio());
  renderer.shadowMap.enabled = !isSoftwareGl;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.className = 'block w-full h-full pointer-events-none';
  renderer.domElement.setAttribute('data-testid', 'gauntlet-webgl-canvas');
  canvasHostEl.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(
    CAMERA_VERTICAL_FOV,
    Math.max(1, viewportEl.clientWidth) / Math.max(1, viewportEl.clientHeight),
    0.05,
    12,
  );
  camera.position.set(0, 0, 0);
  camera.lookAt(0, 0, -1);

  // Studio environment reflections for Mark 85 metallic candy-crimson/gold/titanium PBR
  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  const envRenderTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
  scene.environment = envRenderTarget.texture;
  pmremGenerator.dispose();

  const keyLight = new THREE.DirectionalLight(0xfff1dc, 1.55);
  keyLight.position.set(1.2, 1.8, 2.2);
  scene.add(keyLight);

  const hemiFill = new THREE.HemisphereLight(0xbcd8ff, 0x3a281d, 0.85);
  scene.add(hemiFill);

  const rimLight = new THREE.DirectionalLight(0x88ccff, 1.15);
  rimLight.position.set(-1.6, 0.9, -0.8);
  scene.add(rimLight);

  // =========================================================================
  // 2. MARK 85 GAUNTLET, DEPTH OCCLUDER, STONES, NANOBOTS, RELICS, BLIP
  // =========================================================================
  const textures = createProceduralTextures(renderer.capabilities.getMaxAnisotropy());
  const gauntletRig = createMark85Gauntlet(textures, isSoftwareGl, 'Right');
  gauntletRig.root.visible = false;
  scene.add(gauntletRig.root);

  // Invisible Z-buffer anatomical occluder for the opposite foreground hand (blocks 3D glove cleanly)
  const handOccluder = createHandDepthOccluder(scene);

  // Minimal pinch spark on extractor hand ONLY while pinching/carrying a Stone or Relic
  const pinchSparkGroup = new THREE.Group();
  pinchSparkGroup.visible = false;
  scene.add(pinchSparkGroup);
  const pinchCoreGeo = new THREE.SphereGeometry(0.0055, 12, 12);
  const pinchCoreMat = new THREE.MeshBasicMaterial({
    color: 0xbef2ff,
    transparent: true,
    opacity: 0.9,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const pinchHaloGeo = new THREE.SphereGeometry(0.014, 14, 14);
  const pinchHaloMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.35,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const pinchCoreMesh = new THREE.Mesh(pinchCoreGeo, pinchCoreMat);
  const pinchHaloMesh = new THREE.Mesh(pinchHaloGeo, pinchHaloMat);
  pinchCoreMesh.renderOrder = 4;
  pinchHaloMesh.renderOrder = 4;
  pinchSparkGroup.add(pinchCoreMesh, pinchHaloMesh);

  const nanoSwarm = createNanoParticleSwarm(gauntletRig, textures, 5200);
  const infinityStones = createInfinityStoneSystem(scene, gauntletRig, isSoftwareGl);
  const wristArc = createDiegeticWristArc(gauntletRig);
  const stoneInteraction = new StoneInteractionEngine();
  const relicPhysics = new RelicPhysicsEngine();
  const relicScene = createRelicSceneManager(scene, textures, isSoftwareGl);
  const blipSystem = createBlipDisintegrationSystem(scene, textures, 4200);
  const backSelectionScene = createBackSelectionScene(scene, textures);
  const backSceneDetector = new BackSceneDetector();
  const audio = new GauntletAudioEngine();
  const decisionClient = new DecisionClient();
  const tracker = new MediaPipeHandTracker();

  const captureCanvas = document.createElement('canvas');
  captureCanvas.width = 320;
  captureCanvas.height = 180;
  const captureCtx = captureCanvas.getContext('2d');

  // Verification-only rear-camera backdrop plane (inactive during live camera sessions)
  const verifyBackCanvas = document.createElement('canvas');
  verifyBackCanvas.width = 960;
  verifyBackCanvas.height = 540;
  const verifyBackCtx = verifyBackCanvas.getContext('2d');
  if (verifyBackCtx) {
    const sky = verifyBackCtx.createLinearGradient(0, 0, 0, 540);
    sky.addColorStop(0, '#1e293b');
    sky.addColorStop(0.6, '#334155');
    sky.addColorStop(1, '#1e242c');
    verifyBackCtx.fillStyle = sky;
    verifyBackCtx.fillRect(0, 0, 960, 540);
    // Floor perspective lines
    verifyBackCtx.fillStyle = '#27303d';
    verifyBackCtx.fillRect(0, 380, 960, 160);
    // Realistic room pillars
    verifyBackCtx.fillStyle = '#0f172a';
    verifyBackCtx.fillRect(110, 80, 70, 320);
    verifyBackCtx.fillRect(770, 95, 65, 305);
    // Standing subject silhouette in rear room for ?verify=1 dual-cam tests
    verifyBackCtx.fillStyle = '#94a3b8';
    verifyBackCtx.beginPath();
    verifyBackCtx.arc(498, 175, 28, 0, Math.PI * 2);
    verifyBackCtx.fill();
    verifyBackCtx.fillStyle = '#64748b';
    verifyBackCtx.fillRect(462, 206, 72, 118);
    verifyBackCtx.fillStyle = '#475569';
    verifyBackCtx.fillRect(466, 324, 28, 92);
    verifyBackCtx.fillRect(502, 324, 28, 92);
  }
  const verifyBackTex = new THREE.CanvasTexture(verifyBackCanvas);
  verifyBackTex.colorSpace = THREE.SRGBColorSpace;
  const verifyBackGeo = new THREE.PlaneGeometry(2.8, 1.58);
  const verifyBackMat = new THREE.MeshBasicMaterial({
    map: verifyBackTex,
    depthWrite: false,
    depthTest: false,
  });
  const verifyBackMesh = new THREE.Mesh(verifyBackGeo, verifyBackMat);
  verifyBackMesh.position.set(0, 0, -1.65);
  verifyBackMesh.renderOrder = -10;
  verifyBackMesh.visible = false;
  scene.add(verifyBackMesh);

  const makeLandmarkFilters = () =>
    Array.from({ length: 21 }, () => new OneEuroFilter3D(1.6, 0.65, 1.0));
  const rightNormFilters = makeLandmarkFilters();
  const rightWorldFilters = makeLandmarkFilters();
  const leftNormFilters = makeLandmarkFilters();
  const leftWorldFilters = makeLandmarkFilters();

  const rightPredictor = new HandKinematicPredictor();
  const leftPredictor = new HandKinematicPredictor();
  const rightSnapDetector = new SnapDetector(2000);
  const leftSnapDetector = new SnapDetector(2000);

  let prevRightFrame: HandKinematicsFrame | null = null;
  let prevLeftFrame: HandKinematicsFrame | null = null;
  let lastRightSeenMs = -10_000;
  let lastLeftSeenMs = -10_000;
  let gauntletSide: Handedness | null = null;
  let lastSocketPositions: Record<StoneId, Vec3> = {
    power: { x: 0, y: 0, z: -0.45 },
    space: { x: 0, y: 0, z: -0.45 },
    reality: { x: 0, y: 0, z: -0.45 },
    soul: { x: 0, y: 0, z: -0.45 },
    time: { x: 0, y: 0, z: -0.45 },
    mind: { x: 0, y: 0, z: -0.45 },
  };
  let assemblyProgress = 0;
  let assemblyAudioPlayed = false;
  let sequenceReady = false;
  let dominantStone: StoneId = 'mind';
  let latestBlipScoreNorm = 0.78;
  let preferredRelicKind: RelicKind = 'arc_reactor';
  let lockedStonesCount = 0;
  let lastPinchSpawnMs = -10_000;
  let pinchHoldSec = 0;
  let dualPortalHoldSec = 0;
  let lastDualActionMs = -10_000;
  let lastAmbientScanMs = 0;
  let errorClearTimer = 0;

  let verifyPose: SyntheticPoseConfig | null = null;

  const resize = () => {
    const w = Math.max(1, viewportEl.clientWidth);
    const h = Math.max(1, viewportEl.clientHeight);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(getPixelRatio());
    renderer.setSize(w, h, false);
  };
  resize();
  window.addEventListener('resize', resize);

  const onContextLost = (e: Event) => {
    e.preventDefault();
  };
  renderer.domElement.addEventListener('webglcontextlost', onContextLost);

  const captureCameraFrameBase64 = (): string | undefined => {
    if (!captureCtx || videoEl.readyState < 2 || videoEl.videoWidth === 0) return undefined;
    try {
      captureCtx.save();
      if (activeCameraMode === 'selfie') {
        captureCtx.scale(-1, 1);
        captureCtx.drawImage(videoEl, -captureCanvas.width, 0, captureCanvas.width, captureCanvas.height);
      } else {
        captureCtx.drawImage(videoEl, 0, 0, captureCanvas.width, captureCanvas.height);
      }
      captureCtx.restore();
      const dataUrl = captureCanvas.toDataURL('image/jpeg', 0.62);
      const commaIdx = dataUrl.indexOf(',');
      return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : undefined;
    } catch {
      return undefined;
    }
  };

  const buildTelemetryPayload = (
    eventType: DecisionEventType,
    primary: HandKinematicsFrame | null,
    other: HandKinematicsFrame | null,
    snapVel = 0,
    midDrop = 0,
    selectedSubjectLabel?: string,
  ): KinematicTelemetryPayload => {
    const interHandDistanceCm =
      primary && other ? v3.dist(primary.palmCenter, other.palmCenter) * 100 : null;

    return {
      eventType,
      handedness: primary?.handedness ?? 'Right',
      twoHandsPresent: Boolean(primary && other),
      depthCm: primary ? Number(primary.depthCm.toFixed(1)) : 48,
      palmLengthCm: primary ? Number(primary.palmLengthCm.toFixed(2)) : 9.5,
      palmWidthCm: primary ? Number(primary.palmWidthCm.toFixed(2)) : 8.1,
      pinchApertureNorm: primary ? Number(primary.pinchApertureNorm.toFixed(3)) : 0.9,
      snapApertureNorm: primary ? Number(primary.snapApertureNorm.toFixed(3)) : 0.9,
      snapSeparationVelocity: Number(snapVel.toFixed(3)),
      middleToPalmDropRate: Number(midDrop.toFixed(3)),
      fingerCurlAverage: primary ? Number(primary.fingerCurlAverage.toFixed(3)) : 0.25,
      palmFacingCamera: primary ? Number((-primary.dorsalFacingCamera).toFixed(3)) : 0,
      handSpeedCms: primary ? Number(primary.handSpeedCms.toFixed(1)) : 0,
      interHandDistanceCm: interHandDistanceCm !== null ? Number(interHandDistanceCm.toFixed(1)) : null,
      stonesLockedCount: lockedStonesCount,
      activeRelicCount: relicPhysics.getActiveCount(),
      dualCamMode: activeCameraMode === 'dual',
      selectedSubjectLabel,
      frameBase64:
        eventType === 'snap' || eventType === 'spawn' || eventType === 'subject_action'
          ? captureCameraFrameBase64()
          : undefined,
    };
  };

  const setTransientDecisionError = (msg: string) => {
    store.patch({ decisionError: msg });
    window.clearTimeout(errorClearTimer);
    errorClearTimer = window.setTimeout(() => {
      if (!disposed) store.patch({ decisionError: null });
    }, 5200);
  };

  const dispatchDecision = async (
    eventType: DecisionEventType,
    primary: HandKinematicsFrame | null,
    other: HandKinematicsFrame | null,
    snapVel = 0,
    midDrop = 0,
    onResult?: (
      stone: StoneId,
      severityNorm: number,
      relic: RelicKind,
      snapConfirmed: boolean,
      subjectIntent?: SubjectIntentAction,
    ) => void,
    selectedSubjectLabel?: string,
  ) => {
    const payload = buildTelemetryPayload(
      eventType,
      primary,
      other,
      snapVel,
      midDrop,
      selectedSubjectLabel,
    );
    const res = await decisionClient.evaluate(payload);
    if (disposed) return;

    if (!res.ok) {
      if (res.error.error !== 'THROTTLED') {
        setTransientDecisionError(res.error.message);
      }
      return;
    }

    const d = res.data;
    dominantStone = d.dominantStone.choice;
    latestBlipScoreNorm = d.blipSeverity.normalized;
    preferredRelicKind = d.relicAffinity.choice;

    store.patch({
      dominantStone,
      lastDecision: d,
      decisionError: null,
    });

    onResult?.(
      d.dominantStone.choice,
      d.blipSeverity.normalized,
      d.relicAffinity.choice,
      d.snapIntent.passed,
      d.subjectIntent?.choice,
    );
  };

  const executeSnapBlip = (
    snapOrigin: Vec3,
    snapVel: number,
    midDrop: number,
    gauntletHand: HandKinematicsFrame | null,
    otherHand: HandKinematicsFrame | null,
  ) => {
    audio.playBlipSnap(latestBlipScoreNorm);
    infinityStones.triggerSurgeFlash(dominantStone, 1.85);

    if (relicPhysics.getActiveCount() === 0) {
      const baseZ = snapOrigin.z - 0.1;
      relicPhysics.spawnRelic({ x: snapOrigin.x - 0.16, y: snapOrigin.y + 0.08, z: baseZ }, 'nanotech_monolith');
      relicPhysics.spawnRelic({ x: snapOrigin.x + 0.15, y: snapOrigin.y + 0.12, z: baseZ - 0.04 }, 'tesseract');
      relicPhysics.spawnRelic({ x: snapOrigin.x - 0.02, y: snapOrigin.y + 0.19, z: baseZ - 0.06 }, 'arc_reactor');
    }

    const activePositions = relicPhysics
      .getRelics()
      .filter((r) => r.state !== 'DISSOLVING' && r.state !== 'DUSTED')
      .map((r) => ({ ...r.position }));

    relicPhysics.triggerBlip(snapOrigin, latestBlipScoreNorm);
    blipSystem.triggerBlip(
      snapOrigin,
      activePositions,
      STONE_COLOR_MAP[dominantStone] ?? 0xfac81e,
      latestBlipScoreNorm,
    );

    void dispatchDecision('snap', gauntletHand, otherHand, snapVel, midDrop, (stone, severity) => {
      infinityStones.triggerSurgeFlash(stone, 1.3 + severity * 0.8);
    });
  };

  const spawnSpatialRelic = (explicitKind?: RelicKind) => {
    const anchor = (gauntletSide === 'Left' ? prevLeftFrame : prevRightFrame) ?? prevRightFrame ?? prevLeftFrame;
    const spawnPos: Vec3 = anchor
      ? {
          x: anchor.palmCenter.x - anchor.basis.zAxis.x * 0.09,
          y: anchor.palmCenter.y + 0.1,
          z: anchor.palmCenter.z - 0.05,
        }
      : { x: -0.06, y: 0.06, z: -0.45 };

    relicPhysics.spawnRelic(spawnPos, explicitKind ?? preferredRelicKind);
    audio.playRelicTransfer();
    void dispatchDecision('spawn', prevRightFrame, prevLeftFrame);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat) return;
    audio.unlock();
    const activeGauntlet = gauntletSide === 'Left' ? prevLeftFrame : prevRightFrame;
    const activeOther = gauntletSide === 'Left' ? prevRightFrame : prevLeftFrame;
    if (e.code === 'Space') {
      e.preventDefault();
      spawnSpatialRelic();
    } else if (e.key === 's' || e.key === 'S') {
      const origin = activeGauntlet
        ? v3.lerp(activeGauntlet.worldPoints[4], activeGauntlet.worldPoints[12], 0.5)
        : { x: 0.02, y: 0.04, z: -0.42 };
      executeSnapBlip(origin, 2.8, 1.6, activeGauntlet, activeOther);
    } else if (e.key === 'r' || e.key === 'R') {
      assemblyProgress = 0;
      assemblyAudioPlayed = false;
      sequenceReady = false;
      infinityStones.resetSequence();
      stoneInteraction.resetAllLocked();
    } else if (e.key === 'v' || e.key === 'V') {
      void switchCameraMode();
    }
  };
  window.addEventListener('keydown', onKeyDown);

  const onPointerDown = () => {
    audio.unlock();
  };
  window.addEventListener('pointerdown', onPointerDown, { passive: true });

  // =========================================================================
  // 3. CAMERA STREAM (SELFIE + DUAL-CAM) & MEDIAPIPE INITIALIZATION
  // =========================================================================
  const startCameraMode = async (mode: CameraStreamMode) => {
    if (disposed) return;
    audio.unlock();
    store.patch({ cameraState: 'initializing', cameraError: null });

    const res = await cameraManager.startMode(mode, videoEl, trackerVideoEl);
    if (disposed) return;

    activeCameraMode = res.mode;
    const isDual = res.mode === 'dual';
    backSelectionScene.setActive(isDual);
    if (isDual) {
      void backSceneDetector.ensureInitialized();
    } else {
      backSceneDetector.clearCache();
      backSelectionScene.clearSelection();
    }

    if (res.ok) {
      store.patch({
        cameraState: 'live',
        cameraMode: res.mode,
        cameraError: null,
        selectedSubjectLabel: null,
      });
    } else {
      // If dual-camera switch failed cleanly and restored selfie, display transient notice without blocking live view
      if (mode === 'dual' && res.mode === 'selfie' && videoEl.srcObject) {
        store.patch({
          cameraState: 'live',
          cameraMode: 'selfie',
          cameraError: null,
          selectedSubjectLabel: null,
        });
        setTransientDecisionError(res.error ?? 'Dual-camera mode unavailable on this device.');
      } else {
        store.patch({
          cameraState: 'needs_permission',
          cameraMode: res.mode,
          cameraError: res.error ?? 'Unable to access camera.',
        });
      }
    }
  };

  const enableCamera = () => startCameraMode(activeCameraMode);

  const switchCameraMode = async (explicitMode?: CameraStreamMode) => {
    const nextMode: CameraStreamMode = explicitMode ?? (activeCameraMode === 'selfie' ? 'dual' : 'selfie');
    if (verifyPose) {
      activeCameraMode = nextMode;
      backSelectionScene.setActive(nextMode === 'dual');
      verifyBackMesh.visible = nextMode === 'dual';
      store.patch({ cameraMode: nextMode, selectedSubjectLabel: null });
      return;
    }
    await startCameraMode(nextMode);
  };

  const urlParams = new URLSearchParams(window.location.search);
  const initialVerify = urlParams.get('verify');
  if (initialVerify === '1') {
    verifyPose = { mode: 'dorsal' };
    gauntletSide = 'Right';
    assemblyProgress = 1.0;
    sequenceReady = true;
    infinityStones.completeInstantly();
    store.patch({ cameraState: 'live', trackerReady: true });
  } else {
    void tracker
      .initialize()
      .then(() => {
        if (!disposed) store.patch({ trackerReady: true });
      })
      .catch((err) => {
        console.warn('[MediaPipe init notice]', err);
      });
    void enableCamera();
  }

  const verifySubject: BackSceneSubject = {
    id: 'person_0',
    label: 'person',
    score: 0.96,
    box: { x: 0.45, y: 0.25, w: 0.14, h: 0.56, cx: 0.52, cy: 0.53 },
  };

  window.__GAUNTLET_VERIFY__ = {
    setPose: (config) => {
      verifyPose = config;
      verifyBackMesh.visible = false;
      backSelectionScene.setActive(false);
      backSelectionScene.clearSelection();
      activeCameraMode = 'selfie';
      rightPredictor.reset();
      leftPredictor.reset();
      prevRightFrame = null;
      prevLeftFrame = null;
      store.patch({ cameraMode: 'selfie', selectedSubjectLabel: null });

      if (config) {
        store.patch({ cameraState: 'live', trackerReady: true });
        if (config.mode === 'assembly_mid') {
          gauntletSide = 'Right';
          assemblyProgress = config.assemblyOverride ?? 0.56;
          sequenceReady = false;
          infinityStones.resetSequence();
          stoneInteraction.resetAllLocked();
        } else if (
          config.mode === 'horizontal_left' ||
          config.mode === 'occlusion_overlap' ||
          config.mode === 'stone_in_air'
        ) {
          gauntletSide = 'Left';
          assemblyProgress = 1.0;
          sequenceReady = true;
          infinityStones.completeInstantly();
          stoneInteraction.resetAllLocked();
          if (config.mode === 'stone_in_air') {
            stoneInteraction.extractStoneToAir('mind', { x: -0.14, y: 0.08, z: -0.35 });
            stoneInteraction.extractStoneToAir('space', { x: -0.05, y: 0.14, z: -0.34 });
          }
        } else if (
          config.mode === 'dual_select' ||
          config.mode === 'dual_disintegrate' ||
          config.mode === 'dual_portal'
        ) {
          activeCameraMode = 'dual';
          gauntletSide = 'Right';
          assemblyProgress = 1.0;
          sequenceReady = true;
          infinityStones.completeInstantly();
          stoneInteraction.resetAllLocked();
          verifyBackMesh.visible = true;
          backSelectionScene.setActive(true);
          store.patch({ cameraMode: 'dual', selectedSubjectLabel: 'person' });

          const aspect = Math.max(1, viewportEl.clientWidth) / Math.max(1, viewportEl.clientHeight);
          backSelectionScene.updateSubjects(
            [verifySubject],
            { x: 0.52, y: 0.52 },
            true,
            aspect,
            CAMERA_VERTICAL_FOV,
            elapsedSec,
          );
          if (config.mode === 'dual_disintegrate') {
            backSelectionScene.triggerIntention(
              'disintegrate',
              verifySubject,
              verifyBackCanvas,
              aspect,
              CAMERA_VERTICAL_FOV,
              getPixelRatio(),
            );
          } else if (config.mode === 'dual_portal') {
            backSelectionScene.triggerIntention(
              'portal',
              verifySubject,
              verifyBackCanvas,
              aspect,
              CAMERA_VERTICAL_FOV,
              getPixelRatio(),
            );
          }
        } else if (
          config.mode === 'dorsal' ||
          config.mode === 'palm' ||
          config.mode === 'two_hand_transfer' ||
          config.mode === 'snap_blip'
        ) {
          gauntletSide = 'Right';
          assemblyProgress = 1.0;
          sequenceReady = true;
          infinityStones.completeInstantly();
          stoneInteraction.resetAllLocked();
        }
      }
    },
    spawnRelic: (kind) => spawnSpatialRelic(kind),
    triggerSnap: () => {
      const activeG = gauntletSide === 'Left' ? prevLeftFrame : prevRightFrame;
      const activeO = gauntletSide === 'Left' ? prevRightFrame : prevLeftFrame;
      const origin = activeG
        ? v3.lerp(activeG.worldPoints[4], activeG.worldPoints[12], 0.5)
        : { x: 0.02, y: 0.04, z: -0.42 };
      executeSnapBlip(origin, 3.1, 1.85, activeG, activeO);
    },
    triggerHandoff: () => {
      verifyPose = { mode: 'two_hand_transfer' };
      gauntletSide = 'Right';
      assemblyProgress = 1.0;
      sequenceReady = true;
      infinityStones.completeInstantly();
      stoneInteraction.resetAllLocked();
      if (relicPhysics.getActiveCount() === 0) {
        relicPhysics.spawnRelic({ x: 0.04, y: 0.01, z: -0.42 }, 'arc_reactor');
      }
    },
    extractStoneToAir: (stoneId, pos) => {
      const targetPos = pos ?? { x: -0.12, y: 0.08, z: -0.35 };
      stoneInteraction.extractStoneToAir(stoneId, targetPos);
    },
    getStoneStates: () => stoneInteraction.getAllStones(),
    getState: () => store.getSnapshot(),
  };

  // =========================================================================
  // 4. CONTINUOUS RENDER & KINEMATICS LOOP
  // =========================================================================
  let lastTickMs = performance.now();
  let elapsedSec = 0;
  let lastStoreSyncMs = 0;

  const filterHand = (
    raw: RawTrackedHand,
    normFilters: OneEuroFilter3D[],
    worldFilters: OneEuroFilter3D[],
    nowMs: number,
  ): { norm: Vec3[]; world: Vec3[] } => {
    const norm: Vec3[] = new Array(21);
    const world: Vec3[] = new Array(21);
    for (let i = 0; i < 21; i++) {
      norm[i] = normFilters[i].filter(raw.landmarks[i], nowMs);
      world[i] = worldFilters[i].filter(raw.worldLandmarks[i], nowMs);
    }
    return { norm, world };
  };

  const afterDraw = (cb: () => void) => {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        frameId = window.setTimeout(cb, 80);
      }
    };
    frameId = window.setTimeout(poll, 5);
  };

  const tick = () => {
    if (disposed) return;

    const nowMs = performance.now();
    const rawDtSec = Math.max((nowMs - lastTickMs) / 1000, 1 / 120);
    const dtSec = Math.min(rawDtSec, 0.08);
    const animDtSec = Math.min(rawDtSec, 0.25);
    lastTickMs = nowMs;
    elapsedSec += animDtSec;

    const vw = Math.max(1, viewportEl.clientWidth);
    const vh = Math.max(1, viewportEl.clientHeight);

    // 1. Obtain live tracked hands from MediaPipe (or deterministic verification pose if active)
    let rawHands: RawTrackedHand[] | null = null;
    if (verifyPose) {
      if (verifyPose.mode === 'dorsal') {
        rawHands = [buildAnatomicalVerifyHand('Right', 0.5, 0.72, 'dorsal', 0.12)];
      } else if (verifyPose.mode === 'palm') {
        rawHands = [buildAnatomicalVerifyHand('Right', 0.5, 0.72, 'palm', 0.1)];
      } else if (verifyPose.mode === 'assembly_mid') {
        rawHands = [buildAnatomicalVerifyHand('Right', 0.5, 0.72, 'dorsal', 0.14)];
      } else if (verifyPose.mode === 'two_hand_transfer') {
        rawHands = [
          buildAnatomicalVerifyHand('Right', 0.36, 0.68, 'palm', 0.55),
          buildAnatomicalVerifyHand('Left', 0.64, 0.68, 'palm', 0.22),
        ];
      } else if (verifyPose.mode === 'snap_blip') {
        rawHands = [buildAnatomicalVerifyHand('Right', 0.5, 0.7, 'dorsal', 0.32, { snapCocked: true })];
      } else if (verifyPose.mode === 'horizontal_left') {
        rawHands = [
          buildAnatomicalVerifyHand('Left', 0.56, 0.54, 'dorsal', 0.1, {
            rollRad: Math.PI / 2,
            depthM: 0.43,
          }),
        ];
      } else if (verifyPose.mode === 'occlusion_overlap') {
        // Horizontal Left hand wearing Mark 85 Gauntlet at 44cm, Right hand overlapping in front at 29cm!
        rawHands = [
          buildAnatomicalVerifyHand('Left', 0.58, 0.55, 'dorsal', 0.1, {
            rollRad: Math.PI / 2,
            depthM: 0.44,
          }),
          buildAnatomicalVerifyHand('Right', 0.49, 0.63, 'dorsal', 0.18, {
            rollRad: -0.22,
            depthM: 0.29,
          }),
        ];
      } else if (verifyPose.mode === 'stone_in_air') {
        rawHands = [
          buildAnatomicalVerifyHand('Left', 0.58, 0.55, 'dorsal', 0.1, {
            rollRad: Math.PI / 2,
            depthM: 0.43,
          }),
          buildAnatomicalVerifyHand('Right', 0.76, 0.55, 'palm', 0.28, {
            rollRad: 0.12,
            depthM: 0.39,
          }),
        ];
      } else if (
        verifyPose.mode === 'dual_select' ||
        verifyPose.mode === 'dual_disintegrate' ||
        verifyPose.mode === 'dual_portal'
      ) {
        rawHands = [
          buildAnatomicalVerifyHand('Right', 0.52, 0.76, 'dorsal', 0.18, {
            depthM: 0.44,
          }),
        ];
      }
    } else {
      const handSourceEl = activeCameraMode === 'dual' ? trackerVideoEl : videoEl;
      rawHands = tracker.detect(handSourceEl, nowMs);
    }

    let currentRight: HandKinematicsFrame | null = null;
    let currentLeft: HandKinematicsFrame | null = null;

    if (rawHands) {
      for (const h of rawHands) {
        if (h.handedness === 'Right' && !currentRight) {
          const { norm, world } = verifyPose
            ? { norm: h.landmarks, world: h.worldLandmarks }
            : filterHand(h, rightNormFilters, rightWorldFilters, nowMs);
          currentRight = computeHandKinematics(
            norm,
            world,
            'Right',
            nowMs,
            vw,
            vh,
            prevRightFrame,
            CAMERA_VERTICAL_FOV,
            true,
            rightPredictor,
          );
          lastRightSeenMs = nowMs;
        } else if (h.handedness === 'Left' && !currentLeft) {
          const { norm, world } = verifyPose
            ? { norm: h.landmarks, world: h.worldLandmarks }
            : filterHand(h, leftNormFilters, leftWorldFilters, nowMs);
          currentLeft = computeHandKinematics(
            norm,
            world,
            'Left',
            nowMs,
            vw,
            vh,
            prevLeftFrame,
            CAMERA_VERTICAL_FOV,
            true,
            leftPredictor,
          );
          lastLeftSeenMs = nowMs;
        }
      }

      // Occlusion-hold grace: if foreground extractor hand briefly blocks MediaPipe's view of
      // the gauntlet hand behind it, hold the gauntlet pose steadily for up to 550ms
      if (gauntletSide === 'Left' && !currentLeft && currentRight && nowMs - lastLeftSeenMs < 550) {
        currentLeft = prevLeftFrame;
      } else if (gauntletSide === 'Right' && !currentRight && currentLeft && nowMs - lastRightSeenMs < 550) {
        currentRight = prevRightFrame;
      }
    } else {
      if (nowMs - lastRightSeenMs < 240) currentRight = prevRightFrame;
      if (nowMs - lastLeftSeenMs < 240) currentLeft = prevLeftFrame;
    }

    if (!currentRight && nowMs - lastRightSeenMs > 650) {
      rightPredictor.reset();
      rightSnapDetector.reset();
    }
    if (!currentLeft && nowMs - lastLeftSeenMs > 650) {
      leftPredictor.reset();
      leftSnapDetector.reset();
    }

    prevRightFrame = currentRight;
    prevLeftFrame = currentLeft;

    // 2. Resolve persistent Left/Right hand roles (Gauntlet wearer vs Stone-Extractor/Occluder)
    const roles = resolveHandRoles(
      gauntletSide,
      currentRight !== null,
      currentLeft !== null,
      nowMs - lastRightSeenMs,
      nowMs - lastLeftSeenMs,
    );
    gauntletSide = roles.gauntletSide;

    const gauntletFrame =
      gauntletSide === 'Left' ? currentLeft : gauntletSide === 'Right' ? currentRight : null;
    const extractorFrame =
      roles.extractorSide === 'Left' ? currentLeft : roles.extractorSide === 'Right' ? currentRight : null;
    const gauntletLastSeenMs = gauntletSide === 'Left' ? lastLeftSeenMs : lastRightSeenMs;

    // 3. Evaluate Dual-Finger Snap (Index #1 AND Middle #2) independently on BOTH hands!
    const rightSnap = currentRight ? rightSnapDetector.update(currentRight) : null;
    const leftSnap = currentLeft ? leftSnapDetector.update(currentLeft) : null;
    const activeSnap =
      rightSnap?.triggered
        ? { snap: rightSnap, primary: currentRight, other: currentLeft }
        : leftSnap?.triggered
          ? { snap: leftSnap, primary: currentLeft, other: currentRight }
          : null;

    // 4. Update Bone-Locked Mark 85 Gauntlet + Nanoparticle Wavefront Assembly
    const gauntletSnapTelemetry = gauntletSide === 'Left' ? leftSnap : rightSnap;
    let snapCharge = gauntletSnapTelemetry?.charge ?? 0;

    if (gauntletFrame) {
      gauntletRig.root.visible = true;
      gauntletRig.setHandedness(gauntletFrame.handedness);
      gauntletRig.applyKinematics(gauntletFrame, dtSec);
      lastSocketPositions = gauntletRig.getSocketWorldPositions();

      if (verifyPose?.mode === 'assembly_mid') {
        assemblyProgress = verifyPose.assemblyOverride ?? 0.56;
      } else {
        if (assemblyProgress < 0.05 && !assemblyAudioPlayed) {
          assemblyAudioPlayed = true;
          audio.playNanoAssemble();
        }
        assemblyProgress = Math.min(1, assemblyProgress + animDtSec * 0.72);
      }

      if (
        !verifyPose &&
        activeCameraMode === 'selfie' &&
        !extractorFrame &&
        gauntletFrame.isPinching &&
        !gauntletFrame.isFist &&
        nowMs - lastPinchSpawnMs > 2600 &&
        relicPhysics.getActiveCount() < 4
      ) {
        pinchHoldSec += dtSec;
        if (pinchHoldSec > 0.55) {
          pinchHoldSec = 0;
          lastPinchSpawnMs = nowMs;
          spawnSpatialRelic();
        }
      } else {
        pinchHoldSec = Math.max(0, pinchHoldSec - dtSec * 2);
      }

      if (!verifyPose && lockedStonesCount >= 5 && nowMs - lastAmbientScanMs > 9000) {
        lastAmbientScanMs = nowMs;
        void dispatchDecision('scan', gauntletFrame, extractorFrame);
      }
    } else if (nowMs - gauntletLastSeenMs > 600) {
      assemblyProgress = Math.max(0, assemblyProgress - dtSec * 0.9);
      if (assemblyProgress <= 0.01) {
        gauntletRig.root.visible = false;
        assemblyAudioPlayed = false;
        sequenceReady = false;
        infinityStones.resetSequence();
      }
    }

    // 5. Handle Snap Trigger (both Index & Middle fingers on either Left or Right hand!)
    const dpr = getPixelRatio();
    const aspect = vw / vh;

    if (activeSnap) {
      const selectedDual = activeCameraMode === 'dual' ? backSelectionScene.getSelectedSubject() : null;
      if (selectedDual) {
        // In Dual-Cam mode with a targeted back-cam subject, snap disintegrates the selected subject!
        audio.playBlipSnap(latestBlipScoreNorm);
        backSelectionScene.triggerIntention(
          'disintegrate',
          selectedDual,
          verifyPose ? verifyBackCanvas : videoEl,
          aspect,
          CAMERA_VERTICAL_FOV,
          dpr,
        );
        store.patch({ selectedSubjectLabel: null });
        void dispatchDecision(
          'subject_action',
          activeSnap.primary,
          activeSnap.other,
          activeSnap.snap.snapSeparationVelocity,
          activeSnap.snap.middleToPalmDropRate,
          undefined,
          selectedDual.label,
        );
      } else if (lockedStonesCount >= 3) {
        executeSnapBlip(
          activeSnap.snap.snapOrigin,
          activeSnap.snap.snapSeparationVelocity,
          activeSnap.snap.middleToPalmDropRate,
          gauntletFrame ?? activeSnap.primary,
          extractorFrame ?? activeSnap.other,
        );
      }
    }

    // 6. Dual-Cam Back-Camera Detection, Subject Selection & Intention Triggers
    if (activeCameraMode === 'dual') {
      const aimHand = gauntletFrame ?? extractorFrame;
      const aimNorm = aimHand ? { x: aimHand.indexAimNorm.x, y: aimHand.indexAimNorm.y } : null;
      const subjects = verifyPose
        ? [verifySubject]
        : backSceneDetector.detect(videoEl, nowMs);

      const { newlySelected } = backSelectionScene.updateSubjects(
        subjects,
        aimNorm,
        Boolean(aimHand?.isPinching),
        aspect,
        CAMERA_VERTICAL_FOV,
        elapsedSec,
      );

      if (newlySelected) {
        audio.playStoneLock('space');
        store.patch({ selectedSubjectLabel: newlySelected.label });
      }

      const selectedSubj = backSelectionScene.getSelectedSubject();
      if (!verifyPose && selectedSubj && aimHand && nowMs - lastDualActionMs > 1800) {
        // Open-palm projection triggers Kamar-Taj / Quantum Sling Ring portal + Gemini Decision confirmation
        if (aimHand.isOpenPalm && !aimHand.isPinching) {
          dualPortalHoldSec += dtSec;
          if (dualPortalHoldSec > 0.65) {
            dualPortalHoldSec = 0;
            lastDualActionMs = nowMs;
            audio.playRelicTransfer();
            backSelectionScene.triggerIntention(
              'portal',
              selectedSubj,
              videoEl,
              aspect,
              CAMERA_VERTICAL_FOV,
              dpr,
            );
            void dispatchDecision(
              'subject_action',
              aimHand,
              extractorFrame,
              0,
              0,
              undefined,
              selectedSubj.label,
            );
          }
        } else {
          dualPortalHoldSec = Math.max(0, dualPortalHoldSec - dtSec * 2);
        }

        // Pulling pinched hand briskly toward camera (+Z velocity) extracts/transfers relic from selected subject
        if (aimHand.isPinching && aimHand.palmVelocity.z > 0.34) {
          lastDualActionMs = nowMs;
          audio.playRelicTransfer();
          backSelectionScene.triggerIntention(
            'transfer',
            selectedSubj,
            videoEl,
            aspect,
            CAMERA_VERTICAL_FOV,
            dpr,
          );
          void dispatchDecision(
            'subject_action',
            aimHand,
            extractorFrame,
            0,
            0,
            undefined,
            selectedSubj.label,
          );
        }
      } else {
        dualPortalHoldSec = 0;
      }

      const fxState = backSelectionScene.updateEffects(
        animDtSec,
        elapsedSec,
        aimHand?.palmCenter ?? null,
        dpr,
      );
      if (fxState.transferArrived) {
        spawnSpatialRelic();
      }
    }

    // 7. Update Invisible Foreground Hand Depth Occluder + Stencil Contact AO Shadow
    handOccluder.update(extractorFrame, dtSec);

    if (extractorFrame) {
      const holdingStone = stoneInteraction.getHeldStoneId();
      const holdingRelic = relicPhysics
        .getRelics()
        .some((r) => r.state === 'TRANSFERRING' || r.state === 'HELD_LEFT');
      if (holdingStone || holdingRelic || extractorFrame.isPinching) {
        const pinchPt = extractorFrame.pinchPoint;
        pinchSparkGroup.visible = true;
        pinchSparkGroup.position.set(pinchPt.x, pinchPt.y, pinchPt.z);
        const colHex = holdingStone ? STONE_COLOR_MAP[holdingStone] : 0x38bdf8;
        pinchHaloMat.color.setHex(colHex);
        pinchCoreMat.color.setHex(holdingStone ? 0xffffff : 0xbef2ff);
        const pulse = 1 + Math.sin(elapsedSec * 9) * 0.16;
        pinchSparkGroup.scale.setScalar(pulse);
      } else {
        pinchSparkGroup.visible = false;
      }
    } else {
      pinchSparkGroup.visible = false;
    }

    // 8. Advance Stone Extraction / Mid-Air Placement + Infinity Stone Rendering + Nanobots + Wrist Arc
    const stoneEvents = stoneInteraction.step(
      dtSec,
      lastSocketPositions,
      extractorFrame,
      assemblyProgress > 0.78 && sequenceReady,
    );
    gauntletRig.setHoveredStone(stoneInteraction.getHoveredStoneId());

    for (const ev of stoneEvents) {
      if (ev.type === 'extracted') {
        audio.playRelicTransfer();
        infinityStones.triggerSurgeFlash(ev.stoneId, 1.35);
      } else if (ev.type === 'placed_in_air') {
        audio.playStoneLock(ev.stoneId);
      } else if (ev.type === 'picked_up') {
        audio.playRelicTransfer();
      } else if (ev.type === 're_docked') {
        audio.playStoneLock(ev.stoneId);
        infinityStones.triggerSurgeFlash(ev.stoneId, 1.15);
      }
    }

    const stoneFrame = infinityStones.update(
      animDtSec,
      elapsedSec,
      assemblyProgress,
      dominantStone,
      snapCharge,
      stoneInteraction.getAllStones(),
      (stone) => audio.playStoneLock(stone.id),
    );
    sequenceReady = stoneFrame.sequenceReady;
    lockedStonesCount = Math.min(stoneFrame.lockedCount, stoneInteraction.getLockedCount());

    nanoSwarm.update(
      elapsedSec,
      assemblyProgress,
      stoneFrame.totalEnergy,
      gauntletRig.uniforms.uDominantColor.value,
      dpr,
    );

    wristArc.update(
      elapsedSec,
      assemblyProgress,
      dominantStone,
      snapCharge,
      gauntletFrame?.depthCm ?? 50,
      latestBlipScoreNorm,
    );

    // 9. Advance Spatial Relics + Two-Hand Handoff + Blip Dust Disintegration
    const relicEvents = relicPhysics.step(dtSec, currentRight, currentLeft);
    for (const ev of relicEvents) {
      if (ev.type === 'transferred') {
        audio.playRelicTransfer();
        void dispatchDecision('handoff', currentRight, currentLeft);
      }
    }

    relicScene.sync(relicPhysics.getRelics(), elapsedSec);
    const { flashIntensity } = blipSystem.update(animDtSec, elapsedSec, dpr);

    // 10. Render WebGL2 scene (renderOrder 0 depth occluder masks renderOrder 2 gauntlet; 2.5 stencil contact AO)
    renderer.render(scene, camera);

    // Throttle React snapshot sync to <= 8Hz
    if (nowMs - lastStoreSyncMs > 125 || flashIntensity > 0.02) {
      lastStoreSyncMs = nowMs;
      store.patch({
        rightHandTracked: currentRight !== null,
        leftHandTracked: currentLeft !== null,
        assemblyProgress: Number(assemblyProgress.toFixed(2)),
        stonesLocked: lockedStonesCount,
        dominantStone,
        activeRelics: relicPhysics.getActiveCount(),
        blipFlashOpacity: Number(flashIntensity.toFixed(3)),
      });
    }

    if (isSoftwareGl) {
      afterDraw(tick);
    } else {
      frameId = requestAnimationFrame(tick);
    }
  };

  if (isSoftwareGl) {
    frameId = window.setTimeout(tick, 10);
  } else {
    frameId = requestAnimationFrame(tick);
  }

  return {
    enableCamera,
    switchCameraMode,
    triggerManualSnap: () => {
      const activeG = gauntletSide === 'Left' ? prevLeftFrame : prevRightFrame;
      const activeO = gauntletSide === 'Left' ? prevRightFrame : prevLeftFrame;
      const origin = activeG
        ? v3.lerp(activeG.worldPoints[4], activeG.worldPoints[12], 0.5)
        : { x: 0.02, y: 0.04, z: -0.42 };
      executeSnapBlip(origin, 2.8, 1.6, activeG, activeO);
    },
    triggerManualSpawn: () => spawnSpatialRelic(),
    replayAssembly: () => {
      assemblyProgress = 0;
      assemblyAudioPlayed = false;
      sequenceReady = false;
      infinityStones.resetSequence();
      stoneInteraction.resetAllLocked();
    },
    dispose: () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      window.clearTimeout(errorClearTimer);
      window.removeEventListener('resize', resize);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      delete window.__GAUNTLET_VERIFY__;

      cameraManager.stopAll(videoEl, trackerVideoEl);
      backSceneDetector.dispose();
      backSelectionScene.dispose();
      scene.remove(verifyBackMesh);
      verifyBackGeo.dispose();
      verifyBackMat.dispose();
      verifyBackTex.dispose();

      tracker.dispose();
      audio.dispose();
      wristArc.dispose();
      infinityStones.dispose();
      nanoSwarm.dispose();
      relicScene.dispose();
      blipSystem.dispose();
      handOccluder.dispose();
      pinchCoreGeo.dispose();
      pinchCoreMat.dispose();
      pinchHaloGeo.dispose();
      pinchHaloMat.dispose();
      scene.remove(pinchSparkGroup);
      gauntletRig.dispose();
      textures.dispose();
      envRenderTarget.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === canvasHostEl) {
        canvasHostEl.removeChild(renderer.domElement);
      }
    },
  };
}
