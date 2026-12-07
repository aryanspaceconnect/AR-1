/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { SwitchCamera } from 'lucide-react';
import { useCallback, useRef, useSyncExternalStore } from 'react';
import {
  mountGauntletController,
  type GauntletControllerHandle,
} from './engine/GauntletController';
import { GauntletStore } from './engine/gauntletStore';

const gauntletStore = new GauntletStore();

export default function App() {
  const snapshot = useSyncExternalStore(
    gauntletStore.subscribe,
    gauntletStore.getSnapshot,
  );

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const trackerVideoRef = useRef<HTMLVideoElement | null>(null);
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const controllerRef = useRef<GauntletControllerHandle | null>(null);

  // React 19 ref callback with automatic cleanup: zero useEffect in the entire app!
  const mountViewportRef = useCallback((viewportEl: HTMLDivElement | null) => {
    if (!viewportEl) return;
    const videoEl = videoRef.current;
    const trackerVideoEl = trackerVideoRef.current;
    const canvasHostEl = canvasHostRef.current;
    if (!videoEl || !trackerVideoEl || !canvasHostEl) return;

    const controller = mountGauntletController(
      viewportEl,
      videoEl,
      trackerVideoEl,
      canvasHostEl,
      gauntletStore,
    );
    controllerRef.current = controller;

    return () => {
      controller.dispose();
      controllerRef.current = null;
    };
  }, []);

  const handleEnableCamera = () => {
    void controllerRef.current?.enableCamera();
  };

  const handleSwitchCameraMode = () => {
    void controllerRef.current?.switchCameraMode();
  };

  const showCameraPrompt =
    snapshot.cameraState === 'needs_permission' || snapshot.cameraState === 'error';

  return (
    <main
      ref={mountViewportRef}
      data-testid="ar-viewport"
      data-camera-state={snapshot.cameraState}
      data-camera-mode={snapshot.cameraMode}
      data-right-hand={snapshot.rightHandTracked ? 'tracked' : 'none'}
      data-left-hand={snapshot.leftHandTracked ? 'tracked' : 'none'}
      data-stones-locked={String(snapshot.stonesLocked)}
      data-dominant-stone={snapshot.dominantStone}
      data-active-relics={String(snapshot.activeRelics)}
      data-selected-subject={snapshot.selectedSubjectLabel ?? ''}
      className="relative w-screen h-screen overflow-hidden bg-zinc-950"
    >
      {/* Pure full-bleed live camera feed (mirrored in Selfie, unmirrored rear view in Dual-Cam) */}
      <video
        ref={videoRef}
        playsInline
        muted
        autoPlay
        aria-label="Live camera feed"
        className={`absolute inset-0 w-full h-full object-cover ${
          snapshot.cameraMode === 'selfie' ? '-scale-x-100' : 'scale-x-100'
        }`}
      />

      {/* Hidden offscreen front-camera stream used purely for hand tracking in Dual-Cam mode */}
      <video
        ref={trackerVideoRef}
        playsInline
        muted
        autoPlay
        aria-hidden="true"
        className="hidden"
      />

      {/* Dedicated isolated WebGL2 AR canvas container */}
      <div
        ref={canvasHostRef}
        className="absolute inset-0 w-full h-full pointer-events-none z-10"
      />

      {/* Full-frame golden-white Blip snap flash veil (pure optical effect, zero chrome) */}
      {snapshot.blipFlashOpacity > 0.01 && (
        <div
          aria-hidden="true"
          className="absolute inset-0 z-20 pointer-events-none bg-amber-100"
          style={{ opacity: snapshot.blipFlashOpacity }}
        />
      )}

      {/* Single subtle icon-only camera stream toggle (Selfie <-> Dual-Cam Front-Track / Back-View) */}
      {snapshot.cameraState === 'live' && (
        <button
          type="button"
          onClick={handleSwitchCameraMode}
          data-testid="switch-camera-mode"
          aria-label={
            snapshot.cameraMode === 'selfie'
              ? 'Switch to dual camera back view'
              : 'Switch to selfie camera'
          }
          className={`absolute bottom-5 right-5 z-20 flex h-11 w-11 items-center justify-center rounded-full border transition-colors cursor-pointer backdrop-blur-sm ${
            snapshot.cameraMode === 'dual'
              ? 'bg-amber-500/85 border-amber-300/70 text-zinc-950 hover:bg-amber-400'
              : 'bg-zinc-950/45 border-white/20 text-zinc-100 hover:bg-zinc-900/70'
          }`}
        >
          <SwitchCamera className="h-5 w-5" />
        </button>
      )}

      {/* Minimal optical prompt shown ONLY if browser requires explicit camera permission or camera is unavailable */}
      {showCameraPrompt && (
        <div className="absolute inset-0 z-30 flex items-center justify-center bg-zinc-950/88 px-6">
          <div className="max-w-sm text-center">
            <h1 className="font-display text-2xl font-semibold tracking-tight text-zinc-100">
              Enable camera
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-zinc-400">
              {snapshot.cameraError ??
                'Camera access is required to track your hand in real time.'}
            </p>
            <button
              type="button"
              onClick={handleEnableCamera}
              className="mt-6 inline-flex items-center justify-center rounded-lg bg-amber-500 px-5 py-2.5 text-sm font-semibold text-zinc-950 transition-colors hover:bg-amber-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 cursor-pointer whitespace-nowrap"
            >
              Allow camera access
            </button>
          </div>
        </div>
      )}

      {/* Transient server error whisper if Decisions API call fails (never fabricates fallback data) */}
      {snapshot.decisionError && (
        <div
          role="alert"
          className="absolute bottom-5 left-1/2 -translate-x-1/2 z-30 max-w-md rounded-lg bg-zinc-950/90 border border-red-500/40 px-4 py-2 text-xs text-red-200 text-center"
        >
          {snapshot.decisionError}
        </div>
      )}
    </main>
  );
}
