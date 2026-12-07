import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { GoogleGenAI, Modality, Type } from '@google/genai';
import type {
  ConversationSuggestionChip,
  GlassesContextIntent,
  GlassesDecisionRequest,
  GlassesDecisionResponse,
  GlassesSuggestionRequest,
  GlassesSuggestionResponse,
  LiveClientMessage,
  LiveServerMessage,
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

const VALID_APPS = new Set<SpatialAppId>(['map', 'coach', 'lens']);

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
            'You are AURA, a real-time spatial AI inside minimalist smart glasses. You see through the wearer’s live camera and hear their voice continuously. Speak concisely in 1-2 natural spoken sentences—never lecture or read markdown. When the user asks to navigate, find a place, open the map, toggle conversation suggestions, or scan objects visually, call the appropriate tool immediately.',
          tools: [
            {
              functionDeclarations: [
                {
                  name: 'open_spatial_map',
                  description:
                    'Open the floating spatial Google Map window and optionally search for a place or destination.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      query: {
                        type: Type.STRING,
                        description: 'Optional place, cafe, landmark, or address to search on the map.',
                      },
                    },
                  },
                },
                {
                  name: 'toggle_conversation_coach',
                  description:
                    'Turn live conversational reply suggestions on or off on the smart glasses display.',
                  parameters: {
                    type: Type.OBJECT,
                    properties: {
                      enabled: { type: Type.BOOLEAN },
                    },
                    required: ['enabled'],
                  },
                },
                {
                  name: 'toggle_vision_lens',
                  description:
                    'Enable or disable live visual object detection reticles over the wearer camera feed.',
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
                const name = call.name;
                if (
                  name === 'open_spatial_map' ||
                  name === 'toggle_conversation_coach' ||
                  name === 'toggle_vision_lens'
                ) {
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
