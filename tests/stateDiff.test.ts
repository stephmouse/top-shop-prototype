import { describe, expect, it } from 'vitest';
import { STORE_TYPES } from '../src/config/balance';
import { applyAction, createInitialGameState } from '../src/engine/state';
import type { GameState } from '../src/engine/types';
import { diffGameStates, getTriggeredCashbackReceipt, isCosmeticProfileOnlyChange } from '../src/ui/stateDiff';

const PLAYERS = [{ name: 'Alice' }, { name: 'Bob' }];

function makeElevatorPromptState(seed: number): GameState {
  const base = createInitialGameState(PLAYERS, {}, seed, 'stage_0');
  return {
    ...base,
    phase: 'ELEVATOR_PROMPT',
    players: base.players.map((p, idx) =>
      idx === 0 ? { ...p, tileId: 'f2_c5', horizontalDir: 'right', verticalDir: 'up' } : p
    ),
  };
}

describe('diffGameStates elevator outcomes', () => {
  it('emits a floor-change elevator event when riding to another floor', () => {
    let diffSeed = -1;
    for (let s = 1; s <= 100; s++) {
      const next = applyAction(makeElevatorPromptState(s), { type: 'RESOLVE_ELEVATOR', ride: true });
      if (next.players[0]!.tileId !== 'f2_c5') {
        diffSeed = s;
        break;
      }
    }
    expect(diffSeed).toBeGreaterThan(0);

    const prev = makeElevatorPromptState(diffSeed);
    const next = applyAction(prev, { type: 'RESOLVE_ELEVATOR', ride: true });
    const events = diffGameStates(prev, next);
    const moved = events.find((e) => e.type === 'player_moved');

    expect(moved).toBeDefined();
    expect(moved?.type === 'player_moved' && moved.kind).toBe('elevator');
    expect(moved?.type === 'player_moved' && moved.sameFloor).toBeFalsy();
    expect(moved?.type === 'player_moved' && moved.floorDelta).toBeGreaterThanOrEqual(1);
  });

  it('emits a sameFloor elevator event when riding lands back on the same floor', () => {
    let sameSeed = -1;
    for (let s = 1; s <= 100; s++) {
      const next = applyAction(makeElevatorPromptState(s), { type: 'RESOLVE_ELEVATOR', ride: true });
      if (next.players[0]!.tileId === 'f2_c5') {
        sameSeed = s;
        break;
      }
    }
    expect(sameSeed).toBeGreaterThan(0);

    const prev = makeElevatorPromptState(sameSeed);
    const next = applyAction(prev, { type: 'RESOLVE_ELEVATOR', ride: true });
    const events = diffGameStates(prev, next);
    const moved = events.find((e) => e.type === 'player_moved');

    expect(moved).toBeDefined();
    if (moved?.type === 'player_moved') {
      expect(moved.kind).toBe('elevator');
      expect(moved.fromTileId).toBe('f2_c5');
      expect(moved.toTileId).toBe('f2_c5');
      expect(moved.floorDelta).toBe(0);
      expect(moved.verticalSign).toBe(0);
      expect(moved.sameFloor).toBe(true);
    }
  });

  it('emits no player_moved event when skipping the elevator', () => {
    const prev = makeElevatorPromptState(88);
    const next = applyAction(prev, { type: 'RESOLVE_ELEVATOR', ride: false });
    const events = diffGameStates(prev, next);
    expect(events.some((e) => e.type === 'player_moved')).toBe(false);
  });
});

