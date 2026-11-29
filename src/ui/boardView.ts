import { getStageDef } from '../config/maps';
import type { StageId } from '../config/maps';
import type { SignatureStoreSpec } from '../config/signatureStore';
import type { StoreIconId } from '../config/storeVisuals';
import { formatTileCoord, getActivePlayer } from '../engine/helpers';
import type { EndTarget, MoveOption, MovePreview } from '../engine/movePreview';
import { formatTimedWindowEndpoint } from '../engine/timedEffects';
import type { GameState, Tile } from '../engine/types';
import type { BoardShopPickSpec } from './boardPickState';
import { getContrastInk } from './hudView';
import { appendFormattedPrice, setMoneyText } from './moneyText';
import {
  computeChainAdjacency,
  computeEscalatorAdjacency,
  createDecorativeCell,
  createStoreIconSvg,
  formatTileContent,
  updateShopShelf,
} from './storeTileView';
import { getDisplayPlayerColor } from './themeConfig';

export { renderTokensOverlay } from './hudView';
export { renderPlayersHud } from './playerCardView';

export interface BoardInteractionOptions {
  preview: MovePreview;
  shopPick?: BoardShopPickSpec | null;
  syncedSignatures?: Readonly<Record<string, SignatureStoreSpec>>;
  onSelectNextStep: (option: MoveOption) => void;
  onSelectEndTarget: (target: EndTarget) => void;
  onHoverEndTarget?: (tileId: string | null) => void;
  onHoverShop?: (shopId: string | null) => void;
  onInspectShop?: (shopId: string) => void;
}

interface TileDomRef {
  cell: HTMLElement;
  awningEl: HTMLElement;
  ownerTagEl: HTMLSpanElement;
  badgeEl: HTMLSpanElement;
  iconEl: HTMLElement;
  nameEl: HTMLElement;
  nameTextEl: HTMLSpanElement;
  statsEl: HTMLElement;
  shelfEl: HTMLElement;
  saleTagEl: HTMLSpanElement;
  salePctEl: HTMLSpanElement;
  shutterEl: HTMLElement;
  lastIconId?: StoreIconId;
}

interface BoardDomCache {
  stageSignature: string;
  tileRefs: Map<string, TileDomRef>;
  currentInteraction?: BoardInteractionOptions;
  nextByTile: Map<string, MoveOption>;
  endByTile: Map<string, EndTarget>;
  ownedShopIds: Set<string>;
}

const boardCacheMap = new WeakMap<HTMLElement, BoardDomCache>();

export function getBoardTileElement(boardGrid: HTMLElement, tileId: string): HTMLElement | undefined {
  const cached = boardCacheMap.get(boardGrid)?.tileRefs.get(tileId)?.cell;
  if (cached) return cached;
  return Array.from(boardGrid.children).find((el) => (el as HTMLElement).dataset?.tileId === tileId) as
    | HTMLElement
    | undefined;
}

function findTileAt(state: GameState, floor: number, col: number): Tile | undefined {
  return Object.values(state.tiles).find((t) => t.floor === floor && t.col === col);
}

function setClassesKeepingFx(el: HTMLElement, baseClasses: string[]): void {
  const fxClasses = (el.className || '').split(/\s+/).filter((c) => c.startsWith('fx-'));
  el.className = [...baseClasses, ...fxClasses].join(' ');
}

