import { useState, useSyncExternalStore } from 'react';
import { glassesStore } from '../engine/glassesStore.ts';
import { glassesController } from '../engine/glassesController.ts';
import type { EyeComfortZone } from '../services/huxPersistence.ts';

const EYE_ZONES: Array<{ id: EyeComfortZone; label: string; posClass: string }> = [
  { id: 'top-left', label: 'Left', posClass: 'top-2.5 left-2.5' },
  { id: 'top-center', label: 'Center', posClass: 'top-2.5 left-1/2 -translate-x-1/2' },
  { id: 'top-right', label: 'Right', posClass: 'top-2.5 right-2.5' },
  { id: 'center-right', label: 'Side', posClass: 'top-1/2 -translate-y-1/2 right-2.5' },
  { id: 'bottom-center', label: 'Lower', posClass: 'bottom-2.5 left-1/2 -translate-x-1/2' },
];

export function HuxOnboardingModal() {
  const state = useSyncExternalStore(
    glassesStore.subscribe,
    glassesStore.getSnapshot,
    glassesStore.getSnapshot,
  );

  const [displayName, setDisplayName] = useState(
    state.userProfile.displayName !== 'Wearer' ? state.userProfile.displayName : '',
  );
  const [preferredAddress, setPreferredAddress] = useState(
    state.userProfile.preferredAddress !== 'Chief' ? state.userProfile.preferredAddress : '',
  );
  const [selectedZone, setSelectedZone] = useState<EyeComfortZone>(
    state.userProfile.eyeComfortZone || 'top-right',
  );
  const [hudOpacity, setHudOpacity] = useState<number>(state.userProfile.hudOpacity || 0.84);
  const [calibratingVoice, setCalibratingVoice] = useState(false);
  const [voicePitchHz, setVoicePitchHz] = useState<number>(state.userProfile.voicePitchHz || 145);
  const [voiceEnergyRms, setVoiceEnergyRms] = useState<number>(
    state.userProfile.voiceEnergyRms || 0.06,
  );
  const [voiceEnrolled, setVoiceEnrolled] = useState<boolean>(state.userProfile.voiceCalibrated);

  if (!state.onboardingOpen) return null;

  const handleRecordVoiceSample = async () => {
    setCalibratingVoice(true);
    const res = await glassesController.calibrateVoiceFromMicrophone();
    setVoicePitchHz(res.pitchHz);
    setVoiceEnergyRms(res.energyRms);
    setVoiceEnrolled(true);
    setCalibratingVoice(false);
  };

  const handleComplete = async () => {
    const finalName = displayName.trim() || 'Wearer';
    const finalAddress = preferredAddress.trim() || finalName;
    await glassesController.completeOnboarding({
      displayName: finalName,
      preferredAddress: finalAddress,
      eyeComfortZone: selectedZone,
      hudOpacity,
      voicePitchHz,
      voiceEnergyRms,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xl"
      data-testid="hux-onboarding-modal"
    >
      <div className="w-full max-w-lg rounded-[32px] p-6 text-white liquid-glass-sheet">
        <div className="flex items-center justify-between pb-4">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-white">HUX</h1>
            <p className="mt-0.5 text-xs text-white/65">
              Calibrate voice, name, and optical comfort.
            </p>
          </div>
          <button
            type="button"
            data-spatial-interactive="true"
            onClick={() => void glassesController.connectFirebaseAccount()}
            className="rounded-full px-3.5 py-1.5 text-xs font-medium text-white/85 liquid-glass-subtle transition hover:bg-white/20"
          >
            {state.firebaseConnected ? 'Synced' : 'Sync'}
          </button>
        </div>

        <div className="space-y-4">
          {/* Voice signature enrollment */}
          <div className="flex items-center justify-between rounded-2xl bg-white/[0.06] px-4 py-3">
            <div>
              <div className="text-xs font-medium text-white">Voice</div>
              <div className="mt-0.5 font-mono text-[11px] tabular-nums text-emerald-300">
                {voicePitchHz} Hz
              </div>
            </div>
            <button
              type="button"
              data-spatial-interactive="true"
              data-testid="calibrate-voice-btn"
              disabled={calibratingVoice}
              onClick={() => void handleRecordVoiceSample()}
              className="rounded-full bg-white/18 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-white/28 disabled:opacity-50"
            >
              {calibratingVoice ? 'Listening' : voiceEnrolled ? 'Recalibrate' : 'Sample'}
            </button>
          </div>

          {/* Identity */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="block text-xs text-white/70">Name</label>
              <input
                type="text"
                data-testid="onboarding-name-input"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="Your name"
                className="mt-1.5 w-full rounded-2xl border border-white/15 bg-white/[0.06] px-3.5 py-2 text-xs text-white placeholder:text-white/40 focus:border-white/45 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs text-white/70">Call me</label>
              <input
                type="text"
                data-testid="onboarding-address-input"
                value={preferredAddress}
                onChange={(e) => setPreferredAddress(e.target.value)}
                placeholder="Preferred address"
                className="mt-1.5 w-full rounded-2xl border border-white/15 bg-white/[0.06] px-3.5 py-2 text-xs text-white placeholder:text-white/40 focus:border-white/45 focus:outline-none"
              />
            </div>
          </div>

          {/* Eye-comfort zone & opacity */}
          <div className="rounded-2xl bg-white/[0.06] p-4">
            <div className="relative h-24 w-full overflow-hidden rounded-2xl border border-white/15 bg-black/30">
              {EYE_ZONES.map((z) => {
                const active = selectedZone === z.id;
                return (
                  <button
                    key={z.id}
                    type="button"
                    data-spatial-interactive="true"
                    data-testid={`zone-btn-${z.id}`}
                    onClick={() => setSelectedZone(z.id)}
                    className={`absolute ${z.posClass} rounded-full px-3 py-1 text-[11px] font-medium transition ${
                      active
                        ? 'bg-emerald-400/30 text-white ring-1 ring-emerald-300/70'
                        : 'bg-white/10 text-white/65 hover:bg-white/20 hover:text-white'
                    }`}
                  >
                    {z.label}
                  </button>
                );
              })}
            </div>

            <div className="mt-3 flex items-center gap-3">
              <span className="text-xs text-white/70">Glass</span>
              <input
                type="range"
                min={0.35}
                max={1.0}
                step={0.05}
                value={hudOpacity}
                onChange={(e) => setHudOpacity(Number(e.target.value))}
                className="h-1 flex-1 cursor-pointer appearance-none rounded-full bg-white/20 accent-white"
              />
              <span className="w-10 text-right font-mono text-xs tabular-nums text-white/85">
                {Math.round(hudOpacity * 100)}%
              </span>
            </div>
          </div>
        </div>

        <div className="mt-6 flex items-center justify-end">
          <button
            type="button"
            data-spatial-interactive="true"
            data-testid="complete-onboarding-btn"
            onClick={() => void handleComplete()}
            className="rounded-full bg-white px-6 py-2 text-xs font-semibold text-black transition hover:bg-white/85"
          >
            Start
          </button>
        </div>
      </div>
    </div>
  );
}
