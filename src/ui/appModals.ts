import { MAX_PLAYERS, PLAYER_COLORS } from '../config/balance';
import type { GameAction } from '../engine/actions';
import type { GameState } from '../engine/types';
import type { ConnectedPeerInfo } from '../net/protocol';
import type { MultiplayerSession } from '../net/session';
import { createAvatarModal } from './avatarModal';
import type { AvatarModalController } from './avatarModal';
import { closeActiveColorPickerPopover } from './colorPickerButton';
import { createDebugDrawer, isDebugUnlocked, setDebugUnlocked } from './debugDrawer';
import type { DebugDrawerController } from './debugDrawer';
import { createHomeModal } from './homeModal';
import type { HomeModalController } from './homeModal';
import { createHowToPlayModal } from './howToPlayModal';
import type { HowToPlayModalController } from './howToPlayModal';
import { buildExtendedLocalPlayers } from './hostProfileSync';
import { createLobbyModal } from './lobbyModal';
import type { LobbyModalController } from './lobbyModal';
import { loadManualMatchSlot } from './persistence';
import type { MatchSetupData, SavedMatchEnvelope } from './persistence';
import { loadUserProfile } from './playerProfile';
import type { UserProfile } from './playerProfile';
import { createProfilesModal } from './profilesModal';
import type { ProfilesModalController } from './profilesModal';
import { createSetupModal } from './setupModal';
import type { SetupModalController } from './setupModal';
import { createSignatureStoreModal } from './signatureStoreModal';
import type { SignatureStoreModalController } from './signatureStoreModal';
import type { SoundFxController } from './soundFx';
import { createStoreInspectorModal } from './storeInspectorModal';
import type { StoreInspectorController } from './storeInspectorModal';
import { createThemeModal } from './themeModal';
import type { ThemeModalController } from './themeModal';
import { createTopbar } from './topbar';
import type { TopbarController } from './topbar';
import { createVictoryModal } from './victoryModal';
import type { VictoryModalController } from './victoryModal';

export interface AppModalsOptions {
  netSession: MultiplayerSession;
  soundFx: SoundFxController;
  getState: () => GameState;
  getSetup: () => MatchSetupData;
  initialShowRoutes: boolean;
  initialAutoStep: boolean;
  zoomControlsEl?: HTMLElement;
  onToggleRoutes: (show: boolean) => void;
  onToggleAutoStep: (enabled: boolean) => void;
  onStartMatch: (setup: MatchSetupData) => void;
  onRematch: () => void;
  onSaveMatch: () => SavedMatchEnvelope;
  onLoadMatch: (state: GameState) => void;
  onDiscardResume: () => void;
  onUpdateProfile: (next: UserProfile) => void;
  onUpdateHostSeat: (seatIdx: number, next: UserProfile) => void;
  onApplyDebugState: (next: GameState) => void;
  onDispatchAction: (action: GameAction) => void;
  onThemeChange: () => void;
}

export interface AppModals {
  topbar: TopbarController;
  homeModal: HomeModalController;
  setupModal: SetupModalController;
  lobbyModal: LobbyModalController;
  avatarModal: AvatarModalController;
  signatureStoreModal: SignatureStoreModalController;
  profilesModal: ProfilesModalController;
  howToPlayModal: HowToPlayModalController;
  storeInspectorModal: StoreInspectorController;
  victoryModal: VictoryModalController;
  themeModal: ThemeModalController;
  debugDrawer: DebugDrawerController;
  openSetup: () => void;
  openLobby: (code?: string, inviteMode?: boolean) => void;
  syncTopbar: (hasSave?: boolean) => void;
  isAnyModalOpen: () => boolean;
  closeTopModal: () => void;
  closeAllModals: () => void;
  refreshAll: () => void;
}

