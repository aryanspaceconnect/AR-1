import type { LiveClientMessage, LiveServerMessage, LiveToolAction } from './glassesTypes.ts';

export interface LiveVoiceCallbacks {
  onStatusChange: (status: 'idle' | 'connecting' | 'live' | 'error', error?: string) => void;
  onInputTranscript: (text: string) => void;
  onOutputTranscript: (text: string) => void;
  onTurnComplete: () => void;
  onToolAction: (action: LiveToolAction) => void;
  onAudioLevels: (micLevel: number, aiLevel: number) => void;
  onVocalSamples?: (pcm: Float32Array, sampleRate: number) => void;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToUint8Array(base64: string): Uint8Array {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function downsampleTo16kPcm16(input: Float32Array, inputSampleRate: number): Uint8Array {
  const targetRate = 16000;
  if (inputSampleRate === targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return new Uint8Array(out.buffer);
  }

  const ratio = inputSampleRate / targetRate;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j++) {
      sum += input[j];
      count++;
    }
    const sample = count > 0 ? sum / count : input[start] ?? 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }
  return new Uint8Array(out.buffer);
}

/**
 * Bidirectional Gemini Live (gemini-4-live) WebSocket client with:
 * - 16kHz PCM16 microphone streaming + vocal pitch/tone sampling
 * - 1 FPS JPEG camera passthrough streaming
 * - 24kHz gapless PCM16 playback scheduler with immediate interruption flush
 */
export class LiveVoiceClient {
  private ws: WebSocket | null = null;
  private micStream: MediaStream | null = null;
  private captureCtx: AudioContext | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private playbackCtx: AudioContext | null = null;
  private playbackAnalyser: AnalyserNode | null = null;
  private activeSources: AudioBufferSourceNode[] = [];
  private nextStartTime = 0;
  private videoTimerId: number | null = null;
  private levelTimerId: number | null = null;
  private captureCanvas: HTMLCanvasElement | null = null;
  private latestMicLevel = 0;
  private connected = false;

  constructor(private readonly callbacks: LiveVoiceCallbacks) {}

  isConnected(): boolean {
    return this.connected;
  }

  async connect(getVideoEl: () => HTMLVideoElement | null): Promise<void> {
    if (this.ws) {
      this.disconnect();
    }
    this.callbacks.onStatusChange('connecting');

    try {
      // 1. Acquire microphone with echo cancellation & noise suppression for real-world eyewear
      this.micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      });

      // 2. Initialize separate 24kHz playback AudioContext (must resume inside user gesture)
      this.playbackCtx = new AudioContext({ sampleRate: 24000 });
      await this.playbackCtx.resume().catch(() => {});
      this.playbackAnalyser = this.playbackCtx.createAnalyser();
      this.playbackAnalyser.fftSize = 256;
      this.playbackAnalyser.connect(this.playbackCtx.destination);
      this.nextStartTime = this.playbackCtx.currentTime;

