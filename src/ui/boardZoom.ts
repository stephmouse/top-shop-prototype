export const MIN_BOARD_ZOOM = 0.25;
export const MIN_FIT_ZOOM = 0.22;
export const MAX_BOARD_ZOOM = 1.6;
export const ZOOMED_OUT_THRESHOLD = 0.68;
export const DEFAULT_MOBILE_MIN_ZOOM = 0.75;
export const ZOOM_PRESETS = [0.3, 0.45, 0.6, 0.75, 0.9, 1.0, 1.15, 1.35, 1.5] as const;

const ZOOM_STORAGE_KEY = 'top_shop_board_zoom_v1';
const OVERLAY_COLLAPSED_STORAGE_KEY = 'top_shop_zoom_overlay_collapsed_v1';
const PINCH_TAP_SUPPRESS_MS = 220;

export type BoardZoomState =
  | { mode: 'fit' }
  | { mode: 'manual'; scale: number };

export interface BoardZoomOptions {
  boardEl: HTMLElement;
  onFocusActivePlayer?: () => void;
}

export interface BoardZoomController {
  toolbarEl: HTMLElement;
  overlayEl: HTMLElement;
  viewportEl: HTMLElement;
  sizerEl: HTMLElement;
  canvasEl: HTMLElement;
  getScale: () => number;
  syncLayout: () => void;
  scrollToTile: (tileEl: HTMLElement, behavior?: ScrollBehavior, onlyIfNearEdge?: boolean) => void;
  setFit: () => void;
  resetZoom: () => void;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function roundScale(scale: number): number {
  return Math.round(scale * 1000) / 1000;
}

/** Natural unscaled pixel width needed for a stage's 104px tile columns + 6px gaps + 22px frame. */
export function computeNaturalBoardWidth(cols: number): number {
  const safeCols = Math.max(1, Math.floor(cols));
  return safeCols * 104 + Math.max(0, safeCols - 1) * 6 + 22;
}

/** Computes a Fit-to-width zoom factor clamped between `MIN_FIT_ZOOM` and `1.0`. */
export function computeFitZoom(viewportWidth: number, naturalBoardWidth: number): number {
  if (viewportWidth <= 0 || naturalBoardWidth <= 0) return 1;
  return roundScale(clamp(viewportWidth / naturalBoardWidth, MIN_FIT_ZOOM, 1));
}

/** Keeps the board viewport vertical footprint stable across zoom levels while capping tall maps cleanly. */
export function computeViewportHeight(baseH: number, windowHeight: number, windowWidth: number): number {
  if (baseH <= 0) return 0;
  if (windowHeight <= 0) return baseH;
  const capRatio = windowWidth < 768 ? 0.56 : 0.65;
  return Math.min(baseH, Math.round(windowHeight * capRatio));
}

/** Steps zoom cleanly to the next preset up or down, respecting the stage's Fit minimum floor. */
export function stepZoomPreset(
  currentScale: number,
  direction: 'in' | 'out',
  minScale = MIN_BOARD_ZOOM
): number {
  if (direction === 'in') {
    const next = ZOOM_PRESETS.find((p) => p > currentScale + 0.015);
    return next ?? MAX_BOARD_ZOOM;
  }
  const floor = clamp(minScale, MIN_FIT_ZOOM, 1);
  for (let i = ZOOM_PRESETS.length - 1; i >= 0; i--) {
    const preset = ZOOM_PRESETS[i]!;
    if (preset < currentScale - 0.015 && preset >= floor - 0.001) return preset;
  }
  return roundScale(floor);
}

/** Preserves the point under a wheel cursor or pinch midpoint when changing scale, clamped to bounds. */
export function computeAnchoredScroll(
  scrollPos: number,
  anchorOffset: number,
  oldScale: number,
  newScale: number,
  maxScroll?: number
): number {
  const raw =
    oldScale <= 0 || newScale <= 0
      ? Math.max(0, scrollPos)
      : Math.max(0, ((scrollPos + anchorOffset) / oldScale) * newScale - anchorOffset);
  return maxScroll !== undefined ? Math.min(Math.max(0, maxScroll), raw) : raw;
}

/** Computes target scroll coordinate to center a tile inside the zoomed viewport, clamped to map edges. */
export function computeTileCenterScroll(
  tileOffset: number,
  tileSize: number,
  zoom: number,
  viewportSize: number,
  contentSize?: number
): number {
  const raw = Math.max(0, (tileOffset + tileSize / 2) * zoom - viewportSize / 2);
  if (contentSize === undefined) return raw;
  const maxScroll = Math.max(0, contentSize - viewportSize);
  return Math.min(maxScroll, raw);
}

/**
 * Computes scroll target for following a tile along one axis.
 * When `onlyIfNearEdge` is true, avoids shifting the camera if the tile is already comfortably inside view.
 */
export function computeFollowScroll(
  currentScroll: number,
  tileOffset: number,
  tileSize: number,
  zoom: number,
  viewportSize: number,
  contentSize: number,
  onlyIfNearEdge = false
): number {
  if (contentSize <= viewportSize + 1) return 0;
  const maxScroll = Math.max(0, contentSize - viewportSize);
  if (onlyIfNearEdge) {
    const pad = Math.min(48, viewportSize * 0.18);
    const tileStart = tileOffset * zoom;
    const tileEnd = (tileOffset + tileSize) * zoom;
    if (tileStart >= currentScroll + pad && tileEnd <= currentScroll + viewportSize - pad) {
      return clamp(currentScroll, 0, maxScroll);
    }
  }
  return computeTileCenterScroll(tileOffset, tileSize, zoom, viewportSize, contentSize);
}

/** Applies frame-rate-independent exponential decay to drag-flick velocity (px/ms). */
export function stepMomentumVelocity(
  velocityPxPerMs: number,
  dtMs: number,
  decayPerFrame = 0.92
): number {
  return velocityPxPerMs * Math.pow(decayPerFrame, Math.max(0, dtMs) / 16.67);
}

/** Smoothly eases zoom toward target scale in a frame-rate-independent curve. */
export function stepZoomAnimation(
  currentScale: number,
  targetScale: number,
  dtMs: number,
  tauMs = 55
): number {
  if (Math.abs(targetScale - currentScale) < 0.0015 || dtMs <= 0 || tauMs <= 0) {
    return targetScale;
  }
  const alpha = 1 - Math.exp(-dtMs / tauMs);
  const next = currentScale + (targetScale - currentScale) * alpha;
  return Math.abs(targetScale - next) < 0.0015 ? targetScale : next;
}

/** Chooses the initial zoom mode/scale for a viewport width (phones start zoomed legibly instead of tiny Fit). */
export function getDefaultZoomState(
  viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1024
): BoardZoomState {
  if (viewportWidth < 768) {
    return { mode: 'manual', scale: DEFAULT_MOBILE_MIN_ZOOM };
  }
  return { mode: 'manual', scale: 1 };
}

function loadZoomState(): BoardZoomState {
  try {
    const raw = localStorage.getItem(ZOOM_STORAGE_KEY);
    if (!raw) return getDefaultZoomState();
    const parsed = JSON.parse(raw) as { mode?: unknown; scale?: unknown };
    if (parsed.mode === 'fit') return { mode: 'fit' };
    if (parsed.mode === 'manual' && typeof parsed.scale === 'number' && Number.isFinite(parsed.scale)) {
      return { mode: 'manual', scale: roundScale(clamp(parsed.scale, MIN_BOARD_ZOOM, MAX_BOARD_ZOOM)) };
    }
  } catch {
    // Ignore unavailable storage or malformed JSON.
  }
  return getDefaultZoomState();
}

function saveZoomState(state: BoardZoomState): void {
  try {
    localStorage.setItem(ZOOM_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota errors.
  }
}

function loadOverlayCollapsed(): boolean {
  try {
    return localStorage.getItem(OVERLAY_COLLAPSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function mkToolbarBtn(label: string, title: string, onClick: () => void, cls = ''): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = cls ? `board-zoom-btn ${cls}` : 'board-zoom-btn';
  btn.textContent = label;
  btn.title = title;
  btn.setAttribute('aria-label', title);
  btn.addEventListener('click', onClick);
  return btn;
}

/**
 * Manages client-side map zooming (toolbar buttons, Ctrl+Wheel, 2-finger pinch-to-zoom)
 * around a layout-space CSS Grid board so all SVG routes, tokens, and popups stay pixel-aligned.
 */
export function createBoardZoomController(options: BoardZoomOptions): BoardZoomController {
  const { boardEl, onFocusActivePlayer } = options;

  let zoomState: BoardZoomState = loadZoomState();
  let targetScale = zoomState.mode === 'manual' ? zoomState.scale : 1;
  let displayScale = targetScale;
  let zoomRafId: number | null = null;
  let isTouchPinching = false;
  let zoomAnchor: { contentX: number; contentY: number; anchorX: number; anchorY: number } | null = null;
  let suppressClickUntil = 0;

  const toolbarEl = document.createElement('div');
  toolbarEl.className = 'topbar-zoom-group';
  toolbarEl.setAttribute('role', 'group');
  toolbarEl.setAttribute('aria-label', 'Mall Map Zoom Controls');

  const overlayEl = document.createElement('div');
  overlayEl.className = 'board-zoom-overlay';
  overlayEl.setAttribute('role', 'group');
  overlayEl.setAttribute('aria-label', 'Mall Map Controls');

  const viewportEl = document.createElement('div');
  viewportEl.className = 'board-viewport';

  const sizerEl = document.createElement('div');
  sizerEl.className = 'board-sizer';

  const canvasEl = document.createElement('div');
  canvasEl.className = 'board-canvas';

  sizerEl.appendChild(canvasEl);
  viewportEl.appendChild(sizerEl);

  const readCols = (): number => {
    const raw = Number(boardEl.style.getPropertyValue('--board-cols'));
    return Number.isFinite(raw) && raw > 0 ? raw : 11;
  };

  const outBtns: HTMLButtonElement[] = [];
  const pctBtns: HTMLButtonElement[] = [];
  const inBtns: HTMLButtonElement[] = [];
  const fitBtns: HTMLButtonElement[] = [];
  let lastBaseW = -1;

  const measureViewportWidth = (): number => {
    const maxVpW =
      typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : Infinity;
    return Math.min(maxVpW, Math.max(0, viewportEl.clientWidth));
  };

  const getMetrics = () => {
    const naturalW = computeNaturalBoardWidth(readCols());
    const vpW = measureViewportWidth();
    const baseW = vpW > 0 ? Math.max(naturalW, vpW) : naturalW;
    const minScale = computeFitZoom(vpW > 0 ? vpW : naturalW, naturalW);
    const baseH = Math.max(boardEl.offsetHeight, boardEl.scrollHeight);
    return { baseW, minScale, baseH };
  };

  const getMinScale = (): number => getMetrics().minScale;

  const cancelZoomAnim = (): void => {
    if (zoomRafId !== null) {
      window.cancelAnimationFrame(zoomRafId);
      zoomRafId = null;
    }
    zoomAnchor = null;
    if (!isTouchPinching) canvasEl.classList.remove('is-zooming');
  };

  const applyScaleToDom = (scale: number, baseW: number, baseH: number, minScale: number): void => {
    if (baseW !== lastBaseW) {
      lastBaseW = baseW;
      canvasEl.style.width = `${baseW}px`;
    }
    canvasEl.style.transform = Math.abs(scale - 1) < 0.0005 ? '' : `scale(${scale})`;
    canvasEl.classList.toggle('is-zoomed-out', scale <= ZOOMED_OUT_THRESHOLD);

    sizerEl.style.width = `${Math.round(baseW * scale)}px`;
    if (baseH > 0) {
      const winH = typeof window !== 'undefined' ? window.innerHeight : 0;
      const winW = typeof window !== 'undefined' ? window.innerWidth : 1024;
      const isMobile = winW > 0 && winW <= 760;
      const scaledH = Math.round(baseH * scale);
      sizerEl.style.height = `${scaledH}px`;

      if (isMobile) {
        // Mobile flex layout gives `.board-viewport` a consistent vertical bounding box across zoom levels.
        viewportEl.style.height = '';
        viewportEl.style.maxHeight = '';
        const vpH = viewportEl.clientHeight;
        if (vpH > 0 && scaledH < vpH) {
          sizerEl.style.marginTop = `${Math.floor((vpH - scaledH) / 2)}px`;
          sizerEl.style.marginBottom = '';
        } else {
          sizerEl.style.marginTop = '';
          sizerEl.style.marginBottom = '58px';
        }
      } else {
        const vpH = computeViewportHeight(baseH, winH, winW);
        viewportEl.style.height = `${vpH}px`;
        viewportEl.style.maxHeight = `${vpH}px`;
        sizerEl.style.marginTop = scaledH < vpH ? `${Math.floor((vpH - scaledH) / 2)}px` : '';
        sizerEl.style.marginBottom = '';
      }
    } else {
      viewportEl.style.height = '';
      viewportEl.style.maxHeight = '';
      sizerEl.style.height = '';
      sizerEl.style.marginTop = '';
      sizerEl.style.marginBottom = '';
    }

    const pctLabel = `${Math.round(targetScale * 100)}%`;
    const isManual100 = zoomState.mode === 'manual' && Math.abs(targetScale - 1) < 0.005;
    const isFit = zoomState.mode === 'fit';
    for (const btn of pctBtns) {
      btn.textContent = pctLabel;
      btn.classList.toggle('is-active', isManual100);
    }
    for (const btn of fitBtns) {
      btn.classList.toggle('is-active', isFit);
      btn.setAttribute('aria-pressed', String(isFit));
    }
    for (const btn of outBtns) btn.disabled = targetScale <= minScale + 0.001;
    for (const btn of inBtns) btn.disabled = targetScale >= MAX_BOARD_ZOOM - 0.001;

    const hasOverflow =
      viewportEl.scrollWidth > viewportEl.clientWidth + 1 ||
      viewportEl.scrollHeight > viewportEl.clientHeight + 1;
    viewportEl.classList.toggle('is-pannable', hasOverflow);
  };

  const syncLayout = (): void => {
    const { baseW, minScale, baseH } = getMetrics();
    targetScale =
      zoomState.mode === 'fit'
        ? minScale
        : clamp(zoomState.scale, minScale, MAX_BOARD_ZOOM);
    if (zoomRafId === null) {
      displayScale = targetScale;
    }
    applyScaleToDom(displayScale, baseW, baseH, minScale);
  };

  const prefersReducedMotion = (): boolean =>
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const applyAnchorScroll = (scale: number): void => {
    if (!zoomAnchor) return;
    const maxLeft = Math.max(0, viewportEl.scrollWidth - viewportEl.clientWidth);
    const maxTop = Math.max(0, viewportEl.scrollHeight - viewportEl.clientHeight);
    viewportEl.scrollLeft = clamp(zoomAnchor.contentX * scale + sizerEl.offsetLeft - zoomAnchor.anchorX, 0, maxLeft);
    viewportEl.scrollTop = clamp(zoomAnchor.contentY * scale + sizerEl.offsetTop - zoomAnchor.anchorY, 0, maxTop);
  };

  const transitionZoom = (
    nextState: BoardZoomState,
    anchor?: { clientX: number; clientY: number },
    instant = false
  ): void => {
    cancelMomentum();
    const { baseW, minScale, baseH } = getMetrics();
    const nextTarget =
      nextState.mode === 'fit'
        ? minScale
        : clamp(nextState.scale, minScale, MAX_BOARD_ZOOM);

    zoomState = nextState;
    targetScale = nextTarget;
    saveZoomState(zoomState);

    const rect = viewportEl.getBoundingClientRect();
    const anchorX = anchor && rect.width > 0 ? anchor.clientX - rect.left : viewportEl.clientWidth / 2;
    const anchorY = anchor && rect.width > 0 ? anchor.clientY - rect.top : viewportEl.clientHeight / 2;
    const curScale = Math.max(0.05, displayScale);
    zoomAnchor = {
      contentX: (viewportEl.scrollLeft + anchorX - sizerEl.offsetLeft) / curScale,
      contentY: (viewportEl.scrollTop + anchorY - sizerEl.offsetTop) / curScale,
      anchorX,
      anchorY,
    };

    if (
      instant ||
      prefersReducedMotion() ||
      Math.abs(targetScale - displayScale) < 0.0015 ||
      typeof window === 'undefined' ||
      typeof window.requestAnimationFrame !== 'function'
    ) {
      cancelZoomAnim();
      displayScale = targetScale;
      applyScaleToDom(displayScale, baseW, baseH, minScale);
      if (rect.width > 0) applyAnchorScroll(displayScale);
      return;
    }

    // Update toolbar readout/disabled states immediately while keeping existing rAF loop alive.
    applyScaleToDom(displayScale, baseW, baseH, minScale);
    if (zoomRafId !== null) return;

    canvasEl.classList.add('is-zooming');
    let lastTime = performance.now();

    const step = (now: number) => {
      const dt = Math.min(40, Math.max(4, now - lastTime));
      lastTime = now;
      displayScale = stepZoomAnimation(displayScale, targetScale, dt);

      const m = getMetrics();
      applyScaleToDom(displayScale, m.baseW, m.baseH, m.minScale);
      if (viewportEl.clientWidth > 0) applyAnchorScroll(displayScale);

      if (Math.abs(targetScale - displayScale) >= 0.0015) {
        zoomRafId = window.requestAnimationFrame(step);
      } else {
        displayScale = targetScale;
        applyScaleToDom(displayScale, m.baseW, m.baseH, m.minScale);
        if (viewportEl.clientWidth > 0) applyAnchorScroll(displayScale);
        zoomRafId = null;
        zoomAnchor = null;
        if (!isTouchPinching) canvasEl.classList.remove('is-zooming');
      }
    };
    zoomRafId = window.requestAnimationFrame(step);
  };

  const setManualScale = (
    nextScale: number,
    anchor?: { clientX: number; clientY: number },
    instant = false
  ): void => {
    const minScale = getMinScale();
    const clamped = roundScale(clamp(nextScale, minScale, MAX_BOARD_ZOOM));
    const nextState: BoardZoomState =
      clamped <= minScale + 0.004 && minScale < 1
        ? { mode: 'fit' }
        : { mode: 'manual', scale: clamped };
    transitionZoom(nextState, anchor, instant);
  };

  const setFit = (): void => {
    transitionZoom({ mode: 'fit' });
  };

  const resetZoom = (): void => {
    setManualScale(1);
  };

  const populateControls = (target: HTMLElement): void => {
    const outBtn = mkToolbarBtn('−', 'Zoom Out', () =>
      setManualScale(stepZoomPreset(targetScale, 'out', getMinScale()))
    );
    const pctBtn = mkToolbarBtn('100%', 'Reset Zoom to 100%', resetZoom, 'board-zoom-readout');
    const inBtn = mkToolbarBtn('+', 'Zoom In', () =>
      setManualScale(stepZoomPreset(targetScale, 'in', getMinScale()))
    );
    const fitBtn = mkToolbarBtn('Fit', 'Fit Mall Map to Screen', setFit);
    outBtns.push(outBtn);
    pctBtns.push(pctBtn);
    inBtns.push(inBtn);
    fitBtns.push(fitBtn);
    target.append(outBtn, pctBtn, inBtn, fitBtn);
    if (onFocusActivePlayer) {
      target.appendChild(mkToolbarBtn('🎯', 'Center on Active Player', onFocusActivePlayer));
    }
  };

  populateControls(toolbarEl);

  const overlayControlsEl = document.createElement('div');
  overlayControlsEl.className = 'board-zoom-overlay-controls';
  populateControls(overlayControlsEl);

  let overlayCollapsed = loadOverlayCollapsed();
  const overlayToggleBtn = document.createElement('button');
  overlayToggleBtn.type = 'button';
  overlayToggleBtn.className = 'board-zoom-btn board-zoom-overlay-toggle';

  const syncOverlayCollapsedUi = (): void => {
    overlayEl.classList.toggle('is-collapsed', overlayCollapsed);
    overlayControlsEl.hidden = overlayCollapsed;
    overlayToggleBtn.textContent = overlayCollapsed ? '🔍' : '›';
    const label = overlayCollapsed ? 'Show Mall Map Controls' : 'Hide Mall Map Controls';
    overlayToggleBtn.title = label;
    overlayToggleBtn.setAttribute('aria-label', label);
    overlayToggleBtn.setAttribute('aria-expanded', overlayCollapsed ? 'false' : 'true');
  };

  overlayToggleBtn.addEventListener('click', () => {
    overlayCollapsed = !overlayCollapsed;
    try {
      localStorage.setItem(OVERLAY_COLLAPSED_STORAGE_KEY, overlayCollapsed ? '1' : '0');
    } catch {
      // Ignore storage quota errors.
    }
    syncOverlayCollapsedUi();
  });

  overlayEl.append(overlayControlsEl, overlayToggleBtn);
  syncOverlayCollapsedUi();

  // Desktop Ctrl+Wheel / trackpad pinch-zoom anchored cleanly at cursor position.
  viewportEl.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const factor = Math.exp(-e.deltaY * 0.0022);
      setManualScale(targetScale * factor, { clientX: e.clientX, clientY: e.clientY });
    },
    { passive: false }
  );

  // Mobile 2-finger pinch-to-zoom (instant 1:1 finger tracking; 1-finger panning stays native).
  let pinchBaseDist = 0;
  let pinchBaseScale = 1;
  let didPinch = false;

  const readTouchPair = (touches: TouchList): { dist: number; midX: number; midY: number } | null => {
    if (touches.length !== 2) return null;
    const a = touches[0]!;
    const b = touches[1]!;
    return {
      dist: Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY),
      midX: (a.clientX + b.clientX) / 2,
      midY: (a.clientY + b.clientY) / 2,
    };
  };

  viewportEl.addEventListener(
    'touchstart',
    (e) => {
      cancelMomentum();
      cancelZoomAnim();
      if (e.touches.length === 2) {
        const pair = readTouchPair(e.touches);
        if (pair && pair.dist > 10) {
          pinchBaseDist = pair.dist;
          pinchBaseScale = displayScale;
          didPinch = false;
          isTouchPinching = true;
          canvasEl.classList.add('is-zooming');
        }
      }
    },
    { passive: true }
  );

  viewportEl.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length !== 2 || pinchBaseDist <= 10) return;
      const pair = readTouchPair(e.touches);
      if (!pair || pair.dist <= 10) return;
      e.preventDefault();
      didPinch = true;
      setManualScale(
        pinchBaseScale * (pair.dist / pinchBaseDist),
        { clientX: pair.midX, clientY: pair.midY },
        true
      );
    },
    { passive: false }
  );

  const endPinch = (e: TouchEvent) => {
    if (e.touches.length < 2) {
      pinchBaseDist = 0;
      isTouchPinching = false;
      canvasEl.classList.remove('is-zooming');
      if (didPinch) {
        suppressClickUntil = Date.now() + PINCH_TAP_SUPPRESS_MS;
        didPinch = false;
      }
    }
  };
  viewportEl.addEventListener('touchend', endPinch);
  viewportEl.addEventListener('touchcancel', endPinch);

  viewportEl.addEventListener(
    'click',
    (e) => {
      if (Date.now() < suppressClickUntil) {
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true
  );

  // Desktop click-and-drag map panning with flick momentum (middle button or left drag > 6px).
  const DRAG_THRESHOLD_PX = 6;
  const MOMENTUM_MIN_START = 0.12;
  const MOMENTUM_MAX_SPEED = 3.5;
  const MOMENTUM_STOP_SPEED = 0.04;
  const MOMENTUM_MAX_PAUSE_MS = 80;

  let momentumRafId: number | null = null;
  function cancelMomentum(): void {
    if (momentumRafId !== null) {
      window.cancelAnimationFrame(momentumRafId);
      momentumRafId = null;
    }
  }

  function startMomentum(initialVx: number, initialVy: number): void {
    cancelMomentum();
    const speed = Math.hypot(initialVx, initialVy);
    if (speed < MOMENTUM_MIN_START || typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      return;
    }
    const scaleCap = Math.min(1, MOMENTUM_MAX_SPEED / speed);
    let vx = initialVx * scaleCap;
    let vy = initialVy * scaleCap;
    let lastTime = performance.now();

    const step = (now: number) => {
      const dt = Math.min(40, Math.max(4, now - lastTime));
      lastTime = now;

      const maxLeft = Math.max(0, viewportEl.scrollWidth - viewportEl.clientWidth);
      const maxTop = Math.max(0, viewportEl.scrollHeight - viewportEl.clientHeight);
      const nextLeft = clamp(viewportEl.scrollLeft + vx * dt, 0, maxLeft);
      const nextTop = clamp(viewportEl.scrollTop + vy * dt, 0, maxTop);
      viewportEl.scrollLeft = nextLeft;
      viewportEl.scrollTop = nextTop;

      if ((nextLeft <= 0 && vx < 0) || (nextLeft >= maxLeft && vx > 0)) vx = 0;
      if ((nextTop <= 0 && vy < 0) || (nextTop >= maxTop && vy > 0)) vy = 0;

      vx = stepMomentumVelocity(vx, dt);
      vy = stepMomentumVelocity(vy, dt);

      if (Math.hypot(vx, vy) >= MOMENTUM_STOP_SPEED) {
        momentumRafId = window.requestAnimationFrame(step);
      } else {
        momentumRafId = null;
      }
    };
    momentumRafId = window.requestAnimationFrame(step);
  }

  let mouseDrag: {
    startX: number;
    startY: number;
    startLeft: number;
    startTop: number;
    lastX: number;
    lastY: number;
    lastTime: number;
    vx: number;
    vy: number;
    active: boolean;
  } | null = null;

  viewportEl.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || (e.button !== 0 && e.button !== 1)) return;
    cancelMomentum();
    cancelZoomAnim();
    const hasOverflow =
      viewportEl.scrollWidth > viewportEl.clientWidth + 1 ||
      viewportEl.scrollHeight > viewportEl.clientHeight + 1;
    if (!hasOverflow) return;
    if (e.button === 1) e.preventDefault();
    const now = performance.now();
    mouseDrag = {
      startX: e.clientX,
      startY: e.clientY,
      startLeft: viewportEl.scrollLeft,
      startTop: viewportEl.scrollTop,
      lastX: e.clientX,
      lastY: e.clientY,
      lastTime: now,
      vx: 0,
      vy: 0,
      active: false,
    };
  });

  window.addEventListener('pointermove', (e) => {
    if (!mouseDrag || e.pointerType !== 'mouse') return;
    const dx = e.clientX - mouseDrag.startX;
    const dy = e.clientY - mouseDrag.startY;
    const now = performance.now();
    if (!mouseDrag.active) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      mouseDrag.active = true;
      mouseDrag.lastX = e.clientX;
      mouseDrag.lastY = e.clientY;
      mouseDrag.lastTime = now;
      viewportEl.classList.add('is-panning');
      window.getSelection?.()?.removeAllRanges?.();
    } else {
      const dt = clamp(now - mouseDrag.lastTime, 4, 80);
      const instVx = -(e.clientX - mouseDrag.lastX) / dt;
      const instVy = -(e.clientY - mouseDrag.lastY) / dt;
      mouseDrag.vx = mouseDrag.vx * 0.45 + instVx * 0.55;
      mouseDrag.vy = mouseDrag.vy * 0.45 + instVy * 0.55;
      mouseDrag.lastX = e.clientX;
      mouseDrag.lastY = e.clientY;
      mouseDrag.lastTime = now;
    }
    const maxLeft = Math.max(0, viewportEl.scrollWidth - viewportEl.clientWidth);
    const maxTop = Math.max(0, viewportEl.scrollHeight - viewportEl.clientHeight);
    viewportEl.scrollLeft = clamp(mouseDrag.startLeft - dx, 0, maxLeft);
    viewportEl.scrollTop = clamp(mouseDrag.startTop - dy, 0, maxTop);
  });

  const endMouseDrag = (e?: PointerEvent) => {
    if (!mouseDrag) return;
    if (e && e.pointerType && e.pointerType !== 'mouse') return;
    const { active, lastTime, vx, vy } = mouseDrag;
    mouseDrag = null;
    viewportEl.classList.remove('is-panning');
    if (active) {
      suppressClickUntil = Date.now() + 180;
      if (performance.now() - lastTime <= MOMENTUM_MAX_PAUSE_MS) {
        startMomentum(vx, vy);
      }
    }
  };
  window.addEventListener('pointerup', endMouseDrag);
  window.addEventListener('pointercancel', endMouseDrag);
  window.addEventListener('blur', () => endMouseDrag());

  const scrollToTile = (
    tileEl: HTMLElement,
    behavior: ScrollBehavior = 'smooth',
    onlyIfNearEdge = false
  ): void => {
    cancelMomentum();
    if (zoomRafId !== null) {
      cancelZoomAnim();
      displayScale = targetScale;
      const m = getMetrics();
      applyScaleToDom(displayScale, m.baseW, m.baseH, m.minScale);
    }
    const nextLeft = computeFollowScroll(
      viewportEl.scrollLeft,
      tileEl.offsetLeft,
      tileEl.offsetWidth,
      displayScale,
      viewportEl.clientWidth,
      viewportEl.scrollWidth,
      onlyIfNearEdge
    );
    const nextTop = computeFollowScroll(
      viewportEl.scrollTop,
      tileEl.offsetTop,
      tileEl.offsetHeight,
      displayScale,
      viewportEl.clientHeight,
      viewportEl.scrollHeight,
      onlyIfNearEdge
    );
    if (Math.abs(nextLeft - viewportEl.scrollLeft) <= 1 && Math.abs(nextTop - viewportEl.scrollTop) <= 1) {
      return;
    }
    viewportEl.scrollTo({ left: nextLeft, top: nextTop, behavior });
  };

  return {
    toolbarEl,
    overlayEl,
    viewportEl,
    sizerEl,
    canvasEl,
    getScale: () => displayScale,
    syncLayout,
    scrollToTile,
    setFit,
    resetZoom,
  };
}
