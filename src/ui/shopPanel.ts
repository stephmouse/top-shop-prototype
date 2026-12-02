import { SHOP_RULES, STORE_TYPES } from '../config/balance';
import { getPlayerSignatureSpec, getShopDisplayName, getShopItemDisplayName } from '../config/signatureStore';
import type { SignatureStoreSpec } from '../config/signatureStore';
import {
  computeBuyoutCosts,
  computeOpenCostForLevel,
  computeShopAssetValue,
  getActivePlayer,
  getEffectiveItemRetailPrice,
  getPreSaleItemRetailPrice,
  getTile,
} from '../engine/helpers';
import { computeResultingChainLevel, getAllowedStoreTypeIds, getSignatureOpenEligibility } from '../engine/shops';
import { formatTimedWindowEndpoint } from '../engine/timedEffects';
import type { GameState, ItemDef } from '../engine/types';
import { getLiquidateConfirmShopId, handleLiquidatePickClick } from './boardPickState';
import { createChoiceButton, decorateChoiceButton, makeChoiceHeaderRow, setLabelWithKbd } from './choiceUi';
import { formatShopLocation, renderDeliverPanel } from './deliverPanel';
import type { DispatchFn } from './deliverPanel';
import { setFormattedPrice, setMoneyText } from './moneyText';
import { getActiveThemePreferences, getDisplayPlayerColor } from './themeConfig';

export { renderDeliverPanel };

export function renderBuySlotPanel(
  container: HTMLElement,
  state: GameState,
  dispatch: DispatchFn,
  syncedSignatures?: Readonly<Record<string, SignatureStoreSpec>>
): void {
  const active = getActivePlayer(state);
  const tile = getTile(state, active.tileId);
  const shop = tile.shopSlotId ? state.shops[tile.shopSlotId] : undefined;
  if (!shop) return;

  const isBuyout = shop.ownerId !== null && shop.ownerId !== active.id;
  const activeSpec = getPlayerSignatureSpec(active.id, state.players, syncedSignatures);

  const list = document.createElement('div');
  list.className = 'card-list';
  container.appendChild(list);

  let confirmKey: string | null = null;

  const renderList = () => {
    list.innerHTML = '';

    const allowedIds = active.blockNewStoreWindow
      ? []
      : getAllowedStoreTypeIds(state, active.id, shop.segmentId, isBuyout ? shop.id : undefined);
    const resultingLevel = computeResultingChainLevel(state, shop.id, active.id);
    const levelTag = resultingLevel > 1 ? ` L${resultingLevel}` : '';
    const storeSort = getActiveThemePreferences().storeOpenSort;
    const sortedDefs = allowedIds
      .map((id) => STORE_TYPES[id])
      .filter((def): def is NonNullable<typeof def> => Boolean(def))
      .sort((a, b) => {
        const diff =
          computeOpenCostForLevel(a.id, resultingLevel) -
          computeOpenCostForLevel(b.id, resultingLevel);
        return storeSort === 'cheapest' ? diff : -diff;
      });

    const sigElig = active.blockNewStoreWindow
      ? { canOpenAsSignature: false, isExpandingSignature: false, highValueTypeId: null }
      : getSignatureOpenEligibility(
          state,
          active.id,
          shop.segmentId,
          isBuyout ? shop.id : undefined,
          Boolean(activeSpec?.name)
        );

    const entries: Array<{
      storeTypeId: string;
      asSignature: boolean;
      displayName: string;
      key: string;
      isSigChoice: boolean;
    }> = sortedDefs.map((def) => {
      const expandSig = sigElig.isExpandingSignature && Boolean(activeSpec?.name);
      return {
        storeTypeId: def.id,
        asSignature: expandSig,
        displayName: expandSig ? `★ ${activeSpec!.name}` : def.name,
        key: def.id,
        isSigChoice: expandSig,
      };
    });

    if (sigElig.canOpenAsSignature && sigElig.highValueTypeId && activeSpec?.name) {
      const hvDef = STORE_TYPES[sigElig.highValueTypeId];
      if (hvDef) {
        entries.push({
          storeTypeId: hvDef.id,
          asSignature: true,
          displayName: `★ ${activeSpec.name}`,
          key: `${hvDef.id}:sig`,
          isSigChoice: true,
        });
      }
    }

    const promptText = active.blockNewStoreWindow
      ? `This store can't be opened due to vandalism (${formatTimedWindowEndpoint(state, active.blockNewStoreWindow, 'Ends')}).`
      : entries.length === 0
        ? 'All store types in this segment are already claimed by rivals.'
        : isBuyout
          ? `Choose a store for buyout (click twice or press 1–${entries.length} then Space / Enter):`
          : `Choose a store to open (click twice or press 1–${entries.length} then Space / Enter):`;

    const noStoreChoices = Boolean(active.blockNewStoreWindow) || entries.length === 0;
    const skipBtn = createChoiceButton(
      'Do Not Open / Skip',
      () => {
        if (dispatch({ type: 'SKIP_SHOP_SLOT' }) !== false) confirmKey = null;
      },
      { primary: noStoreChoices, confirm: noStoreChoices, skip: true }
    );
    const { headerRow, promptEl } = makeChoiceHeaderRow([skipBtn], promptText);
    list.appendChild(headerRow);
    if (promptEl) list.appendChild(promptEl);

    entries.forEach((entry, idx) => {
      const buyout = isBuyout ? computeBuyoutCosts(shop, entry.storeTypeId, resultingLevel) : null;
      const openCost = buyout ? buyout.openCost : computeOpenCostForLevel(entry.storeTypeId, resultingLevel);
      const cost = buyout ? buyout.totalCost : openCost;
      const baseLabel = buyout
        ? `Buyout & Convert to ${entry.displayName}${levelTag} ($${cost} = $${buyout.rivalPayout} + $${openCost}, auto-stocks)`
        : sigElig.isExpandingSignature
          ? `Expand ${entry.displayName}${levelTag} ($${cost}, auto-stocks)`
          : entry.isSigChoice
            ? `Open as ${entry.displayName}${levelTag} ($${cost}, auto-stocks)`
            : `Open ${entry.displayName}${levelTag} ($${cost}, auto-stocks)`;
      const isConfirming = confirmKey === entry.key;
      const btn = createChoiceButton(
        isConfirming ? `Confirm? ${baseLabel}` : baseLabel,
        () => {
          if (confirmKey !== entry.key) {
            confirmKey = entry.key;
            renderList();
            return;
          }
          const ok = dispatch({
            type: isBuyout ? 'BUYOUT_SHOP' : 'OPEN_SHOP',
            storeTypeId: entry.storeTypeId,
            ...(entry.asSignature ? { asSignature: true } : {}),
          });
          if (ok !== false) confirmKey = null;
        },
        {
          hotkey: idx < 9 ? idx + 1 : undefined,
          primary: isConfirming,
          confirm: isConfirming,
          nav: true,
          disabled: active.cash < cost,
          accentColor: entry.isSigChoice ? activeSpec?.accent : undefined,
        }
      );
      if (entry.isSigChoice) btn.classList.add('is-signature-choice');
      list.appendChild(btn);
    });
  };

  renderList();
}

