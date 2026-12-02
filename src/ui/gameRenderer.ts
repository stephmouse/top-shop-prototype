import type { GameAction } from '../engine/actions';
import { getActivePlayer } from '../engine/helpers';
import { computeMovePreview } from '../engine/movePreview';
import type { GameState, PencilFace } from '../engine/types';
import type { MultiplayerSession } from '../net/session';
import { resolvePlayerSignatures } from '../net/signatureSync';
import { renderActionPanel } from './actionPanel';
import { getBoardTileElement, renderBoard, renderPlayersHud, renderTokensOverlay } from './boardView';
import { createBoardZoomController } from './boardZoom';
import { buildBoardShopPick, resetBoardPickState } from './boardPickState';
import { syncBoardHoverHighlight } from './choiceUi';
import { closeActiveColorPickerPopover } from './colorPickerButton';
import { createFxOverlay } from './fxOverlay';
import type { TokenMoveHint } from './hudView';
import { renderMatchLog } from './matchLogView';
import type { MovementDriver } from './movementDriver';
import { cancelPencilAnimation, isPencilAnimationActive, updateRemotePencil } from './pencilView';
import { resetPlayersHudCache, stageCashbackHud } from './playerCardView';
import { renderRouteOverlay } from './routeOverlay';
import type { SoundFxController } from './soundFx';
import { diffGameStates, isCosmeticProfileOnlyChange } from './stateDiff';
import type { VisualEvent } from './stateDiff';
import { getDisplayPlayerColor } from './themeConfig';
import { createTurnCueTracker } from './turnCue';
import { resolveWinReason } from './victoryModal';

const LANDING_LOCK_MS = 380;
const ELEVATOR_CAMERA_SETTLE_MS = 750;

export interface GameRendererOptions {
  getState: () => GameState;
  netSession: MultiplayerSession;
  moveDriver: MovementDriver;
  soundFx: SoundFxController;
  dispatch: (action: GameAction) => boolean | void;
  onOpenSetup: () => void;
  onOpenVictory?: () => void;
  onMatchEnded?: () => void;
  onInspectShop?: (shopId: string) => void;
  syncTopbar: () => void;
  onRefreshModals: () => void;
  initialShowRoutes?: boolean;
}

export interface GameRenderer {
  shell: HTMLElement;
  hudEl: HTMLElement;
  boardStageEl: HTMLElement;
  zoomControlsEl: HTMLElement;
  bottomGrid: HTMLElement;
  actionBox: HTMLElement;
  isLandingLocked: () => boolean;
  clearHoverState: () => void;
  resetVisualState: () => void;
  setShowRoutes: (show: boolean) => void;
  setAwaitingAck: (awaiting: boolean, timedOut?: boolean) => void;
  showTurnPing: (fromName: string, targetPlayerName: string, targetPlayerId: string) => void;
  renderSessionUi: () => void;
  render: () => void;
}

function mk<K extends keyof HTMLElementTagNameMap>(tag: K, className: string): HTMLElementTagNameMap[K] {
  return Object.assign(document.createElement(tag), { className });
}

