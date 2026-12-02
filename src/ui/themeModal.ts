import { PLAYER_COLORS } from '../config/balance';
import { createColorPicker } from './colorPicker';
import { getContrastInk } from './hudView';
import { addLobbySection, mk, mkBtn } from './lobbyRoomView';
import { isEditingFormControl } from './playerProfile';
import {
  applyThemePreferences,
  BOARD_STYLE_OPTIONS,
  COLOR_BLIND_OPTIONS,
  DEFAULT_THEME_PREFERENCES,
  getActiveThemePreferences,
  getDefaultShowKeybindHints,
  getDisplayPlayerColor,
  THEME_PRESETS,
} from './themeConfig';
import type { ColorBlindMode, PurchaseSortOrder, ThemePreferences } from './themeConfig';

export interface ThemeModalOptions {
  onThemeChange: () => void;
}

export interface ThemeModalController {
  el: HTMLElement;
  open: () => void;
  close: () => void;
  isOpen: () => boolean;
  refresh: () => void;
}

type CustomChannel = 'customBg' | 'customPanel' | 'customAccent';

const CUSTOM_CHANNELS: ReadonlyArray<{ key: CustomChannel; label: string; swatches: readonly string[] }> = [
  {
    key: 'customBg',
    label: 'Background',
    swatches: ['#12161f', '#0b0a18', '#0f1733', '#161b22', '#1c1917', '#e9eff6', '#fbeaf1', '#f5f5f4'],
  },
  {
    key: 'customPanel',
    label: 'Panels',
    swatches: ['#1b2230', '#171430', '#1a2752', '#21262d', '#292524', '#ffffff', '#fdf2f8', '#f8fafc'],
  },
  {
    key: 'customAccent',
    label: 'Accent',
    swatches: ['#4da3ff', '#f2c94c', '#22d3ee', '#db2777', '#2563eb', '#16a34a', '#fb923c', '#a855f7'],
  },
];

