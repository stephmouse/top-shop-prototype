import { createStageMap, OFFICIAL_STAGES } from '../config/maps';
import type { BuiltMap, StageId } from '../config/maps';
import { redactStateForClient } from '../engine/actions';
import type { GameState } from '../engine/types';
import { isValidGameStateCore } from '../ui/stateValidation';

export type WireGameState = Omit<GameState, 'tiles' | 'segmentPools'>;

const stageMapCache = new Map<StageId, Pick<BuiltMap, 'tiles' | 'segmentPools'>>();

function isOfficialStageId(raw: unknown): raw is StageId {
  return typeof raw === 'string' && OFFICIAL_STAGES.some((s) => s.id === raw);
}

function getCachedStageGeometry(stageId: StageId): Pick<BuiltMap, 'tiles' | 'segmentPools'> {
  const cached = stageMapCache.get(stageId);
  if (cached) return cached;
  const { tiles, segmentPools } = createStageMap(stageId);
  const entry = { tiles, segmentPools };
  stageMapCache.set(stageId, entry);
  return entry;
}

function isRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}

export function packWireGameState(state: GameState): WireGameState {
  const redacted = redactStateForClient(state);
  if (redacted.phase !== 'GAME_OVER') {
    const {
      tiles: _tiles,
      segmentPools: _segmentPools,
      matchStats: _matchStats,
      assetHistory: _assetHistory,
      winReason: _winReason,
      ...wire
    } = redacted;
    return wire;
  }
  const { tiles: _tiles, segmentPools: _segmentPools, ...wire } = redacted;
  return wire;
}

export function hydrateWireGameState(wire: WireGameState): GameState | null {
  if (!isOfficialStageId(wire.mapId)) return null;
  const { tiles, segmentPools } = getCachedStageGeometry(wire.mapId);
  if (
    !Array.isArray(wire.players) ||
    !wire.players.every((p) => p && typeof p.tileId === 'string' && Object.prototype.hasOwnProperty.call(tiles, p.tileId))
  ) {
    return null;
  }
  return { ...wire, tiles, segmentPools };
}

export function isValidWireGameState(raw: unknown): raw is WireGameState {
  if (!isRecord(raw) || !isOfficialStageId(raw.mapId)) return false;
  const { tiles } = getCachedStageGeometry(raw.mapId);
  return isValidGameStateCore(raw, tiles);
}
