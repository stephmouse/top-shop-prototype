import Peer from 'peerjs';
import type { DataConnection } from 'peerjs';
import type { AvatarSpec } from '../config/avatarTypes';
import type { SignatureStoreSpec } from '../config/signatureStore';
import { isValidGameAction } from '../engine/actions';
import type { GameAction } from '../engine/actions';
import type { GameState, PencilFace } from '../engine/types';
import { createReconnectBackoff, isTransientSignalingError, PEER_ICE_CONFIG } from './avatarSync';
import type { ReconnectBackoff } from './avatarSync';
import { classifyRemoteStateTransition, createGuestTransport, shouldAcceptActionAck } from './guestTransport';
import type { RemoteStateSyncMeta } from './guestTransport';
import { createHostRouter } from './hostRouter';
import type { HostRouter } from './hostRouter';
import { createNetLog } from './netLog';
import type { NetLogStore } from './netLog';
import {
  canClientAct,
  generateRoomCode,
  MAX_ROOM_PEERS,
  normalizeRoomCode,
  roomCodeToPeerId,
} from './protocol';
import type { HostToClientMessage, NetRole, RoomRoster } from './protocol';

export { classifyRemoteStateTransition, shouldAcceptActionAck };
export type { RemoteStateSyncMeta };

export interface MultiplayerSessionCallbacks {
  getState: () => GameState;
  onApplyHostAction: (action: GameAction) => GameState;
  onReceiveRemoteState: (state: GameState, seq: number, meta?: RemoteStateSyncMeta) => void;
  onActionAck?: () => void;
  onSyncHostState?: (state: GameState) => void;
  onSessionChange: () => void;
  onTurnPing?: (ping: { fromName: string; targetPlayerId: string; targetPlayerName: string }) => void;
  onError?: (message: string) => void;
}

export interface MultiplayerSession {
  getRole: () => NetRole;
  getRoster: () => RoomRoster | null;
  getMyPeerId: () => string;
  getSeq: () => number;
  getRoomCode: () => string | null;
  getCustomAvatars: () => Record<string, string>;
  getSyncedSignatures: () => Record<string, SignatureStoreSpec>;
  isRemotePencilSpinning: () => boolean;
  getRemotePencilStopFace: () => PencilFace | null;
  isReconnecting: () => boolean;
  isLocalTurn: (state: GameState) => boolean;
  shouldTickEscalator: () => boolean;
  hostRoom: (customCode?: string) => Promise<string>;
  joinRoom: (
    roomCode: string,
    profile: { name: string; color: string; avatar?: AvatarSpec; signatureStore?: SignatureStoreSpec }
  ) => Promise<void>;
  sendOrApplyAction: (action: GameAction) => boolean;
  broadcastHostState: (nextState: GameState, preservePencilSpin?: boolean) => void;
  notifyPencilSpin: (spinning: boolean, stopFace?: PencilFace) => void;
  sendTurnPing: () => { ok: boolean; waitSec?: number };
  assignSeat: (seatIndex: number, ownerId: string) => void;
  updateMyProfile: (profile: {
    name: string;
    color: string;
    avatar?: AvatarSpec;
    signatureStore?: SignatureStoreSpec;
  }) => void;
  kickPeer: (peerId: string) => void;
  disconnect: () => void;
  getNetLog: () => NetLogStore;
}

