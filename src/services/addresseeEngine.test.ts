import test from 'node:test';
import assert from 'node:assert/strict';
import { assessAddresseeLocally } from './addresseeEngine.ts';

test('1. Exact user benchmark: AI personal calendar query routes to ai_assistant with >=99% confidence', () => {
  const res = assessAddresseeLocally('Hey, what is in my calendar today? Can you please tell me?');
  assert.equal(res.resolvedLocally, true);
  assert.equal(res.route, 'ai_assistant');
  assert.ok(res.confidence >= 0.99, `Expected >= 0.99 confidence, got ${res.confidence}`);
});

test('2. Exact user benchmark: human social question routes to human_conversation with >=99% confidence', () => {
  const res = assessAddresseeLocally('Hey, are you free today?', { personInView: true });
  assert.equal(res.resolvedLocally, true);
  assert.equal(res.route, 'human_conversation');
  assert.ok(res.confidence >= 0.99, `Expected >= 0.99 confidence, got ${res.confidence}`);
});

test('3. Wake-word prefixed speech always resolves to ai_assistant and strips wake word cleanly', () => {
  const res = assessAddresseeLocally('Hey Aura, are you listening right now?');
  assert.equal(res.resolvedLocally, true);
  assert.equal(res.hasWakeWord, true);
  assert.equal(res.route, 'ai_assistant');
  assert.equal(res.cleanedUtterance, 'are you listening right now?');
});

test('4. Comprehensive 10-case Human Conversation Battery has 0% false AI wakeups', () => {
  const humanUtterances = [
    'Hey, are you free today?',
    'Did you eat lunch yet?',
    'What do you think about the new design?',
    'Let’s grab coffee after the meeting.',
    'How was your weekend?',
    'Where are you parked right now?',
    'Can you pass me that notebook?',
    'Nice to meet you!',
    'See you tomorrow at nine.',
    'Do you want to sit outside?',
  ];

  for (const line of humanUtterances) {
    const res = assessAddresseeLocally(line, { personInView: true });
    assert.equal(
      res.route,
      'human_conversation',
      `Human utterance "${line}" misclassified as ${res.route}`,
    );
    assert.equal(res.resolvedLocally, true);
  }
});

test('5. Comprehensive 10-case AI & Optical Command Battery achieves 100% precision', () => {
  const cases: Array<{ text: string; expectedRoute: string; expectedKind?: string }> = [
    { text: 'Hey, what is in my calendar today? Can you please tell me?', expectedRoute: 'ai_assistant' },
    { text: 'What am I looking at right now?', expectedRoute: 'ai_assistant' },
    { text: 'Remind me to email Sarah at 5pm', expectedRoute: 'ai_assistant' },
    { text: 'Switch to thermal vision', expectedRoute: 'camera_control', expectedKind: 'set_optical_mode' },
    { text: 'Enable depth sensor mode', expectedRoute: 'camera_control', expectedKind: 'set_optical_mode' },
    { text: 'Zoom in to 3x', expectedRoute: 'camera_control', expectedKind: 'zoom_in' },
    { text: 'Read that sign for me', expectedRoute: 'camera_control', expectedKind: 'auto_zoom' },
    { text: 'Navigate to Ferry Building San Francisco', expectedRoute: 'navigation', expectedKind: 'start_navigation' },
    { text: 'End navigation', expectedRoute: 'navigation', expectedKind: 'end_navigation' },
    { text: 'Switch to front camera', expectedRoute: 'camera_control', expectedKind: 'switch_camera' },
  ];

  for (const c of cases) {
    const res = assessAddresseeLocally(c.text);
    assert.equal(res.resolvedLocally, true, `Expected local resolution for "${c.text}"`);
    assert.equal(res.route, c.expectedRoute, `Route mismatch for "${c.text}"`);
    if (c.expectedKind) {
      assert.equal(res.command?.kind, c.expectedKind, `Command kind mismatch for "${c.text}"`);
    }
  }
});

test('6. Navigation command extracts clean destination string', () => {
  const res = assessAddresseeLocally('Hey Aura, navigate to Blue Bottle Coffee Ferry Building.');
  assert.equal(res.route, 'navigation');
  assert.equal(res.command?.kind, 'start_navigation');
  assert.equal(res.command?.destination, 'Blue Bottle Coffee Ferry Building');
});

test('7. Genuinely ambiguous utterances defer to Stage 2 Gemini Decisions API', () => {
  const ambiguous = [
    'Who built that bridge over there?',
    'How far is the airport from downtown?',
    'Is that place still open right now?',
  ];
  for (const line of ambiguous) {
    const res = assessAddresseeLocally(line);
    assert.equal(
      res.resolvedLocally,
      false,
      `Ambiguous utterance "${line}" should escalate to gemini-decision-1`,
    );
  }
});

test('8. Ambient filler noise is safely ignored', () => {
  for (const noise of ['uh', 'hmm...', 'yeah', 'ok']) {
    const res = assessAddresseeLocally(noise);
    assert.equal(res.route, 'ambient_ignore');
  }
});
