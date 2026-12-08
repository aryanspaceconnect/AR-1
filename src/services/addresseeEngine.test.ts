import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeVocalSignature,
  assessAddresseeLocally,
} from './addresseeEngine.ts';

test('1. AI personal query routes to ai_assistant with >=99% confidence', () => {
  const res = assessAddresseeLocally('Hey, what is in my calendar today? Can you please tell me?');
  assert.equal(res.resolvedLocally, true);
  assert.equal(res.route, 'ai_assistant');
  assert.ok(res.confidence >= 0.99);
});

test('2. Human social question routes to human_conversation with >=99% confidence', () => {
  const res = assessAddresseeLocally('Hey, are you free today?', { personInView: true });
  assert.equal(res.resolvedLocally, true);
  assert.equal(res.route, 'human_conversation');
  assert.ok(res.confidence >= 0.99);
});

test('3. HUX wake-words ("Hey HUX", "Hey Hugs", "Activate", "Voice on/off") resolve cleanly', () => {
  const hux1 = assessAddresseeLocally('Hey HUX, what is the weather in Tokyo?');
  assert.equal(hux1.hasWakeWord, true);
  assert.equal(hux1.route, 'ai_assistant');

  const hugsScan = assessAddresseeLocally('Hey Hugs, scan that thing');
  assert.equal(hugsScan.hasWakeWord, true);
  assert.equal(hugsScan.route, 'spatial_scan');
  assert.equal(hugsScan.command?.kind, 'scan_scene');

  assert.equal(assessAddresseeLocally('Voice on').command?.kind, 'voice_on');
  assert.equal(assessAddresseeLocally('Activate').command?.kind, 'voice_on');
  assert.equal(assessAddresseeLocally('Voice off').command?.kind, 'voice_off');
});

test('4. Universal object tracking works for ANY named object', () => {
  const cup = assessAddresseeLocally('Track that coffee cup');
  assert.equal(cup.route, 'object_tracking');
  assert.equal(cup.command?.kind, 'track_object');
  assert.equal(cup.command?.trackTargetLabel, 'coffee cup');

  const laptop = assessAddresseeLocally('Focus on the laptop');
  assert.equal(laptop.route, 'object_tracking');
  assert.equal(laptop.command?.kind, 'track_object');
  assert.equal(laptop.command?.trackTargetLabel, 'laptop');

  const person = assessAddresseeLocally('Track that person');
  assert.equal(person.command?.kind, 'track_object');
  assert.equal(person.command?.trackTargetLabel, 'person');

  assert.equal(assessAddresseeLocally('Stop tracking').command?.kind, 'stop_tracking');
});

test('5. Strictly real optical modes (depth_map vs clear) + file reader & auto-scroll commands', () => {
  assert.equal(assessAddresseeLocally('Predict depth').command?.opticalMode, 'depth_map');
  assert.equal(assessAddresseeLocally('Clear view').command?.opticalMode, 'clear');

  const openRes = assessAddresseeLocally('Show me my field notes');
  assert.equal(openRes.route, 'file_reader');
  assert.equal(openRes.command?.kind, 'open_file');
  assert.equal(openRes.command?.fileQuery, 'field notes');

  const fast = assessAddresseeLocally('Scroll faster');
  assert.equal(fast.command?.kind, 'scroll_control');
  assert.equal(fast.command?.scrollAction, 'faster');

  const speed2 = assessAddresseeLocally('Scroll speed 2.5');
  assert.equal(speed2.command?.kind, 'scroll_control');
  assert.equal(speed2.command?.scrollAction, 'set_speed');
  assert.equal(speed2.command?.scrollSpeedMultiplier, 2.5);

  const pause = assessAddresseeLocally('Pause scroll');
  assert.equal(pause.command?.scrollAction, 'pause');

  assert.equal(assessAddresseeLocally('Close file').command?.kind, 'close_file');
});

test('6. Acoustic vocal pitch & tone analyzer accurately extracts F0 frequency', () => {
  const sampleRate = 16000;
  const f0 = 150;
  const pcm = new Float32Array(1024);
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] = Math.sin((2 * Math.PI * f0 * i) / sampleRate) * 0.12;
  }

  const analysis = analyzeVocalSignature(pcm, sampleRate, {
    voicePitchHz: 150,
    voiceEnergyRms: 0.08,
    voiceCalibrated: true,
  });

  assert.ok(Math.abs(analysis.pitchHz - 150) <= 8);
  assert.ok(analysis.speakerMatchScore >= 0.9);
});

test('7. 10-case Human Conversation Battery has 0% false AI wakeups', () => {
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
    assert.equal(res.route, 'human_conversation', `Misclassified "${line}"`);
    assert.equal(res.resolvedLocally, true);
  }
});
