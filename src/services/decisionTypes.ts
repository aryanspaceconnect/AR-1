export type StoneId = 'power' | 'space' | 'reality' | 'soul' | 'time' | 'mind';

export type RelicKind =
  | 'arc_reactor'
  | 'tesseract'
  | 'agamotto_seal'
  | 'nanotech_monolith'
  | 'quantum_core';

export type DecisionEventType = 'snap' | 'spawn' | 'handoff' | 'scan' | 'subject_action';
export type SubjectIntentAction = 'disintegrate' | 'transfer' | 'portal' | 'inspect';

export interface KinematicTelemetryPayload {
  eventType: DecisionEventType;
  handedness: 'Right' | 'Left';
  twoHandsPresent: boolean;
  depthCm: number;
  palmLengthCm: number;
  palmWidthCm: number;
  pinchApertureNorm: number;
  snapApertureNorm: number;
  snapSeparationVelocity: number;
  middleToPalmDropRate: number;
  fingerCurlAverage: number;
  palmFacingCamera: number;
  handSpeedCms: number;
  interHandDistanceCm: number | null;
  stonesLockedCount: number;
  activeRelicCount: number;
  dualCamMode?: boolean;
  selectedSubjectLabel?: string;
  /** Optional low-res base64 JPEG (without data URI prefix) from active camera feed */
  frameBase64?: string;
}

export interface NoulDecision {
  probability: number;
  confidence: number;
  passed: boolean;
}

export interface ChoiceDecision<T extends string> {
  choice: T;
  confidence: number;
  probabilities: Record<string, number>;
}

export interface ScoreDecision {
  score: number;
  normalized: number;
  confidence: number;
  topLevelLabel: string;
  probabilities: Record<string, number>;
}

export interface GauntletDecisionResult {
  eventType: DecisionEventType;
  timestamp: number;
  latencyMs: number;
  snapIntent: NoulDecision;
  dominantStone: ChoiceDecision<StoneId>;
  blipSeverity: ScoreDecision;
  relicAffinity: ChoiceDecision<RelicKind>;
  subjectIntent?: ChoiceDecision<SubjectIntentAction>;
}
