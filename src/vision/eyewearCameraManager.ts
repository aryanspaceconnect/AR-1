import type { EyewearCameraMode } from '../engine/glassesStore.ts';

export interface EyewearCameraResult {
  ok: boolean;
  mode: EyewearCameraMode;
  hasDualCameras: boolean;
  error?: string;
}

function stopStream(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore stop error
    }
  }
}

function classifyDevices(devices: MediaDeviceInfo[]) {
  const allVideo = devices.filter((d) => d.kind === 'videoinput');
  let front: MediaDeviceInfo | null = null;
  let rear: MediaDeviceInfo | null = null;

  for (const dev of allVideo) {
    const label = dev.label.toLowerCase();
    if (!rear && (/\bback\b|\brear\b|environment|facing back/.test(label) || (label.includes('camera2') && label.includes('0')))) {
      rear = dev;
    } else if (!front && /\bfront\b|\buser\b|facetime|integrated|selfie|facing front/.test(label)) {
      front = dev;
    }
  }

  if (allVideo.length >= 2) {
    if (!front) front = allVideo.find((d) => d.deviceId !== rear?.deviceId) ?? allVideo[0];
    if (!rear) rear = allVideo.find((d) => d.deviceId !== front?.deviceId) ?? allVideo[1];
  } else if (allVideo.length === 1 && !front) {
    front = allVideo[0];
  }

  return { front, rear, allVideo };
}

/**
 * Manages live passthrough camera streams for Smart Glasses:
 * - 'selfie': front camera for both passthrough and hand tracking
 * - 'environment': rear world-facing camera for true see-through eyewear passthrough
 * - 'dual': rear camera for world passthrough + front camera simultaneously for hand tracking
 */
export class EyewearCameraManager {
  private displayStream: MediaStream | null = null;
  private trackerStream: MediaStream | null = null;
  private activeMode: EyewearCameraMode = 'selfie';

  getMode(): EyewearCameraMode {
    return this.activeMode;
  }

  async start(
    mode: EyewearCameraMode,
    displayVideo: HTMLVideoElement,
    trackerVideo: HTMLVideoElement,
  ): Promise<EyewearCameraResult> {
    if (!navigator.mediaDevices?.getUserMedia) {
      return {
        ok: false,
        mode: this.activeMode,
        hasDualCameras: false,
        error: 'Camera access is unavailable in this browser.',
      };
    }

    this.stopAll(displayVideo, trackerVideo);

    if (mode === 'selfie' || mode === 'environment') {
      const facingMode = mode === 'environment' ? { ideal: 'environment' } : 'user';
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode,
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 30 },
          },
          audio: false,
        });
        this.displayStream = stream;
        this.activeMode = mode;
        displayVideo.srcObject = stream;
        await displayVideo.play().catch(() => {});

        const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
        const { allVideo } = classifyDevices(devices);
        return { ok: true, mode, hasDualCameras: allVideo.length >= 2 };
      } catch (err: unknown) {
        return {
          ok: false,
          mode,
          hasDualCameras: false,
          error: this.formatError(err),
        };
      }
    }

    // Dual-camera split stream
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const { front, rear, allVideo } = classifyDevices(devices);

      if (allVideo.length < 2) {
        const restored = await this.start('selfie', displayVideo, trackerVideo);
        return {
          ok: false,
          mode: restored.mode,
          hasDualCameras: false,
          error: 'Dual-camera mode needs both a front and rear camera on this device.',
        };
      }

      const frontConstraints: MediaTrackConstraints = front?.deviceId
        ? { deviceId: { exact: front.deviceId }, width: { ideal: 640 }, height: { ideal: 480 } }
        : { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } };

      const rearConstraints: MediaTrackConstraints = rear?.deviceId
        ? { deviceId: { exact: rear.deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { facingMode: { exact: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } };

      const [frontStream, rearStream] = await Promise.all([
        navigator.mediaDevices.getUserMedia({ video: frontConstraints, audio: false }),
        navigator.mediaDevices.getUserMedia({ video: rearConstraints, audio: false }),
      ]);

      this.trackerStream = frontStream;
      this.displayStream = rearStream;
      this.activeMode = 'dual';

      trackerVideo.srcObject = frontStream;
      displayVideo.srcObject = rearStream;
      await Promise.all([
        trackerVideo.play().catch(() => {}),
        displayVideo.play().catch(() => {}),
      ]);

      return { ok: true, mode: 'dual', hasDualCameras: true };
    } catch (err: unknown) {
      this.stopAll(displayVideo, trackerVideo);
      await this.start('selfie', displayVideo, trackerVideo);
      return {
        ok: false,
        mode: 'selfie',
        hasDualCameras: false,
        error: this.formatError(err),
      };
    }
  }

  stopAll(displayVideo?: HTMLVideoElement | null, trackerVideo?: HTMLVideoElement | null): void {
    stopStream(this.displayStream);
    stopStream(this.trackerStream);
    this.displayStream = null;
    this.trackerStream = null;
    if (displayVideo) displayVideo.srcObject = null;
    if (trackerVideo) trackerVideo.srcObject = null;
  }

  private formatError(err: unknown): string {
    if (err instanceof Error) {
      if (err.name === 'NotAllowedError') {
        return 'Allow camera access to enable spatial eyewear passthrough and hand gestures.';
      }
      return err.message;
    }
    return 'Unable to open camera feed.';
  }
}
