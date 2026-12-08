import type { OpticalMode } from '../services/addresseeEngine.ts';
import type { NeuralDepthFrame } from './neuralDepthEngine.ts';

export interface FramePhotometry {
  meanLuma: number;
  darkPixelRatio: number;
  highlightRatio: number;
  edgeContrast: number;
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
  depthFrame?: NeuralDepthFrame | null;
}

export interface DepthScaleStop {
  distanceMeters: number;
  label: string;
  hexColor: string;
}

/**
 * Right-hand vertical gradient scale stops synced 1:1 with the WebGL2 neural depth colormap.
 */
export const DEPTH_SCALE_STOPS: readonly DepthScaleStop[] = [
  { distanceMeters: 0.5, label: '0.5m', hexColor: '#F59E0B' },
  { distanceMeters: 1.5, label: '1.5m', hexColor: '#10B981' },
  { distanceMeters: 3.0, label: '3.0m', hexColor: '#38BDF8' },
  { distanceMeters: 5.0, label: '5m+', hexColor: '#1E293B' },
] as const;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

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
    const y = 0.2126 * (rgba[off] / 255) + 0.7152 * (rgba[off + 1] / 255) + 0.0722 * (rgba[off + 2] / 255);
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
      gradSum += Math.abs(lumas[idx + 1] - lumas[idx]) + Math.abs(lumas[nextRowOff + col] - lumas[idx]);
      gradSamples += 1;
    }
  }

  const meanLuma = sumLuma / pixelCount;
  return {
    meanLuma,
    darkPixelRatio: darkCount / pixelCount,
    highlightRatio: highCount / pixelCount,
    edgeContrast: clamp(gradSamples > 0 ? (gradSum / gradSamples) * 2.4 : 0, 0, 1),
    estimatedLux: Math.round(Math.pow(clamp(meanLuma, 0, 1), 2.2) * 1200),
  };
}