function mountBoardTiles(container: HTMLElement, state: GameState, cols: number, floors: number, sig: string): BoardDomCache {
  container.innerHTML = '';
  container.style.gridTemplateColumns = `repeat(${cols}, minmax(104px, 1fr))`;
  container.style.setProperty('--board-cols', String(cols));

  const cache: BoardDomCache = {
    stageSignature: sig,
    tileRefs: new Map(),
    nextByTile: new Map(),
    endByTile: new Map(),
    ownedShopIds: new Set(),
  };
  const stageGrid = getStageDef(state.mapId as StageId).rows.map((r) => r.trim().split(/\s+/));

  for (let floor = floors; floor >= 1; floor--) {
    for (let col = 0; col < cols; col++) {
      const tile = findTileAt(state, floor, col);
      if (!tile) {
        container.appendChild(createDecorativeCell(stageGrid[floors - floor]?.[col] ?? '.', floor, col));
        continue;
      }
      const cell = document.createElement('div');

      cell.className = `tile tile--${tile.type}`;
      cell.dataset.tileId = tile.id;
      cell.dataset.floorParity = floor % 2 === 0 ? 'even' : 'odd';

      const awningEl = document.createElement('div');
      awningEl.className = 'tile-awning';
      awningEl.hidden = true;

      const header = document.createElement('div');
      header.className = 'tile-header';
      const coord = document.createElement('span');
      coord.textContent = formatTileCoord(tile);
      const ownerTagEl = document.createElement('span');
      ownerTagEl.className = 'tile-owner-tag';
      ownerTagEl.hidden = true;
      const badgeEl = document.createElement('span');
      badgeEl.className = 'tile-badge';
      badgeEl.hidden = true;
      header.append(coord, ownerTagEl, badgeEl);

      const body = document.createElement('div');
      body.className = 'tile-body';
      const titleRow = document.createElement('div');
      titleRow.className = 'tile-title-row';
      const iconEl = document.createElement('span');
      iconEl.className = 'tile-icon';
      const nameEl = document.createElement('div');
      nameEl.className = 'tile-name';
      const nameTextEl = document.createElement('span');
      nameTextEl.className = 'tile-name-text';
      nameEl.appendChild(nameTextEl);
      titleRow.append(iconEl, nameEl);

      const statsEl = document.createElement('div');
      statsEl.className = 'tile-stats';
      statsEl.hidden = true;
      const shelfEl = document.createElement('div');
      shelfEl.className = 'tile-shelf';
      shelfEl.hidden = true;
      body.append(titleRow, statsEl, shelfEl);

      const spacer = document.createElement('div');
      spacer.className = 'tile-tokens';

      const saleTagEl = document.createElement('span');
      saleTagEl.className = 'tile-sale-tag';
      saleTagEl.hidden = true;
      const saleKickerEl = document.createElement('span');
      saleKickerEl.className = 'tile-sale-kicker';
      saleKickerEl.textContent = 'SALE!';
      const salePctEl = document.createElement('span');
      salePctEl.className = 'tile-sale-pct';
      saleTagEl.append(saleKickerEl, salePctEl);

      const shutterEl = document.createElement('div');
      shutterEl.className = 'tile-shutter';
      shutterEl.textContent = 'CLOSED';

      cell.append(awningEl, header, body, spacer, saleTagEl, shutterEl);

      cell.addEventListener('click', () => {
        const inter = cache.currentInteraction;
        if (!inter) return;
        const pick = inter.shopPick;
        if (pick) {
          if (tile.shopSlotId && pick.selectableShopIds.has(tile.shopSlotId)) {
            pick.onSelectShop(tile.shopSlotId);
            return;
          }
        } else {
          const end = cache.endByTile.get(tile.id);
          if (end) {
            inter.onSelectEndTarget(end);
            return;
          }
          const next = cache.nextByTile.get(tile.id);
          if (next) {
            inter.onSelectNextStep(next);
            return;
          }
        }
        if (tile.shopSlotId && cache.ownedShopIds.has(tile.shopSlotId)) {
          inter.onInspectShop?.(tile.shopSlotId);
        }
      });
      cell.addEventListener('mouseenter', () => {
        const inter = cache.currentInteraction;
        if (tile.shopSlotId && inter?.shopPick?.selectableShopIds.has(tile.shopSlotId)) {
          inter.onHoverShop?.(tile.shopSlotId);
        }
        if (cache.endByTile.has(tile.id)) inter?.onHoverEndTarget?.(tile.id);
        const overflow = Math.ceil((nameTextEl.scrollWidth ?? 0) - (nameEl.clientWidth ?? 0));
        if (overflow > 2) {
          nameEl.style.setProperty('--marquee-dx', `-${overflow + 6}px`);
          nameEl.classList.add('is-marquee');
        }
      });
      cell.addEventListener('mouseleave', () => {
        const inter = cache.currentInteraction;
        if (tile.shopSlotId && inter?.shopPick?.selectableShopIds.has(tile.shopSlotId)) {
          inter.onHoverShop?.(null);
        }
        if (cache.endByTile.has(tile.id)) inter?.onHoverEndTarget?.(null);
        nameEl.classList.remove('is-marquee');
        nameEl.style.removeProperty('--marquee-dx');
      });

      cache.tileRefs.set(tile.id, {
        cell,
        awningEl,
        ownerTagEl,
        badgeEl,
        iconEl,
        nameEl,
        nameTextEl,
        statsEl,
        shelfEl,
        saleTagEl,
        salePctEl,
        shutterEl,
      });
      container.appendChild(cell);
    }
  }

  boardCacheMap.set(container, cache);
  return cache;
}

