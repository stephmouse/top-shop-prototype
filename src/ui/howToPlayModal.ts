import { addLobbySection, mk, mkBtn } from './lobbyRoomView';

export interface HowToPlayModalController {
  el: HTMLElement;
  open: () => void;
  close: () => void;
  isOpen: () => boolean;
}

interface RuleSection {
  title: string;
  items: Array<[lead: string, text: string]>;
}

const RULE_SECTIONS: readonly RuleSection[] = [
  {
    title: '1. Objective',
    items: [
      ['Win by Net Worth:', 'Be the first player to reach the Target Assets goal (Cash + Owned Store Value). Exact Net Worth ties share 1st place as co-winners.'],
      ['Win by Elimination:', 'If enough rivals go Bankrupt to meet the Bankrupt Limit, the richest active player (or tied leaders) wins.'],
      ['99-Point Bank Claim:', 'Redeeming 99 Shopping Points at the Bank claims immediate victory.'],
    ],
  },
  {
    title: '2. Rolling & Moving',
    items: [
      ['Pencil Die (1–8 & E):', 'Click/tap the 3D pencil, press Space, or press Q (Quick Roll) to walk 1–8 steps, or roll E to draw 1 of 3 face-down Event Cards.'],
      ['Rounds vs. Turns:', 'A Turn is one player’s move; a Round is one full cycle around the table (1 calendar month). Timed effects (like 2× Prices or Closed Stores) last N full rounds and expire right after the triggering player finishes their turn N rounds later—so a badge like 4 rounds stays at 4 rounds across everyone’s turn until that round finishes.'],
      ['Direction Locking:', 'Once you pick a direction (←/→ or escalator ↑/↓), you keep traveling that way until you pass/land on the Bank, stop at an Elevator, or draw a direction-unlocking Event.'],
      ['Moving & Controls:', 'Walk step-by-step with Arrow / WASD keys or click any highlighted LAND tile to auto-walk. See Section 6 below for the complete keyboard, mouse, and board controls reference.'],
    ],
  },
  {
    title: '3. Stores & Chains (Levels 1–4)',
    items: [
      ['Vacant Lots (Tenant Wanted):', 'Land on an empty lot and pay its opening cost to launch a store (auto-stocked with starter items).'],
      ['Store Chains (Level 1 → Level 4):', 'Owning adjacent stores in the same mall section links them into a chain: 1 store = Level 1 (3 shelves), up to 4 connected stores = Level 4 (6 shelves), unlocking higher-priced items when you Deliver stock.'],
      ['Segment Exclusivity:', 'Only one player may own a given store type in each mall section.'],
    ],
  },
  {
    title: '4. Rival Shopping, Cash Back & Buyouts',
    items: [
      ['Sequential Buying:', 'Landing on a rival’s stocked store requires buying 1 item, then lets you choose whether to buy a 2nd item or Leave Shop.'],
      ['Shopping Points:', 'Each item bought has a 65% chance to award Shopping Points (up to 99 max) to spend at the Bank.'],
      ['2× Cash Back:', 'Every item has a 2%–12% chance (higher on pricier items) to trigger Cash Back—forcing the owner to pay you double the item’s price!'],
      ['Buyouts:', 'Buying a rival store’s last remaining item lets you pay to buy out and convert the slot.'],
    ],
  },
  {
    title: '5. Bank & Negative Cash',
    items: [
      ['Payday:', 'Passing the Bank pays a salary based on your net worth and steps walked; landing directly on the Bank pays a 1.5× bonus.'],
      ['Point Exchange:', 'On any Bank visit, you may redeem 1 reward using your Shopping Points.'],
      ['Negative Cash & Bankruptcy:', 'Ending a turn below $0 forces selling your stores at 75% asset value until back at $0+. With no stores left, you go Bankrupt.'],
    ],
  },
];

interface ControlShortcutRow {
  keys: string[];
  action: string;
}

interface ControlGroup {
  title: string;
  rows: readonly ControlShortcutRow[];
}

