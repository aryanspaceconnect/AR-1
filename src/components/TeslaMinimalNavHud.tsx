import { useCallback, useRef, useState } from 'react';
import {
  APIProvider,
  AdvancedMarker,
  Map as GoogleMap,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import {
  ArrowUp,
  CornerUpLeft,
  CornerUpRight,
  Flag,
  Undo2,
} from 'lucide-react';
import {
  glassesStore,
  type NavManeuverKind,
  type SpatialRouteSummary,
} from '../engine/glassesStore.ts';

const MAPS_API_KEY = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '').trim();
const DEFAULT_CENTER = { lat: 37.7897, lng: -122.4014 };

interface DestinationPin {
  name: string;
  address: string;
  position: { lat: number; lng: number };
}

function isQuotaError(err: unknown): boolean {
  const text = String(
    (err as { message?: string; status?: string; code?: number })?.message ||
      (err as { status?: string })?.status ||
      err ||
      '',
  );
  return (
    text.includes('RESOURCE_EXHAUSTED') ||
    text.includes('OVER_QUERY_LIMIT') ||
    text.includes('QuotaExceeded') ||
    text.includes('429')
  );
}

function formatDistance(meters?: number | null): string {
  if (!meters || !Number.isFinite(meters)) return '';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toFixed(1)} km`;
}

function formatDuration(durationMillis?: number | null): string {
  if (!durationMillis || !Number.isFinite(durationMillis)) return '';
  const mins = Math.max(1, Math.round(durationMillis / 60_000));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h} h ${m} m` : `${h} h`;
}

function inferManeuver(instruction: string): NavManeuverKind {
  const lower = instruction.toLowerCase();
  if (/\bu-?turn\b/.test(lower)) return 'uturn';
  if (/\bleft\b/.test(lower)) return 'left';
  if (/\bright\b/.test(lower)) return 'right';
  if (/\barrive\b|\bdestination\b/.test(lower)) return 'arrive';
  return 'straight';
}

function ManeuverGlyph({ maneuver }: { maneuver: NavManeuverKind }) {
  const cls = 'w-6 h-6 text-white shrink-0';
  if (maneuver === 'left') return <CornerUpLeft className={cls} strokeWidth={2.2} />;
  if (maneuver === 'right') return <CornerUpRight className={cls} strokeWidth={2.2} />;
  if (maneuver === 'uturn') return <Undo2 className={cls} strokeWidth={2.2} />;
  if (maneuver === 'arrive') return <Flag className={cls} strokeWidth={2.2} />;
  return <ArrowUp className={cls} strokeWidth={2.2} />;
}

interface InnerTeslaNavMapProps {
  userLocation: { lat: number; lng: number };
  destinationQuery: string;
  routeSummary: SpatialRouteSummary | null;
}

