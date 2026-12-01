import { describe, expect, it } from 'vitest';
import { getPlayerMatchStats, syncPeakNetWorth } from '../src/engine/matchStats';
import { createInitialGameState } from '../src/engine/state';
import type { GameState } from '../src/engine/types';
import { computeMatchAwards, computePlayerAwards } from '../src/ui/victoryAwards';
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
    expect(cols[2]!.awards.map((a) => a.id)).toContain('public_enemy');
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

  it('awards Public Enemy #1 to the top aggressor (buyouts + closed + stolen) and Punching Bag to the targeted victim', () => {
    let state = makeState(['Alice', 'Bob', 'Carol']);
    state = {
      ...state,
      players: state.players.map((p, idx) =>
        idx === 0 ? { ...p, cash: 7000 } : idx === 1 ? { ...p, cash: 5000 } : { ...p, cash: 3500 }
      ),
      matchStats: {
        p_1: {
          ...getPlayerMatchStats(state, 'p_1'),
          buyoutsMade: 1,
          rivalShopsClosed: 2,
          shopsStolen: 1,
        },
        p_2: {
          ...getPlayerMatchStats(state, 'p_2'),
          timesBoughtOut: 1,
          shopsClosedByRivals: 1,
          shopsLostToTheft: 1,
        },
        p_3: {
          ...getPlayerMatchStats(state, 'p_3'),
          buyoutsMade: 1,
        },
      },
    };

    const matchAwards = computeMatchAwards(state);
    expect(matchAwards.find((a) => a.id === 'public_enemy')).toMatchObject({
      title: 'Public Enemy #1',
      winnerIds: ['p_1'],
      valueLabel: '4 stores',
    });
    expect(matchAwards.find((a) => a.id === 'punching_bag')).toMatchObject({
      title: 'Punching Bag',
      winnerIds: ['p_2'],
      valueLabel: '3 lost',
    });
  });

  it('requires a deep slump under starting assets for Comeback Kid and keeps it mutually exclusive with Rollercoaster', () => {
    let state = makeState(['Alice', 'Bob', 'Carol']);
    // Starting cash = 3000 -> deep dip threshold = 1500.
    // Alice dipped only to 2000 (too shallow, disqualified even though ending at 6500).
    // Bob dipped to 1200, rebounded to 5400 -> eligible (+4200 comeback).
    // Carol dipped to 1000, ended still at 2800 (below startingCash, disqualified).
    state = {
      ...state,
      players: state.players.map((p, idx) =>
        idx === 0 ? { ...p, cash: 6500 } : idx === 1 ? { ...p, cash: 5400 } : { ...p, cash: 2800 }
      ),
      matchStats: {
        p_1: { ...getPlayerMatchStats(state, 'p_1'), lowestNetWorth: 2000, peakNetWorth: 6500 },
        p_2: { ...getPlayerMatchStats(state, 'p_2'), lowestNetWorth: 1200, peakNetWorth: 5400 },
        p_3: { ...getPlayerMatchStats(state, 'p_3'), lowestNetWorth: 1000, peakNetWorth: 3000 },
      },
    };

    const awards = computeMatchAwards(state);
    expect(awards.find((a) => a.id === 'comeback_kid')).toMatchObject({
      title: 'Comeback Kid',
      winnerIds: ['p_2'],
      valueLabel: '+$4,200 (low $1,200)',
    });

    // Mutual exclusivity: a player who genuinely qualifies for BOTH Comeback Kid ($6k -> $1k -> $8k)
    // and Rollercoaster ($5,000 drawdown) cannot hold both.
    const bothLeaderState = {
      ...state,
      players: state.players.map((p, idx) =>
        idx === 0 ? { ...p, cash: 8000 } : { ...p, cash: 3000 }
      ),
      matchStats: {
        p_1: {
          ...getPlayerMatchStats(state, 'p_1'),
          lowestNetWorth: 1000,
          peakNetWorth: 8000,
          maxDrawdown: 5000,
          maxDrawdownPeak: 6000,
        },
        p_2: { ...getPlayerMatchStats(state, 'p_2'), lowestNetWorth: 3000, peakNetWorth: 3000 },
        p_3: { ...getPlayerMatchStats(state, 'p_3'), lowestNetWorth: 3000, peakNetWorth: 3000 },
      },
    };
    const p1Awards = computePlayerAwards(bothLeaderState).find((c) => c.playerId === 'p_1')!.awards;
    const p1Ids = p1Awards.map((a) => a.id);
    expect(p1Ids.includes('comeback_kid') || p1Ids.includes('rollercoaster')).toBe(true);
    expect(p1Ids.includes('comeback_kid') && p1Ids.includes('rollercoaster')).toBe(false);
  });

  it('tracks chronological order for Rollercoaster maxDrawdown and Comeback Kid eligibility', () => {
    // 1. High -> Low -> Middling ($3000 -> $8000 -> $1000 -> $4500):
    // Rollercoaster captures the full $7000 crash (-88%); Comeback Kid is disqualified (< 80% of $8000 peak).
    const state = makeState(['Alice', 'Bob', 'Carol']);
    const step = (s: GameState, p1Cash: number) =>
      syncPeakNetWorth({
        ...s,
        players: s.players.map((p, idx) => (idx === 0 ? { ...p, cash: p1Cash } : p)),
      });

    let middling = step(state, 8000);
    middling = step(middling, 1000);
    middling = step(middling, 4500);
    expect(getPlayerMatchStats(middling, 'p_1').maxDrawdown).toBe(7000);
    expect(getPlayerMatchStats(middling, 'p_1').maxDrawdownPeak).toBe(8000);

    const middlingAwards = computeMatchAwards(middling);
    expect(middlingAwards.find((a) => a.id === 'rollercoaster')).toMatchObject({
      winnerIds: ['p_1'],
      valueLabel: '-$7,000 (-88%)',
    });
    expect(middlingAwards.find((a) => a.id === 'comeback_kid')).toBeUndefined();

    // 2. Low -> High ($3000 -> $1000 -> $8000):
    // Drawdown is only $2000 ($3000 -> $1000), NOT $7000, because the $8000 peak happened AFTER the low.
    let pureComeback = step(state, 1000);
    pureComeback = step(pureComeback, 8000);
    expect(getPlayerMatchStats(pureComeback, 'p_1').maxDrawdown).toBe(2000);

    const comebackAwards = computeMatchAwards(pureComeback);
    expect(comebackAwards.find((a) => a.id === 'comeback_kid')).toMatchObject({
      winnerIds: ['p_1'],
      valueLabel: '+$7,000 (low $1,000)',
    });
  });

  it('rejects minor relative drops on big empires and weak recoveries for Comeback Kid', () => {
    const state = makeState(['Alice', 'Bob', 'Carol']);
    const step = (s: GameState, idx: number, cash: number) =>
      syncPeakNetWorth({
        ...s,
        players: s.players.map((p, i) => (i === idx ? { ...p, cash } : p)),
      });

    // 1. Alice hits $16,094 and drops to $14,294 (-$1,800, only ~11.2%): must NOT qualify for Rollercoaster.
    let minorDrop = step(state, 0, 16094);
    minorDrop = step(minorDrop, 0, 14294);
    expect(computeMatchAwards(minorDrop).find((a) => a.id === 'rollercoaster')).toBeUndefined();

    // 2. Bob dips to $1,200 on $3,000 start and only crawls back to $3,200 (< 125% = $3,750): no Comeback Kid.
    let weakRecovery = step(state, 1, 1200);
    weakRecovery = step(weakRecovery, 1, 3200);
    expect(computeMatchAwards(weakRecovery).find((a) => a.id === 'comeback_kid')).toBeUndefined();

    // 3. Carol suffers a 45% mid-game crash ($4,000 -> $2,200) before climbing to $20,000 -> $18,000 (10%):
    // Rollercoaster should preserve the significant 45% crash over the later 10% blip.
    let crashThenDip = step(state, 2, 4000);
    crashThenDip = step(crashThenDip, 2, 2200);
    crashThenDip = step(crashThenDip, 2, 20000);
    crashThenDip = step(crashThenDip, 2, 18000);
    expect(computeMatchAwards(crashThenDip).find((a) => a.id === 'rollercoaster')).toMatchObject({
      winnerIds: ['p_3'],
      valueLabel: '-$1,800 (-45%)',
    });
  });

  it('tracks lowestNetWorth across zero and negative values in syncPeakNetWorth', () => {
    let state = makeState(['Alice', 'Bob']);
    expect(getPlayerMatchStats(state, 'p_1').lowestNetWorth).toBe(3000);

    state = syncPeakNetWorth({
      ...state,
      players: state.players.map((p, idx) => (idx === 0 ? { ...p, cash: 0 } : p)),
    });
    expect(getPlayerMatchStats(state, 'p_1').lowestNetWorth).toBe(0);

    state = syncPeakNetWorth({
      ...state,
      players: state.players.map((p, idx) => (idx === 0 ? { ...p, cash: -450 } : p)),
    });
    expect(getPlayerMatchStats(state, 'p_1').lowestNetWorth).toBe(-450);

    state = syncPeakNetWorth({
      ...state,
      players: state.players.map((p, idx) => (idx === 0 ? { ...p, cash: 5200 } : p)),
    });
    expect(getPlayerMatchStats(state, 'p_1').lowestNetWorth).toBe(-450);
    expect(getPlayerMatchStats(state, 'p_1').peakNetWorth).toBe(5200);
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

describe('Pass 1b Victory Award tie co-winner metadata (Bug 3.6)', () => {
  it('populates tiedWithNames on Pass 1b tied awards', () => {
    const base = makeState(['Alice', 'Bob', 'Carol']);
    const state: GameState = {
      ...base,
      players: base.players.map((p, idx) =>
        idx === 0 ? { ...p, cash: 10000 } : idx === 1 ? { ...p, cash: 5000 } : { ...p, cash: 3000 }
      ),
      matchStats: {
        // Alice wins sales_superstar outright in Pass 1a, and ties with Bob on eventMisses (Pass 1b for Bob)
        p_1: { salesRevenue: 2400, eventMisses: 3 },
        p_2: { eventMisses: 3 },
        p_3: {},
      },
    };
    const cols = computePlayerAwards(state);
    const bobCol = cols.find((c) => c.playerId === 'p_2');
    const swingAndMiss = bobCol?.awards.find((a) => a.id === 'swing_and_miss');
    expect(swingAndMiss).toBeDefined();
    expect(swingAndMiss?.isTied).toBe(true);
    expect(swingAndMiss?.tiedWithNames).toEqual(['Alice']);
  });
});