export function splitOpticalZoom(
  requestedZoom: number,
  caps?: Pick<HardwareOpticalCapabilities, 'supportsZoom' | 'zoomMin' | 'zoomMax'> | null,
): OpticalZoomSplit {
  const totalZoom = clamp(Number.isFinite(requestedZoom) ? requestedZoom : 1.0, 1.0, 6.0);
  if (!caps || !caps.supportsZoom || caps.zoomMax <= caps.zoomMin) {
    return { totalZoom, hardwareZoom: 1.0, shaderZoom: totalZoom };
  }
  const hwMin = Math.max(1.0, caps.zoomMin);
  const hwMax = Math.max(hwMin, caps.zoomMax);
  const hardwareZoom = clamp(totalZoom, hwMin, hwMax);
  const shaderZoom = clamp(totalZoom / hardwareZoom, 1.0, 6.0);
  return { totalZoom, hardwareZoom, shaderZoom };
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
  if (!track || typeof track.getCapabilities !== 'function') return fallback;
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
    await track.applyConstraints({ advanced: [advanced as MediaTrackConstraintSet] });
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

/**
 * Pure WebGL2 optical passthrough & real Neural Monocular Depth Map shader.
 * Zero fake color filters:
 * - uMode == 0: 1:1 Clear optical passthrough (+ crisp unsharp mask when optically zoomed > 1.35x)
 * - uMode == 1: Real Depth Anything V2 neural depth texture (`uDepthTex`) mapped onto the right-hand gradient scale
 */
const FRAGMENT_SHADER_SRC = `#version 300 es
precision highp float;

in vec2 vUv;
out vec4 fragColor;

uniform sampler2D uVideo;
uniform sampler2D uDepthTex;
uniform vec2 uTexelSize;
uniform vec2 uViewportSize;
uniform vec2 uVideoSize;
uniform int uMode;       // 0 = clear, 1 = real neural depth_map
uniform int uHasDepth;   // 1 when real neural depth tensor has been uploaded
uniform float uZoom;
uniform vec2 uFocus;
uniform float uMirrorX;

float luma709(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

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

// Matches DEPTH_SCALE_STOPS on right-hand vertical gradient bar:
// 1.0 (0.5m) -> #F59E0B Amber
// 0.66 (1.5m) -> #10B981 Emerald
// 0.33 (3.0m) -> #38BDF8 Sky
// 0.0 (5.0m+) -> #1E293B Deep Slate
vec3 neuralDepthColormap(float proximity) {
  vec3 cFar     = vec3(0.118, 0.161, 0.231); // #1E293B
  vec3 cMidFar  = vec3(0.220, 0.741, 0.973); // #38BDF8
  vec3 cMidNear = vec3(0.063, 0.725, 0.506); // #10B981
  vec3 cNear    = vec3(0.961, 0.620, 0.043); // #F59E0B

  float p = clamp(proximity, 0.0, 1.0);
  if (p < 0.33) return mix(cFar, cMidFar, p / 0.33);
  if (p < 0.67) return mix(cMidFar, cMidNear, (p - 0.33) / 0.34);
  return mix(cMidNear, cNear, (p - 0.67) / 0.33);
}

void main() {
  vec2 uv = computeOpticalUv(vUv);
  vec3 center = texture(uVideo, uv).rgb;

  if (uMode == 0) {
    if (uZoom > 1.35) {
      vec2 t = uTexelSize * 1.15;
      vec3 blur = (
        texture(uVideo, uv + vec2(t.x, 0.0)).rgb +
        texture(uVideo, uv - vec2(t.x, 0.0)).rgb +
        texture(uVideo, uv + vec2(0.0, t.y)).rgb +
        texture(uVideo, uv - vec2(0.0, t.y)).rgb
      ) * 0.25;
      float sharp = clamp((uZoom - 1.35) * 0.28, 0.0, 0.68);
      center = clamp(center + (center - blur) * sharp, 0.0, 1.0);
    }
    fragColor = vec4(center, 1.0);
    return;
  }

  // Real Neural Depth Mode: if Depth Anything V2 tensor is not ready yet, keep honest clean passthrough
  if (uHasDepth == 0) {
    fragColor = vec4(center * 0.72, 1.0);
    return;
  }

  // Sample real neural depth tensor with 5-tap cross filter for crisp smooth transitions
  vec2 dt = vec2(1.0 / 224.0, 1.0 / 126.0);
  float dCenter = texture(uDepthTex, uv).r;
  float dL = texture(uDepthTex, uv - vec2(dt.x, 0.0)).r;
  float dR = texture(uDepthTex, uv + vec2(dt.x, 0.0)).r;
  float dU = texture(uDepthTex, uv - vec2(0.0, dt.y)).r;
  float dD = texture(uDepthTex, uv + vec2(0.0, dt.y)).r;
  float proximity = dCenter * 0.5 + (dL + dR + dU + dD) * 0.125;

  // Preserve subtle real-world camera luminance & depth discontinuity boundaries
  float depthEdge = clamp(abs(dR - dL) + abs(dD - dU), 0.0, 1.0);
  float camLuma = luma709(center);
  vec3 mapped = neuralDepthColormap(proximity);
  vec3 composite = mix(center * 0.24, mapped * (0.76 + camLuma * 0.32), 0.86) + vec3(0.95, 0.98, 1.0) * (depthEdge * 0.55);

  fragColor = vec4(clamp(composite, 0.0, 1.0), 1.0);
}
`;

export class OpticalVisionRenderer {
  private canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private program: WebGLProgram | null = null;
  private videoTexture: WebGLTexture | null = null;
  private depthTexture: WebGLTexture | null = null;
  private lastDepthUpdatedAtMs = -1;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};

  private photoCanvas: HTMLCanvasElement | null = null;
  private photoCtx: CanvasRenderingContext2D | null = null;
  private verifySourceCanvas: HTMLCanvasElement | null = null;
  private verifySourceCtx: CanvasRenderingContext2D | null = null;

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

    const vTex = gl.createTexture();
    const dTex = gl.createTexture();
    if (!vTex || !dTex) {
      gl.deleteProgram(prog);
      return false;
    }

    for (const tex of [vTex, dTex]) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    }

    this.program = prog;
    this.videoTexture = vTex;
    this.depthTexture = dTex;
    this.uniforms = {
      uVideo: gl.getUniformLocation(prog, 'uVideo'),
      uDepthTex: gl.getUniformLocation(prog, 'uDepthTex'),
      uTexelSize: gl.getUniformLocation(prog, 'uTexelSize'),
      uViewportSize: gl.getUniformLocation(prog, 'uViewportSize'),
      uVideoSize: gl.getUniformLocation(prog, 'uVideoSize'),
      uMode: gl.getUniformLocation(prog, 'uMode'),
      uHasDepth: gl.getUniformLocation(prog, 'uHasDepth'),
      uZoom: gl.getUniformLocation(prog, 'uZoom'),
      uFocus: gl.getUniformLocation(prog, 'uFocus'),
      uMirrorX: gl.getUniformLocation(prog, 'uMirrorX'),
    };
    return true;
  }

  sampleVideoPhotometry(video: HTMLVideoElement): FramePhotometry | null {
    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) return null;
    if (!this.photoCanvas) {
      this.photoCanvas = document.createElement('canvas');
      this.photoCanvas.width = 96;
      this.photoCanvas.height = 54;
      this.photoCtx = this.photoCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (!this.photoCtx) return null;
    this.photoCtx.drawImage(video, 0, 0, 96, 54);
    const img = this.photoCtx.getImageData(0, 0, 96, 54);
    return computeFramePhotometry(img.data, 96, 54);
  }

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

    if (this.gl && this.program && this.videoTexture && this.depthTexture) {
      const gl = this.gl;
      gl.viewport(0, 0, targetW, targetH);
      gl.useProgram(this.program);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.videoTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);

      const df = params.depthFrame;
      const hasDepth = Boolean(params.mode === 'depth_map' && df && df.proximityBytes.length > 0);
      if (hasDepth && df && df.updatedAtMs !== this.lastDepthUpdatedAtMs) {
        this.lastDepthUpdatedAtMs = df.updatedAtMs;
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.depthTexture);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.R8,
          df.width,
          df.height,
          0,
          gl.RED,
          gl.UNSIGNED_BYTE,
          df.proximityBytes,
        );
      } else {
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, this.depthTexture);
      }

      gl.uniform1i(this.uniforms.uVideo, 0);
      gl.uniform1i(this.uniforms.uDepthTex, 1);
      gl.uniform2f(this.uniforms.uTexelSize, 1 / srcW, 1 / srcH);
      gl.uniform2f(this.uniforms.uViewportSize, targetW, targetH);
      gl.uniform2f(this.uniforms.uVideoSize, srcW, srcH);
      gl.uniform1i(this.uniforms.uMode, params.mode === 'depth_map' ? 1 : 0);
      gl.uniform1i(this.uniforms.uHasDepth, hasDepth ? 1 : 0);
      gl.uniform1f(this.uniforms.uZoom, clamp(params.shaderZoom, 1, 6));
      gl.uniform2f(
        this.uniforms.uFocus,
        clamp(params.focusX, 0.05, 0.95),
        clamp(params.focusY, 0.05, 0.95),
      );
      gl.uniform1f(this.uniforms.uMirrorX, params.mirrorX ? 1 : 0);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return;
    }

    if (this.ctx2d) {
      const ctx = this.ctx2d;
      ctx.save();
      ctx.clearRect(0, 0, targetW, targetH);
      if (params.mirrorX) {
        ctx.translate(targetW, 0);
        ctx.scale(-1, 1);
      }
      ctx.drawImage(source, 0, 0, targetW, targetH);
      ctx.restore();
    }
  }

  renderVideo(video: HTMLVideoElement, params: OpticalRenderParams): void {
    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) return;
    this.uploadAndRenderSource(video, video.videoWidth, video.videoHeight, params);
  }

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

    // Realistic bright architectural interior scene (natural daylight + clean surfaces so Liquid Glass pops)
    const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
    bgGrad.addColorStop(0, '#1a2029');
    bgGrad.addColorStop(0.5, '#2b3340');
    bgGrad.addColorStop(1, '#181d25');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Perspective walls
    ctx.fillStyle = '#333c4b';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(w * 0.34, h * 0.22);
    ctx.lineTo(w * 0.34, h * 0.72);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#394354';
    ctx.beginPath();
    ctx.moveTo(w, 0);
    ctx.lineTo(w * 0.66, h * 0.22);
    ctx.lineTo(w * 0.66, h * 0.72);
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fill();

    // Far sunlit window / doorway
    const winGrad = ctx.createLinearGradient(w * 0.34, h * 0.22, w * 0.66, h * 0.72);
    winGrad.addColorStop(0, '#64748b');
    winGrad.addColorStop(1, '#334155');
    ctx.fillStyle = winGrad;
    ctx.fillRect(w * 0.34, h * 0.22, w * 0.32, h * 0.5);

    // Studio table on left + architectural pillar on right
    ctx.fillStyle = '#475569';
    ctx.fillRect(w * 0.1, h * 0.54, w * 0.2, h * 0.34);
    ctx.fillStyle = '#4b5563';
    ctx.fillRect(w * 0.74, h * 0.32, w * 0.15, h * 0.56);

    // Foreground subject silhouette + coffee cup on left desk
    ctx.fillStyle = '#cbd5e1';
    ctx.beginPath();
    ctx.arc(w * 0.5, h * 0.33, 28, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.roundRect(w * 0.5 - 56, h * 0.39, 112, 170, 26);
    ctx.fill();

    // Coffee mug on left studio desk (targetable object)
    ctx.fillStyle = '#e2e8f0';
    ctx.beginPath();
    ctx.roundRect(w * 0.17, h * 0.48, 34, 42, 6);
    ctx.fill();

    this.uploadAndRenderSource(this.verifySourceCanvas, w, h, params);
  }

  dispose(): void {
    if (this.gl) {
      if (this.videoTexture) this.gl.deleteTexture(this.videoTexture);
      if (this.depthTexture) this.gl.deleteTexture(this.depthTexture);
      if (this.program) this.gl.deleteProgram(this.program);
    }
    this.gl = null;
    this.ctx2d = null;
    this.program = null;
    this.videoTexture = null;
    this.depthTexture = null;
    this.uniforms = {};
    this.canvas = null;
  }
}
