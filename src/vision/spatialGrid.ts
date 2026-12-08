export interface SpatialGridConfig {
  cols: number;
  rows: number;
  marginX: number;
  marginY: number;
}

export const DEFAULT_SPATIAL_GRID_CONFIG: SpatialGridConfig = {
  cols: 12,
  rows: 8,
  marginX: 0.04,
  marginY: 0.08,
};

export interface SpatialOverlayItem {
  id: string;
  title: string;
  kind: 'html' | 'svg' | 'file';
  /** Raw HTML document, SVG markup, or text/code content */
  content: string;
  /** Optional linked workspace fileId */
  fileId?: string;
  /** Normalized top-left position [0..1] in lens viewport */
  x: number;
  y: number;
  /** Normalized size [0..1] in lens viewport */
  w: number;
  h: number;
  /** Snapped virtual grid coordinates */
  col: number;
  row: number;
  colSpan: number;
  rowSpan: number;
  zIndex: number;
  opacity: number;
  /** Optional real-world anchor label from spatial scan */
  anchorSubject?: string;
  createdAtMs: number;
}

export interface SpatialGridGrabState {
  itemId: string;
  /** Exact offset between pinch point and item top-left so element never jumps on grab */
  offsetX: number;
  offsetY: number;
  startPinchX: number;
  startPinchY: number;
  moved: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function gridCellToNormalized(
  col: number,
  row: number,
  colSpan: number,
  rowSpan: number,
  cfg: SpatialGridConfig = DEFAULT_SPATIAL_GRID_CONFIG,
): { x: number; y: number; w: number; h: number } {
  const usableW = 1 - cfg.marginX * 2;
  const usableH = 1 - cfg.marginY * 2;
  const cellW = usableW / cfg.cols;
  const cellH = usableH / cfg.rows;

  const clampedColSpan = clamp(Math.round(colSpan), 1, cfg.cols);
  const clampedRowSpan = clamp(Math.round(rowSpan), 1, cfg.rows);
  const clampedCol = clamp(Math.round(col), 0, cfg.cols - clampedColSpan);
  const clampedRow = clamp(Math.round(row), 0, cfg.rows - clampedRowSpan);

  return {
    x: cfg.marginX + clampedCol * cellW,
    y: cfg.marginY + clampedRow * cellH,
    w: clampedColSpan * cellW,
    h: clampedRowSpan * cellH,
  };
}

export function normalizedToGridCell(
  x: number,
  y: number,
  w: number,
  h: number,
  cfg: SpatialGridConfig = DEFAULT_SPATIAL_GRID_CONFIG,
): { col: number; row: number; colSpan: number; rowSpan: number; snappedX: number; snappedY: number } {
  const usableW = 1 - cfg.marginX * 2;
  const usableH = 1 - cfg.marginY * 2;
  const cellW = usableW / cfg.cols;
  const cellH = usableH / cfg.rows;

  const colSpan = clamp(Math.round(w / cellW), 1, cfg.cols);
  const rowSpan = clamp(Math.round(h / cellH), 1, cfg.rows);
  const col = clamp(Math.round((x - cfg.marginX) / cellW), 0, cfg.cols - colSpan);
  const row = clamp(Math.round((y - cfg.marginY) / cellH), 0, cfg.rows - rowSpan);

  return {
    col,
    row,
    colSpan,
    rowSpan,
    snappedX: cfg.marginX + col * cellW,
    snappedY: cfg.marginY + row * cellH,
  };
}

/**
 * Exact hit-testing against floating elements on the virtual spatial grid.
 * Checks highest z-index first; includes a small ergonomic touch halo so grabbing feels effortless.
 */
export function hitTestSpatialGrid(
  items: readonly SpatialOverlayItem[],
  px: number,
  py: number,
  haloPadding = 0.025,
): SpatialOverlayItem | null {
  let best: SpatialOverlayItem | null = null;
  for (const item of items) {
    const inside =
      px >= item.x - haloPadding &&
      px <= item.x + item.w + haloPadding &&
      py >= item.y - haloPadding &&
      py <= item.y + item.h + haloPadding;
    if (inside) {
      if (!best || item.zIndex > best.zIndex) {
        best = item;
      }
    }
  }
  return best;
}

/**
 * Starts a direct zero-jump grab on a spatial grid element right where the user's fingers meet.
 */
export function beginSpatialGridGrab(
  items: readonly SpatialOverlayItem[],
  pinchX: number,
  pinchY: number,
  gazeFallback?: { x: number; y: number } | null,
): { items: SpatialOverlayItem[]; grab: SpatialGridGrabState } | null {
  let target = hitTestSpatialGrid(items, pinchX, pinchY, 0.03);
  if (!target && gazeFallback) {
    target = hitTestSpatialGrid(items, gazeFallback.x, gazeFallback.y, 0.035);
  }
  if (!target) return null;

  const maxZ = items.reduce((acc, it) => Math.max(acc, it.zIndex), 1);
  const nextItems = items.map((it) =>
    it.id === target!.id ? { ...it, zIndex: maxZ + 1 } : it,
  );

  return {
    items: nextItems,
    grab: {
      itemId: target.id,
      offsetX: pinchX - target.x,
      offsetY: pinchY - target.y,
      startPinchX: pinchX,
      startPinchY: pinchY,
      moved: false,
    },
  };
}

/**
 * Translates the grabbed spatial element 1:1 with the exact finger pinch midpoint.
 */
export function moveSpatialGridGrab(
  items: readonly SpatialOverlayItem[],
  grab: SpatialGridGrabState,
  pinchX: number,
  pinchY: number,
  cfg: SpatialGridConfig = DEFAULT_SPATIAL_GRID_CONFIG,
): { items: SpatialOverlayItem[]; grab: SpatialGridGrabState } {
  const movedDist = Math.hypot(pinchX - grab.startPinchX, pinchY - grab.startPinchY);
  const nextGrab: SpatialGridGrabState = {
    ...grab,
    moved: grab.moved || movedDist > 0.012,
  };

  const nextItems = items.map((item) => {
    if (item.id !== grab.itemId) return item;
    const rawX = pinchX - grab.offsetX;
    const rawY = pinchY - grab.offsetY;
    const x = clamp(rawX, cfg.marginX * 0.5, 1 - item.w - cfg.marginX * 0.5);
    const y = clamp(rawY, cfg.marginY * 0.5, 1 - item.h - cfg.marginY * 0.5);
    return { ...item, x, y };
  });

  return { items: nextItems, grab: nextGrab };
}

/**
 * Snaps the released element cleanly onto the nearest virtual grid cell.
 */
export function releaseSpatialGridGrab(
  items: readonly SpatialOverlayItem[],
  grab: SpatialGridGrabState,
  cfg: SpatialGridConfig = DEFAULT_SPATIAL_GRID_CONFIG,
): SpatialOverlayItem[] {
  return items.map((item) => {
    if (item.id !== grab.itemId) return item;
    const snapped = normalizedToGridCell(item.x, item.y, item.w, item.h, cfg);
    return {
      ...item,
      col: snapped.col,
      row: snapped.row,
      x: snapped.snappedX,
      y: snapped.snappedY,
    };
  });
}

/**
 * Creates a spatial grid overlay anchored near a normalized viewport bounding box (e.g. from Scan).
 */
export function createSpatialOverlayAtRegion(params: {
  id?: string;
  title: string;
  kind: 'html' | 'svg' | 'file';
  content: string;
  fileId?: string;
  anchorSubject?: string;
  region?: { x: number; y: number; w: number; h: number };
  existingItems: readonly SpatialOverlayItem[];
  opacity?: number;
  cfg?: SpatialGridConfig;
}): SpatialOverlayItem {
  const cfg = params.cfg ?? DEFAULT_SPATIAL_GRID_CONFIG;
  const maxZ = params.existingItems.reduce((acc, it) => Math.max(acc, it.zIndex), 1);

  const rawX = params.region ? clamp(params.region.x, cfg.marginX, 0.72) : 0.28;
  const rawY = params.region ? clamp(params.region.y, cfg.marginY, 0.62) : 0.2;
  const rawW = params.region ? clamp(params.region.w, 0.22, 0.56) : 0.38;
  const rawH = params.region ? clamp(params.region.h, 0.22, 0.58) : 0.42;

  const snapped = normalizedToGridCell(rawX, rawY, rawW, rawH, cfg);
  const geom = gridCellToNormalized(
    snapped.col,
    snapped.row,
    snapped.colSpan,
    snapped.rowSpan,
    cfg,
  );

  return {
    id: params.id ?? `spatial_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title: params.title.trim().slice(0, 48) || 'Scan',
    kind: params.kind,
    content: params.content,
    fileId: params.fileId,
    anchorSubject: params.anchorSubject,
    x: geom.x,
    y: geom.y,
    w: geom.w,
    h: geom.h,
    col: snapped.col,
    row: snapped.row,
    colSpan: snapped.colSpan,
    rowSpan: snapped.rowSpan,
    zIndex: maxZ + 1,
    opacity: clamp(params.opacity ?? 0.9, 0.35, 1.0),
    createdAtMs: Date.now(),
  };
}

export function applyImuParallax(
  baseX: number,
  baseY: number,
  parallaxX: number,
  parallaxY: number,
): { x: number; y: number } {
  return {
    x: clamp(baseX + parallaxX, 0.01, 0.95),
    y: clamp(baseY + parallaxY, 0.02, 0.92),
  };
}