      // 3. Open WebSocket to server-side Gemini Live bridge
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws/live`;
      const ws = new WebSocket(wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        this.startMicCapture();
        this.startVideoFramePump(getVideoEl);
        this.startLevelMeter();
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as LiveServerMessage;
          if (msg.type === 'ready') {
            this.connected = true;
            this.callbacks.onStatusChange('live');
          } else if (msg.type === 'audio') {
            this.enqueuePcm24Playback(msg.data);
          } else if (msg.type === 'interrupted') {
            this.flushPlaybackQueue();
          } else if (msg.type === 'input_transcript') {
            this.callbacks.onInputTranscript(msg.text);
          } else if (msg.type === 'output_transcript') {
            this.callbacks.onOutputTranscript(msg.text);
          } else if (msg.type === 'turn_complete') {
            this.callbacks.onTurnComplete();
          } else if (msg.type === 'tool_action') {
            this.callbacks.onToolAction(msg.action);
          } else if (msg.type === 'error') {
            this.callbacks.onStatusChange('error', msg.message);
          }
        } catch {
          // Ignore malformed message
        }
      };

      ws.onerror = () => {
        this.callbacks.onStatusChange('error', 'Live voice connection interrupted.');
      };

      ws.onclose = () => {
        const wasConnected = this.connected;
        this.cleanupMedia();
        if (wasConnected) {
          this.callbacks.onStatusChange('idle');
        }
      };
    } catch (err: unknown) {
      this.cleanupMedia();
      const message =
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Microphone permission declined. Allow mic access to talk with HUX.'
          : err instanceof Error
            ? err.message
            : 'Unable to start live voice.';
      this.callbacks.onStatusChange('error', message);
    }
  }

  sendTextTurn(text: string): void {
    const clean = text.trim();
    if (!clean || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const msg: LiveClientMessage = { type: 'text', text: clean };
    this.ws.send(JSON.stringify(msg));
  }

  disconnect(): void {
    const hadSession = Boolean(this.ws || this.micStream || this.connected);
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close error
      }
      this.ws = null;
    }
    this.cleanupMedia(hadSession);
    if (hadSession) {
      this.callbacks.onStatusChange('idle');
    }
  }

  private startMicCapture(): void {
    if (!this.micStream) return;
    this.captureCtx = new AudioContext();
    const source = this.captureCtx.createMediaStreamSource(this.micStream);
    // 2048 samples @ 48kHz ~= 42ms latency chunks
    const processor = this.captureCtx.createScriptProcessor(2048, 1, 1);
    this.processorNode = processor;

    processor.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0);
      let sumSq = 0;
      for (let i = 0; i < input.length; i++) {
        sumSq += input[i] * input[i];
      }
      const rms = Math.sqrt(sumSq / input.length);
      this.latestMicLevel = Math.min(1, rms * 5.2);
      if (rms > 0.015 && this.callbacks.onVocalSamples) {
        this.callbacks.onVocalSamples(input, this.captureCtx?.sampleRate || 48000);
      }

      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const pcm16Bytes = downsampleTo16kPcm16(input, this.captureCtx?.sampleRate || 48000);
      const msg: LiveClientMessage = { type: 'audio', data: bytesToBase64(pcm16Bytes) };
      this.ws.send(JSON.stringify(msg));
    };

    source.connect(processor);
    processor.connect(this.captureCtx.destination);
  }

  private startVideoFramePump(getVideoEl: () => HTMLVideoElement | null): void {
    if (this.videoTimerId !== null) window.clearInterval(this.videoTimerId);
    if (!this.captureCanvas) {
      this.captureCanvas = document.createElement('canvas');
    }

    // Stream 1 FPS compressed JPEG frames so Gemini Live sees through the glasses continuously
    this.videoTimerId = window.setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const video = getVideoEl();
      if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) return;

      const targetW = 480;
      const scale = targetW / video.videoWidth;
      const targetH = Math.max(180, Math.round(video.videoHeight * scale));
      const canvas = this.captureCanvas!;
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, targetW, targetH);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.62);
      const base64 = dataUrl.split(',')[1];
      if (!base64) return;
      const msg: LiveClientMessage = { type: 'video', data: base64 };
      this.ws.send(JSON.stringify(msg));
    }, 1000);
  }

  private startLevelMeter(): void {
    if (this.levelTimerId !== null) window.clearInterval(this.levelTimerId);
    const freqData = new Uint8Array(64);
    this.levelTimerId = window.setInterval(() => {
      let aiLevel = 0;
      if (this.playbackAnalyser) {
        this.playbackAnalyser.getByteFrequencyData(freqData);
        let sum = 0;
        for (let i = 0; i < 24; i++) sum += freqData[i];
        aiLevel = Math.min(1, sum / (24 * 165));
      }
      this.callbacks.onAudioLevels(this.latestMicLevel, aiLevel);
    }, 75);
  }

  private enqueuePcm24Playback(base64Pcm: string): void {
    if (!this.playbackCtx || !this.playbackAnalyser) return;
    const bytes = base64ToUint8Array(base64Pcm);
    const sampleCount = Math.floor(bytes.byteLength / 2);
    if (sampleCount === 0) return;

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const audioBuffer = this.playbackCtx.createBuffer(1, sampleCount, 24000);
    const channel = audioBuffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      channel[i] = view.getInt16(i * 2, true) / 32768;
    }

    const source = this.playbackCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(this.playbackAnalyser);

    const now = this.playbackCtx.currentTime;
    const startAt = Math.max(now + 0.01, this.nextStartTime);
    this.nextStartTime = startAt + audioBuffer.duration;
    this.activeSources.push(source);
    source.onended = () => {
      this.activeSources = this.activeSources.filter((s) => s !== source);
    };
    source.start(startAt);
  }

  private flushPlaybackQueue(): void {
    for (const src of this.activeSources) {
      try {
        src.stop();
      } catch {
        // Ignore already stopped source
      }
    }
    this.activeSources = [];
    if (this.playbackCtx) {
      this.nextStartTime = this.playbackCtx.currentTime;
    }
  }

  private cleanupMedia(notifyLevels = true): void {
    this.connected = false;
    if (this.videoTimerId !== null) {
      window.clearInterval(this.videoTimerId);
      this.videoTimerId = null;
    }
    if (this.levelTimerId !== null) {
      window.clearInterval(this.levelTimerId);
      this.levelTimerId = null;
    }
    this.flushPlaybackQueue();
    if (this.processorNode) {
      try {
        this.processorNode.disconnect();
      } catch {
        // Ignore
      }
      this.processorNode = null;
    }
    if (this.captureCtx) {
      this.captureCtx.close().catch(() => {});
      this.captureCtx = null;
    }
    if (this.playbackCtx) {
      this.playbackCtx.close().catch(() => {});
      this.playbackCtx = null;
      this.playbackAnalyser = null;
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore
        }
      }
      this.micStream = null;
    }
    this.latestMicLevel = 0;
    if (notifyLevels) {
      this.callbacks.onAudioLevels(0, 0);
    }
  }
}
