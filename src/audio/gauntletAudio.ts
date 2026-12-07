import type { StoneId } from '../services/decisionTypes';

const STONE_FREQ: Record<StoneId, number> = {
  power: 220.0,
  space: 261.63,
  reality: 293.66,
  soul: 329.63,
  time: 392.0,
  mind: 523.25,
};

/**
 * 100% procedural Web Audio API sound designer (zero external audio files).
 * Safely unlocks on first user interaction and silently no-ops in headless/muted environments.
 */
export class GauntletAudioEngine {
  private ctx: AudioContext | null = null;

  private ensureContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const Ctor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        this.ctx = new Ctor();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx.state === 'running' ? this.ctx : null;
  }

  unlock(): void {
    this.ensureContext();
  }

  playNanoAssemble(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    // Metallic rising servo + shimmering granular FM sweep
    const osc = ctx.createOscillator();
    const mod = ctx.createOscillator();
    const modGain = ctx.createGain();
    const gain = ctx.createGain();

    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(110, now);
    osc.frequency.exponentialRampToValueAtTime(520, now + 0.75);

    mod.type = 'triangle';
    mod.frequency.setValueAtTime(42, now);
    mod.frequency.exponentialRampToValueAtTime(140, now + 0.75);
    modGain.gain.setValueAtTime(65, now);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(900, now);
    filter.frequency.exponentialRampToValueAtTime(2800, now + 0.75);
    filter.Q.value = 3.2;

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.075, now + 0.14);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.85);

    mod.connect(modGain);
    modGain.connect(osc.frequency);
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);

    osc.start(now);
    mod.start(now);
    osc.stop(now + 0.9);
    mod.stop(now + 0.9);
  }

  playStoneLock(stoneId: StoneId): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const baseFreq = STONE_FREQ[stoneId] ?? 329.63;

    // Crystalline fifth chord + sub thump
    for (const mult of [1, 1.5, 2.0]) {
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = mult === 1 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(baseFreq * mult, now);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * mult * 1.02, now + 0.45);

      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(mult === 1 ? 0.08 : 0.04, now + 0.025);
      g.gain.exponentialRampToValueAtTime(0.0008, now + 0.65);

      osc.connect(g);
      g.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.7);
    }
  }

  playRelicTransfer(): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(680, now + 0.18);
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.055, now + 0.03);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(g);
    g.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.26);
  }

  playBlipSnap(severityNorm: number): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;

    // 1. Crisp metallic finger-snap transient click
    const snapBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.06), ctx.sampleRate);
    const snapData = snapBuf.getChannelData(0);
    for (let i = 0; i < snapData.length; i++) {
      snapData[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.008));
    }
    const snapSrc = ctx.createBufferSource();
    snapSrc.buffer = snapBuf;
    const hp = ctx.createBiquadFilter();
    hp.type = 'bandpass';
    hp.frequency.value = 2400;
    hp.Q.value = 1.8;
    const snapGain = ctx.createGain();
    snapGain.gain.value = 0.25;
    snapSrc.connect(hp);
    hp.connect(snapGain);
    snapGain.connect(ctx.destination);
    snapSrc.start(now);

    // 2. Deep cosmic sub-bass shockwave drop
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(125, now + 0.02);
    sub.frequency.exponentialRampToValueAtTime(32, now + 0.9 + severityNorm * 0.5);
    subGain.gain.setValueAtTime(0.001, now);
    subGain.gain.linearRampToValueAtTime(0.18 + severityNorm * 0.1, now + 0.04);
    subGain.gain.exponentialRampToValueAtTime(0.0008, now + 1.2 + severityNorm * 0.6);
    sub.connect(subGain);
    subGain.connect(ctx.destination);
    sub.start(now);
    sub.stop(now + 1.9);

    // 3. Swirling ash wind noise tail
    const windLen = Math.floor(ctx.sampleRate * 2.2);
    const windBuf = ctx.createBuffer(1, windLen, ctx.sampleRate);
    const wData = windBuf.getChannelData(0);
    for (let i = 0; i < windLen; i++) {
      wData[i] = Math.random() * 2 - 1;
    }
    const windSrc = ctx.createBufferSource();
    windSrc.buffer = windBuf;
    const windFilter = ctx.createBiquadFilter();
    windFilter.type = 'bandpass';
    windFilter.frequency.setValueAtTime(1100, now + 0.08);
    windFilter.frequency.exponentialRampToValueAtTime(320, now + 2.1);
    windFilter.Q.value = 1.4;
    const windGain = ctx.createGain();
    windGain.gain.setValueAtTime(0.001, now + 0.05);
    windGain.gain.linearRampToValueAtTime(0.065 + severityNorm * 0.04, now + 0.35);
    windGain.gain.exponentialRampToValueAtTime(0.0008, now + 2.2);
    windSrc.connect(windFilter);
    windFilter.connect(windGain);
    windGain.connect(ctx.destination);
    windSrc.start(now + 0.05);
  }

  dispose(): void {
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
    }
  }
}
