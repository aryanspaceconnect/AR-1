import { env, pipeline, RawImage, type DepthEstimationPipeline } from '@huggingface/transformers';

// Always run browser-cached remote HuggingFace ONNX weights (no local /models directory in browser)
env.allowLocalModels = false;
env.useBrowserCache = true;

interface WorkerInitMsg {
  type: 'init';
}

interface WorkerInferMsg {
  type: 'infer';
  width: number;
  height: number;
  rgbaBuffer: ArrayBuffer;
}

type WorkerInMessage = WorkerInitMsg | WorkerInferMsg;

let estimator: DepthEstimationPipeline | null = null;
let activeBackend: 'webgpu' | 'wasm' = 'wasm';
let loadingPromise: Promise<void> | null = null;

async function loadModel(): Promise<void> {
  if (estimator) return;
  if (loadingPromise) return loadingPromise;

  loadingPromise = (async () => {
    self.postMessage({ type: 'status', status: 'loading', progress: 5 });

    const progressCallback = (info: { status?: string; progress?: number }) => {
      if (typeof info.progress === 'number') {
        self.postMessage({
          type: 'status',
          status: 'loading',
          progress: Math.max(5, Math.min(99, Math.round(info.progress))),
        });
      }
    };

    const hasWebGpu = typeof navigator !== 'undefined' && 'gpu' in navigator;
    if (hasWebGpu) {
      try {
        estimator = (await (pipeline as unknown as (
          task: string,
          model: string,
          opts: Record<string, unknown>,
        ) => Promise<DepthEstimationPipeline>)(
          'depth-estimation',
          'onnx-community/depth-anything-v2-small',
          {
            device: 'webgpu',
            dtype: 'fp16',
            progress_callback: progressCallback,
          },
        ));
        activeBackend = 'webgpu';
        self.postMessage({ type: 'status', status: 'ready', backend: activeBackend, progress: 100 });
        return;
      } catch {
        // Gracefully fall back to quantized ONNX WASM when WebGPU adapter is unavailable
      }
    }

    try {
      estimator = (await (pipeline as unknown as (
        task: string,
        model: string,
        opts: Record<string, unknown>,
      ) => Promise<DepthEstimationPipeline>)(
        'depth-estimation',
        'onnx-community/depth-anything-v2-small',
        {
          device: 'wasm',
          dtype: 'q8',
          progress_callback: progressCallback,
        },
      ));
      activeBackend = 'wasm';
      self.postMessage({ type: 'status', status: 'ready', backend: activeBackend, progress: 100 });
    } catch (err: unknown) {
      loadingPromise = null;
      const message = err instanceof Error ? err.message : 'Unable to load neural depth model.';
      self.postMessage({ type: 'status', status: 'error', error: message });
    }
  })();

  return loadingPromise;
}

self.onmessage = async (event: MessageEvent<WorkerInMessage>) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'init') {
    await loadModel();
    return;
  }

  if (msg.type === 'infer') {
    if (!estimator) {
      await loadModel();
    }
    if (!estimator) {
      self.postMessage({ type: 'infer_skipped' });
      return;
    }

    const started = performance.now();
    try {
      const rgba = new Uint8ClampedArray(msg.rgbaBuffer);
      const rawImg = new RawImage(rgba, msg.width, msg.height, 4);
      const out = await estimator(rawImg);
      const result = Array.isArray(out) ? out[0] : out;
      const depthImg = result?.depth;
      const pred = result?.predicted_depth;

      let outW = msg.width;
      let outH = msg.height;
      let proximityBytes: Uint8Array;

      if (depthImg && depthImg.data && depthImg.width > 0 && depthImg.height > 0) {
        outW = depthImg.width;
        outH = depthImg.height;
        const src = depthImg.data as Uint8Array;
        const channels = Math.max(1, Math.floor(src.length / (outW * outH)));
        proximityBytes = new Uint8Array(outW * outH);
        if (channels === 1) {
          proximityBytes.set(src.subarray(0, outW * outH));
        } else {
          for (let i = 0; i < outW * outH; i++) {
            proximityBytes[i] = src[i * channels];
          }
        }
      } else if (pred && pred.data && pred.dims?.length >= 2) {
        outH = Number(pred.dims[pred.dims.length - 2]) || msg.height;
        outW = Number(pred.dims[pred.dims.length - 1]) || msg.width;
        const vals = pred.data as Float32Array;
        let minV = Infinity;
        let maxV = -Infinity;
        for (let i = 0; i < vals.length; i++) {
          const v = vals[i];
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }
        const span = Math.max(1e-5, maxV - minV);
        proximityBytes = new Uint8Array(outW * outH);
        for (let i = 0; i < Math.min(vals.length, proximityBytes.length); i++) {
          proximityBytes[i] = Math.max(0, Math.min(255, Math.round(((vals[i] - minV) / span) * 255)));
        }
      } else {
        self.postMessage({ type: 'infer_skipped' });
        return;
      }

      // Compute center-region proximity -> approximate metric distance [0.4m .. 5.5m]
      const cx = Math.floor(outW * 0.5);
      const cy = Math.floor(outH * 0.5);
      const centerProx = (proximityBytes[cy * outW + cx] ?? 128) / 255;
      const centerMeters = Number(Math.max(0.4, Math.min(5.5, 0.45 / Math.pow(Math.max(0.08, centerProx), 0.9))).toFixed(1));

      const inferenceMs = Math.round(performance.now() - started);
      self.postMessage(
        {
          type: 'depth_frame',
          width: outW,
          height: outH,
          proximityBuffer: proximityBytes.buffer,
          centerMeters,
          inferenceMs,
          backend: activeBackend,
        },
        { transfer: [proximityBytes.buffer] },
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Depth inference failed.';
      self.postMessage({ type: 'status', status: 'error', error: message });
    }
  }
};
