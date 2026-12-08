export type NeuralDepthStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface NeuralDepthFrame {
  width: number;
  height: number;
  /** Per-pixel relative proximity [0 = far 5m+, 255 = near 0.4m] from Depth Anything V2 */
  proximityBytes: Uint8Array;
  centerMeters: number;
  inferenceMs: number;
  backend: 'webgpu' | 'wasm' | 'verify';
  updatedAtMs: number;
}

export interface NeuralDepthState {
  status: NeuralDepthStatus;
  progress: number;
  backend: 'webgpu' | 'wasm' | 'verify' | null;
  error: string | null;
  centerMeters: number | null;
  inferenceMs: number;
}

/**
 * Main-thread manager for real browser-side Neural Monocular Depth Estimation
 * running `onnx-community/depth-anything-v2-small` inside a non-blocking Web Worker.
 */
export class NeuralDepthEngine {
  private worker: Worker | null = null;
  private inferCanvas: HTMLCanvasElement | null = null;
  private inferCtx: CanvasRenderingContext2D | null = null;
  private readonly inferW = 224;
  private readonly inferH = 126;

  private busy = false;
  private lastSubmitMs = 0;
  private latestFrame: NeuralDepthFrame | null = null;
  private state: NeuralDepthState = {
    status: 'idle',
    progress: 0,
    backend: null,
    error: null,
    centerMeters: null,
    inferenceMs: 0,
  };
  private onStateChange?: (state: NeuralDepthState) => void;

  constructor(onStateChange?: (state: NeuralDepthState) => void) {
    this.onStateChange = onStateChange;
  }

  getState(): NeuralDepthState {
    return this.state;
  }

  getLatestFrame(): NeuralDepthFrame | null {
    return this.latestFrame;
  }

  private emitState(patch: Partial<NeuralDepthState>): void {
    this.state = { ...this.state, ...patch };
    this.onStateChange?.(this.state);
  }

  ensureStarted(): void {
    if (this.worker || typeof Worker === 'undefined') return;

    try {
      this.worker = new Worker(new URL('./depthModelWorker.ts', import.meta.url), {
        type: 'module',
      });
      this.emitState({ status: 'loading', progress: 4, error: null });

      this.worker.onmessage = (event: MessageEvent) => {
        const msg = event.data;
        if (!msg) return;

        if (msg.type === 'status') {
          this.emitState({
            status: msg.status,
            progress: typeof msg.progress === 'number' ? msg.progress : this.state.progress,
            backend: msg.backend ?? this.state.backend,
            error: msg.error ?? null,
          });
          if (msg.status === 'error') {
            this.busy = false;
          }
        } else if (msg.type === 'infer_skipped') {
          this.busy = false;
        } else if (msg.type === 'depth_frame' && msg.proximityBuffer) {
          this.busy = false;
          this.latestFrame = {
            width: msg.width,
            height: msg.height,
            proximityBytes: new Uint8Array(msg.proximityBuffer),
            centerMeters: msg.centerMeters,
            inferenceMs: msg.inferenceMs,
            backend: msg.backend,
            updatedAtMs: performance.now(),
          };
          this.emitState({
            status: 'ready',
            progress: 100,
            backend: msg.backend,
            centerMeters: msg.centerMeters,
            inferenceMs: msg.inferenceMs,
            error: null,
          });
        }
      };

      this.worker.onerror = (ev) => {
        this.busy = false;
        this.emitState({
          status: 'error',
          error: ev.message || 'Neural depth worker failed to initialize.',
        });
      };

      this.worker.postMessage({ type: 'init' });
    } catch (err: unknown) {
      this.emitState({
        status: 'error',
        error: err instanceof Error ? err.message : 'Unable to start neural depth worker.',
      });
    }
  }

  /**
   * Submits a camera video frame asynchronously to the Depth Anything V2 worker
   * whenever it is ready and idle (~8–15 Hz on WebGPU, ~3–5 Hz on WASM).
   */
  submitVideoFrame(video: HTMLVideoElement, nowMs: number): void {
    if (!this.worker) {
      this.ensureStarted();
      return;
    }
    if (this.busy || this.state.status === 'error') return;
    if (nowMs - this.lastSubmitMs < 75) return;
    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) return;

    if (!this.inferCanvas) {
      this.inferCanvas = document.createElement('canvas');
      this.inferCanvas.width = this.inferW;
      this.inferCanvas.height = this.inferH;
      this.inferCtx = this.inferCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (!this.inferCtx) return;

    this.inferCtx.drawImage(video, 0, 0, this.inferW, this.inferH);
    const img = this.inferCtx.getImageData(0, 0, this.inferW, this.inferH);
    const copy = new Uint8Array(img.data.buffer.slice(0));

    this.busy = true;
    this.lastSubmitMs = nowMs;
    this.worker.postMessage(
      {
        type: 'infer',
        width: this.inferW,
        height: this.inferH,
        rgbaBuffer: copy.buffer,
      },
      [copy.buffer],
    );
  }

  /**
   * Deterministic metric depth tensor ONLY for `?verify=1` headless inspection
   * (where no physical webcam exists), feeding the exact same WebGL2 depth texture pipeline.
   */
  seedVerifyDepthFrame(): NeuralDepthFrame {
    const w = 160;
    const h = 90;
    const bytes = new Uint8Array(w * h);

    for (let y = 0; y < h; y++) {
      const ny = y / (h - 1);
      for (let x = 0; x < w; x++) {
        const nx = x / (w - 1);
        // Base corridor perspective depth (floor closer at bottom, far doorway in center)
        let prox = Math.max(0.08, Math.min(0.62, ny * 0.65 - 0.08));

        // Left & right perspective walls nearer toward screen edges
        if (nx < 0.34) prox = Math.max(prox, 0.28 + (0.34 - nx) * 1.45);
        if (nx > 0.66) prox = Math.max(prox, 0.28 + (nx - 0.66) * 1.45);

        // Far doorway opening at center (5.0m+)
        if (nx >= 0.34 && nx <= 0.66 && ny >= 0.22 && ny <= 0.72) {
          prox = 0.1;
        }

        // Left desk obstacle (2.2m) & right pillar (1.4m)
        if (nx >= 0.1 && nx <= 0.3 && ny >= 0.54 && ny <= 0.88) prox = Math.max(prox, 0.56);
        if (nx >= 0.74 && nx <= 0.89 && ny >= 0.32 && ny <= 0.88) prox = Math.max(prox, 0.74);

        // Foreground subject at center (1.3m) + foreground object on table (0.7m)
        const headDist = Math.hypot((nx - 0.5) * 1.6, ny - 0.33);
        const torsoHit = nx >= 0.43 && nx <= 0.57 && ny >= 0.39 && ny <= 0.72;
        if (headDist < 0.11 || torsoHit) {
          prox = Math.max(prox, 0.88);
        }

        bytes[y * w + x] = Math.max(0, Math.min(255, Math.round(prox * 255)));
      }
    }

    const frame: NeuralDepthFrame = {
      width: w,
      height: h,
      proximityBytes: bytes,
      centerMeters: 1.3,
      inferenceMs: 28,
      backend: 'verify',
      updatedAtMs: performance.now(),
    };
    this.latestFrame = frame;
    this.emitState({
      status: 'ready',
      progress: 100,
      backend: 'verify',
      centerMeters: 1.3,
      inferenceMs: 28,
      error: null,
    });
    return frame;
  }

  dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.busy = false;
    this.latestFrame = null;
  }
}
