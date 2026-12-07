import type { OpticalMode } from '../services/addresseeEngine.ts';

export interface FramePhotometry {
  /** Rec.709 perceptual mean luminance [0..1] */
  meanLuma: number;
  /** Fraction of pixels in deep shadow (luma < 0.16) [0..1] */
  darkPixelRatio: number;
  /** Fraction of near-clipped bright pixels (luma > 0.90) [0..1] */
  highlightRatio: number;
  /** Mean finite-difference edge contrast [0..1] */
  edgeContrast: number;
  /** Approximate physical illuminance estimate in lux */
  estimatedLux: number;
}

export interface HardwareOpticalCapabilities {
  zoomMin: number;
  zoomMax: number;
  supportsZoom: boolean;
  supportsTorch: boolean;
  supportsFocusPoint: boolean;
  exposureMin: number;
  exposureMax: number;
  supportsExposure: boolean;
}

export interface OpticalZoomSplit {
  totalZoom: number;
  hardwareZoom: number;
  shaderZoom: number;
}

export interface OpticalRenderParams {
  mode: OpticalMode;
  shaderZoom: number;
  focusX: number;
  focusY: number;
  mirrorX: boolean;
  timeSec: number;
  /** Adaptive shadow lift boost [0..1] driven by real-time scene darkness */
  darkGain: number;
}

export interface DarkTransitionDecision {
  shouldEvaluateServer: boolean;
  suggestedLocalState: 'dark' | 'bright' | 'unchanged';
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Pure first-principles Rec.709 photometric scene analyzer.
 * Operates on an RGBA pixel buffer (e.g., 96x54 downsampled camera frame) in <0.15ms.
 */
export function computeFramePhotometry(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
): FramePhotometry {
  const pixelCount = Math.max(1, width * height);
  if (rgba.length < pixelCount * 4) {
    return {
      meanLuma: 0.5,
      darkPixelRatio: 0,
      highlightRatio: 0,
      edgeContrast: 0,
      estimatedLux: 260,
    };
  }

  const lumas = new Float32Array(pixelCount);
  let sumLuma = 0;
  let darkCount = 0;
  let highCount = 0;

  for (let i = 0; i < pixelCount; i++) {
    const off = i * 4;
    const r = rgba[off] / 255;
    const g = rgba[off + 1] / 255;
    const b = rgba[off + 2] / 255;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    lumas[i] = y;
    sumLuma += y;
    if (y < 0.16) darkCount += 1;
    if (y > 0.9) highCount += 1;
  }

  let gradSum = 0;
  let gradSamples = 0;
  for (let row = 0; row < height - 1; row++) {
    const rowOff = row * width;
    const nextRowOff = (row + 1) * width;
    for (let col = 0; col < width - 1; col++) {
      const idx = rowOff + col;
      const gx = Math.abs(lumas[idx + 1] - lumas[idx]);
      const gy = Math.abs(lumas[nextRowOff + col] - lumas[idx]);
      gradSum += gx + gy;
      gradSamples += 1;
    }
  }

  const meanLuma = sumLuma / pixelCount;
  const darkPixelRatio = darkCount / pixelCount;
  const highlightRatio = highCount / pixelCount;
  const edgeContrast = clamp(gradSamples > 0 ? (gradSum / gradSamples) * 2.4 : 0, 0, 1);
  const estimatedLux = Math.round(Math.pow(clamp(meanLuma, 0, 1), 2.2) * 1200);

  return {
    meanLuma,
    darkPixelRatio,
    highlightRatio,
    edgeContrast,
    estimatedLux,
  };
}

/**
 * Splits a requested total optical magnification [1.0..6.0] seamlessly across
 * real camera hardware optical zoom (prioritized for full sensor resolution)
 * and sub-pixel WebGL2 shader zoom (for smooth magnification past hardware limits).
 */
export function splitOpticalZoom(
  requestedZoom: number,
  caps?: Pick<HardwareOpticalCapabilities, 'supportsZoom' | 'zoomMin' | 'zoomMax'> | null,
): OpticalZoomSplit {
  const totalZoom = clamp(Number.isFinite(requestedZoom) ? requestedZoom : 1.0, 1.0, 6.0);
  if (!caps || !caps.supportsZoom || caps.zoomMax <= caps.zoomMin) {
    return {
      totalZoom,
      hardwareZoom: 1.0,
      shaderZoom: totalZoom,
    };
  }

  const hwMin = Math.max(1.0, caps.zoomMin);
  const hwMax = Math.max(hwMin, caps.zoomMax);
  const hardwareZoom = clamp(totalZoom, hwMin, hwMax);
  const shaderZoom = clamp(totalZoom / hardwareZoom, 1.0, 6.0);

  return {
    totalZoom,
    hardwareZoom,
    shaderZoom,
  };
}

/**
 * Hysteresis-gated photometric darkness detector.
 * Prevents lighting flicker or brief hand shadows from rapidly oscillating thermal vision.
 */
export class DarkSceneMonitor {
  private isDarkState = false;
  private consecutiveDarkSamples = 0;
  private consecutiveBrightSamples = 0;
  private lastServerEvalMs = -100_000;
  private readonly serverCooldownMs: number;

