import { APP_VERSION } from '../config/appVersion';
import type { NetRole } from '../net/protocol';

const TOPBAR_COLLAPSED_STORAGE_KEY = 'top_shop_topbar_collapsed_v1';

export interface TopbarNetInfo {
  role: NetRole;
  roomCode: string | null;
  peerCount: number;
  waitingCount?: number;
  reconnecting?: boolean;
  debugUnlocked?: boolean;
  debugOpen?: boolean;
}

export interface TopbarOptions {
  initialShowRoutes: boolean;
  initialAutoStep: boolean;
  initialSoundEnabled?: boolean;
  zoomControlsEl?: HTMLElement;
  onToggleRoutes: (show: boolean) => void;
  onToggleAutoStep: (enabled: boolean) => void;
  onToggleSound?: (enabled: boolean) => void;
  onOpenHome?: () => void;
  onOpenHowToPlay?: () => void;
  onOpenAppearance?: () => void;
  onOpenSetup: () => void;
  onOpenLobby: () => void;
  onSaveMatch: () => void;
  onLoadMatch: () => void;
  onToggleDebug?: () => void;
  onUnlockDebug?: () => void;
}

export interface TopbarController {
  el: HTMLElement;
  sync: (hasSavedMatch: boolean, netInfo?: TopbarNetInfo) => void;
}

function makeButton(label: string, onClick: () => void, primary = false): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.textContent = label;
  if (primary) btn.className = 'primary';
  btn.addEventListener('click', onClick);
  return btn;
}

function readInitialTopbarCollapsed(): boolean {
  try {
    const saved = window.localStorage.getItem(TOPBAR_COLLAPSED_STORAGE_KEY);
    if (saved === '1') return true;
    if (saved === '0') return false;
  } catch {
    // Ignore storage failures in private browsing or restricted contexts.
  }
  return typeof window !== 'undefined' && window.innerWidth < 768;
}