/** Owns the board, HUD, FX overlays, route SVG, action panel, and match log rendering pipeline. */
export function createGameRenderer(options: GameRendererOptions): GameRenderer {
  const { netSession, moveDriver, soundFx } = options;

  let showRoutes = options.initialShowRoutes ?? true;
  let hoveredEndTileId: string | null = null;
  let hoveredPickShopId: string | null = null;
  let lastRenderedCanAct: boolean | null = null;
  let lastRenderedRemoteSpin = false;
  let lastRenderedReconnecting = false;
  let lastRenderedRemoteStop: PencilFace | null = null;
  let prevRenderedState: GameState | null = null;
  let landingLockUntil = 0;
  let landingLockTimer: number | null = null;

  const shell = mk('div', 'app-shell');
  const HUD_COMPACT_STORAGE_KEY = 'top_shop_hud_compact_v1';
  const readInitialCompactHud = (): boolean => {
    try {
      const saved = window.localStorage.getItem(HUD_COMPACT_STORAGE_KEY);
      if (saved === '1') return true;
      if (saved === '0') return false;
    } catch {
      // Ignore storage failures in private browsing or restricted contexts.
    }
    return window.innerWidth < 768;
  };
  let compactHud = readInitialCompactHud();

  const hudEl = mk('section', 'hud-strip');
  const hudCardsEl = mk('div', 'hud-row');
  const hudToggleBtn = document.createElement('button');
  hudToggleBtn.type = 'button';
  hudToggleBtn.className = 'hud-compact-toggle';
  const hudToggleIconEl = mk('span', 'hud-compact-toggle-icon');
  const hudToggleLabelEl = mk('span', 'hud-compact-toggle-label');
  hudToggleBtn.append(hudToggleIconEl, hudToggleLabelEl);
  hudEl.append(hudCardsEl, hudToggleBtn);

  const syncHudCompactUi = (): void => {
    hudEl.classList.toggle('is-compact', compactHud);
    hudToggleIconEl.textContent = compactHud ? '▾' : '▴';
    hudToggleLabelEl.textContent = compactHud ? 'Full' : 'Compact';
    const label = compactHud ? 'Expand player strip to full cards' : 'Compact player strip into one row';
    hudToggleBtn.title = label;
    hudToggleBtn.setAttribute('aria-label', label);
    hudToggleBtn.setAttribute('aria-expanded', compactHud ? 'false' : 'true');
  };

  const scrollCompactHudToActive = (behavior: ScrollBehavior = 'smooth'): void => {
    if (!compactHud) return;
    const activeCard = hudCardsEl.querySelector('.player-card.is-active') as HTMLElement | null;
    if (!activeCard) return;
    const maxScroll = Math.max(0, hudCardsEl.scrollWidth - hudCardsEl.clientWidth);
    const targetLeft = Math.max(
      0,
      Math.min(maxScroll, activeCard.offsetLeft - (hudCardsEl.clientWidth - activeCard.offsetWidth) / 2),
    );
    hudCardsEl.scrollTo({ left: targetLeft, behavior });
  };

  syncHudCompactUi();

  const boardStageEl = mk('section', 'board-stage');
  const boardEl = mk('div', 'board-grid');
  const tokensLayerEl = mk('div', 'tokens-layer');
  const routeSvgEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  routeSvgEl.setAttribute('class', 'route-layer');

  const turnCue = createTurnCueTracker(soundFx);
  const fxOverlay = createFxOverlay(boardEl, tokensLayerEl, soundFx);
  let deferredFocusTimer: number | null = null;
  const clearDeferredFocus = (): void => {
    if (deferredFocusTimer !== null) {
      window.clearTimeout(deferredFocusTimer);
      deferredFocusTimer = null;
    }
  };
  const focusTileId = (tileId: string, behavior: ScrollBehavior = 'smooth', onlyIfNearEdge = false): void => {
    const tileEl = getBoardTileElement(boardEl, tileId);
    if (tileEl) boardZoom.scrollToTile(tileEl, behavior, onlyIfNearEdge);
  };
  const focusActiveTile = (behavior: ScrollBehavior = 'smooth', onlyIfNearEdge = false): void => {
    focusTileId(getActivePlayer(options.getState()).tileId, behavior, onlyIfNearEdge);
  };
  const boardZoom = createBoardZoomController({
    boardEl,
    onFocusActivePlayer: () => focusActiveTile('smooth', false),
  });
  hudToggleBtn.addEventListener('click', () => {
    compactHud = !compactHud;
    try {
      window.localStorage.setItem(HUD_COMPACT_STORAGE_KEY, compactHud ? '1' : '0');
    } catch {
      // Ignore storage failures.
    }
    syncHudCompactUi();
    scrollCompactHudToActive('smooth');
    boardZoom.syncLayout();
  });
  boardZoom.canvasEl.append(boardEl, routeSvgEl, tokensLayerEl, fxOverlay.el);
  boardStageEl.append(boardZoom.viewportEl, boardZoom.overlayEl, fxOverlay.bannersEl);

  const bottomGrid = mk('section', 'bottom-grid');
  let mobileBottomTab: 'actions' | 'log' = 'actions';
  const mobileTabsEl = document.createElement('div');
  mobileTabsEl.className = 'mobile-bottom-tabs';
  mobileTabsEl.setAttribute('role', 'tablist');
  const actionsTabBtn = document.createElement('button');
  actionsTabBtn.type = 'button';
  actionsTabBtn.className = 'mobile-bottom-tab';
  actionsTabBtn.textContent = 'Turn Actions';
  actionsTabBtn.setAttribute('role', 'tab');
  const logTabBtn = document.createElement('button');
  logTabBtn.type = 'button';
  logTabBtn.className = 'mobile-bottom-tab';
  logTabBtn.textContent = 'Calendar & Log';
  logTabBtn.setAttribute('role', 'tab');
  const setMobileBottomTab = (tab: 'actions' | 'log'): void => {
    mobileBottomTab = tab;
    bottomGrid.dataset.mobileTab = tab;
    actionsTabBtn.classList.toggle('is-active', tab === 'actions');
    actionsTabBtn.setAttribute('aria-selected', String(tab === 'actions'));
    logTabBtn.classList.toggle('is-active', tab === 'log');
    logTabBtn.setAttribute('aria-selected', String(tab === 'log'));
  };
  actionsTabBtn.addEventListener('click', () => setMobileBottomTab('actions'));
  logTabBtn.addEventListener('click', () => setMobileBottomTab('log'));
  mobileTabsEl.append(actionsTabBtn, logTabBtn);
  setMobileBottomTab('actions');

  const actionBox = mk('div', 'panel-box action-panel-box');
  const actionAckBannerEl = mk('div', 'net-ack-banner');
  actionAckBannerEl.hidden = true;
  actionAckBannerEl.setAttribute('role', 'status');
  actionAckBannerEl.setAttribute('aria-live', 'polite');
  const actionContentEl = mk('div', 'action-panel-content');
  actionBox.append(actionAckBannerEl, actionContentEl);
  const logBox = mk('div', 'panel-box calendar-log-panel');
  bottomGrid.append(mobileTabsEl, actionBox, logBox);

  let ackShowTimer: number | null = null;
  let ackTimeoutBannerTimer: number | null = null;

  function clearAckBannerTimers(): void {
    if (ackShowTimer !== null) {
      window.clearTimeout(ackShowTimer);
      ackShowTimer = null;
    }
    if (ackTimeoutBannerTimer !== null) {
      window.clearTimeout(ackTimeoutBannerTimer);
      ackTimeoutBannerTimer = null;
    }
  }

  function hideAckBanner(): void {
    clearAckBannerTimers();
    actionAckBannerEl.hidden = true;
    actionAckBannerEl.className = 'net-ack-banner';
    actionAckBannerEl.textContent = '';
  }

  function setAwaitingAck(awaiting: boolean, timedOut = false): void {
    actionBox.classList.toggle('is-awaiting-ack', awaiting);
    boardStageEl.classList.toggle('is-awaiting-ack', awaiting);
    actionBox.setAttribute('aria-busy', awaiting ? 'true' : 'false');
    clearAckBannerTimers();

    if (awaiting) {
      actionAckBannerEl.hidden = true;
      actionAckBannerEl.className = 'net-ack-banner';
      actionAckBannerEl.textContent = '';
      ackShowTimer = window.setTimeout(() => {
        ackShowTimer = null;
        actionAckBannerEl.className = 'net-ack-banner';
        actionAckBannerEl.textContent = '⏳ Waiting for host…';
        actionAckBannerEl.hidden = false;
      }, 350);
      return;
    }

    if (timedOut) {
      actionAckBannerEl.className = 'net-ack-banner is-timeout';
      actionAckBannerEl.textContent = "⚠ Host didn't respond in time — please try again.";
      actionAckBannerEl.hidden = false;
      ackTimeoutBannerTimer = window.setTimeout(() => {
        ackTimeoutBannerTimer = null;
        actionAckBannerEl.hidden = true;
        actionAckBannerEl.className = 'net-ack-banner';
        actionAckBannerEl.textContent = '';
      }, 3500);
      return;
    }

    hideAckBanner();
  }

  function clearLandingLock(): void {
    if (landingLockTimer !== null) {
      window.clearTimeout(landingLockTimer);
      landingLockTimer = null;
    }
    landingLockUntil = 0;
    actionBox.classList.remove('is-landing-guard');
    boardStageEl.classList.remove('is-landing-guard');
  }

  function armLandingLock(): void {
    clearLandingLock();
    landingLockUntil = Date.now() + LANDING_LOCK_MS;
    actionBox.classList.add('is-landing-guard');
    boardStageEl.classList.add('is-landing-guard');
    landingLockTimer = window.setTimeout(() => {
      landingLockTimer = null;
      landingLockUntil = 0;
      actionBox.classList.remove('is-landing-guard');
      boardStageEl.classList.remove('is-landing-guard');
    }, LANDING_LOCK_MS);
  }

  function drawRoutes(preview = computeMovePreview(options.getState())): void {
    renderRouteOverlay(routeSvgEl, boardEl, options.getState(), preview, showRoutes, hoveredEndTileId);
  }

  function syncHeaderAndHud(): void {
    const state = options.getState();
    options.syncTopbar();
    hudCardsEl.classList.toggle('is-large-match', state.players.length >= 7);
    renderPlayersHud(hudCardsEl, state, {
      role: netSession.getRole(),
      roster: netSession.getRoster(),
      myPeerId: netSession.getMyPeerId(),
      customAvatars: netSession.getCustomAvatars(),
    });
  }

  function refreshPickUi(): void {
    const state = options.getState();
    const canAct = netSession.isLocalTurn(state);
    paintBoard(computeMovePreview(state), canAct);
    renderActionBox(canAct);
  }

  function currentSignatures() {
    return resolvePlayerSignatures(
      options.getState(),
      netSession.getRoster(),
      netSession.getSyncedSignatures()
    );
  }

  function syncActionBoxTurnAccent(canAct: boolean, state = options.getState()): void {
    const isLocalTurnNow = canAct && state.phase !== 'GAME_OVER';
    if (isLocalTurnNow) {
      const turnColor = getDisplayPlayerColor(state.activePlayerIndex, getActivePlayer(state).color);
      actionBox.classList.add('is-your-turn-box');
      actionBox.style.setProperty('--active-turn-color', turnColor);
    } else {
      actionBox.classList.remove('is-your-turn-box');
      actionBox.style.removeProperty('--active-turn-color');
    }
  }

  function renderActionBox(
    canAct: boolean,
    remoteSpin = netSession.isRemotePencilSpinning(),
    remoteStop = netSession.getRemotePencilStopFace()
  ): void {
    const state = options.getState();
    const reconnecting = netSession.isReconnecting();
    syncActionBoxTurnAccent(canAct, state);
    lastRenderedCanAct = canAct;
    lastRenderedRemoteSpin = remoteSpin;
    lastRenderedRemoteStop = remoteStop;
    lastRenderedReconnecting = reconnecting;
    renderActionPanel(actionContentEl, state, options.dispatch, {
      onOpenSetup: netSession.getRole() === 'guest' ? undefined : options.onOpenSetup,
      onOpenVictory: options.onOpenVictory,
      readOnly: !canAct,
      reconnecting,
      syncedSignatures: currentSignatures(),
      remotePencilSpinning: remoteSpin,
      remotePencilStopFace: remoteStop,
      onPencilSpinChange: (spinning, stopFace) => netSession.notifyPencilSpin(spinning, stopFace),
      onPencilTick: (isSlow, speedNorm) => soundFx.playPencilTick(isSlow, speedNorm),
      onPencilLanded: (face) => soundFx.playPencilStop(face === 'E'),
      onUiChange: refreshPickUi,
      onHoverShop: (shopId) => {
        if (hoveredPickShopId !== shopId) {
          hoveredPickShopId = shopId;
          paintBoard();
        }
      },
      onPreviewWalkSound: (choice) => soundFx.playWalkSoundPreview(choice),
      onPingTurn: netSession.getRole() !== 'offline' ? () => netSession.sendTurnPing() : undefined,
    });
  }

  function paintBoard(
    preview = computeMovePreview(options.getState()),
    canAct = netSession.isLocalTurn(options.getState())
  ): void {
    const state = options.getState();
    renderBoard(boardEl, state, {
      preview,
      syncedSignatures: currentSignatures(),
      shopPick: canAct ? buildBoardShopPick(state, options.dispatch, refreshPickUi, hoveredPickShopId) : null,
      onInspectShop: options.onInspectShop,
      onSelectNextStep: (opt) => {
        if (moveDriver.isAwaitingAck()) return;
        options.dispatch(
          state.phase === 'CHOOSE_DIRECTION' && opt.direction
            ? { type: 'CHOOSE_DIRECTION', direction: opt.direction }
            : { type: 'ADVANCE_STEP' }
        );
      },
      onSelectEndTarget: (target) => {
        if (moveDriver.isAwaitingAck() || Date.now() < landingLockUntil) return;
        if (netSession.isLocalTurn(options.getState())) {
          hoveredEndTileId = null;
          moveDriver.startGuidedWalk(target.queuedChoices);
        }
      },
      onHoverEndTarget: (tileId) => {
        hoveredEndTileId = tileId;
        drawRoutes(preview);
      },
      onHoverShop: (shopId) => syncBoardHoverHighlight(actionBox, shopId),
    });
  }

  function syncBoardOverlays(): void {
    boardZoom.syncLayout();
    drawRoutes();
    renderTokensOverlay(tokensLayerEl, boardEl, options.getState(), netSession.getRoster(), netSession.getCustomAvatars());
  }

  window.addEventListener('resize', syncBoardOverlays);
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(syncBoardOverlays);
    ro.observe(boardEl);
    ro.observe(boardStageEl);
  }

  return {
    shell,
    hudEl,
    boardStageEl,
    zoomControlsEl: boardZoom.toolbarEl,
    bottomGrid,
    actionBox,
    isLandingLocked: () => Date.now() < landingLockUntil,
    clearHoverState: () => {
      hoveredEndTileId = null;
      hoveredPickShopId = null;
      syncBoardHoverHighlight(actionBox, null);
    },
    resetVisualState: () => {
      clearLandingLock();
      hideAckBanner();
      actionBox.classList.remove('is-awaiting-ack');
      boardStageEl.classList.remove('is-awaiting-ack');
      actionBox.setAttribute('aria-busy', 'false');
      clearDeferredFocus();
      cancelPencilAnimation();
      closeActiveColorPickerPopover(true);
      resetBoardPickState();
      hoveredEndTileId = null;
      hoveredPickShopId = null;
      syncBoardHoverHighlight(actionBox, null);
      turnCue.reset();
      resetPlayersHudCache(hudCardsEl);
      tokensLayerEl.innerHTML = '';
      fxOverlay.clear();
      prevRenderedState = null;
    },
    setShowRoutes: (show) => {
      showRoutes = show;
      drawRoutes();
    },
    setAwaitingAck,
    showTurnPing: (fromName, targetPlayerName, targetPlayerId) => {
      soundFx.playTurnPing();
      fxOverlay.showTurnPing(fromName, targetPlayerName, targetPlayerId);
    },
    renderSessionUi: () => {
      const state = options.getState();
      options.onRefreshModals();
      syncHeaderAndHud();
      renderTokensOverlay(tokensLayerEl, boardEl, state, netSession.getRoster(), netSession.getCustomAvatars());

      const canAct = netSession.isLocalTurn(state);
      const remoteSpin = netSession.isRemotePencilSpinning();
      const remoteStop = netSession.getRemotePencilStopFace();
      if (!moveDriver.isAwaitingAck() && actionAckBannerEl.classList.contains('is-timeout')) {
        hideAckBanner();
      }
      const reconnecting = netSession.isReconnecting();
      turnCue.sync(state, canAct);

      const remotePencilChanged =
        !canAct && (remoteSpin !== lastRenderedRemoteSpin || remoteStop !== lastRenderedRemoteStop);
      if (
        canAct === lastRenderedCanAct &&
        reconnecting === lastRenderedReconnecting &&
        state.phase === 'ROLL_PENCIL' &&
        remotePencilChanged &&
        updateRemotePencil(remoteSpin, remoteStop)
      ) {
        lastRenderedRemoteSpin = remoteSpin;
        lastRenderedRemoteStop = remoteStop;
        return;
      }
      if (
        canAct !== lastRenderedCanAct ||
        reconnecting !== lastRenderedReconnecting ||
        remotePencilChanged ||
        state.phase === 'GAME_OVER'
      ) {
        paintBoard(computeMovePreview(state), canAct);
        renderActionBox(canAct, remoteSpin, remoteStop);
        moveDriver.scheduleTick();
      }
    },
    render: () => {
      const state = options.getState();
      const prev = prevRenderedState;
      if (prev && prev !== state) stageCashbackHud(hudCardsEl, prev, state);
      const preview = computeMovePreview(state);
      const canAct = netSession.isLocalTurn(state);
      const diffEvents = diffGameStates(prev, state);
      const moveHints = new Map<string, TokenMoveHint>();
      for (const ev of diffEvents) {
        if (ev.type === 'player_moved' && ev.durationMs !== undefined) {
          moveHints.set(ev.playerId, { kind: ev.kind, durationMs: ev.durationMs });
        }
      }

      syncHeaderAndHud();
      paintBoard(preview, canAct);
      boardZoom.syncLayout();
      drawRoutes(preview);
      renderTokensOverlay(tokensLayerEl, boardEl, state, netSession.getRoster(), netSession.getCustomAvatars(), moveHints);
      fxOverlay.playStateDiff(prev, state, diffEvents);
      prevRenderedState = state;

      if (
        prev &&
        moveDriver.isMovingPhase(prev.phase) &&
        !moveDriver.isMovingPhase(state.phase) &&
        state.phase !== 'ROLL_PENCIL' &&
        state.phase !== 'GAME_OVER' &&
        canAct
      ) {
        armLandingLock();
      } else if (prev && prev.phase !== state.phase) {
        clearLandingLock();
      }

      const hadDeferredFocus = deferredFocusTimer !== null;
      clearDeferredFocus();
      const elevatorMove = diffEvents.find(
        (ev): ev is Extract<VisualEvent, { type: 'player_moved' }> =>
          ev.type === 'player_moved' && ev.kind === 'elevator'
      );

      const movedOrTurnChanged =
        !prev ||
        prev.mapId !== state.mapId ||
        prev.activePlayerIndex !== state.activePlayerIndex ||
        getActivePlayer(prev).tileId !== getActivePlayer(state).tileId;

      if (elevatorMove && prev && prev.activePlayerIndex !== state.activePlayerIndex) {
        // Keep camera on the elevator landing long enough for the player to register their new (or same) floor before panning to the next turn.
        focusTileId(elevatorMove.toTileId, 'smooth', false);
        const waitMs = (elevatorMove.durationMs ?? 520) + ELEVATOR_CAMERA_SETTLE_MS;
        deferredFocusTimer = window.setTimeout(() => {
          deferredFocusTimer = null;
          focusActiveTile('smooth', true);
          if (compactHud) scrollCompactHudToActive('smooth');
        }, waitMs);
      } else if (movedOrTurnChanged || hadDeferredFocus) {
        const isInitialOrMapChange = !prev || prev.mapId !== state.mapId;
        focusActiveTile(isInitialOrMapChange ? 'auto' : 'smooth', !isInitialOrMapChange);
        if (compactHud && (!prev || prev.activePlayerIndex !== state.activePlayerIndex || hadDeferredFocus)) {
          scrollCompactHudToActive(prev ? 'smooth' : 'auto');
        }
      }

      if (!moveDriver.isAwaitingAck() && actionAckBannerEl.classList.contains('is-timeout')) {
        hideAckBanner();
      }
      const reconnecting = netSession.isReconnecting();
      const cosmeticOnly = isCosmeticProfileOnlyChange(prev, state);
      const preserveActionBox =
        cosmeticOnly &&
        canAct === lastRenderedCanAct &&
        reconnecting === lastRenderedReconnecting &&
        state.phase !== 'GAME_OVER' &&
        (state.phase !== 'ROLL_PENCIL' || isPencilAnimationActive());
      if (preserveActionBox) {
        syncActionBoxTurnAccent(canAct, state);
      } else {
        renderActionBox(canAct);
      }
      if (prev && prev.activePlayerIndex !== state.activePlayerIndex && canAct && mobileBottomTab !== 'actions') {
        setMobileBottomTab('actions');
      }
      turnCue.sync(state, canAct);
      renderMatchLog(logBox, state);
      moveDriver.scheduleTick();

      if (prev && prev.phase !== 'GAME_OVER' && state.phase === 'GAME_OVER') {
        soundFx.playVictoryFanfare(resolveWinReason(state));
        options.onMatchEnded?.();
      }
    },
  };
}
