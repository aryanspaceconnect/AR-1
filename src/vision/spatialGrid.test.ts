import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyImuParallax,
  beginSpatialGridGrab,
  createSpatialOverlayAtRegion,
  gridCellToNormalized,
  hitTestSpatialGrid,
  moveSpatialGridGrab,
  normalizedToGridCell,
  releaseSpatialGridGrab,
} from './spatialGrid.ts';

test('1. Virtual 12x8 grid cell round-trips normalized geometry deterministically', () => {
  const geom = gridCellToNormalized(3, 2, 4, 3);
  const cell = normalizedToGridCell(geom.x, geom.y, geom.w, geom.h);
  assert.equal(cell.col, 3);
  assert.equal(cell.row, 2);
  assert.equal(cell.colSpan, 4);
  assert.equal(cell.rowSpan, 3);
});

test('2. Exact-pinch zero-jump grab moves 1:1 with fingers and snaps cleanly to grid on release', () => {
  const item = createSpatialOverlayAtRegion({
    id: 'ov_1',
    title: 'Coffee',
    kind: 'svg',
    content: '<svg></svg>',
    region: { x: 0.14, y: 0.2, w: 0.3, h: 0.3 },
    existingItems: [],
  });

  const pinchX = item.x + 0.1;
  const pinchY = item.y + 0.08;
  const grabRes = beginSpatialGridGrab([item], pinchX, pinchY);
  assert.ok(grabRes);
  assert.equal(grabRes.grab.itemId, 'ov_1');
  // Zero jump on grab
  assert.ok(Math.abs(grabRes.items[0].x - item.x) < 1e-6);
  assert.ok(Math.abs(grabRes.items[0].y - item.y) < 1e-6);

  // Move fingers +0.25 right, +0.12 down -> element shifts identically
  const moved = moveSpatialGridGrab(grabRes.items, grabRes.grab, pinchX + 0.25, pinchY + 0.12);
  assert.equal(moved.grab.moved, true);
  assert.ok(Math.abs(moved.items[0].x - (item.x + 0.25)) < 1e-6);
  assert.ok(Math.abs(moved.items[0].y - (item.y + 0.12)) < 1e-6);

  // Release snaps onto virtual grid cell
  const snapped = releaseSpatialGridGrab(moved.items, moved.grab);
  assert.ok(snapped[0].col > item.col, 'Element should snap to a column further right');
});

test('3. Gaze fallback allows grabbing a glanced overlay when fingers pinch slightly off-box', () => {
  const item = createSpatialOverlayAtRegion({
    id: 'ov_gaze',
    title: 'Lamp',
    kind: 'html',
    content: '<div></div>',
    region: { x: 0.55, y: 0.2, w: 0.3, h: 0.3 },
    existingItems: [],
  });
  // Direct pinch at far left misses
  assert.equal(hitTestSpatialGrid([item], 0.1, 0.1), null);
  // Gaze looking at the overlay lets pinch grab it cleanly
  const grabRes = beginSpatialGridGrab([item], 0.1, 0.1, { x: item.x + 0.1, y: item.y + 0.1 });
  assert.ok(grabRes);
  assert.equal(grabRes.grab.itemId, 'ov_gaze');
});

test('4. IMU parallax offsets stay bounded safely within lens viewport', () => {
  const p = applyImuParallax(0.92, 0.9, 0.08, 0.08);
  assert.ok(p.x <= 0.95 && p.y <= 0.92);
});