export function createTopbar(options: TopbarOptions): TopbarController {
  const topbar = document.createElement('header');
  topbar.className = 'topbar';

  let collapsed = readInitialTopbarCollapsed();
  let lastWaitingCount = 0;

  const head = document.createElement('div');
  head.className = 'topbar-head';

  const title = document.createElement('div');
  title.className = 'topbar-title';
  const verTag = document.createElement('span');
  verTag.className = 'app-version-tag';
  verTag.textContent = `v${APP_VERSION}`;
  let verClicks = 0;
  let verClickTimer: number | null = null;
  verTag.addEventListener('click', () => {
    verClicks += 1;
    if (verClickTimer !== null) window.clearTimeout(verClickTimer);
    if (verClicks >= 3) {
      verClicks = 0;
      verClickTimer = null;
      options.onUnlockDebug?.();
      return;
    }
    verClickTimer = window.setTimeout(() => {
      verClicks = 0;
      verClickTimer = null;
    }, 1200);
  });
  const hint = document.createElement('span');
  hint.className = 'topbar-hint';
  hint.textContent = '— Move: Arrows/WASD, Click Tiles, Esc: Reset';

  title.append(document.createTextNode('TOP SHOP PROTOTYPE '), verTag, hint);

  const collapseBtn = document.createElement('button');
  collapseBtn.type = 'button';
  collapseBtn.className = 'topbar-collapse-toggle';
  const collapseIconEl = document.createElement('span');
  collapseIconEl.className = 'topbar-collapse-icon';
  const collapseLabelEl = document.createElement('span');
  collapseLabelEl.className = 'topbar-collapse-label';
  collapseBtn.append(collapseIconEl, collapseLabelEl);

  head.append(title, collapseBtn);

  const controls = document.createElement('div');
  controls.className = 'topbar-controls';

  const syncCollapsedUi = () => {
    topbar.classList.toggle('is-collapsed', collapsed);
    controls.hidden = collapsed;
    collapseIconEl.textContent = collapsed ? '▾' : '▴';
    if (collapsed) {
      collapseLabelEl.textContent = lastWaitingCount > 0 ? `Menu (+${lastWaitingCount})` : 'Menu';
    } else {
      collapseLabelEl.textContent = 'Hide';
    }
    collapseBtn.classList.toggle('has-waiting', collapsed && lastWaitingCount > 0);
    const label = collapsed ? 'Show menu and settings controls' : 'Hide menu and settings controls';
    collapseBtn.title = label;
    collapseBtn.setAttribute('aria-label', label);
    collapseBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  };

  collapseBtn.addEventListener('click', () => {
    collapsed = !collapsed;
    try {
      window.localStorage.setItem(TOPBAR_COLLAPSED_STORAGE_KEY, collapsed ? '1' : '0');
    } catch {
      // Ignore storage failures.
    }
    syncCollapsedUi();
  });

  syncCollapsedUi();

  const makeToggle = (labelText: string, checked: boolean, onChange: (val: boolean) => void) => {
    const lbl = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = checked;
    cb.addEventListener('change', () => onChange(cb.checked));
    lbl.append(cb, ` ${labelText}`);
    return lbl;
  };

  controls.append(
    makeToggle('Routes', options.initialShowRoutes, options.onToggleRoutes),
    makeToggle('Auto-Move', options.initialAutoStep, options.onToggleAutoStep),
    makeToggle('SFX', options.initialSoundEnabled ?? true, (v) => options.onToggleSound?.(v))
  );
  if (options.zoomControlsEl) {
    controls.appendChild(options.zoomControlsEl);
  }

  let saveTimer: number | null = null;
  const homeBtn = options.onOpenHome ? makeButton('Home', options.onOpenHome) : null;
  const howToBtn = options.onOpenHowToPlay ? makeButton('How to Play', options.onOpenHowToPlay) : null;
  const appearanceBtn = options.onOpenAppearance ? makeButton('🎨 Appearance & UI', options.onOpenAppearance) : null;
  const setupBtn = makeButton('Match Setup', options.onOpenSetup, true);
  const onlineBtn = makeButton('Online Lobby', options.onOpenLobby);
  onlineBtn.className = 'topbar-online-btn';
  const saveBtn = makeButton('Save', () => {
    options.onSaveMatch();
    saveBtn.textContent = 'Saved!';
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveBtn.textContent = 'Save';
      saveTimer = null;
    }, 1500);
  });
  const loadBtn = makeButton('Load', options.onLoadMatch);
  const debugBtn = makeButton('🛠 Debug', () => options.onToggleDebug?.());
  debugBtn.hidden = true;
  if (homeBtn) controls.appendChild(homeBtn);
  if (howToBtn) controls.appendChild(howToBtn);
  if (appearanceBtn) controls.appendChild(appearanceBtn);
  controls.append(setupBtn, onlineBtn, saveBtn, loadBtn, debugBtn);

  topbar.append(head, controls);
  return {
    el: topbar,
    sync: (hasSavedMatch, netInfo) => {
      const isGuest = netInfo?.role === 'guest';
      lastWaitingCount = netInfo?.role === 'host' ? (netInfo.waitingCount ?? 0) : 0;
      syncCollapsedUi();

      if (homeBtn) homeBtn.disabled = isGuest;
      setupBtn.disabled = isGuest;
      saveBtn.disabled = isGuest;
      loadBtn.disabled = isGuest || !hasSavedMatch;
      debugBtn.hidden = !netInfo?.debugUnlocked || isGuest;
      debugBtn.className = netInfo?.debugOpen ? 'primary' : '';

      if (netInfo?.role === 'host') {
        const waiting = netInfo.waitingCount ?? 0;
        const waitSuffix = waiting > 0 ? ` · +${waiting} waiting` : '';
        onlineBtn.textContent = `Online: ${netInfo.roomCode ?? ''} (Host · ${netInfo.peerCount}G${waitSuffix})`;
        onlineBtn.className = `topbar-online-btn is-online${waiting > 0 ? ' has-waiting' : ''}`;
      } else if (isGuest && netInfo?.reconnecting) {
        onlineBtn.textContent = `Reconnecting: ${netInfo.roomCode ?? ''}…`;
        onlineBtn.className = 'topbar-online-btn is-online has-waiting';
      } else if (isGuest) {
        onlineBtn.textContent = `Online: ${netInfo.roomCode ?? ''} (Guest)`;
        onlineBtn.className = 'topbar-online-btn is-online';
      } else {
        onlineBtn.textContent = 'Online Lobby';
        onlineBtn.className = 'topbar-online-btn';
      }
    },
  };
}