export function renderBoard(
  container: HTMLElement,
  state: GameState,
  interaction?: BoardInteractionOptions
): void {
  const tileValues = Object.values(state.tiles);
  const cols = Math.max(1, ...tileValues.map((t) => t.col + 1));
  const floors = Math.max(1, ...tileValues.map((t) => t.floor));
  const hasMultiShaft =
    new Set(tileValues.filter((t) => t.type === 'elevator').map((t) => t.elevatorShaft ?? 0)).size > 1;
  const sig = `${state.mapId}:${cols}x${floors}:${tileValues.length}`;

  let cache = boardCacheMap.get(container);
  if (!cache || cache.stageSignature !== sig) {
    cache = mountBoardTiles(container, state, cols, floors, sig);
  }

  cache.currentInteraction = interaction;
  cache.nextByTile = new Map((interaction?.preview.nextTiles ?? []).map((opt) => [opt.tileId, opt]));
  cache.endByTile = new Map((interaction?.preview.endTargets ?? []).map((target) => [target.tileId, target]));
  cache.ownedShopIds = new Set(
    Object.values(state.shops)
      .filter((s) => Boolean(s.ownerId && s.storeTypeId))
      .map((s) => s.id)
  );

  const activePlayer = getActivePlayer(state);
  const pick = interaction?.shopPick;
  const globalSale = state.globalSale;
  const globalSalePct = globalSale ? Math.round((1 - globalSale.priceMultiplier) * 100) : 0;
  const globalSaleText = globalSale ? `${globalSalePct}% OFF!` : '';
  const globalSaleTooltip = globalSale
    ? `${globalSale.label} (${globalSalePct}% OFF) · ${formatTimedWindowEndpoint(state, globalSale.timer, 'Ends')}`
    : '';

  for (const tile of tileValues) {
    const ref = cache.tileRefs.get(tile.id);
    if (!ref) continue;

    const { cell, awningEl, ownerTagEl, badgeEl, iconEl, nameEl, nameTextEl, statsEl, shelfEl, saleTagEl, salePctEl, shutterEl } = ref;
    const isActiveTile = activePlayer.tileId === tile.id;
    const nextOpt = cache.nextByTile.get(tile.id);
    const endTarget = cache.endByTile.get(tile.id);
    const pickTarget = Boolean(pick && tile.shopSlotId && pick.selectableShopIds.has(tile.shopSlotId));
    const pickSelected = Boolean(pickTarget && tile.shopSlotId === pick?.selectedShopId);
    const pickHovered = Boolean(pickTarget && tile.shopSlotId === pick?.hoveredShopId);
    const content = formatTileContent(state, tile, hasMultiShaft, interaction?.syncedSignatures);
    const showSaleTag = Boolean(globalSale && content.isOwned && !content.isClosed);
    const { chainLeft, chainRight } = computeChainAdjacency(state, tile, content.shop);
    const escAdj = computeEscalatorAdjacency(state, tile);

    const classes = ['tile', `tile--${tile.type}`];
    if (isActiveTile) classes.push('active-tile');
    if (nextOpt && !endTarget) classes.push('tile--next-step');
    if (endTarget) classes.push('tile--end-target');
    if (pickTarget) classes.push('tile--pick-target');
    if (pickSelected) classes.push('tile--pick-selected');
    if (pickHovered) classes.push('tile--pick-hover');
    if (pick && !pickTarget) classes.push('tile--pick-dim');
    if (content.isOwned) classes.push('is-owned');
    if (content.isSignature) classes.push('is-signature');
    if (content.isVacantShop) classes.push('is-vacant');
    if (content.isClosed) classes.push('is-closed');
    if (showSaleTag) classes.push('is-on-sale');
    if (chainLeft) classes.push('chain-left');
    if (chainRight) classes.push('chain-right');
    if (escAdj.joinUp) classes.push('esc-join-up');
    if (escAdj.joinDown) classes.push('esc-join-down');
    if (escAdj.splitAbove) classes.push('esc-split-above');
    if (escAdj.splitBelow) classes.push('esc-split-below');
    if (content.level) classes.push(`chain-l${content.level}`);
    if (content.category) classes.push(`cat-${content.category}`);
    setClassesKeepingFx(cell, classes);
    cell.title = escAdj.splitBelow
      ? 'Separate escalator flight — does not connect to the floor below'
      : escAdj.splitAbove
        ? 'Separate escalator flight — does not connect to the floor above'
        : showSaleTag
          ? globalSaleTooltip
          : '';

    const ownerIdx = content.shop?.ownerId
      ? state.players.findIndex((p) => p.id === content.shop?.ownerId)
      : -1;
    const owner = ownerIdx >= 0 ? state.players[ownerIdx] : undefined;
    const ownerColor = owner ? getDisplayPlayerColor(ownerIdx, owner.color) : '';
    cell.style.borderBottom = owner ? `4px solid ${ownerColor}` : '';
    if (owner) {
      cell.style.setProperty?.('--owner-color', ownerColor);
      awningEl.dataset.seatPattern = String(ownerIdx % 8);
      ownerTagEl.hidden = false;
      ownerTagEl.textContent = `P${ownerIdx + 1}`;
      ownerTagEl.style.backgroundColor = ownerColor;
      ownerTagEl.style.color = getContrastInk(ownerColor);
    } else {
      cell.style.removeProperty?.('--owner-color');
      delete awningEl.dataset.seatPattern;
      ownerTagEl.hidden = true;
      ownerTagEl.textContent = '';
      ownerTagEl.style.backgroundColor = '';
      ownerTagEl.style.color = '';
    }
    if (content.accent) cell.style.setProperty?.('--cat-accent', content.accent);
    else cell.style.removeProperty?.('--cat-accent');

    awningEl.hidden = !content.isOwned;
    if (ref.lastIconId !== content.iconId) {
      iconEl.innerHTML = '';
      iconEl.appendChild(createStoreIconSvg(content.iconId));
      ref.lastIconId = content.iconId;
    }

    const pickBadgeText =
      pickTarget && tile.shopSlotId
        ? (pick!.getBadgeText?.(tile.shopSlotId, pickSelected) ??
          (pickSelected ? pick!.selectedBadgeText : pick!.badgeText))
        : null;
    const badge = pickSelected
      ? ['tile-badge badge-confirm', pickBadgeText!]
      : pickTarget
        ? ['tile-badge badge-pick', pickBadgeText!]
        : endTarget
          ? ['tile-badge badge-land', 'LAND']
          : nextOpt
            ? ['tile-badge badge-step', nextOpt.direction ? nextOpt.direction.toUpperCase() : 'STEP']
            : content.isClosed
              ? ['tile-badge badge-closed', 'CLOSED']
              : null;
    badgeEl.hidden = !badge;
    badgeEl.title = content.isClosed && content.closedTooltip ? content.closedTooltip : '';
    if (badge) { badgeEl.className = badge[0]!; badgeEl.textContent = badge[1]!; }

    nameTextEl.textContent = content.name;
    nameEl.title = content.name;
    if (content.priceDisplay) {
      statsEl.textContent = '';
      if (content.statsPrefix) {
        statsEl.appendChild(document.createTextNode(content.statsPrefix));
      }
      appendFormattedPrice(
        statsEl,
        content.priceDisplay.price,
        content.priceDisplay.originalPrice,
        content.priceDisplay.suffix ?? ''
      );
    } else {
      setMoneyText(statsEl, content.stats ?? '');
    }
    statsEl.title = content.statsTooltip ?? '';
    statsEl.hidden = !content.stats;
    updateShopShelf(shelfEl, content.shop);
    saleTagEl.hidden = !showSaleTag;
    salePctEl.textContent = showSaleTag ? globalSaleText : '';
    shutterEl.textContent = content.isClosed ? `CLOSED (${content.closedRounds} rd)` : 'CLOSED';
    shutterEl.title = content.closedTooltip ?? '';
  }
}
