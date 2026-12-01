import { APP_VERSION } from '../config/appVersion';
import type { AvatarSpec } from '../config/avatarTypes';
import type { SignatureStoreSpec } from '../config/signatureStore';
import { getStageDef } from '../config/maps';
import type { StageId } from '../config/maps';
import { formatCalendarDate } from '../engine/eventDraw';
import type { GameState } from '../engine/types';
import { normalizeRoomCode } from '../net/protocol';
import type { NetRole } from '../net/protocol';
import { closeActiveColorPickerPopover, isColorPickerOpenIn, onColorPickerPopoverClose } from './colorPickerButton';
import { addLobbySection, mk, mkBtn } from './lobbyRoomView';
import { createProfileEditorRow, isEditingFormControl, isMatchInProgress } from './playerProfile';
import type { UserProfile } from './playerProfile';

export interface HomeOnlineContext {
  role: NetRole;
  roomCode: string | null;
  peerCount: number;
}

export interface HomeModalOptions {
  getState: () => GameState;
  getProfile: () => UserProfile;
  getOnlineContext?: () => HomeOnlineContext;
  onUpdateProfile: (next: UserProfile) => void;
  onEditAvatar?: (current: AvatarSpec, color: string, onSave: (next: AvatarSpec) => void, title?: string) => void;
  onEditSignatureStore?: (
    current: SignatureStoreSpec | undefined,
    color: string,
    onSave: (next: SignatureStoreSpec | undefined) => void,
    title?: string
  ) => void;
  onOpenProfiles?: (current: UserProfile, onApply: (next: UserProfile) => void, title?: string) => void;
  onOpenHowToPlay?: () => void;
  onOpenAppearance?: () => void;
  onOpenLobby?: () => void;
  onPlayLocal: () => void;
  onHostOnline: (customCode: string) => Promise<string>;
  onJoinOnline: (roomCode: string, profile: UserProfile) => Promise<void>;
  onDiscardResume: () => void;
}

export interface HomeModalController {
  el: HTMLElement;
  open: () => void;
  close: () => void;
  isOpen: () => boolean;
  refresh: () => void;
}

function mkCodeField(value: string, maxLength: number, placeholder: string, onCode: (code: string) => void): HTMLInputElement {
  const input = Object.assign(mk('input', 'setup-input'), { type: 'text', value, maxLength, placeholder });
  input.addEventListener('input', () => {
    const clean = normalizeRoomCode(input.value);
    onCode(clean);
    if (input.value !== clean) input.value = clean;
  });
  return input;
}