describe('diffGameStates cashback deduplication', () => {
  it('emits cashback_triggered once per purchase receipt and ignores profile syncs or Leave Shop', () => {
    const base = createInitialGameState(PLAYERS, { startingCash: 3000, startingPlayer: 0 }, 21, 'stage_0');
    const shop = Object.values(base.shops)[0]!;
    const item = STORE_TYPES.bakery!.items[0]!;
    const shopReady: GameState = {
      ...base,
      phase: 'SHOP_BUY_RIVAL',
      debugGuaranteedCashback: true,
      players: base.players.map((p, idx) => (idx === 0 ? { ...p, tileId: shop.tileId } : p)),
      shops: {
        ...base.shops,
        [shop.id]: {
          ...shop,
          ownerId: 'p_2',
          storeTypeId: 'bakery',
          level: 1,
          stock: { [item.id]: 2 },
        },
      },
    };

    // Item 1 triggers Cash Back and keeps player in SHOP_BUY_RIVAL (1 item left on shelf).
    const afterBuy1 = applyAction(shopReady, { type: 'BUY_RIVAL_ITEMS', itemIds: [item.id] });
    expect(afterBuy1.phase).toBe('SHOP_BUY_RIVAL');
    expect(afterBuy1.lastPurchaseReceipt?.receiptId).toBe(1);
    expect(getTriggeredCashbackReceipt(shopReady, afterBuy1)?.receiptId).toBe(1);
    expect(diffGameStates(shopReady, afterBuy1).filter((e) => e.type === 'cashback_triggered')).toHaveLength(1);

    // Unrelated state sync (e.g. rival profile update) while still in SHOP_BUY_RIVAL must NOT replay Cash Back.
    const profileSync: GameState = {
      ...afterBuy1,
      players: afterBuy1.players.map((p, idx) => (idx === 1 ? { ...p, name: 'Bobby' } : p)),
    };
    expect(getTriggeredCashbackReceipt(afterBuy1, profileSync)).toBeNull();
    expect(diffGameStates(afterBuy1, profileSync).some((e) => e.type === 'cashback_triggered')).toBe(false);

    // Clicking Leave Shop (FINISH_RIVAL_SHOP) must NOT replay Item 1's Cash Back either.
    const afterLeave = applyAction(profileSync, { type: 'FINISH_RIVAL_SHOP' });
    expect(getTriggeredCashbackReceipt(profileSync, afterLeave)).toBeNull();
    expect(diffGameStates(profileSync, afterLeave).some((e) => e.type === 'cashback_triggered')).toBe(false);

    // Buying Item 2 with Cash Back does trigger a fresh cashback_triggered event.
    const beforeBuy2: GameState = { ...profileSync, shops: afterBuy1.shops };
    const afterBuy2 = applyAction(beforeBuy2, { type: 'BUY_RIVAL_ITEMS', itemIds: [item.id] });
    expect(afterBuy2.lastPurchaseReceipt?.receiptId).toBe(2);
    expect(getTriggeredCashbackReceipt(beforeBuy2, afterBuy2)?.receiptId).toBe(2);
    expect(diffGameStates(beforeBuy2, afterBuy2).filter((e) => e.type === 'cashback_triggered')).toHaveLength(1);
  });
});

describe('isCosmeticProfileOnlyChange', () => {
  it('returns true for cosmetic player metadata changes even across fresh cloned references', () => {
    const base = createInitialGameState(PLAYERS, {}, 17, 'stage_0');
    const clonedShops = Object.fromEntries(
      Object.entries(base.shops).map(([id, s]) => [id, { ...s, stock: { ...s.stock } }])
    );
    const profileUpdated: GameState = {
      ...base,
      config: { ...base.config },
      eventChoices: [...base.eventChoices],
      deliveredShopIdsThisTurn: [...base.deliveredShopIdsThisTurn],
      moveHistory: [...base.moveHistory],
      shops: clonedShops,
      players: base.players.map((p, idx) =>
        idx === 1
          ? {
              ...p,
              name: 'Bobby',
              color: '#e74c3c',
              signatureStore: {
                name: 'Bob Goods',
                iconId: 'sparkles',
                accent: '#facc15',
                itemNames: ['A', 'B', 'C', 'D', 'E', 'F'],
              },
            }
          : { ...p }
      ),
    };

    expect(isCosmeticProfileOnlyChange(base, profileUpdated)).toBe(true);
    expect(isCosmeticProfileOnlyChange(null, base)).toBe(false);
    expect(isCosmeticProfileOnlyChange(base, base)).toBe(true);
  });

  it('returns false when any gameplay field or shop state changes', () => {
    const base = createInitialGameState(PLAYERS, {}, 17, 'stage_0');
    const shop = Object.values(base.shops)[0]!;

    expect(isCosmeticProfileOnlyChange(base, { ...base, phase: 'STEPPING' })).toBe(false);
    expect(isCosmeticProfileOnlyChange(base, { ...base, remainingSteps: 4 })).toBe(false);
    expect(
      isCosmeticProfileOnlyChange(base, {
        ...base,
        players: base.players.map((p, idx) => (idx === 0 ? { ...p, cash: p.cash + 100 } : p)),
      })
    ).toBe(false);
    expect(
      isCosmeticProfileOnlyChange(base, {
        ...base,
        players: base.players.map((p, idx) => (idx === 0 ? { ...p, tileId: shop.tileId } : p)),
      })
    ).toBe(false);
    expect(
      isCosmeticProfileOnlyChange(base, {
        ...base,
        shops: { ...base.shops, [shop.id]: { ...shop, ownerId: 'p_1' } },
      })
    ).toBe(false);
    expect(
      isCosmeticProfileOnlyChange(base, {
        ...base,
        eventStorePrompt: { mode: 'buy_empty', multiplier: 1, forced: false },
      })
    ).toBe(false);
    expect(
      isCosmeticProfileOnlyChange(base, {
        ...base,
        players: [base.players[0]!],
      })
    ).toBe(false);
  });
});
