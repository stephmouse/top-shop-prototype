import { describe, expect, it } from 'vitest';
import { pickSpatialNavTarget, type NavRect } from '../src/ui/spatialNav';

function rect(left: number, top: number, width: number, height: number): NavRect {
  return { left, top, right: left + width, bottom: top + height };
}

describe('pickSpatialNavTarget', () => {
  it('moves physically across 2D Rival Shopping grid and bottom action bar', () => {
    // 5 shelf items in a 3-col x 2-row grid + bottom actions row (Buy Selected, Leave Shop)
    const rects: NavRect[] = [
      rect(0, 0, 180, 64),     // 0: Row 1 Col 1
      rect(186, 0, 180, 64),   // 1: Row 1 Col 2
      rect(372, 0, 180, 64),   // 2: Row 1 Col 3
      rect(0, 70, 180, 64),    // 3: Row 2 Col 1
      rect(186, 70, 180, 64),  // 4: Row 2 Col 2
      rect(0, 144, 150, 34),   // 5: Buy Selected
      rect(158, 144, 110, 34), // 6: Leave Shop
    ];

    // Down from top-left drops into row 2 col 1 (not row 1 col 2)
    expect(pickSpatialNavTarget(rects, 0, 'down')).toBe(3);
    // Right across row 1 and wrap within row 1
    expect(pickSpatialNavTarget(rects, 0, 'right')).toBe(1);
    expect(pickSpatialNavTarget(rects, 2, 'right')).toBe(0);
    expect(pickSpatialNavTarget(rects, 0, 'left')).toBe(2);

    // Down from top-right (above empty slot) picks nearest item in row 2 (item 4)
    expect(pickSpatialNavTarget(rects, 2, 'down')).toBe(4);
    // Down from item 4 moves to Leave Shop (closest horizontally in actions row)
    expect(pickSpatialNavTarget(rects, 4, 'down')).toBe(6);
    // Left/right on bottom actions row switches between Buy Selected & Leave Shop
    expect(pickSpatialNavTarget(rects, 6, 'left')).toBe(5);
    expect(pickSpatialNavTarget(rects, 5, 'right')).toBe(6);
    // Up from Buy Selected goes directly back to item 3, wrapping up from row 1 lands on actions row
    expect(pickSpatialNavTarget(rects, 5, 'up')).toBe(3);
    expect(pickSpatialNavTarget(rects, 0, 'up')).toBe(5);
  });

  it('cycles horizontally and locks vertical movement on a single horizontal row', () => {
    const rects: NavRect[] = [
      rect(0, 0, 160, 120),
      rect(170, 0, 160, 120),
      rect(340, 0, 160, 120),
    ];

    expect(pickSpatialNavTarget(rects, 0, 'right')).toBe(1);
    expect(pickSpatialNavTarget(rects, 2, 'right')).toBe(0);
    expect(pickSpatialNavTarget(rects, 0, 'left')).toBe(2);
    expect(pickSpatialNavTarget(rects, 1, 'down')).toBe(1);
    expect(pickSpatialNavTarget(rects, 1, 'up')).toBe(1);
  });

  it('cycles vertically and locks horizontal movement on a single vertical list', () => {
    const rects: NavRect[] = [
      rect(0, 0, 400, 36),
      rect(0, 42, 400, 36),
      rect(0, 84, 400, 36),
    ];

    expect(pickSpatialNavTarget(rects, 0, 'down')).toBe(1);
    expect(pickSpatialNavTarget(rects, 2, 'down')).toBe(0);
    expect(pickSpatialNavTarget(rects, 0, 'up')).toBe(2);
    expect(pickSpatialNavTarget(rects, 1, 'left')).toBe(1);
    expect(pickSpatialNavTarget(rects, 1, 'right')).toBe(1);
  });

  it('handles initial selection and unlaid-out fallback rects cleanly', () => {
    const zeroRects: NavRect[] = [rect(0, 0, 0, 0), rect(0, 0, 0, 0), rect(0, 0, 0, 0)];
    expect(pickSpatialNavTarget([], -1, 'down')).toBe(-1);
    expect(pickSpatialNavTarget([rect(0, 0, 100, 30)], -1, 'down')).toBe(0);
    expect(pickSpatialNavTarget(zeroRects, -1, 'down')).toBe(0);
    expect(pickSpatialNavTarget(zeroRects, -1, 'up')).toBe(2);
    expect(pickSpatialNavTarget(zeroRects, 0, 'down')).toBe(1);
    expect(pickSpatialNavTarget(zeroRects, 0, 'up')).toBe(2);
  });
});
