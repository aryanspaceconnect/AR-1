import type { AddresseeRoute, OpticalMode, ScrollControlAction } from './addresseeEngine.ts';
import type {
  EyeComfortZone,
  HuxMemoryCategory,
  HuxToneLabel,
  HuxWorkspaceLanguage,
} from './huxPersistence.ts';

export type GlassesContextIntent =
  | 'conversation_reply'
  | 'navigation_map'
  | 'scene_insight'
  | 'quick_action'
  | 'stay_silent';

export type SpatialAppId = 'overlay' | 'reader' | 'coach' | 'optical';

export interface GlassesDecisionRequest {
  transcript: string;
  recentTurns?: Array<{ speaker: 'user' | 'assistant' | 'other'; text: string }>;
  detectedObjects?: string[];
  activeApps?: SpatialAppId[];
  suggestionsEnabled: boolean;
  frameBase64?: string;
}

export interface GlassesDecisionResponse {
  timestamp: number;
  latencyMs: number;
  shouldSuggest: {
    probability: number;
    confidence: number;
    passed: boolean;
  };
  contextIntent: {
    choice: GlassesContextIntent;
    confidence: number;
    probabilities: Record<string, number>;
  };
  urgency: {
    score: number;
    normalized: number;
    confidence: number;
    label: string;
  };
}

export interface AddresseeDecisionRequest {
  utterance: string;
  recentTurns?: Array<{ speaker: 'user' | 'assistant' | 'other'; text: string }>;
  personInView?: boolean;
  activeVoiceSession?: boolean;
  vocalTone?: HuxToneLabel;
  frameBase64?: string;
}

export interface AddresseeDecisionResponse {
  timestamp: number;
  latencyMs: number;
  addressedToAi: {
    probability: number;
    confidence: number;
    passed: boolean;
  };
  route: {
    choice: AddresseeRoute;
    confidence: number;
    probabilities: Record<string, number>;
  };
}

export interface OpticalDecisionRequest {
  meanLuma: number;
  darkPixelRatio: number;
  edgeContrast: number;
  estimatedLux: number;
  currentMode: OpticalMode;
  currentZoom: number;
  autoZoomActive?: boolean;
  trackedObjectDistanceMeters?: number | null;
  userQuery?: string;
  frameBase64?: string;
}

export interface OpticalDecisionResponse {
  timestamp: number;
  latencyMs: number;
  isDarkEnvironment: {
    probability: number;
    confidence: number;
    passed: boolean;
  };
  recommendedMode: {
    choice: OpticalMode;
    confidence: number;
    probabilities: Record<string, number>;
  };
  autoZoomNeeded: {
    probability: number;
    confidence: number;
    passed: boolean;
  };
  recommendedZoom: number;
}

export interface ConversationSuggestionChip {
  id: string;
  text: string;
  tone: 'direct' | 'warm' | 'insight' | 'question';
}

export interface GlassesSuggestionRequest {
  transcript: string;
  recentTurns?: Array<{ speaker: 'user' | 'assistant' | 'other'; text: string }>;
  detectedObjects?: string[];
  contextIntent?: GlassesContextIntent;
  frameBase64?: string;
}

export interface GlassesSuggestionResponse {
  timestamp: number;
  latencyMs: number;
  whisper: string;
  suggestions: ConversationSuggestionChip[];
  suggestedPlaceQuery?: string | null;
}

export interface SpatialScanRequest {
  prompt?: string;
  gazePoint?: { x: number; y: number } | null;
  imuSummary?: { isSteady: boolean; isWalking: boolean; pitchDeg: number } | null;
  recentMemories?: Array<{ subject: string; summary: string }>;
  frameBase64?: string;
}