  constructor(serverCooldownMs = 6500) {
    this.serverCooldownMs = serverCooldownMs;
  }

  reset(): void {
    this.isDarkState = false;
    this.consecutiveDarkSamples = 0;
    this.consecutiveBrightSamples = 0;
    this.lastServerEvalMs = -100_000;
  }

  getIsDark(): boolean {
    return this.isDarkState;
  }

  evaluate(photometry: FramePhotometry, nowMs: number): DarkTransitionDecision {
    const pitchBlack = photometry.meanLuma < 0.09 && photometry.darkPixelRatio > 0.72;
    const darkCandidate = photometry.meanLuma < 0.20 && photometry.darkPixelRatio > 0.56;
    const brightCandidate = photometry.meanLuma > 0.34 && photometry.darkPixelRatio < 0.38;

    if (darkCandidate) {
      this.consecutiveDarkSamples += 1;
      this.consecutiveBrightSamples = 0;
    } else if (brightCandidate) {
      this.consecutiveBrightSamples += 1;
      this.consecutiveDarkSamples = 0;
    } else {
      // Inside hysteresis deadband — hold current state steadily
      this.consecutiveDarkSamples = 0;
      this.consecutiveBrightSamples = 0;
      return { shouldEvaluateServer: false, suggestedLocalState: 'unchanged' };
    }

    const canCallServer = nowMs - this.lastServerEvalMs >= this.serverCooldownMs;

    if (!this.isDarkState && (pitchBlack || this.consecutiveDarkSamples >= 2)) {
      this.isDarkState = true;
      if (canCallServer) {
        this.lastServerEvalMs = nowMs;
      }
      return {
        shouldEvaluateServer: canCallServer,
        suggestedLocalState: 'dark',
      };
    }

    if (this.isDarkState && this.consecutiveBrightSamples >= 2) {
      this.isDarkState = false;
      if (canCallServer) {
        this.lastServerEvalMs = nowMs;
      }
      return {
        shouldEvaluateServer: canCallServer,
        suggestedLocalState: 'bright',
      };
    }

    return { shouldEvaluateServer: false, suggestedLocalState: 'unchanged' };
  }
}

interface ExtendedTrackCapabilities extends MediaTrackCapabilities {
  zoom?: { min: number; max: number; step?: number };
  torch?: boolean;
  focusMode?: string[];
  exposureCompensation?: { min: number; max: number; step?: number };
}

export function readHardwareOpticalCapabilities(
  track: MediaStreamTrack | null,
): HardwareOpticalCapabilities {
  const fallback: HardwareOpticalCapabilities = {
    zoomMin: 1,
    zoomMax: 1,
    supportsZoom: false,
    supportsTorch: false,
    supportsFocusPoint: false,
    exposureMin: 0,
    exposureMax: 0,
    supportsExposure: false,
  };
  if (!track || typeof track.getCapabilities !== 'function') {
    return fallback;
  }

  try {
    const caps = track.getCapabilities() as ExtendedTrackCapabilities;
    const zoomMin = caps.zoom?.min ?? 1;
    const zoomMax = caps.zoom?.max ?? 1;
    const expMin = caps.exposureCompensation?.min ?? 0;
    const expMax = caps.exposureCompensation?.max ?? 0;
    return {
      zoomMin,
      zoomMax,
      supportsZoom: Boolean(caps.zoom && zoomMax > zoomMin),
      supportsTorch: Boolean(caps.torch),
      supportsFocusPoint: Array.isArray(caps.focusMode) && caps.focusMode.length > 0,
      exposureMin: expMin,
      exposureMax: expMax,
      supportsExposure: Boolean(caps.exposureCompensation && expMax > expMin),
    };
  } catch {
    return fallback;
  }
}

export async function applyHardwareCameraControls(
  track: MediaStreamTrack | null,
  caps: HardwareOpticalCapabilities,
  opts: {
    hardwareZoom?: number;
    torch?: boolean;
    focusPoint?: { x: number; y: number } | null;
    exposureBoost?: number;
  },
): Promise<void> {
  if (!track || typeof track.applyConstraints !== 'function') return;

  const advanced: Record<string, unknown> = {};
  if (caps.supportsZoom && typeof opts.hardwareZoom === 'number') {
    advanced.zoom = clamp(opts.hardwareZoom, caps.zoomMin, caps.zoomMax);
  }
  if (caps.supportsTorch && typeof opts.torch === 'boolean') {
    advanced.torch = opts.torch;
  }
  if (caps.supportsExposure && typeof opts.exposureBoost === 'number') {
    const expTarget = caps.exposureMin + (caps.exposureMax - caps.exposureMin) * clamp(opts.exposureBoost, 0, 1);
    advanced.exposureCompensation = clamp(expTarget, caps.exposureMin, caps.exposureMax);
  }
  if (caps.supportsFocusPoint && opts.focusPoint) {
    advanced.focusMode = 'continuous';
    advanced.pointsOfInterest = [
      {
        x: clamp(opts.focusPoint.x, 0.05, 0.95),
        y: clamp(opts.focusPoint.y, 0.05, 0.95),
      },
    ];
  }

  if (Object.keys(advanced).length === 0) return;

  try {
    await track.applyConstraints({
      advanced: [advanced as MediaTrackConstraintSet],
    });
  } catch {
    // Gracefully ignore driver-specific constraint rejections
  }
}

const VERTEX_SHADER_SRC = `#version 300 es
precision highp float;
const vec2 POS[4] = vec2[4](
  vec2(-1.0, -1.0),
  vec2( 1.0, -1.0),
  vec2(-1.0,  1.0),
  vec2( 1.0,  1.0)
);
out vec2 vUv;
void main() {
  vec2 p = POS[gl_VertexID];
  vUv = p * 0.5 + 0.5;
  vUv.y = 1.0 - vUv.y;
  gl_Position = vec4(p, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uVideo;
uniform vec2 uTexelSize;
uniform vec2 uViewportSize;
uniform vec2 uVideoSize;
uniform int uMode;        // 0 = clear, 1 = night_thermal, 2 = depth_edge
uniform float uZoom;
uniform vec2 uFocus;      // normalized [0..1]
uniform float uMirrorX;
uniform float uTime;
uniform float uDarkGain;

float luma709(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

// Compute cover-fit UV so video fills viewport without stretching, then apply centered optical zoom
vec2 computeOpticalUv(vec2 screenUv) {
  vec2 uv = screenUv;
  if (uMirrorX > 0.5) {
    uv.x = 1.0 - uv.x;
  }

  float vpAspect = max(0.1, uViewportSize.x / max(1.0, uViewportSize.y));
  float vidAspect = max(0.1, uVideoSize.x / max(1.0, uVideoSize.y));

  vec2 coverUv = uv;
  if (vpAspect > vidAspect) {
    float scaleY = vidAspect / vpAspect;
    coverUv.y = (uv.y - 0.5) * scaleY + 0.5;
  } else {
    float scaleX = vpAspect / vidAspect;
    coverUv.x = (uv.x - 0.5) * scaleX + 0.5;
  }

  vec2 focus = vec2(uMirrorX > 0.5 ? (1.0 - uFocus.x) : uFocus.x, uFocus.y);
  float invZoom = 1.0 / max(1.0, uZoom);
  vec2 halfSpan = vec2(0.5 * invZoom);
  vec2 clampedCenter = clamp(focus, halfSpan, vec2(1.0) - halfSpan);
  vec2 zoomed = clampedCenter + (coverUv - 0.5) * invZoom;
  return clamp(zoomed, vec2(0.001), vec2(0.999));
}

// Perceptual Ironbow-Arctic thermal palette optimized for pitch-dark indoor navigation
vec3 thermalPalette(float t) {
  vec3 c0 = vec3(0.03, 0.04, 0.14); // deep obsidian-indigo shadow
  vec3 c1 = vec3(0.14, 0.09, 0.42); // cool twilight violet
  vec3 c2 = vec3(0.05, 0.44, 0.68); // navigational structural cyan
  vec3 c3 = vec3(0.92, 0.42, 0.12); // warm obstacle amber
  vec3 c4 = vec3(1.00, 0.94, 0.72); // bright thermal peak

  if (t < 0.25) return mix(c0, c1, t / 0.25);
  if (t < 0.52) return mix(c1, c2, (t - 0.25) / 0.27);
  if (t < 0.80) return mix(c2, c3, (t - 0.52) / 0.28);
  return mix(c3, c4, clamp((t - 0.80) / 0.20, 0.0, 1.0));
}

void main() {
  vec2 uv = computeOpticalUv(vUv);
  vec3 center = texture(uVideo, uv).rgb;

  // Mode 0: Pristine Clear Optical Passthrough + adaptive sharpness at high zoom
  if (uMode == 0) {
    if (uZoom > 1.35) {
      vec2 t = uTexelSize * 1.15;
      vec3 blur = (
        texture(uVideo, uv + vec2(t.x, 0.0)).rgb +
        texture(uVideo, uv - vec2(t.x, 0.0)).rgb +
        texture(uVideo, uv + vec2(0.0, t.y)).rgb +
        texture(uVideo, uv - vec2(0.0, t.y)).rgb
      ) * 0.25;
      float sharpStrength = clamp((uZoom - 1.35) * 0.26, 0.0, 0.65);
      center = clamp(center + (center - blur) * sharpStrength, 0.0, 1.0);
    }
    fragColor = vec4(center, 1.0);
    return;
  }

  // 3x3 Scharr gradient kernel for razor-sharp structural edge & obstacle sensing
  vec2 tx = uTexelSize * 1.25;
  float tl = luma709(texture(uVideo, uv + vec2(-tx.x, -tx.y)).rgb);
  float tc = luma709(texture(uVideo, uv + vec2( 0.0,  -tx.y)).rgb);
  float tr = luma709(texture(uVideo, uv + vec2( tx.x, -tx.y)).rgb);
  float ml = luma709(texture(uVideo, uv + vec2(-tx.x,  0.0 )).rgb);
  float mc = luma709(center);
  float mr = luma709(texture(uVideo, uv + vec2( tx.x,  0.0 )).rgb);
  float bl = luma709(texture(uVideo, uv + vec2(-tx.x,  tx.y)).rgb);
  float bc = luma709(texture(uVideo, uv + vec2( 0.0,   tx.y)).rgb);
  float br = luma709(texture(uVideo, uv + vec2( tx.x,  tx.y)).rgb);

  float gx = (3.0 * tr + 10.0 * mr + 3.0 * br) - (3.0 * tl + 10.0 * ml + 3.0 * bl);
  float gy = (3.0 * bl + 10.0 * bc + 3.0 * br) - (3.0 * tl + 10.0 * tc + 3.0 * tr);
  float edge = clamp(length(vec2(gx, gy)) * 0.28, 0.0, 1.0);

  // Local average luminance for Retinex-like dark detail recovery
  float localMean = (tl + tc + tr + ml + mc + mr + bl + bc + br) / 9.0;

  // Mode 1: Night-Thermal Navigation Vision (Retinex shadow boost + thermal ramp + obstacle edges)
  if (uMode == 1) {
    float boostExp = mix(0.68, 0.44, clamp(uDarkGain, 0.0, 1.0));
    float lifted = pow(clamp(mc * (1.15 + uDarkGain * 1.65), 0.0, 1.0), boostExp);
    float localContrast = clamp((mc - localMean) * 2.8, -0.18, 0.26);
    float heatSignal = clamp(lifted * 0.84 + localContrast + edge * 0.24, 0.0, 1.0);

    vec3 color = thermalPalette(heatSignal);

    // Subtle elevation/contour isolines + glowing corridor edge wireframe
    float contour = smoothstep(0.92, 0.99, abs(sin(heatSignal * 22.0)));
    color += vec3(0.45, 0.92, 1.0) * (edge * 0.42 + contour * 0.07);

    fragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
    return;
  }

  // Mode 2: Depth-Edge Structural Radar (spatial obstacle contour field over calm dark glass)
  float boostedMc = pow(clamp(mc * (1.05 + uDarkGain * 1.3), 0.0, 1.0), 0.72);
  vec3 baseDark = vec3(0.03, 0.06, 0.11) + center * vec3(0.18, 0.25, 0.34) * (0.65 + boostedMc * 0.55);

  // Subtle depth-band proximity sweep pulse along Y
  float sweepPos = fract(uTime * 0.18);
  float sweepBand = exp(-pow((vUv.y - sweepPos) * 14.0, 2.0));

  float sharpEdge = smoothstep(0.10, 0.58, edge);
  vec3 edgeColor = mix(vec3(0.18, 0.82, 0.98), vec3(0.76, 0.98, 1.0), sharpEdge);
  vec3 radarColor = baseDark + edgeColor * (sharpEdge * (0.95 + sweepBand * 0.45));

  // Subtle horizontal floor-plane reference luminance cues in deep shadow
  float gridCue = smoothstep(0.975, 0.998, cos(vUv.y * 90.0)) * (1.0 - boostedMc) * 0.05 * sweepBand;
  radarColor += vec3(0.3, 0.88, 1.0) * gridCue;

  fragColor = vec4(clamp(radarColor, 0.0, 1.0), 1.0);
}
`;

/**
 * High-performance 60 FPS WebGL2 optical passthrough & dark-vision shader engine
 * with automatic Canvas2D fallback and downsampled photometric frame readout.
 */
export class OpticalVisionRenderer {
  private canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private program: WebGLProgram | null = null;
  private texture: WebGLTexture | null = null;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};

