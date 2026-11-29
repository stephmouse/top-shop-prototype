import { describe, expect, it } from 'vitest';
import { STORE_TYPES } from '../src/config/balance';
import { getEffectiveItemRetailPrice, getPreSaleItemRetailPrice } from '../src/engine/helpers';
import { applyAction, createInitialGameState } from '../src/engine/state';
import { createTimedWindow } from '../src/engine/timedEffects';
import { formatTileContent } from '../src/ui/storeTileView';

const PLAYERS = [{ name: 'Alice' }, { name: 'Bob' }];

describe('global sale price display & cashback parity', () => {
  it('computes pre-sale and sale retail prices both with and without 2x store prices', () => {
    const base = createInitialGameState(PLAYERS, { startingCash: 3000, startingPlayer: 0 }, 10, 'stage_0');
    const wax = STORE_TYPES.auto_parts!.items[0]!; // wholesaleCost 64 -> retailPrice 128
    expect(wax.retailPrice).toBe(128);

    expect(getPreSaleItemRetailPrice(base, wax, base.players[1]!.id)).toBe(128);
    expect(getEffectiveItemRetailPrice(base, wax, base.players[1]!.id)).toBe(128);

    const springSale = {
      ...base,
      globalSale: {
        label: 'Spring Sale',
        priceMultiplier: 0.5,
        timer: createTimedWindow(base, 1, base.players[0]!.id),
      },
    };
    expect(getPreSaleItemRetailPrice(springSale, wax, base.players[1]!.id)).toBe(128);
    expect(getEffectiveItemRetailPrice(springSale, wax, base.players[1]!.id)).toBe(64);

    const withDouble = {
      ...springSale,
      players: springSale.players.map((p, idx) =>
        idx === 1 ? { ...p, doublePriceWindow: createTimedWindow(springSale, 2, p.id) } : p
      ),
    };
    expect(getPreSaleItemRetailPrice(withDouble, wax, base.players[1]!.id)).toBe(256);
    expect(getEffectiveItemRetailPrice(withDouble, wax, base.players[1]!.id)).toBe(128);
  });

  it('populates priceDisplay.originalPrice and discounted price on shop tiles during a global sale', () => {
    const base = createInitialGameState(PLAYERS, { startingCash: 3000, startingPlayer: 0 }, 11, 'stage_0');
    const shop = Object.values(base.shops)[0]!;
    const tile = base.tiles[shop.tileId]!;
    const wax = STORE_TYPES.auto_parts!.items[0]!;

    const stockedState = {
      ...base,
      shops: {
        ...base.shops,
        [shop.id]: {
          ...shop,
          ownerId: base.players[1]!.id,
          storeTypeId: 'auto_parts',
          level: 1 as const,
          stock: { [wax.id]: 1 },
        },
      },
    };

    const normalContent = formatTileContent(stockedState, tile, false);
    expect(normalContent.priceDisplay).toEqual({ price: 128 });

    const saleState = {
      ...stockedState,
      globalSale: {
        label: 'Spring Sale',
        priceMultiplier: 0.5,
        timer: createTimedWindow(stockedState, 1, stockedState.players[0]!.id),
      },
    };
    const saleContent = formatTileContent(saleState, tile, false);
    expect(saleContent.statsPrefix).toBe('L1 · 1/3 · ');
    expect(saleContent.priceDisplay).toEqual({ price: 64, originalPrice: 128 });

    const doubleSaleState = {
      ...saleState,
      players: saleState.players.map((p, idx) =>
        idx === 1 ? { ...p, doublePriceWindow: createTimedWindow(saleState, 2, p.id) } : p
      ),
    };
    const doubleSaleContent = formatTileContent(doubleSaleState, tile, false);
    expect(doubleSaleContent.priceDisplay).toEqual({
      price: 128,
      originalPrice: 256,
      suffix: '×2',
    });
  });

  it('pays 2x the sale price paid when Cash Back triggers during a global sale', () => {
    const base = createInitialGameState(PLAYERS, { startingCash: 3000, startingPlayer: 0 }, 12, 'stage_0');
    const shop = Object.values(base.shops)[0]!;
    const wax = STORE_TYPES.auto_parts!.items[0]!; // retailPrice 128 -> 64 at 50% off

    const ready = {
      ...base,
      phase: 'SHOP_BUY_RIVAL' as const,
      debugGuaranteedCashback: true,
      globalSale: {
        label: 'Spring Sale',
        priceMultiplier: 0.5,
        timer: createTimedWindow(base, 1, base.players[0]!.id),
      },
      players: base.players.map((p, idx) => (idx === 0 ? { ...p, tileId: shop.tileId } : p)),
      shops: {
        ...base.shops,
        [shop.id]: {
          ...shop,
          ownerId: base.players[1]!.id,
          storeTypeId: 'auto_parts',
          level: 1 as const,
          stock: { [wax.id]: 1 },
        },
      },
    };

    const next = applyAction(ready, { type: 'BUY_RIVAL_ITEMS', itemIds: [wax.id] });
    expect(next.lastPurchaseReceipt?.grossPaid).toBe(64);
    expect(next.lastPurchaseReceipt?.cashbackRefund).toBe(128);
    expect(next.players[0]!.cash).toBe(3064); // 3000 - 64 + 128
    expect(next.players[1]!.cash).toBe(2936); // 3000 + 64 - 128
  });
});