function InnerTeslaNavMap({
  userLocation,
  destinationQuery,
  routeSummary,
}: InnerTeslaNavMapProps) {
  const map = useMap();
  const placesLib = useMapsLibrary('places');
  const routesLib = useMapsLibrary('routes');

  const [destination, setDestination] = useState<DestinationPin | null>(null);
  const [routingError, setRoutingError] = useState<string | null>(null);

  const polylinesRef = useRef<google.maps.Polyline[]>([]);
  const lastQueryRef = useRef<string>('');

  const clearPolylines = () => {
    for (const line of polylinesRef.current) {
      line.setMap(null);
    }
    polylinesRef.current = [];
  };

  const runVoiceNavigation = async (rawQuery: string) => {
    const clean = rawQuery.trim();
    if (!clean || !placesLib || !routesLib || !map) return;

    setRoutingError(null);
    clearPolylines();

    try {
      // Places API (New): Place.searchByText
      // Docs: https://developers.google.com/maps/documentation/javascript/place-search?utm_campaign=gmp_mcp_codeassist_v1_aistudio
      const placeRes = await placesLib.Place.searchByText({
        textQuery: clean,
        fields: ['displayName', 'formattedAddress', 'location', 'viewport'],
        locationBias: {
          center: userLocation,
          radius: 12000,
        },
        maxResultCount: 1,
      });

      const place = placeRes?.places?.[0];
      if (!place || !place.location) {
        setRoutingError(`Could not find "${clean}" nearby`);
        return;
      }

      const pos = {
        lat: place.location.lat(),
        lng: place.location.lng(),
      };
      const pin: DestinationPin = {
        name: place.displayName || clean,
        address: place.formattedAddress || '',
        position: pos,
      };
      setDestination(pin);

      // Modern Routes API: Route.computeRoutes
      // Docs: https://developers.google.com/maps/documentation/javascript/routes?utm_campaign=gmp_mcp_codeassist_v1_aistudio
      const routeRes = await routesLib.Route.computeRoutes({
        origin: userLocation,
        destination: pos,
        travelMode: 'WALKING' as google.maps.TravelMode,
        fields: ['path', 'distanceMeters', 'durationMillis', 'legs', 'viewport'],
      });

      const primary = routeRes?.routes?.[0];
      if (!primary) {
        setRoutingError('Route unavailable');
        return;
      }

      const lines = primary.createPolylines({
        polylineOptions: {
          strokeColor: '#38BDF8',
          strokeOpacity: 0.96,
          strokeWeight: 4.5,
        },
      });
      lines.forEach((line) => line.setMap(map));
      polylinesRef.current = lines;

      if (primary.viewport) {
        map.fitBounds(primary.viewport, 22);
      } else {
        map.panTo(pos);
        map.setZoom(15);
      }

      const firstStepObj = primary.legs?.[0]?.steps?.[0];
      const rawInstr =
        typeof firstStepObj?.instructions === 'string'
          ? firstStepObj.instructions.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
          : `Head toward ${pin.name}`;
      const stepMeters =
        typeof firstStepObj?.distanceMeters === 'number'
          ? firstStepObj.distanceMeters
          : primary.distanceMeters;

      glassesStore.patch({
        routeSummary: {
          destinationName: pin.name,
          destinationAddress: pin.address,
          distanceText: formatDistance(primary.distanceMeters),
          durationText: formatDuration(primary.durationMillis),
          stepDistanceText: formatDistance(stepMeters) || formatDistance(primary.distanceMeters),
          nextStep: rawInstr,
          maneuver: inferManeuver(rawInstr),
          travelMode: 'WALKING',
        },
      });
    } catch (err: unknown) {
      if (isQuotaError(err)) {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      }
      setRoutingError('Route lookup unavailable');
    }
  };

  // Trigger route search whenever voice destination query changes (no useEffect!)
  if (
    destinationQuery &&
    destinationQuery !== lastQueryRef.current &&
    placesLib &&
    routesLib &&
    map
  ) {
    lastQueryRef.current = destinationQuery;
    queueMicrotask(() => {
      void runVoiceNavigation(destinationQuery);
    });
  }

  const cleanupRef = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    return () => {
      for (const line of polylinesRef.current) {
        line.setMap(null);
      }
      polylinesRef.current = [];
    };
  }, []);

  return (
    <div ref={cleanupRef} className="flex flex-col gap-2">
      {/* Tesla-style frameless dark vector route mini-strip (zero search inputs, zero buttons) */}
      <div className="relative w-full h-[146px] rounded-2xl overflow-hidden border border-white/12 bg-slate-950/75">
        <GoogleMap
          mapId="DEMO_MAP_ID"
          internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
          defaultCenter={userLocation}
          defaultZoom={15}
          colorScheme="DARK"
          gestureHandling="none"
          disableDefaultUI={true}
          style={{ width: '100%', height: '100%' }}
        >
          <AdvancedMarker position={userLocation} title="You">
            <div className="relative flex items-center justify-center">
              <span className="w-5 h-5 rounded-full bg-sky-400/35 animate-ping absolute" />
              <span className="w-3 h-3 rounded-full bg-sky-300 border-2 border-white shadow relative" />
            </div>
          </AdvancedMarker>

          {destination && (
            <AdvancedMarker position={destination.position} title={destination.name}>
              <div className="w-3.5 h-3.5 rounded-full bg-white border-2 border-sky-400 shadow-lg" />
            </AdvancedMarker>
          )}
        </GoogleMap>
      </div>

      {/* Quiet ETA & destination line */}
      {routeSummary ? (
        <div className="flex items-center justify-between px-1 text-[12px] text-white/80 font-mono tabular-nums">
          <span className="text-sky-300 font-medium">{routeSummary.durationText}</span>
          <span className="truncate mx-2 text-white/65 font-sans">
            {routeSummary.destinationName}
          </span>
          <span className="text-white/70">{routeSummary.distanceText}</span>
        </div>
      ) : routingError ? (
        <p className="px-1 text-[11.5px] text-white/70">{routingError}</p>
      ) : null}
    </div>
  );
}

interface TeslaMinimalNavHudProps {
  visible: boolean;
  userLocation: { lat: number; lng: number } | null;
  destinationQuery: string;
  routeSummary: SpatialRouteSummary | null;
}

/**
 * Tesla-Minimalist Eyewear Navigation HUD.
 * Completely invisible unless actively navigating via voice.
 * Zero chrome, zero buttons, zero search bars — pure turn guidance + dark vector route strip.
 */
export function TeslaMinimalNavHud({
  visible,
  userLocation,
  destinationQuery,
  routeSummary,
}: TeslaMinimalNavHudProps) {
  if (!visible) return null;

  const center = userLocation ?? DEFAULT_CENTER;

  return (
    <aside
      aria-label="Turn-by-turn navigation"
      className="fixed top-6 left-6 z-25 w-[304px] rounded-[24px] vision-glass p-3.5 pointer-events-none select-none flex flex-col gap-3"
    >
      {/* Primary Turn-Guidance Ribbon (Tesla-style pure arrow + distance + next turn) */}
      <div className="flex items-center gap-3 px-1">
        <div className="w-10 h-10 rounded-2xl bg-white/10 border border-white/12 flex items-center justify-center shrink-0">
          <ManeuverGlyph maneuver={routeSummary?.maneuver ?? 'straight'} />
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[18px] font-semibold tracking-tight text-white leading-none font-mono tabular-nums">
            {routeSummary?.stepDistanceText || 'Routing...'}
          </div>
          <p className="mt-1 text-[12.5px] text-white/85 leading-snug line-clamp-1">
            {routeSummary?.nextStep || destinationQuery}
          </p>
        </div>
      </div>

      {/* Compact frameless dark route strip */}
      {MAPS_API_KEY ? (
        <APIProvider apiKey={MAPS_API_KEY} language="en" region="US">
          <InnerTeslaNavMap
            userLocation={center}
            destinationQuery={destinationQuery}
            routeSummary={routeSummary}
          />
        </APIProvider>
      ) : routeSummary ? (
        <div className="flex items-center justify-between px-1 text-[12px] text-white/80 font-mono tabular-nums">
          <span className="text-sky-300 font-medium">{routeSummary.durationText}</span>
          <span className="truncate mx-2 text-white/65 font-sans">
            {routeSummary.destinationName}
          </span>
          <span className="text-white/70">{routeSummary.distanceText}</span>
        </div>
      ) : null}
    </aside>
  );
}
