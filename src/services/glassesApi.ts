import type {
  GlassesDecisionRequest,
  GlassesDecisionResponse,
  GlassesSuggestionRequest,
  GlassesSuggestionResponse,
} from './glassesTypes.ts';

export async function requestGlassesDecision(
  payload: GlassesDecisionRequest,
  signal?: AbortSignal,
): Promise<GlassesDecisionResponse> {
  const res = await fetch('/api/glasses/decide', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: 'Decision request failed' }));
    throw new Error(err.message || `Decision request failed (${res.status})`);
  }
  return (await res.json()) as GlassesDecisionResponse;
}

export async function requestGlassesSuggestions(
  payload: GlassesSuggestionRequest,
  signal?: AbortSignal,
): Promise<GlassesSuggestionResponse> {
  const res = await fetch('/api/glasses/suggest', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: 'Suggestion request failed' }));
    throw new Error(err.message || `Suggestion request failed (${res.status})`);
  }
  return (await res.json()) as GlassesSuggestionResponse;
}
