import type { AvatarSpec } from '../config/avatarTypes';
import type { SignatureStoreSpec } from '../config/signatureStore';
import type { WalkSoundStyle } from '../config/walkSounds';
import type {
  BankRewardDef,
  BankRewardEffect,
  BankTargetKind,
  DeliverMode,
  ElevatorLockState,
  EventCardDef,
  EventEffect,
  EventScope,
  EventStorePrompt,
  GlobalSaleState,
  TimedEffectWindow,
} from './effectTypes';

import type {
  AssetHistorySnapshot,
  PlayerMatchStats,
  WinReason,
} from './matchStats';

export type {
  AssetHistorySnapshot,
  BankRewardDef,
  BankRewardEffect,
  BankTargetKind,
  DeliverMode,
  ElevatorLockState,
  EventCardDef,
  EventEffect,
  EventScope,
  EventStorePrompt,
  GlobalSaleState,
  PlayerMatchStats,
  TimedEffectWindow,
  WinReason,
};

export type TileType = 'shop' | 'bank' | 'elevator' | 'escalator';
export type HorizontalDir = 'left' | 'right';
export type VerticalDir = 'up' | 'down';

export interface EscalatorExit {
  targetTileId: string;
  exitHorizontalDir: HorizontalDir;
}

export interface EscalatorLink {
  targetTileId: string;
  exitHorizontalDir: HorizontalDir;
  /** Optional entry-direction exits for pass-through center escalators (Stages 1, 4, 5). */
  byEntryDir?: Partial<Record<HorizontalDir, EscalatorExit>>;
  /** Applied when hitting top/bottom floor edge to reverse loop direction */
  nextVerticalDir?: VerticalDir;
}

export interface TileNeighbors {
  left?: string;
  right?: string;
  up?: EscalatorLink;
  down?: EscalatorLink;
}

export interface Tile {
  id: string;
  floor: number; // 1 = bottom, 2 = middle, 3 = top
  col: number;   // 0-indexed grid column
  type: TileType;
  segmentId?: string;
  shopSlotId?: string;
  elevatorShaft?: number;
  neighbors: TileNeighbors;
}

export interface ItemDef {
  id: string;
  name: string;
  wholesaleCost: number;
  retailPrice: number;
  tier: 1 | 2 | 3 | 4;
  cashbackChance: number;
}

export interface StoreTypeDef {
  id: string;
  name: string;
  emptyBaseCost: number;
  baseOpenCost: number;
  segmentPool: string;
  items: ItemDef[];
}

export interface Shop {
  id: string;
  tileId: string;
  segmentId: string;
  ownerId: string | null;
  storeTypeId: string | null;
  signatureOwnerId?: string | null;
  level: 1 | 2 | 3 | 4;
  stock: Record<string, number>; // itemId -> quantity
  closedWindow: TimedEffectWindow | null;
}

export type PencilOverrideMode = 'normal' | 'ones_twos' | 'event_only' | 'slow';

export interface Player {
  id: string;
  name: string;
  color: string;
  avatar?: AvatarSpec;
  signatureStore?: SignatureStoreSpec;
  cash: number;
  points: number;
  tileId: string;
  horizontalDir: HorizontalDir | null;
  verticalDir: VerticalDir | null;
  stepsSincePayday: number;
  bankVisits: number;
  blockDeliveryWindow: TimedEffectWindow | null;
  blockNewStoreWindow: TimedEffectWindow | null;
  pencilMode: PencilOverrideMode;
  pencilWindow: TimedEffectWindow | null;
  doubleNextPayday: boolean;
  skipNextPayday: boolean;
  doublePriceWindow: TimedEffectWindow | null;
  unlockDirNextTurn: boolean;
  reverseDirNextTurn: boolean;
  chirpSandals: boolean;
  equippedWalkSound?: WalkSoundStyle;
  equippedWalkSounds?: WalkSoundStyle[];
  isBankrupt: boolean;
  bankruptTurn?: number;
  isBot: boolean;
}

export type TurnPhase =
  | 'ROLL_PENCIL'
  | 'CHOOSE_DIRECTION'
  | 'STEPPING'
  | 'ESCALATOR_RIDE'
  | 'ESCALATOR_UNDO'
  | 'EVENT_PICK'
  | 'EVENT_PICK_STORE'
  | 'EVENT_SHOES_CHOICE'
  | 'BANK_MENU'
  | 'SHOP_BUY_RIVAL'
  | 'SHOP_BUY_SLOT'
  | 'SHOP_DELIVER'
  | 'ELEVATOR_PROMPT'
  | 'LIQUIDATE_ASSETS'
  | 'GAME_OVER';

export interface MatchConfig {
  targetAssets: number;
  startingCash: number;
  bankruptLimit: number;
  finishRoundOnWin: boolean;
  showMonthPopup?: boolean;
  startingPlayer?: 'random' | number;
}

export interface PurchaseReceipt {
  receiptId?: number;
  buyerId: string;
  ownerId: string;
  shopId: string;
  tileId: string;
  storeName: string;
  itemName?: string;
  grossPaid: number;
  pointsAwarded?: number;
  cashbackCount: number;
  cashbackRefund: number;
  refundedItemNames: string[];
}

export type PencilFace = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 'E';

export interface MoveSnapshot {
  tileId: string;
  horizontalDir: HorizontalDir | null;
  verticalDir: VerticalDir | null;
  stepsSincePayday: number;
  remainingSteps: number;
  hadBranchChoice: boolean;
  phase: 'CHOOSE_DIRECTION' | 'STEPPING';
  viaEscalatorTileId?: string;
  stepCost?: number;
  rodeEscalator?: boolean;
}

export interface GameState {
  seed: number;
  mapId: string;
  turnNumber: number;
  month: number;       // 0..11 (0 = April .. 11 = March)
  year: number;        // 1-based fiscal year (increments on April wrap)
  totalMonths: number; // 0-based total completed rounds/months (= (year - 1) * 12 + month)
  roundStartPlayerIndex: number;
  activePlayerIndex: number;
  phase: TurnPhase;
  lastRoll: PencilFace | null;
  remainingSteps: number;
  hadBranchChoiceThisTurn: boolean;
  moveHistory: MoveSnapshot[];
  pendingUndoSnapshot: MoveSnapshot | null;
  pendingPostBankPhase: TurnPhase | null;
  pendingBankRefundPts: number;
  deliverMode: DeliverMode | null;
  deliverTargetPlayerId?: string | null;
  deliverPreferredShopId: string | null;
  deliveredShopIdsThisTurn: string[];
  rivalItemsBoughtThisTurn?: number;
  eventChoices: string[];
  revealedEventSlot: number | null;
  eventStorePrompt: EventStorePrompt | null;
  globalSale: GlobalSaleState | null;
  elevatorLock: ElevatorLockState | null;
  config: MatchConfig;
  players: Player[];
  tiles: Record<string, Tile>;
  shops: Record<string, Shop>;
  segmentPools: Record<string, string[]>;
  lastPurchaseReceipt?: PurchaseReceipt | null;
  debugGuaranteedCashback?: boolean;
  winnerId: string | null;
  winnerIds?: string[];
  winReason?: WinReason | null;
  assetHistory?: AssetHistorySnapshot[];
  matchStats?: Record<string, Partial<PlayerMatchStats>>;
  log: string[];
}
