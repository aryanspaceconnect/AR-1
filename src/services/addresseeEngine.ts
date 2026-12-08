import type { EyeComfortZone, HuxToneLabel } from './huxPersistence.ts';

export type AddresseeRoute =
  | 'ai_assistant'
  | 'camera_control'
  | 'object_tracking'
  | 'spatial_scan'
  | 'file_reader'
  | 'human_conversation'
  | 'ambient_ignore';

/**
 * Strictly real optical capabilities (zero fake color filters):
 * - 'clear': 1:1 optical passthrough + hardware/shader zoom
 * - 'depth_map': Real neural monocular depth estimation (Depth Anything V2 Small WebGPU/WASM)
 */
export type OpticalMode = 'clear' | 'depth_map';

export interface VocalAcousticAnalysis {
  pitchHz: number;
  energyRms: number;
  zeroCrossingRate: number;
  tone: HuxToneLabel;
  speakerMatchScore: number;
}

export type ScrollControlAction =
  | 'faster'
  | 'slower'
  | 'pause'
  | 'resume'
  | 'stop'
  | 'set_speed';

export interface ParsedDirectCommand {
  kind:
    | 'voice_on'
    | 'voice_off'
    | 'scan_scene'
    | 'set_optical_mode'
    | 'zoom_in'
    | 'zoom_out'
    | 'zoom_reset'
    | 'toggle_auto_zoom'
    | 'track_object'
    | 'stop_tracking'
    | 'toggle_torch'
    | 'switch_camera'
    | 'set_hud_opacity'
    | 'set_eye_comfort_zone'
    | 'open_file'
    | 'close_file'
    | 'scroll_control'
    | 'agent_create_code'
    | 'agent_message_action'
    | 'start_onboarding'
    | 'toggle_coach';
  opticalMode?: OpticalMode;
  zoomTarget?: number;
  cameraMode?: 'environment' | 'selfie' | 'dual';
  trackTargetLabel?: string;
  scanPrompt?: string;
  fileQuery?: string;
  scrollAction?: ScrollControlAction;
  scrollSpeedMultiplier?: number;
  opacityTarget?: number;
  opacityDelta?: number;
  eyeComfortZone?: EyeComfortZone;
  codePrompt?: string;
  messageRecipient?: string;
  messageBody?: string;
  enabled?: boolean;
}

export interface LocalAddresseeAssessment {
  resolvedLocally: boolean;
  route: AddresseeRoute;
  confidence: number;
  hasWakeWord: boolean;
  cleanedUtterance: string;
  detectedTone: HuxToneLabel;
  command?: ParsedDirectCommand;
  reason: string;
}

