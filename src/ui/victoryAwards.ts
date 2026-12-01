import { computePlayerNetWorth } from '../engine/helpers';
import {
  getPlayerMatchStats,
  isBetterDrawdown,
  MIN_ROLLERCOASTER_DROP_DOLLARS,
} from '../engine/matchStats';
import type { PlayerMatchStats } from '../engine/matchStats';
import { rankPlayersForStandings } from '../engine/turn';
import type { GameState, Player } from '../engine/types';
import { formatDollars } from './cashCounter';

export interface MatchAward {
  id: string;
  icon: string;
  title: string;
  subtitle: string;
  winnerIds: string[];
  valueLabel: string;
}

export interface PlayerAwardEntry {
  id: string;
  icon: string;
  title: string;
  subtitle: string;
  valueLabel: string;
  isTied?: boolean;
  tiedWithNames?: string[];
  isFallback?: boolean;
}

export interface PlayerAwardsColumn {
  playerId: string;
  awards: PlayerAwardEntry[];
}

type AwardCategory =
  | 'retail'
  | 'shopping'
  | 'luck'
  | 'aggression'
  | 'misfortune'
  | 'novelty'
  | 'bank'
  | 'events'
  | 'travel';

const TIER_A = 1.25;
const TIER_B = 1.0;
const TIER_C = 0.75;
const SAME_CATEGORY_PENALTY = 0.8;
const OUTLIER_LEAD_THRESHOLD = 0.35;
const MIN_ROLLERCOASTER_DROP_PCT = 0.3;
const COMEBACK_DIP_MAX_RATIO = 0.5;
const COMEBACK_RECOVERY_MIN_RATIO = 1.25;
const COMEBACK_FINISH_MIN_PEAK_RATIO = 0.8;

interface AwardSpec {
  id: string;
  icon: string;
  title: string;
  subtitle: string;
  category: AwardCategory;
  tierWeight: number;
  minNotable: number;
  score: (stats: PlayerMatchStats, player: Player, state: GameState) => number;
  tiebreak?: (stats: PlayerMatchStats, player: Player, state: GameState) => number;
  formatValue: (score: number, leaderStats: PlayerMatchStats, leaderPlayer: Player, state: GameState) => string;
}

const MUTUALLY_EXCLUSIVE_AWARDS: ReadonlyArray<readonly [string, string]> = [
  ['comeback_kid', 'rollercoaster'],
];

function conflictsWithPicked(candidateId: string, picked: EvaluatedCandidate[]): boolean {
  return picked.some((existing) =>
    MUTUALLY_EXCLUSIVE_AWARDS.some(
      ([a, b]) =>
        (existing.spec.id === a && candidateId === b) ||
        (existing.spec.id === b && candidateId === a)
    )
  );
}

function getPlayerPeakNetWorth(stats: PlayerMatchStats, playerId: string, state: GameState): number {
  let peak = Math.max(computePlayerNetWorth(state, playerId), stats.peakNetWorth);
  for (const snap of state.assetHistory ?? []) {
    const snapNw = snap.netWorthByPlayer[playerId];
    if (typeof snapNw === 'number' && Number.isFinite(snapNw)) {
      peak = Math.max(peak, snapNw);
    }
  }
  return peak;
}

function computeBestDrawdown(
  stats: PlayerMatchStats,
  playerId: string,
  state: GameState
): { drop: number; peak: number; pct: number } {
  const finalNw = computePlayerNetWorth(state, playerId);
  let bestDrop = 0;
  let bestPeak = 0;

  const consider = (drop: number, peak: number) => {
    if (isBetterDrawdown(drop, peak, bestDrop, bestPeak)) {
      bestDrop = drop;
      bestPeak = peak;
    }
  };

  if (typeof stats.maxDrawdown === 'number' && stats.maxDrawdown > 0) {
    consider(stats.maxDrawdown, stats.maxDrawdownPeak ?? stats.peakNetWorth);
  }
  consider(stats.peakNetWorth - finalNw, stats.peakNetWorth);

  let runningPeak: number | null = null;
  for (const snap of state.assetHistory ?? []) {
    const snapNw = snap.netWorthByPlayer[playerId];
    if (typeof snapNw !== 'number' || !Number.isFinite(snapNw)) continue;
    runningPeak = runningPeak === null ? snapNw : Math.max(runningPeak, snapNw);
    consider(runningPeak - snapNw, runningPeak);
  }
  if (runningPeak !== null) {
    consider(runningPeak - finalNw, runningPeak);
  }

  return {
    drop: bestDrop,
    peak: bestPeak,
    pct: bestPeak > 0 ? bestDrop / bestPeak : 0,
  };
}

