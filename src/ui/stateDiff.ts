import { getPlayerWalkSounds } from '../config/walkSounds';
import type { WalkSoundStyle } from '../config/walkSounds';
import type { GameState, PurchaseReceipt, Shop } from '../engine/types';

export const STEP_DURATION_MS = 200;
export const ESCALATOR_DWELL_MS = 260;
export const ELEVATOR_SAME_FLOOR_DURATION_MS = 460;

export function getMoveDurationMs(kind: 'step' | 'escalator' | 'elevator', floorDelta: number): number {
  if (kind === 'escalator') return floorDelta >= 2 ? 540 : 440;
  if (kind === 'elevator') return 420 + Math.max(1, floorDelta) * 100;
  return STEP_DURATION_MS;
}

export type VisualEvent =
  | {
      type: 'player_moved';
      playerId: string;
      fromTileId: string;
      toTileId: string;
      kind: 'step' | 'escalator' | 'elevator';
      floorDelta?: number;
      verticalSign?: -1 | 0 | 1;
      sameFloor?: boolean;
      durationMs?: number;
      chirp?: boolean;
      walkSound?: WalkSoundStyle;
      walkSounds?: WalkSoundStyle[];
    }
  | { type: 'bank_payday'; playerId: string; tileId: string; isExact: boolean }
  | { type: 'cash_delta'; playerId: string; tileId: string; amount: number; reason: 'payday' | 'gain' | 'loss'; isHurt: boolean; isActive: boolean }
  | { type: 'points_delta'; playerId: string; tileId: string; amount: number }
  | { type: 'chirp_equipped'; playerId: string; tileId: string; walkSound?: WalkSoundStyle }
  | { type: 'shop_changed'; shopId: string; tileId: string; kind: 'opened' | 'buyout' | 'vacated' | 'upgraded' | 'closed' | 'restocked'; addedCount?: number }
  | { type: 'liquidate_forced'; playerId: string; tileId: string }
  | {
      type: 'cashback_triggered';
      buyerId: string;
      buyerName: string;
      buyerTileId: string;
      ownerId: string;
      ownerName: string;
      ownerTileId: string;
      shopTileId: string;
      storeName: string;
      grossPaid: number;
      cashbackCount: number;
      cashbackRefund: number;
      refundedItemNames: string[];
    }
  | { type: 'month_changed'; month: number; year: number };

function sumStock(shop: Shop): number {
  let total = 0;
  for (const qty of Object.values(shop.stock)) total += qty;
  return total;
}

