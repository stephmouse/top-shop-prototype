import { describe, expect, it } from 'vitest';
import { createInitialGameState } from '../src/engine/state';
import {
  buildNetLogDump,
  createNetLog,
  formatNetLogText,
  MAX_NET_LOG_ENTRIES,
} from '../src/net/netLog';
import { HOST_TOKEN } from '../src/net/protocol';

describe('netLog diagnostic ring buffer and redaction', () => {
  it('caps stored entries at MAX_NET_LOG_ENTRIES and counts dropped entries', () => {
    let t = 1_700_000_000_000;
    const log = createNetLog(() => (t += 100));

    for (let i = 1; i <= MAX_NET_LOG_ENTRIES + 25; i++) {
      log.record({
        role: 'host',
        cat: 'action',
        level: i % 10 === 0 ? 'warn' : i % 25 === 0 ? 'error' : 'info',
        event: 'step_evt',
        seq: i,
      });
    }

    const entries = log.getEntries();
    expect(entries).toHaveLength(MAX_NET_LOG_ENTRIES);
    expect(entries[0]?.seq).toBe(26);
    expect(entries.at(-1)?.seq).toBe(MAX_NET_LOG_ENTRIES + 25);
    expect(log.getDroppedCount()).toBe(25);
    expect(log.getSummaryCounts().dropped).toBe(25);

    log.clear();
    expect(log.getEntries()).toHaveLength(0);
    expect(log.getDroppedCount()).toBe(0);
  });

  it('scrubs clientToken, raw peerIds, and base64 customImage URLs from entries and dumps', () => {
    const log = createNetLog(() => 1_700_000_000_000);
    log.record({
      role: 'host',
      cat: 'peer',
      level: 'warn',
      event: 'peer_hello',
      peerId: 'guest_1',
      seq: 2,
      detail: 'Peer topshop-7K9P2M sent data:image/png;base64,AAAA1234==+/',
      meta: {
        clientToken: 'secret_bearer_token_999',
        rawPeerId: 'topshop-SECRETPEER',
        customImage: 'data:image/webp;base64,BBBB5678',
        safePeer: 'topshop-ABC123',
        reconnected: true,
      },
    });

    const state = createInitialGameState([{ name: 'Host' }, { name: 'Guest' }], {}, 7, 'stage_0');
    const dump = buildNetLogDump({
      log,
      role: 'host',
      roomCode: '7K9P2M',
      myPeerId: '',
      seq: 2,
      reconnecting: false,
      state,
      roster: {
        roomCode: '7K9P2M',
        seatOwners: [HOST_TOKEN, 'guest_1'],
        peers: [{ id: 'guest_1', name: 'Guest', color: '#3498db', connected: true }],
      },
    });

    const json = JSON.stringify(dump);
    const text = formatNetLogText(dump);

    expect(json).not.toContain('secret_bearer_token_999');
    expect(json).not.toContain('topshop-7K9P2M');
    expect(json).not.toContain('topshop-SECRETPEER');
    expect(json).not.toContain('topshop-ABC123');
    expect(json).not.toContain('AAAA1234');
    expect(json).not.toContain('BBBB5678');
    expect(json).toContain('[redacted-peer]');
    expect(json).toContain('[redacted-image]');

    expect(text).toContain('Top Shop Host/Net Log');
    expect(text).toContain('peer=guest_1');
    expect(text).toContain('reconnected=true');
    expect(text).not.toContain('secret_bearer_token_999');
  });
});
