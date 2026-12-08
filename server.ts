import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI, Modality, Type } from '@google/genai';
import type { AddresseeRoute, OpticalMode, ScrollControlAction } from './src/services/addresseeEngine.ts';
import type {
  EyeComfortZone,
  HuxMemoryCategory,
  HuxToneLabel,
  HuxWorkspaceLanguage,
} from './src/services/huxPersistence.ts';
import type {
  AddresseeDecisionResponse,
  ConversationSuggestionChip,
  GlassesContextIntent,
  GlassesDecisionRequest,
  GlassesDecisionResponse,
  GlassesSuggestionRequest,
  GlassesSuggestionResponse,
  HuxAgentResponse,
  LiveClientMessage,
  LiveServerMessage,
  LiveToolName,
  LocateObjectResponse,
  OpticalDecisionResponse,
  SpatialAppId,
  SpatialScanResponse,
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

const VALID_APPS = new Set<SpatialAppId>(['overlay', 'reader', 'coach', 'optical']);

const VALID_ADDRESSEE_ROUTES = new Set<AddresseeRoute>([
  'ai_assistant',
  'camera_control',
  'object_tracking',
  'spatial_scan',
  'file_reader',
  'human_conversation',
  'ambient_ignore',
]);

// Strictly real optical modes — zero fake color filters
const VALID_OPTICAL_MODES = new Set<OpticalMode>(['clear', 'depth_map']);

const VALID_EYE_ZONES = new Set<EyeComfortZone>([
  'top-right',
  'top-center',
  'top-left',
  'center-right',
  'bottom-center',
]);

const VALID_LANGUAGES = new Set<HuxWorkspaceLanguage>([
  'html',
  'svg',
  'typescript',
  'javascript',
  'markdown',
  'json',
  'css',
  'python',
]);

const VALID_TONES = new Set<HuxToneLabel>(['calm', 'urgent', 'focused', 'casual']);
const VALID_MEMORY_CATEGORIES = new Set<HuxMemoryCategory>(['scan', 'fact', 'preference', 'note']);
const VALID_SCROLL_ACTIONS = new Set<ScrollControlAction>([
  'faster',
  'slower',
  'pause',
  'resume',
  'stop',
  'set_speed',
]);

const VALID_LIVE_TOOLS = new Set<LiveToolName>([
  'scan_scene',
  'track_object',
  'stop_tracking',
  'set_optical_mode',
  'set_camera_zoom',
  'toggle_auto_zoom',
  'open_file',
  'close_file',
  'control_scroll',
  'save_memory',
  'create_spatial_experience',
  'send_user_message',
  'set_hud_opacity',
  'switch_camera',
  'toggle_torch',
  'toggle_conversation_coach',
]);

const URGENCY_RUBRIC = [
  'Ambient silence: no conversational prompt, question, or visual cue warrants interrupting the wearer.',
  'Low ambient note: minor background context; keep glass transparent and unobtrusive.',
  'Helpful cue: clear conversational turn or visual subject where a concise whisper adds value.',
  'High relevance: direct question asked to wearer or explicit visual query.',
  'Immediate assist: time-sensitive turn, direct tough question, or urgent visual context.',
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
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim().slice(0, maxLen);
}

function sanitizeCodeContent(value: unknown, maxLen = 60_000): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, maxLen);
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

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function sendWs(ws: WebSocket, msg: LiveServerMessage): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

async function generateWithFallback(
  ai: GoogleGenAI,
  parts: Array<{ text: string } | { inlineData: { mimeType: 'image/jpeg'; data: string } }>,
  config: Record<string, unknown>,
) {
  const modelOrder = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-4-hydrogen'] as const;
  let lastErr: unknown = null;
  for (let i = 0; i < modelOrder.length; i++) {
    try {
      return await ai.models.generateContent({
        model: modelOrder[i],
        contents: { parts },
        config,
      });
    } catch (err: unknown) {
      lastErr = err;
      const code = (err as { status?: number })?.status;
      if (i < modelOrder.length - 1 && (code === 503 || code === 429 || !code)) {
        await new Promise((r) => setTimeout(r, 420 * (i + 1)));
        continue;
      }
    }
  }
  throw lastErr ?? new Error('Model request failed');
}

