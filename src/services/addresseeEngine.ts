export type AddresseeRoute =
  | 'ai_assistant'
  | 'camera_control'
  | 'navigation'
  | 'human_conversation'
  | 'ambient_ignore';

export type OpticalMode = 'clear' | 'night_thermal' | 'depth_edge';

export interface ParsedDirectCommand {
  kind:
    | 'set_optical_mode'
    | 'zoom_in'
    | 'zoom_out'
    | 'zoom_reset'
    | 'auto_zoom'
    | 'focus_lock'
    | 'toggle_torch'
    | 'switch_camera'
    | 'start_navigation'
    | 'end_navigation'
    | 'toggle_coach'
    | 'stop_listening';
  opticalMode?: OpticalMode;
  zoomTarget?: number;
  cameraMode?: 'environment' | 'selfie' | 'dual';
  destination?: string;
  enabled?: boolean;
}

export interface LocalAddresseeAssessment {
  /** Whether deterministic first-principles cues resolved the addressee with >= 98% certainty */
  resolvedLocally: boolean;
  route: AddresseeRoute;
  confidence: number;
  hasWakeWord: boolean;
  cleanedUtterance: string;
  command?: ParsedDirectCommand;
  reason: string;
}

const WAKE_PREFIX_RE =
  /^(?:hey|ok|okay|yo|hi)?\s*(?:aura|aurora|glasses|smart\s*glasses|eyewear|assistant)\b[,:\s-]*/i;

const INLINE_WAKE_RE = /\b(?:hey\s+aura|okay\s+aura|ok\s+aura|aura,)\b/i;

