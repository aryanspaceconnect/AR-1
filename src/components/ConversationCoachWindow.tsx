import { useState } from 'react';
import { Sparkles, MapPin, Send, Eye } from 'lucide-react';
import { SpatialWindow } from './SpatialWindow.tsx';
import type { ConversationTurn, SpatialWindowRect } from '../engine/glassesStore.ts';
import type { ConversationSuggestionChip } from '../services/glassesTypes.ts';

interface ConversationCoachWindowProps {
  rect: SpatialWindowRect;
  isHandDragging: boolean;
  suggestionsEnabled: boolean;
  suggestionsLoading: boolean;
  whisper: string;
  suggestions: ConversationSuggestionChip[];
  suggestedPlaceQuery: string | null;
  liveUserCaption: string;
  liveAiCaption: string;
  turns: ConversationTurn[];
  onToggleSuggestions: () => void;
  onUseSuggestion: (text: string) => void;
  onOpenPlace: (query: string) => void;
  onSubmitUtterance: (text: string) => void;
  onScanScene: () => void;
  onClose: () => void;
}

export function ConversationCoachWindow({
  rect,
  isHandDragging,
  suggestionsEnabled,
  suggestionsLoading,
  whisper,
  suggestions,
  suggestedPlaceQuery,
  liveUserCaption,
  liveAiCaption,
  turns,
  onToggleSuggestions,
  onUseSuggestion,
  onOpenPlace,
  onSubmitUtterance,
  onScanScene,
  onClose,
}: ConversationCoachWindowProps) {
  const [draftUtterance, setDraftUtterance] = useState('');

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = draftUtterance.trim();
    if (!clean) return;
    setDraftUtterance('');
    onSubmitUtterance(clean);
  };

  const recentLine =
    liveUserCaption ||
    liveAiCaption ||
    turns[turns.length - 1]?.text ||
    '';

  return (
    <SpatialWindow
      id="coach"
      title="Conversation Coach"
      rect={rect}
      widthClass="w-[385px]"
      isHandDragging={isHandDragging}
      onClose={onClose}
      headerRight={
        <button
          type="button"
          data-spatial-interactive="true"
          onClick={onToggleSuggestions}
          aria-pressed={suggestionsEnabled}
          className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors ${
            suggestionsEnabled
              ? 'bg-cyan-300/22 text-cyan-100 border border-cyan-300/50'
              : 'bg-white/10 text-white/70 hover:text-white border border-white/10'
          }`}
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              suggestionsEnabled ? 'bg-cyan-300' : 'bg-white/40'
            }`}
          />
          {suggestionsEnabled ? 'Suggestions on' : 'Suggestions off'}
        </button>
      }
    >
      <div className="p-4 flex flex-col gap-3.5">
        {/* Live heard speech snippet */}
        {recentLine && (
          <div className="px-3.5 py-2.5 rounded-2xl bg-white/[0.06] border border-white/10">
            <p className="text-[12.5px] leading-relaxed text-slate-200/90 line-clamp-2">
              “{recentLine}”
            </p>
          </div>
        )}

        {/* Active whisper + real-time reply suggestions */}
        {suggestionsEnabled ? (
          <div className="flex flex-col gap-2.5">
            {whisper && (
              <div className="flex items-start gap-2 px-1">
                <Sparkles className="w-3.5 h-3.5 text-cyan-300 shrink-0 mt-0.5" />
                <p className="text-[13px] font-medium text-white/95 leading-snug">
                  {whisper}
                </p>
              </div>
            )}

            {suggestionsLoading ? (
              <div className="flex flex-col gap-2 py-1">
                <div className="h-10 rounded-2xl bg-white/[0.08] animate-pulse" />
                <div className="h-10 rounded-2xl bg-white/[0.06] animate-pulse w-5/6" />
              </div>
            ) : suggestions.length > 0 ? (
              <div className="flex flex-col gap-2">
                {suggestions.map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    data-spatial-interactive="true"
                    onClick={() => onUseSuggestion(chip.text)}
                    className="w-full text-left px-3.5 py-2.5 rounded-2xl vision-glass-soft hover:bg-white/[0.16] text-[13px] text-white/95 leading-snug transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300"
                  >
                    {chip.text}
                  </button>
                ))}
              </div>
            ) : (
              <p className="text-[12.5px] text-slate-300/75 px-1">
                Talk aloud with Voice or type a heard line below for live reply cues.
              </p>
            )}

            {/* Context-triggered Spatial Map bridge */}
            {suggestedPlaceQuery && (
              <button
                type="button"
                data-spatial-interactive="true"
                onClick={() => onOpenPlace(suggestedPlaceQuery)}
                className="mt-0.5 flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl bg-cyan-300/16 hover:bg-cyan-300/24 border border-cyan-300/40 text-left transition-colors"
              >
                <span className="flex items-center gap-2 min-w-0">
                  <MapPin className="w-4 h-4 text-cyan-200 shrink-0" />
                  <span className="text-[12.5px] font-medium text-cyan-50 truncate">
                    Navigate to {suggestedPlaceQuery}
                  </span>
                </span>
                <span className="text-[11px] font-medium text-cyan-200 shrink-0">
                  Open map
                </span>
              </button>
            )}
          </div>
        ) : (
          <p className="text-[12.5px] text-slate-300/75 px-1">
            Turn on suggestions to surface concise real-time replies only when a conversation moment warrants it.
          </p>
        )}

        {/* Quick live conversation prompt & visual scene scan */}
        <form onSubmit={handleSubmit} className="flex items-center gap-2 pt-1 border-t border-white/10">
          <input
            type="text"
            value={draftUtterance}
            onChange={(e) => setDraftUtterance(e.target.value)}
            placeholder="Heard line or ask for a reply..."
            className="flex-1 bg-white/[0.07] border border-white/12 rounded-full px-3.5 py-2 text-[12.5px] text-white placeholder:text-white/45 focus:outline-none focus:border-cyan-300/60 min-w-0"
          />
          <button
            type="button"
            data-spatial-interactive="true"
            onClick={onScanScene}
            title="Analyze current camera view"
            aria-label="Analyze current camera view"
            className="w-8 h-8 rounded-full vision-glass-soft hover:bg-white/20 flex items-center justify-center text-white/85 transition-colors shrink-0"
          >
            <Eye className="w-3.5 h-3.5" />
          </button>
          <button
            type="submit"
            data-spatial-interactive="true"
            aria-label="Get reply suggestions"
            className="w-8 h-8 rounded-full bg-cyan-300/24 hover:bg-cyan-300/35 border border-cyan-300/45 flex items-center justify-center text-cyan-100 transition-colors shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
          </button>
        </form>
      </div>
    </SpatialWindow>
  );
}
