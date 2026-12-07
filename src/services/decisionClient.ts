import type { GauntletDecisionResult, KinematicTelemetryPayload } from './decisionTypes';

export interface DecisionError {
  status: number;
  error: string;
  message: string;
}

export class DecisionClient {
  private inFlight = false;
  private lastCallMs = 0;

  async evaluate(
    payload: KinematicTelemetryPayload,
    minIntervalMs = 600,
  ): Promise<{ ok: true; data: GauntletDecisionResult } | { ok: false; error: DecisionError }> {
    const now = Date.now();
    // Always prioritize snap events; rate-limit ambient scans
    if (payload.eventType === 'scan' && (this.inFlight || now - this.lastCallMs < minIntervalMs)) {
      return {
        ok: false,
        error: { status: 429, error: 'THROTTLED', message: 'Evaluation already in progress.' },
      };
    }

    this.inFlight = true;
    this.lastCallMs = now;

    try {
      const response = await fetch('/api/decide', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        return {
          ok: false,
          error: {
            status: response.status,
            error: typeof body.error === 'string' ? body.error : 'REQUEST_FAILED',
            message:
              typeof body.message === 'string'
                ? body.message
                : `Decisions API request failed with HTTP ${response.status}.`,
          },
        };
      }

      return { ok: true, data: body as GauntletDecisionResult };
    } catch (err: unknown) {
      return {
        ok: false,
        error: {
          status: 0,
          error: 'NETWORK_ERROR',
          message: err instanceof Error ? err.message : 'Network error calling Decisions API.',
        },
      };
    } finally {
      this.inFlight = false;
    }
  }
}
