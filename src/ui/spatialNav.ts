export type NavDirection = 'up' | 'down' | 'left' | 'right';

export interface NavRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface NavEntry {
  idx: number;
  rect: NavRect;
  cx: number;
  cy: number;
  w: number;
  h: number;
}

interface NavRow {
  minTop: number;
  maxBottom: number;
  items: NavEntry[];
}

function buildRows(entries: NavEntry[]): NavRow[] {
  const byTop = [...entries].sort(
    (a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left || a.idx - b.idx
  );
  const rows: NavRow[] = [];

  for (const entry of byTop) {
    const lastRow = rows[rows.length - 1];
    if (lastRow) {
      const overlap =
        Math.min(lastRow.maxBottom, entry.rect.bottom) - Math.max(lastRow.minTop, entry.rect.top);
      const minHeight = Math.min(lastRow.maxBottom - lastRow.minTop, entry.h);
      if (minHeight > 0 && overlap >= minHeight * 0.25) {
        lastRow.items.push(entry);
        lastRow.minTop = Math.min(lastRow.minTop, entry.rect.top);
        lastRow.maxBottom = Math.max(lastRow.maxBottom, entry.rect.bottom);
        continue;
      }
    }
    rows.push({
      minTop: entry.rect.top,
      maxBottom: entry.rect.bottom,
      items: [entry],
    });
  }

  for (const row of rows) {
    row.items.sort((a, b) => a.rect.left - b.rect.left || a.idx - b.idx);
  }
  return rows;
}

function pickBestVerticalMatch(cur: NavEntry, targetRow: readonly NavEntry[]): number {
  const overlapping = targetRow
    .map((cand) => ({
      cand,
      overlap: Math.min(cur.rect.right, cand.rect.right) - Math.max(cur.rect.left, cand.rect.left),
      centerDist: Math.abs(cand.cx - cur.cx),
    }))
    .filter((entry) => entry.overlap > 0);

  if (overlapping.length > 0) {
    overlapping.sort(
      (a, b) => a.centerDist - b.centerDist || b.overlap - a.overlap || a.cand.idx - b.cand.idx
    );
    return overlapping[0]!.cand.idx;
  }

  const nearest = targetRow.map((cand) => ({
    cand,
    edgeGap: Math.max(0, cand.rect.left - cur.rect.right, cur.rect.left - cand.rect.right),
    centerDist: Math.abs(cand.cx - cur.cx),
  }));
  nearest.sort(
    (a, b) => a.edgeGap - b.edgeGap || a.centerDist - b.centerDist || a.cand.idx - b.cand.idx
  );
  return nearest[0]!.cand.idx;
}

/**
 * Picks the next focusable menu control index by matching the pressed arrow key
 * to visual rows and column alignment derived from bounding rectangles.
 */
export function pickSpatialNavTarget(
  rects: readonly NavRect[],
  currentIndex: number,
  direction: NavDirection
): number {
  if (rects.length === 0) return -1;
  if (rects.length === 1) return 0;

  const isForward = direction === 'down' || direction === 'right';
  if (currentIndex < 0 || currentIndex >= rects.length) {
    return isForward ? 0 : rects.length - 1;
  }

  const entries: NavEntry[] = rects.map((rect, idx) => ({
    idx,
    rect,
    cx: (rect.left + rect.right) / 2,
    cy: (rect.top + rect.bottom) / 2,
    w: Math.max(0, rect.right - rect.left),
    h: Math.max(0, rect.bottom - rect.top),
  }));

  if (entries.every((e) => e.w <= 0 && e.h <= 0)) {
    const delta = isForward ? 1 : -1;
    return (currentIndex + delta + rects.length) % rects.length;
  }

  const rows = buildRows(entries);
  let rowIdx = -1;
  let colIdx = -1;
  for (let r = 0; r < rows.length; r++) {
    const c = rows[r]!.items.findIndex((item) => item.idx === currentIndex);
    if (c !== -1) {
      rowIdx = r;
      colIdx = c;
      break;
    }
  }
  if (rowIdx === -1 || colIdx === -1) return currentIndex;

  const curRow = rows[rowIdx]!.items;
  const curEntry = curRow[colIdx]!;

  if (direction === 'left' || direction === 'right') {
    if (curRow.length <= 1) return currentIndex;
    const delta = direction === 'right' ? 1 : -1;
    return curRow[(colIdx + delta + curRow.length) % curRow.length]!.idx;
  }

  if (rows.length <= 1) return currentIndex;
  const delta = direction === 'down' ? 1 : -1;
  const nextRow = rows[(rowIdx + delta + rows.length) % rows.length]!.items;
  return pickBestVerticalMatch(curEntry, nextRow);
}
