import { describe, expect, it } from 'vitest';
import { createSpeciesPreset, getDefaultAvatarForSeat } from '../src/config/avatarTypes';
import { applyAction, createInitialGameState } from '../src/engine/state';
import type { GameState } from '../src/engine/types';
import { createHostRouter } from '../src/net/hostRouter';
import type { HostPeerSender } from '../src/net/hostRouter';
import { createNetLog } from '../src/net/netLog';
import { HOST_TOKEN, MAX_ROOM_PEERS } from '../src/net/protocol';
import type { HostToClientMessage } from '../src/net/protocol';

interface MockConn {
  sender: HostPeerSender;
  sent: HostToClientMessage[];
  closed: boolean;
}

function createHarness(initial?: GameState) {
  let state =
    initial ??
    createInitialGameState([{ name: 'Host' }, { name: 'Guest Seat' }], {}, 42, 'stage_0');
  const broadcasts: Array<{ msg: HostToClientMessage; excludePublicId?: string }> = [];
  const directSends: Array<{ publicId: string; msg: HostToClientMessage }> = [];
  const closedPeers: string[] = [];
  const conns = new Map<string, MockConn>();
  let sessionChanges = 0;

  const router = createHostRouter('ROOM42', state, {
    getState: () => state,
    onApplyHostAction: (action) => {
      const next = applyAction(state, action);
      state = next;
      return next;
    },
    onSyncHostState: (synced) => {
      state = synced;
    },
    onSessionChange: () => {
      sessionChanges++;
    },
    sendToPeer: (publicId, msg) => {
      directSends.push({ publicId, msg });
      conns.get(publicId)?.sent.push(msg);
    },
    broadcast: (msg, excludePublicId) => {
      broadcasts.push({ msg, excludePublicId });
      for (const [pid, conn] of conns.entries()) {
        if (pid !== excludePublicId && !conn.closed) {
          conn.sent.push(msg);
        }
      }
    },
    closePeer: (publicId) => {
      closedPeers.push(publicId);
      const conn = conns.get(publicId);
      if (conn) conn.closed = true;
    },
  });

  function openMockConn(): MockConn {
    const conn: MockConn = {
      sent: [],
      closed: false,
      sender: {
        boundPublicId: null,
        send: (msg) => {
          conn.sent.push(msg);
        },
        close: () => {
          conn.closed = true;
        },
        onBind: (publicId) => {
          conn.sender.boundPublicId = publicId;
          conns.set(publicId, conn);
        },
      },
    };
    return conn;
  }

  return {
    router,
    getState: () => state,
    getSessionChanges: () => sessionChanges,
    broadcasts,
    directSends,
    closedPeers,
    openMockConn,
  };
}

