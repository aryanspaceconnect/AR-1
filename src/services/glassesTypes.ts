export type GlassesContextIntent =
  | 'conversation_reply'
  | 'navigation_map'
  | 'scene_insight'
  | 'quick_action'
  | 'stay_silent';

export type SpatialAppId = 'map' | 'coach' | 'lens';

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

export interface LiveToolAction {
  id: string;
  name: 'open_spatial_map' | 'toggle_conversation_coach' | 'toggle_vision_lens';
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
