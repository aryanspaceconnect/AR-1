import * as THREE from 'three';
import type { SubjectIntentAction } from '../services/decisionTypes';
import type { BackSceneSubject, NormalizedBox } from '../vision/backSceneDetector';
import { clamp, type Vec3 } from '../vision/handKinematics';
import type { ProceduralTexturePack } from './proceduralTextures';

const TARGET_DEPTH_M = 0.85;

interface ActiveDissolveEffect {
  group: THREE.Group;
  backdropMesh: THREE.Mesh;
  cutoutMesh: THREE.Mesh;
  backdropMat: THREE.MeshBasicMaterial;
  cutoutMat: THREE.ShaderMaterial;
  particles: THREE.Points;
  particleGeo: THREE.BufferGeometry;
  particleMat: THREE.ShaderMaterial;
  cutoutTex: THREE.CanvasTexture;
  backdropTex: THREE.CanvasTexture;
  ageSec: number;
  durationSec: number;
}

interface ActiveTransferEffect {
  orb: THREE.Mesh;
  orbMat: THREE.MeshBasicMaterial;
  trailLine: THREE.Line;
  trailGeo: THREE.BufferGeometry;
  trailMat: THREE.LineBasicMaterial;
  startPos: THREE.Vector3;
  ageSec: number;
  durationSec: number;
  completed: boolean;
}

interface ActivePortalEffect {
  group: THREE.Group;
  ringMesh: THREE.Mesh;
  ringMat: THREE.ShaderMaterial;
  sparks: THREE.Points;
  sparkGeo: THREE.BufferGeometry;
  sparkMat: THREE.ShaderMaterial;
  ageSec: number;
  durationSec: number;
  maxRadius: number;
}

export interface BackSelectionScene {
  root: THREE.Group;
  setActive: (active: boolean) => void;
  getSelectedSubject: () => BackSceneSubject | null;
  clearSelection: () => void;
  updateSubjects: (
    subjects: BackSceneSubject[],
    aimNorm: { x: number; y: number } | null,
    isPinchOrGrab: boolean,
    viewportAspect: number,
    vFovDeg: number,
    elapsedSec: number,
  ) => { newlySelected: BackSceneSubject | null; hovered: BackSceneSubject | null };
  triggerIntention: (
    action: SubjectIntentAction,
    subject: BackSceneSubject,
    sourceEl: HTMLVideoElement | HTMLCanvasElement | null,
    viewportAspect: number,
    vFovDeg: number,
    pixelRatio: number,
  ) => void;
  updateEffects: (
    dtSec: number,
    elapsedSec: number,
    handWorldTarget: Vec3 | null,
    pixelRatio: number,
  ) => { transferArrived: boolean };
  dispose: () => void;
}

function normToWorldAtDepth(
  nx: number,
  ny: number,
  depthM: number,
  aspect: number,
  vFovDeg: number,
): THREE.Vector3 {
  const halfH = Math.tan(((vFovDeg * Math.PI) / 180) / 2) * depthM;
  const halfW = halfH * aspect;
  const ndcX = nx * 2 - 1;
  const ndcY = 1 - ny * 2;
  return new THREE.Vector3(ndcX * halfW, ndcY * halfH, -depthM);
}

function boxToWorldRect(
  box: NormalizedBox,
  depthM: number,
  aspect: number,
  vFovDeg: number,
): { center: THREE.Vector3; width: number; height: number } {
  const tl = normToWorldAtDepth(box.x, box.y, depthM, aspect, vFovDeg);
  const br = normToWorldAtDepth(box.x + box.w, box.y + box.h, depthM, aspect, vFovDeg);
  return {
    center: new THREE.Vector3((tl.x + br.x) * 0.5, (tl.y + br.y) * 0.5, -depthM),
    width: Math.abs(br.x - tl.x),
    height: Math.abs(tl.y - br.y),
  };
}

