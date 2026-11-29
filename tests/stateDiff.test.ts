import { describe, expect, it } from 'vitest';
import { applyAction, createInitialGameState } from '../src/engine/state';
import type { GameState } from '../src/engine/types';
import { diffGameStates } from '../src/ui/stateDiff';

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