function jsonEq(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function stockEqual(a: Record<string, number>, b: Record<string, number>): boolean {
  if (a === b) return true;
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  for (const k of aKeys) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

/** Returns true when `next` differs from `prev` only in cosmetic player profile metadata (`name`, `color`, `avatar`, `signatureStore`). */
export function isCosmeticProfileOnlyChange(prev: GameState | null, next: GameState): boolean {
  if (!prev) return false;
  if (prev === next) return true;
  if (
    prev.mapId !== next.mapId ||
    prev.turnNumber !== next.turnNumber ||
    prev.month !== next.month ||
    prev.year !== next.year ||
    prev.totalMonths !== next.totalMonths ||
    prev.roundStartPlayerIndex !== next.roundStartPlayerIndex ||
    prev.activePlayerIndex !== next.activePlayerIndex ||
    prev.phase !== next.phase ||
    prev.lastRoll !== next.lastRoll ||
    prev.remainingSteps !== next.remainingSteps ||
    prev.hadBranchChoiceThisTurn !== next.hadBranchChoiceThisTurn ||
    prev.pendingPostBankPhase !== next.pendingPostBankPhase ||
    prev.pendingBankRefundPts !== next.pendingBankRefundPts ||
    prev.deliverMode !== next.deliverMode ||
    prev.deliverTargetPlayerId !== next.deliverTargetPlayerId ||
    prev.deliverPreferredShopId !== next.deliverPreferredShopId ||
    prev.rivalItemsBoughtThisTurn !== next.rivalItemsBoughtThisTurn ||
    prev.revealedEventSlot !== next.revealedEventSlot ||
    prev.debugGuaranteedCashback !== next.debugGuaranteedCashback ||
    prev.winnerId !== next.winnerId ||
    prev.winReason !== next.winReason ||
    prev.moveHistory.length !== next.moveHistory.length ||
    prev.deliveredShopIdsThisTurn.length !== next.deliveredShopIdsThisTurn.length ||
    prev.eventChoices.length !== next.eventChoices.length ||
    prev.log.length !== next.log.length
  ) {
    return false;
  }

  if (
    !jsonEq(prev.moveHistory, next.moveHistory) ||
    !jsonEq(prev.pendingUndoSnapshot, next.pendingUndoSnapshot) ||
    !jsonEq(prev.eventChoices, next.eventChoices) ||
    !jsonEq(prev.deliveredShopIdsThisTurn, next.deliveredShopIdsThisTurn) ||
    !jsonEq(prev.eventStorePrompt, next.eventStorePrompt) ||
    !jsonEq(prev.globalSale, next.globalSale) ||
    !jsonEq(prev.elevatorLock, next.elevatorLock) ||
    !jsonEq(prev.lastPurchaseReceipt, next.lastPurchaseReceipt) ||
    !jsonEq(prev.winnerIds, next.winnerIds) ||
    !jsonEq(prev.config, next.config)
  ) {
    return false;
  }

  if (prev.shops !== next.shops) {
    const prevShopKeys = Object.keys(prev.shops);
    if (prevShopKeys.length !== Object.keys(next.shops).length) return false;
    for (const shopId of prevShopKeys) {
      const ps = prev.shops[shopId];
      const ns = next.shops[shopId];
      if (!ps || !ns) return false;
      if (ps === ns) continue;
      if (
        ps.ownerId !== ns.ownerId ||
        ps.storeTypeId !== ns.storeTypeId ||
        ps.signatureOwnerId !== ns.signatureOwnerId ||
        ps.level !== ns.level ||
        !jsonEq(ps.closedWindow, ns.closedWindow) ||
        !stockEqual(ps.stock, ns.stock)
      ) {
        return false;
      }
    }
  }

  if (prev.players.length !== next.players.length) return false;
  for (let i = 0; i < prev.players.length; i++) {
    const pp = prev.players[i];
    const np = next.players[i];
    if (!pp || !np) return false;
    if (pp === np) continue;
    if (
      pp.id !== np.id ||
      pp.cash !== np.cash ||
      pp.points !== np.points ||
      pp.tileId !== np.tileId ||
      pp.horizontalDir !== np.horizontalDir ||
      pp.verticalDir !== np.verticalDir ||
      pp.stepsSincePayday !== np.stepsSincePayday ||
      pp.bankVisits !== np.bankVisits ||
      !jsonEq(pp.blockDeliveryWindow, np.blockDeliveryWindow) ||
      !jsonEq(pp.blockNewStoreWindow, np.blockNewStoreWindow) ||
      pp.pencilMode !== np.pencilMode ||
      !jsonEq(pp.pencilWindow, np.pencilWindow) ||
      pp.doubleNextPayday !== np.doubleNextPayday ||
      pp.skipNextPayday !== np.skipNextPayday ||
      !jsonEq(pp.doublePriceWindow, np.doublePriceWindow) ||
      pp.unlockDirNextTurn !== np.unlockDirNextTurn ||
      pp.reverseDirNextTurn !== np.reverseDirNextTurn ||
      pp.chirpSandals !== np.chirpSandals ||
      pp.equippedWalkSound !== np.equippedWalkSound ||
      !jsonEq(pp.equippedWalkSounds, np.equippedWalkSounds) ||
      pp.isBankrupt !== np.isBankrupt ||
      pp.bankruptTurn !== np.bankruptTurn ||
      pp.isBot !== np.isBot
    ) {
      return false;
    }
  }

  return true;
}

function classifyMoveKind(prev: GameState, fromTileId: string): 'step' | 'escalator' | 'elevator' {
  if (prev.phase === 'ESCALATOR_RIDE' || prev.phase === 'ESCALATOR_UNDO') return 'escalator';
  if (prev.phase === 'CHOOSE_DIRECTION' && prev.tiles[fromTileId]?.type === 'escalator') return 'escalator';
  if (prev.phase === 'ELEVATOR_PROMPT' || prev.phase === 'BANK_MENU') return 'elevator';
  return 'step';
}

/** Returns the purchase receipt only on the transition where a new Cash Back proc actually occurred. */
export function getTriggeredCashbackReceipt(
  prev: GameState | null,
  next: GameState
): PurchaseReceipt | null {
  if (!prev || prev.phase !== 'SHOP_BUY_RIVAL') return null;
  const receipt = next.lastPurchaseReceipt;
  if (!receipt || receipt.cashbackCount <= 0) return null;
  const prevReceipt = prev.lastPurchaseReceipt;
  if (receipt.receiptId !== undefined) {
    return receipt.receiptId !== prevReceipt?.receiptId ? receipt : null;
  }
  const buyerDelta =
    (next.matchStats?.[receipt.buyerId]?.itemsBought ?? 0) -
    (prev.matchStats?.[receipt.buyerId]?.itemsBought ?? 0);
  return buyerDelta > 0 ? receipt : null;
}

export function diffGameStates(prev: GameState | null, next: GameState): VisualEvent[] {
  if (!prev || prev === next) return [];
  if (prev.mapId !== next.mapId || prev.players.length !== next.players.length) return [];
  if (next.turnNumber < prev.turnNumber) return [];

  const events: VisualEvent[] = [];
  const canHurt = prev.phase === 'SHOP_BUY_RIVAL' || prev.phase === 'EVENT_PICK' || prev.phase === 'BANK_MENU';
  const cashbackReceipt = getTriggeredCashbackReceipt(prev, next);

  for (let i = 0; i < next.players.length; i++) {
    const pp = prev.players[i];
    const np = next.players[i];
    if (!pp || !np) continue;

    if (np.tileId !== pp.tileId) {
      const kind = classifyMoveKind(prev, pp.tileId);
      const fromFloor = prev.tiles[pp.tileId]?.floor ?? 1;
      const toFloor = next.tiles[np.tileId]?.floor ?? 1;
      const floorDelta = Math.abs(toFloor - fromFloor);
      const verticalSign: -1 | 0 | 1 = toFloor > fromFloor ? 1 : toFloor < fromFloor ? -1 : 0;
      const npSounds = getPlayerWalkSounds(np);
      events.push({
        type: 'player_moved',
        playerId: np.id,
        fromTileId: pp.tileId,
        toTileId: np.tileId,
        kind,
        floorDelta,
        verticalSign,
        durationMs: getMoveDurationMs(kind, floorDelta),
        ...(npSounds.length > 0
          ? { chirp: true, walkSound: npSounds[0], walkSounds: npSounds }
          : {}),
      });
    } else if (
      prev.phase === 'ELEVATOR_PROMPT' &&
      (next.matchStats?.[np.id]?.elevatorsRidden ?? 0) > (prev.matchStats?.[pp.id]?.elevatorsRidden ?? 0)
    ) {
      events.push({
        type: 'player_moved',
        playerId: np.id,
        fromTileId: pp.tileId,
        toTileId: np.tileId,
        kind: 'elevator',
        floorDelta: 0,
        verticalSign: 0,
        sameFloor: true,
        durationMs: ELEVATOR_SAME_FLOOR_DURATION_MS,
      });
    }

    const paydayTriggered = np.bankVisits > pp.bankVisits;
    if (paydayTriggered) {
      const tileType = next.tiles[np.tileId]?.type;
      events.push({
        type: 'bank_payday',
        playerId: np.id,
        tileId: np.tileId,
        isExact: tileType === 'bank' && next.pendingPostBankPhase === null,
      });
    }

    const cashDiff = np.cash - pp.cash;
    const suppressedByCashback =
      cashbackReceipt && (np.id === cashbackReceipt.buyerId || np.id === cashbackReceipt.ownerId);
    if (cashDiff !== 0 && !suppressedByCashback) {
      events.push({
        type: 'cash_delta',
        playerId: np.id,
        tileId: np.tileId,
        amount: cashDiff,
        reason: paydayTriggered && cashDiff > 0 ? 'payday' : cashDiff > 0 ? 'gain' : 'loss',
        isHurt: cashDiff < 0 && canHurt,
        isActive: i === prev.activePlayerIndex,
      });
    }

    const ptsDiff = np.points - pp.points;
    if (ptsDiff !== 0) {
      events.push({ type: 'points_delta', playerId: np.id, tileId: np.tileId, amount: ptsDiff });
    }
    const prevSounds = getPlayerWalkSounds(pp);
    const nextSounds = getPlayerWalkSounds(np);
    if (nextSounds.length > 0 && nextSounds.join(',') !== prevSounds.join(',')) {
      const newest = nextSounds.find((s, idx) => prevSounds[idx] !== s) ?? nextSounds[nextSounds.length - 1]!;
      events.push({ type: 'chirp_equipped', playerId: np.id, tileId: np.tileId, walkSound: newest });
    }
  }

  for (const [shopId, ns] of Object.entries(next.shops)) {
    const ps = prev.shops[shopId];
    if (!ps) continue;

    if (!ps.ownerId && ns.ownerId) {
      events.push({ type: 'shop_changed', shopId, tileId: ns.tileId, kind: 'opened' });
    } else if (ps.ownerId && !ns.ownerId) {
      events.push({ type: 'shop_changed', shopId, tileId: ns.tileId, kind: 'vacated' });
    } else if (ps.ownerId && ns.ownerId && ps.ownerId !== ns.ownerId) {
      events.push({ type: 'shop_changed', shopId, tileId: ns.tileId, kind: 'buyout' });
    } else if (ns.ownerId && ns.level > ps.level) {
      events.push({ type: 'shop_changed', shopId, tileId: ns.tileId, kind: 'upgraded' });
    } else if ((ns.closedWindow?.expiresAt ?? -1) > (ps.closedWindow?.expiresAt ?? -1)) {
      events.push({ type: 'shop_changed', shopId, tileId: ns.tileId, kind: 'closed' });
    } else if (ns.ownerId) {
      const addedCount = sumStock(ns) - sumStock(ps);
      if (addedCount > 0) {
        events.push({ type: 'shop_changed', shopId, tileId: ns.tileId, kind: 'restocked', addedCount });
      }
    }
  }

  if (prev.phase !== 'LIQUIDATE_ASSETS' && next.phase === 'LIQUIDATE_ASSETS') {
    const active = next.players[next.activePlayerIndex];
    if (active) {
      events.push({ type: 'liquidate_forced', playerId: active.id, tileId: active.tileId });
    }
  }

  if (cashbackReceipt) {
    const buyer = next.players.find((p) => p.id === cashbackReceipt.buyerId);
    const owner = next.players.find((p) => p.id === cashbackReceipt.ownerId);
    if (buyer && owner) {
      events.push({
        type: 'cashback_triggered',
        buyerId: buyer.id,
        buyerName: buyer.name,
        buyerTileId: buyer.tileId,
        ownerId: owner.id,
        ownerName: owner.name,
        ownerTileId: owner.tileId,
        shopTileId: cashbackReceipt.tileId,
        storeName: cashbackReceipt.storeName,
        grossPaid: cashbackReceipt.grossPaid,
        cashbackCount: cashbackReceipt.cashbackCount,
        cashbackRefund: cashbackReceipt.cashbackRefund,
        refundedItemNames: cashbackReceipt.refundedItemNames,
      });
    }
  }

  if (next.totalMonths > prev.totalMonths && next.config.showMonthPopup !== false && next.phase !== 'GAME_OVER') {
    events.push({ type: 'month_changed', month: next.month, year: next.year });
  }

  return events;
}
