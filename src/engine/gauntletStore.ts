import type { GauntletDecisionResult, StoneId } from '../services/decisionTypes';

export type CameraLifecycleState = 'initializing' | 'live' | 'needs_permission' | 'error';
export type CameraStreamMode = 'selfie' | 'dual';

export interface GauntletSnapshot {
  cameraState: CameraLifecycleState;
  cameraMode: CameraStreamMode;
  cameraError: string | null;
  trackerReady: boolean;
  rightHandTracked: boolean;
  leftHandTracked: boolean;
  assemblyProgress: number;
  stonesLocked: number;
  dominantStone: StoneId;
  activeRelics: number;
  blipFlashOpacity: number;
  selectedSubjectLabel: string | null;
  lastDecision: GauntletDecisionResult | null;
  decisionError: string | null;
}

type Listener = () => void;

export class GauntletStore {
  private state: GauntletSnapshot = {
    cameraState: 'initializing',
    cameraMode: 'selfie',
    cameraError: null,
    trackerReady: false,
    rightHandTracked: false,
    leftHandTracked: false,
    assemblyProgress: 0,
    stonesLocked: 0,
    dominantStone: 'mind',
    activeRelics: 0,
    blipFlashOpacity: 0,
    selectedSubjectLabel: null,
    lastDecision: null,
    decisionError: null,
  };

  private listeners = new Set<Listener>();

  subscribe = (listener: Listener): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): GauntletSnapshot => this.state;

  patch(partial: Partial<GauntletSnapshot>): void {
    let changed = false;
    for (const key of Object.keys(partial) as Array<keyof GauntletSnapshot>) {
      if (this.state[key] !== partial[key]) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    this.state = { ...this.state, ...partial };
    for (const l of this.listeners) l();
  }
}