/** Coordinates host-authoritative or guest WebRTC multiplayer sessions over PeerJS. */
export function createMultiplayerSession(callbacks: MultiplayerSessionCallbacks): MultiplayerSession {
  let role: NetRole = 'offline';
  let hostRoomCode: string | null = null;
  let hostGeneration = 0;
  let openConns = 0;
  let hostPeer: Peer | null = null;
  let hostRouter: HostRouter | null = null;
  let hostBackoff: ReconnectBackoff | null = null;
  const connByPublicId = new Map<string, DataConnection>();
  const netLog = createNetLog();

  const guest = createGuestTransport({
    getState: callbacks.getState,
    onReceiveRemoteState: callbacks.onReceiveRemoteState,
    onActionAck: callbacks.onActionAck,
    onSessionChange: callbacks.onSessionChange,
    onTurnPing: callbacks.onTurnPing,
    onError: callbacks.onError,
    onLog: (entry) => netLog.record(entry),
    onLostSession: () => {
      if (role === 'guest') role = 'offline';
    },
  });

  function cleanup(): void {
    hostGeneration++;
    openConns = 0;
    hostBackoff?.cancel();
    hostBackoff = null;
    for (const c of connByPublicId.values()) c.close();
    connByPublicId.clear();
    hostPeer?.destroy();
    hostPeer = null;
    hostRouter = null;
    hostRoomCode = null;
    guest.cleanup();
    role = 'offline';
  }

  function currentRoster(): RoomRoster | null {
    return role === 'host' && hostRouter ? hostRouter.getRoster() : guest.getRoster();
  }

  function broadcastToGuests(msg: HostToClientMessage, excludePublicId?: string): void {
    for (const [id, conn] of connByPublicId.entries()) {
      if (id !== excludePublicId && conn.open) conn.send(msg);
    }
  }

  function attachGuestConnection(conn: DataConnection, gen: number, onRelease: () => void): void {
    let boundPublicId: string | null = null;
    let released = false;
    const release = () => {
      if (!released) {
        released = true;
        onRelease();
      }
    };

    conn.on('data', (raw) => {
      if (gen !== hostGeneration || role !== 'host' || !hostRouter) return;
      hostRouter.handleClientMessage(raw, {
        boundPublicId,
        send: (msg) => {
          if (conn.open) conn.send(msg);
        },
        close: () => conn.close(),
        onBind: (publicId) => {
          boundPublicId = publicId;
          const prev = connByPublicId.get(publicId);
          connByPublicId.set(publicId, conn);
          if (prev && prev !== conn) prev.close();
        },
      });
    });

    const handleDrop = (reason: string) => {
      if (gen !== hostGeneration) return;
      release();
      netLog.record({
        role: 'host',
        cat: 'lifecycle',
        level: 'warn',
        event: reason === 'error' ? 'host_conn_error' : 'host_conn_closed',
        peerId: boundPublicId ?? 'unbound',
      });
      if (!boundPublicId || connByPublicId.get(boundPublicId) !== conn) return;
      connByPublicId.delete(boundPublicId);
      hostRouter?.handlePeerDisconnect(boundPublicId);
    };

    conn.on('close', () => handleDrop('close'));
    conn.on('error', () => handleDrop('error'));
  }

  function hostRoom(customCode?: string): Promise<string> {
    cleanup();
    const gen = hostGeneration;
    const code = normalizeRoomCode(customCode ?? '') || generateRoomCode();
    if (code.length < 4) return Promise.reject(new Error('Room code must be at least 4 characters.'));

    role = 'host';
    hostRoomCode = code;
    netLog.record({ role: 'host', cat: 'lifecycle', event: 'host_room_start', detail: `Hosting room ${code}` });
    hostRouter = createHostRouter(code, callbacks.getState(), {
      getState: callbacks.getState,
      onApplyHostAction: callbacks.onApplyHostAction,
      onSyncHostState: callbacks.onSyncHostState,
      onSessionChange: callbacks.onSessionChange,
      onTurnPing: callbacks.onTurnPing,
      onLog: (entry) => netLog.record(entry),
      sendToPeer: (publicId, msg) => {
        const c = connByPublicId.get(publicId);
        if (c?.open) c.send(msg);
      },
      broadcast: broadcastToGuests,
      closePeer: (publicId) => {
        connByPublicId.get(publicId)?.close();
        connByPublicId.delete(publicId);
      },
    });

    return new Promise<string>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled || gen !== hostGeneration) return;
        settled = true;
        netLog.record({ role: 'host', cat: 'error', level: 'error', event: 'host_timeout', detail: 'Timed out creating room.' });
        cleanup();
        reject(new Error('Timed out creating room.'));
        callbacks.onSessionChange();
      }, 15000);

      const p = (hostPeer = new Peer(roomCodeToPeerId(code), { config: PEER_ICE_CONFIG }));
      const backoff = (hostBackoff = createReconnectBackoff(
        () => {
          if (gen === hostGeneration && !p.destroyed && p.disconnected) {
            try {
              p.reconnect();
            } catch {
              /* ignore */
            }
          }
        },
        () => {
          if (gen === hostGeneration) {
            netLog.record({
              role: 'host',
              cat: 'error',
              level: 'error',
              event: 'host_signaling_reconnect_exhausted',
              detail: 'Signaling server unreachable',
            });
            callbacks.onError?.(
              'Signaling server unreachable — active players stay connected, but new joins are paused.'
            );
          }
        }
      ));

      p.on('open', () => {
        if (gen !== hostGeneration) return;
        backoff.reset();
        netLog.record({ role: 'host', cat: 'lifecycle', event: 'host_open', detail: `Room ${code} open` });
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          callbacks.onSessionChange();
          resolve(code);
        }
      });
      p.on('disconnected', () => {
        if (gen === hostGeneration && !p.destroyed) {
          netLog.record({ role: 'host', cat: 'lifecycle', level: 'warn', event: 'host_signaling_disconnected' });
          backoff.schedule();
        }
      });
      p.on('connection', (conn) => {
        if (gen !== hostGeneration) return;
        if (openConns >= MAX_ROOM_PEERS * 2) {
          netLog.record({
            role: 'host',
            cat: 'peer',
            level: 'warn',
            event: 'host_conn_limit_drop',
            meta: { openConns },
          });
          conn.close();
          return;
        }
        openConns++;
        netLog.record({ role: 'host', cat: 'peer', event: 'host_conn_incoming', meta: { openConns } });
        attachGuestConnection(conn, gen, () => {
          openConns = Math.max(0, openConns - 1);
        });
      });
      p.on('error', (err) => {
        if (gen !== hostGeneration) return;
        const msg = err.message || 'PeerJS host error.';
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          netLog.record({ role: 'host', cat: 'error', level: 'error', event: 'host_peer_error', detail: msg });
          cleanup();
          reject(new Error(msg));
        } else if (isTransientSignalingError(err) && !backoff.isExhausted()) {
          netLog.record({ role: 'host', cat: 'lifecycle', level: 'warn', event: 'host_peer_signaling_retry', detail: msg });
          console.warn('[TopShop Net] Host signaling error (retrying):', msg);
        } else {
          netLog.record({ role: 'host', cat: 'error', level: 'error', event: 'host_peer_error', detail: msg });
          callbacks.onError?.(msg);
        }
        callbacks.onSessionChange();
      });
    });
  }

  function joinRoom(
    rawCode: string,
    profile: { name: string; color: string; avatar?: AvatarSpec; signatureStore?: SignatureStoreSpec }
  ): Promise<void> {
    cleanup();
    const code = normalizeRoomCode(rawCode);
    if (code.length < 4) return Promise.reject(new Error('Enter a valid room code.'));
    role = 'guest';
    return guest.joinRoom(code, profile);
  }

  return {
    getRole: () => role,
    getRoster: currentRoster,
    getMyPeerId: () => guest.getMyPeerId(),
    getSeq: () => (role === 'host' && hostRouter ? hostRouter.getSeq() : guest.getSeq()),
    getRoomCode: () => (role === 'host' ? hostRoomCode : guest.getRoomCode()),
    getCustomAvatars: () => (role === 'host' && hostRouter ? hostRouter.getCustomAvatars() : guest.getCustomAvatars()),
    getSyncedSignatures: () =>
      role === 'host' && hostRouter ? hostRouter.getSyncedSignatures() : guest.getSyncedSignatures(),
    isRemotePencilSpinning: () =>
      role === 'host' && hostRouter ? hostRouter.isRemotePencilSpinning() : guest.isRemotePencilSpinning(),
    getRemotePencilStopFace: () =>
      role === 'host' && hostRouter ? hostRouter.getRemotePencilStopFace() : guest.getRemotePencilStopFace(),
    isReconnecting: () => guest.isReconnecting(),
    isLocalTurn: (state) =>
      role === 'guest'
        ? guest.isLocalTurn(state)
        : canClientAct(role, currentRoster(), '', state.activePlayerIndex),
    shouldTickEscalator: () => role !== 'guest',
    hostRoom,
    joinRoom,
    sendOrApplyAction: (action) => {
      if (role === 'guest') return guest.sendAction(action);
      const curState = callbacks.getState();
      if (!canClientAct(role, currentRoster(), '', curState.activePlayerIndex) || !isValidGameAction(action)) {
        return false;
      }
      const next = callbacks.onApplyHostAction(action);
      if (role === 'host' && next !== curState) {
        netLog.record({
          role: 'host',
          cat: 'action',
          event: 'host_local_action',
          peerId: 'host',
          seq: (hostRouter?.getSeq() ?? 0) + 1,
          meta: {
            actionType: action.type,
            fromPhase: curState.phase,
            toPhase: next.phase,
            turn: next.turnNumber,
          },
        });
        hostRouter?.syncHostState(next);
      }
      return next !== curState;
    },
    broadcastHostState: (nextState, preservePencilSpin = false) => {
      if (role === 'host') hostRouter?.syncHostState(nextState, preservePencilSpin);
    },
    notifyPencilSpin: (spinning, stopFace) => {
      if (role === 'host') hostRouter?.notifyPencilSpin(spinning, stopFace);
      else if (role === 'guest') guest.notifyPencilSpin(spinning, stopFace);
    },
    sendTurnPing: () => {
      if (role === 'host' && hostRouter) return hostRouter.sendHostTurnPing();
      if (role === 'guest') return guest.sendTurnPing();
      return { ok: false };
    },
    assignSeat: (seatIndex, ownerId) => {
      if (role === 'host') hostRouter?.assignSeat(seatIndex, ownerId);
    },
    updateMyProfile: (profile) => {
      if (role === 'guest') guest.updateProfile(profile);
    },
    kickPeer: (peerId) => {
      if (role === 'host') hostRouter?.kickPeer(peerId);
    },
    disconnect: () => {
      if (role !== 'offline') {
        netLog.record({ role, cat: 'lifecycle', event: 'disconnect', detail: 'User disconnected from room.' });
      }
      cleanup();
      callbacks.onSessionChange();
    },
    getNetLog: () => netLog,
  };
}
