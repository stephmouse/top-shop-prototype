import { getPlayerWalkSounds, WALK_SOUND_META } from '../config/walkSounds';
import { formatRoundsLabel, formatTimedWindowEndpoint, getTimedWindowRoundsLeft } from '../engine/timedEffects';
import type { GameState, Player } from '../engine/types';
import { canClientAct, HOST_TOKEN } from '../net/protocol';
import type { HudNetInfo } from './hudView';

export type MetaChipVariant = 'dir' | 'stores' | 'buff' | 'debuff' | 'info';

export function makeMetaChip(text: string, variant: MetaChipVariant, title?: string): HTMLElement {
  const chip = document.createElement('span');
  chip.className = `player-meta-chip is-${variant}`;
  chip.textContent = text;
  if (title) chip.title = title;
  return chip;
}

export function resolveNetBadge(idx: number, netInfo?: HudNetInfo): { cls: string; text: string } | null {
  if (!netInfo || netInfo.role === 'offline' || !netInfo.roster) return null;
  const isMine = canClientAct(netInfo.role, netInfo.roster, netInfo.myPeerId, idx);
  const ownerToken = netInfo.roster.seatOwners[idx] ?? HOST_TOKEN;
  const peer = netInfo.roster.peers.find((p) => p.id === ownerToken);
  if (isMine) return { cls: 'net-seat-badge is-you', text: 'YOU' };
  if (ownerToken === HOST_TOKEN) return { cls: 'net-seat-badge is-host', text: 'HOST' };
  if (peer) {
    return {
      cls: `net-seat-badge ${peer.connected ? 'is-online' : 'is-offline'}`,
      text: peer.connected ? 'GUEST' : 'GUEST (DC)',
    };
  }
  return null;
}

export function collectStatusChips(
  state: GameState,
  player: Player,
  ownedCount: number
): Array<{ text: string; variant: MetaChipVariant; title?: string }> {
  const hArrow = player.horizontalDir === 'left' ? '←' : player.horizontalDir === 'right' ? '→' : '?';
  const vArrow = player.verticalDir === 'up' ? '↑' : player.verticalDir === 'down' ? '↓' : '?';
  const hLabel = player.horizontalDir === 'left' ? 'Left' : player.horizontalDir === 'right' ? 'Right' : 'Any';
  const vLabel = player.verticalDir === 'up' ? 'Up' : player.verticalDir === 'down' ? 'Down' : 'Any';
  const chips: Array<{ text: string; variant: MetaChipVariant; title?: string }> = [
    {
      text: `Move ${hArrow} ${vArrow}`,
      variant: 'dir',
      title: `Movement direction: ${hLabel} / ${vLabel}`,
    },
    { text: `${ownedCount} ${ownedCount === 1 ? 'store' : 'stores'}`, variant: 'stores' },
  ];
  if (player.doubleNextPayday) {
    chips.push({
      text: '2× Next Payday',
      variant: 'buff',
      title: 'Next Bank payday is doubled',
    });
  }
  if (player.skipNextPayday) {
    chips.push({
      text: 'Skip Next Payday',
      variant: 'debuff',
      title: 'Misses next Bank payday',
    });
  }
  if (player.doublePriceWindow) {
    const rd = getTimedWindowRoundsLeft(state, player.doublePriceWindow);
    chips.push({
      text: `2× Store Prices (${formatRoundsLabel(rd)})`,
      variant: 'buff',
      title: formatTimedWindowEndpoint(state, player.doublePriceWindow, '2× prices end'),
    });
  }
  if (player.pencilWindow && player.pencilMode !== 'normal') {
    const rd = getTimedWindowRoundsLeft(state, player.pencilWindow);
    const roundsText = formatRoundsLabel(rd);
    const label =
      player.pencilMode === 'slow'
        ? `Slow Pencil (${roundsText})`
        : player.pencilMode === 'ones_twos'
          ? `Pencil: 1 & 2 Only (${roundsText})`
          : `Pencil: Events Only (${roundsText})`;
    chips.push({
      text: label,
      variant: player.pencilMode === 'slow' ? 'buff' : 'debuff',
      title: formatTimedWindowEndpoint(state, player.pencilWindow, 'Pencil effect ends'),
    });
  }
  if (player.blockDeliveryWindow) {
    const rd = getTimedWindowRoundsLeft(state, player.blockDeliveryWindow);
    chips.push({
      text: `No Deliveries (${formatRoundsLabel(rd)})`,
      variant: 'debuff',
      title: formatTimedWindowEndpoint(state, player.blockDeliveryWindow, 'Delivery block ends'),
    });
  }
  if (player.blockNewStoreWindow) {
    const rd = getTimedWindowRoundsLeft(state, player.blockNewStoreWindow);
    chips.push({
      text: `No New Stores (${formatRoundsLabel(rd)})`,
      variant: 'debuff',
      title: formatTimedWindowEndpoint(state, player.blockNewStoreWindow, 'New store block ends'),
    });
  }
  if (!player.isBankrupt && state.elevatorLock) {
    const lock = state.elevatorLock;
    const rd = getTimedWindowRoundsLeft(state, lock.timer);
    const roundsText = formatRoundsLabel(rd);
    if (lock.onlyPlayerId !== null) {
      if (lock.onlyPlayerId === player.id) {
        chips.push({
          text: `VIP Elevator (${roundsText})`,
          variant: 'buff',
          title: `Only ${player.name} can use elevators · ${formatTimedWindowEndpoint(state, lock.timer, 'Ends')}`,
        });
      } else {
        const vipName = state.players.find((p) => p.id === lock.onlyPlayerId)?.name ?? 'VIP';
        chips.push({
          text: `No Elevator (${roundsText})`,
          variant: 'debuff',
          title: `VIP Elevator (${vipName} only) · ${formatTimedWindowEndpoint(state, lock.timer, 'Unlocks')}`,
        });
      }
    } else if (lock.blockedPlayerId !== null) {
      if (lock.blockedPlayerId === player.id) {
        chips.push({
          text: `No Elevator (${roundsText})`,
          variant: 'debuff',
          title: formatTimedWindowEndpoint(state, lock.timer, 'Elevator unlocks'),
        });
      }
    } else {
      chips.push({
        text: `Elevator Outage (${roundsText})`,
        variant: 'debuff',
        title: formatTimedWindowEndpoint(state, lock.timer, 'Elevators reopen'),
      });
    }
  }
  if (!player.isBankrupt) {
    if (player.unlockDirNextTurn) {
      chips.push({
        text: 'Free Direction Next Turn',
        variant: 'buff',
        title: 'Can choose any movement direction on next turn',
      });
    } else if (player.reverseDirNextTurn) {
      chips.push({
        text: 'Reverse Next Turn',
        variant: 'info',
        title: 'Movement direction reverses on next turn',
      });
    }
  }
  const walkSounds = getPlayerWalkSounds(player);
  if (walkSounds.length > 0) {
    chips.push({
      text: walkSounds.map((s) => WALK_SOUND_META[s].shortChip).join('+'),
      variant: 'info',
      title: `Novelty Shoes: ${walkSounds.map((s) => WALK_SOUND_META[s].label).join(' + ')}`,
    });
  }
  return chips;
}
