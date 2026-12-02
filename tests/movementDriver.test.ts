import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInitialGameState } from '../src/engine/state';
import { createNetLog } from '../src/net/netLog';
import type { MultiplayerSession } from '../src/net/session';
import { createMovementDriver } from '../src/ui/movementDriver';

function createMockSession(sendResult = true): MultiplayerSession {
  return {
    getRole: () => 'guest',
    getRoster: () => null,
    getMyPeerId: () => 'guest_1',
    getSeq: () => 1,
    getRoomCode: () => 'ROOM42',
    getCustomAvatars: () => ({}),
    getSyncedSignatures: () => ({}),
    isRemotePencilSpinning: () => false,
    getRemotePencilStopFace: () => null,
    isReconnecting: () => false,
    isLocalTurn: () => true,
    shouldTickEscalator: () => false,
    hostRoom: async () => 'ROOM42',
    joinRoom: async () => {},
    sendOrApplyAction: () => sendResult,
    broadcastHostState: () => {},
    notifyPencilSpin: () => {},
    sendTurnPing: () => ({ ok: true }),
    assignSeat: () => {},
    updateMyProfile: () => {},
    kickPeer: () => {},
    leaveSession: () => {},
    dispose: () => {},
    getNetLog: () => createNetLog(),
  } as unknown as MultiplayerSession;
}

describe('movementDriver ack state notifications', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('emits awaiting transitions on markAwaitingAck, onRemoteStateAccepted, and clearAwaitingAck', () => {
    vi.useFakeTimers();
    const events: Array<{ awaiting: boolean; timedOut?: boolean }> = [];
    const state = createInitialGameState([{ name: 'A' }, { name: 'B' }], {}, 10, 'stage_0');
    const driver = createMovementDriver({
      netSession: createMockSession(),
      getState: () => state,
      isAutoStepEnabled: () => false,
      onApplyHostAction: () => state,
      onAwaitingAckChange: (awaiting, timedOut) => events.push({ awaiting, timedOut }),
    });

    driver.markAwaitingAck();
    expect(driver.isAwaitingAck()).toBe(true);
    expect(events).toEqual([{ awaiting: true, timedOut: false }]);

    // Redundant markAwaitingAck stays true without duplicate true event
    driver.markAwaitingAck();
    expect(events).toEqual([{ awaiting: true, timedOut: false }]);

    driver.onRemoteStateAccepted(state, state);
    expect(driver.isAwaitingAck()).toBe(false);
    expect(events).toEqual([
      { awaiting: true, timedOut: false },
      { awaiting: false, timedOut: false },
    ]);

    driver.markAwaitingAck();
    driver.clearAwaitingAck();
    expect(driver.isAwaitingAck()).toBe(false);
    expect(events.at(-1)).toEqual({ awaiting: false, timedOut: false });
  });

  it('emits timedOut=true when host does not respond within 2500ms', () => {
    vi.useFakeTimers();
    const events: Array<{ awaiting: boolean; timedOut?: boolean }> = [];
    const state = createInitialGameState([{ name: 'A' }, { name: 'B' }], {}, 10, 'stage_0');
    const driver = createMovementDriver({
      netSession: createMockSession(),
      getState: () => state,
      isAutoStepEnabled: () => false,
      onApplyHostAction: () => state,
      onAwaitingAckChange: (awaiting, timedOut) => events.push({ awaiting, timedOut }),
    });

    driver.markAwaitingAck();
    vi.advanceTimersByTime(2499);
    expect(driver.isAwaitingAck()).toBe(true);

    vi.advanceTimersByTime(1);
    expect(driver.isAwaitingAck()).toBe(false);
    expect(events).toEqual([
      { awaiting: true, timedOut: false },
      { awaiting: false, timedOut: true },
    ]);
  });
});
