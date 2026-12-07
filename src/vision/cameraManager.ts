import type { CameraStreamMode } from '../engine/gauntletStore';

export interface CameraAcquisitionResult {
  ok: boolean;
  mode: CameraStreamMode;
  error?: string;
  hasDualCameras: boolean;
}

function stopStream(stream: MediaStream | null): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore track stop errors
    }
  }
}

function classifyVideoDevices(devices: MediaDeviceInfo[]): {
  frontDevice: MediaDeviceInfo | null;
  backDevice: MediaDeviceInfo | null;
  allVideo: MediaDeviceInfo[];
} {
  const allVideo = devices.filter((d) => d.kind === 'videoinput');
  let frontDevice: MediaDeviceInfo | null = null;
  let backDevice: MediaDeviceInfo | null = null;

  for (const dev of allVideo) {
    const label = dev.label.toLowerCase();
    if (
      !backDevice &&
      (/\bback\b|\brear\b|environment|facing back/.test(label) ||
        (label.includes('camera2') && label.includes('0')))
    ) {
      backDevice = dev;
    } else if (
      !frontDevice &&
      /\bfront\b|\buser\b|facetime|integrated|selfie|facing front/.test(label)
    ) {
      frontDevice = dev;
    }
  }

  // If 2+ real video inputs exist without clear front/back labels (e.g. built-in + external webcam),
  // assign distinct physical cameras so dual-stream works cleanly across devices.
  if (allVideo.length >= 2) {
    if (!frontDevice) {
      frontDevice = allVideo.find((d) => d.deviceId !== backDevice?.deviceId) ?? allVideo[0];
    }
    if (!backDevice) {
      backDevice = allVideo.find((d) => d.deviceId !== frontDevice?.deviceId) ?? allVideo[1];
    }
  } else if (allVideo.length === 1 && !frontDevice) {
    frontDevice = allVideo[0];
  }

  return { frontDevice, backDevice, allVideo };
}

/**
 * Manages real browser MediaStreams for Selfie single-stream mode
 * and Dual-Camera split-stream mode (Back camera -> displayVideo, Front camera -> trackerVideo).
 */
export class CameraStreamManager {
  private displayStream: MediaStream | null = null;
  private trackerStream: MediaStream | null = null;
  private activeMode: CameraStreamMode = 'selfie';

  getMode(): CameraStreamMode {
    return this.activeMode;
  }

  async startMode(
    mode: CameraStreamMode,
    displayVideoEl: HTMLVideoElement,
    trackerVideoEl: HTMLVideoElement,
  ): Promise<CameraAcquisitionResult> {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return {
        ok: false,
        mode: this.activeMode,
        hasDualCameras: false,
        error: 'Camera access is not supported in this browser context.',
      };
    }

    // Release active streams first so hardware devices can re-bind without NotReadableError
    this.stopAll(displayVideoEl, trackerVideoEl);

    if (mode === 'selfie') {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: 'user',
            width: { ideal: 1280 },
            height: { ideal: 720 },
            frameRate: { ideal: 30 },
          },
          audio: false,
        });
        this.displayStream = stream;
        this.activeMode = 'selfie';
        displayVideoEl.srcObject = stream;
        await displayVideoEl.play().catch(() => {});

        const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
        const { allVideo } = classifyVideoDevices(devices);
        return {
          ok: true,
          mode: 'selfie',
          hasDualCameras: allVideo.length >= 2,
        };
      } catch (err: unknown) {
        return {
          ok: false,
          mode: 'selfie',
          hasDualCameras: false,
          error: this.formatCameraError(err),
        };
      }
    }

    // DUAL-CAMERA SPLIT-STREAM MODE:
    // Front camera -> trackerVideoEl (hand tracking)
    // Back/Environment camera -> displayVideoEl (live background scene)
    try {
      // Request brief permission or enumerate existing labeled cameras
      const devices = await navigator.mediaDevices.enumerateDevices();
      const { frontDevice, backDevice, allVideo } = classifyVideoDevices(devices);

      if (allVideo.length < 2) {
        // Attempt exact environment + user check in case enumerateDevices hid labels before stream open
        const frontTry = await navigator.mediaDevices
          .getUserMedia({
            video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
            audio: false,
          })
          .catch(() => null);
        const backTry = await navigator.mediaDevices
          .getUserMedia({
            video: {
              facingMode: { exact: 'environment' },
              width: { ideal: 1280 },
              height: { ideal: 720 },
            },
            audio: false,
          })
          .catch(() => null);

        if (frontTry && backTry) {
          this.trackerStream = frontTry;
          this.displayStream = backTry;
          trackerVideoEl.srcObject = frontTry;
          displayVideoEl.srcObject = backTry;
          await Promise.all([
            trackerVideoEl.play().catch(() => {}),
            displayVideoEl.play().catch(() => {}),
          ]);
          this.activeMode = 'dual';
          return { ok: true, mode: 'dual', hasDualCameras: true };
        }

        stopStream(frontTry);
        stopStream(backTry);
        // Restore selfie stream so camera stays live
        const restored = await this.startMode('selfie', displayVideoEl, trackerVideoEl);
        return {
          ok: false,
          mode: restored.mode,
          hasDualCameras: false,
          error:
            'Dual-camera mode requires both a front camera and a rear camera running simultaneously on this device.',
        };
      }

      const frontConstraints: MediaTrackConstraints = frontDevice?.deviceId
        ? { deviceId: { exact: frontDevice.deviceId }, width: { ideal: 640 }, height: { ideal: 480 } }
        : { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } };

      const backConstraints: MediaTrackConstraints = backDevice?.deviceId
        ? { deviceId: { exact: backDevice.deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { facingMode: { exact: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } };

      const [frontStream, backStream] = await Promise.all([
        navigator.mediaDevices.getUserMedia({ video: frontConstraints, audio: false }),
        navigator.mediaDevices.getUserMedia({ video: backConstraints, audio: false }),
      ]);

      this.trackerStream = frontStream;
      this.displayStream = backStream;
      this.activeMode = 'dual';

      trackerVideoEl.srcObject = frontStream;
      displayVideoEl.srcObject = backStream;
      await Promise.all([
        trackerVideoEl.play().catch(() => {}),
        displayVideoEl.play().catch(() => {}),
      ]);

      return { ok: true, mode: 'dual', hasDualCameras: true };
    } catch (err: unknown) {
      this.stopAll(displayVideoEl, trackerVideoEl);
      await this.startMode('selfie', displayVideoEl, trackerVideoEl);
      return {
        ok: false,
        mode: 'selfie',
        hasDualCameras: false,
        error:
          err instanceof Error && (err.name === 'NotReadableError' || err.name === 'OverconstrainedError')
            ? 'This device does not support streaming front and rear cameras simultaneously.'
            : this.formatCameraError(err),
      };
    }
  }

  stopAll(displayVideoEl?: HTMLVideoElement | null, trackerVideoEl?: HTMLVideoElement | null): void {
    stopStream(this.displayStream);
    stopStream(this.trackerStream);
    this.displayStream = null;
    this.trackerStream = null;
    if (displayVideoEl) displayVideoEl.srcObject = null;
    if (trackerVideoEl) trackerVideoEl.srcObject = null;
  }

  private formatCameraError(err: unknown): string {
    if (err instanceof Error) {
      if (err.name === 'NotAllowedError') {
        return 'Camera permission was declined. Allow camera access to track your hand.';
      }
      return err.message;
    }
    return 'Unable to access camera.';
  }
}