describe('hostRouter security and session flows', () => {
  it('rejects HOST-token and short-token payloads without binding or adding peers', () => {
    const h = createHarness();
    const attacker = h.openMockConn();

    h.router.handleClientMessage(
      { type: 'HELLO', clientToken: HOST_TOKEN, name: 'SpoofHost', color: '#e74c3c' },
      attacker.sender
    );
    h.router.handleClientMessage(
      { type: 'HELLO', clientToken: 'short', name: 'ShortTok', color: '#e74c3c' },
      attacker.sender
    );
    h.router.handleClientMessage(
      { type: 'ACTION_REQUEST', clientToken: HOST_TOKEN, seq: 1, action: { type: 'ROLL_PENCIL', chosenFace: 4 } },
      attacker.sender
    );
    h.router.handleClientMessage(
      { type: 'UPDATE_PROFILE', clientToken: HOST_TOKEN, name: 'Hacked', color: '#111111' },
      attacker.sender
    );

    expect(attacker.sender.boundPublicId).toBeNull();
    expect(attacker.sent).toEqual([
      { type: 'ERROR', message: 'Malformed action payload.' },
      { type: 'ERROR', message: 'Malformed action payload.' },
      { type: 'ERROR', message: 'Malformed action payload.' },
      { type: 'ERROR', message: 'Malformed action payload.' },
    ]);
    expect(h.router.getRoster().peers).toHaveLength(0);
    expect(h.router.getRoster().seatOwners).toEqual([HOST_TOKEN, HOST_TOKEN]);
    expect(h.getState().phase).toBe('ROLL_PENCIL');
  });

  it('assigns opaque public IDs and never leaks secret clientTokens or peerIds', () => {
    const h = createHarness();
    const tokenA = 'secret_token_alpha_001';
    const tokenB = 'secret_token_beta_002';
    const customImg = `data:image/webp;base64,${'A'.repeat(40)}`;

    const connA = h.openMockConn();
    const connB = h.openMockConn();

    h.router.handleClientMessage(
      {
        type: 'HELLO',
        clientToken: tokenA,
        name: 'Alice',
        color: '#3498db',
        avatar: { ...getDefaultAvatarForSeat(1), customImage: customImg },
      },
      connA.sender
    );
    h.router.handleClientMessage(
      { type: 'HELLO', clientToken: tokenB, name: 'Bob', color: '#2ecc71' },
      connB.sender
    );

    const welcomeA = connA.sent.find((m) => m.type === 'WELCOME');
    const welcomeB = connB.sent.find((m) => m.type === 'WELCOME');
    expect(welcomeA?.type === 'WELCOME' ? welcomeA.myPeerId : null).toBe('guest_1');
    expect(welcomeB?.type === 'WELCOME' ? welcomeB.myPeerId : null).toBe('guest_2');

    const roster = h.router.getRoster();
    expect(roster.peers.map((p) => p.id)).toEqual(['guest_1', 'guest_2']);
    for (const peer of roster.peers) {
      expect('clientToken' in peer).toBe(false);
      expect('peerId' in peer).toBe(false);
    }

    const serialized = JSON.stringify({
      roster,
      broadcasts: h.broadcasts,
      connASent: connA.sent,
      connBSent: connB.sent,
    });
    expect(serialized).not.toContain(tokenA);
    expect(serialized).not.toContain(tokenB);
  });

  it('blocks cross-guest impersonation and re-HELLO on already-bound connections', () => {
    const h = createHarness();
    const tokenA = 'secret_token_alpha_001';
    const tokenB = 'secret_token_beta_002';
    const connA = h.openMockConn();
    const connB = h.openMockConn();

    h.router.handleClientMessage(
      { type: 'HELLO', clientToken: tokenA, name: 'Alice', color: '#3498db' },
      connA.sender
    );
    h.router.handleClientMessage(
      { type: 'HELLO', clientToken: tokenB, name: 'Bob', color: '#2ecc71' },
      connB.sender
    );

    h.router.assignSeat(0, 'guest_1');
    const seqBefore = h.router.getSeq();
    const sentBeforeB = connB.sent.length;
    const broadcastsBefore = h.broadcasts.length;

    // Guest B tries to use Guest A's token or public ID on Guest B's connection
    h.router.handleClientMessage(
      { type: 'UPDATE_PROFILE', clientToken: tokenA, name: 'Impostor', color: '#ff0000' },
      connB.sender
    );
    h.router.handleClientMessage(
      { type: 'UPDATE_PROFILE', clientToken: 'guest_1', name: 'Impostor', color: '#ff0000' },
      connB.sender
    );
    h.router.handleClientMessage(
      { type: 'ACTION_REQUEST', clientToken: tokenA, seq: seqBefore, action: { type: 'ROLL_PENCIL', chosenFace: 5 } },
      connB.sender
    );
    h.router.handleClientMessage(
      { type: 'UI_PENCIL_SPIN', clientToken: tokenA, spinning: true },
      connB.sender
    );
    // Re-HELLO with another token on bound connB must be ignored
    h.router.handleClientMessage(
      { type: 'HELLO', clientToken: 'secret_token_gamma_003', name: 'Evil', color: '#ff0000' },
      connB.sender
    );

    expect(connB.sender.boundPublicId).toBe('guest_2');
    expect(h.router.getRoster().peers).toHaveLength(2);
    expect(h.router.getRoster().peers.find((p) => p.id === 'guest_1')?.name).toBe('Alice');
    expect(h.router.isRemotePencilSpinning()).toBe(false);
    expect(h.getState().phase).toBe('ROLL_PENCIL');
    expect(h.router.getSeq()).toBe(seqBefore);
    expect(h.broadcasts.length).toBe(broadcastsBefore);
    // Short token 'guest_1' returns ERROR; mismatched bound token messages are dropped silently
    expect(connB.sent.slice(sentBeforeB)).toEqual([{ type: 'ERROR', message: 'Malformed action payload.' }]);
  });

  it('enforces turn ownership and seq ordering with STATE_SYNC resync', () => {
    const h = createHarness();
    const tokenA = 'secret_token_alpha_001';
    const connA = h.openMockConn();

    h.router.handleClientMessage(
      { type: 'HELLO', clientToken: tokenA, name: 'Alice', color: '#3498db' },
      connA.sender
    );

    // Seat 0 still belongs to HOST_TOKEN
    connA.sent.length = 0;
    h.router.handleClientMessage(
      {
        type: 'ACTION_REQUEST',
        clientToken: tokenA,
        seq: h.router.getSeq(),
        action: { type: 'ROLL_PENCIL', chosenFace: 3 },
      },
      connA.sender
    );
    expect(connA.sent[0]).toEqual({ type: 'ERROR', message: 'Not your turn.' });
    expect(connA.sent[1]?.type).toBe('STATE_SYNC');
    expect(h.getState().phase).toBe('ROLL_PENCIL');

    // Assign seat 0 to guest_1
    h.router.assignSeat(0, 'guest_1');
    const curSeq = h.router.getSeq();
    connA.sent.length = 0;

    // Stale seq triggers STATE_SYNC without applying action (echoing ackReqId)
    h.router.handleClientMessage(
      {
        type: 'ACTION_REQUEST',
        clientToken: tokenA,
        seq: curSeq - 1,
        reqId: 42,
        action: { type: 'ROLL_PENCIL', chosenFace: 3 },
      },
      connA.sender
    );
    expect(connA.sent).toHaveLength(1);
    expect(connA.sent[0]?.type).toBe('STATE_SYNC');
    expect(connA.sent[0]?.type === 'STATE_SYNC' ? connA.sent[0].ackReqId : undefined).toBe(42);
    expect(h.getState().phase).toBe('ROLL_PENCIL');

    // Matching seq applies action and increments seq
    h.router.handleClientMessage(
      {
        type: 'ACTION_REQUEST',
        clientToken: tokenA,
        seq: curSeq,
        action: { type: 'ROLL_PENCIL', chosenFace: 3 },
      },
      connA.sender
    );
    expect(h.getState().lastRoll).toBe(3);
    expect(h.router.getSeq()).toBe(curSeq + 1);
    expect(h.broadcasts.at(-1)?.msg.type).toBe('STATE_SYNC');
  });

  it('handles disconnect, clears active remote spin, and reclaims public ID on reconnect', () => {
    const h = createHarness();
    const tokenA = 'secret_token_alpha_001';
    const connA = h.openMockConn();

    h.router.handleClientMessage(
      { type: 'HELLO', clientToken: tokenA, name: 'Alice', color: '#3498db' },
      connA.sender
    );
    h.router.assignSeat(0, 'guest_1');

    h.router.handleClientMessage(
      { type: 'UI_PENCIL_SPIN', clientToken: tokenA, spinning: true },
      connA.sender
    );
    expect(h.router.isRemotePencilSpinning()).toBe(true);

    h.router.handlePeerDisconnect('guest_1');
    expect(h.router.isRemotePencilSpinning()).toBe(false);
    expect(h.router.getRoster().peers.find((p) => p.id === 'guest_1')?.connected).toBe(false);
    expect(h.broadcasts.some((b) => b.msg.type === 'UI_PENCIL_SPIN' && b.msg.spinning === false)).toBe(true);

    const connA2 = h.openMockConn();
    h.router.handleClientMessage(
      { type: 'HELLO', clientToken: tokenA, name: 'Alice', color: '#3498db' },
      connA2.sender
    );
    const welcome = connA2.sent.find((m) => m.type === 'WELCOME');
    expect(welcome?.type === 'WELCOME' ? welcome.myPeerId : null).toBe('guest_1');
    expect(h.router.getRoster().peers).toHaveLength(1);
    expect(h.router.getRoster().peers[0]?.connected).toBe(true);
  });

  it('kicks peers cleanly and enforces MAX_ROOM_PEERS cap', () => {
    const h = createHarness();
    const tokenA = 'secret_token_alpha_001';
    const customImg = `data:image/webp;base64,${'C'.repeat(40)}`;
    const connA = h.openMockConn();

    h.router.handleClientMessage(
      {
        type: 'HELLO',
        clientToken: tokenA,
        name: 'Alice',
        color: '#3498db',
        avatar: { ...getDefaultAvatarForSeat(1), customImage: customImg },
      },
      connA.sender
    );
    expect(h.router.getCustomAvatars().guest_1).toBe(customImg);
    expect(h.router.getRoster().seatOwners[1]).toBe('guest_1');

    h.router.kickPeer('guest_1');
    expect(connA.closed).toBe(true);
    expect(connA.sent.at(-1)).toEqual({ type: 'ERROR', message: 'You were removed by the host.' });
    expect(h.router.getRoster().peers).toHaveLength(0);
    expect(h.router.getRoster().seatOwners[1]).toBe(HOST_TOKEN);
    expect(h.router.getCustomAvatars().guest_1).toBeUndefined();

    // Token mapping was cleared on kick, so a friend who glitched out can still rejoin cleanly
    const rejoin = h.openMockConn();
    h.router.handleClientMessage(
      { type: 'HELLO', clientToken: tokenA, name: 'Alice', color: '#3498db' },
      rejoin.sender
    );
    const rejoinWelcome = rejoin.sent.find((m) => m.type === 'WELCOME');
    expect(rejoinWelcome?.type === 'WELCOME' ? rejoinWelcome.myPeerId : null).toBe('guest_2');

    for (let i = 1; i < MAX_ROOM_PEERS; i++) {
      const c = h.openMockConn();
      h.router.handleClientMessage(
        { type: 'HELLO', clientToken: `room_member_token_${i}`, name: `P${i}`, color: '#3498db' },
        c.sender
      );
      expect(c.closed).toBe(false);
    }

    const overflow = h.openMockConn();
    h.router.handleClientMessage(
      { type: 'HELLO', clientToken: 'overflow_token_999', name: 'Extra', color: '#3498db' },
      overflow.sender
    );
    expect(overflow.closed).toBe(true);
    expect(overflow.sent).toEqual([{ type: 'ERROR', message: 'Room is full.' }]);
  });

  it('evicts disconnected ghost peers when room is at MAX_ROOM_PEERS (preferring spectators first)', () => {
    const h = createHarness();
    for (let i = 0; i < MAX_ROOM_PEERS; i++) {
      const c = h.openMockConn();
      h.router.handleClientMessage(
        { type: 'HELLO', clientToken: `member_token_00${i}`, name: `P${i}`, color: '#3498db' },
        c.sender
      );
      expect(c.closed).toBe(false);
    }

    // guest_1 claimed seat 1; guest_2..guest_8 are spectators. Disconnect both guest_1 and guest_2.
    h.router.handlePeerDisconnect('guest_1');
    h.router.handlePeerDisconnect('guest_2');

    // New joiner must succeed by evicting disconnected spectator guest_2 first, preserving seated guest_1.
    const newcomer = h.openMockConn();
    h.router.handleClientMessage(
      { type: 'HELLO', clientToken: 'fresh_token_009', name: 'Newcomer', color: '#2ecc71' },
      newcomer.sender
    );
    expect(newcomer.closed).toBe(false);
    expect(newcomer.sent.find((m) => m.type === 'WELCOME')).toBeDefined();
    expect(h.router.getRoster().peers).toHaveLength(MAX_ROOM_PEERS);
    expect(h.router.getRoster().peers.some((p) => p.id === 'guest_2')).toBe(false);
    expect(h.router.getRoster().peers.some((p) => p.id === 'guest_1')).toBe(true);
    expect(h.router.getRoster().seatOwners[1]).toBe('guest_1');

    // Disconnect every connected peer (0 online); another fresh joiner must still succeed.
    for (const peer of h.router.getRoster().peers) {
      if (peer.connected) h.router.handlePeerDisconnect(peer.id);
    }
    const afterAllLeft = h.openMockConn();
    h.router.handleClientMessage(
      { type: 'HELLO', clientToken: 'fresh_token_010', name: 'LateJoin', color: '#9b59b6' },
      afterAllLeft.sender
    );
    expect(afterAllLeft.closed).toBe(false);
    expect(afterAllLeft.sent.find((m) => m.type === 'WELCOME')).toBeDefined();
    expect(h.router.getRoster().peers).toHaveLength(MAX_ROOM_PEERS);
  });

  it('broadcasts turn reminder pings from waiting guests with escalating burst cooldown (Item 21)', () => {
    let state = createInitialGameState([{ name: 'Host' }, { name: 'Guest' }], {}, 42, 'stage_0');
    let now = 1000;
    const hostPings: Array<{ fromName: string; targetPlayerId: string; targetPlayerName: string }> = [];
    const conns = new Map<string, MockConn>();
    const broadcasts: HostToClientMessage[] = [];

    const router = createHostRouter('PING01', state, {
      getState: () => state,
      onApplyHostAction: (action) => {
        state = applyAction(state, action);
        return state;
      },
      onSyncHostState: (synced) => {
        state = synced;
      },
      onSessionChange: () => {},
      onTurnPing: (ping) => hostPings.push(ping),
      nowMs: () => now,
      sendToPeer: (pid, msg) => conns.get(pid)?.sent.push(msg),
      broadcast: (msg, exclude) => {
        broadcasts.push(msg);
        for (const [pid, c] of conns.entries()) {
          if (pid !== exclude && !c.closed) c.sent.push(msg);
        }
      },
      closePeer: () => {},
    });

    const guestConn: MockConn = {
      sent: [],
      closed: false,
      sender: {
        boundPublicId: null,
        send: (msg) => guestConn.sent.push(msg),
        close: () => { guestConn.closed = true; },
        onBind: (pid) => {
          guestConn.sender.boundPublicId = pid;
          conns.set(pid, guestConn);
        },
      },
    };
    router.handleClientMessage(
      { type: 'HELLO', clientToken: 'guest_ping_tok_1', name: 'Dan', color: '#3498db' },
      guestConn.sender
    );

    // Waiting guest (activePlayerIndex is 0 / Host) can send 3 pings spaced by >= 1s
    router.handleClientMessage({ type: 'UI_TURN_PING', clientToken: 'guest_ping_tok_1' }, guestConn.sender);
    expect(hostPings).toEqual([{ fromName: 'Dan', targetPlayerId: 'p_1', targetPlayerName: 'Host' }]);

    // Within 1s -> blocked by 1s cooldown
    now += 400;
    router.handleClientMessage({ type: 'UI_TURN_PING', clientToken: 'guest_ping_tok_1' }, guestConn.sender);
    expect(hostPings).toHaveLength(1);
    expect(guestConn.sent.at(-1)).toEqual({ type: 'ERROR', message: 'Ping cooldown (1s).' });

    // Pings #2 and #3 succeed after 1s each
    now += 700; // 2100
    router.handleClientMessage({ type: 'UI_TURN_PING', clientToken: 'guest_ping_tok_1' }, guestConn.sender);
    now += 1000; // 3100
    router.handleClientMessage({ type: 'UI_TURN_PING', clientToken: 'guest_ping_tok_1' }, guestConn.sender);
    expect(hostPings).toHaveLength(3);

    // 4th rapid ping within 10s triggers 12s spam lockout
    now += 1000; // 4100
    router.handleClientMessage({ type: 'UI_TURN_PING', clientToken: 'guest_ping_tok_1' }, guestConn.sender);
    expect(hostPings).toHaveLength(3);
    expect(guestConn.sent.at(-1)).toEqual({ type: 'ERROR', message: 'Ping cooldown (12s).' });

    // Still locked at +5s, unlocked after +12s
    now += 5000;
    router.handleClientMessage({ type: 'UI_TURN_PING', clientToken: 'guest_ping_tok_1' }, guestConn.sender);
    expect(hostPings).toHaveLength(3);
    now += 8000;
    router.handleClientMessage({ type: 'UI_TURN_PING', clientToken: 'guest_ping_tok_1' }, guestConn.sender);
    expect(hostPings).toHaveLength(4);
    expect(broadcasts.filter((m) => m.type === 'UI_TURN_PING')).toHaveLength(4);
  });

  it('echoes ackReqId on no-op/wrong-turn resyncs and preserves pencil spin when preservePencilSpin is true', () => {
    const h = createHarness();
    const tokenA = 'secret_token_alpha_001';
    const connA = h.openMockConn();

    h.router.handleClientMessage(
      { type: 'HELLO', clientToken: tokenA, name: 'Alice', color: '#3498db' },
      connA.sender
    );

    // Wrong turn resync echoes ackReqId
    connA.sent.length = 0;
    h.router.handleClientMessage(
      {
        type: 'ACTION_REQUEST',
        clientToken: tokenA,
        seq: h.router.getSeq(),
        reqId: 11,
        action: { type: 'ADVANCE_STEP' },
      },
      connA.sender
    );
    const wrongTurnSync = connA.sent.find((m) => m.type === 'STATE_SYNC');
    expect(wrongTurnSync?.type === 'STATE_SYNC' ? wrongTurnSync.ackReqId : undefined).toBe(11);

    // Assign seat 0 to guest_1; no-op action (ADVANCE_STEP during ROLL_PENCIL) echoes ackReqId
    h.router.assignSeat(0, 'guest_1');
    connA.sent.length = 0;
    h.router.handleClientMessage(
      {
        type: 'ACTION_REQUEST',
        clientToken: tokenA,
        seq: h.router.getSeq(),
        reqId: 12,
        action: { type: 'ADVANCE_STEP' },
      },
      connA.sender
    );
    const noopSync = connA.sent.find((m) => m.type === 'STATE_SYNC');
    expect(noopSync?.type === 'STATE_SYNC' ? noopSync.ackReqId : undefined).toBe(12);

    // Preserve active guest pencil spin during cosmetic host profile sync
    h.router.handleClientMessage(
      { type: 'UI_PENCIL_SPIN', clientToken: tokenA, spinning: true },
      connA.sender
    );
    expect(h.router.isRemotePencilSpinning()).toBe(true);

    const renamed = {
      ...h.getState(),
      players: h.getState().players.map((p, i) => (i === 1 ? { ...p, name: 'Host Renamed' } : p)),
    };
    h.router.syncHostState(renamed, true);
    expect(h.router.isRemotePencilSpinning()).toBe(true);
    const preservedBroadcast = h.broadcasts.at(-1)?.msg;
    expect(preservedBroadcast?.type === 'STATE_SYNC' ? preservedBroadcast.pencilSpinning : false).toBe(true);

    h.router.syncHostState(renamed);
    expect(h.router.isRemotePencilSpinning()).toBe(false);
  });

  it('syncs full guest standee and clears walkSound when unset (Bug 3.3)', () => {
    const h = createHarness();
    const tokenA = 'secret_token_alpha_001';
    const connA = h.openMockConn();
    const dolphin = { ...createSpeciesPreset('dolphin'), walkSound: 'honk' as const };

    h.router.handleClientMessage(
      { type: 'HELLO', clientToken: tokenA, name: 'Alice', color: '#3498db', avatar: dolphin },
      connA.sender
    );

    expect(h.getState().players[1]?.avatar?.species).toBe('dolphin');
    expect(h.getState().players[1]?.avatar?.walkSound).toBe('honk');

    // Updating guest standee to another species with no walkSound updates species and clears walkSound
    const robin = createSpeciesPreset('robin');
    h.router.handleClientMessage(
      { type: 'UPDATE_PROFILE', clientToken: tokenA, name: 'Alice', color: '#3498db', avatar: robin },
      connA.sender
    );

    expect(h.getState().players[1]?.avatar?.species).toBe('robin');
    expect(h.getState().players[1]?.avatar?.walkSound).toBeUndefined();
  });

  it('echoes targeted STATE_SYNC with ackReqId when guest sends non-ADVANCE_STEP action during ESCALATOR_RIDE', () => {
    const base = createInitialGameState([{ name: 'Host' }, { name: 'Guest' }], {}, 42, 'stage_0');
    const escState: GameState = { ...base, phase: 'ESCALATOR_RIDE', activePlayerIndex: 1 };
    const h = createHarness(escState);
    const token = 'secret_token_esc_001';
    const conn = h.openMockConn();

    h.router.handleClientMessage(
      { type: 'HELLO', clientToken: token, name: 'Guest', color: '#3498db' },
      conn.sender
    );
    h.router.assignSeat(1, 'guest_1');
    conn.sent.length = 0;

    h.router.handleClientMessage(
      {
        type: 'ACTION_REQUEST',
        clientToken: token,
        seq: h.router.getSeq(),
        reqId: 99,
        action: { type: 'CANCEL_MOVE' },
      },
      conn.sender
    );

    expect(conn.sent).toHaveLength(1);
    const reply = conn.sent[0]!;
    expect(reply.type).toBe('STATE_SYNC');
    if (reply.type === 'STATE_SYNC') {
      expect(reply.ackReqId).toBe(99);
      expect(reply.seq).toBe(h.router.getSeq());
    }
  });

  it('records diagnostic host logs across lifecycle/action events without leaking clientToken', () => {
    const state = createInitialGameState([{ name: 'Host' }, { name: 'Guest' }], {}, 42, 'stage_0');
    const netLog = createNetLog(() => 1_700_000_000_000);
    let cur = state;
    const conns = new Map<string, MockConn>();
    const router = createHostRouter('LOG99', state, {
      getState: () => cur,
      onApplyHostAction: (action) => {
        cur = applyAction(cur, action);
        return cur;
      },
      onSyncHostState: (synced) => {
        cur = synced;
      },
      onSessionChange: () => {},
      onLog: (entry) => netLog.record(entry),
      sendToPeer: (pid, msg) => conns.get(pid)?.sent.push(msg),
      broadcast: () => {},
      closePeer: () => {},
    });

    const token = 'very_secret_guest_token_abc123';
    const conn: MockConn = {
      sent: [],
      closed: false,
      sender: {
        boundPublicId: null,
        send: (msg) => conn.sent.push(msg),
        close: () => { conn.closed = true; },
        onBind: (pid) => {
          conn.sender.boundPublicId = pid;
          conns.set(pid, conn);
        },
      },
    };

    router.handleClientMessage({ type: 'HELLO', clientToken: token, name: 'Bob', color: '#3498db' }, conn.sender);
    router.assignSeat(0, 'guest_1');
    router.handleClientMessage(
      { type: 'ACTION_REQUEST', clientToken: token, seq: 1, reqId: 1, action: { type: 'ROLL_PENCIL', chosenFace: 3 } },
      conn.sender
    );
    router.handleClientMessage(
      { type: 'ACTION_REQUEST', clientToken: token, seq: router.getSeq(), reqId: 2, action: { type: 'ROLL_PENCIL', chosenFace: 4 } },
      conn.sender
    );
    router.handlePeerDisconnect('guest_1');

    const events = netLog.getEntries().map((e) => e.event);
    expect(events).toContain('peer_hello');
    expect(events).toContain('seat_assigned');
    expect(events).toContain('action_stale_seq');
    expect(events).toContain('action_applied');
    expect(events).toContain('state_sync_out');
    expect(events).toContain('peer_disconnect');

    const serialized = JSON.stringify(netLog.getEntries());
    expect(serialized).not.toContain(token);
  });
});