function computeRollercoasterScore(
  stats: PlayerMatchStats,
  playerId: string,
  state: GameState
): number {
  const best = computeBestDrawdown(stats, playerId, state);
  if (best.drop < MIN_ROLLERCOASTER_DROP_DOLLARS || best.pct < MIN_ROLLERCOASTER_DROP_PCT) {
    return 0;
  }
  return Math.round(best.pct * 100);
}

function getPlayerLowestNetWorth(stats: PlayerMatchStats, playerId: string, state: GameState): number {
  let lowest = computePlayerNetWorth(state, playerId);
  if (typeof stats.lowestNetWorth === 'number' && Number.isFinite(stats.lowestNetWorth)) {
    lowest = Math.min(lowest, stats.lowestNetWorth);
  }
  for (const snap of state.assetHistory ?? []) {
    const snapNw = snap.netWorthByPlayer[playerId];
    if (typeof snapNw === 'number' && Number.isFinite(snapNw)) {
      lowest = Math.min(lowest, snapNw);
    }
  }
  return lowest;
}

function computeComebackScore(stats: PlayerMatchStats, player: Player, state: GameState): number {
  if (player.isBankrupt) return 0;
  const starting = state.config.startingCash;
  const deepDipThreshold = starting > 0 ? Math.floor(starting * COMEBACK_DIP_MAX_RATIO) : -500;
  const recoveryFloor = starting > 0 ? Math.ceil(starting * COMEBACK_RECOVERY_MIN_RATIO) : 1000;
  const lowest = getPlayerLowestNetWorth(stats, player.id, state);
  const finalNw = computePlayerNetWorth(state, player.id);
  const peak = getPlayerPeakNetWorth(stats, player.id, state);
  if (lowest > deepDipThreshold) return 0;
  if (finalNw < recoveryFloor) return 0;
  if (finalNw < Math.floor(peak * COMEBACK_FINISH_MIN_PEAK_RATIO)) return 0;
  return Math.max(0, finalNw - lowest);
}

function getEarliestBankruptTurn(state: GameState): number {
  let minTurn = Infinity;
  for (const p of state.players) {
    if (p.isBankrupt) {
      minTurn = Math.min(minTurn, p.bankruptTurn ?? Infinity);
    }
  }
  return minTurn;
}