export function renderBuyRivalPanel(
  container: HTMLElement,
  state: GameState,
  dispatch: DispatchFn,
  syncedSignatures?: Readonly<Record<string, SignatureStoreSpec>>
): void {
  const active = getActivePlayer(state);
  const tile = getTile(state, active.tileId);
  const shop = tile.shopSlotId ? state.shops[tile.shopSlotId] : undefined;
  const def = shop?.storeTypeId ? STORE_TYPES[shop.storeTypeId] : undefined;
  if (!shop || !def) return;

  const list = document.createElement('div');
  list.className = 'card-list';

  interface ShelfSlot {
    slotIdx: number;
    item: ItemDef;
    price: number;
    originalPrice: number | null;
  }

  const rivalSort = getActiveThemePreferences().rivalBuySort;
  const sortedItems = [...def.items].sort((a, b) =>
    rivalSort === 'expensive' ? b.retailPrice - a.retailPrice : a.retailPrice - b.retailPrice
  );
  const slots: ShelfSlot[] = [];
  for (const item of sortedItems) {
    const qty = shop.stock[item.id] ?? 0;
    const preSalePrice = getPreSaleItemRetailPrice(state, item, shop.ownerId);
    const price = getEffectiveItemRetailPrice(state, item, shop.ownerId);
    const originalPrice = state.globalSale && price < preSalePrice ? preSalePrice : null;
    for (let k = 0; k < qty; k++) {
      slots.push({ slotIdx: slots.length, item, price, originalPrice });
    }
  }

  const boughtCount = state.rivalItemsBoughtThisTurn ?? 0;
  const receipt = state.lastPurchaseReceipt;

  let selectedSlotIdx: number | null = null;
  const summary = document.createElement('div');
  const grid = document.createElement('div');
  grid.className = 'rival-shelf-grid';

  const slotButtons: Array<{ btn: HTMLButtonElement; slot: ShelfSlot; statusEl: HTMLSpanElement }> = [];

  const refresh = () => {
    for (const { btn, slot, statusEl } of slotButtons) {
      const picked = slot.slotIdx === selectedSlotIdx;
      const cbPct = Math.round(slot.item.cashbackChance * 100);
      btn.classList.toggle('is-selected', picked);
      btn.classList.toggle('primary', picked);
      if (picked) {
        btn.dataset.choiceConfirm = 'true';
      } else {
        delete btn.dataset.choiceConfirm;
      }
      if (picked) {
        setLabelWithKbd(statusEl, 'Confirm Buy?', ' (Space / Enter)');
      } else {
        statusEl.textContent = `${cbPct}% chance for 2× Cash Back`;
      }
    }
    const stepText =
      boughtCount === 0
        ? `Item 1 of ${SHOP_RULES.maxItemsPerVisit} (Required)`
        : `Optional item ${boughtCount + 1} of ${SHOP_RULES.maxItemsPerVisit}`;
    const buyoutNote = slots.length === 1 ? ' · Clears store for buyout!' : '';
    summary.textContent = `Shelf: ${slots.length} item${slots.length === 1 ? '' : 's'} | ${stepText}${buyoutNote}`;
  };

  for (const slot of slots) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'rival-item-card';
    const cbPct = Math.round(slot.item.cashbackChance * 100);
    btn.title = `${cbPct}% chance to win 2× the item's price back from the owner`;
    const nameEl = document.createElement('span');
    nameEl.className = 'rival-item-name';
    nameEl.textContent = getShopItemDisplayName(shop, slot.item, state.players, syncedSignatures);
    const metaEl = document.createElement('span');
    metaEl.className = 'rival-item-meta';
    setFormattedPrice(metaEl, slot.price, slot.originalPrice);
    const statusEl = document.createElement('span');
    statusEl.className = 'rival-item-pick';
    btn.append(nameEl, metaEl, statusEl);
    decorateChoiceButton(btn, { hotkey: slot.slotIdx < 9 ? slot.slotIdx + 1 : undefined, nav: true });
    btn.addEventListener('click', () => {
      if (selectedSlotIdx === slot.slotIdx) {
        if (dispatch({ type: 'BUY_RIVAL_ITEMS', itemIds: [slot.item.id] }) !== false) {
          selectedSlotIdx = null;
          refresh();
        }
        return;
      }
      selectedSlotIdx = slot.slotIdx;
      refresh();
    });
    slotButtons.push({ btn, slot, statusEl });
    grid.appendChild(btn);
  }

  refresh();
  const cashbackNote = document.createElement('div');
  cashbackNote.className = 'rival-cashback-note';
  cashbackNote.textContent = "Cash Back = chance to win 2× the item's price back from the owner.";
  list.append(summary, cashbackNote, grid);
  if (boughtCount >= 1) {
    const actionsRow = document.createElement('div');
    actionsRow.className = 'rival-actions-row';
    actionsRow.appendChild(
      createChoiceButton('Leave Shop', () => dispatch({ type: 'FINISH_RIVAL_SHOP' }), { back: true, skip: true })
    );
    list.appendChild(actionsRow);
  }
  if (boughtCount > 0 && receipt?.shopId === shop.id) {
    const banner = document.createElement('div');
    const isCb = receipt.cashbackCount > 0;
    banner.className = `rival-purchase-banner${isCb ? ' is-cashback' : ''}`;
    const ptsText =
      receipt.pointsAwarded && receipt.pointsAwarded > 0
        ? `+${receipt.pointsAwarded} pt${receipt.pointsAwarded === 1 ? '' : 's'}`
        : 'No points';
    const cbText = isCb ? ` · 2× CASH BACK! +$${receipt.cashbackRefund}` : '';
    setMoneyText(banner, `Bought ${receipt.itemName ?? 'item'} (-$${receipt.grossPaid}) · ${ptsText}${cbText}`);
    list.appendChild(banner);
  }
  container.appendChild(list);
}

