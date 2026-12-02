import type { AvatarSpec } from '../config/avatarTypes';
import type { SignatureStoreSpec } from '../config/signatureStore';
import type { GameState } from '../engine/types';
import { normalizeRoomCode } from '../net/protocol';
import type { ConnectedPeerInfo } from '../net/protocol';
import type { MultiplayerSession } from '../net/session';
import { closeActiveColorPickerPopover, isColorPickerOpenIn, onColorPickerPopoverClose } from './colorPickerButton';
import { addLobbySection, mk, mkBtn, renderActiveRoomView } from './lobbyRoomView';
import { createNetLogSection } from './netLogSection';
import {
  createProfileEditorRow,
  GUEST_PROFILE_STORAGE_KEY,
  isEditingFormControl,
  isMatchInProgress,
  loadUserProfile,
  saveUserProfile,
} from './playerProfile';
import type { UserProfile } from './playerProfile';

export { GUEST_PROFILE_STORAGE_KEY };

export interface LobbyModalOptions {
  netSession: MultiplayerSession;
  getState: () => GameState;
  getDefaultProfile: () => { name: string; color: string; avatar?: AvatarSpec };
  onAddPlayerSlot?: (peer: ConnectedPeerInfo) => void;
  onEditAvatar?: (current: AvatarSpec, color: string, onSave: (next: AvatarSpec) => void, title?: string) => void;
  onEditSignatureStore?: (
    current: SignatureStoreSpec | undefined,
    color: string,
    onSave: (next: SignatureStoreSpec | undefined) => void,
    title?: string
  ) => void;
  onOpenProfiles?: (current: UserProfile, onApply: (next: UserProfile) => void, title?: string) => void;
  onUpdateHostSeat?: (seatIndex: number, next: UserProfile) => void;
  onOpenMatchSetup?: () => void;
  onProfileChange?: (next: UserProfile) => void;
  onCancelInvite?: () => void;
}

export interface LobbyModalController {
  el: HTMLElement;
  open: (prefillRoomCode?: string, inviteMode?: boolean) => void;
  close: () => void;
  isOpen: () => boolean;
  isDismissBlocked: () => boolean;
  refresh: () => void;
  showStatus: (message: string, isError?: boolean) => void;
}

function mkCodeInput(value: string, maxLength: number, placeholder: string, onCode: (code: string) => void): HTMLInputElement {
  const input = Object.assign(mk('input', 'setup-input'), { type: 'text', value, maxLength, placeholder });
  input.addEventListener('input', () => {
    const clean = normalizeRoomCode(input.value);
    onCode(clean);
    if (input.value !== clean) input.value = clean;
  });
  return input;
}