const CONTROL_GROUPS: readonly ControlGroup[] = [
  {
    title: 'Pencil Die & Events',
    rows: [
      { keys: ['Space', 'Enter', 'Click Pencil'], action: 'Start spinning the 3D Pencil, skill-stop it, or continue/confirm the revealed Event card.' },
      { keys: ['Q'], action: 'Quick Roll — immediately resolves the roll without waiting for the spin animation.' },
      { keys: ['1–3'], action: 'Draw a face-down Event card from the 3-card spread.' },
    ],
  },
  {
    title: 'Movement, Escalators & Undo',
    rows: [
      { keys: ['← / →', 'A / D'], action: 'Choose Left or Right, or tap/hold to walk forward; hold pauses safely at escalator direction flips.' },
      { keys: ['↑ / ↓', 'W / S'], action: 'Pick Up or Down when paused on a two-way (X) escalator fork.' },
      { keys: ['Space', 'Enter'], action: 'Advance 1 step forward along your current locked direction.' },
      { keys: ['Opposite Dir'], action: 'Tap or hold the opposite horizontal key (e.g., ← while facing →) to step back (Undo 1 Step).' },
      { keys: ['Esc', 'Backspace'], action: 'Reset your entire move back to the start of the roll (until passing Bank or committing an action).' },
      { keys: ['Click LAND'], action: 'Hover any highlighted LAND tile to preview its path, then click to auto-walk there.' },
    ],
  },
  {
    title: 'Menus, Store Picks & Bank',
    rows: [
      { keys: ['1–9'], action: 'Select the matching numbered option; two-step picks (open/buyout/sell) confirm on 2nd press or Space / Enter.' },
      { keys: ['↑ / ↓ / ← / →', 'Space', 'Enter'], action: 'Cycle through menu options as well as Exit / Skip / Back / Confirm buttons, and press Space or Enter to select.' },
      { keys: ['0', 'S'], action: 'Skip store open/prompt, Keep Current Shoes, or Earn +1 pt & Leave Bank.' },
      { keys: ['U'], action: 'Toggle "Usable Only" filter inside the Bank Point Exchange.' },
      { keys: ['Esc'], action: 'Go Back in multi-step pickers, close color popovers first, or dismiss open modals.' },
    ],
  },
  {
    title: 'Restocking (Deliver Items)',
    rows: [
      { keys: ['1–6', 'Click Row'], action: 'Add +1 of that item to your delivery order (mouse − / + steppers also on the right).' },
      { keys: ['- / Z'], action: 'Undo the last item added to your delivery order.' },
      { keys: ['C'], action: 'Clear the entire pending delivery order.' },
      { keys: ['Space', 'Enter'], action: 'Confirm & deliver all queued items.' },
    ],
  },
  {
    title: 'Board & Interface Tips',
    rows: [
      { keys: ['Click Store'], action: 'Inspect any owned store’s inventory/prices anytime, or click highlighted board tiles during Deliver/Bank/Event/Sell picks.' },
      { keys: ['Map Zoom'], action: 'Use − / 100% / + / Fit / 🎯 in the top bar (or Ctrl+Scroll / 2-finger pinch), and click-drag to pan zoomed stages cleanly.' },
      { keys: ['Hover Store'], action: 'Scrolls long store names horizontally and cross-highlights matching map tiles and menu buttons.' },
      { keys: ['Appearance & UI'], action: 'Customize themes, color-blind palettes, owner badges, and per-menu Cheapest/Expensive-First sort orders.' },
    ],
  },
];

export function createHowToPlayModal(): HowToPlayModalController {
  let visible = false;

  const backdrop = Object.assign(mk('div', 'setup-backdrop howto-backdrop'), { hidden: true });
  const modal = mk('div', 'setup-modal howto-modal');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  backdrop.appendChild(modal);

  const close = () => { visible = false; backdrop.hidden = true; };

  const header = mk('div', 'setup-header');
  header.append(mk('h2', 'setup-title', 'How to Play Top Shop'), mkBtn('Close (Esc)', close));

  const body = mk('div', 'lobby-body howto-body');
  for (const section of RULE_SECTIONS) {
    const sec = addLobbySection(section.title);
    const list = mk('ul', 'howto-list');
    for (const [lead, text] of section.items) {
      const li = document.createElement('li');
      li.append(mk('strong', '', `${lead} `), document.createTextNode(text));
      list.appendChild(li);
    }
    sec.appendChild(list);
    body.appendChild(sec);
  }

  const kbdSec = addLobbySection('6. Controls (Keyboard, Mouse & Board)');
  const kbdGroups = mk('div', 'howto-kbd-groups');
  for (const group of CONTROL_GROUPS) {
    const groupEl = mk('div', 'howto-kbd-group');
    groupEl.appendChild(mk('div', 'howto-kbd-group-title', group.title));
    const kbdGrid = mk('div', 'howto-kbd-grid');
    for (const row of group.rows) {
      const item = mk('div', 'howto-kbd-row');
      const keysWrap = mk('div', 'howto-kbd-keys');
      for (const k of row.keys) {
        const cap = mk('span', k.length > 2 ? 'choice-keycap choice-keycap--wide howto-kbd-cap' : 'choice-keycap howto-kbd-cap', k);
        keysWrap.appendChild(cap);
      }
      item.append(keysWrap, mk('span', 'howto-kbd-desc', row.action));
      kbdGrid.appendChild(item);
    }
    groupEl.appendChild(kbdGrid);
    kbdGroups.appendChild(groupEl);
  }
  kbdSec.appendChild(kbdGroups);
  body.appendChild(kbdSec);

  const footer = mk('div', 'setup-footer');
  footer.append(mk('span', 'setup-muted', 'Original PS1 ruleset with 2–8 players (PS1 classic 2–6P) & online P2P.'), mkBtn('Back', close, 'primary'));

  modal.append(header, body, footer);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(); });

  return {
    el: backdrop,
    open: () => { visible = true; backdrop.hidden = false; },
    close,
    isOpen: () => visible,
  };
}