const AWARD_SPECS: readonly AwardSpec[] = [
  {
    id: 'sales_superstar',
    icon: '💵',
    title: 'Sales Superstar',
    subtitle: 'Highest sales revenue',
    category: 'retail',
    tierWeight: TIER_A,
    minNotable: 600,
    score: (s) => s.salesRevenue,
    formatValue: (v) => formatDollars(v),
  },
  {
    id: 'shopaholic',
    icon: '🛍️',
    title: 'Shopaholic',
    subtitle: 'Most spent at rival stores',
    category: 'shopping',
    tierWeight: TIER_B,
    minNotable: 500,
    score: (s) => s.shoppingSpent,
    formatValue: (v) => formatDollars(v),
  },
  {
    id: 'lucky_shopper',
    icon: '🍀',
    title: 'Lucky Shopper',
    subtitle: 'Most Cash Backs won',
    category: 'luck',
    tierWeight: TIER_A,
    minNotable: 2,
    score: (s) => s.cashbackCount,
    tiebreak: (s) => s.cashbackTotal,
    formatValue: (v, st) => `${v} (${formatDollars(st.cashbackTotal)})`,
  },
  {
    id: 'logistics_pro',
    icon: '📦',
    title: 'Logistics Pro',
    subtitle: 'Most items delivered',
    category: 'retail',
    tierWeight: TIER_B,
    minNotable: 5,
    score: (s) => s.itemsDelivered,
    formatValue: (v) => `${v} item${v === 1 ? '' : 's'}`,
  },
  {
    id: 'comeback_kid',
    icon: '📈',
    title: 'Comeback Kid',
    subtitle: 'Biggest rally after dipping way under starting assets',
    category: 'luck',
    tierWeight: TIER_A,
    minNotable: 1500,
    score: (s, p, state) => computeComebackScore(s, p, state),
    formatValue: (v, st, p, state) =>
      `+${formatDollars(v)} (low ${formatDollars(getPlayerLowestNetWorth(st, p.id, state))})`,
  },
  {
    id: 'rollercoaster',
    icon: '📉',
    title: 'Rollercoaster',
    subtitle: 'Biggest percentage drop from a peak',
    category: 'misfortune',
    tierWeight: TIER_A,
    minNotable: 35,
    score: (s, p, state) => computeRollercoasterScore(s, p.id, state),
    tiebreak: (s, p, state) => computeBestDrawdown(s, p.id, state).drop,
    formatValue: (v, st, p, state) => `-${formatDollars(computeBestDrawdown(st, p.id, state).drop)} (-${v}%)`,
  },
  {
    id: 'public_enemy',
    icon: '🏴‍☠️',
    title: 'Public Enemy #1',
    subtitle: 'Most rival stores bought out, closed, or stolen',
    category: 'aggression',
    tierWeight: TIER_A,
    minNotable: 1,
    score: (s) => s.buyoutsMade + s.rivalShopsClosed + s.shopsStolen,
    formatValue: (v) => `${v} store${v === 1 ? '' : 's'}`,
  },
  {
    id: 'punching_bag',
    icon: '🥊',
    title: 'Punching Bag',
    subtitle: 'Lost the most stores to rivals',
    category: 'misfortune',
    tierWeight: TIER_A,
    minNotable: 2,
    score: (s) => s.timesBoughtOut + s.shopsClosedByRivals + s.shopsLostToTheft,
    formatValue: (v) => `${v} lost`,
  },
  {
    id: 'fire_sale_survivor',
    icon: '🏚️',
    title: 'Fire Sale Survivor',
    subtitle: 'Most value lost to liquidation',
    category: 'misfortune',
    tierWeight: TIER_A,
    minNotable: 300,
    score: (s) => s.liquidationValueLost,
    formatValue: (v) => `-${formatDollars(v)}`,
  },
  {
    id: 'gone_too_soon',
    icon: '🪦',
    title: 'Gone Too Soon',
    subtitle: 'First player to go bankrupt',
    category: 'misfortune',
    tierWeight: TIER_A,
    minNotable: 1,
    score: (_s, p, state) =>
      p.isBankrupt && (p.bankruptTurn ?? Infinity) === getEarliestBankruptTurn(state) ? 1 : 0,
    formatValue: (_v, _st, leader) =>
      leader.bankruptTurn !== undefined ? `Turn ${leader.bankruptTurn}` : 'Bankrupt',
  },
  {
    id: 'mall_walker',
    icon: '👟',
    title: 'Mall Walker',
    subtitle: 'Most steps taken',
    category: 'travel',
    tierWeight: TIER_C,
    minNotable: 25,
    score: (s) => s.stepsTaken,
    formatValue: (v) => `${v} steps`,
  },
  {
    id: 'frequent_flyer',
    icon: '🛗',
    title: 'Frequent Flyer',
    subtitle: 'Most elevator rides',
    category: 'travel',
    tierWeight: TIER_C,
    minNotable: 3,
    score: (s) => s.elevatorsRidden,
    formatValue: (v) => `${v} ride${v === 1 ? '' : 's'}`,
  },
  {
    id: 'bullseye_banker',
    icon: '🏦',
    title: 'Bullseye Banker',
    subtitle: 'Most 1.5x exact Bank landings',
    category: 'bank',
    tierWeight: TIER_B,
    minNotable: 2,
    score: (s) => s.exactBankLandings,
    formatValue: (v) => `${v} exact`,
  },
  {
    id: 'big_spender',
    icon: '💳',
    title: 'Big Spender',
    subtitle: 'Most Bank points redeemed',
    category: 'bank',
    tierWeight: TIER_B,
    minNotable: 6,
    score: (s) => s.pointsSpent,
    formatValue: (v) => `${v} pts`,
  },
  {
    id: 'event_magnet',
    icon: '🎲',
    title: 'Event Magnet',
    subtitle: 'Most Event cards drawn',
    category: 'events',
    tierWeight: TIER_B,
    minNotable: 3,
    score: (s) => s.eventsDrawn,
    formatValue: (v) => `${v} drawn`,
  },
  {
    id: 'swing_and_miss',
    icon: '💨',
    title: 'Swing and a Miss',
    subtitle: 'Most Miss events drawn',
    category: 'events',
    tierWeight: TIER_B,
    minNotable: 2,
    score: (s) => s.eventMisses,
    formatValue: (v) => `${v} miss${v === 1 ? '' : 'es'}`,
  },
  {
    id: 'shoe_collector',
    icon: '👠',
    title: 'Shoe Collector',
    subtitle: 'Most times putting on Novelty Shoes',
    category: 'novelty',
    tierWeight: TIER_A,
    minNotable: 2,
    score: (s) => s.shoesPutOn,
    formatValue: (v) => `${v} time${v === 1 ? '' : 's'}`,
  },
];

