import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI, Modality, Type } from '@google/genai';
import type { AddresseeRoute, OpticalMode } from './src/services/addresseeEngine.ts';
import type {
  AddresseeDecisionResponse,
  ConversationSuggestionChip,
  GlassesContextIntent,
  GlassesDecisionRequest,
  GlassesDecisionResponse,
  GlassesSuggestionRequest,
  GlassesSuggestionResponse,
  LiveClientMessage,
  LiveServerMessage,
  LiveToolName,
  OpticalDecisionResponse,
  SpatialAppId,
} from './src/services/glassesTypes.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

const VALID_INTENTS = new Set<GlassesContextIntent>([
  'conversation_reply',
  'navigation_map',
  'scene_insight',
  'quick_action',
  'stay_silent',
]);

const VALID_APPS = new Set<SpatialAppId>(['map', 'coach', 'optical']);

const VALID_ADDRESSEE_ROUTES = new Set<AddresseeRoute>([
  'ai_assistant',
  'camera_control',
  'navigation',
  'human_conversation',
  'ambient_ignore',
]);

const VALID_OPTICAL_MODES = new Set<OpticalMode>(['clear', 'night_thermal', 'depth_edge']);

const VALID_LIVE_TOOLS = new Set<LiveToolName>([
  'navigate_to_place',
  'end_navigation',
  'set_optical_mode',
  'set_camera_zoom',
  'switch_camera',
  'toggle_torch',
  'toggle_conversation_coach',
]);

const URGENCY_RUBRIC = [
  'Ambient silence: no conversational prompt, question, or visual cue warrants interrupting the wearer.',
  'Low ambient note: minor background context; keep glass transparent and unobtrusive.',
  'Helpful cue: clear conversational turn or visual subject where a concise whisper adds value.',
  'High relevance: direct question asked to wearer, place/navigation mentioned, or explicit visual query.',
  'Immediate assist: time-sensitive navigation turn, direct tough question, or urgent visual context.',
];

let cachedV1BetaAi: GoogleGenAI | null = null;

function getApiKey(): string | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return apiKey;
}

function getV1BetaAi(): GoogleGenAI | null {
  const apiKey = getApiKey();
  if (!apiKey) return null;
  if (!cachedV1BetaAi) {
    cachedV1BetaAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedV1BetaAi;
}

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, maxLen);
}

function sanitizeBase64(value: unknown, maxLen = 1_600_000): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLen) return undefined;
  if (!/^[A-Za-z0-9+/=]+$/.test(value)) return undefined;
  return value;
}

function sanitizeRecentTurns(
  raw: unknown,
): Array<{ speaker: 'user' | 'assistant' | 'other'; text: string }> {
  if (!Array.isArray(raw)) return [];
  const out: Array<{ speaker: 'user' | 'assistant' | 'other'; text: string }> = [];
  for (const item of raw.slice(-8)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const speaker =
      obj.speaker === 'assistant' || obj.speaker === 'other' ? obj.speaker : 'user';
    const text = sanitizeText(obj.text, 240);
    if (text) out.push({ speaker, text });
  }
  return out;
}

function sanitizeStringList(raw: unknown, maxItems: number, maxItemLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw.slice(0, maxItems)) {
    const clean = sanitizeText(item, maxItemLen);
    if (clean) out.push(clean);
  }
  return out;
}

function parseDecisionRequest(raw: unknown): GlassesDecisionRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const transcript = sanitizeText(obj.transcript, 900);
  const recentTurns = sanitizeRecentTurns(obj.recentTurns);
  const detectedObjects = sanitizeStringList(obj.detectedObjects, 8, 40);
  const activeApps = Array.isArray(obj.activeApps)
    ? (obj.activeApps.filter((a): a is SpatialAppId => VALID_APPS.has(a as SpatialAppId)))
    : [];
  const frameBase64 = sanitizeBase64(obj.frameBase64);

  if (!transcript && recentTurns.length === 0 && detectedObjects.length === 0 && !frameBase64) {
    return null;
  }

  return {
    transcript,
    recentTurns,
    detectedObjects,
    activeApps,
    suggestionsEnabled: Boolean(obj.suggestionsEnabled),
    frameBase64,
  };
}

