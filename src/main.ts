import type { GameAction } from './engine/actions';
import { applyAction, createInitialGameState } from './engine/state';
import type { GameState } from './engine/types';
import { HEX_COLOR_RE, HOST_TOKEN } from './net/protocol';
import { classifyRemoteStateTransition, createMultiplayerSession } from './net/session';
import { createAppModals } from './ui/appModals';
import type { AppModals } from './ui/appModals';
import { isDebugUnlocked } from './ui/debugDrawer';
import { createGameRenderer } from './ui/gameRenderer';
import type { GameRenderer } from './ui/gameRenderer';
import { applyHostSeatEdit, applyUnifiedProfileChange } from './ui/hostProfileSync';
import { bindKeyboardControls } from './ui/keyboard';
import { createMovementDriver } from './ui/movementDriver';
import {
  clearAutoSavedMatch,
  extractSetupFromState,
  loadAutoSavedMatch,
  loadStoredSetup,
  sanitizeMatchSetup,
  saveAutoSavedMatch,
  saveManualMatchSlot,
  saveStoredSetup,
} from './ui/persistence';
import type { MatchSetupData } from './ui/persistence';
import type { UserProfile } from './ui/playerProfile';
import { createSoundFx } from './ui/soundFx';
import { applyThemePreferences, loadThemePreferences } from './ui/themeConfig';
import { shouldWarnBeforeUnload } from './ui/turnCue';

applyThemePreferences(loadThemePreferences());

const root = document.getElementById('app');
if (!root) throw new Error('Missing #app root element');

let autoStepEnabled = false;
let suppressSyncRender = false;
const INITIAL_SHOW_ROUTES = true;

const autoSaved = loadAutoSavedMatch();
let currentSetup: MatchSetupData = autoSaved ? extractSetupFromState(autoSaved) : loadStoredSetup();
let state: GameState =
  autoSaved ??
  createInitialGameState(
    currentSetup.players,
    currentSetup.config,
    Date.now() & 0xffffff,
    currentSetup.stageId
  );

const soundFx = createSoundFx();
const MOVING_AUTOSAVE_DEBOUNCE_MS = 400;
let autoSaveTimer: number | null = null;
let pendingAutoSaveState: GameState | null = null;
let renderer!: GameRenderer;
let modals!: AppModals;

function cancelPendingAutoSave(): void {
  if (autoSaveTimer !== null) {
    window.clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
  }
  pendingAutoSaveState = null;
}

function flushAutoSave(nextState?: GameState): void {
  const target = nextState ?? pendingAutoSaveState;
  cancelPendingAutoSave();
  if (target) saveAutoSavedMatch(target);
}

function scheduleAutoSave(nextState: GameState): void {
  if (moveDriver.isMovingPhase(nextState.phase)) {
    pendingAutoSaveState = nextState;
    if (autoSaveTimer !== null) window.clearTimeout(autoSaveTimer);
    autoSaveTimer = window.setTimeout(() => flushAutoSave(), MOVING_AUTOSAVE_DEBOUNCE_MS);
    return;
  }
  flushAutoSave(nextState);
}

function applyHostAction(action: GameAction): GameState {
  const next = applyAction(state, action);
  if (next === state) return state;
  state = next;
  scheduleAutoSave(state);
  renderer.render();
  return state;
}

function broadcastSuppressed(nextState: GameState, preservePencilSpin = false): void {
  suppressSyncRender = true;
  try {
    netSession.broadcastHostState(nextState, preservePencilSpin);
  } finally {
    suppressSyncRender = false;
  }
}

const netSession = createMultiplayerSession({
  getState: () => state,
  onApplyHostAction: applyHostAction,
  onReceiveRemoteState: (remoteState, _seq, meta) => {
    const prev = state;
    const transition = classifyRemoteStateTransition(prev, remoteState, meta);
    if (transition.closeVictoryModal) {
      modals.victoryModal.close();
    }
    if (transition.resetVisuals) {
      moveDriver.cancel();
      moveDriver.clearAwaitingAck();
      renderer.resetVisualState();
    } else {
      moveDriver.onRemoteStateAccepted(prev, remoteState);
    }
    state = remoteState;
    modals.lobbyModal.refresh();
    renderer.render();
  },
  onActionAck: () => {
    moveDriver.clearAckTimer();
    moveDriver.clearAwaitingAck();
  },
  onSyncHostState: (synced) => {
    state = synced;
    scheduleAutoSave(state);
    if (!suppressSyncRender) renderer.render();
  },
  onSessionChange: () => renderer.renderSessionUi(),
  onTurnPing: (ping) => renderer.showTurnPing(ping.fromName, ping.targetPlayerName, ping.targetPlayerId),
  onError: (msg) => {
    moveDriver.clearAckTimer();
    moveDriver.clearAwaitingAck();
    if (netSession.getRole() === 'offline' && !modals.lobbyModal.isOpen() && !modals.homeModal.isOpen()) {
      modals.closeAllModals();
      modals.lobbyModal.open();
    }
    modals.lobbyModal.showStatus(msg, true);
    console.warn('[TopShop Net]', msg);
  },
});