interface EvaluatedCandidate {
  spec: AwardSpec;
  orderIdx: number;
  winnerIds: string[];
  valueLabel: string;
  isTied: boolean;
  isTrueOutlier: boolean;
  priorityScore: number;
}

const GHOST_OF_THE_MALL: PlayerAwardEntry = {
  id: 'ghost_of_the_mall',
  icon: '👻',
  title: 'Ghost of the Mall',
  subtitle: 'Kept a low profile all match',
  valueLabel: 'Low Profile',
  isFallback: true,
};

function evaluateAwardCandidates(state: GameState): EvaluatedCandidate[] {
  const candidates: EvaluatedCandidate[] = [];
  const totalPlayers = state.players.length;
  if (totalPlayers === 0) return candidates;

  AWARD_SPECS.forEach((spec, orderIdx) => {
    const scored = state.players.map((player) => {
      const stats = getPlayerMatchStats(state, player.id);
      return {
        player,
        stats,
        score: spec.score(stats, player, state),
        tie: spec.tiebreak ? spec.tiebreak(stats, player, state) : 0,
      };
    });

    let bestScore = 0;
    let bestTie = -Infinity;
    let winners: typeof scored = [];

    for (const entry of scored) {
      if (entry.score <= 0) continue;
      if (entry.score > bestScore || (entry.score === bestScore && entry.tie > bestTie)) {
        bestScore = entry.score;
        bestTie = entry.tie;
        winners = [entry];
      } else if (entry.score === bestScore && entry.tie === bestTie) {
        winners.push(entry);
      }
    }

    // Drop empty categories, universal ties (everyone tied), and 3+-way ties.
    if (winners.length === 0 || winners.length >= totalPlayers || winners.length > 2) {
      return;
    }

    const isTied = winners.length > 1;
    if (isTied && bestScore < spec.minNotable) {
      return;
    }

    const winnerIdSet = new Set(winners.map((w) => w.player.id));
    const others = scored.filter((e) => !winnerIdSet.has(e.player.id));
    const runnerUp = others.reduce((max, e) => Math.max(max, e.score), 0);
    const othersAvg =
      others.length > 0 ? others.reduce((sum, e) => sum + e.score, 0) / others.length : 0;

    let priorityScore: number;
    let isTrueOutlier = false;

    if (!isTied) {
      const notableScale = bestScore < spec.minNotable ? bestScore / spec.minNotable : 1;
      let outlierStrength: number;
      if (runnerUp <= 0) {
        outlierStrength = (1.0 + 0.35 * Math.min(3, bestScore / spec.minNotable)) * notableScale;
      } else {
        const leadRatio = (bestScore - runnerUp) / runnerUp;
        const avgRatio = othersAvg > 0 ? (bestScore - othersAvg) / othersAvg : leadRatio;
        outlierStrength = (0.65 * leadRatio + 0.35 * avgRatio) * notableScale;
      }
      priorityScore = outlierStrength * spec.tierWeight;
      isTrueOutlier =
        bestScore >= spec.minNotable &&
        (runnerUp <= 0 || (bestScore - runnerUp) / runnerUp >= OUTLIER_LEAD_THRESHOLD);
    } else {
      priorityScore = 0.15 * spec.tierWeight * Math.min(1, bestScore / spec.minNotable);
    }

    const leadWinner = winners[0]!;
    candidates.push({
      spec,
      orderIdx,
      winnerIds: winners.map((w) => w.player.id),
      valueLabel: spec.formatValue(bestScore, leadWinner.stats, leadWinner.player, state),
      isTied,
      isTrueOutlier,
      priorityScore,
    });
  });

  return candidates;
}

function toPlayerEntry(
  candidate: EvaluatedCandidate,
  playerId: string,
  nameById: ReadonlyMap<string, string>
): PlayerAwardEntry {
  const tiedWithNames = candidate.isTied
    ? candidate.winnerIds
        .filter((id) => id !== playerId)
        .map((id) => nameById.get(id))
        .filter((n): n is string => Boolean(n))
    : [];
  return {
    id: candidate.spec.id,
    icon: candidate.spec.icon,
    title: candidate.spec.title,
    subtitle: candidate.spec.subtitle,
    valueLabel: candidate.valueLabel,
    ...(candidate.isTied ? { isTied: true } : {}),
    ...(tiedWithNames.length > 0 ? { tiedWithNames } : {}),
  };
}