function parseSuggestionRequest(raw: unknown): GlassesSuggestionRequest | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const transcript = sanitizeText(obj.transcript, 1200);
  const recentTurns = sanitizeRecentTurns(obj.recentTurns);
  const detectedObjects = sanitizeStringList(obj.detectedObjects, 8, 40);
  const contextIntent = VALID_INTENTS.has(obj.contextIntent as GlassesContextIntent)
    ? (obj.contextIntent as GlassesContextIntent)
    : undefined;
  const frameBase64 = sanitizeBase64(obj.frameBase64);

  if (!transcript && recentTurns.length === 0 && !frameBase64) {
    return null;
  }

  return {
    transcript,
    recentTurns,
    detectedObjects,
    contextIntent,
    frameBase64,
  };
}

function sendWs(ws: WebSocket, msg: LiveServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

export function createApp() {
  const app = express();
  app.use(express.json({ limit: '3mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    const geminiConfigured = getApiKey() !== null;
    res.json({
      status: 'ok',
      geminiConfigured,
      liveVoiceReady: geminiConfigured,
      decisionsReady: geminiConfigured,
      timestamp: Date.now(),
    });
  });

  // Real-time calibrated decision router powered by gemini-decision-1
  app.post('/api/glasses/decide', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const payload = parseDecisionRequest(req.body);
    if (!payload) {
      res.status(400).json({
        error: 'INVALID_PAYLOAD',
        message: 'Provide transcript, recent conversation turns, detected objects, or a camera frame.',
      });
      return;
    }

    const ai = getV1BetaAi();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY_MISSING',
        message: 'GEMINI_API_KEY is not configured on the server.',
      });
      return;
    }

    const inputBlocks: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; data: string; mime_type: 'image/jpeg'; resolution: 'low' }
    > = [
      {
        type: 'text',
        text: JSON.stringify({
          context: 'Personal AI Smart Glasses real-time ambient decision gate',
          transcript: payload.transcript,
          recentTurns: payload.recentTurns,
          detectedObjects: payload.detectedObjects,
          activeApps: payload.activeApps,
          suggestionsEnabled: payload.suggestionsEnabled,
        }),
      },
    ];

    if (payload.frameBase64) {
      inputBlocks.push({
        type: 'image',
        data: payload.frameBase64,
        mime_type: 'image/jpeg',
        resolution: 'low',
      });
    }

    try {
      const response = await ai.decisions.create({
        model: 'gemini-decision-1',
        input: inputBlocks,
        questions: {
          should_suggest: {
            type: 'noul',
            instructions:
              'Should the smart glasses quietly display a brief conversational reply suggestion or contextual whisper right now?',
            criteria: {
              true_description:
                'Someone asked a question, raised a topic needing a sharp reply, mentioned a destination/place, or an interesting visual object warrants a concise insight.',
              false_description:
                'Filler noise, unfinished trailing fragment, pure silence, or routine chatter where displaying text would distract the wearer.',
            },
          },
          context_intent: {
            type: 'choice',
            instructions:
              'Classify the single most helpful spatial eyewear intent for the current conversation and visual scene.',
            criteria: {
              conversation_reply:
                'Wearer is in an active dialogue and benefits from 2-3 concise spoken reply suggestions.',
              navigation_map:
                'Conversation mentions a place, address, directions, coffee shop, restaurant, meeting spot, or travel ETA.',
              scene_insight:
                'Visual objects or camera scene merit a brief factual identification or observation.',
              quick_action:
                'Wearer expresses a clear follow-up task, reminder, or toggleable eyewear command.',
              stay_silent:
                'No spatial overlay should appear; keep the glasses transparent.',
            },
          },
          urgency: {
            type: 'score',
            instructions:
              'Score how timely and valuable surfacing an eyewear HUD cue is right now on a 0-4 rubric.',
            criteria: URGENCY_RUBRIC,
          },
        },
      });

      const answers = response.answers;
      if (!answers) {
        res.status(400).json({
          error: 'DECISION_EMPTY',
          message: 'Decision engine returned no answers.',
        });
        return;
      }

      const suggestAns = answers.should_suggest;
      const intentAns = answers.context_intent;
      const urgencyAns = answers.urgency;

      if (
        suggestAns?.type !== 'noul' ||
        intentAns?.type !== 'choice' ||
        urgencyAns?.type !== 'score'
      ) {
        res.status(502).json({
          error: 'UNEXPECTED_DECISION_SCHEMA',
          message: 'Received unexpected decision response shape.',
        });
        return;
      }

      const chosenIntent: GlassesContextIntent = VALID_INTENTS.has(
        intentAns.choice as GlassesContextIntent,
      )
        ? (intentAns.choice as GlassesContextIntent)
        : 'stay_silent';

      const result: GlassesDecisionResponse = {
        timestamp: Date.now(),
        latencyMs: Date.now() - startedAt,
        shouldSuggest: {
          probability: suggestAns.noul,
          confidence: suggestAns.confidence,
          passed: suggestAns.noul >= 0.52,
        },
        contextIntent: {
          choice: chosenIntent,
          confidence: intentAns.confidence,
          probabilities: intentAns.probabilities,
        },
        urgency: {
          score: urgencyAns.score,
          normalized: urgencyAns.score / (URGENCY_RUBRIC.length - 1),
          confidence: urgencyAns.confidence,
          label:
            URGENCY_RUBRIC[Math.round(urgencyAns.score)] ??
            URGENCY_RUBRIC[2],
        },
      };

      res.json(result);
    } catch (err: unknown) {
      const e = err as { status?: number; message?: string };
      const status = typeof e?.status === 'number' && e.status >= 400 && e.status < 600 ? e.status : 502;
      console.error('[Glasses Decisions error]', e?.message || err);
      res.status(status).json({
        error: 'DECISIONS_API_ERROR',
        message: 'Unable to evaluate live context right now.',
      });
    }
  });

  // Calibrated Stage 2 Addressee Disambiguation (AI-addressed vs. Human-conversation) via gemini-decision-1
  app.post('/api/glasses/addressee', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const utterance = sanitizeText(body.utterance, 600);
    if (!utterance) {
      res.status(400).json({ error: 'INVALID_PAYLOAD', message: 'Utterance text is required.' });
      return;
    }

    const ai = getV1BetaAi();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY_MISSING',
        message: 'GEMINI_API_KEY is not configured on the server.',
      });
      return;
    }

    const recentTurns = sanitizeRecentTurns(body.recentTurns);
    const frameBase64 = sanitizeBase64(body.frameBase64);
    const inputBlocks: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; data: string; mime_type: 'image/jpeg'; resolution: 'low' }
    > = [
      {
        type: 'text',
        text: JSON.stringify({
          task: 'Determine whether the smart glasses wearer is speaking TO their AI glasses or TO another human being.',
          utterance,
          recentTurns,
          personInView: Boolean(body.personInView),
          activeVoiceSession: Boolean(body.activeVoiceSession),
        }),
      },
    ];

    if (frameBase64) {
      inputBlocks.push({
        type: 'image',
        data: frameBase64,
        mime_type: 'image/jpeg',
        resolution: 'low',
      });
    }

    try {
      const response = await ai.decisions.create({
        model: 'gemini-decision-1',
        input: inputBlocks,
        questions: {
          addressed_to_ai: {
            type: 'noul',
            instructions:
              'Is the wearer speaking directly to their personal AI smart glasses assistant (rather than talking to another human nearby)?',
            criteria: {
              true_description:
                'Wearer asks for personal digital data (calendar, schedule, reminders, messages), factual/visual world info, navigation directions, or camera/glasses control (e.g. "Hey, what is in my calendar today? Can you please tell me?", "Zoom in on that sign", "What building is that?").',
              false_description:
                'Wearer is conversing socially or practically with another human being (e.g. "Hey, are you free today?", "Did you eat yet?", "What do you think?", "Nice to meet you"), or mumbling filler noise.',
            },
          },
          speech_route: {
            type: 'choice',
            instructions:
              'Classify the exact addressee and action channel for this spoken utterance.',
            criteria: {
              ai_assistant:
                'Spoken to the AI assistant for information, personal calendar/tasks, visual identification, or live Q&A.',
              camera_control:
                'Spoken to control the eyewear optics: thermal/night vision, depth sensor, zoom, focus, flashlight, or switching front/back camera.',
              navigation:
                'Spoken to start, update, or stop turn-by-turn route navigation to a place or destination.',
              human_conversation:
                'Spoken to another human person; AI MUST NOT interrupt aloud.',
              ambient_ignore:
                'Background noise, accidental fragment, or short meaningless filler.',
            },
          },
        },
      });

      const answers = response.answers;
      const addrAns = answers?.addressed_to_ai;
      const routeAns = answers?.speech_route;
      if (addrAns?.type !== 'noul' || routeAns?.type !== 'choice') {
        res.status(502).json({
          error: 'UNEXPECTED_DECISION_SCHEMA',
          message: 'Received unexpected addressee decision shape.',
        });
        return;
      }

      const routeChoice: AddresseeRoute = VALID_ADDRESSEE_ROUTES.has(routeAns.choice as AddresseeRoute)
        ? (routeAns.choice as AddresseeRoute)
        : 'human_conversation';

      const result: AddresseeDecisionResponse = {
        timestamp: Date.now(),
        latencyMs: Date.now() - startedAt,
        addressedToAi: {
          probability: addrAns.noul,
          confidence: addrAns.confidence,
          passed: addrAns.noul >= 0.62 && routeChoice !== 'human_conversation' && routeChoice !== 'ambient_ignore',
        },
        route: {
          choice: routeChoice,
          confidence: routeAns.confidence,
          probabilities: routeAns.probabilities,
        },
      };

      res.json(result);
    } catch (err: unknown) {
      const e = err as { status?: number; message?: string };
      const status = typeof e?.status === 'number' && e.status >= 400 && e.status < 600 ? e.status : 502;
      console.error('[Addressee Decisions error]', e?.message || err);
      res.status(status).json({
        error: 'ADDRESSEE_DECISION_ERROR',
        message: 'Unable to classify speech addressee right now.',
      });
    }
  });

  // Calibrated Optical Darkness / Thermal / Depth-Edge & Auto-Zoom Decision via gemini-decision-1
  app.post('/api/glasses/optical-decide', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const meanLuma = typeof body.meanLuma === 'number' ? Math.max(0, Math.min(1, body.meanLuma)) : 0.5;
    const darkPixelRatio =
      typeof body.darkPixelRatio === 'number' ? Math.max(0, Math.min(1, body.darkPixelRatio)) : 0;
    const edgeContrast =
      typeof body.edgeContrast === 'number' ? Math.max(0, Math.min(1, body.edgeContrast)) : 0.2;
    const estimatedLux =
      typeof body.estimatedLux === 'number' ? Math.max(0, Math.min(50000, body.estimatedLux)) : 200;
    const currentMode: OpticalMode = VALID_OPTICAL_MODES.has(body.currentMode as OpticalMode)
      ? (body.currentMode as OpticalMode)
      : 'clear';
    const currentZoom =
      typeof body.currentZoom === 'number' ? Math.max(1, Math.min(6, body.currentZoom)) : 1;
    const userQuery = sanitizeText(body.userQuery, 240);
    const frameBase64 = sanitizeBase64(body.frameBase64);

    const ai = getV1BetaAi();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY_MISSING',
        message: 'GEMINI_API_KEY is not configured on the server.',
      });
      return;
    }

    const inputBlocks: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; data: string; mime_type: 'image/jpeg'; resolution: 'low' }
    > = [
      {
        type: 'text',
        text: JSON.stringify({
          task: 'Smart glasses optical adaptation controller (dark-room thermal/depth navigation + AI auto-zoom).',
          photometry: {
            meanLuma: Number(meanLuma.toFixed(3)),
            darkPixelRatio: Number(darkPixelRatio.toFixed(3)),
            edgeContrast: Number(edgeContrast.toFixed(3)),
            estimatedLux,
          },
          currentMode,
          currentZoom,
          userQuery: userQuery || undefined,
        }),
      },
    ];

    if (frameBase64) {
      inputBlocks.push({
        type: 'image',
        data: frameBase64,
        mime_type: 'image/jpeg',
        resolution: 'low',
      });
    }

    try {
      const response = await ai.decisions.create({
        model: 'gemini-decision-1',
        input: inputBlocks,
        questions: {
          is_dark_environment: {
            type: 'noul',
            instructions:
              'Is the wearer currently in a dark or very low-light environment where enhanced night/thermal or depth-edge vision would help them navigate safely?',
            criteria: {
              true_description:
                'Mean luminance is very low (< 0.22), dark shadow ratio is high (> 0.55), estimated lux < 35, or the camera image is visibly dim/dark indoors or outdoors at night.',
              false_description:
                'Scene is adequately lit (normal indoor lighting or daylight) where clear unobstructed glass is best.',
            },
          },
          recommended_optical_mode: {
            type: 'choice',
            instructions:
              'Select the optimal real-time smart glasses optical view mode for the current light and scene geometry.',
            criteria: {
              clear: 'Well-lit environment where natural clear camera passthrough provides maximum clarity.',
              night_thermal:
                'Dark or near-dark environment where thermal shadow-boost night vision reveals warm figures, doorways, and paths.',
              depth_edge:
                'Low-light or obstacle-rich interior where crisp structural depth-edge contours help avoid furniture, stairs, and edges.',
            },
          },
          auto_zoom_needed: {
            type: 'noul',
            instructions:
              'Should the smart glasses automatically zoom in slightly (e.g. 2.2x-3.0x) right now to help read distant text, signs, labels, or small details?',
            criteria: {
              true_description:
                'Wearer asked to read/zoom/focus on a distant sign, label, menu, or object, OR the frame clearly shows small distant signage/text in center view.',
              false_description:
                'Wearer is walking normally, looking around generally, or already zoomed closely.',
            },
          },
        },
      });

      const answers = response.answers;
      const darkAns = answers?.is_dark_environment;
      const modeAns = answers?.recommended_optical_mode;
      const zoomAns = answers?.auto_zoom_needed;

      if (darkAns?.type !== 'noul' || modeAns?.type !== 'choice' || zoomAns?.type !== 'noul') {
        res.status(502).json({
          error: 'UNEXPECTED_DECISION_SCHEMA',
          message: 'Received unexpected optical decision shape.',
        });
        return;
      }

      const modeChoice: OpticalMode = VALID_OPTICAL_MODES.has(modeAns.choice as OpticalMode)
        ? (modeAns.choice as OpticalMode)
        : darkAns.noul >= 0.58
          ? 'night_thermal'
          : 'clear';

      const autoZoomPassed = zoomAns.noul >= 0.65;
      const recommendedZoom = autoZoomPassed ? Math.min(3.2, Math.max(2.2, currentZoom + 1.2)) : 1.0;

      const result: OpticalDecisionResponse = {
        timestamp: Date.now(),
        latencyMs: Date.now() - startedAt,
        isDarkEnvironment: {
          probability: darkAns.noul,
          confidence: darkAns.confidence,
          passed: darkAns.noul >= 0.58,
        },
        recommendedMode: {
          choice: modeChoice,
          confidence: modeAns.confidence,
          probabilities: modeAns.probabilities,
        },
        autoZoomNeeded: {
          probability: zoomAns.noul,
          confidence: zoomAns.confidence,
          passed: autoZoomPassed,
        },
        recommendedZoom,
      };

      res.json(result);
    } catch (err: unknown) {
      const e = err as { status?: number; message?: string };
      const status = typeof e?.status === 'number' && e.status >= 400 && e.status < 600 ? e.status : 502;
      console.error('[Optical Decisions error]', e?.message || err);
      res.status(status).json({
        error: 'OPTICAL_DECISION_ERROR',
        message: 'Unable to evaluate optical adaptation right now.',
      });
    }
  });

  // Real-time ultra-concise Conversation Coach reply suggestions & visual insights (gemini-4-hydrogen)
  app.post('/api/glasses/suggest', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const payload = parseSuggestionRequest(req.body);
    if (!payload) {
      res.status(400).json({
        error: 'INVALID_PAYLOAD',
        message: 'Provide conversation transcript or a camera frame.',
      });
      return;
    }

    const ai = getV1BetaAi();
    if (!ai) {
      res.status(503).json({
        error: 'GEMINI_API_KEY_MISSING',
        message: 'GEMINI_API_KEY is not configured on the server.',
      });
      return;
    }

    const parts: Array<
      | { text: string }
      | { inlineData: { mimeType: 'image/jpeg'; data: string } }
    > = [
      {
        text: [
          'You are the ambient intelligence layer inside minimalist smart glasses.',
          'Generate ultra-brief, natural, genuinely useful real-time reply suggestions or scene insight for the wearer.',
          'Keep whisper under 14 words. Keep each suggestion under 12 words so it can be read in one glance.',
          'Only populate suggestedPlaceQuery if a real place, cafe, landmark, or navigation target was clearly mentioned, otherwise set it to an empty string.',
          `Active intent: ${payload.contextIntent ?? 'conversation_reply'}`,
          `Detected objects in view: ${payload.detectedObjects?.join(', ') || 'none'}`,
          `Recent conversation: ${JSON.stringify(payload.recentTurns ?? [])}`,
          `Latest utterance: ${payload.transcript || '(visual scene scan)'}`,
        ].join('\n'),
      },
    ];

    if (payload.frameBase64) {
      parts.push({
        inlineData: {
          mimeType: 'image/jpeg',
          data: payload.frameBase64,
        },
      });
    }

    try {
      const requestConfig = {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            whisper: {
              type: Type.STRING,
              description: 'One concise situational insight or coaching whisper under 14 words.',
            },
            suggestions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  text: { type: Type.STRING },
                  tone: {
                    type: Type.STRING,
                    description: 'One of: direct, warm, insight, question',
                  },
                },
                required: ['text', 'tone'],
              },
            },
            suggestedPlaceQuery: {
              type: Type.STRING,
              description: 'Place search query if a location or navigation target was mentioned, otherwise empty string.',
            },
          },
          required: ['whisper', 'suggestions', 'suggestedPlaceQuery'],
        },
      };

      const modelOrder = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-4-hydrogen'] as const;
      let response = null;
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < modelOrder.length; attempt++) {
        try {
          response = await ai.models.generateContent({
            model: modelOrder[attempt],
            contents: { parts },
            config: requestConfig,
          });
          break;
        } catch (attemptErr: unknown) {
          lastErr = attemptErr;
          const code = (attemptErr as { status?: number })?.status;
          if (attempt < modelOrder.length - 1 && (code === 503 || code === 429 || !code)) {
            await new Promise((resolve) => setTimeout(resolve, 450 * (attempt + 1)));
            continue;
          }
        }
      }
      if (!response) {
        throw lastErr ?? new Error('No response from Gemini suggestion model');
      }

      const rawText = (response.text || '{}')
        .replace(/^```json\s*/i, '')
        .replace(/```$/i, '')
        .trim();

      const parsed = JSON.parse(rawText) as {
        whisper?: string;
        suggestions?: Array<{ text?: string; tone?: string }>;
        suggestedPlaceQuery?: string | null;
      };

      const validTones = new Set(['direct', 'warm', 'insight', 'question']);
      const chips: ConversationSuggestionChip[] = (parsed.suggestions ?? [])
        .slice(0, 3)
        .map((item, idx) => ({
          id: `sug_${Date.now()}_${idx}`,
          text: sanitizeText(item.text, 96),
          tone: (validTones.has(item.tone ?? '')
            ? item.tone
            : 'direct') as ConversationSuggestionChip['tone'],
        }))
        .filter((c) => c.text.length > 0);

      const placeQuery = sanitizeText(parsed.suggestedPlaceQuery, 80);

      const result: GlassesSuggestionResponse = {
        timestamp: Date.now(),
        latencyMs: Date.now() - startedAt,
        whisper: sanitizeText(parsed.whisper, 120) || 'Listening for your next turn.',
        suggestions: chips,
        suggestedPlaceQuery: placeQuery || null,
      };

      res.json(result);
    } catch (err: unknown) {
      const e = err as { status?: number; message?: string };
      const status = typeof e?.status === 'number' && e.status >= 400 && e.status < 600 ? e.status : 502;
      console.error('[Glasses Suggest error]', e?.message || err);
      res.status(status).json({
        error: 'SUGGESTION_API_ERROR',
        message: 'Live suggestion service is temporarily busy. Please try again in a moment.',
      });
    }
  });

  return app;
}