if (import.meta.env.DEV) {
  (window as unknown as Record<string, unknown>).__topShopNet = netSession;
}

const moveDriver = createMovementDriver({
  netSession,
  getState: () => state,
  isAutoStepEnabled: () => autoStepEnabled,
  onApplyHostAction: applyHostAction,
  onAwaitingAckChange: (awaiting, timedOut) => {
    if (timedOut) {
      netSession.getNetLog().record({
        level: 'warn',
        role: netSession.getRole(),
        cat: 'action',
        event: 'guest_ack_timeout',
        seq: netSession.getSeq(),
        detail: 'No host reply within 2500ms; unlocked controls.',
        meta: { phase: state.phase, turn: state.turnNumber },
      });
    }
    renderer?.setAwaitingAck(awaiting, timedOut);
  },
});

function commitMatchState(nextState: GameState, nextSetup: MatchSetupData): void {
  moveDriver.cancel();
  moveDriver.clearAwaitingAck();
  modals.victoryModal.close();
  renderer.resetVisualState();
  state = nextState;
  currentSetup = nextSetup;
  saveStoredSetup(nextSetup);
  flushAutoSave(state);
  broadcastSuppressed(state);
  renderer.render();
}

function startMatchFromSetup(setup: MatchSetupData): void {
  const clean = sanitizeMatchSetup(setup) ?? currentSetup;
  const seed = Date.now() & 0xffffff;
  const roster = netSession.getRole() === 'host' ? netSession.getRoster() : null;
  const initialPlayers = roster
    ? clean.players.map((p, idx) => {
        const ownerId = roster.seatOwners[idx];
        const peer = ownerId && ownerId !== HOST_TOKEN ? roster.peers.find((r) => r.id === ownerId) : undefined;
        if (!peer) return p;
        return {
          ...p,
          name: peer.name.trim() || p.name,
          color: HEX_COLOR_RE.test(peer.color) ? peer.color : p.color,
          avatar: peer.avatar ?? p.avatar,
          signatureStore: peer.signatureStore ?? p.signatureStore,
        };
      })
    : clean.players;
  commitMatchState(createInitialGameState(initialPlayers, clean.config, seed, clean.stageId), clean);
}

function loadSavedState(saved: GameState): void {
  commitMatchState(saved, extractSetupFromState(saved));
}

function saveCurrentMatch() {
  const env = saveManualMatchSlot(state);
  modals.setupModal.refreshSaveStatus();
  modals.syncTopbar(true);
  return env;
}

function applyUnifiedProfile(next: UserProfile): void {
  const res = applyUnifiedProfileChange(state, currentSetup, netSession.getRole(), next);
  currentSetup = res.nextSetup;
  if (res.stateChanged) {
    state = res.nextState;
    if (netSession.getRole() === 'host') broadcastSuppressed(state, true);
    renderer.render();
  }
}

function updateHostSeat(seatIdx: number, next: UserProfile): void {
  const roster = netSession.getRoster();
  if (netSession.getRole() !== 'host' || (roster?.seatOwners[seatIdx] ?? HOST_TOKEN) !== HOST_TOKEN) return;
  const res = applyHostSeatEdit(state, currentSetup, seatIdx, next);
  state = res.nextState;
  currentSetup = res.nextSetup;
  broadcastSuppressed(state, true);
  renderer.render();
  modals.lobbyModal.refresh();
}

function dispatch(action: GameAction): boolean {
  if (!netSession.isLocalTurn(state) || netSession.isReconnecting()) return false;
  if (renderer.isLandingLocked() && action.type !== 'UNDO_STEP' && action.type !== 'CANCEL_MOVE') return false;
  if (netSession.getRole() === 'guest') {
    if (moveDriver.isAwaitingAck()) return false;
    moveDriver.cancel();
    renderer.clearHoverState();
    moveDriver.markAwaitingAck();
    const sent = netSession.sendOrApplyAction(action);
    if (!sent) {
      moveDriver.clearAckTimer();
      moveDriver.clearAwaitingAck();
    }
    return sent;
  }
  moveDriver.cancel();
  moveDriver.clearAwaitingAck();
  renderer.clearHoverState();
  return netSession.sendOrApplyAction(action);
}

