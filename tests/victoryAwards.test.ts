import { describe, expect, it } from 'vitest';
import { getPlayerMatchStats } from '../src/engine/matchStats';
import { createInitialGameState } from '../src/engine/state';
import type { GameState } from '../src/engine/types';
import { computePlayerAwards } from '../src/ui/victoryAwards';
import { selectChartXTickIndices } from '../src/ui/victoryChart';

function makeState(names: string[]): GameState {
  return createInitialGameState(
    names.map((name) => ({ name })),
    { startingCash: 3000, targetAssets: 10000, finishRoundOnWin: false, startingPlayer: 0 },
    101,
    'stage_0'
  );
}

describe('computePlayerAwards', () => {
  it('orders columns from 1st place left to last place right and grants a 2nd award only for True Outliers in <=4P', () => {
    let state = makeState(['Alice', 'Bob', 'Carol']);
    state = {
      ...state,
      players: state.players.map((p, idx) =>
        idx === 0
          ? { ...p, cash: 4200 }
          : idx === 1
            ? { ...p, cash: 9500 } // Bob is 1st place
            : { ...p, cash: 2500 } // Carol is last
      ),
      matchStats: {
        p_1: {
          ...getPlayerMatchStats(state, 'p_1'),
          stepsTaken: 41, // Close +2.5% lead over Bob's 40 -> NOT a true outlier
        },
        p_2: {
          ...getPlayerMatchStats(state, 'p_2'),
          salesRevenue: 3200, // +167% over Alice's 1200 -> True Outlier
          cashbackCount: 4, // Sole achiever >= 2 -> True Outlier
          cashbackTotal: 900,
          stepsTaken: 40,
        },
        p_3: {
          ...getPlayerMatchStats(state, 'p_3'),
          peakNetWorth: 2500,
          buyoutsMade: 1, // Sole achiever -> True Outlier
          shoppingSpent: 900, // +125% over p_1/p_2 -> True Outlier
        },
      },
    };
    state.matchStats!.p_1!.salesRevenue = 1200;
    state.matchStats!.p_1!.shoppingSpent = 400;
    state.matchStats!.p_2!.shoppingSpent = 400;

    const cols = computePlayerAwards(state);
    // 1st: Bob (p_2), 2nd: Alice (p_1), 3rd: Carol (p_3)
    expect(cols.map((c) => c.playerId)).toEqual(['p_2', 'p_1', 'p_3']);

    // Bob earns 2 awards because both are True Outliers
    expect(cols[0]!.awards.map((a) => a.id)).toEqual(['sales_superstar', 'lucky_shopper']);
    // Alice led stepsTaken by only 41 vs 40: gets her 1 guaranteed Pass-1 award (no 2nd award)
    expect(cols[1]!.awards.map((a) => a.id)).toEqual(['mall_walker']);
    // Carol earns 2 awards across Aggression + Shopping
    expect(cols[2]!.awards).toHaveLength(2);
    expect(cols[2]!.awards.map((a) => a.id)).toContain('hostile_takeover');
    expect(cols[2]!.awards.map((a) => a.id)).toContain('shopaholic');
  });

  it('caps every player at 1 award in 5-8 player matches', () => {
    let state = makeState(['P1', 'P2', 'P3', 'P4', 'P5']);
    state = {
      ...state,
      matchStats: {
        p_1: { ...getPlayerMatchStats(state, 'p_1'), salesRevenue: 4000, cashbackCount: 5, cashbackTotal: 800 },
        p_2: { ...getPlayerMatchStats(state, 'p_2'), shoppingSpent: 1200, stepsTaken: 60 },
        p_3: { ...getPlayerMatchStats(state, 'p_3'), buyoutsMade: 2 },
        p_4: { ...getPlayerMatchStats(state, 'p_4'), eventsDrawn: 5 },
        p_5: { ...getPlayerMatchStats(state, 'p_5'), shoesPutOn: 3 },
      },
    };

    const cols = computePlayerAwards(state);
    expect(cols).toHaveLength(5);
    for (const col of cols) {
      expect(col.awards).toHaveLength(1);
    }
  });

  it('demotes ties below uncontested awards, ignores universal/3+-way ties, and supports 2-way tie fallback', () => {
    let state = makeState(['Alice', 'Bob', 'Carol']);
    state = {
      ...state,
      matchStats: {
        // Universal 3-way tie on stepsTaken -> ignored.
        // 2-way tie on eventMisses (>=2) -> fallback for Bob & Carol if they win nothing outright.
        // Alice wins salesRevenue outright.
        p_1: { ...getPlayerMatchStats(state, 'p_1'), salesRevenue: 1500, stepsTaken: 30 },
        p_2: { ...getPlayerMatchStats(state, 'p_2'), eventMisses: 3, stepsTaken: 30 },
        p_3: { ...getPlayerMatchStats(state, 'p_3'), eventMisses: 3, stepsTaken: 30 },
      },
    };

    const cols = computePlayerAwards(state);
    const byId = new Map(cols.map((c) => [c.playerId, c.awards]));

    expect(byId.get('p_1')!.map((a) => a.id)).toEqual(['sales_superstar']);
    expect(byId.get('p_2')!.map((a) => ({ id: a.id, isTied: a.isTied }))).toEqual([
      { id: 'swing_and_miss', isTied: true },
    ]);
    expect(byId.get('p_3')!.map((a) => ({ id: a.id, isTied: a.isTied }))).toEqual([
      { id: 'swing_and_miss', isTied: true },
    ]);
  });

  it('awards Gone Too Soon to the first bankrupt player and Ghost of the Mall when qualifying for zero awards', () => {
    let state = makeState(['Alice', 'Bob', 'Carol', 'Dan']);
    state = {
      ...state,
      players: state.players.map((p, idx) =>
        idx === 0
          ? { ...p, cash: 8000 }
          : idx === 2
            ? { ...p, isBankrupt: true, bankruptTurn: 4, cash: -200 }
            : idx === 3
              ? { ...p, isBankrupt: true, bankruptTurn: 9, cash: -50 }
              : p
      ),
      matchStats: {
        p_1: { ...getPlayerMatchStats(state, 'p_1'), salesRevenue: 2400 },
        p_2: { ...getPlayerMatchStats(state, 'p_2') }, // Led zero stats, active -> Ghost of the Mall
        p_3: { ...getPlayerMatchStats(state, 'p_3') }, // First bankrupt (turn 4) -> Gone Too Soon
        p_4: { ...getPlayerMatchStats(state, 'p_4') }, // Second bankrupt (turn 9) -> Ghost of the Mall
      },
    };

    const cols = computePlayerAwards(state);
    const byId = new Map(cols.map((c) => [c.playerId, c.awards]));

    expect(byId.get('p_1')![0]!.id).toBe('sales_superstar');
    expect(byId.get('p_2')![0]).toMatchObject({ id: 'ghost_of_the_mall', isFallback: true });
    expect(byId.get('p_3')![0]).toMatchObject({ id: 'gone_too_soon', valueLabel: 'Turn 4' });
    expect(byId.get('p_4')![0]).toMatchObject({ id: 'ghost_of_the_mall', isFallback: true });
  });
});

describe('selectChartXTickIndices', () => {
  it('omits intermediate labels that collide with Final (Y1 Dec) at the right edge', () => {
    const labels = [
      'Start (Y1 Apr)',
      'Y1 May',
      'Y1 Jun',
      'Y1 Jul',
      'Y1 Aug',
      'Y1 Sep',
      'Y1 Oct',
      'Y1 Nov',
      'Y1 Dec',
      'Final (Y1 Dec)',
    ];
    const padL = 58;
    const rightEdge = 622;
    const plotW = rightEdge - padL;
    const xCoords = labels.map((_, i) => padL + (i / (labels.length - 1)) * plotW);

    const chosen = selectChartXTickIndices(labels, xCoords, padL, rightEdge);
    // Always keeps Start and Final, drops Y1 Dec so it never overlaps Final (Y1 Dec)
    expect(chosen[0]).toBe(0);
    expect(chosen[chosen.length - 1]).toBe(9);
    expect(chosen).not.toContain(8);
  });
});