export function analyzeVocalSignature(
  pcmSamples: Float32Array,
  sampleRate = 16000,
  enrolledProfile?: { voicePitchHz: number; voiceEnergyRms: number; voiceCalibrated: boolean },
): VocalAcousticAnalysis {
  const n = pcmSamples.length;
  if (n < 128) {
    return {
      pitchHz: enrolledProfile?.voicePitchHz ?? 145,
      energyRms: 0,
      zeroCrossingRate: 0,
      tone: 'calm',
      speakerMatchScore: 1,
    };
  }

  let sumSq = 0;
  let zeroCrossings = 0;
  for (let i = 0; i < n; i++) {
    const s = pcmSamples[i];
    sumSq += s * s;
    if (i > 0 && (pcmSamples[i - 1] >= 0) !== (s >= 0)) {
      zeroCrossings += 1;
    }
  }
  const energyRms = Math.sqrt(sumSq / n);
  const zeroCrossingRate = zeroCrossings / n;

  const minLag = Math.max(8, Math.floor(sampleRate / 360));
  const maxLag = Math.min(Math.floor(n / 2), Math.ceil(sampleRate / 75));
  let bestLag = Math.floor(sampleRate / 145);
  let bestCorr = -1;

  if (energyRms > 0.006 && maxLag > minLag) {
    const windowLen = Math.min(512, n - maxLag);
    const corrs = new Float32Array(maxLag + 1);
    for (let lag = minLag; lag <= maxLag; lag++) {
      let corr = 0;
      for (let i = 0; i < windowLen; i++) {
        corr += pcmSamples[i] * pcmSamples[i + lag];
      }
      corrs[lag] = corr;
      if (corr > bestCorr) {
        bestCorr = corr;
        bestLag = lag;
      }
    }
    const threshold = bestCorr * 0.85;
    for (let lag = minLag + 1; lag < maxLag; lag++) {
      if (corrs[lag] >= threshold && corrs[lag] >= corrs[lag - 1] && corrs[lag] >= corrs[lag + 1]) {
        bestLag = lag;
        break;
      }
    }
  }

  const pitchHz = Math.round(Math.max(75, Math.min(360, sampleRate / Math.max(1, bestLag))));

  let tone: HuxToneLabel = 'calm';
  if (energyRms > 0.16 || (pitchHz > 215 && zeroCrossingRate > 0.14)) {
    tone = 'urgent';
  } else if (energyRms > 0.075 && zeroCrossingRate > 0.09) {
    tone = 'focused';
  } else if (pitchHz > 165 && energyRms > 0.04) {
    tone = 'casual';
  }

  let speakerMatchScore = 0.92;
  if (enrolledProfile?.voiceCalibrated && enrolledProfile.voicePitchHz > 50) {
    const pitchDiffRatio =
      Math.abs(pitchHz - enrolledProfile.voicePitchHz) / enrolledProfile.voicePitchHz;
    speakerMatchScore = Math.max(0.15, Math.min(1, 1 - pitchDiffRatio * 1.35));
  }

  return {
    pitchHz,
    energyRms: Number(energyRms.toFixed(4)),
    zeroCrossingRate: Number(zeroCrossingRate.toFixed(4)),
    tone,
    speakerMatchScore: Number(speakerMatchScore.toFixed(3)),
  };
}

export function inferTextTone(text: string): HuxToneLabel {
  const clean = text.trim();
  if (/\b(?:urgent|quick|hurry|now|immediately|emergency|fast|asap)\b/i.test(clean) || clean.endsWith('!')) {
    return 'urgent';
  }
  if (/\b(?:scan|build|code|create|analyze|track|focus|compute|search|debug)\b/i.test(clean)) {
    return 'focused';
  }
  if (/\b(?:hey|cool|thanks|awesome|haha|nice|chill)\b/i.test(clean)) {
    return 'casual';
  }
  return 'calm';
}

// HUX phonetic wake-word matcher ("Hey HUX", "Hey Hugs", "Activate")
const WAKE_PREFIX_RE =
  /^(?:hey|ok|okay|yo|hi)?\s*(?:hux|hugs|huck|hawks|hucks|ux|glasses)\b[,:\s-]*/i;
const INLINE_WAKE_RE =
  /\b(?:hey\s+(?:hux|hugs|huck|hawks|hucks)|okay\s+(?:hux|hugs)|ok\s+(?:hux|hugs)|(?:hux|hugs),)\b/i;

const VOICE_ON_RE =
  /^(?:voice\s*on|activate(?:\s+voice|\s+hux|\s+hugs)?|start\s+(?:voice|listening|live)|turn\s+on\s+voice|live\s+voice(?:\s+on)?|unmute(?:\s+voice)?)$/i;
const VOICE_OFF_RE =
  /^(?:voice\s*off|deactivate(?:\s+voice|\s+hux|\s+hugs)?|stop\s+(?:voice|listening|live)|turn\s+off\s+voice|mute(?:\s+voice)?|pause\s+voice)$/i;

