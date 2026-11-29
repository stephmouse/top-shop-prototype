import { describe, expect, it } from 'vitest';
import { createInitialGameState } from '../src/engine/state';
import { createTimedWindow } from '../src/engine/timedEffects';
import { collectStatusChips } from '../src/ui/playerCardMeta';

const PLAYERS = [{ name: 'Alice' }, { name: 'Bob' }, { name: 'Carol' }];

describe('collectStatusChips', () => {
  it('renders readable player-card chips for movement, payday, store, and pencil modifiers', () => {
    const base = createInitialGameState(PLAYERS, { startingCash: 2000, startingPlayer: 0 }, 1, 'stage_0');
    const state = {
      ...base,
      players: base.players.map((p, idx) =>
        idx === 0
          ? {
              ...p,
              horizontalDir: 'right' as const,
              verticalDir: 'up' as const,
              doubleNextPayday: true,
              doublePriceWindow: createTimedWindow(base, 2, p.id),
              pencilMode: 'slow' as const,
              pencilWindow: createTimedWindow(base, 1, p.id),
            }
          : idx === 1
            ? {
                ...p,
                skipNextPayday: true,
                blockDeliveryWindow: createTimedWindow(base, 2, base.players[0]!.id),
                blockNewStoreWindow: createTimedWindow(base, 1, base.players[0]!.id),
                pencilMode: 'ones_twos' as const,
                pencilWindow: createTimedWindow(base, 2, base.players[0]!.id),
              }
            : {
                ...p,
                pencilMode: 'event_only' as const,
                pencilWindow: createTimedWindow(base, 1, base.players[0]!.id),
              }
      ),
    };

    const aliceChips = collectStatusChips(state, state.players[0]!, 2);
    expect(aliceChips.map((c) => c.text)).toEqual([
      'Move → ↑',
      '2 stores',
      '2× Next Payday',
      '2× Store Prices (2 rounds)',
      'Slow Pencil (1 round)',
    ]);
    expect(aliceChips[0]!.title).toBe('Movement direction: Right / Up');

    const bobChips = collectStatusChips(state, state.players[1]!, 1);
    expect(bobChips.map((c) => c.text)).toEqual([
      'Move ? ?',
      '1 store',
      'Skip Next Payday',
      'Pencil: 1 & 2 Only (2 rounds)',
      'No Deliveries (2 rounds)',
      'No New Stores (1 round)',
    ]);

    const carolChips = collectStatusChips(state, state.players[2]!, 0);
    expect(carolChips.some((c) => c.text === 'Pencil: Events Only (1 round)')).toBe(true);
  });

  it('shows VIP Elevator for the VIP, No Elevator for rivals, and hides lock chips for bankrupt players', () => {
    const base = createInitialGameState(PLAYERS, { startingCash: 2000, startingPlayer: 0 }, 2, 'stage_0');
    const state = {
      ...base,
      players: base.players.map((p, idx) => (idx === 2 ? { ...p, isBankrupt: true } : p)),
      elevatorLock: {
        timer: createTimedWindow(base, 1, base.players[0]!.id),
        onlyPlayerId: base.players[0]!.id,
        blockedPlayerId: null,
      },
    };

    const vipChip = collectStatusChips(state, state.players[0]!, 0).find((c) =>
      c.text.startsWith('VIP Elevator')
    );
    expect(vipChip).toEqual({
      text: 'VIP Elevator (1 round)',
      variant: 'buff',
      title: expect.stringContaining('Only Alice can use elevators'),
    });

    const rivalChip = collectStatusChips(state, state.players[1]!, 0).find((c) =>
      c.text.startsWith('No Elevator')
    );
    expect(rivalChip).toEqual({
      text: 'No Elevator (1 round)',
      variant: 'debuff',
      title: expect.stringContaining('VIP Elevator (Alice only)'),
    });

    const bankruptElevatorChip = collectStatusChips(state, state.players[2]!, 0).find((c) =>
      c.text.includes('Elevator')
    );
    expect(bankruptElevatorChip).toBeUndefined();
  });

  it('shows Elevator Ban only on the blocked player and Elevator Outage on all active players', () => {
    const base = createInitialGameState(PLAYERS, { startingCash: 2000, startingPlayer: 0 }, 3, 'stage_0');
    const bannedState = {
      ...base,
      elevatorLock: {
        timer: createTimedWindow(base, 1, base.players[1]!.id),
        onlyPlayerId: null,
        blockedPlayerId: base.players[1]!.id,
      },
    };

    expect(
      collectStatusChips(bannedState, bannedState.players[1]!, 0).find((c) =>
        c.text.startsWith('No Elevator')
      )
    ).toMatchObject({ text: 'No Elevator (1 round)', variant: 'debuff' });
    expect(
      collectStatusChips(bannedState, bannedState.players[0]!, 0).some((c) =>
        c.text.includes('Elevator')
      )
    ).toBe(false);

    const outageState = {
      ...base,
      players: base.players.map((p, idx) => (idx === 2 ? { ...p, isBankrupt: true } : p)),
      elevatorLock: {
        timer: createTimedWindow(base, 1, base.players[0]!.id),
        onlyPlayerId: null,
        blockedPlayerId: null,
      },
    };

    expect(
      collectStatusChips(outageState, outageState.players[0]!, 0).find((c) =>
        c.text.startsWith('Elevator Outage')
      )
    ).toMatchObject({ text: 'Elevator Outage (1 round)', variant: 'debuff' });
    expect(
      collectStatusChips(outageState, outageState.players[2]!, 0).some((c) =>
        c.text.includes('Elevator')
      )
    ).toBe(false);
  });

  it('shows Free Direction Next Turn and Reverse Next Turn for active players only', () => {
    const base = createInitialGameState(PLAYERS, { startingCash: 2000, startingPlayer: 0 }, 4, 'stage_0');
    const state = {
      ...base,
      players: base.players.map((p, idx) =>
        idx === 0
          ? { ...p, unlockDirNextTurn: true }
          : idx === 1
            ? { ...p, reverseDirNextTurn: true }
            : { ...p, isBankrupt: true, unlockDirNextTurn: true, reverseDirNextTurn: true }
      ),
    };

    expect(collectStatusChips(state, state.players[0]!, 0)).toContainEqual({
      text: 'Free Direction Next Turn',
      variant: 'buff',
      title: 'Can choose any movement direction on next turn',
    });
    expect(collectStatusChips(state, state.players[1]!, 0)).toContainEqual({
      text: 'Reverse Next Turn',
      variant: 'info',
      title: 'Movement direction reverses on next turn',
    });
    expect(
      collectStatusChips(state, state.players[2]!, 0).some((c) => c.text.includes('Next Turn'))
    ).toBe(false);
  });
});