/**
 * Curates end-of-match superlatives into per-player columns (ordered 1st place -> last):
 * - 2-4 players: 1-2 awards per player (2nd requires a True Outlier >= +35% over runner-up or sole achiever).
 * - 5-8 players: strictly 1 award per player.
 * - Uncontested wins always outrank ties; 0 qualifying awards triggers Ghost of the Mall.
 */
export function computePlayerAwards(state: GameState): PlayerAwardsColumn[] {
  const standings = rankPlayersForStandings(state);
  const candidates = evaluateAwardCandidates(state);
  const maxPerPlayer = state.players.length <= 4 ? 2 : 1;

  const pickedByPlayer = new Map<string, EvaluatedCandidate[]>(
    standings.map((r) => [r.player.id, []])
  );
  const usedIds = new Set<string>();

  // Pass 1a: assign each player their strongest uncontested standout.
  for (const row of standings) {
    const pid = row.player.id;
    const soloMatches = candidates
      .filter((c) => !c.isTied && c.winnerIds[0] === pid)
      .sort((a, b) => b.priorityScore - a.priorityScore || a.orderIdx - b.orderIdx);
    const top = soloMatches[0];
    if (top) {
      pickedByPlayer.get(pid)!.push(top);
      usedIds.add(top.spec.id);
    }
  }

  // Pass 1b: fallback to a notable 2-way tie only for players who won zero awards outright.
  for (const row of standings) {
    const pid = row.player.id;
    const list = pickedByPlayer.get(pid)!;
    if (list.length > 0) continue;

    const tieMatches = candidates
      .filter((c) => c.isTied && c.winnerIds.includes(pid))
      .sort((a, b) => b.priorityScore - a.priorityScore || a.orderIdx - b.orderIdx);
    const topTie = tieMatches[0];
    if (topTie) {
      list.push(topTie);
      usedIds.add(topTie.spec.id);
    }
  }

  // Pass 2: grant a 2nd award in <= 4P matches only for remaining True Outliers.
  if (maxPerPlayer >= 2) {
    const bonusPool = candidates
      .filter((c) => !c.isTied && c.isTrueOutlier && !usedIds.has(c.spec.id))
      .map((c) => {
        const winnerId = c.winnerIds[0]!;
        const existingFirst = pickedByPlayer.get(winnerId)?.[0];
        const sameCategory = existingFirst?.spec.category === c.spec.category;
        return {
          candidate: c,
          effectiveScore: c.priorityScore * (sameCategory ? SAME_CATEGORY_PENALTY : 1),
        };
      })
      .sort(
        (a, b) =>
          b.effectiveScore - a.effectiveScore || a.candidate.orderIdx - b.candidate.orderIdx
      );

    for (const { candidate } of bonusPool) {
      const winnerId = candidate.winnerIds[0]!;
      const list = pickedByPlayer.get(winnerId)!;
      if (list.length < maxPerPlayer && !conflictsWithPicked(candidate.spec.id, list)) {
        list.push(candidate);
        usedIds.add(candidate.spec.id);
      }
    }
  }

  // Pass 3: Ghost of the Mall fallback for any player with zero qualifying awards.
  const nameById = new Map(state.players.map((p) => [p.id, p.name]));
  return standings.map((row) => {
    const picked = pickedByPlayer.get(row.player.id) ?? [];
    const awards =
      picked.length > 0
        ? picked.map((candidate) => toPlayerEntry(candidate, row.player.id, nameById))
        : [{ ...GHOST_OF_THE_MALL }];
    return {
      playerId: row.player.id,
      awards,
    };
  });
}

/** Computes the curated list of end-of-match superlative awards selected by `computePlayerAwards`. */
export function computeMatchAwards(state: GameState): MatchAward[] {
  const columns = computePlayerAwards(state);
  const candidatesById = new Map(evaluateAwardCandidates(state).map((c) => [c.spec.id, c]));
  const seenIds = new Set<string>();
  const awards: MatchAward[] = [];

  for (const col of columns) {
    for (const entry of col.awards) {
      if (entry.isFallback || seenIds.has(entry.id)) continue;
      seenIds.add(entry.id);
      const candidate = candidatesById.get(entry.id);
      if (!candidate) continue;
      awards.push({
        id: candidate.spec.id,
        icon: candidate.spec.icon,
        title: candidate.spec.title,
        subtitle: candidate.spec.subtitle,
        winnerIds: candidate.winnerIds,
        valueLabel: candidate.valueLabel,
      });
    }
  }

  return awards;
}