function applyDebugState(nextState: GameState): void {
  if (netSession.getRole() === 'guest' || nextState === state) return;
  moveDriver.cancel();
  moveDriver.clearAwaitingAck();
  renderer.clearHoverState();
  state = nextState;
  flushAutoSave(state);
  if (netSession.getRole() === 'host') broadcastSuppressed(state);
  renderer.render();
  modals.debugDrawer.refresh();
  modals.syncTopbar();
}

renderer = createGameRenderer({
  getState: () => state,
  netSession,
  moveDriver,
  soundFx,
  dispatch,
  onOpenSetup: () => modals.openSetup(),
  onOpenVictory: () => modals.victoryModal.open(),
  onMatchEnded: () => modals.victoryModal.open(),
  onInspectShop: (shopId) => modals.storeInspectorModal.open(shopId),
  syncTopbar: () => modals.syncTopbar(),
  onRefreshModals: () => modals.refreshAll(),
  initialShowRoutes: INITIAL_SHOW_ROUTES,
});

modals = createAppModals({
  netSession,
  soundFx,
  getState: () => state,
  getSetup: () => currentSetup,
  initialShowRoutes: INITIAL_SHOW_ROUTES,
  initialAutoStep: autoStepEnabled,
  zoomControlsEl: renderer.zoomControlsEl,
  onToggleRoutes: (show) => renderer.setShowRoutes(show),
  onToggleAutoStep: (enabled) => {
    autoStepEnabled = enabled;
    moveDriver.scheduleTick();
  },
  onStartMatch: startMatchFromSetup,
  onRematch: () => startMatchFromSetup(currentSetup),
  onSaveMatch: saveCurrentMatch,
  onLoadMatch: loadSavedState,
  onDiscardResume: () => {
    cancelPendingAutoSave();
    clearAutoSavedMatch();
    const seed = Date.now() & 0xffffff;
    commitMatchState(
      createInitialGameState(currentSetup.players, currentSetup.config, seed, currentSetup.stageId),
      currentSetup
    );
  },
  onUpdateProfile: applyUnifiedProfile,
  onUpdateHostSeat: updateHostSeat,
  onApplyDebugState: applyDebugState,
  onDispatchAction: dispatch,
  onThemeChange: () => {
    renderer.render();
    modals.refreshAll();
  },
});

renderer.shell.append(
  modals.topbar.el,
  renderer.hudEl,
  renderer.boardStageEl,
  renderer.bottomGrid,
  modals.homeModal.el,
  modals.setupModal.el,
  modals.lobbyModal.el,
  modals.avatarModal.el,
  modals.signatureStoreModal.el,
  modals.profilesModal.el,
  modals.howToPlayModal.el,
  modals.storeInspectorModal.el,
  modals.victoryModal.el,
  modals.themeModal.el,
  modals.debugDrawer.el
);
root.appendChild(renderer.shell);

bindKeyboardControls({
  getState: () => state,
  getActionBox: () => renderer.actionBox,
  dispatch,
  isMovingPhase: moveDriver.isMovingPhase,
  isModalOpen: () => modals.isAnyModalOpen(),
  onCloseModal: () => modals.closeTopModal(),
  getHoldWaitMs: moveDriver.getHoldWaitMs,
  isAwaitingAck: moveDriver.isAwaitingAck,
});

window.addEventListener('keydown', (e) => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
  const tag = (e.target as HTMLElement | null)?.tagName;
  const inInput = tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';
  if (e.key === 'F9' || (e.key === '`' && !inInput)) {
    if (!isDebugUnlocked() || netSession.getRole() === 'guest') return;
    e.preventDefault();
    modals.debugDrawer.toggle();
    modals.syncTopbar();
  }
});

window.addEventListener('pagehide', () => flushAutoSave());

window.addEventListener('beforeunload', (e) => {
  flushAutoSave();
  if (shouldWarnBeforeUnload(state, netSession.getRole(), netSession.getRoster())) {
    e.preventDefault();
    e.returnValue = '';
  }
});

renderer.render();
const roomParam = new URLSearchParams(window.location.search).get('room')?.trim();
if (roomParam) modals.openLobby(roomParam, true);
else modals.homeModal.open();
