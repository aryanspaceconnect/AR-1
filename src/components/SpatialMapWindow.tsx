import { useCallback, useRef, useState } from 'react';
import {
  APIProvider,
  AdvancedMarker,
  Map as GoogleMap,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import { Compass, Footprints, Car, Search, Navigation } from 'lucide-react';
import { SpatialWindow } from './SpatialWindow.tsx';
import {
  glassesStore,
  type SpatialRouteSummary,
  type SpatialWindowRect,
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

interface InnerMapProps {
  userLocation: { lat: number; lng: number };
  externalSearchQuery: string;
  zoomStepSignal: { seq: number; delta: number };
  routeSummary: SpatialRouteSummary | null;
}

function InnerSpatialMap({
  userLocation,
  externalSearchQuery,
  zoomStepSignal,
  routeSummary,
}: InnerMapProps) {
  const map = useMap();
  const placesLib = useMapsLibrary('places');
  const routesLib = useMapsLibrary('routes');

  const [queryText, setQueryText] = useState(externalSearchQuery);
  const [travelMode, setTravelMode] = useState<'WALKING' | 'DRIVING'>('WALKING');
  const [destination, setDestination] = useState<DestinationPin | null>(null);
  const [searching, setSearching] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const polylinesRef = useRef<google.maps.Polyline[]>([]);
  const lastZoomSeqRef = useRef<number>(zoomStepSignal.seq);
  const lastAutoQueryRef = useRef<string>('');

  const clearPolylines = () => {
    for (const line of polylinesRef.current) {
      line.setMap(null);
    }
    polylinesRef.current = [];
  };

  // Apply two-hand spatial pinch-zoom smoothly without useEffect
  if (map && zoomStepSignal.seq !== lastZoomSeqRef.current) {
    lastZoomSeqRef.current = zoomStepSignal.seq;
    const currentZoom = map.getZoom() ?? 14;
    const nextZoom = Math.max(10, Math.min(20, currentZoom + zoomStepSignal.delta));
    map.setZoom(nextZoom);
  }

  const computeRouteTo = async (
    dest: DestinationPin,
    mode: 'WALKING' | 'DRIVING',
  ): Promise<void> => {
    if (!map || !routesLib) return;
    clearPolylines();
    try {
      // Modern Routes API via Route.computeRoutes (never legacy DirectionsService)
      // Docs: https://developers.google.com/maps/documentation/javascript/routes?utm_campaign=gmp_mcp_codeassist_v1_aistudio
      const result = await routesLib.Route.computeRoutes({
        origin: userLocation,
        destination: dest.position,
        travelMode: mode as google.maps.TravelMode,
        fields: ['path', 'distanceMeters', 'durationMillis', 'legs', 'viewport'],
      });

      const primary = result?.routes?.[0];
      if (!primary) {
        setStatusMessage('No route available for this mode.');
        glassesStore.patch({ routeSummary: null });
        return;
      }

      const lines = primary.createPolylines({
        polylineOptions: {
          strokeColor: '#67E8F9',
          strokeOpacity: 0.92,
          strokeWeight: 5,
        },
      });
      lines.forEach((line) => line.setMap(map));
      polylinesRef.current = lines;

      if (primary.viewport) {
        map.fitBounds(primary.viewport, 36);
      }

      const firstStep = primary.legs?.[0]?.steps?.[0]?.instructions;
      const cleanStep =
        typeof firstStep === 'string'
          ? firstStep.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
          : `Head toward ${dest.name}`;

      glassesStore.patch({
        routeSummary: {
          destinationName: dest.name,
          destinationAddress: dest.address,
          distanceText: formatDistance(primary.distanceMeters),
          durationText: formatDuration(primary.durationMillis),
          nextStep: cleanStep,
          travelMode: mode,
        },
      });
      setStatusMessage(null);
    } catch (err: unknown) {
      if (isQuotaError(err)) {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      }
      setStatusMessage('Unable to compute route right now.');
    }
  };

  const runPlaceSearch = async (rawQuery: string, modeOverride?: 'WALKING' | 'DRIVING') => {
    const clean = rawQuery.trim();
    if (!clean || !placesLib || !map) return;

    setSearching(true);
    setStatusMessage(null);
    try {
      // Modern Places API (New) via Place.searchByText (never legacy PlacesService)
      // Docs: https://developers.google.com/maps/documentation/javascript/place-search?utm_campaign=gmp_mcp_codeassist_v1_aistudio
      const response = await placesLib.Place.searchByText({
        textQuery: clean,
        fields: ['displayName', 'formattedAddress', 'location', 'viewport'],
        locationBias: {
          center: userLocation,
          radius: 8000,
        },
        maxResultCount: 1,
      });

      const place = response?.places?.[0];
      if (!place || !place.location) {
        setSearching(false);
        setStatusMessage('No matching place found nearby.');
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
      if (place.viewport) {
        map.fitBounds(place.viewport, 28);
      } else {
        map.panTo(pos);
        map.setZoom(15);
      }

      await computeRouteTo(pin, modeOverride ?? travelMode);
    } catch (err: unknown) {
      if (isQuotaError(err)) {
        window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
      }
      setStatusMessage('Place lookup unavailable right now.');
    } finally {
      setSearching(false);
    }
  };

  // Sync voice/coach-requested map query once when placesLib & map are ready (no useEffect!)
  if (
    externalSearchQuery &&
    externalSearchQuery !== lastAutoQueryRef.current &&
    placesLib &&
    map
  ) {
    lastAutoQueryRef.current = externalSearchQuery;
    queueMicrotask(() => {
      setQueryText(externalSearchQuery);
      void runPlaceSearch(externalSearchQuery);
    });
  }

  const handleModeToggle = (nextMode: 'WALKING' | 'DRIVING') => {
    setTravelMode(nextMode);
    if (destination) {
      void computeRouteTo(destination, nextMode);
    }
  };

  const handleRecenter = () => {
    if (!map) return;
    map.panTo(userLocation);
    map.setZoom(15);
  };

  const mapContainerRef = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    return () => {
      for (const line of polylinesRef.current) {
        line.setMap(null);
      }
      polylinesRef.current = [];
    };
  }, []);

  return (
    <div
      ref={mapContainerRef}
      className="flex flex-col"
    >
      {/* Minimal translucent search bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void runPlaceSearch(queryText);
        }}
        className="flex items-center gap-2 px-4 py-3 border-b border-white/10"
      >
        <Search className="w-4 h-4 text-white/55 shrink-0" />
        <input
          type="text"
          value={queryText}
          onChange={(e) => setQueryText(e.target.value)}
          placeholder="Search places or directions..."
          className="flex-1 bg-transparent text-[13px] text-white placeholder:text-white/45 focus:outline-none min-w-0"
        />
        <button
          type="submit"
          data-spatial-interactive="true"
          disabled={searching}
          className="px-3 py-1 rounded-full bg-white/14 hover:bg-white/24 text-[12px] font-medium text-white transition-colors disabled:opacity-50"
        >
          {searching ? 'Finding' : 'Route'}
        </button>
      </form>

      {/* Explicit sized map container (CF2), inset cleanly so Google attribution is never clipped */}
      <div className="p-3">
        <div className="relative w-full h-[276px] rounded-2xl overflow-hidden border border-white/12 bg-slate-950/70">
          <GoogleMap
            mapId="DEMO_MAP_ID"
            internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
            defaultCenter={userLocation}
            defaultZoom={14}
            colorScheme="DARK"
            gestureHandling="greedy"
            disableDefaultUI={true}
            style={{ width: '100%', height: '100%' }}
          >
            {/* Wearer live GPS marker */}
            <AdvancedMarker position={userLocation} title="Your location">
              <div className="relative flex items-center justify-center">
                <span className="w-6 h-6 rounded-full bg-cyan-400/30 animate-ping absolute" />
                <span className="w-3.5 h-3.5 rounded-full bg-cyan-300 border-2 border-white shadow-md relative" />
              </div>
            </AdvancedMarker>

            {/* Active destination marker */}
            {destination && (
              <AdvancedMarker position={destination.position} title={destination.name}>
                <div className="px-2.5 py-1 rounded-full bg-slate-950/90 border border-cyan-300/70 text-[11px] font-medium text-white shadow-lg whitespace-nowrap">
                  {destination.name}
                </div>
              </AdvancedMarker>
            )}
          </GoogleMap>

          {/* Floating travel mode + recenter controls */}
          <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5 z-10">
            <button
              type="button"
              data-spatial-interactive="true"
              onClick={() => handleModeToggle('WALKING')}
              aria-label="Walking route"
              className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors ${
                travelMode === 'WALKING'
                  ? 'bg-cyan-300/25 text-cyan-200 border border-cyan-300/60'
                  : 'vision-glass-soft text-white/75 hover:text-white'
              }`}
            >
              <Footprints className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              data-spatial-interactive="true"
              onClick={() => handleModeToggle('DRIVING')}
              aria-label="Driving route"
              className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors ${
                travelMode === 'DRIVING'
                  ? 'bg-cyan-300/25 text-cyan-200 border border-cyan-300/60'
                  : 'vision-glass-soft text-white/75 hover:text-white'
              }`}
            >
              <Car className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              data-spatial-interactive="true"
              onClick={handleRecenter}
              aria-label="Recenter map"
              className="w-8 h-8 rounded-full vision-glass-soft flex items-center justify-center text-white/80 hover:text-white transition-colors"
            >
              <Compass className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Turn-by-turn whisper footer (appears only when route or message exists) */}
      {(routeSummary || statusMessage) && (
        <div className="px-4 py-3 border-t border-white/10 flex items-center justify-between gap-3">
          {routeSummary ? (
            <>
              <div className="flex items-start gap-2.5 min-w-0">
                <Navigation className="w-4 h-4 text-cyan-300 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="text-[13px] font-medium text-white truncate">
                    {routeSummary.nextStep}
                  </p>
                  <p className="text-[11px] text-slate-300/80 truncate">
                    {routeSummary.destinationName}
                  </p>
                </div>
              </div>
              <div className="text-right shrink-0 font-mono tabular-nums">
                <div className="text-[13px] font-medium text-cyan-200">
                  {routeSummary.durationText}
                </div>
                <div className="text-[11px] text-slate-300/75">
                  {routeSummary.distanceText}
                </div>
              </div>
            </>
          ) : (
            <p className="text-[12px] text-slate-200/85">{statusMessage}</p>
          )}
        </div>
      )}
    </div>
  );
}