// Explicit optical / hardware / eyewear voice actions (unmistakably directed to the glasses)
const NIGHT_THERMAL_RE =
  /\b(?:night\s*vision|thermal(?:\s*(?:mode|vision|sensing|view))?|heat\s*vision|dark\s*mode|too\s*dark|can'?t\s*see\s*in\s*(?:the\s*)?dark)\b/i;
const DEPTH_EDGE_RE =
  /\b(?:depth(?:\s*(?:mode|sensor|vision|view|radar|map))?|edge\s*(?:mode|vision|radar)|wireframe\s*mode|obstacle\s*view)\b/i;
const CLEAR_OPTICAL_RE =
  /\b(?:normal\s*(?:mode|view|vision)|clear\s*(?:mode|view|vision)|disable\s*(?:thermal|night|depth)|turn\s*off\s*(?:thermal|night|depth))\b/i;

const ZOOM_IN_RE =
  /\b(?:zoom\s*in|magnify|closer\s*look|enhance(?:\s*that)?|zoom\s*(?:to\s*)?(\d(?:\.\d)?)\s*x)\b/i;
const ZOOM_OUT_RE = /\b(?:zoom\s*out|pull\s*back|wide\s*view)\b/i;
const ZOOM_RESET_RE = /\b(?:reset\s*zoom|normal\s*zoom|1\s*x\s*zoom)\b/i;
const AUTO_ZOOM_RE = /\b(?:auto\s*zoom|read\s*(?:that|the)\s*(?:sign|text|label|menu)|focus\s*on\s*(?:that|this))\b/i;
const TORCH_ON_RE = /\b(?:turn\s*on|enable|activate)\s*(?:the\s*)?(?:flashlight|torch|light)\b/i;
const TORCH_OFF_RE = /\b(?:turn\s*off|disable)\s*(?:the\s*)?(?:flashlight|torch|light)\b/i;

const FRONT_CAM_RE = /\b(?:front\s*camera|face\s*camera|selfie\s*(?:mode|camera)|switch\s*to\s*front)\b/i;
const BACK_CAM_RE = /\b(?:back\s*camera|rear\s*camera|world\s*(?:camera|view)|switch\s*to\s*(?:back|rear))\b/i;
const DUAL_CAM_RE = /\b(?:dual\s*camera|both\s*cameras)\b/i;

const NAV_END_RE = /\b(?:end|stop|cancel|close|clear)\s*(?:the\s*)?(?:navigation|route|directions|map)\b/i;
const NAV_START_RE =
  /\b(?:navigate\s*to|directions\s*to|take\s*me\s*to|route\s*to|how\s*do\s*i\s*get\s*to|guide\s*me\s*to|show\s*(?:me\s*)?(?:the\s*)?way\s*to)\s+(.+)/i;

const COACH_ON_RE = /\b(?:turn\s*on|enable|start)\s*(?:conversation\s*)?(?:suggestions|coach|whispers?)\b/i;
const COACH_OFF_RE = /\b(?:turn\s*off|disable|stop)\s*(?:conversation\s*)?(?:suggestions|coach|whispers?)\b/i;

// Unmistakable personal-AI / eyewear information queries (zero ambiguity with a human)
const AI_PERSONAL_DATA_RE =
  /\b(?:what(?:'s|\s+is)\s+(?:in|on)\s+my\s+(?:calendar|schedule|inbox|agenda|reminders|tasks|emails?)|check\s+my\s+(?:calendar|schedule|reminders|messages)|remind\s+me\s+to|set\s+(?:a\s+)?(?:timer|alarm|reminder)|what\s+am\s+i\s+looking\s+at|identify\s+(?:this|that)|translate\s+(?:this|that)|summarize\s+(?:this|that)|what\s+time\s+is\s+it|what(?:'s|\s+is)\s+the\s+(?:weather|temperature|forecast)|search\s+(?:for|up)|look\s+up)\b/i;

// Unmistakable human-to-human dyadic conversational phrases (when NO wake word is present)
const HUMAN_DYADIC_RE =
  /^(?:hey|hi|hello|yo|excuse\s+me|sorry|wait|listen|btw|by\s+the\s+way)?[,\s]*(?:are\s+you\s+(?:free|busy|coming|going|ready|here|there|okay|ok|hungry|available|still)|did\s+you\s+(?:eat|get|see|hear|finish|send|go|sleep|talk)|have\s+you\s+(?:been|seen|eaten|tried|heard|met)|how\s+(?:are\s+you|was\s+your|is\s+your|have\s+you\s+been|did\s+(?:it|your)\s+go)|what\s+do\s+you\s+(?:think|want|mean|recommend)|where\s+are\s+you|when\s+are\s+you|do\s+you\s+(?:want|wanna|have\s+time|mind|need|like)|want\s+to\s+(?:grab|get|go|meet)|wanna\s+(?:grab|get|go|meet)|let'?s\s+(?:go|meet|grab|head|talk|catch\s+up)|nice\s+to\s+meet\s+you|see\s+you\s+(?:later|soon|there|tomorrow)|thank\s+you\s+so\s+much|can\s+you\s+(?:pass|hand|hold|grab|wait|move|sit))\b/i;

const FILLER_NOISE_RE = /^(?:uh+|um+|hmm+|mhm+|yeah|yep|okay|ok|right|sure|cool|nice|wow|ah+|oh+)[.!?]*$/i;

function normalizeSpeechText(raw: string): string {
  return raw
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseDirectEyewearCommand(text: string): ParsedDirectCommand | null {
  const clean = normalizeSpeechText(text);
  if (!clean) return null;

  if (NAV_END_RE.test(clean)) {
    return { kind: 'end_navigation' };
  }
  const navMatch = clean.match(NAV_START_RE);
  if (navMatch && navMatch[1]) {
    const dest = navMatch[1].replace(/[.?!]+$/, '').trim();
    if (dest.length >= 2) {
      return { kind: 'start_navigation', destination: dest };
    }
  }

  if (NIGHT_THERMAL_RE.test(clean)) {
    return { kind: 'set_optical_mode', opticalMode: 'night_thermal' };
  }
  if (DEPTH_EDGE_RE.test(clean)) {
    return { kind: 'set_optical_mode', opticalMode: 'depth_edge' };
  }
  if (CLEAR_OPTICAL_RE.test(clean)) {
    return { kind: 'set_optical_mode', opticalMode: 'clear' };
  }

  if (ZOOM_RESET_RE.test(clean)) {
    return { kind: 'zoom_reset', zoomTarget: 1.0 };
  }
  const zoomInMatch = clean.match(ZOOM_IN_RE);
  if (zoomInMatch) {
    const explicitFactor = zoomInMatch[1] ? Number(zoomInMatch[1]) : undefined;
    return {
      kind: 'zoom_in',
      zoomTarget: explicitFactor && Number.isFinite(explicitFactor) ? Math.min(6, Math.max(1.2, explicitFactor)) : undefined,
    };
  }
  if (ZOOM_OUT_RE.test(clean)) {
    return { kind: 'zoom_out' };
  }
  if (AUTO_ZOOM_RE.test(clean)) {
    return { kind: 'auto_zoom' };
  }

  if (TORCH_ON_RE.test(clean)) {
    return { kind: 'toggle_torch', enabled: true };
  }
  if (TORCH_OFF_RE.test(clean)) {
    return { kind: 'toggle_torch', enabled: false };
  }

  if (FRONT_CAM_RE.test(clean)) {
    return { kind: 'switch_camera', cameraMode: 'selfie' };
  }
  if (BACK_CAM_RE.test(clean)) {
    return { kind: 'switch_camera', cameraMode: 'environment' };
  }
  if (DUAL_CAM_RE.test(clean)) {
    return { kind: 'switch_camera', cameraMode: 'dual' };
  }

  if (COACH_ON_RE.test(clean)) {
    return { kind: 'toggle_coach', enabled: true };
  }
  if (COACH_OFF_RE.test(clean)) {
    return { kind: 'toggle_coach', enabled: false };
  }

  return null;
}

/**
 * First-principles Stage 1 Addressee Disambiguation Engine.
 *
 * Separates unmistakable AI-addressed queries, direct optical/navigation commands,
 * unmistakable human-to-human dyadic conversation, and genuine gray-zone utterances
 * that require Stage 2 calibrated `gemini-decision-1` evaluation.
 */
export function assessAddresseeLocally(
  rawUtterance: string,
  context?: {
    activeAiDialogueAgeMs?: number;
    personInView?: boolean;
  },
): LocalAddresseeAssessment {
  const trimmed = normalizeSpeechText(rawUtterance);
  if (!trimmed || trimmed.length < 2 || FILLER_NOISE_RE.test(trimmed)) {
    return {
      resolvedLocally: true,
      route: 'ambient_ignore',
      confidence: 0.99,
      hasWakeWord: false,
      cleanedUtterance: trimmed,
      reason: 'Short ambient filler or silence.',
    };
  }

  const hasWakeWord = WAKE_PREFIX_RE.test(trimmed) || INLINE_WAKE_RE.test(trimmed);
  const cleaned = trimmed.replace(WAKE_PREFIX_RE, '').trim() || trimmed;

  // 1. Direct optical / navigation / eyewear command check
  const directCmd = parseDirectEyewearCommand(cleaned);
  if (directCmd) {
    const isNav = directCmd.kind === 'start_navigation' || directCmd.kind === 'end_navigation';
    return {
      resolvedLocally: true,
      route: isNav ? 'navigation' : 'camera_control',
      confidence: hasWakeWord ? 0.999 : 0.992,
      hasWakeWord,
      cleanedUtterance: cleaned,
      command: directCmd,
      reason: `Matched explicit eyewear command: ${directCmd.kind}`,
    };
  }

  // 2. Explicit wake word ("Hey Aura, ...") always routes directly to AI
  if (hasWakeWord) {
    return {
      resolvedLocally: true,
      route: 'ai_assistant',
      confidence: 0.998,
      hasWakeWord: true,
      cleanedUtterance: cleaned,
      reason: 'Explicit wake word detected.',
    };
  }

  // 3. Unmistakable personal-assistant / digital-data / visual-AI query (even without wake word!)
  // Example: "Hey, what is in my calendar today? Can you please tell me?"
  if (AI_PERSONAL_DATA_RE.test(cleaned)) {
    return {
      resolvedLocally: true,
      route: 'ai_assistant',
      confidence: 0.993,
      hasWakeWord: false,
      cleanedUtterance: cleaned,
      reason: 'Personal data, visual identification, or assistant utility query.',
    };
  }

  // 4. Unmistakable human-to-human dyadic speech (e.g. "Hey, are you free today?")
  // Even if an AI session happened 30s ago, social questions like "are you free today?" are to a person!
  if (HUMAN_DYADIC_RE.test(cleaned)) {
    return {
      resolvedLocally: true,
      route: 'human_conversation',
      confidence: context?.personInView ? 0.996 : 0.991,
      hasWakeWord: false,
      cleanedUtterance: cleaned,
      reason: 'Direct human-to-human social/dyadic speech pattern.',
    };
  }

  // 5. Genuine gray-zone utterance (e.g., "Who designed this building?", "How far is the station?")
  // Escalate to Stage 2 calibrated `gemini-decision-1` with visual + conversational context!
  return {
    resolvedLocally: false,
    route: 'human_conversation',
    confidence: 0.5,
    hasWakeWord: false,
    cleanedUtterance: cleaned,
    reason: 'Ambiguous addressee — escalate to calibrated Gemini Decisions API.',
  };
}