/** Creates the live-preview Themes, Custom Colors & Color-Blind Accessibility modal. */
export function createThemeModal(options: ThemeModalOptions): ThemeModalController {
  let visible = false;
  let updatingCustomColor = false;
  let pendingRefresh = false;
  let activeChannel: CustomChannel = 'customBg';
  let picker = createColorPicker({ initialColor: '#12161f', onChange: () => {} });

  const backdrop = Object.assign(mk('div', 'setup-backdrop theme-backdrop'), { hidden: true });
  const modal = mk('div', 'setup-modal theme-modal');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  backdrop.appendChild(modal);

  const close = () => {
    pendingRefresh = false;
    visible = false;
    backdrop.hidden = true;
  };
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });

  const commit = (patch: Partial<ThemePreferences>) => {
    const next = { ...getActiveThemePreferences(), ...patch };
    applyThemePreferences(next, true);
    render();
    options.onThemeChange();
  };

  const resolveChannelColor = (prefs: ThemePreferences, ch: CustomChannel): string => {
    const preset = THEME_PRESETS.find((p) => p.id === prefs.presetId);
    if (!preset) return prefs[ch];
    return ch === 'customBg' ? preset.bg : ch === 'customPanel' ? preset.panel : preset.accent;
  };

  let chipEls: Partial<Record<CustomChannel, HTMLElement>> = {};
  let presetCardEls: Array<{ id: string; el: HTMLButtonElement }> = [];
  const syncCustomTabChips = () => {
    const cur = getActiveThemePreferences();
    for (const ch of CUSTOM_CHANNELS) {
      const chip = chipEls[ch.key];
      if (chip) chip.style.backgroundColor = resolveChannelColor(cur, ch.key);
    }
    for (const entry of presetCardEls) {
      entry.el.classList.toggle('is-active', entry.id === cur.presetId);
    }
  };

  const buildCustomPicker = (prefs: ThemePreferences) => {
    const spec = CUSTOM_CHANNELS.find((c) => c.key === activeChannel) ?? CUSTOM_CHANNELS[0]!;
    picker = createColorPicker({
      initialColor: resolveChannelColor(prefs, spec.key),
      swatches: spec.swatches,
      label: `Custom ${spec.label} Color`,
      onChange: (hex) => {
        const cur = getActiveThemePreferences();
        const preset = THEME_PRESETS.find((p) => p.id === cur.presetId);
        const base = preset
          ? { customBg: preset.bg, customPanel: preset.panel, customAccent: preset.accent }
          : {};
        applyThemePreferences({ ...cur, ...base, presetId: 'custom', [spec.key]: hex }, true);
        syncCustomTabChips();
        updatingCustomColor = true;
        try {
          options.onThemeChange();
        } finally {
          updatingCustomColor = false;
        }
      },
    });
  };

  const render = () => {
    pendingRefresh = false;
    modal.innerHTML = '';
    const prefs = getActiveThemePreferences();

    const header = mk('div', 'setup-header');
    header.append(mk('h2', 'setup-title', '🎨 Appearance & UI'), mkBtn('Close (Esc)', close));

    const body = mk('div', 'lobby-body theme-body');

    // 1. Curated Theme Presets
    const presetSec = addLobbySection('Theme Presets');
    const presetGrid = mk('div', 'theme-preset-grid');
    presetCardEls = [];
    for (const preset of THEME_PRESETS) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `theme-preset-card${prefs.presetId === preset.id ? ' is-active' : ''}`;
      const strip = mk('span', 'theme-preset-strip');
      for (const c of [preset.bg, preset.panel, preset.accent]) {
        const dot = mk('span', 'theme-preset-dot');
        dot.style.backgroundColor = c;
        strip.appendChild(dot);
      }
      card.append(strip, mk('strong', '', preset.name), mk('span', 'setup-muted', preset.tagline));
      card.addEventListener('click', () => {
        commit({
          presetId: preset.id,
          customBg: preset.bg,
          customPanel: preset.panel,
          customAccent: preset.accent,
        });
      });
      presetCardEls.push({ id: preset.id, el: card });
      presetGrid.appendChild(card);
    }
    presetSec.appendChild(presetGrid);

    // 1b. Board Art Style
    const boardSec = addLobbySection('Board Art Style');
    const boardGrid = mk('div', 'theme-cb-grid');
    for (const opt of BOARD_STYLE_OPTIONS) {
      boardGrid.appendChild(
        mkBtn(opt.label, () => commit({ boardStyle: opt.id }), prefs.boardStyle === opt.id ? 'primary' : '')
      );
    }
    const activeBoardStyle =
      BOARD_STYLE_OPTIONS.find((o) => o.id === prefs.boardStyle) ?? BOARD_STYLE_OPTIONS[0]!;
    boardSec.append(boardGrid, mk('div', 'setup-muted', activeBoardStyle.desc));

    // 2. Custom Interface Colors
    const customSec = addLobbySection('Custom Interface Colors');
    const chanTabs = mk('div', 'theme-channel-tabs');
    chipEls = {};
    for (const ch of CUSTOM_CHANNELS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = activeChannel === ch.key ? 'primary theme-chan-btn' : 'theme-chan-btn';
      const chip = mk('span', 'theme-chan-chip');
      chip.style.backgroundColor = resolveChannelColor(prefs, ch.key);
      chipEls[ch.key] = chip;
      btn.append(chip, mk('span', '', ch.label));
      btn.addEventListener('click', () => {
        activeChannel = ch.key;
        render();
      });
      chanTabs.appendChild(btn);
    }
    buildCustomPicker(prefs);
    customSec.append(
      mk('div', 'setup-muted', 'Text contrast, inset panels, and borders adjust automatically as you pick colors.'),
      chanTabs,
      picker.el
    );

    // 3. Color-Blind & Visual Accessibility
    const cbSec = addLobbySection('Color-Blind Mode & Board Clarity');
    const cbGrid = mk('div', 'theme-cb-grid');
    for (const opt of COLOR_BLIND_OPTIONS) {
      const btn = mkBtn(
        opt.label,
        () => {
          const patch: Partial<ThemePreferences> = { colorBlindMode: opt.id as ColorBlindMode };
          if (opt.id !== 'off') patch.showOwnerBadges = true;
          commit(patch);
        },
        prefs.colorBlindMode === opt.id ? 'primary' : ''
      );
      cbGrid.appendChild(btn);
    }
    const activeCb = COLOR_BLIND_OPTIONS.find((o) => o.id === prefs.colorBlindMode) ?? COLOR_BLIND_OPTIONS[0]!;
    const cbDesc = mk('div', 'setup-muted', activeCb.desc);

    const previewStrip = mk('div', 'theme-seat-preview');
    PLAYER_COLORS.forEach((raw, idx) => {
      const color = getDisplayPlayerColor(idx, raw);
      const pill = mk('div', 'theme-seat-pill');
      const awn = mk('div', 'theme-seat-awning tile-awning');
      awn.style.setProperty('--owner-color', color);
      awn.dataset.seatPattern = String(idx % 8);
      const tag = mk('span', 'theme-seat-label', `P${idx + 1}`);
      tag.style.backgroundColor = color;
      tag.style.color = getContrastInk(color);
      pill.append(awn, tag);
      previewStrip.appendChild(pill);
    });

    const toggleList = mk('div', 'theme-toggle-list');
    const makeToggle = (label: string, checked: boolean, onToggle: (val: boolean) => void) => {
      const lbl = document.createElement('label');
      lbl.className = 'setup-checkbox-field';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = checked;
      cb.addEventListener('change', () => onToggle(cb.checked));
      lbl.append(cb, document.createTextNode(` ${label}`));
      return lbl;
    };
    toggleList.append(
      makeToggle('Show Owner Tags (P1–P8) & Awning Patterns on Stores', prefs.showOwnerBadges, (v) =>
        commit({ showOwnerBadges: v })
      ),
      makeToggle('Color-Code $ Cash & Asset Amounts Across UI & Logs', prefs.colorCodeCash, (v) =>
        commit({ colorCodeCash: v })
      ),
      makeToggle('Show Keyboard Shortcut Hints Across UI', prefs.showKeybindHints, (v) =>
        commit({ showKeybindHints: v })
      )
    );

    cbSec.append(cbGrid, cbDesc, previewStrip, toggleList);

    // 4. Purchase & Restock List Order
    const sortSec = addLobbySection('Purchase & Restock List Order');
    const sortGrid = mk('div', 'theme-sort-grid');
    const addSortRow = (
      title: string,
      hint: string,
      value: PurchaseSortOrder,
      onPick: (next: PurchaseSortOrder) => void
    ) => {
      const row = mk('div', 'theme-sort-row');
      const info = mk('div', 'theme-sort-info');
      info.append(mk('strong', 'theme-sort-title', title), mk('span', 'setup-muted', hint));
      const btns = mk('div', 'setup-count-group');
      btns.append(
        mkBtn('Cheapest First', () => onPick('cheapest'), value === 'cheapest' ? 'primary' : ''),
        mkBtn('Expensive First', () => onPick('expensive'), value === 'expensive' ? 'primary' : '')
      );
      row.append(info, btns);
      sortGrid.appendChild(row);
    };
    addSortRow('Rival Shopping', 'Shelf order when buying from a rival', prefs.rivalBuySort, (v) =>
      commit({ rivalBuySort: v })
    );
    addSortRow('Open / Buyout Store', 'Store list when claiming or buying out a lot', prefs.storeOpenSort, (v) =>
      commit({ storeOpenSort: v })
    );
    addSortRow('Restock / Deliver Items', 'Item list order when restocking your stores', prefs.restockSort, (v) =>
      commit({ restockSort: v })
    );
    sortSec.appendChild(sortGrid);

        body.append(presetSec, boardSec, customSec, cbSec, sortSec);

    const footer = mk('div', 'setup-footer');
    footer.append(
      mkBtn('Reset Defaults', () =>
        commit({ ...DEFAULT_THEME_PREFERENCES, showKeybindHints: getDefaultShowKeybindHints() })
      ),
      mkBtn('Done', close, 'primary')
    );

    modal.append(header, body, footer);
  };

  modal.addEventListener('focusout', () => {
    if (!visible || !pendingRefresh) return;
    window.setTimeout(() => {
      if (visible && pendingRefresh && !isEditingFormControl(modal)) render();
    }, 0);
  });

  return {
    el: backdrop,
    open: () => {
      pendingRefresh = false;
      visible = true;
      render();
      backdrop.hidden = false;
    },
    close,
    isOpen: () => visible,
    refresh: () => {
      if (!visible || updatingCustomColor) return;
      if (isEditingFormControl(modal)) {
        pendingRefresh = true;
        return;
      }
      render();
    },
  };
}