/** Instantiates and cross-wires the topbar and all application modals. */
export function createAppModals(options: AppModalsOptions): AppModals {
  const { netSession, soundFx } = options;

  const getPrimaryFallback = () => {
    const first = options.getSetup().players[0];
    return {
      name: first?.name ?? 'Player 1',
      color: first?.color ?? PLAYER_COLORS[0]!,
      avatar: first?.avatar,
    };
  };

  const avatarModal = createAvatarModal({
    onPreviewWalkSound: (c) => soundFx.playWalkSoundPreview(c),
  });
  const signatureStoreModal = createSignatureStoreModal();
  const profilesModal = createProfilesModal();
  const howToPlayModal = createHowToPlayModal();
  const storeInspectorModal = createStoreInspectorModal({
    getState: options.getState,
    getOnlineContext: () => ({
      roster: netSession.getRoster(),
      syncedSignatures: netSession.getSyncedSignatures(),
    }),
  });
  const themeModal = createThemeModal({ onThemeChange: options.onThemeChange });

  const openSetup = () => {
    homeModal.close();
    lobbyModal.close();
    victoryModal.close();
    storeInspectorModal.close();
    setupModal.open(options.getSetup());
  };

  const openLobby = (code?: string, inviteMode = false) => {
    homeModal.close();
    setupModal.close();
    victoryModal.close();
    storeInspectorModal.close();
    lobbyModal.open(code, inviteMode);
  };

  const victoryModal = createVictoryModal({
    getState: options.getState,
    getOnlineContext: () => ({
      role: netSession.getRole(),
      roster: netSession.getRoster(),
      customAvatars: netSession.getCustomAvatars(),
    }),
    onRematch: options.onRematch,
    onOpenSetup: openSetup,
    onReplayFanfare: (reason) => soundFx.playVictoryFanfare(reason),
  });

  const debugDrawer = createDebugDrawer({
    getState: options.getState,
    getRole: () => netSession.getRole(),
    netSession,
    onApplyDebugState: options.onApplyDebugState,
    onDispatchAction: options.onDispatchAction,
    onVisibilityChange: () => syncTopbar(),
  });

  const setupModal = createSetupModal({
    initialSetup: options.getSetup(),
    onStartMatch: options.onStartMatch,
    onSaveMatch: options.onSaveMatch,
    onLoadMatch: options.onLoadMatch,
    onEditAvatar: (idx, cur, col, onSave) => avatarModal.open(cur, col, `Customize Player ${idx + 1} Standee`, onSave),
    onEditSignatureStore: (idx, cur, col, onSave) =>
      signatureStoreModal.open(cur, col, `P${idx + 1} Signature Store`, onSave),
    onOpenProfiles: (idx, cur, onApply) =>
      profilesModal.open({ current: cur, title: `Player ${idx + 1} Profiles`, onApply }),
    getOnlineContext: () => ({
      role: netSession.getRole(),
      roster: netSession.getRoster(),
      customAvatars: netSession.getCustomAvatars(),
    }),
    onOpenLobby: () => lobbyModal.open(),
  });

  const lobbyModal = createLobbyModal({
    netSession,
    getState: options.getState,
    getDefaultProfile: () => {
      const second = options.getSetup().players[1];
      return {
        name: second?.name ?? 'Guest',
        color: second?.color ?? PLAYER_COLORS[1]!,
        avatar: second?.avatar,
      };
    },
    onAddPlayerSlot: (peer: ConnectedPeerInfo) => {
      const setup = options.getSetup();
      if (netSession.getRole() !== 'host' || options.getState().players.length >= MAX_PLAYERS) return;
      const players = buildExtendedLocalPlayers(setup);
      options.onStartMatch({ ...setup, players });
      netSession.assignSeat(players.length - 1, peer.id);
      lobbyModal.showStatus(`Added Player ${players.length} slot for ${peer.name}.`);
    },
    onEditAvatar: (cur, col, onSave, title = 'Customize Guest Standee') => avatarModal.open(cur, col, title, onSave),
    onEditSignatureStore: (cur, col, onSave, title = 'Customize Signature Store') =>
      signatureStoreModal.open(cur, col, title, onSave),
    onOpenProfiles: (cur, onApply, title = 'Player Profiles') =>
      profilesModal.open({ current: cur, title, onApply }),
    onUpdateHostSeat: options.onUpdateHostSeat,
    onOpenMatchSetup: openSetup,
    onProfileChange: options.onUpdateProfile,
    onCancelInvite: () => homeModal.open(),
  });

  const homeModal = createHomeModal({
    getState: options.getState,
    getProfile: () => loadUserProfile(getPrimaryFallback()),
    getOnlineContext: () => ({
      role: netSession.getRole(),
      roomCode: netSession.getRoomCode(),
      peerCount: netSession.getRoster()?.peers.filter((p) => p.connected).length ?? 0,
    }),
    onUpdateProfile: options.onUpdateProfile,
    onEditAvatar: (cur, col, onSave, title = 'Customize Your Standee') => avatarModal.open(cur, col, title, onSave),
    onEditSignatureStore: (cur, col, onSave, title = 'Customize Your Signature Store') =>
      signatureStoreModal.open(cur, col, title, onSave),
    onOpenProfiles: (cur, onApply, title = 'Your Player Profiles') =>
      profilesModal.open({ current: cur, title, onApply }),
    onOpenHowToPlay: () => howToPlayModal.open(),
    onOpenAppearance: () => themeModal.open(),
    onOpenLobby: () => openLobby(),
    onPlayLocal: () => setupModal.open(options.getSetup()),
    onHostOnline: async (customCode) => {
      const code = await netSession.hostRoom(customCode);
      syncTopbar();
      lobbyModal.open();
      lobbyModal.showStatus(`Room ${code} ready! Share the code or invite link.`);
      return code;
    },
    onJoinOnline: async (roomCode, prof) => {
      options.onUpdateProfile(prof);
      await netSession.joinRoom(roomCode, prof);
      syncTopbar();
      if (options.getState().phase === 'GAME_OVER') {
        lobbyModal.open();
        lobbyModal.showStatus('Connected! Previous match finished — waiting for host to start a new match.');
      }
    },
    onDiscardResume: options.onDiscardResume,
  });

  const topbar = createTopbar({
    initialShowRoutes: options.initialShowRoutes,
    initialAutoStep: options.initialAutoStep,
    initialSoundEnabled: !soundFx.isMuted(),
    zoomControlsEl: options.zoomControlsEl,
    onToggleRoutes: options.onToggleRoutes,
    onToggleAutoStep: options.onToggleAutoStep,
    onToggleSound: (enabled) => soundFx.setMuted(!enabled),
    onOpenHome: () => {
      setupModal.close();
      lobbyModal.close();
      victoryModal.close();
      storeInspectorModal.close();
      homeModal.open();
    },
    onOpenHowToPlay: () => howToPlayModal.open(),
    onOpenAppearance: () => themeModal.open(),
    onOpenSetup: openSetup,
    onOpenLobby: () => openLobby(),
    onSaveMatch: options.onSaveMatch,
    onLoadMatch: () => {
      const slot = loadManualMatchSlot();
      if (slot) options.onLoadMatch(slot.state);
    },
    onToggleDebug: () => {
      if (netSession.getRole() === 'guest') return;
      debugDrawer.toggle();
      syncTopbar();
    },
    onUnlockDebug: () => {
      if (netSession.getRole() === 'guest') return;
      setDebugUnlocked(true);
      debugDrawer.open();
      syncTopbar();
    },
  });

  const syncTopbar = (hasSave = Boolean(loadManualMatchSlot())) => {
    const role = netSession.getRole();
    if (role === 'guest' && debugDrawer.isOpen()) debugDrawer.close();
    const roster = netSession.getRoster();
    topbar.sync(hasSave, {
      role,
      roomCode: netSession.getRoomCode(),
      peerCount: roster?.peers.filter((p) => p.connected).length ?? 0,
      waitingCount: roster?.peers.filter((p) => p.connected && !roster.seatOwners.includes(p.id)).length ?? 0,
      reconnecting: netSession.isReconnecting(),
      debugUnlocked: isDebugUnlocked(),
      debugOpen: debugDrawer.isOpen(),
    });
  };

  setupModal.el.addEventListener('click', () => syncTopbar());

  const isAnyModalOpen = (): boolean =>
    avatarModal.isOpen() ||
    signatureStoreModal.isOpen() ||
    profilesModal.isOpen() ||
    howToPlayModal.isOpen() ||
    storeInspectorModal.isOpen() ||
    victoryModal.isOpen() ||
    themeModal.isOpen() ||
    homeModal.isOpen() ||
    setupModal.isOpen() ||
    lobbyModal.isOpen();

  // Prevent mobile browsers from rubber-banding or drag-scrolling the underlying page through a backdrop or non-scrollable modal.
  if (typeof document !== 'undefined') {
    document.addEventListener(
      'touchmove',
      (e) => {
        if (!isAnyModalOpen()) return;
        const target =
          e.target instanceof Element
            ? e.target
            : e.target instanceof Node
              ? e.target.parentElement
              : null;
        if (!target) return;
        if (target.closest('input, textarea, select, .cropper-canvas, .color-picker-sv, .color-picker-hue, .victory-chart-svg')) {
          return;
        }
        let cur: Element | null = target;
        while (cur && cur !== document.body && cur !== document.documentElement && !cur.matches('.setup-backdrop')) {
          const style = window.getComputedStyle(cur);
          const canScrollY =
            (style.overflowY === 'auto' || style.overflowY === 'scroll') &&
            cur.scrollHeight > cur.clientHeight + 1;
          const canScrollX =
            (style.overflowX === 'auto' || style.overflowX === 'scroll') &&
            cur.scrollWidth > cur.clientWidth + 1;
          if (canScrollY || canScrollX) return;
          cur = cur.parentElement;
        }
        e.preventDefault();
      },
      { passive: false },
    );
  }

  const closeAllModals = () => {
    closeActiveColorPickerPopover();
    avatarModal.close();
    signatureStoreModal.close();
    profilesModal.close();
    howToPlayModal.close();
    storeInspectorModal.close();
    victoryModal.close();
    themeModal.close();
    homeModal.close();
    setupModal.close();
    lobbyModal.close();
  };

  return {
    topbar,
    homeModal,
    setupModal,
    lobbyModal,
    avatarModal,
    signatureStoreModal,
    profilesModal,
    howToPlayModal,
    storeInspectorModal,
    victoryModal,
    themeModal,
    debugDrawer,
    openSetup,
    openLobby,
    syncTopbar,
    isAnyModalOpen,
    closeAllModals,
    closeTopModal: () => {
      if (avatarModal.isOpen()) return avatarModal.close();
      if (signatureStoreModal.isOpen()) return signatureStoreModal.close();
      if (profilesModal.isOpen()) return profilesModal.close();
      if (howToPlayModal.isOpen()) return howToPlayModal.close();
      if (storeInspectorModal.isOpen()) return storeInspectorModal.close();
      if (victoryModal.isOpen()) return victoryModal.close();
      if (themeModal.isOpen()) return themeModal.close();
      if (lobbyModal.isOpen() && lobbyModal.isDismissBlocked()) return;
      homeModal.close();
      setupModal.close();
      lobbyModal.close();
    },
    refreshAll: () => {
      lobbyModal.refresh();
      setupModal.refresh();
      homeModal.refresh();
      storeInspectorModal.refresh();
      victoryModal.refresh();
      themeModal.refresh();
      debugDrawer.refresh();
    },
  };
}