function attachLiveVoiceBridge(server: http.Server): void {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024 * 1024,
  });

  server.on('upgrade', (req, socket, head) => {
    const pathname = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`).pathname;
    if (pathname !== '/ws/live') {
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', async (ws: WebSocket) => {
    const liveAi = getV1BetaAi();
    if (!liveAi) {
      sendWs(ws, { type: 'error', message: 'Voice AI requires GEMINI_API_KEY on the server.' });
      ws.close();
      return;
    }

    let session: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let closed = false;

    try {
      session = await liveAi.live.connect({
        model: 'gemini-4-live',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: 'Zephyr' },
            },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          proactivity: {
            proactiveAudio: true,
            proactiveVideo: true,
          },
          systemInstruction:
            'You are AURA, the hands-free voice and optical intelligence inside minimalist smart glasses. CRITICAL ADDRESSEE RULE: If the wearer is clearly talking to another human person (e.g. "Hey, are you free today?", "Did you eat yet?", "Nice to meet you"), stay completely silent and do NOT interrupt. Respond ONLY when the wearer addresses you (e.g. "Hey Aura...", "What is in my calendar today?", visual/factual questions, navigation, or camera commands). Keep spoken answers to 1-2 crisp natural sentences. Immediately invoke tools for thermal/night vision, depth-edge sensor, optical zoom, Tesla-style route navigation, flashlight, front/back camera switching, or whisper suggestions.',
          tools: [
            {
              functionDeclarations: [
                {
                  name: 'navigate_to_place',
                  description:
                    'Start minimalist turn-by-turn eyewear navigation to a destination, cafe, address, or landmark.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      destination: {
                        type: Type.STRING,
                        description: 'Destination name, place, or address to navigate toward.',
                      },
                    },
                    required: ['destination'],
                  },
                },
                {
                  name: 'end_navigation',
                  description: 'Stop active turn-by-turn navigation and clear the navigation HUD.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: {},
                  },
                },
                {
                  name: 'set_optical_mode',
                  description:
                    'Switch the real-time eyewear camera vision mode between clear passthrough, night_thermal for dark environments, and depth_edge structural radar.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      mode: {
                        type: Type.STRING,
                        description: 'One of: clear, night_thermal, depth_edge',
                      },
                    },
                    required: ['mode'],
                  },
                },
                {
                  name: 'set_camera_zoom',
                  description:
                    'Smoothly zoom the eyewear optics to a target magnification between 1.0 and 6.0, or trigger AI auto-focus magnification.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      zoom: {
                        type: Type.NUMBER,
                        description: 'Magnification factor from 1.0 (normal) up to 6.0.',
                      },
                      autoFocus: {
                        type: Type.BOOLEAN,
                        description: 'If true, lock optical focus at center view.',
                      },
                    },
                    required: ['zoom'],
                  },
                },
                {
                  name: 'switch_camera',
                  description:
                    'Switch between back world-facing camera (environment), front face camera (selfie), or dual-camera mode.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      mode: {
                        type: Type.STRING,
                        description: 'One of: environment, selfie, dual',
                      },
                    },
                    required: ['mode'],
                  },
                },
                {
                  name: 'toggle_torch',
                  description: 'Turn the rear camera flashlight/torch on or off in dark environments.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      enabled: { type: Type.BOOLEAN },
                    },
                    required: ['enabled'],
                  },
                },
                {
                  name: 'toggle_conversation_coach',
                  description:
                    'Enable or disable silent whisper reply suggestions during human conversations.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      enabled: { type: Type.BOOLEAN },
                    },
                    required: ['enabled'],
                  },
                },
              ],
            },
          ],
        },
        callbacks: {
          onopen: () => {
            if (!closed) {
              sendWs(ws, { type: 'ready' });
            }
          },
          onmessage: (msg) => {
            if (closed) return;

            const content = msg.serverContent;
            if (content?.interrupted) {
              sendWs(ws, { type: 'interrupted' });
            }

            const parts = content?.modelTurn?.parts;
            if (parts) {
              for (const part of parts) {
                if (part.inlineData?.data) {
                  sendWs(ws, { type: 'audio', data: part.inlineData.data });
                }
              }
            }

            if (content?.inputTranscription?.text) {
              sendWs(ws, { type: 'input_transcript', text: content.inputTranscription.text });
            }
            if (content?.outputTranscription?.text) {
              sendWs(ws, { type: 'output_transcript', text: content.outputTranscription.text });
            }
            if (content?.turnComplete) {
              sendWs(ws, { type: 'turn_complete' });
            }

            if (msg.toolCall?.functionCalls?.length && session) {
              const responses = [];
              for (const call of msg.toolCall.functionCalls) {
                const name = call.name as LiveToolName | undefined;
                if (name && VALID_LIVE_TOOLS.has(name)) {
                  sendWs(ws, {
                    type: 'tool_action',
                    action: {
                      id: call.id || `call_${Date.now()}`,
                      name,
                      args: (call.args as Record<string, unknown>) || {},
                    },
                  });
                }
                responses.push({
                  id: call.id,
                  name: call.name,
                  response: { status: 'executed' },
                });
              }
              try {
                session.sendToolResponse({ functionResponses: responses });
              } catch {
                // Ignore if session already closing
              }
            }
          },
          onerror: (err) => {
            console.error('[Gemini Live WS error]', err);
            if (!closed) {
              sendWs(ws, { type: 'error', message: 'Live voice session encountered a connection issue.' });
            }
          },
          onclose: () => {
            if (!closed && ws.readyState === WebSocket.OPEN) {
              ws.close();
            }
          },
        },
      });
    } catch (err: unknown) {
      const e = err as { message?: string };
      console.error('[Gemini Live connect failed]', e?.message || err);
      sendWs(ws, {
        type: 'error',
        message: 'Could not start Gemini Live voice session. Please retry.',
      });
      ws.close();
      return;
    }

    ws.on('message', (rawData) => {
      if (!session || closed) return;
      try {
        const parsed = JSON.parse(rawData.toString()) as LiveClientMessage;
        if (parsed.type === 'audio' && typeof parsed.data === 'string' && parsed.data.length <= 262_144) {
          session.sendRealtimeInput({
            audio: { data: parsed.data, mimeType: 'audio/pcm;rate=16000' },
          });
        } else if (
          parsed.type === 'video' &&
          typeof parsed.data === 'string' &&
          parsed.data.length <= 900_000
        ) {
          session.sendRealtimeInput({
            video: { data: parsed.data, mimeType: 'image/jpeg' },
          });
        } else if (parsed.type === 'text' && typeof parsed.text === 'string') {
          const clean = sanitizeText(parsed.text, 500);
          if (clean) {
            session.sendClientContent({
              turns: [{ role: 'user', parts: [{ text: clean }] }],
              turnComplete: true,
            });
          }
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    ws.on('close', () => {
      closed = true;
      try {
        session?.close();
      } catch {
        // Ignore close error
      }
      session = null;
    });
  });
}

async function startServer() {
  const app = createApp();
  const server = http.createServer(app);
  attachLiveVoiceBridge(server);

  if (!IS_PRODUCTION) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      const indexFile = path.join(distDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        res.sendFile(indexFile);
      } else {
        res.status(404).send('Build output not found. Run npm run build first.');
      }
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`AURA Spatial Eyewear server running on http://0.0.0.0:${PORT}`);
  });
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