export interface SpatialScanResponse {
  timestamp: number;
  latencyMs: number;
  subject: string;
  summary: string;
  spokenReply: string;
  overlayKind: 'html' | 'svg';
  fileName: string;
  overlayContent: string;
  anchorRegion: {
    x: number;
    y: number;
    w: number;
    h: number;
  };
  memoryEntry: {
    subject: string;
    summary: string;
    category: HuxMemoryCategory;
  };
}

export interface LocateObjectRequest {
  query: string;
  gazePoint?: { x: number; y: number } | null;
  frameBase64?: string;
}

export interface LocateObjectResponse {
  timestamp: number;
  latencyMs: number;
  found: boolean;
  label: string;
  box: {
    x: number;
    y: number;
    w: number;
    h: number;
  };
  distanceMeters: number;
}

export interface HuxAgentRequest {
  prompt: string;
  userProfile: {
    displayName: string;
    preferredAddress: string;
    eyeComfortZone: EyeComfortZone;
    hudOpacity: number;
    voicePitchHz: number;
  };
  vocalTone: HuxToneLabel;
  activeFiles?: Array<{ name: string; language: string; snippet: string }>;
  recentMemories?: Array<{ subject: string; summary: string; category: string }>;
  recentMessages?: Array<{ recipient: string; body: string }>;
  trackedObject?: { label: string; distanceMeters: number } | null;
  gazePoint?: { x: number; y: number } | null;
  opticalMode: OpticalMode;
  zoomLevel: number;
  frameBase64?: string;
}

export interface HuxAgentFilePayload {
  name: string;
  language: HuxWorkspaceLanguage;
  content: string;
  pinnedToHud: boolean;
  opacity: number;
  anchorRegion?: { x: number; y: number; w: number; h: number };
}

export interface HuxAgentMessagePayload {
  recipient: string;
  body: string;
  tone: HuxToneLabel;
  status: 'sent' | 'draft' | 'archived';
}

export interface HuxAgentMemoryPayload {
  subject: string;
  summary: string;
  category: HuxMemoryCategory;
}

export interface HuxAgentOpticalAction {
  mode?: OpticalMode;
  zoom?: number;
  autoZoom?: boolean;
  trackTarget?: string | null;
  stopTracking?: boolean;
  hudOpacity?: number;
  eyeComfortZone?: EyeComfortZone;
  openFileQuery?: string;
  scrollAction?: ScrollControlAction;
  scrollSpeed?: number;
}

export interface HuxAgentResponse {
  timestamp: number;
  latencyMs: number;
  spokenReply: string;
  notification: string;
  createdOrUpdatedFile?: HuxAgentFilePayload | null;
  createdMessage?: HuxAgentMessagePayload | null;
  createdMemory?: HuxAgentMemoryPayload | null;
  opticalAction?: HuxAgentOpticalAction | null;
  webSources?: Array<{ title: string; uri: string }>;
}

export type LiveToolName =
  | 'scan_scene'
  | 'track_object'
  | 'stop_tracking'
  | 'set_optical_mode'
  | 'set_camera_zoom'
  | 'toggle_auto_zoom'
  | 'open_file'
  | 'close_file'
  | 'control_scroll'
  | 'save_memory'
  | 'create_spatial_experience'
  | 'send_user_message'
  | 'set_hud_opacity'
  | 'switch_camera'
  | 'toggle_torch'
  | 'toggle_conversation_coach';

export interface LiveToolAction {
  id: string;
  name: LiveToolName;
  args: Record<string, unknown>;
}

export type LiveClientMessage =
  | { type: 'audio'; data: string }
  | { type: 'video'; data: string }
  | { type: 'text'; text: string }
  | { type: 'ping' };

export type LiveServerMessage =
  | { type: 'ready' }
  | { type: 'audio'; data: string }
  | { type: 'input_transcript'; text: string }
  | { type: 'output_transcript'; text: string }
  | { type: 'interrupted' }
  | { type: 'turn_complete' }
  | { type: 'tool_action'; action: LiveToolAction }
  | { type: 'error'; message: string };