function createCornerBracketGeometry(): THREE.BufferGeometry {
  // 4 L-shaped bracket corners in unit [-0.5..0.5] square
  const c = 0.5;
  const leg = 0.18;
  const pts: number[] = [
    // Top-left
    -c, c - leg, 0,  -c, c, 0,   -c, c, 0,  -c + leg, c, 0,
    // Top-right
    c - leg, c, 0,   c, c, 0,    c, c, 0,   c, c - leg, 0,
    // Bottom-right
    c, -c + leg, 0,  c, -c, 0,   c, -c, 0,  c - leg, -c, 0,
    // Bottom-left
    -c + leg, -c, 0, -c, -c, 0,  -c, -c, 0, -c, -c + leg, 0,
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return geo;
}

export function createBackSelectionScene(
  scene: THREE.Scene,
  textures: ProceduralTexturePack,
): BackSelectionScene {
  const root = new THREE.Group();
  root.name = 'DualCamBackSelectionScene';
  root.visible = false;
  scene.add(root);

  // 1. Index Aim Cursor Ring (shown cleanly in Dual-Cam mode when front hand aims)
  const cursorGroup = new THREE.Group();
  cursorGroup.visible = false;
  root.add(cursorGroup);

  const cursorOuterGeo = new THREE.RingGeometry(0.017, 0.021, 32);
  const cursorOuterMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.85,
    side: THREE.DoubleSide,
    depthTest: true,
    depthWrite: false,
  });
  const cursorInnerGeo = new THREE.CircleGeometry(0.0045, 16);
  const cursorInnerMat = new THREE.MeshBasicMaterial({
    color: 0xffd56b,
    transparent: true,
    opacity: 0.95,
    depthTest: true,
    depthWrite: false,
  });
  const cursorOuter = new THREE.Mesh(cursorOuterGeo, cursorOuterMat);
  const cursorInner = new THREE.Mesh(cursorInnerGeo, cursorInnerMat);
  cursorOuter.renderOrder = 1.7;
  cursorInner.renderOrder = 1.7;
  cursorGroup.add(cursorOuter, cursorInner);

  // 2. Corner Brackets for hovered / locked subject
  const bracketGeo = createCornerBracketGeometry();
  const hoverBracketMat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.72,
    depthTest: true,
    depthWrite: false,
  });
  const hoverBrackets = new THREE.LineSegments(bracketGeo, hoverBracketMat);
  hoverBrackets.visible = false;
  hoverBrackets.renderOrder = 1.5;
  root.add(hoverBrackets);

  const lockBracketMat = new THREE.LineBasicMaterial({
    color: 0xfbbf24,
    transparent: true,
    opacity: 0.96,
    depthTest: true,
    depthWrite: false,
  });
  const lockBrackets = new THREE.LineSegments(bracketGeo, lockBracketMat);
  lockBrackets.visible = false;
  lockBrackets.renderOrder = 1.5;
  root.add(lockBrackets);

  let active = false;
  let hoveredSubject: BackSceneSubject | null = null;
  let selectedSubject: BackSceneSubject | null = null;
  let wasGrabbing = false;

  const dissolves: ActiveDissolveEffect[] = [];
  const transfers: ActiveTransferEffect[] = [];
  const portals: ActivePortalEffect[] = [];

  const captureCropTextures = (
    box: NormalizedBox,
    sourceEl: HTMLVideoElement | HTMLCanvasElement | null,
  ): { cutoutTex: THREE.CanvasTexture; backdropTex: THREE.CanvasTexture; sampleData: Uint8ClampedArray | null } => {
    const w = 160;
    const h = 224;
    const cutCanvas = document.createElement('canvas');
    cutCanvas.width = w;
    cutCanvas.height = h;
    const cutCtx = cutCanvas.getContext('2d')!;

    const bgCanvas = document.createElement('canvas');
    bgCanvas.width = 64;
    bgCanvas.height = 96;
    const bgCtx = bgCanvas.getContext('2d')!;

    let sampleData: Uint8ClampedArray | null = null;

    const srcW =
      sourceEl instanceof HTMLVideoElement
        ? sourceEl.videoWidth
        : sourceEl instanceof HTMLCanvasElement
          ? sourceEl.width
          : 0;
    const srcH =
      sourceEl instanceof HTMLVideoElement
        ? sourceEl.videoHeight
        : sourceEl instanceof HTMLCanvasElement
          ? sourceEl.height
          : 0;

    if (sourceEl && srcW > 0 && srcH > 0) {
      const sx = clamp(box.x * srcW, 0, srcW - 4);
      const sy = clamp(box.y * srcH, 0, srcH - 4);
      const sw = clamp(box.w * srcW, 4, srcW - sx);
      const sh = clamp(box.h * srcH, 4, srcH - sy);

      cutCtx.drawImage(sourceEl, sx, sy, sw, sh, 0, 0, w, h);
      sampleData = cutCtx.getImageData(0, 0, w, h).data;

      // Sample side strips adjacent to subject to synthesize a realistic blurred inpaint backdrop
      const stripW = Math.max(4, Math.min(28, sw * 0.18));
      const leftStripX = Math.max(0, sx - stripW);
      const rightStripX = Math.min(srcW - stripW, sx + sw);
      bgCtx.filter = 'blur(8px)';
      bgCtx.drawImage(sourceEl, leftStripX, sy, stripW, sh, 0, 0, bgCanvas.width * 0.55, bgCanvas.height);
      bgCtx.drawImage(
        sourceEl,
        rightStripX,
        sy,
        stripW,
        sh,
        bgCanvas.width * 0.45,
        0,
        bgCanvas.width * 0.55,
        bgCanvas.height,
      );
      bgCtx.filter = 'none';
    } else {
      const grad = cutCtx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, '#5a6578');
      grad.addColorStop(1, '#262d38');
      cutCtx.fillStyle = grad;
      cutCtx.fillRect(0, 0, w, h);

      bgCtx.fillStyle = '#1b212c';
      bgCtx.fillRect(0, 0, bgCanvas.width, bgCanvas.height);
    }

    const cutoutTex = new THREE.CanvasTexture(cutCanvas);
    cutoutTex.colorSpace = THREE.SRGBColorSpace;
    const backdropTex = new THREE.CanvasTexture(bgCanvas);
    backdropTex.colorSpace = THREE.SRGBColorSpace;

    return { cutoutTex, backdropTex, sampleData };
  };

  const spawnDissolve = (
    subject: BackSceneSubject,
    sourceEl: HTMLVideoElement | HTMLCanvasElement | null,
    aspect: number,
    vFovDeg: number,
    pixelRatio: number,
  ) => {
    const rect = boxToWorldRect(subject.box, TARGET_DEPTH_M, aspect, vFovDeg);
    const { cutoutTex, backdropTex, sampleData } = captureCropTextures(subject.box, sourceEl);

    const effectGroup = new THREE.Group();
    effectGroup.position.copy(rect.center);
    root.add(effectGroup);

    // 1. Soft edge-interpolated inpaint patch smoothly covering subject cutout as they vanish
    const planeGeo = new THREE.PlaneGeometry(rect.width, rect.height, 1, 1);
    const backdropMat = new THREE.MeshBasicMaterial({
      map: backdropTex,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      depthTest: true,
    });
    const backdropMesh = new THREE.Mesh(planeGeo, backdropMat);
    backdropMesh.renderOrder = 1.1;
    effectGroup.add(backdropMesh);

    // 2. Pixel-sampled Subject Cutout Shader with organic ember-to-ash dissolve sweep
    const cutoutMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: cutoutTex },
        uDissolve: { value: 0.0 },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform sampler2D uMap;
        uniform float uDissolve;
        varying vec2 vUv;

        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float noise2(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash21(i);
          float b = hash21(i + vec2(1.0, 0.0));
          float c = hash21(i + vec2(0.0, 1.0));
          float d = hash21(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        void main() {
          vec4 tex = texture2D(uMap, vUv);
          vec2 centered = (vUv - 0.5) * vec2(2.0, 1.75);
          float ovalMask = 1.0 - smoothstep(0.68, 1.02, length(centered));

          float n = noise2(vUv * 11.5) * 0.65 + noise2(vUv * 26.0) * 0.35;
          float threshold = clamp(uDissolve * 1.28 - (1.0 - vUv.y) * 0.22, 0.0, 1.25);

          float diff = n - threshold;
          if (diff < 0.0 || ovalMask < 0.02) discard;

          // Incandescent ember rim along the active disintegration wavefront
          float emberEdge = 1.0 - smoothstep(0.0, 0.11, diff);
          vec3 emberColor = vec3(1.0, 0.58, 0.14);
          vec3 col = mix(tex.rgb, emberColor * 1.55, emberEdge * step(0.02, uDissolve));
          gl_FragColor = vec4(col, ovalMask);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: true,
    });
    const cutoutMesh = new THREE.Mesh(planeGeo, cutoutMat);
    cutoutMesh.position.z = 0.002;
    cutoutMesh.renderOrder = 1.2;
    effectGroup.add(cutoutMesh);

    // 3. 2,200 Color-Sampled Subject Ash Particles bursting in wind shear
    const count = 2200;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const seeds = new Float32Array(count * 3);
    const delays = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      const u = Math.random();
      const v = Math.random();
      positions[i * 3] = (u - 0.5) * rect.width * 0.78;
      positions[i * 3 + 1] = (v - 0.5) * rect.height * 0.88;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 0.04;

      if (sampleData) {
        const px = Math.min(159, Math.floor(u * 160));
        const py = Math.min(223, Math.floor((1 - v) * 224));
        const idx = (py * 160 + px) * 4;
        colors[i * 3] = sampleData[idx] / 255;
        colors[i * 3 + 1] = sampleData[idx + 1] / 255;
        colors[i * 3 + 2] = sampleData[idx + 2] / 255;
      } else {
        colors[i * 3] = 0.6;
        colors[i * 3 + 1] = 0.62;
        colors[i * 3 + 2] = 0.68;
      }

      seeds[i * 3] = Math.random() * 2 - 1;
      seeds[i * 3 + 1] = Math.random() * 2 - 1;
      seeds[i * 3 + 2] = Math.random() * 2 - 1;
      delays[i] = (1 - v) * 0.45 + Math.random() * 0.55;
    }

    const particleGeo = new THREE.BufferGeometry();
    particleGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    particleGeo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    particleGeo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 3));
    particleGeo.setAttribute('aDelay', new THREE.BufferAttribute(delays, 1));

    const particleMat = new THREE.ShaderMaterial({
      uniforms: {
        uAge: { value: 0 },
        uPixelRatio: { value: pixelRatio },
        uSprite: { value: textures.ashFlakeSprite },
      },
      vertexShader: `
        uniform float uAge;
        uniform float uPixelRatio;
        attribute vec3 aColor;
        attribute vec3 aSeed;
        attribute float aDelay;
        varying float vAlpha;
        varying float vEmber;
        varying vec3 vColor;

        void main() {
          float t = max(0.0, uAge - aDelay);
          vColor = aColor;
          vEmber = exp(-t * 2.2) * step(0.001, t);

          vec3 curl = vec3(
            sin(position.y * 12.0 + t * 4.0 + aSeed.x * 5.0),
            cos(position.x * 11.0 + t * 3.5 + aSeed.y * 5.0),
            sin((position.x + position.y) * 9.0 + aSeed.z * 4.0)
          );
          vec3 wind = vec3(0.24, 0.22, -0.08) * pow(t, 1.3);
          vec3 displaced = position + wind + curl * t * 0.14;

          vAlpha = clamp(step(0.001, t) * (1.0 - smoothstep(1.1, 2.3, t)), 0.0, 1.0);

          vec4 mv = modelViewMatrix * vec4(displaced, 1.0);
          gl_PointSize = clamp((16.0 * uPixelRatio) / max(-mv.z, 0.2), 2.0, 20.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        uniform sampler2D uSprite;
        varying float vAlpha;
        varying float vEmber;
        varying vec3 vColor;
        void main() {
          vec4 sp = texture2D(uSprite, gl_PointCoord);
          float a = sp.a * vAlpha;
          if (a < 0.02) discard;
          vec3 ashCol = mix(vColor * 0.72, vec3(0.45, 0.44, 0.42), 0.55);
          vec3 ember = vec3(1.0, 0.62, 0.18) * 1.4;
          gl_FragColor = vec4(mix(ashCol, ember, vEmber), a);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: true,
    });

    const particles = new THREE.Points(particleGeo, particleMat);
    particles.renderOrder = 1.4;
    effectGroup.add(particles);

    dissolves.push({
      group: effectGroup,
      backdropMesh,
      cutoutMesh,
      backdropMat,
      cutoutMat,
      particles,
      particleGeo,
      particleMat,
      cutoutTex,
      backdropTex,
      ageSec: 0,
      durationSec: 3.1,
    });
  };

  const spawnTransfer = (
    subject: BackSceneSubject,
    aspect: number,
    vFovDeg: number,
  ) => {
    const rect = boxToWorldRect(subject.box, TARGET_DEPTH_M, aspect, vFovDeg);
    const orbGeo = new THREE.SphereGeometry(0.022, 16, 16);
    const orbMat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthTest: false,
    });
    const orb = new THREE.Mesh(orbGeo, orbMat);
    orb.position.copy(rect.center);
    orb.renderOrder = 4.2;
    root.add(orb);

    const trailPts = Array.from({ length: 16 }, () => rect.center.clone());
    const trailGeo = new THREE.BufferGeometry().setFromPoints(trailPts);
    const trailMat = new THREE.LineBasicMaterial({
      color: 0xfde047,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
    });
    const trailLine = new THREE.Line(trailGeo, trailMat);
    trailLine.renderOrder = 4.1;
    root.add(trailLine);

    transfers.push({
      orb,
      orbMat,
      trailLine,
      trailGeo,
      trailMat,
      startPos: rect.center.clone(),
      ageSec: 0,
      durationSec: 0.85,
      completed: false,
    });
  };

  const spawnPortal = (
    subject: BackSceneSubject,
    aspect: number,
    vFovDeg: number,
    pixelRatio: number,
  ) => {
    const rect = boxToWorldRect(subject.box, TARGET_DEPTH_M, aspect, vFovDeg);
    const maxRadius = clamp(Math.max(rect.width, rect.height) * 0.56, 0.14, 0.42);

    const pGroup = new THREE.Group();
    pGroup.position.copy(rect.center);
    root.add(pGroup);

    // Kamar-Taj / Quantum Sling Ring swirling fiery vortex ring
    const ringGeo = new THREE.RingGeometry(0.55, 1.0, 64, 4);
    const ringMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uOpen: { value: 0 },
      },
      vertexShader: `
        varying vec2 vPos;
        void main() {
          vPos = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform float uOpen;
        varying vec2 vPos;
        void main() {
          float r = length(vPos);
          float angle = atan(vPos.y, vPos.x);
          float streaks = 0.55 + 0.45 * sin(angle * 16.0 - uTime * 14.0 + r * 12.0);
          float streaks2 = 0.5 + 0.5 * cos(angle * 24.0 + uTime * 19.0);
          float coreBand = exp(-pow((r - 0.78) * 6.5, 2.0));
          float alpha = coreBand * (0.6 + 0.4 * streaks * streaks2) * uOpen;
          if (alpha < 0.02) discard;
          vec3 col = mix(vec3(1.0, 0.36, 0.04), vec3(1.0, 0.88, 0.42), coreBand * streaks);
          gl_FragColor = vec4(col * 1.9, alpha);
        }
      `,
      transparent: true,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
    });
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.renderOrder = 1.2;
    pGroup.add(ringMesh);

    const sparkCount = 420;
    const sparkPos = new Float32Array(sparkCount * 3);
    const sparkMeta = new Float32Array(sparkCount * 3); // [angle, radiusOffset, speed]
    for (let i = 0; i < sparkCount; i++) {
      sparkMeta[i * 3] = Math.random() * Math.PI * 2;
      sparkMeta[i * 3 + 1] = 0.72 + Math.random() * 0.48;
      sparkMeta[i * 3 + 2] = 3.5 + Math.random() * 5.5;
    }
    const sparkGeo = new THREE.BufferGeometry();
    sparkGeo.setAttribute('position', new THREE.BufferAttribute(sparkPos, 3));
    sparkGeo.setAttribute('aMeta', new THREE.BufferAttribute(sparkMeta, 3));

    const sparkMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uOpen: { value: 0 },
        uPixelRatio: { value: pixelRatio },
      },
      vertexShader: `
        uniform float uTime;
        uniform float uOpen;
        uniform float uPixelRatio;
        attribute vec3 aMeta;
        varying float vAlpha;

        void main() {
          float ang = aMeta.x + uTime * aMeta.z;
          float rad = aMeta.y * uOpen;
          float tangentOut = fract(uTime * aMeta.z * 0.25 + aMeta.x) * 0.22;
          vec2 tang = vec2(-sin(ang), cos(ang));
          vec3 p = vec3(cos(ang) * rad + tang.x * tangentOut, sin(ang) * rad + tang.y * tangentOut, 0.01);
          vAlpha = (1.0 - tangentOut * 3.8) * uOpen;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_PointSize = clamp((14.0 * uPixelRatio) / max(-mv.z, 0.2), 1.5, 14.0);
          gl_Position = projectionMatrix * mv;
        }
      `,
      fragmentShader: `
        varying float vAlpha;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = length(c);
          if (d > 0.5) discard;
          float glow = pow(1.0 - d * 2.0, 2.0);
          gl_FragColor = vec4(vec3(1.0, 0.72, 0.22) * 1.8, glow * vAlpha);
        }
      `,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      depthTest: true,
    });

    const sparks = new THREE.Points(sparkGeo, sparkMat);
    sparks.renderOrder = 1.3;
    pGroup.add(sparks);

    portals.push({
      group: pGroup,
      ringMesh,
      ringMat,
      sparks,
      sparkGeo,
      sparkMat,
      ageSec: 0,
      durationSec: 4.5,
      maxRadius,
    });
  };

  const setActive = (val: boolean) => {
    active = val;
    root.visible = val;
    if (!val) {
      cursorGroup.visible = false;
      hoverBrackets.visible = false;
      lockBrackets.visible = false;
      hoveredSubject = null;
      selectedSubject = null;
    }
  };

  const updateSubjects = (
    subjects: BackSceneSubject[],
    aimNorm: { x: number; y: number } | null,
    isPinchOrGrab: boolean,
    viewportAspect: number,
    vFovDeg: number,
    elapsedSec: number,
  ): { newlySelected: BackSceneSubject | null; hovered: BackSceneSubject | null } => {
    if (!active) return { newlySelected: null, hovered: null };

    // Update Index Aim Cursor
    if (aimNorm) {
      const worldAim = normToWorldAtDepth(aimNorm.x, aimNorm.y, TARGET_DEPTH_M, viewportAspect, vFovDeg);
      cursorGroup.visible = true;
      cursorGroup.position.copy(worldAim);
      cursorOuter.rotation.z = elapsedSec * 1.8;
      cursorOuterMat.color.setHex(isPinchOrGrab ? 0xfbbf24 : 0x38bdf8);
    } else {
      cursorGroup.visible = false;
    }

    // Match hovered subject by checking if aimNorm falls inside or closest to subject bbox
    hoveredSubject = null;
    if (aimNorm && subjects.length > 0) {
      let bestDist = Infinity;
      for (const subj of subjects) {
        const b = subj.box;
        const pad = 0.05;
        const inside =
          aimNorm.x >= b.x - pad &&
          aimNorm.x <= b.x + b.w + pad &&
          aimNorm.y >= b.y - pad &&
          aimNorm.y <= b.y + b.h + pad;
        const dist = Math.hypot(aimNorm.x - b.cx, aimNorm.y - b.cy);
        if (inside && dist < bestDist) {
          bestDist = dist;
          hoveredSubject = subj;
        }
      }
    }

    // Update hover bracket
    if (hoveredSubject && hoveredSubject.id !== selectedSubject?.id) {
      const r = boxToWorldRect(hoveredSubject.box, TARGET_DEPTH_M, viewportAspect, vFovDeg);
      hoverBrackets.visible = true;
      hoverBrackets.position.copy(r.center);
      hoverBrackets.scale.set(r.width, r.height, 1);
    } else {
      hoverBrackets.visible = false;
    }

    // Pinching while hovering locks onto that subject
    let newlySelected: BackSceneSubject | null = null;
    const pinchEdge = isPinchOrGrab && !wasGrabbing;
    wasGrabbing = isPinchOrGrab;

    if (pinchEdge && hoveredSubject) {
      selectedSubject = hoveredSubject;
      newlySelected = selectedSubject;
    } else if (selectedSubject) {
      // Refresh bounding box smoothly if same label/nearest match stays in rear frame
      const updated = subjects.find((s) => s.id === selectedSubject?.id)
        ?? subjects.find((s) => s.label === selectedSubject?.label);
      if (updated) {
        selectedSubject = updated;
      }
    }

    if (selectedSubject) {
      const r = boxToWorldRect(selectedSubject.box, TARGET_DEPTH_M, viewportAspect, vFovDeg);
      const pulse = 1 + Math.sin(elapsedSec * 5.2) * 0.025;
      lockBrackets.visible = true;
      lockBrackets.position.copy(r.center);
      lockBrackets.scale.set(r.width * pulse, r.height * pulse, 1);
    } else {
      lockBrackets.visible = false;
    }

    return { newlySelected, hovered: hoveredSubject };
  };

  const triggerIntention = (
    action: SubjectIntentAction,
    subject: BackSceneSubject,
    sourceEl: HTMLVideoElement | HTMLCanvasElement | null,
    viewportAspect: number,
    vFovDeg: number,
    pixelRatio: number,
  ) => {
    if (action === 'disintegrate') {
      spawnDissolve(subject, sourceEl, viewportAspect, vFovDeg, pixelRatio);
      selectedSubject = null;
      lockBrackets.visible = false;
    } else if (action === 'transfer') {
      spawnTransfer(subject, viewportAspect, vFovDeg);
    } else if (action === 'portal') {
      spawnPortal(subject, viewportAspect, vFovDeg, pixelRatio);
    }
  };

  const updateEffects = (
    dtSec: number,
    elapsedSec: number,
    handWorldTarget: Vec3 | null,
    pixelRatio: number,
  ): { transferArrived: boolean } => {
    let transferArrived = false;

    // 1. Update Blip subject dissolves
    for (let i = dissolves.length - 1; i >= 0; i--) {
      const d = dissolves[i];
      d.ageSec += dtSec;
      const t = d.ageSec / d.durationSec;
      d.cutoutMat.uniforms.uDissolve.value = clamp(d.ageSec / 1.45, 0, 1);
      d.backdropMat.opacity = clamp(1 - Math.max(0, (d.ageSec - 1.7) / 1.4), 0, 0.92);
      d.particleMat.uniforms.uAge.value = d.ageSec;
      d.particleMat.uniforms.uPixelRatio.value = pixelRatio;

      if (t >= 1) {
        root.remove(d.group);
        d.backdropMesh.geometry.dispose();
        d.backdropMat.dispose();
        d.cutoutMat.dispose();
        d.particleGeo.dispose();
        d.particleMat.dispose();
        d.cutoutTex.dispose();
        d.backdropTex.dispose();
        dissolves.splice(i, 1);
      }
    }

    // 2. Update Cosmic Energy Transfers
    const targetV = handWorldTarget
      ? new THREE.Vector3(handWorldTarget.x, handWorldTarget.y, handWorldTarget.z)
      : new THREE.Vector3(0, -0.05, -0.4);

    for (let i = transfers.length - 1; i >= 0; i--) {
      const tr = transfers[i];
      tr.ageSec += dtSec;
      const p = clamp(tr.ageSec / tr.durationSec, 0, 1);
      const eased = p * p * (3 - 2 * p);

      const cur = new THREE.Vector3().lerpVectors(tr.startPos, targetV, eased);
      cur.y += Math.sin(eased * Math.PI) * 0.14;
      tr.orb.position.copy(cur);
      tr.orb.scale.setScalar(1 + Math.sin(elapsedSec * 16) * 0.2);

      const attr = tr.trailGeo.getAttribute('position') as THREE.BufferAttribute;
      for (let k = 0; k < 16; k++) {
        const subT = Math.max(0, eased - (k / 15) * 0.35);
        const pt = new THREE.Vector3().lerpVectors(tr.startPos, targetV, subT);
        pt.y += Math.sin(subT * Math.PI) * 0.14;
        attr.setXYZ(k, pt.x, pt.y, pt.z);
      }
      attr.needsUpdate = true;

      if (p >= 1) {
        if (!tr.completed) {
          tr.completed = true;
          transferArrived = true;
        }
        root.remove(tr.orb);
        root.remove(tr.trailLine);
        tr.orb.geometry.dispose();
        tr.orbMat.dispose();
        tr.trailGeo.dispose();
        tr.trailMat.dispose();
        transfers.splice(i, 1);
      }
    }

    // 3. Update Sling Ring Portals
    for (let i = portals.length - 1; i >= 0; i--) {
      const pt = portals[i];
      pt.ageSec += dtSec;
      const openIn = clamp(pt.ageSec / 0.55, 0, 1);
      const fadeOut = clamp((pt.durationSec - pt.ageSec) / 0.75, 0, 1);
      const openScale = openIn * fadeOut;

      pt.group.scale.setScalar(Math.max(0.01, pt.maxRadius * openScale));
      pt.ringMat.uniforms.uTime.value = elapsedSec;
      pt.ringMat.uniforms.uOpen.value = openScale;
      pt.sparkMat.uniforms.uTime.value = elapsedSec;
      pt.sparkMat.uniforms.uOpen.value = openScale;
      pt.sparkMat.uniforms.uPixelRatio.value = pixelRatio;

      if (pt.ageSec >= pt.durationSec) {
        root.remove(pt.group);
        pt.ringMesh.geometry.dispose();
        pt.ringMat.dispose();
        pt.sparkGeo.dispose();
        pt.sparkMat.dispose();
        portals.splice(i, 1);
      }
    }

    return { transferArrived };
  };

  const dispose = () => {
    for (const d of dissolves) {
      root.remove(d.group);
      d.backdropMesh.geometry.dispose();
      d.backdropMat.dispose();
      d.cutoutMat.dispose();
      d.particleGeo.dispose();
      d.particleMat.dispose();
      d.cutoutTex.dispose();
      d.backdropTex.dispose();
    }
    dissolves.length = 0;

    for (const tr of transfers) {
      root.remove(tr.orb);
      root.remove(tr.trailLine);
      tr.orb.geometry.dispose();
      tr.orbMat.dispose();
      tr.trailGeo.dispose();
      tr.trailMat.dispose();
    }
    transfers.length = 0;

    for (const pt of portals) {
      root.remove(pt.group);
      pt.ringMesh.geometry.dispose();
      pt.ringMat.dispose();
      pt.sparkGeo.dispose();
      pt.sparkMat.dispose();
    }
    portals.length = 0;

    cursorOuterGeo.dispose();
    cursorOuterMat.dispose();
    cursorInnerGeo.dispose();
    cursorInnerMat.dispose();
    bracketGeo.dispose();
    hoverBracketMat.dispose();
    lockBracketMat.dispose();
    scene.remove(root);
  };

  return {
    root,
    setActive,
    getSelectedSubject: () => selectedSubject,
    clearSelection: () => {
      selectedSubject = null;
      lockBrackets.visible = false;
    },
    updateSubjects,
    triggerIntention,
    updateEffects,
    dispose,
  };
}