export function renderLiquidatePanel(
  container: HTMLElement,
  state: GameState,
  dispatch: DispatchFn,
  onUiChange?: () => void,
  onHoverShop?: (shopId: string | null) => void,
  syncedSignatures?: Readonly<Record<string, SignatureStoreSpec>>
): void {
  const active = getActivePlayer(state);
  const owned = Object.values(state.shops).filter((s) => s.ownerId === active.id);
  const list = document.createElement('div');
  list.className = 'card-list';
  container.appendChild(list);

  const render = () => {
    const notify = () => (onUiChange ? onUiChange() : render());
    list.innerHTML = '';

    const note = document.createElement('div');
    setMoneyText(
      note,
      `Negative cash ($${active.cash})! Sell stores until cash >= $0 (click twice or press 1–9 then Space / Enter):`
    );
    list.appendChild(note);

    const confirmId = getLiquidateConfirmShopId(state);
    owned.forEach((s, idx) => {
      const storeName = getShopDisplayName(s, state.players, syncedSignatures);
      const loc = formatShopLocation(state, s);
      const payout = Math.floor(computeShopAssetValue(s) * SHOP_RULES.sellLiquidationRate);
      const isConfirming = confirmId === s.id;
      const label = `Sell ${loc} ${storeName} L${s.level} (+$${payout})`;
      const btn = createChoiceButton(
        isConfirming ? `Confirm? ${label}` : label,
        () => {
          onHoverShop?.(null);
          handleLiquidatePickClick(state, s.id, dispatch, notify);
        },
        {
          hotkey: idx < 9 ? idx + 1 : undefined,
          shopId: s.id,
          onHoverShop,
          primary: isConfirming,
          confirm: isConfirming,
          nav: true,
          accentColor: getDisplayPlayerColor(state.players.indexOf(active), active.color),
        }
      );
      list.appendChild(btn);
    });
  };

  render();
}