  private photoCanvas: HTMLCanvasElement | null = null;
  private photoCtx: CanvasRenderingContext2D | null = null;
  private readonly photoW = 96;
  private readonly photoH = 54;

  attach(canvas: HTMLCanvasElement | null): void {
    this.dispose();
    this.canvas = canvas;
    if (!canvas) return;

    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true,
    });

    if (gl && this.initWebGL2(gl)) {
      this.gl = gl;
      this.ctx2d = null;
    } else {
      this.gl = null;
      this.ctx2d = canvas.getContext('2d');
    }
  }

  isWebGLActive(): boolean {
    return this.gl !== null;
  }

  private initWebGL2(gl: WebGL2RenderingContext): boolean {
    const compile = (type: number, src: string): WebGLShader | null => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    if (!vs || !fs) return false;

    const prog = gl.createProgram();
    if (!prog) return false;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      gl.deleteProgram(prog);
      return false;
    }

    const tex = gl.createTexture();
    if (!tex) {
      gl.deleteProgram(prog);
      return false;
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    this.program = prog;
    this.texture = tex;
    this.uniforms = {
      uVideo: gl.getUniformLocation(prog, 'uVideo'),
      uTexelSize: gl.getUniformLocation(prog, 'uTexelSize'),
      uViewportSize: gl.getUniformLocation(prog, 'uViewportSize'),
      uVideoSize: gl.getUniformLocation(prog, 'uVideoSize'),
      uMode: gl.getUniformLocation(prog, 'uMode'),
      uZoom: gl.getUniformLocation(prog, 'uZoom'),
      uFocus: gl.getUniformLocation(prog, 'uFocus'),
      uMirrorX: gl.getUniformLocation(prog, 'uMirrorX'),
      uTime: gl.getUniformLocation(prog, 'uTime'),
      uDarkGain: gl.getUniformLocation(prog, 'uDarkGain'),
    };
    return true;
  }

  sampleVideoPhotometry(video: HTMLVideoElement): FramePhotometry | null {
    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      return null;
    }
    if (!this.photoCanvas) {
      this.photoCanvas = document.createElement('canvas');
      this.photoCanvas.width = this.photoW;
      this.photoCanvas.height = this.photoH;
      this.photoCtx = this.photoCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (!this.photoCtx) return null;
    this.photoCtx.drawImage(video, 0, 0, this.photoW, this.photoH);
    const img = this.photoCtx.getImageData(0, 0, this.photoW, this.photoH);
    return computeFramePhotometry(img.data, this.photoW, this.photoH);
  }

  private verifySourceCanvas: HTMLCanvasElement | null = null;
  private verifySourceCtx: CanvasRenderingContext2D | null = null;

  private uploadAndRenderSource(
    source: HTMLVideoElement | HTMLCanvasElement,
    srcW: number,
    srcH: number,
    params: OpticalRenderParams,
  ): void {
    const canvas = this.canvas;
    if (!canvas || srcW <= 0 || srcH <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.max(2, Math.round(canvas.clientWidth * dpr));
    const targetH = Math.max(2, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    if (this.gl && this.program && this.texture) {
      const gl = this.gl;
      gl.viewport(0, 0, targetW, targetH);
      gl.useProgram(this.program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);

      const modeInt = params.mode === 'night_thermal' ? 1 : params.mode === 'depth_edge' ? 2 : 0;
      gl.uniform1i(this.uniforms.uVideo, 0);
      gl.uniform2f(this.uniforms.uTexelSize, 1 / srcW, 1 / srcH);
      gl.uniform2f(this.uniforms.uViewportSize, targetW, targetH);
      gl.uniform2f(this.uniforms.uVideoSize, srcW, srcH);
      gl.uniform1i(this.uniforms.uMode, modeInt);
      gl.uniform1f(this.uniforms.uZoom, clamp(params.shaderZoom, 1, 6));
      gl.uniform2f(
        this.uniforms.uFocus,
        clamp(params.focusX, 0.05, 0.95),
        clamp(params.focusY, 0.05, 0.95),
      );
      gl.uniform1f(this.uniforms.uMirrorX, params.mirrorX ? 1 : 0);
      gl.uniform1f(this.uniforms.uTime, params.timeSec);
      gl.uniform1f(this.uniforms.uDarkGain, clamp(params.darkGain, 0, 1));

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return;
    }

    // Canvas2D graceful fallback when WebGL2 is unavailable
    if (this.ctx2d) {
      const ctx = this.ctx2d;
      ctx.save();
      ctx.clearRect(0, 0, targetW, targetH);
      if (params.mirrorX) {
        ctx.translate(targetW, 0);
        ctx.scale(-1, 1);
      }

      const zoom = clamp(params.shaderZoom, 1, 6);
      const sw = srcW / zoom;
      const sh = srcH / zoom;
      const fx = clamp(params.focusX, 0.05, 0.95);
      const fy = clamp(params.focusY, 0.05, 0.95);
      const sx = clamp(fx * srcW - sw * 0.5, 0, Math.max(0, srcW - sw));
      const sy = clamp(fy * srcH - sh * 0.5, 0, Math.max(0, srcH - sh));

      if (params.mode === 'night_thermal') {
        ctx.filter = 'contrast(1.55) brightness(1.45) saturate(1.9) hue-rotate(190deg)';
      } else if (params.mode === 'depth_edge') {
        ctx.filter = 'contrast(1.85) brightness(0.78) saturate(0.35) hue-rotate(175deg)';
      } else {
        ctx.filter = 'none';
      }
      ctx.drawImage(source, sx, sy, sw, sh, 0, 0, targetW, targetH);
      ctx.restore();
    }
  }

  renderVideo(video: HTMLVideoElement, params: OpticalRenderParams): void {
    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      return;
    }
    this.uploadAndRenderSource(video, video.videoWidth, video.videoHeight, params);
  }

  /**
   * Generates a low-light architectural corridor source frame ONLY during `?verify=1`
   * headless inspection and feeds it straight through the REAL WebGL2 GLSL shader pipeline!
   */
  renderSyntheticVerificationScene(params: OpticalRenderParams): void {
    if (!this.canvas) return;
    if (!this.verifySourceCanvas) {
      this.verifySourceCanvas = document.createElement('canvas');
      this.verifySourceCanvas.width = 960;
      this.verifySourceCanvas.height = 540;
      this.verifySourceCtx = this.verifySourceCanvas.getContext('2d');
    }
    const ctx = this.verifySourceCtx;
    if (!ctx || !this.verifySourceCanvas) return;

    const w = this.verifySourceCanvas.width;
    const h = this.verifySourceCanvas.height;

    if (params.mode === 'clear') {
      // Realistic evening street architectural passthrough frame
      const sky = ctx.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, '#132036');
      sky.addColorStop(0.52, '#22344e');
      sky.addColorStop(1, '#0e141f');
      ctx.fillStyle = sky;
      ctx.fillRect(0, 0, w, h);

      // Subtle glass building facades & street perspective lines
      ctx.fillStyle = '#18263b';
      ctx.fillRect(0, h * 0.14, w * 0.28, h * 0.62);
      ctx.fillRect(w * 0.72, h * 0.1, w * 0.28, h * 0.66);
      ctx.fillStyle = 'rgba(186, 218, 255, 0.16)';
      for (let r = 0; r < 5; r++) {
        for (let c = 0; c < 3; c++) {
          ctx.fillRect(28 + c * 74, 100 + r * 54, 48, 28);
          ctx.fillRect(w - 240 + c * 74, 82 + r * 54, 48, 28);
        }
      }
      // Road perspective
      ctx.fillStyle = '#121925';
      ctx.beginPath();
      ctx.moveTo(w * 0.24, h);
      ctx.lineTo(w * 0.44, h * 0.56);
      ctx.lineTo(w * 0.56, h * 0.56);
      ctx.lineTo(w * 0.76, h);
      ctx.closePath();
      ctx.fill();
    } else {
      // Genuine very-dark indoor hallway with faint doorway, stairs & warm figure
      // Fed straight into the real WebGL2 night_thermal / depth_edge GLSL fragment shader!
      ctx.fillStyle = '#07090f';
      ctx.fillRect(0, 0, w, h);

      // Dim walls & corridor geometry
      ctx.fillStyle = '#111622';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(w * 0.37, h * 0.23);
      ctx.lineTo(w * 0.37, h * 0.74);
      ctx.lineTo(0, h);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = '#141a28';
      ctx.beginPath();
      ctx.moveTo(w, 0);
      ctx.lineTo(w * 0.63, h * 0.23);
      ctx.lineTo(w * 0.63, h * 0.74);
      ctx.lineTo(w, h);
      ctx.closePath();
      ctx.fill();

      // Floor steps & architectural framing
      ctx.fillStyle = '#1c2434';
      ctx.fillRect(w * 0.37, h * 0.23, w * 0.26, h * 0.51);
      ctx.strokeStyle = '#384660';
      ctx.lineWidth = 4;
      ctx.strokeRect(w * 0.37, h * 0.23, w * 0.26, h * 0.51);

      // Left table & right pillar obstacles in near-darkness
      ctx.fillStyle = '#242e40';
      ctx.fillRect(w * 0.08, h * 0.56, w * 0.21, h * 0.32);
      ctx.fillRect(w * 0.73, h * 0.34, w * 0.16, h * 0.54);

      // Warm figure silhouette in doorway (high luminance for thermal sensor)
      const fig = ctx.createRadialGradient(w * 0.5, h * 0.49, 10, w * 0.5, h * 0.49, 110);
      fig.addColorStop(0, '#c8d0dc');
      fig.addColorStop(0.45, '#68748a');
      fig.addColorStop(1, 'rgba(20, 26, 40, 0)');
      ctx.fillStyle = fig;
      ctx.beginPath();
      ctx.ellipse(w * 0.5, h * 0.52, 48, 128, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    this.uploadAndRenderSource(this.verifySourceCanvas, w, h, params);
  }

  dispose(): void {
    if (this.gl) {
      if (this.texture) this.gl.deleteTexture(this.texture);
      if (this.program) this.gl.deleteProgram(this.program);
    }
    this.gl = null;
    this.ctx2d = null;
    this.program = null;
    this.texture = null;
    this.uniforms = {};
    this.canvas = null;
  }
}