// Spatial Scan ("scan that", "scan this", "scan the thing", "scan what I'm looking at")
const SCAN_SCENE_RE =
  /\b(?:scan(?:\s+(?:that|this|the|it|around|scene|object|thing|everything|what\s+i'?m\s+looking\s+at))?(?:\s+(.+))?|analyze\s+(?:this|that|the\s+scene))\b/i;

// Universal Object Tracking ("track [anything]", "focus on [anything]", "follow [anything]")
const STOP_TRACKING_RE =
  /\b(?:stop\s+tracking|release\s+(?:tracking|lock|target)|untrack|unlock\s+target)\b/i;
const TRACK_ANY_RE =
  /\b(?:track|focus\s+on|lock\s+on(?:to)?|follow)\s+(?:that|this|the|my|a|an)?\s*([a-z0-9][a-z0-9\s-]{1,36})/i;

// Auto-Scroll File Reader controls ("scroll faster", "scroll slower", "scroll speed 2", "pause scroll")
const SCROLL_SPEED_NUM_RE = /\b(?:scroll\s*(?:speed)?|set\s+scroll(?:\s+speed)?)\s*(?:to\s*)?(\d(?:\.\d)?)\s*x?\b/i;
const SCROLL_FASTER_RE = /\b(?:scroll\s+faster|faster\s+scroll|speed\s+up\s+scroll)\b/i;
const SCROLL_SLOWER_RE = /\b(?:scroll\s+slower|slower\s+scroll|slow\s+down\s+scroll)\b/i;
const SCROLL_PAUSE_RE = /\b(?:pause\s+scroll(?:ing)?|stop\s+scroll(?:ing)?|freeze\s+scroll)\b/i;
const SCROLL_RESUME_RE = /\b(?:resume\s+scroll(?:ing)?|start\s+scroll(?:ing)?|auto\s*scroll(?:\s+on)?)\b/i;

// Open / Show / Close File by name ("show me [file]", "open [file]", "close file")
const CLOSE_FILE_RE = /\b(?:close|hide|dismiss)\s+(?:the\s+)?(?:file|document|sheet|reader|overlay)\b/i;
const OPEN_FILE_RE = /\b(?:show\s+me|open|pull\s+up|read\s+me|display)\s+(?:my\s+|the\s+)?(.+)/i;

// Real Neural Monocular Depth Prediction vs Clear
const DEPTH_MAP_RE =
  /\b(?:predict\s+depth|depth(?:\s*(?:mode|sensor|vision|view|map|scale|prediction|model))?|distance\s*(?:map|mode|scale))\b/i;
const CLEAR_OPTICAL_RE =
  /\b(?:normal\s*(?:mode|view|vision)|clear\s*(?:mode|view|vision|optics)|reset\s*(?:vision|optics|mode)|(?:disable|turn\s+off|stop)\s+depth)\b/i;

// Zoom
const ZOOM_INTO_THAT_RE =
  /\b(?:zoom\s+in(?:to)?(?:\s+(?:that(?:\s+\w+)?|this(?:\s+\w+)?))?|magnify(?:\s+that)?|closer\s*look|zoom\s*(?:to\s*)?(\d(?:\.\d)?)\s*x)\b/i;
const ZOOM_OUT_RE = /\b(?:zoom\s+out(?:\s+of\s+that(?:\s+\w+)?)?|pull\s*back|wide\s*view)\b/i;
const ZOOM_RESET_RE = /\b(?:reset\s*zoom|normal\s*zoom|1\s*x\s*zoom)\b/i;
const AUTO_ZOOM_ON_RE = /\b(?:(?:turn\s+on|enable|start)\s+auto\s*zoom|auto\s*zoom(?:\s+on)?)\b/i;
const AUTO_ZOOM_OFF_RE = /\b(?:(?:turn\s+off|disable|stop)\s+auto\s*zoom|auto\s*zoom\s+off)\b/i;

const TORCH_ON_RE = /\b(?:turn\s*on|enable)\s*(?:the\s*)?(?:flashlight|torch|light)\b/i;
const TORCH_OFF_RE = /\b(?:turn\s*off|disable)\s*(?:the\s*)?(?:flashlight|torch|light)\b/i;
const FRONT_CAM_RE = /\b(?:front\s*camera|face\s*camera|selfie\s*camera)\b/i;
const BACK_CAM_RE = /\b(?:back\s*camera|rear\s*camera|world\s*camera)\b/i;
const DUAL_CAM_RE = /\b(?:dual\s*camera|both\s*cameras)\b/i;

const OPACITY_SET_RE = /\b(?:set\s+)?(?:opacity|transparency)\s*(?:to\s*)?(\d{1,3})\s*%?/i;
const OPACITY_MORE_TRANSPARENT_RE = /\b(?:more\s+transparent|less\s+opaque|lower\s+opacity)\b/i;
const OPACITY_LESS_TRANSPARENT_RE = /\b(?:less\s+transparent|more\s+opaque|higher\s+opacity)\b/i;

const EYE_ZONE_RE =
  /\b(?:move|put|place|set)\s+(?:notifications?|hud|display)\s+(?:to|at|in)\s+(?:the\s+)?(top\s*right|top\s*left|top\s*center|center\s*right|bottom\s*center)\b/i;

const CREATE_CODE_RE =
  /\b(?:create|build|generate|write|code|render|make)\s+(?:a\s+|an\s+|the\s+)?(?:\w+\s+){0,3}?(?:html|svg|code|widget|overlay|diagram|experience|visualizer|calculator|clock|chart|timer)\b/i;

const SEND_MESSAGE_RE =
  /\b(?:send\s+(?:a\s+)?message|message|text)\s+(?:to\s+)?([A-Za-z0-9_ -]{2,30}?)\s+(?:saying|that|with)\s+(.+)/i;

const ONBOARDING_RE =
  /\b(?:start\s+onboarding|recalibrate\s+voice|personalize\s+(?:hux|hugs|glasses)|voice\s+onboarding)\b/i;

const COACH_ON_RE = /\b(?:turn\s*on|enable)\s*(?:conversation\s*)?(?:suggestions|coach|whispers?)\b/i;
const COACH_OFF_RE = /\b(?:turn\s*off|disable)\s*(?:conversation\s*)?(?:suggestions|coach|whispers?)\b/i;

const AI_PERSONAL_DATA_RE =
  /\b(?:what(?:'s|\s+is)\s+(?:in|on)\s+my\s+(?:calendar|schedule|inbox|reminders|files|memory|memories)|check\s+my\s+(?:calendar|files|memories)|remember\s+that|what\s+am\s+i\s+looking\s+at|identify\s+(?:this|that)|translate\s+(?:this|that)|summarize\s+(?:this|that)|what\s+time\s+is\s+it|what(?:'s|\s+is)\s+the\s+weather|search\s+for|look\s+up)\b/i;

const HUMAN_DYADIC_RE =
  /^(?:hey|hi|hello|yo|excuse\s+me|sorry|wait|listen|btw)?[,\s]*(?:are\s+you\s+(?:free|busy|coming|going|ready|here|okay|hungry|available)|did\s+you\s+(?:eat|get|see|hear|finish|send|go|sleep)|have\s+you\s+(?:been|seen|eaten|tried|heard)|how\s+(?:are\s+you|was\s+your|is\s+your)|what\s+do\s+you\s+(?:think|want|mean|recommend)|where\s+are\s+you|do\s+you\s+(?:want|wanna|have\s+time|mind)|want\s+to\s+(?:grab|get|go|meet)|let'?s\s+(?:go|meet|grab|head|talk)|nice\s+to\s+meet\s+you|see\s+you\s+(?:later|soon|tomorrow)|can\s+you\s+(?:pass|hand|hold|wait|move))\b/i;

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

  if (VOICE_ON_RE.test(clean)) return { kind: 'voice_on', enabled: true };
  if (VOICE_OFF_RE.test(clean)) return { kind: 'voice_off', enabled: false };
  if (ONBOARDING_RE.test(clean)) return { kind: 'start_onboarding' };

  // Auto-scroll controls
  const speedMatch = clean.match(SCROLL_SPEED_NUM_RE);
  if (speedMatch && speedMatch[1]) {
    const val = Math.max(0.25, Math.min(4.0, Number(speedMatch[1])));
    return { kind: 'scroll_control', scrollAction: 'set_speed', scrollSpeedMultiplier: val };
  }
  if (SCROLL_FASTER_RE.test(clean)) return { kind: 'scroll_control', scrollAction: 'faster' };
  if (SCROLL_SLOWER_RE.test(clean)) return { kind: 'scroll_control', scrollAction: 'slower' };
  if (SCROLL_PAUSE_RE.test(clean)) return { kind: 'scroll_control', scrollAction: 'pause' };
  if (SCROLL_RESUME_RE.test(clean)) return { kind: 'scroll_control', scrollAction: 'resume' };

  // Spatial Scan ("scan that", "scan this", "scan the thing")
  if (SCAN_SCENE_RE.test(clean)) {
    return { kind: 'scan_scene', scanPrompt: clean };
  }

  // Universal Object Tracking ("track that cup", "focus on the laptop", "track that person")
  if (STOP_TRACKING_RE.test(clean)) {
    return { kind: 'stop_tracking' };
  }
  const trackMatch = clean.match(TRACK_ANY_RE);
  if (trackMatch && trackMatch[1]) {
    const target = trackMatch[1].replace(/[.?!]+$/, '').trim();
    if (target.length >= 2) {
      return { kind: 'track_object', trackTargetLabel: target };
    }
  }

  // Real Neural Depth vs Clear
  if (CLEAR_OPTICAL_RE.test(clean)) {
    return { kind: 'set_optical_mode', opticalMode: 'clear' };
  }
  if (DEPTH_MAP_RE.test(clean)) {
    return { kind: 'set_optical_mode', opticalMode: 'depth_map' };
  }

  // Optical Zoom
  if (AUTO_ZOOM_OFF_RE.test(clean)) return { kind: 'toggle_auto_zoom', enabled: false };
  if (AUTO_ZOOM_ON_RE.test(clean)) return { kind: 'toggle_auto_zoom', enabled: true };
  if (ZOOM_RESET_RE.test(clean)) return { kind: 'zoom_reset', zoomTarget: 1.0 };
  if (ZOOM_OUT_RE.test(clean)) return { kind: 'zoom_out' };
  const zoomInMatch = clean.match(ZOOM_INTO_THAT_RE);
  if (zoomInMatch) {
    const factor = zoomInMatch[1] ? Number(zoomInMatch[1]) : undefined;
    return {
      kind: 'zoom_in',
      zoomTarget: factor && Number.isFinite(factor) ? Math.min(6, Math.max(1.2, factor)) : undefined,
    };
  }

  // Opacity & Comfort Zone
  const opacityMatch = clean.match(OPACITY_SET_RE);
  if (opacityMatch && opacityMatch[1]) {
    const pct = Number(opacityMatch[1]);
    const norm = pct > 1 ? pct / 100 : pct;
    return { kind: 'set_hud_opacity', opacityTarget: Math.max(0.2, Math.min(1.0, norm)) };
  }
  if (OPACITY_MORE_TRANSPARENT_RE.test(clean)) return { kind: 'set_hud_opacity', opacityDelta: -0.18 };
  if (OPACITY_LESS_TRANSPARENT_RE.test(clean)) return { kind: 'set_hud_opacity', opacityDelta: 0.18 };

  const zoneMatch = clean.match(EYE_ZONE_RE);
  if (zoneMatch && zoneMatch[1]) {
    return {
      kind: 'set_eye_comfort_zone',
      eyeComfortZone: zoneMatch[1].toLowerCase().replace(/\s+/g, '-') as EyeComfortZone,
    };
  }

  // File reader ("show me [file]", "close file")
  if (CLOSE_FILE_RE.test(clean)) return { kind: 'close_file' };
  const openFileMatch = clean.match(OPEN_FILE_RE);
  if (openFileMatch && openFileMatch[1] && !/\b(?:depth|camera|torch|flashlight)\b/i.test(openFileMatch[1])) {
    const query = openFileMatch[1].replace(/[.?!]+$/, '').trim();
    if (query.length >= 2) {
      return { kind: 'open_file', fileQuery: query };
    }
  }

  // Messages & Interactive HTML/SVG generation
  const msgMatch = clean.match(SEND_MESSAGE_RE);
  if (msgMatch && msgMatch[1] && msgMatch[2]) {
    return {
      kind: 'agent_message_action',
      messageRecipient: msgMatch[1].trim(),
      messageBody: msgMatch[2].trim(),
    };
  }
  if (CREATE_CODE_RE.test(clean)) {
    return { kind: 'agent_create_code', codePrompt: clean };
  }

  if (TORCH_ON_RE.test(clean)) return { kind: 'toggle_torch', enabled: true };
  if (TORCH_OFF_RE.test(clean)) return { kind: 'toggle_torch', enabled: false };
  if (FRONT_CAM_RE.test(clean)) return { kind: 'switch_camera', cameraMode: 'selfie' };
  if (BACK_CAM_RE.test(clean)) return { kind: 'switch_camera', cameraMode: 'environment' };
  if (DUAL_CAM_RE.test(clean)) return { kind: 'switch_camera', cameraMode: 'dual' };
  if (COACH_ON_RE.test(clean)) return { kind: 'toggle_coach', enabled: true };
  if (COACH_OFF_RE.test(clean)) return { kind: 'toggle_coach', enabled: false };

  return null;
}

export function assessAddresseeLocally(
  rawUtterance: string,
  context?: {
    activeAiDialogueAgeMs?: number;
    personInView?: boolean;
    vocalTone?: HuxToneLabel;
  },
): LocalAddresseeAssessment {
  const trimmed = normalizeSpeechText(rawUtterance);
  const detectedTone = context?.vocalTone ?? inferTextTone(trimmed);

  if (!trimmed || trimmed.length < 2 || FILLER_NOISE_RE.test(trimmed)) {
    return {
      resolvedLocally: true,
      route: 'ambient_ignore',
      confidence: 0.99,
      hasWakeWord: false,
      cleanedUtterance: trimmed,
      detectedTone,
      reason: 'Short ambient filler or silence.',
    };
  }

  const hasWakeWord = WAKE_PREFIX_RE.test(trimmed) || INLINE_WAKE_RE.test(trimmed);
  const cleaned = trimmed.replace(WAKE_PREFIX_RE, '').trim() || trimmed;

  const directCmd = parseDirectEyewearCommand(cleaned);
  if (directCmd) {
    let route: AddresseeRoute = 'camera_control';
    if (directCmd.kind === 'track_object' || directCmd.kind === 'stop_tracking') {
      route = 'object_tracking';
    } else if (directCmd.kind === 'scan_scene') {
      route = 'spatial_scan';
    } else if (
      directCmd.kind === 'open_file' ||
      directCmd.kind === 'close_file' ||
      directCmd.kind === 'scroll_control'
    ) {
      route = 'file_reader';
    } else if (
      directCmd.kind === 'voice_on' ||
      directCmd.kind === 'voice_off' ||
      directCmd.kind === 'agent_create_code' ||
      directCmd.kind === 'agent_message_action' ||
      directCmd.kind === 'start_onboarding'
    ) {
      route = 'ai_assistant';
    }

    return {
      resolvedLocally: true,
      route,
      confidence: hasWakeWord ? 0.999 : 0.994,
      hasWakeWord,
      cleanedUtterance: cleaned,
      detectedTone,
      command: directCmd,
      reason: `Matched HUX command: ${directCmd.kind}`,
    };
  }

  if (hasWakeWord) {
    return {
      resolvedLocally: true,
      route: 'ai_assistant',
      confidence: 0.998,
      hasWakeWord: true,
      cleanedUtterance: cleaned,
      detectedTone,
      reason: 'Explicit HUX wake word detected.',
    };
  }

  if (AI_PERSONAL_DATA_RE.test(cleaned)) {
    return {
      resolvedLocally: true,
      route: 'ai_assistant',
      confidence: 0.993,
      hasWakeWord: false,
      cleanedUtterance: cleaned,
      detectedTone,
      reason: 'Personal memory, file, or visual AI query.',
    };
  }

  if (HUMAN_DYADIC_RE.test(cleaned)) {
    return {
      resolvedLocally: true,
      route: 'human_conversation',
      confidence: context?.personInView ? 0.996 : 0.991,
      hasWakeWord: false,
      cleanedUtterance: cleaned,
      detectedTone,
      reason: 'Direct human-to-human dyadic speech.',
    };
  }

  return {
    resolvedLocally: false,
    route: 'human_conversation',
    confidence: 0.5,
    hasWakeWord: false,
    cleanedUtterance: cleaned,
    detectedTone,
    reason: 'Ambiguous addressee — escalate to Gemini Decisions API.',
  };
}