export function createHomeModal(options: HomeModalOptions): HomeModalController {
  let visible = false;
  let busy = false;
  let pendingRefresh = false;
  let draftHostCode = '';
  let draftJoinCode = '';

  const backdrop = Object.assign(mk('div', 'setup-backdrop home-backdrop'), { hidden: true });
  const modal = mk('div', 'setup-modal home-modal');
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
  };

  const header = mk('div', 'setup-header home-hero');
  const titleWrap = mk('div', 'home-title-wrap');
  const titleRow = mk('div', 'home-title-row');
  titleRow.append(
    mk('h2', 'setup-title home-title', 'TOP SHOP'),
    mk('span', 'app-version-tag', `v${APP_VERSION}`)
  );
  titleWrap.append(
    titleRow,
    mk('span', 'setup-muted', 'Mall Tycoon · Local Couch & Online P2P')
  );
  const headerBtns = mk('div', 'setup-btn-row');
  if (options.onOpenAppearance) headerBtns.appendChild(mkBtn('🎨 Appearance & UI', () => options.onOpenAppearance?.()));
  if (options.onOpenHowToPlay) headerBtns.appendChild(mkBtn('How to Play', () => options.onOpenHowToPlay?.()));
  headerBtns.appendChild(mkBtn('View Board', close));
  header.append(titleWrap, headerBtns);
  modal.append(header, statusEl, bodyEl);

  function showStatus(message: string, isError = false): void {
    statusEl.textContent = message;
    statusEl.className = `setup-status${isError ? ' is-error' : ''}`;
    statusEl.hidden = !message;
  }

  function renderBody(): void {
    closeActiveColorPickerPopover(true);
    pendingRefresh = false;
    bodyEl.innerHTML = '';
    const profile = options.getProfile();
    const online = options.getOnlineContext?.();
    const isHosting = online?.role === 'host';

    if (isHosting && online) {
      const activeRoomSec = addLobbySection('Active Online Room');
      const roomRow = mk('div', 'setup-row-between');
      const guestLabel = `${online.peerCount} guest${online.peerCount === 1 ? '' : 's'} online`;
      roomRow.append(
        mk(
          'span',
          'setup-muted',
          `Hosting room ${online.roomCode ?? ''} (${guestLabel}). Manage seats or disconnect in Online Lobby.`
        ),
        mkBtn('Open Online Lobby', () => {
          close();
          options.onOpenLobby?.();
        }, 'primary')
      );
      activeRoomSec.appendChild(roomRow);
      bodyEl.appendChild(activeRoomSec);
    }

    const profSec = addLobbySection('Your Standee & Profile');
    profSec.appendChild(createProfileEditorRow({
      profile,
      avatarTitle: 'Customize Your Standee',
      onChange: (next) => options.onUpdateProfile(next),
      onEditAvatar: options.onEditAvatar
        ? (cur, col, onSave) => options.onEditAvatar!(cur, col, onSave, 'Customize Your Standee')
        : undefined,
      onEditSignatureStore: options.onEditSignatureStore
        ? (cur, col, onSave) => options.onEditSignatureStore!(cur, col, onSave, 'Customize Your Signature Store')
        : undefined,
      onOpenProfiles: options.onOpenProfiles
        ? (cur, onApply) => options.onOpenProfiles!(cur, onApply, 'Your Player Profiles')
        : undefined,
    }));
    bodyEl.appendChild(profSec);

    const state = options.getState();
    if (isMatchInProgress(state)) {
      const stageName = getStageDef(state.mapId as StageId).name;
      const cal = formatCalendarDate(state.month, state.year);
      const names = state.players.map((p) => p.name).join(', ');
      const resumeSec = addLobbySection('Resume Previous Match', 'home-resume-card');
      const row = mk('div', 'setup-row-between');
      const info = mk('div', 'home-resume-info');
      info.append(
        mk('div', 'home-resume-meta', `${stageName} · Turn ${state.turnNumber} (${cal}) · ${state.players.length}P`),
        mk('div', 'setup-muted', `Players: ${names}`)
      );
      const btns = mk('div', 'setup-btn-row');
      btns.append(mkBtn('Resume Match', close, 'primary', busy));
      if (!isHosting) {
        btns.append(
          mkBtn('Discard Save', () => {
            options.onDiscardResume();
            showStatus('Cleared previous match.');
            renderBody();
          }, '', busy)
        );
      }
      row.append(info, btns);
      resumeSec.appendChild(row);
      if (isHosting) {
        resumeSec.appendChild(mk('div', 'setup-muted', 'Use Match Setup to start a new match with connected guests.'));
      }
      bodyEl.appendChild(resumeSec);
    }

    const grid = mk('div', 'home-actions-grid');

    const localCard = addLobbySection(isHosting ? 'Match Setup & Rules' : 'Play Local Match', 'home-action-card');
    localCard.append(
      mk(
        'p',
        'setup-muted home-card-desc',
        isHosting
          ? 'Change map, rules, or start a new match with your connected guests.'
          : 'Pass-and-play on this device for 2–8 players with custom map & rules.'
      ),
      mkBtn('Match Setup & Play', () => { close(); options.onPlayLocal(); }, 'primary', busy)
    );

    const hostCard = addLobbySection('Host Online Session', 'home-action-card');
    if (isHosting && online) {
      hostCard.append(
        mk(
          'p',
          'setup-muted home-card-desc',
          `Room ${online.roomCode ?? ''} is already live. Manage seats, invite link, or disconnect in Online Lobby.`
        ),
        mkBtn('Open Online Lobby', () => {
          close();
          options.onOpenLobby?.();
        }, 'primary')
      );
    } else {
      hostCard.appendChild(mk('p', 'setup-muted home-card-desc', 'Start a private P2P room and mix local couch players with online friends.'));
      const hostInput = mkCodeField(draftHostCode, 8, 'Room code (blank = random)', (c) => { draftHostCode = c; });
      const triggerHost = () => {
        if (busy || options.getOnlineContext?.().role === 'host') return;
        busy = true;
        showStatus('Creating online room...');
        renderBody();
        options.onHostOnline(draftHostCode).then(
          () => { busy = false; showStatus(''); close(); },
          (err: Error) => { busy = false; showStatus(err.message || 'Failed to host room.', true); renderBody(); }
        );
      };
      hostCard.append(hostInput, mkBtn(busy ? 'Connecting...' : 'Host Online Room', triggerHost, 'primary', busy));
    }

    const joinCard = addLobbySection('Join Online Room', 'home-action-card');
    joinCard.append(
      mk(
        'p',
        'setup-muted home-card-desc',
        isHosting
          ? 'Disconnect from your hosted room in Online Lobby before joining another room.'
          : 'Enter a host code to join with your profile & standee above.'
      )
    );
    const joinInput = mkCodeField(draftJoinCode, 12, 'Enter Code (e.g. 7K9P2M)', (c) => { draftJoinCode = c; });
    if (isHosting) joinInput.disabled = true;
    const triggerJoin = () => {
      if (busy || options.getOnlineContext?.().role === 'host') return;
      busy = true;
      showStatus(`Joining room ${draftJoinCode || '...'}...`);
      renderBody();
      options.onJoinOnline(draftJoinCode, options.getProfile()).then(
        () => { busy = false; showStatus(''); close(); },
        (err: Error) => { busy = false; showStatus(err.message || 'Failed to join room.', true); renderBody(); }
      );
    };
    joinInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !busy && !isHosting) triggerJoin(); });
    joinCard.append(joinInput, mkBtn(busy ? 'Connecting...' : 'Join Room', triggerJoin, 'primary', busy || isHosting));

    grid.append(localCard, hostCard, joinCard);
    bodyEl.appendChild(grid);
  }

  const flushPendingRefresh = (): void => {
    if (!visible || !pendingRefresh) return;
    if (isEditingFormControl(bodyEl) || isColorPickerOpenIn(bodyEl)) return;
    renderBody();
  };

  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });
  bodyEl.addEventListener('focusout', () => {
    if (!visible || !pendingRefresh) return;
    window.setTimeout(flushPendingRefresh, 0);
  });
  onColorPickerPopoverClose(flushPendingRefresh);

  return {
    el: backdrop,
    open: () => {
      showStatus('');
      pendingRefresh = false;
      visible = true;
      backdrop.hidden = false;
      renderBody();
    },
    close,
    isOpen: () => visible,
    refresh: () => {
      if (!visible) return;
      if (isEditingFormControl(bodyEl) || isColorPickerOpenIn(bodyEl)) {
        pendingRefresh = true;
        return;
      }
      renderBody();
    },
  };
}
