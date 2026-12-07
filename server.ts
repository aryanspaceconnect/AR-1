import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import type {
  DecisionEventType,
  GauntletDecisionResult,
  KinematicTelemetryPayload,
  RelicKind,
  StoneId,
  SubjectIntentAction,
} from './src/services/decisionTypes.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

const VALID_EVENTS = new Set<DecisionEventType>([
  'snap',
  'spawn',
  'handoff',
  'scan',
  'subject_action',
]);
const VALID_STONES = new Set<StoneId>(['power', 'space', 'reality', 'soul', 'time', 'mind']);
const VALID_RELICS = new Set<RelicKind>([
  'arc_reactor',
  'tesseract',
  'agamotto_seal',
  'nanotech_monolith',
  'quantum_core',
]);
const VALID_SUBJECT_INTENTS = new Set<SubjectIntentAction>([
  'disintegrate',
  'transfer',
  'portal',
  'inspect',
]);

const BLIP_RUBRIC_CRITERIA = [
  'Dormant tremor: weak hand jitter or partial finger contact with no snap impulse.',
  'Localized ripple: crisp snap impulse releasing a minor kinetic pulse affecting only nearby sparks.',
  'Tactical disintegration: decisive snap disintegrating a single target artifact into ash.',
  'Sector convergence: high-energy full-gauntlet snap disintegrating multiple spatial artifacts with strong ash winds.',
  'Universal Blip: peak harmonic six-stone snap triggering maximum shockwave and total field disintegration.',
];