export function createApp() {
  const app = express();
  app.use(express.json({ limit: '3mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    const geminiConfigured = getApiKey() !== null;
    res.json({
      status: 'ok',
      agentName: 'HUX',
      geminiConfigured,
      liveVoiceReady: geminiConfigured,
      decisionsReady: geminiConfigured,
      timestamp: Date.now(),
    });
  });

  // 1. Spatial Scan Endpoint: analyzes live back-camera frame + gaze point,
  // stores persistent memory, and synthesizes a frameless Liquid Glass interactive HTML or SVG overlay anchored to the real subject.
  app.post('/api/hux/scan', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const prompt = sanitizeText(body.prompt, 400) || 'Scan what is directly in front of me';
    const frameBase64 = sanitizeBase64(body.frameBase64);
    const gaze =
      body.gazePoint && typeof body.gazePoint === 'object'
        ? (body.gazePoint as { x?: number; y?: number })
        : null;
    const gazeX = typeof gaze?.x === 'number' ? clamp(gaze.x, 0.05, 0.95) : 0.5;
    const gazeY = typeof gaze?.y === 'number' ? clamp(gaze.y, 0.05, 0.95) : 0.5;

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
          'You are HUX Spatial Vision running inside Apple Vision Pro–class smart glasses.',
          `Wearer scan prompt: "${prompt}".`,
          `Wearer eye-gaze normalized focus: (x=${gazeX.toFixed(2)}, y=${gazeY.toFixed(2)}).`,
          `Recent memories: ${JSON.stringify(Array.isArray(body.recentMemories) ? body.recentMemories.slice(0, 4) : [])}.`,
          '',
          'TASK:',
          '1. Inspect the live camera frame (especially near the gaze point) and identify the real subject/object/environment.',
          '2. Return an interactive, frameless spatial overlay designed to float directly OVER the real-world object (NO opaque dark box or closed workspace frame!).',
          '   - Choose overlayKind = "svg" for crisp spatial callouts, vector schematics, dimension arcs, or interactive annotated diagrams over the object (transparent background, glowing crisp hairline strokes #ffffff and #34d399, legible sans labels).',
          '   - OR choose overlayKind = "html" for a live interactive experience (e.g., interactive specs inspector, live unit converter, interactive breakdown, or clickable controls) with `background: transparent`, ultra-clean Apple Vision Pro Liquid Glass translucent elements (`rgba(255,255,255,0.10)`, crisp white typography, zero heavy containers, zero external CDN dependencies).',
          '3. Return normalized anchorRegion `{ x, y, w, h }` in [0..1] near the scanned subject.',
          '4. Return a structured `memoryEntry` summarizing what was scanned so HUX remembers it across sessions.',
          '5. Keep `spokenReply` to 1 crisp sentence.',
        ].join('\n'),
      },
    ];

    if (frameBase64) {
      parts.push({
        inlineData: {
          mimeType: 'image/jpeg',
          data: frameBase64,
        },
      });
    }

    try {
      const response = await generateWithFallback(ai, parts, {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            subject: { type: Type.STRING, description: 'Short 1-3 word name of scanned subject' },
            summary: { type: Type.STRING, description: 'Concise factual analysis of the subject' },
            spokenReply: { type: Type.STRING, description: '1 crisp spoken sentence about the scan' },
            overlayKind: { type: Type.STRING, description: 'Either "svg" or "html"' },
            fileName: { type: Type.STRING, description: 'Filename e.g. espresso-scan.svg or desk-analysis.html' },
            overlayContent: {
              type: Type.STRING,
              description: 'Complete self-contained transparent SVG (<svg ...>) or standalone HTML5 document with transparent background',
            },
            anchorRegion: {
              type: Type.OBJECT,
              properties: {
                x: { type: Type.NUMBER },
                y: { type: Type.NUMBER },
                w: { type: Type.NUMBER },
                h: { type: Type.NUMBER },
              },
              required: ['x', 'y', 'w', 'h'],
            },
          },
          required: [
            'subject',
            'summary',
            'spokenReply',
            'overlayKind',
            'fileName',
            'overlayContent',
            'anchorRegion',
          ],
        },
      });

      const rawText = (response.text || '{}')
        .replace(/^```json\s*/i, '')
        .replace(/```$/i, '')
        .trim();
      const parsed = JSON.parse(rawText) as {
        subject?: string;
        summary?: string;
        spokenReply?: string;
        overlayKind?: string;
        fileName?: string;
        overlayContent?: string;
        anchorRegion?: { x?: number; y?: number; w?: number; h?: number };
      };

      const subject = sanitizeText(parsed.subject, 64) || 'Subject';
      const summary = sanitizeText(parsed.summary, 1200) || `Scanned ${subject} in live view.`;
      const overlayKind: 'html' | 'svg' = parsed.overlayKind === 'svg' ? 'svg' : 'html';
      const defaultExt = overlayKind === 'svg' ? 'svg' : 'html';
      const fileName =
        sanitizeText(parsed.fileName, 80) ||
        `${subject.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.${defaultExt}`;
      const overlayContent = sanitizeCodeContent(parsed.overlayContent, 55_000);
      const ax = clamp(Number(parsed.anchorRegion?.x ?? gazeX - 0.18), 0.05, 0.65);
      const ay = clamp(Number(parsed.anchorRegion?.y ?? gazeY - 0.16), 0.1, 0.58);
      const aw = clamp(Number(parsed.anchorRegion?.w ?? 0.34), 0.22, 0.54);
      const ah = clamp(Number(parsed.anchorRegion?.h ?? 0.34), 0.22, 0.54);

      const result: SpatialScanResponse = {
        timestamp: Date.now(),
        latencyMs: Date.now() - startedAt,
        subject,
        summary,
        spokenReply: sanitizeText(parsed.spokenReply, 220) || `Scanned ${subject}.`,
        overlayKind,
        fileName,
        overlayContent,
        anchorRegion: { x: ax, y: ay, w: aw, h: ah },
        memoryEntry: {
          subject,
          summary,
          category: 'scan',
        },
      };

      res.json(result);
    } catch (err: unknown) {
      const e = err as { status?: number; message?: string };
      const status = typeof e?.status === 'number' && e.status >= 400 && e.status < 600 ? e.status : 502;
      console.error('[HUX Scan error]', e?.message || err);
      res.status(status).json({
        error: 'HUX_SCAN_ERROR',
        message: 'Spatial scan temporarily unavailable.',
      });
    }
  });

  // 2. Open-Vocabulary Object Localization Endpoint: locates ANY user-named object in the live frame
  app.post('/api/hux/locate', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const queryText = sanitizeText(body.query, 120);
    if (!queryText) {
      res.status(400).json({ error: 'INVALID_PAYLOAD', message: 'Target object query is required.' });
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

    const frameBase64 = sanitizeBase64(body.frameBase64);
    const gaze =
      body.gazePoint && typeof body.gazePoint === 'object'
        ? (body.gazePoint as { x?: number; y?: number })
        : null;

    const parts: Array<
      | { text: string }
      | { inlineData: { mimeType: 'image/jpeg'; data: string } }
    > = [
      {
        text: [
          `Locate the object "${queryText}" in this live smart-glasses camera frame.`,
          gaze && typeof gaze.x === 'number' && typeof gaze.y === 'number'
            ? `Wearer eye gaze is near normalized (${gaze.x.toFixed(2)}, ${gaze.y.toFixed(2)}).`
            : '',
          'Return exact normalized bounding box coordinates in [0..1] (x=left, y=top, w=width, h=height) and approximate physical distance in meters.',
          'If not clearly visible, set found=false.',
        ]
          .filter(Boolean)
          .join('\n'),
      },
    ];

    if (frameBase64) {
      parts.push({
        inlineData: {
          mimeType: 'image/jpeg',
          data: frameBase64,
        },
      });
    }

    try {
      const response = await generateWithFallback(ai, parts, {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            found: { type: Type.BOOLEAN },
            label: { type: Type.STRING },
            x: { type: Type.NUMBER },
            y: { type: Type.NUMBER },
            w: { type: Type.NUMBER },
            h: { type: Type.NUMBER },
            distanceMeters: { type: Type.NUMBER },
          },
          required: ['found', 'label', 'x', 'y', 'w', 'h', 'distanceMeters'],
        },
      });

      const rawText = (response.text || '{}')
        .replace(/^```json\s*/i, '')
        .replace(/```$/i, '')
        .trim();
      const parsed = JSON.parse(rawText) as {
        found?: boolean;
        label?: string;
        x?: number;
        y?: number;
        w?: number;
        h?: number;
        distanceMeters?: number;
      };

      const x = clamp(Number(parsed.x ?? 0.35), 0.02, 0.88);
      const y = clamp(Number(parsed.y ?? 0.3), 0.02, 0.88);
      const w = clamp(Number(parsed.w ?? 0.24), 0.06, 1 - x);
      const h = clamp(Number(parsed.h ?? 0.28), 0.06, 1 - y);

      const result: LocateObjectResponse = {
        timestamp: Date.now(),
        latencyMs: Date.now() - startedAt,
        found: Boolean(parsed.found),
        label: sanitizeText(parsed.label, 32) || queryText,
        box: { x, y, w, h },
        distanceMeters: clamp(Number(parsed.distanceMeters ?? 1.5), 0.3, 12),
      };

      res.json(result);
    } catch (err: unknown) {
      const e = err as { status?: number; message?: string };
      const status = typeof e?.status === 'number' && e.status >= 400 && e.status < 600 ? e.status : 502;
      console.error('[HUX Locate error]', e?.message || err);
      res.status(status).json({
        error: 'HUX_LOCATE_ERROR',
        message: 'Object localization unavailable.',
      });
    }
  });

  // 3. Calibrated Decision Router (gemini-decision-1)
  app.post('/api/glasses/decide', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const obj = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const payload: GlassesDecisionRequest = {
      transcript: sanitizeText(obj.transcript, 900),
      recentTurns: sanitizeRecentTurns(obj.recentTurns),
      detectedObjects: sanitizeStringList(obj.detectedObjects, 8, 40),
      activeApps: Array.isArray(obj.activeApps)
        ? obj.activeApps.filter((a): a is SpatialAppId => VALID_APPS.has(a as SpatialAppId))
        : [],
      suggestionsEnabled: Boolean(obj.suggestionsEnabled),
      frameBase64: sanitizeBase64(obj.frameBase64),
    };

    const ai = getV1BetaAi();
    if (!ai) {
      res.status(503).json({ error: 'GEMINI_API_KEY_MISSING', message: 'GEMINI_API_KEY is not configured.' });
      return;
    }

    const inputBlocks: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; data: string; mime_type: 'image/jpeg'; resolution: 'low' }
    > = [{ type: 'text', text: JSON.stringify(payload) }];
    if (payload.frameBase64) {
      inputBlocks.push({ type: 'image', data: payload.frameBase64, mime_type: 'image/jpeg', resolution: 'low' });
    }

    try {
      const response = await ai.decisions.create({
        model: 'gemini-decision-1',
        input: inputBlocks,
        questions: {
          should_suggest: {
            type: 'noul',
            instructions: 'Should the smart glasses quietly display a brief conversational whisper right now?',
            criteria: {
              true_description: 'Direct question or visual subject where a short whisper helps.',
              false_description: 'Filler noise, silence, or routine chatter.',
            },
          },
          context_intent: {
            type: 'choice',
            instructions: 'Classify the single most helpful spatial eyewear intent.',
            criteria: {
              conversation_reply: 'Active dialogue benefiting from concise reply chips.',
              navigation_map: 'Conversation mentions a place or destination.',
              scene_insight: 'Visual subject merits brief factual identification.',
              quick_action: 'Clear follow-up eyewear action.',
              stay_silent: 'Keep the glasses transparent.',
            },
          },
          urgency: {
            type: 'score',
            instructions: 'Score urgency on a 0-4 rubric.',
            criteria: URGENCY_RUBRIC,
          },
        },
      });

      const answers = response.answers;
      const suggestAns = answers?.should_suggest;
      const intentAns = answers?.context_intent;
      const urgencyAns = answers?.urgency;
      if (suggestAns?.type !== 'noul' || intentAns?.type !== 'choice' || urgencyAns?.type !== 'score') {
        res.status(502).json({ error: 'UNEXPECTED_DECISION_SCHEMA', message: 'Unexpected decision response.' });
        return;
      }

      const chosenIntent: GlassesContextIntent = VALID_INTENTS.has(intentAns.choice as GlassesContextIntent)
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
          label: URGENCY_RUBRIC[Math.round(urgencyAns.score)] ?? URGENCY_RUBRIC[2],
        },
      };
      res.json(result);
    } catch (err: unknown) {
      const e = err as { status?: number; message?: string };
      res.status(typeof e?.status === 'number' ? e.status : 502).json({
        error: 'DECISIONS_API_ERROR',
        message: 'Unable to evaluate live context.',
      });
    }
  });

  // 4. Calibrated Stage 2 Addressee Disambiguation (gemini-decision-1)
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
      res.status(503).json({ error: 'GEMINI_API_KEY_MISSING', message: 'GEMINI_API_KEY is not configured.' });
      return;
    }

    const inputBlocks: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; data: string; mime_type: 'image/jpeg'; resolution: 'low' }
    > = [
      {
        type: 'text',
        text: JSON.stringify({
          task: 'Determine whether the wearer is speaking TO their HUX AI glasses or TO another human.',
          utterance,
          recentTurns: sanitizeRecentTurns(body.recentTurns),
          personInView: Boolean(body.personInView),
          activeVoiceSession: Boolean(body.activeVoiceSession),
          vocalTone: sanitizeText(body.vocalTone, 24) || 'calm',
        }),
      },
    ];
    const frameBase64 = sanitizeBase64(body.frameBase64);
    if (frameBase64) {
      inputBlocks.push({ type: 'image', data: frameBase64, mime_type: 'image/jpeg', resolution: 'low' });
    }

    try {
      const response = await ai.decisions.create({
        model: 'gemini-decision-1',
        input: inputBlocks,
        questions: {
          addressed_to_ai: {
            type: 'noul',
            instructions: 'Is the wearer speaking directly to their HUX smart glasses AI?',
            criteria: {
              true_description: 'Wearer addresses HUX, asks to scan/track/zoom/depth, opens files, controls scroll, or asks a personal AI query.',
              false_description: 'Wearer is speaking socially to another human being or ambient noise.',
            },
          },
          speech_route: {
            type: 'choice',
            instructions: 'Classify the addressee channel.',
            criteria: {
              ai_assistant: 'General AI question, memory recall, or interactive overlay request.',
              spatial_scan: 'Scan or analyze what is in front of the wearer.',
              object_tracking: 'Track or focus on any named object or person.',
              file_reader: 'Open, read, or scroll a stored file.',
              camera_control: 'Predict depth, clear view, zoom, or camera switch.',
              human_conversation: 'Spoken to another human person.',
              ambient_ignore: 'Ambient noise or filler.',
            },
          },
        },
      });

      const addrAns = response.answers?.addressed_to_ai;
      const routeAns = response.answers?.speech_route;
      if (addrAns?.type !== 'noul' || routeAns?.type !== 'choice') {
        res.status(502).json({ error: 'UNEXPECTED_DECISION_SCHEMA', message: 'Unexpected addressee response.' });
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
      const e = err as { status?: number };
      res.status(typeof e?.status === 'number' ? e.status : 502).json({
        error: 'ADDRESSEE_DECISION_ERROR',
        message: 'Unable to classify speech addressee.',
      });
    }
  });

  // 5. Continuous Optical Adaptation & Auto-Zoom Controller (ONLY Clear & Real Neural Depth)
  app.post('/api/glasses/optical-decide', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const meanLuma = typeof body.meanLuma === 'number' ? clamp(body.meanLuma, 0, 1) : 0.5;
    const darkPixelRatio = typeof body.darkPixelRatio === 'number' ? clamp(body.darkPixelRatio, 0, 1) : 0;
    const edgeContrast = typeof body.edgeContrast === 'number' ? clamp(body.edgeContrast, 0, 1) : 0.25;
    const currentMode: OpticalMode = VALID_OPTICAL_MODES.has(body.currentMode as OpticalMode)
      ? (body.currentMode as OpticalMode)
      : 'clear';
    const autoZoomActive = Boolean(body.autoZoomActive);
    const trackedDist =
      typeof body.trackedObjectDistanceMeters === 'number'
        ? clamp(body.trackedObjectDistanceMeters, 0.4, 12)
        : null;

    const ai = getV1BetaAi();
    if (!ai) {
      res.status(503).json({ error: 'GEMINI_API_KEY_MISSING', message: 'GEMINI_API_KEY is not configured.' });
      return;
    }

    const inputBlocks: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; data: string; mime_type: 'image/jpeg'; resolution: 'low' }
    > = [
      {
        type: 'text',
        text: JSON.stringify({
          task: 'HUX Smart Glasses real optical zoom & neural depth decision.',
          photometry: { meanLuma, darkPixelRatio, edgeContrast },
          currentMode,
          autoZoomActive,
          trackedObjectDistanceMeters: trackedDist,
        }),
      },
    ];
    const frameBase64 = sanitizeBase64(body.frameBase64);
    if (frameBase64) {
      inputBlocks.push({ type: 'image', data: frameBase64, mime_type: 'image/jpeg', resolution: 'low' });
    }

    try {
      const response = await ai.decisions.create({
        model: 'gemini-decision-1',
        input: inputBlocks,
        questions: {
          is_dark_environment: {
            type: 'noul',
            instructions: 'Is the environment very dim/dark?',
            criteria: {
              true_description: 'Very low luminance (< 0.2) or high shadow ratio.',
              false_description: 'Normally lit environment.',
            },
          },
          recommended_optical_mode: {
            type: 'choice',
            instructions: 'Choose between clear 1:1 passthrough and real neural depth_map.',
            criteria: {
              clear: 'Normal clear optical passthrough.',
              depth_map: 'User is inspecting spatial depth or obstacles needing real neural depth prediction.',
            },
          },
          auto_zoom_needed: {
            type: 'noul',
            instructions: 'Should the optics zoom in on a tracked object or distant detail?',
            criteria: {
              true_description: 'Tracked object at distance > 1.4m or fine distant detail.',
              false_description: 'Keep 1.0x wide view.',
            },
          },
        },
      });

      const darkAns = response.answers?.is_dark_environment;
      const modeAns = response.answers?.recommended_optical_mode;
      const zoomAns = response.answers?.auto_zoom_needed;
      if (darkAns?.type !== 'noul' || modeAns?.type !== 'choice' || zoomAns?.type !== 'noul') {
        res.status(502).json({ error: 'UNEXPECTED_DECISION_SCHEMA', message: 'Unexpected optical decision.' });
        return;
      }

      const modeChoice: OpticalMode = VALID_OPTICAL_MODES.has(modeAns.choice as OpticalMode)
        ? (modeAns.choice as OpticalMode)
        : currentMode;
      const autoZoomPassed = zoomAns.noul >= 0.55 || autoZoomActive;
      let recommendedZoom = 1.0;
      if (autoZoomPassed) {
        recommendedZoom =
          trackedDist !== null
            ? Number(clamp(1.0 + trackedDist * 0.62, 1.4, 4.4).toFixed(2))
            : Number(clamp(1.6 + zoomAns.noul * 1.4, 1.5, 3.6).toFixed(2));
      }

      const result: OpticalDecisionResponse = {
        timestamp: Date.now(),
        latencyMs: Date.now() - startedAt,
        isDarkEnvironment: { probability: darkAns.noul, confidence: darkAns.confidence, passed: darkAns.noul >= 0.58 },
        recommendedMode: { choice: modeChoice, confidence: modeAns.confidence, probabilities: modeAns.probabilities },
        autoZoomNeeded: { probability: zoomAns.noul, confidence: zoomAns.confidence, passed: autoZoomPassed },
        recommendedZoom,
      };
      res.json(result);
    } catch (err: unknown) {
      const e = err as { status?: number };
      res.status(typeof e?.status === 'number' ? e.status : 502).json({
        error: 'OPTICAL_DECISION_ERROR',
        message: 'Unable to evaluate optical adaptation.',
      });
    }
  });

  // 6. HUX Autonomous Spatial Agent (Interactive Spatial HTML/SVG, Memory, Files, Universal Tracking, Auto-Scroll)
  app.post('/api/hux/agent', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const prompt = sanitizeText(body.prompt, 1400);
    if (!prompt) {
      res.status(400).json({ error: 'INVALID_PAYLOAD', message: 'Agent prompt is required.' });
      return;
    }

    const ai = getV1BetaAi();
    if (!ai) {
      res.status(503).json({ error: 'GEMINI_API_KEY_MISSING', message: 'GEMINI_API_KEY is not configured.' });
      return;
    }

    const rawProfile = (body.userProfile && typeof body.userProfile === 'object'
      ? body.userProfile
      : {}) as Record<string, unknown>;
    const displayName = sanitizeText(rawProfile.displayName, 60) || 'Wearer';
    const preferredAddress = sanitizeText(rawProfile.preferredAddress, 60) || displayName;
    const hudOpacity =
      typeof rawProfile.hudOpacity === 'number' ? clamp(rawProfile.hudOpacity, 0.2, 1) : 0.84;
    const vocalTone: HuxToneLabel = VALID_TONES.has(body.vocalTone as HuxToneLabel)
      ? (body.vocalTone as HuxToneLabel)
      : 'calm';
    const frameBase64 = sanitizeBase64(body.frameBase64);

    const needsWebSearch =
      /\b(?:search|google|latest|news|weather|price|stock|current|who\s+is|look\s+up|find\s+out)\b/i.test(prompt);
    let groundedContext = '';
    const webSources: Array<{ title: string; uri: string }> = [];

    if (needsWebSearch) {
      try {
        const searchResp = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents: `Concise factual answer for eyewear query: ${prompt}`,
          config: { tools: [{ googleSearch: {} }] },
        });
        groundedContext = sanitizeText(searchResp.text || '', 900);
        for (const chunk of searchResp.candidates?.[0]?.groundingMetadata?.groundingChunks ?? []) {
          if (chunk.web?.uri && chunk.web?.title) {
            webSources.push({
              title: sanitizeText(chunk.web.title, 90),
              uri: sanitizeText(chunk.web.uri, 300),
            });
          }
        }
      } catch {
        // Proceed without search grounding
      }
    }

    const parts: Array<
      | { text: string }
      | { inlineData: { mimeType: 'image/jpeg'; data: string } }
    > = [
      {
        text: [
          'You are HUX, an autonomous Apple Vision Pro–class spatial AI agent inside smart glasses.',
          `Wearer: ${displayName} (Address as: "${preferredAddress}"). Tone: ${vocalTone}.`,
          `Stored Files: ${JSON.stringify(Array.isArray(body.activeFiles) ? body.activeFiles.slice(0, 8) : [])}.`,
          `Persistent Memories: ${JSON.stringify(Array.isArray(body.recentMemories) ? body.recentMemories.slice(0, 8) : [])}.`,
          `Tracked Object: ${body.trackedObject ? JSON.stringify(body.trackedObject) : 'none'}.`,
          groundedContext ? `Web Grounding:\n${groundedContext}` : '',
          `Wearer Request: "${prompt}"`,
          '',
          'RULES:',
          '1. Keep spokenReply ultra-concise (1-2 crisp sentences).',
          '2. When generating visual/interactive content (HTML or SVG), design it as a FRAMELESS translucent Liquid Glass spatial overlay (background: transparent; subtle rgba(255,255,255,0.10) glass elements, zero closed dark box frames, zero icons, crisp typography) that floats directly over the real world.',
          '3. If the wearer tells you a fact/preference to remember, populate `createMemory`.',
          '4. If the wearer asks to open a stored file, set `opticalAction.openFileQuery`. If controlling scroll speed, set `opticalAction.scrollAction` / `scrollSpeed`.',
          '5. If tracking ANY object (cup, laptop, person, car, etc.), set `opticalAction.trackTarget`.',
          '6. Optical modes are strictly ONLY `clear` or `depth_map` (real neural depth).',
        ]
          .filter(Boolean)
          .join('\n'),
      },
    ];

    if (frameBase64) {
      parts.push({ inlineData: { mimeType: 'image/jpeg', data: frameBase64 } });
    }

    try {
      const response = await generateWithFallback(ai, parts, {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            spokenReply: { type: Type.STRING },
            notification: { type: Type.STRING },
            hasFile: { type: Type.BOOLEAN },
            createFile: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING },
                language: { type: Type.STRING, description: 'html, svg, markdown, typescript, javascript, json' },
                content: { type: Type.STRING },
                pinnedToHud: { type: Type.BOOLEAN },
                opacity: { type: Type.NUMBER },
              },
            },
            hasMemory: { type: Type.BOOLEAN },
            createMemory: {
              type: Type.OBJECT,
              properties: {
                subject: { type: Type.STRING },
                summary: { type: Type.STRING },
                category: { type: Type.STRING, description: 'scan, fact, preference, note' },
              },
            },
            hasMessage: { type: Type.BOOLEAN },
            createMessage: {
              type: Type.OBJECT,
              properties: {
                recipient: { type: Type.STRING },
                body: { type: Type.STRING },
                status: { type: Type.STRING },
              },
            },
            hasOpticalAction: { type: Type.BOOLEAN },
            opticalAction: {
              type: Type.OBJECT,
              properties: {
                mode: { type: Type.STRING, description: 'clear or depth_map' },
                zoom: { type: Type.NUMBER },
                autoZoom: { type: Type.BOOLEAN },
                trackTarget: { type: Type.STRING },
                stopTracking: { type: Type.BOOLEAN },
                hudOpacity: { type: Type.NUMBER },
                openFileQuery: { type: Type.STRING },
                scrollAction: { type: Type.STRING },
                scrollSpeed: { type: Type.NUMBER },
              },
            },
          },
          required: ['spokenReply', 'notification', 'hasFile', 'hasMemory', 'hasMessage', 'hasOpticalAction'],
        },
      });

      const rawText = (response.text || '{}')
        .replace(/^```json\s*/i, '')
        .replace(/```$/i, '')
        .trim();
      const parsed = JSON.parse(rawText) as {
        spokenReply?: string;
        notification?: string;
        hasFile?: boolean;
        createFile?: {
          name?: string;
          language?: string;
          content?: string;
          pinnedToHud?: boolean;
          opacity?: number;
        };
        hasMemory?: boolean;
        createMemory?: { subject?: string; summary?: string; category?: string };
        hasMessage?: boolean;
        createMessage?: { recipient?: string; body?: string; status?: string };
        hasOpticalAction?: boolean;
        opticalAction?: {
          mode?: string;
          zoom?: number;
          autoZoom?: boolean;
          trackTarget?: string;
          stopTracking?: boolean;
          hudOpacity?: number;
          openFileQuery?: string;
          scrollAction?: string;
          scrollSpeed?: number;
        };
      };

      let createdOrUpdatedFile: HuxAgentResponse['createdOrUpdatedFile'] = null;
      if (parsed.hasFile && parsed.createFile?.content) {
        const lang = VALID_LANGUAGES.has(parsed.createFile.language as HuxWorkspaceLanguage)
          ? (parsed.createFile.language as HuxWorkspaceLanguage)
          : 'html';
        createdOrUpdatedFile = {
          name: sanitizeText(parsed.createFile.name, 80) || `overlay.${lang}`,
          language: lang,
          content: sanitizeCodeContent(parsed.createFile.content, 58_000),
          pinnedToHud: parsed.createFile.pinnedToHud ?? true,
          opacity:
            typeof parsed.createFile.opacity === 'number'
              ? clamp(parsed.createFile.opacity, 0.25, 1)
              : hudOpacity,
        };
      }

      let createdMemory: HuxAgentResponse['createdMemory'] = null;
      if (parsed.hasMemory && parsed.createMemory?.subject && parsed.createMemory?.summary) {
        createdMemory = {
          subject: sanitizeText(parsed.createMemory.subject, 100),
          summary: sanitizeText(parsed.createMemory.summary, 1500),
          category: VALID_MEMORY_CATEGORIES.has(parsed.createMemory.category as HuxMemoryCategory)
            ? (parsed.createMemory.category as HuxMemoryCategory)
            : 'fact',
        };
      }

      let createdMessage: HuxAgentResponse['createdMessage'] = null;
      if (parsed.hasMessage && parsed.createMessage?.recipient && parsed.createMessage?.body) {
        createdMessage = {
          recipient: sanitizeText(parsed.createMessage.recipient, 80),
          body: sanitizeText(parsed.createMessage.body, 800),
          tone: vocalTone,
          status: parsed.createMessage.status === 'draft' ? 'draft' : 'sent',
        };
      }

      let opticalAction: HuxAgentResponse['opticalAction'] = null;
      if (parsed.hasOpticalAction && parsed.opticalAction) {
        const oa = parsed.opticalAction;
        opticalAction = {
          mode: VALID_OPTICAL_MODES.has(oa.mode as OpticalMode) ? (oa.mode as OpticalMode) : undefined,
          zoom: typeof oa.zoom === 'number' && oa.zoom >= 1 && oa.zoom <= 6 ? oa.zoom : undefined,
          autoZoom: typeof oa.autoZoom === 'boolean' ? oa.autoZoom : undefined,
          trackTarget: oa.trackTarget ? sanitizeText(oa.trackTarget, 60) : undefined,
          stopTracking: typeof oa.stopTracking === 'boolean' ? oa.stopTracking : undefined,
          hudOpacity:
            typeof oa.hudOpacity === 'number'
              ? clamp(oa.hudOpacity > 1 ? oa.hudOpacity / 100 : oa.hudOpacity, 0.2, 1)
              : undefined,
          openFileQuery: oa.openFileQuery ? sanitizeText(oa.openFileQuery, 80) : undefined,
          scrollAction: VALID_SCROLL_ACTIONS.has(oa.scrollAction as ScrollControlAction)
            ? (oa.scrollAction as ScrollControlAction)
            : undefined,
          scrollSpeed:
            typeof oa.scrollSpeed === 'number' ? clamp(oa.scrollSpeed, 0.25, 4.0) : undefined,
        };
      }

      const result: HuxAgentResponse = {
        timestamp: Date.now(),
        latencyMs: Date.now() - startedAt,
        spokenReply: sanitizeText(parsed.spokenReply, 340) || `Done, ${preferredAddress}.`,
        notification: sanitizeText(parsed.notification, 80) || 'Done',
        createdOrUpdatedFile,
        createdMemory,
        createdMessage,
        opticalAction,
        webSources: webSources.slice(0, 3),
      };
      res.json(result);
    } catch (err: unknown) {
      const e = err as { status?: number; message?: string };
      console.error('[HUX Agent error]', e?.message || err);
      res.status(typeof e?.status === 'number' ? e.status : 502).json({
        error: 'HUX_AGENT_ERROR',
        message: 'HUX agent temporarily unavailable.',
      });
    }
  });

  // 7. Silent Conversation Coach Suggestions
  app.post('/api/glasses/suggest', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const obj = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const payload: GlassesSuggestionRequest = {
      transcript: sanitizeText(obj.transcript, 1200),
      recentTurns: sanitizeRecentTurns(obj.recentTurns),
      detectedObjects: sanitizeStringList(obj.detectedObjects, 8, 40),
      contextIntent: VALID_INTENTS.has(obj.contextIntent as GlassesContextIntent)
        ? (obj.contextIntent as GlassesContextIntent)
        : undefined,
      frameBase64: sanitizeBase64(obj.frameBase64),
    };

    const ai = getV1BetaAi();
    if (!ai) {
      res.status(503).json({ error: 'GEMINI_API_KEY_MISSING', message: 'GEMINI_API_KEY is not configured.' });
      return;
    }

    const parts: Array<
      | { text: string }
      | { inlineData: { mimeType: 'image/jpeg'; data: string } }
    > = [
      {
        text: [
          'Generate an ultra-brief whisper (<12 words) and 2 concise reply options for smart glasses.',
          `Transcript: ${payload.transcript || '(visual scene)'}`,
          `Recent turns: ${JSON.stringify(payload.recentTurns ?? [])}`,
        ].join('\n'),
      },
    ];
    if (payload.frameBase64) {
      parts.push({ inlineData: { mimeType: 'image/jpeg', data: payload.frameBase64 } });
    }

    try {
      const response = await generateWithFallback(ai, parts, {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            whisper: { type: Type.STRING },
            suggestions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  text: { type: Type.STRING },
                  tone: { type: Type.STRING },
                },
                required: ['text', 'tone'],
              },
            },
          },
          required: ['whisper', 'suggestions'],
        },
      });

      const parsed = JSON.parse(
        (response.text || '{}').replace(/^```json\s*/i, '').replace(/```$/i, '').trim(),
      ) as { whisper?: string; suggestions?: Array<{ text?: string; tone?: string }> };

      const validTones = new Set(['direct', 'warm', 'insight', 'question']);
      const chips: ConversationSuggestionChip[] = (parsed.suggestions ?? [])
        .slice(0, 3)
        .map((item, idx) => ({
          id: `sug_${Date.now()}_${idx}`,
          text: sanitizeText(item.text, 84),
          tone: (validTones.has(item.tone ?? '')
            ? item.tone
            : 'direct') as ConversationSuggestionChip['tone'],
        }))
        .filter((c) => c.text.length > 0);

      const result: GlassesSuggestionResponse = {
        timestamp: Date.now(),
        latencyMs: Date.now() - startedAt,
        whisper: sanitizeText(parsed.whisper, 100) || '',
        suggestions: chips,
        suggestedPlaceQuery: null,
      };
      res.json(result);
    } catch (err: unknown) {
      const e = err as { status?: number };
      res.status(typeof e?.status === 'number' ? e.status : 502).json({
        error: 'SUGGESTION_API_ERROR',
        message: 'Live suggestion service busy.',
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
    if (pathname !== '/ws/live') return;
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', async (ws: WebSocket) => {
    const liveAi = getV1BetaAi();
    if (!liveAi) {
      sendWs(ws, { type: 'error', message: 'Voice AI requires GEMINI_API_KEY.' });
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
            voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Zephyr' } },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          proactivity: {
            proactiveAudio: true,
            proactiveVideo: true,
          },
          systemInstruction:
            'You are HUX ("Hey HUX" / "Hey Hugs"), an ultra-minimal Apple Vision Pro–class spatial AI inside smart glasses. If the wearer is talking to another human, stay silent. When addressed, reply in 1-2 natural sentences and immediately invoke tools: `scan_scene` when asked to scan what is in front of them; `track_object` for ANY object or person they name; `set_optical_mode` for `clear` or real neural `depth_map`; `open_file` when asked to show/open a file; `control_scroll` when asked to scroll faster/slower/pause/resume; `save_memory` to remember important facts; `create_spatial_experience` for interactive HTML/SVG overlays floating in space.',
          tools: [
            {
              functionDeclarations: [
                {
                  name: 'scan_scene',
                  description:
                    'Scan the real-world object or scene in front of the wearer, save a persistent memory, and project an interactive frameless HTML/SVG spatial overlay anchored to the subject.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      prompt: { type: Type.STRING, description: 'What to scan or focus analysis on.' },
                    },
                  },
                },
                {
                  name: 'track_object',
                  description: 'Lock real-time visual tracking onto ANY object or subject the wearer names (e.g. cup, laptop, car, person, bottle).',
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      target: { type: Type.STRING, description: 'Name or description of the object to track.' },
                    },
                    required: ['target'],
                  },
                },
                {
                  name: 'stop_tracking',
                  description: 'Stop tracking the current object.',
                  parameters: { type: Type.OBJECT, properties: {} },
                },
                {
                  name: 'set_optical_mode',
                  description: 'Switch between clear 1:1 optical passthrough (`clear`) and real neural monocular depth estimation (`depth_map`).',
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      mode: { type: Type.STRING, description: 'Either "clear" or "depth_map".' },
                    },
                    required: ['mode'],
                  },
                },
                {
                  name: 'set_camera_zoom',
                  description: 'Zoom eyewear optics between 1.0x and 6.0x.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: { zoom: { type: Type.NUMBER } },
                    required: ['zoom'],
                  },
                },
                {
                  name: 'toggle_auto_zoom',
                  description: 'Enable or disable continuous AI auto-zoom.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: { enabled: { type: Type.BOOLEAN } },
                    required: ['enabled'],
                  },
                },
                {
                  name: 'open_file',
                  description: 'Open a stored file or document on the lens with auto-scrolling enabled.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      query: { type: Type.STRING, description: 'File name or topic query.' },
                    },
                    required: ['query'],
                  },
                },
                {
                  name: 'close_file',
                  description: 'Close the currently open floating file reader.',
                  parameters: { type: Type.OBJECT, properties: {} },
                },
                {
                  name: 'control_scroll',
                  description: 'Adjust auto-scroll playback and speed on the open file reader.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      action: { type: Type.STRING, description: 'faster, slower, pause, resume, stop, set_speed' },
                      speed: { type: Type.NUMBER, description: 'Optional speed multiplier 0.25 to 4.0' },
                    },
                    required: ['action'],
                  },
                },
                {
                  name: 'save_memory',
                  description: 'Store an important fact, preference, or note in persistent Firestore memory.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      subject: { type: Type.STRING },
                      summary: { type: Type.STRING },
                      category: { type: Type.STRING, description: 'scan, fact, preference, or note' },
                    },
                    required: ['subject', 'summary'],
                  },
                },
                {
                  name: 'create_spatial_experience',
                  description: 'Create an interactive frameless HTML or SVG spatial overlay on the virtual grid.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      prompt: { type: Type.STRING },
                    },
                    required: ['prompt'],
                  },
                },
                {
                  name: 'send_user_message',
                  description: 'Store or send a message to a recipient.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      recipient: { type: Type.STRING },
                      body: { type: Type.STRING },
                    },
                    required: ['recipient', 'body'],
                  },
                },
                {
                  name: 'set_hud_opacity',
                  description: 'Adjust Liquid Glass overlay opacity between 0.2 and 1.0.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: { opacity: { type: Type.NUMBER } },
                    required: ['opacity'],
                  },
                },
                {
                  name: 'switch_camera',
                  description: 'Switch camera mode between environment, selfie, or dual.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: { mode: { type: Type.STRING } },
                    required: ['mode'],
                  },
                },
                {
                  name: 'toggle_torch',
                  description: 'Turn camera flashlight on or off.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: { enabled: { type: Type.BOOLEAN } },
                    required: ['enabled'],
                  },
                },
              ],
            },
          ],
        },
        callbacks: {
          onopen: () => {
            if (!closed) sendWs(ws, { type: 'ready' });
          },
          onmessage: (msg) => {
            if (closed) return;
            const content = msg.serverContent;
            if (content?.interrupted) sendWs(ws, { type: 'interrupted' });
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                sendWs(ws, { type: 'audio', data: part.inlineData.data });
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
                // Ignore if closing
              }
            }
          },
          onerror: (err) => {
            console.error('[Gemini Live WS error]', err);
            if (!closed) {
              sendWs(ws, { type: 'error', message: 'Live voice session interrupted.' });
            }
          },
          onclose: () => {
            if (!closed && ws.readyState === WebSocket.OPEN) ws.close();
          },
        },
      });
    } catch (err: unknown) {
      console.error('[Gemini Live connect failed]', err);
      sendWs(ws, { type: 'error', message: 'Could not start Gemini Live session.' });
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
        } else if (parsed.type === 'video' && typeof parsed.data === 'string' && parsed.data.length <= 900_000) {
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
        // Ignore malformed frame
      }
    });

    ws.on('close', () => {
      closed = true;
      try {
        session?.close();
      } catch {
        // Ignore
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
    console.log(`HUX Spatial Eyewear server running on http://0.0.0.0:${PORT}`);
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
