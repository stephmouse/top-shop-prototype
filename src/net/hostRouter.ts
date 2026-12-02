import { stripAvatarCustomImage } from '../config/avatarTypes';
import type { SignatureStoreSpec } from '../config/signatureStore';
import type { GameAction } from '../engine/actions';
import type { GameState, PencilFace } from '../engine/types';
import { applyPeerSeatProfiles, createAvatarSyncStore } from './avatarSync';
import type { NetLogInput, NetLogSink } from './netLog';
import {
  assignSeatOwner,
  createDefaultRoster,
  HOST_TOKEN,
  isValidClientMessage,
  MAX_ROOM_PEERS,
  removePeerFromRoster,
  resizeRosterSeats,
  upsertPeerInRoster,
} from './protocol';
import type { ClientToHostMessage, HostToClientMessage, RoomRoster } from './protocol';
import { createSignatureSyncStore } from './signatureSync';
import { packWireGameState } from './wireState';

export interface HostPeerSender {
  boundPublicId: string | null;
  send: (msg: HostToClientMessage) => void;
  close: () => void;
  onBind: (publicId: string) => void;
}

export interface HostRouterCallbacks {
  getState: () => GameState;
  onApplyHostAction: (action: GameAction) => GameState;
  onSyncHostState?: (state: GameState) => void;
  onSessionChange: () => void;
  onTurnPing?: (ping: { fromName: string; targetPlayerId: string; targetPlayerName: string }) => void;
  onLog?: NetLogSink;
  nowMs?: () => number;
  sendToPeer: (publicId: string, msg: HostToClientMessage) => void;
  broadcast: (msg: HostToClientMessage, excludePublicId?: string) => void;
  closePeer: (publicId: string) => void;
}

export interface HostRouter {
  getRoster: () => RoomRoster;
  getSeq: () => number;
  getCustomAvatars: () => Record<string, string>;
  getSyncedSignatures: () => Record<string, SignatureStoreSpec>;
  isRemotePencilSpinning: () => boolean;
  getRemotePencilStopFace: () => PencilFace | null;
  handleClientMessage: (raw: unknown, sender: HostPeerSender) => void;
  handlePeerDisconnect: (publicId: string) => void;
  syncHostState: (nextState: GameState, preservePencilSpin?: boolean) => void;
  notifyPencilSpin: (spinning: boolean, stopFace?: PencilFace) => void;
  sendHostTurnPing: () => { ok: boolean; waitSec?: number };
  assignSeat: (seatIndex: number, ownerId: string) => void;
  kickPeer: (publicId: string) => void;
}

