import type { AddresseeRoute, OpticalMode } from './addresseeEngine.ts';

export type GlassesContextIntent =
  | 'conversation_reply'
  | 'navigation_map'
  | 'scene_insight'
  | 'quick_action'
  | 'stay_silent';

export type SpatialAppId = 'map' | 'coach' | 'optical';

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

export type LiveToolName =
  | 'navigate_to_place'
  | 'end_navigation'
  | 'set_optical_mode'
  | 'set_camera_zoom'
  | 'switch_camera'
  | 'toggle_torch'
  | 'toggle_conversation_coach';

export interface LiveToolAction {
  id: string;
  name: LiveToolName;
  args: Record<string, unknown>;
}

/** Browser -> Server WebSocket messages for Gemini Live */
export type LiveClientMessage =
  | { type: 'audio'; data: string }
  | { type: 'video'; data: string }
  | { type: 'text'; text: string }
  | { type: 'ping' };

/** Server -> Browser WebSocket messages from Gemini Live */
export type LiveServerMessage =
  | { type: 'ready' }
  | { type: 'audio'; data: string }
  | { type: 'input_transcript'; text: string }
  | { type: 'output_transcript'; text: string }
  | { type: 'interrupted' }
  | { type: 'turn_complete' }
  | { type: 'tool_action'; action: LiveToolAction }
  | { type: 'error'; message: string };
