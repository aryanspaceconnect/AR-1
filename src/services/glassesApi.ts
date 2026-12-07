import type {
  AddresseeDecisionRequest,
  AddresseeDecisionResponse,
  GlassesDecisionRequest,
  GlassesDecisionResponse,
  GlassesSuggestionRequest,
  GlassesSuggestionResponse,
  OpticalDecisionRequest,
  OpticalDecisionResponse,
} from './glassesTypes.ts';

async function postJson<TReq, TRes>(
  url: string,
  payload: TReq,
  signal?: AbortSignal,
): Promise<TRes> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: 'Request failed' }));
    throw new Error(err.message || `Request failed (${res.status})`);
  }
  return (await res.json()) as TRes;
}

export function requestGlassesDecision(
  payload: GlassesDecisionRequest,
  signal?: AbortSignal,
): Promise<GlassesDecisionResponse> {
  return postJson('/api/glasses/decide', payload, signal);
}

export function requestAddresseeDecision(
  payload: AddresseeDecisionRequest,
  signal?: AbortSignal,
): Promise<AddresseeDecisionResponse> {
  return postJson('/api/glasses/addressee', payload, signal);
}

export function requestOpticalDecision(
  payload: OpticalDecisionRequest,
  signal?: AbortSignal,
): Promise<OpticalDecisionResponse> {
  return postJson('/api/glasses/optical-decide', payload, signal);
}

export function requestGlassesSuggestions(
  payload: GlassesSuggestionRequest,
  signal?: AbortSignal,
): Promise<GlassesSuggestionResponse> {
  return postJson('/api/glasses/suggest', payload, signal);
}