/** Pure, transport-agnostic host message and seat/state coordinator. */
export function createHostRouter(
  roomCode: string,
  initialState: GameState,
  callbacks: HostRouterCallbacks
): HostRouter {
  let roster: RoomRoster = createDefaultRoster(roomCode, initialState.players.length);
  let seq = 1;
  let nextGuestNum = 0;
  let remotePencilSpinning = false;
  let remotePencilStopFace: PencilFace | null = null;
  const tokenToPublicId = new Map<string, string>();
  const pingStates = new Map<string, { lastAt: number; recent: number[]; blockedUntil: number }>();
  const avatarSync = createAvatarSyncStore();
  avatarSync.refreshHostMap(initialState, roster);
  const signatureSync = createSignatureSyncStore();
  signatureSync.refreshHostMap(initialState, roster);
  const logHost = (input: Omit<NetLogInput, 'role'>) => callbacks.onLog?.({ ...input, role: 'host' });

  function attemptTurnPing(senderId: string, fromName: string): { ok: boolean; waitSec?: number } {
    const curState = callbacks.getState();
    if (curState.phase === 'GAME_OVER') return { ok: false };
    const now = (callbacks.nowMs ?? Date.now)();
    const entry = pingStates.get(senderId) ?? { lastAt: -Infinity, recent: [], blockedUntil: 0 };
    if (now < entry.blockedUntil) {
      return { ok: false, waitSec: Math.max(1, Math.ceil((entry.blockedUntil - now) / 1000)) };
    }
    if (now - entry.lastAt < 1000) {
      return { ok: false, waitSec: 1 };
    }
    const recent = entry.recent.filter((ts) => now - ts <= 10_000);
    if (recent.length >= 3) {
      const blockedUntil = now + 12_000;
      pingStates.set(senderId, { lastAt: entry.lastAt, recent: [], blockedUntil });
      return { ok: false, waitSec: 12 };
    }
    pingStates.set(senderId, { lastAt: now, recent: [...recent, now], blockedUntil: 0 });
    const active = curState.players[curState.activePlayerIndex];
    if (!active) return { ok: false };
    const ping = { fromName, targetPlayerId: active.id, targetPlayerName: active.name };
    callbacks.broadcast({ type: 'UI_TURN_PING', ...ping });
    callbacks.onTurnPing?.(ping);
    return { ok: true };
  }

  function deleteTokenMappingsForPeer(publicId: string): void {
    for (const [token, mappedId] of tokenToPublicId.entries()) {
      if (mappedId === publicId) tokenToPublicId.delete(token);
    }
  }

  function evictDisconnectedPeer(): boolean {
    const victim =
      roster.peers.find((p) => !p.connected && !roster.seatOwners.includes(p.id)) ??
      roster.peers.find((p) => !p.connected);
    if (!victim) return false;
    avatarSync.removePeerImage(victim.id);
    signatureSync.removePeerSpec(victim.id);
    deleteTokenMappingsForPeer(victim.id);
    roster = removePeerFromRoster(roster, victim.id);
    logHost({ cat: 'peer', level: 'warn', event: 'peer_evicted', peerId: victim.id });
    return true;
  }

  function sendTargetSync(sender: HostPeerSender, curState = callbacks.getState(), ackReqId?: number): void {
    sender.send({
      type: 'STATE_SYNC',
      seq,
      ...(ackReqId !== undefined ? { ackReqId } : {}),
      roster,
      state: packWireGameState(curState),
      pencilSpinning: remotePencilSpinning,
    });
  }

  function clearRemoteSpin(activeIdx = callbacks.getState().activePlayerIndex): void {
    if (!remotePencilSpinning && remotePencilStopFace === null) return;
    remotePencilSpinning = false;
    remotePencilStopFace = null;
    callbacks.broadcast({
      type: 'UI_PENCIL_SPIN',
      spinning: false,
      activePlayerIndex: activeIdx,
    });
  }

  function syncAvatars(forceTarget?: HostPeerSender, excludePublicId?: string): void {
    const { map, diffs } = avatarSync.refreshHostMap(callbacks.getState(), roster);
    for (const diff of diffs) {
      callbacks.broadcast(
        { type: 'AVATAR_PUT', key: diff.key, dataUrl: diff.dataUrl },
        excludePublicId
      );
    }
    if (forceTarget) {
      for (const [key, dataUrl] of Object.entries(map)) {
        forceTarget.send({ type: 'AVATAR_PUT', key, dataUrl });
      }
    }
  }

  function syncSignatures(forceTarget?: HostPeerSender, excludePublicId?: string): void {
    const { map, diffs } = signatureSync.refreshHostMap(callbacks.getState(), roster);
    for (const diff of diffs) {
      callbacks.broadcast(
        { type: 'SIGNATURE_PUT', key: diff.key, signatureStore: diff.signatureStore },
        excludePublicId
      );
    }
    if (forceTarget && Object.keys(map).length > 0) {
      forceTarget.send({ type: 'SIGNATURE_SYNC', signatures: map });
    }
  }

  function syncSeatProfiles(baseState = callbacks.getState()): { state: GameState; changed: boolean } {
    const next = applyPeerSeatProfiles(baseState, roster);
    if (next !== baseState) {
      callbacks.onSyncHostState?.(next);
      return { state: next, changed: true };
    }
    return { state: baseState, changed: false };
  }

  function syncHostState(nextState: GameState, preservePencilSpin = false): void {
    roster = resizeRosterSeats(roster, nextState.players.length);
    const { state: synced } = syncSeatProfiles(nextState);
    seq++;
    if (!preservePencilSpin) {
      remotePencilSpinning = false;
      remotePencilStopFace = null;
    }
    callbacks.broadcast({
      type: 'STATE_SYNC',
      seq,
      roster,
      state: packWireGameState(synced),
      pencilSpinning: preservePencilSpin ? remotePencilSpinning : false,
    });
    logHost({
      cat: 'sync',
      event: 'state_sync_out',
      seq,
      meta: {
        phase: synced.phase,
        turn: synced.turnNumber,
        activeIdx: synced.activePlayerIndex,
        preservePencilSpin,
      },
    });
    syncAvatars();
    syncSignatures();
  }

  function handleHello(msg: Extract<ClientToHostMessage, { type: 'HELLO' }>, sender: HostPeerSender): void {
    let publicId = tokenToPublicId.get(msg.clientToken);
    if (sender.boundPublicId !== null && sender.boundPublicId !== publicId) return;
    const isReconnect = Boolean(publicId);

    if (!publicId) {
      if (roster.peers.length >= MAX_ROOM_PEERS && !evictDisconnectedPeer()) {
        logHost({ cat: 'peer', level: 'warn', event: 'peer_room_full', detail: `Rejected ${msg.name}` });
        sender.send({ type: 'ERROR', message: 'Room is full.' });
        sender.close();
        return;
      }
      publicId = `guest_${++nextGuestNum}`;
      tokenToPublicId.set(msg.clientToken, publicId);
    }

    sender.onBind(publicId);
    avatarSync.setPeerImage(publicId, msg.avatar?.customImage);
    signatureSync.setPeerSpec(publicId, msg.signatureStore);
    const peerAvatar = stripAvatarCustomImage(msg.avatar);
    roster = upsertPeerInRoster(roster, {
      id: publicId,
      name: msg.name,
      color: msg.color,
      ...(peerAvatar ? { avatar: peerAvatar } : {}),
      ...(msg.signatureStore ? { signatureStore: msg.signatureStore } : {}),
      connected: true,
    });

    const { state: synced, changed: seatChanged } = syncSeatProfiles();
    if (seatChanged) seq++;

    sender.send({
      type: 'WELCOME',
      seq,
      myPeerId: publicId,
      roster,
      state: packWireGameState(synced),
    });

    if (seatChanged) {
      callbacks.broadcast(
        {
          type: 'STATE_SYNC',
          seq,
          roster,
          state: packWireGameState(synced),
          pencilSpinning: remotePencilSpinning,
        },
        publicId
      );
    } else {
      callbacks.broadcast({ type: 'ROSTER_SYNC', roster }, publicId);
    }

    syncAvatars(sender, publicId);
    syncSignatures(sender, publicId);
    logHost({
      cat: 'peer',
      event: 'peer_hello',
      peerId: publicId,
      seq,
      detail: `${msg.name} ${isReconnect ? 'reconnected' : 'joined'}`,
      meta: { reconnected: isReconnect, seatChanged },
    });
    callbacks.onSessionChange();
  }

  function handleUpdateProfile(
    msg: Extract<ClientToHostMessage, { type: 'UPDATE_PROFILE' }>,
    publicId: string
  ): void {
    avatarSync.setPeerImage(publicId, msg.avatar?.customImage);
    signatureSync.setPeerSpec(publicId, msg.signatureStore);
    const peerAvatar = stripAvatarCustomImage(msg.avatar);
    roster = upsertPeerInRoster(
      roster,
      {
        id: publicId,
        name: msg.name.trim().slice(0, 20) || 'Guest',
        color: msg.color,
        ...(peerAvatar ? { avatar: peerAvatar } : {}),
        ...(msg.signatureStore ? { signatureStore: msg.signatureStore } : {}),
        connected: true,
      },
      false
    );

    const { state: synced, changed: seatChanged } = syncSeatProfiles();
    if (seatChanged) {
      seq++;
      callbacks.broadcast({
        type: 'STATE_SYNC',
        seq,
        roster,
        state: packWireGameState(synced),
        pencilSpinning: remotePencilSpinning,
      });
    } else {
      callbacks.broadcast({ type: 'ROSTER_SYNC', roster });
    }
    syncAvatars();
    syncSignatures();
    callbacks.onSessionChange();
  }

  return {
    getRoster: () => roster,
    getSeq: () => seq,
    getCustomAvatars: () => avatarSync.getMap(),
    getSyncedSignatures: () => signatureSync.getMap(),
    isRemotePencilSpinning: () => remotePencilSpinning,
    getRemotePencilStopFace: () => remotePencilStopFace,

    handleClientMessage: (raw, sender) => {
      if (!isValidClientMessage(raw) || raw.clientToken === HOST_TOKEN) {
        logHost({
          cat: 'peer',
          level: 'warn',
          event: 'peer_malformed',
          peerId: sender.boundPublicId ?? 'unbound',
        });
        sender.send({ type: 'ERROR', message: 'Malformed action payload.' });
        return;
      }
      if (raw.type === 'HELLO') {
        handleHello(raw, sender);
        return;
      }

      const publicId = sender.boundPublicId;
      if (!publicId || tokenToPublicId.get(raw.clientToken) !== publicId) {
        logHost({
          cat: 'peer',
          level: 'warn',
          event: 'peer_unbound_drop',
          peerId: publicId ?? 'unbound',
          meta: { msgType: raw.type },
        });
        return;
      }

      if (raw.type === 'PING') {
        sender.send({ type: 'PONG', ts: raw.ts });
        return;
      }
      if (raw.type === 'UPDATE_PROFILE') {
        handleUpdateProfile(raw, publicId);
        return;
      }
      if (raw.type === 'UI_TURN_PING') {
        const peer = roster.peers.find((p) => p.id === publicId);
        const res = attemptTurnPing(publicId, peer?.name ?? 'Guest');
        if (!res.ok && res.waitSec) {
          sender.send({ type: 'ERROR', message: `Ping cooldown (${res.waitSec}s).` });
        }
        return;
      }

      const curState = callbacks.getState();
      if (roster.seatOwners[curState.activePlayerIndex] !== publicId) {
        logHost({
          cat: 'action',
          level: 'warn',
          event: 'action_wrong_turn',
          peerId: publicId,
          seq,
          reqId: raw.type === 'ACTION_REQUEST' ? raw.reqId : undefined,
          meta: { msgType: raw.type, activeIdx: curState.activePlayerIndex },
        });
        sender.send({ type: 'ERROR', message: 'Not your turn.' });
        if (raw.type === 'ACTION_REQUEST') sendTargetSync(sender, curState, raw.reqId);
        return;
      }

      if (raw.type === 'ACTION_REQUEST') {
        const inEscalator = curState.phase === 'ESCALATOR_RIDE' || curState.phase === 'ESCALATOR_UNDO';
        if (inEscalator && raw.action.type !== 'ADVANCE_STEP') {
          logHost({
            cat: 'action',
            level: 'warn',
            event: 'action_escalator_resync',
            peerId: publicId,
            seq,
            reqId: raw.reqId,
            meta: { actionType: raw.action.type, phase: curState.phase },
          });
          sendTargetSync(sender, curState, raw.reqId);
          return;
        }
        if (raw.seq !== seq) {
          logHost({
            cat: 'action',
            level: 'warn',
            event: 'action_stale_seq',
            peerId: publicId,
            seq,
            reqId: raw.reqId,
            meta: { clientSeq: raw.seq, hostSeq: seq, actionType: raw.action.type },
          });
          sendTargetSync(sender, curState, raw.reqId);
          return;
        }
        const nextState = callbacks.onApplyHostAction(raw.action);
        if (nextState !== curState) {
          logHost({
            cat: 'action',
            event: 'action_applied',
            peerId: publicId,
            seq: seq + 1,
            reqId: raw.reqId,
            meta: {
              actionType: raw.action.type,
              fromPhase: curState.phase,
              toPhase: nextState.phase,
              turn: nextState.turnNumber,
            },
          });
          syncHostState(nextState);
        } else {
          logHost({
            cat: 'action',
            level: 'warn',
            event: 'action_noop',
            peerId: publicId,
            seq,
            reqId: raw.reqId,
            meta: { actionType: raw.action.type, phase: curState.phase },
          });
          sendTargetSync(sender, curState, raw.reqId);
        }
        return;
      }

      if (raw.type === 'UI_PENCIL_SPIN') {
        remotePencilSpinning = raw.spinning;
        remotePencilStopFace = raw.spinning ? null : (raw.stopFace ?? null);
        callbacks.broadcast(
          {
            type: 'UI_PENCIL_SPIN',
            spinning: raw.spinning,
            activePlayerIndex: curState.activePlayerIndex,
            ...(raw.stopFace !== undefined ? { stopFace: raw.stopFace } : {}),
          },
          publicId
        );
        callbacks.onSessionChange();
      }
    },

    handlePeerDisconnect: (publicId) => {
      const existing = roster.peers.find((p) => p.id === publicId);
      if (!existing) return;
      const activeIdx = callbacks.getState().activePlayerIndex;
      const wasActive = roster.seatOwners[activeIdx] === publicId;
      roster = upsertPeerInRoster(roster, { ...existing, connected: false }, false);
      callbacks.broadcast({ type: 'ROSTER_SYNC', roster });
      if (wasActive) clearRemoteSpin(activeIdx);
      logHost({
        cat: 'peer',
        level: 'warn',
        event: 'peer_disconnect',
        peerId: publicId,
        seq,
        detail: `${existing.name} disconnected`,
        meta: { wasActive },
      });
      callbacks.onSessionChange();
    },

    syncHostState,

    notifyPencilSpin: (spinning, stopFace) => {
      remotePencilSpinning = spinning;
      remotePencilStopFace = spinning ? null : (stopFace ?? null);
      callbacks.broadcast({
        type: 'UI_PENCIL_SPIN',
        spinning,
        activePlayerIndex: callbacks.getState().activePlayerIndex,
        ...(stopFace !== undefined ? { stopFace } : {}),
      });
    },

    sendHostTurnPing: () => {
      const peerLabel =
        callbacks.getState().players.find((_, i) => roster.seatOwners[i] === HOST_TOKEN)?.name ?? 'Host';
      return attemptTurnPing(HOST_TOKEN, peerLabel);
    },

    assignSeat: (seatIndex, ownerId) => {
      const targetOwner = ownerId || HOST_TOKEN;
      roster = assignSeatOwner(roster, seatIndex, targetOwner);
      logHost({
        cat: 'peer',
        event: 'seat_assigned',
        peerId: targetOwner === HOST_TOKEN ? 'host' : targetOwner,
        meta: { seatIndex },
      });
      const { state: synced, changed } = syncSeatProfiles();
      if (changed) {
        syncHostState(synced);
      } else {
        callbacks.broadcast({ type: 'ROSTER_SYNC', roster });
        if (seatIndex === callbacks.getState().activePlayerIndex) clearRemoteSpin(seatIndex);
      }
      callbacks.onSessionChange();
    },

    kickPeer: (publicId) => {
      const activeIdx = callbacks.getState().activePlayerIndex;
      const wasActive = roster.seatOwners[activeIdx] === publicId;
      callbacks.sendToPeer(publicId, { type: 'ERROR', message: 'You were removed by the host.' });
      callbacks.closePeer(publicId);
      avatarSync.removePeerImage(publicId);
      signatureSync.removePeerSpec(publicId);
      deleteTokenMappingsForPeer(publicId);
      roster = removePeerFromRoster(roster, publicId);
      callbacks.broadcast({ type: 'ROSTER_SYNC', roster });
      syncAvatars();
      syncSignatures();
      if (wasActive) clearRemoteSpin(activeIdx);
      logHost({ cat: 'peer', level: 'warn', event: 'peer_kicked', peerId: publicId, seq });
      callbacks.onSessionChange();
    },
  };
}