export function createLobbyModal(options: LobbyModalOptions): LobbyModalController {
  let profile = loadUserProfile(options.getDefaultProfile());
  let draftHostCode = '';
  let draftJoinCode = '';
  let visible = false;
  let busy = false;
  let inviteMode = false;
  let lastRenderFingerprint: string | null = null;
  let pendingRefresh = false;

  const isInviteLocked = (): boolean =>
    visible && inviteMode && options.netSession.getRole() === 'offline';

  const backdrop = Object.assign(mk('div', 'setup-backdrop'), { hidden: true });
  const modal = mk('div', 'setup-modal');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  backdrop.appendChild(modal);

  const statusEl = Object.assign(mk('div', 'setup-status'), { hidden: true });
  const bodyEl = mk('div', 'lobby-body');
  const close = () => {
    closeActiveColorPickerPopover();
    pendingRefresh = false;
    visible = false;
    backdrop.hidden = true;
    inviteMode = false;
  };

  const titleEl = mk('h2', 'setup-title', 'Online P2P Multiplayer Lobby');
  const headerCloseBtn = mkBtn('Close (Esc)', close);
  const header = mk('div', 'setup-header');
  header.append(titleEl, headerCloseBtn);

  const footerNote = mk('span', 'setup-muted', 'Host owns the match clock & rules.');
  const footerBackBtn = mkBtn('Back to Game', close);
  const cancelInviteBtn = mkBtn('Cancel / Play Local Instead', () => {
    inviteMode = false;
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('room')) {
        url.searchParams.delete('room');
        window.history.replaceState({}, '', url.toString());
      }
    } catch {
      // Ignore history restrictions
    }
    close();
    options.onCancelInvite?.();
  });
  cancelInviteBtn.hidden = true;
  const footer = mk('div', 'setup-footer');
  footer.append(footerNote, cancelInviteBtn, footerBackBtn);
  modal.append(header, statusEl, bodyEl, footer);

  function syncChrome(): void {
    const locked = isInviteLocked();
    titleEl.textContent = locked ? 'Join Online Room' : 'Online P2P Multiplayer Lobby';
    footerNote.textContent = locked
      ? 'Enter your name and click Join Room to enter the match.'
      : 'Host owns the match clock & rules.';
    headerCloseBtn.hidden = locked;
    footerBackBtn.hidden = locked;
    cancelInviteBtn.hidden = !locked;
  }

  function showStatus(message: string, isError = false): void {
    statusEl.textContent = message;
    statusEl.className = `setup-status${isError ? ' is-error' : ''}`;
    statusEl.hidden = !message;
  }

  function runConnect(pendingMsg: string, task: () => Promise<string | void>, okText: (res: string | void) => string): void {
    busy = true;
    showStatus(pendingMsg);
    renderBody();
    task().then(
      (res) => { busy = false; showStatus(okText(res)); renderBody(); },
      (err: Error) => { busy = false; showStatus(err.message || 'Connection failed.', true); renderBody(); }
    );
  }

  function renderOfflineView(): void {
    const profileSec = addLobbySection('Your Standee & Guest Profile');
    profileSec.appendChild(createProfileEditorRow({
      profile,
      avatarTitle: 'Customize Guest Standee',
      onChange: (next) => {
        profile = next;
        saveUserProfile(profile);
        options.onProfileChange?.(profile);
      },
      onEditAvatar: options.onEditAvatar
        ? (cur, col, onSave) => options.onEditAvatar!(cur, col, onSave, 'Customize Guest Standee')
        : undefined,
      onEditSignatureStore: options.onEditSignatureStore
        ? (cur, col, onSave) => options.onEditSignatureStore!(cur, col, onSave, 'Customize Guest Signature Store')
        : undefined,
      onOpenProfiles: options.onOpenProfiles
        ? (cur, onApply) => options.onOpenProfiles!(cur, onApply, 'Guest Player Profiles')
        : undefined,
    }));

    const hostSec = addLobbySection('Host a Private Room');
    hostSec.appendChild(mk('div', 'setup-muted', 'Mix local couch seats and online friends across P1–P8. Share the room code after hosting.'));
    const hostRow = mk('div', 'setup-player-row');
    const hostInput = mkCodeInput(draftHostCode, 8, 'Custom code (blank = random 6 chars)', (c) => { draftHostCode = c; });
    const triggerHost = () => runConnect(
      'Creating room...',
      () => options.netSession.hostRoom(draftHostCode),
      (code) => `Room ${code} ready! Share the code or invite link.`
    );
    hostRow.append(hostInput, mkBtn(busy ? 'Connecting...' : 'Host Online Room', triggerHost, 'primary', busy));
    hostSec.appendChild(hostRow);

    const joinSec = addLobbySection('Join a Room');
    const joinRow = mk('div', 'setup-player-row');
    const joinInput = mkCodeInput(draftJoinCode, 12, 'Enter Room Code (e.g. 7K9P2M)', (c) => { draftJoinCode = c; });
    const triggerJoin = () => {
      saveUserProfile(profile);
      runConnect(
        `Joining room ${draftJoinCode || '...'}...`,
        () => options.netSession.joinRoom(draftJoinCode, profile),
        () => {
          const code = options.netSession.getRoomCode() ?? draftJoinCode;
          return options.getState().phase === 'GAME_OVER'
            ? `Connected to room ${code}! Previous match finished — waiting for host to start a new match.`
            : `Connected to room ${code}!`;
        }
      );
    };
    joinInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !busy) triggerJoin(); });
    joinRow.append(joinInput, mkBtn(busy ? 'Connecting...' : 'Join Room', triggerJoin, 'primary', busy));
    joinSec.appendChild(joinRow);

    if (isInviteLocked()) {
      bodyEl.append(profileSec, joinSec);
    } else {
      bodyEl.append(profileSec, hostSec, joinSec);
    }
    if (options.netSession.getNetLog().getEntries().length > 0) {
      bodyEl.appendChild(
        createNetLogSection({
          netSession: options.netSession,
          getState: options.getState,
          onStatus: showStatus,
        })
      );
    }
  }

  function getLobbyFingerprint(): string {
    const role = options.netSession.getRole();
    const roster = options.netSession.getRoster();
    const state = options.getState();
    return JSON.stringify({
      role,
      busy,
      inviteLocked: isInviteLocked(),
      roster,
      avatarKeys: Object.entries(options.netSession.getCustomAvatars())
        .map(([k, v]) => [k, v.length])
        .sort(),
      gameOver: state.phase === 'GAME_OVER',
      inProgress: isMatchInProgress(state),
      players: state.players.map((p) => ({
        id: p.id,
        name: p.name,
        color: p.color,
        avatar: p.avatar,
        signatureStore: p.signatureStore,
      })),
    });
  }

  function renderBody(): void {
    closeActiveColorPickerPopover(true);
    lastRenderFingerprint = getLobbyFingerprint();
    pendingRefresh = false;
    bodyEl.innerHTML = '';
    const role = options.netSession.getRole();
    const roster = options.netSession.getRoster();
    if (role !== 'offline') inviteMode = false;
    syncChrome();
    if (role === 'offline' || !roster) {
      renderOfflineView();
    } else {
      renderActiveRoomView(bodyEl, {
        role,
        roster,
        state: options.getState(),
        netSession: options.netSession,
        showStatus,
        onAddPlayerSlot: options.onAddPlayerSlot,
        guestProfile: profile,
        onSaveGuestProfile: (next) => {
          profile = next;
          saveUserProfile(profile);
          options.onProfileChange?.(profile);
          options.netSession.updateMyProfile(profile);
          showStatus('Profile updated & synced!');
          renderBody();
        },
        onEditAvatar: options.onEditAvatar,
        onEditSignatureStore: options.onEditSignatureStore,
        onOpenProfiles: options.onOpenProfiles,
        onUpdateHostSeat: options.onUpdateHostSeat,
        onOpenMatchSetup: options.onOpenMatchSetup,
      });
    }
  }

  const flushPendingRefresh = (): void => {
    if (!visible || !pendingRefresh) return;
    if (isEditingFormControl(bodyEl) || isColorPickerOpenIn(bodyEl)) return;
    renderBody();
  };

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop && !isInviteLocked()) close();
  });

  bodyEl.addEventListener('focusout', () => {
    if (!visible || !pendingRefresh) return;
    window.setTimeout(flushPendingRefresh, 0);
  });
  onColorPickerPopoverClose(flushPendingRefresh);

  return {
    el: backdrop,
    open: (prefillRoomCode, nextInviteMode = false) => {
      profile = loadUserProfile(options.getDefaultProfile());
      if (prefillRoomCode) draftJoinCode = normalizeRoomCode(prefillRoomCode);
      inviteMode = Boolean(nextInviteMode);
      lastRenderFingerprint = null;
      pendingRefresh = false;
      visible = true;
      backdrop.hidden = false;
      renderBody();
    },
    close,
    isOpen: () => visible,
    isDismissBlocked: isInviteLocked,
    refresh: () => {
      if (!visible) return;
      if (getLobbyFingerprint() === lastRenderFingerprint) return;
      if (isEditingFormControl(bodyEl) || isColorPickerOpenIn(bodyEl)) {
        pendingRefresh = true;
        return;
      }
      renderBody();
    },
    showStatus,
  };
}