interface SpatialMapWindowProps {
  rect: SpatialWindowRect;
  isHandDragging: boolean;
  userLocation: { lat: number; lng: number } | null;
  searchQuery: string;
  zoomStepSignal: { seq: number; delta: number };
  routeSummary: SpatialRouteSummary | null;
  onClose: () => void;
}

export function SpatialMapWindow({
  rect,
  isHandDragging,
  userLocation,
  searchQuery,
  zoomStepSignal,
  routeSummary,
  onClose,
}: SpatialMapWindowProps) {
  const center = userLocation ?? DEFAULT_CENTER;

  return (
    <SpatialWindow
      id="map"
      title="Spatial Map"
      rect={rect}
      widthClass="w-[410px]"
      isHandDragging={isHandDragging}
      onClose={onClose}
    >
      {MAPS_API_KEY ? (
        <APIProvider apiKey={MAPS_API_KEY} language="en" region="US">
          <InnerSpatialMap
            userLocation={center}
            externalSearchQuery={searchQuery}
            zoomStepSignal={zoomStepSignal}
            routeSummary={routeSummary}
          />
        </APIProvider>
      ) : (
        <div className="h-[260px] flex flex-col items-center justify-center px-6 text-center gap-2">
          <p className="text-[14px] font-medium text-white/90">Google Maps key unavailable</p>
          <p className="text-[12px] text-slate-300/75">
            Enable Google Maps in settings to load live spatial navigation and places.
          </p>
        </div>
      )}
    </SpatialWindow>
  );
}