let cachedDecisionsAi: GoogleGenAI | null = null;
function getDecisionsAi(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  if (!cachedDecisionsAi) {
    cachedDecisionsAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedDecisionsAi;
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

function sanitizePayload(raw: unknown): KinematicTelemetryPayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const eventType = obj.eventType as DecisionEventType;
  if (!VALID_EVENTS.has(eventType)) return null;

  const handedness = obj.handedness === 'Left' ? 'Left' : 'Right';
  const frameBase64 =
    typeof obj.frameBase64 === 'string' &&
    obj.frameBase64.length > 0 &&
    obj.frameBase64.length <= 2_500_000 &&
    /^[A-Za-z0-9+/=]+$/.test(obj.frameBase64)
      ? obj.frameBase64
      : undefined;

  const selectedSubjectLabel =
    typeof obj.selectedSubjectLabel === 'string'
      ? obj.selectedSubjectLabel.slice(0, 48).replace(/[^a-zA-Z0-9 _-]/g, '')
      : undefined;

  return {
    eventType,
    handedness,
    twoHandsPresent: Boolean(obj.twoHandsPresent),
    depthCm: clampNumber(obj.depthCm, 5, 400, 55),
    palmLengthCm: clampNumber(obj.palmLengthCm, 3, 25, 10),
    palmWidthCm: clampNumber(obj.palmWidthCm, 3, 20, 8.5),
    pinchApertureNorm: clampNumber(obj.pinchApertureNorm, 0, 4, 0.8),
    snapApertureNorm: clampNumber(obj.snapApertureNorm, 0, 4, 0.8),
    snapSeparationVelocity: clampNumber(obj.snapSeparationVelocity, -50, 50, 0),
    middleToPalmDropRate: clampNumber(obj.middleToPalmDropRate, -50, 50, 0),
    fingerCurlAverage: clampNumber(obj.fingerCurlAverage, 0, 1, 0.3),
    palmFacingCamera: clampNumber(obj.palmFacingCamera, -1, 1, 0),
    handSpeedCms: clampNumber(obj.handSpeedCms, 0, 1000, 0),
    interHandDistanceCm:
      typeof obj.interHandDistanceCm === 'number' && Number.isFinite(obj.interHandDistanceCm)
        ? clampNumber(obj.interHandDistanceCm, 0, 300, 30)
        : null,
    stonesLockedCount: Math.round(clampNumber(obj.stonesLockedCount, 0, 6, 6)),
    activeRelicCount: Math.round(clampNumber(obj.activeRelicCount, 0, 20, 0)),
    dualCamMode: Boolean(obj.dualCamMode),
    selectedSubjectLabel,
    frameBase64,
  };
}

export function createApp() {
  const app = express();
  app.use(express.json({ limit: '4mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      decisionsConfigured: getDecisionsAi() !== null,
      timestamp: Date.now(),
    });
  });

  app.post('/api/decide', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const payload = sanitizePayload(req.body);
    if (!payload) {
      res.status(400).json({
        error: 'INVALID_TELEMETRY_PAYLOAD',
        message: 'Expected a valid kinematic telemetry payload with eventType.',
      });
      return;
    }

    const decisionsAi = getDecisionsAi();
    if (!decisionsAi) {
      res.status(503).json({
        error: 'GEMINI_API_KEY_MISSING',
        message: 'GEMINI_API_KEY is not configured on the server for Gemini Decisions API evaluation.',
      });
      return;
    }

    const { frameBase64, ...telemetryForModel } = payload;

    const inputBlocks: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; data: string; mime_type: 'image/jpeg'; resolution: 'low' }
    > = [
      {
        type: 'text',
        text:
          'Iron Man Mark LXXXV Nano Gauntlet real-time spatial hand kinematics telemetry:\n' +
          JSON.stringify(telemetryForModel) +
          '\nEvaluate the hand posture, snap impulse dynamics, depth geometry, dual-camera target intent, and optional camera frame.',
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

    const questions: Record<string, any> = {
      snap_intent: {
        type: 'noul',
        instructions:
          'Does the hand telemetry and visual posture represent a deliberate finger snap gesture (thumb-index or thumb-middle) with rapid release?',
        criteria: {
          true_description:
            'Event is snap or shows strong positive snapSeparationVelocity (> 1.25), crisp release strike, curled supporting fingers, and deliberate snap hand posture.',
          false_description:
            'Open hand, casual wave, gentle pinch, object carry, or minor tracking jitter without a snap release.',
        },
      },
      dominant_stone: {
        type: 'choice',
        instructions:
          'Which of the six Infinity Stones best resonates with the hand kinematics, velocity, depth proximity, and spatial interaction context?',
        criteria: {
          mind: 'Centered, poised, calm open-hand focus or balanced full-gauntlet alignment.',
          power: 'High hand speed, strong curl/clench force, close camera depth, or explosive snap energy.',
          reality: 'Mid-range sculpting posture, fine pinch manipulation, or morphing spatial field.',
          soul: 'Warm dual-hand proximity or deliberate handoff transfer between both hands.',
          space: 'Wide two-hand span, distant depth, rapid sweeping motion, or spatial teleportation reach.',
          time: 'Precise thumb-index pinch control, slow controlled rotation, or subtle temporal poise.',
        },
      },
      blip_severity: {
        type: 'score',
        instructions:
          'Rate the cosmic discharge intensity of this gauntlet action on a 5-level scale from dormant tremor to full Universal Blip.',
        criteria: BLIP_RUBRIC_CRITERIA,
      },
      relic_affinity: {
        type: 'choice',
        instructions:
          'Which 3D Stark or Cosmic artifact should materialize for this hand posture and spatial scene?',
        criteria: {
          agamotto_seal: 'Precision pinch or mystical open-palm stance aligned with Time resonance.',
          arc_reactor: 'Steady palm-forward repulsor stance or balanced Stark engineering posture.',
          nanotech_monolith: 'Aggressive curled grip or high-velocity kinetic motion.',
          quantum_core: 'Close-depth intricate two-hand inspection or energetic vortex stance.',
          tesseract: 'Wide geometric hand posture or spatial reach across depth.',
        },
      },
    };

    if (payload.dualCamMode && payload.selectedSubjectLabel) {
      questions.subject_intent = {
        type: 'choice',
        instructions:
          'In dual-camera mode, the user selected a real subject in the rear camera view using their front-tracked hand. Based on their gesture, determine their intended action.',
        criteria: {
          disintegrate: 'Snap gesture or high-velocity outward strike aiming to Blip/vanish the selected subject.',
          transfer: 'Pinching or pulling gesture toward the user to extract energy or transfer an object from the subject.',
          portal: 'Open-palm forward projection or steady mystical hand hold to open a dimensional portal behind/around the subject.',
          inspect: 'Slow hovering or relaxed hand posture merely tracking the subject.',
        },
      };
    }

    try {
      const response = await decisionsAi.decisions.create({
        model: 'gemini-decision-1',
        input: inputBlocks,
        questions,
      });

      const answers = response.answers;
      if (!answers) {
        res.status(400).json({
          error: 'DECISION_BLOCKED_OR_EMPTY',
          message: 'Gemini Decisions API returned no answers for this input.',
          promptFeedback: response.prompt_feedback ?? null,
        });
        return;
      }

      const snapAns = answers.snap_intent;
      const stoneAns = answers.dominant_stone;
      const severityAns = answers.blip_severity;
      const relicAns = answers.relic_affinity;
      const subjectAns = answers.subject_intent;

      if (
        snapAns?.type !== 'noul' ||
        stoneAns?.type !== 'choice' ||
        severityAns?.type !== 'score' ||
        relicAns?.type !== 'choice'
      ) {
        res.status(502).json({
          error: 'UNEXPECTED_DECISION_SCHEMA',
          message: 'Received unexpected answer types from Gemini Decisions API.',
        });
        return;
      }

      const chosenStone: StoneId = VALID_STONES.has(stoneAns.choice as StoneId)
        ? (stoneAns.choice as StoneId)
        : 'mind';
      const chosenRelic: RelicKind = VALID_RELICS.has(relicAns.choice as RelicKind)
        ? (relicAns.choice as RelicKind)
        : 'arc_reactor';

      const topLevelKey = Object.entries(severityAns.probabilities).sort(
        ([, a], [, b]) => b - a,
      )[0]?.[0];

      const result: GauntletDecisionResult = {
        eventType: payload.eventType,
        timestamp: Date.now(),
        latencyMs: Date.now() - startedAt,
        snapIntent: {
          probability: snapAns.noul,
          confidence: snapAns.confidence,
          passed: snapAns.noul >= 0.55,
        },
        dominantStone: {
          choice: chosenStone,
          confidence: stoneAns.confidence,
          probabilities: stoneAns.probabilities,
        },
        blipSeverity: {
          score: severityAns.score,
          normalized: severityAns.score / (BLIP_RUBRIC_CRITERIA.length - 1),
          confidence: severityAns.confidence,
          topLevelLabel:
            (topLevelKey && severityAns.legend?.[topLevelKey]) ||
            BLIP_RUBRIC_CRITERIA[Math.round(severityAns.score)] ||
            BLIP_RUBRIC_CRITERIA[2],
          probabilities: severityAns.probabilities,
        },
        relicAffinity: {
          choice: chosenRelic,
          confidence: relicAns.confidence,
          probabilities: relicAns.probabilities,
        },
        subjectIntent:
          subjectAns?.type === 'choice'
            ? {
                choice: VALID_SUBJECT_INTENTS.has(subjectAns.choice as SubjectIntentAction)
                  ? (subjectAns.choice as SubjectIntentAction)
                  : 'inspect',
                confidence: subjectAns.confidence,
                probabilities: subjectAns.probabilities,
              }
            : undefined,
      };

      res.json(result);
    } catch (err: unknown) {
      const errorObj = err as { status?: number; message?: string; code?: string };
      const status =
        typeof errorObj?.status === 'number' && errorObj.status >= 400 && errorObj.status < 600
          ? errorObj.status
          : 502;
      console.error('[Decisions API error]', errorObj?.message || err);
      res.status(status).json({
        error: 'DECISIONS_API_ERROR',
        message: errorObj?.message || 'Failed to evaluate hand telemetry via Gemini Decisions API.',
      });
    }
  });

  return app;
}

async function startServer() {
  const app = createApp();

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

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Mark LXXXV Nano Gauntlet server running on http://0.0.0.0:${PORT}`);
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
