import type { GameState } from '../engine/types';
import type { NetRole, RoomRoster } from './protocol';

export const MAX_NET_LOG_ENTRIES = 500;

export type NetLogLevel = 'info' | 'warn' | 'error';
export type NetLogCategory = 'lifecycle' | 'peer' | 'action' | 'sync' | 'error';
export type NetLogMeta = Record<string, string | number | boolean | null>;

export interface NetLogEntry {
  id: number;
  ts: number;
  iso: string;
  level: NetLogLevel;
  role: NetRole;
  cat: NetLogCategory;
  event: string;
  peerId?: string;
  seq?: number;
  reqId?: number;
  detail?: string;
  meta?: NetLogMeta;
}

export interface NetLogInput {
  level?: NetLogLevel;
  role: NetRole;
  cat: NetLogCategory;
  event: string;
  peerId?: string;
  seq?: number;
  reqId?: number;
  detail?: string;
  meta?: NetLogMeta;
}

export type NetLogSink = (input: NetLogInput) => void;

export interface NetLogSummaryCounts {
  total: number;
  warnings: number;
  errors: number;
  dropped: number;
}

export interface NetLogStore {
  record: (input: NetLogInput) => NetLogEntry;
  getEntries: () => readonly NetLogEntry[];
  getDroppedCount: () => number;
  getSummaryCounts: () => NetLogSummaryCounts;
  clear: () => void;
}

export interface NetLogDump {
  schemaVersion: 1;
  exportedAt: string;
  startedAt: string;
  role: NetRole;
  roomCode: string | null;
  myPeerId: string;
  seq: number;
  reconnecting: boolean;
  matchSnapshot: {
    mapId: string;
    turnNumber: number;
    month: number;
    year: number;
    phase: GameState['phase'];
    activePlayerIndex: number;
    activePlayerName: string;
    remainingSteps: number;
    players: Array<{
      id: string;
      name: string;
      cash: number;
      points: number;
      tileId: string;
    }>;
    recentMatchLog: string[];
  };
  rosterSnapshot: {
    roomCode: string;
    seatOwners: string[];
    peers: Array<{
      id: string;
      name: string;
      connected: boolean;
    }>;
  } | null;
  droppedCount: number;
  entryCount: number;
  entries: NetLogEntry[];
}

const SENSITIVE_META_KEY_RE = /token|peerid|rawpeer|customimage|dataurl/i;
const IMAGE_DATA_URL_RE = /data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=]+/g;
const RAW_PEER_ID_RE = /topshop-[A-Za-z0-9_-]+/g;

/** Scrubs base64 image data URLs and raw PeerJS room peer IDs from diagnostic text. */
export function sanitizeText(text: string): string {
  return text.replace(IMAGE_DATA_URL_RE, '[redacted-image]').replace(RAW_PEER_ID_RE, '[redacted-peer]');
}

/** Strips sensitive credential/avatar keys and scrubs string values from log metadata. */
export function sanitizeMeta(meta: NetLogMeta | undefined): NetLogMeta | undefined {
  if (!meta) return undefined;
  const clean: NetLogMeta = {};
  let hasKeys = false;
  for (const [key, val] of Object.entries(meta)) {
    if (SENSITIVE_META_KEY_RE.test(key)) continue;
    clean[key] = typeof val === 'string' ? sanitizeText(val) : val;
    hasKeys = true;
  }
  return hasKeys ? clean : undefined;
}

/** Creates an in-memory fixed-capacity ring buffer for host & network diagnostic logs. */
export function createNetLog(nowMs: () => number = () => Date.now()): NetLogStore {
  const entries: NetLogEntry[] = [];
  let nextId = 1;
  let droppedCount = 0;

  return {
    record: (input) => {
      const ts = nowMs();
      const safeDetail = input.detail !== undefined ? sanitizeText(input.detail) : undefined;
      const safeMeta = sanitizeMeta(input.meta);
      const entry: NetLogEntry = {
        id: nextId++,
        ts,
        iso: new Date(ts).toISOString(),
        level: input.level ?? 'info',
        role: input.role,
        cat: input.cat,
        event: input.event,
        ...(input.peerId !== undefined ? { peerId: sanitizeText(input.peerId) } : {}),
        ...(input.seq !== undefined ? { seq: input.seq } : {}),
        ...(input.reqId !== undefined ? { reqId: input.reqId } : {}),
        ...(safeDetail !== undefined ? { detail: safeDetail } : {}),
        ...(safeMeta !== undefined ? { meta: safeMeta } : {}),
      };
      entries.push(entry);
      if (entries.length > MAX_NET_LOG_ENTRIES) {
        entries.shift();
        droppedCount++;
      }
      return entry;
    },
    getEntries: () => [...entries],
    getDroppedCount: () => droppedCount,
    getSummaryCounts: () => {
      let warnings = 0;
      let errors = 0;
      for (const e of entries) {
        if (e.level === 'warn') warnings++;
        else if (e.level === 'error') errors++;
      }
      return { total: entries.length, warnings, errors, dropped: droppedCount };
    },
    clear: () => {
      entries.length = 0;
      droppedCount = 0;
    },
  };
}

/** Builds a token-free diagnostic JSON dump combining network events with match & roster state. */
export function buildNetLogDump(ctx: {
  log: NetLogStore;
  role: NetRole;
  roomCode: string | null;
  myPeerId: string;
  seq: number;
  reconnecting: boolean;
  state: GameState;
  roster: RoomRoster | null;
}): NetLogDump {
  const entries = [...ctx.log.getEntries()];
  const active = ctx.state.players[ctx.state.activePlayerIndex];
  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    startedAt: entries[0]?.iso ?? new Date().toISOString(),
    role: ctx.role,
    roomCode: ctx.roomCode,
    myPeerId: ctx.myPeerId,
    seq: ctx.seq,
    reconnecting: ctx.reconnecting,
    matchSnapshot: {
      mapId: ctx.state.mapId,
      turnNumber: ctx.state.turnNumber,
      month: ctx.state.month,
      year: ctx.state.year,
      phase: ctx.state.phase,
      activePlayerIndex: ctx.state.activePlayerIndex,
      activePlayerName: active?.name ?? 'Unknown',
      remainingSteps: ctx.state.remainingSteps,
      players: ctx.state.players.map((p) => ({
        id: p.id,
        name: p.name,
        cash: p.cash,
        points: p.points,
        tileId: p.tileId,
      })),
      recentMatchLog: ctx.state.log.slice(-15),
    },
    rosterSnapshot: ctx.roster
      ? {
          roomCode: ctx.roster.roomCode,
          seatOwners: [...ctx.roster.seatOwners],
          peers: ctx.roster.peers.map((p) => ({
            id: p.id,
            name: p.name,
            connected: p.connected,
          })),
        }
      : null,
    droppedCount: ctx.log.getDroppedCount(),
    entryCount: entries.length,
    entries,
  };
}

/** Formats a single log entry into a compact single-line diagnostic string. */
export function formatNetLogEntry(entry: NetLogEntry): string {
  const timePart = entry.iso.slice(11, 23);
  const parts = [
    `[${timePart}]`,
    entry.level.toUpperCase(),
    entry.role.toUpperCase(),
    entry.cat,
    entry.event,
  ];
  if (entry.peerId !== undefined) parts.push(`peer=${entry.peerId}`);
  if (entry.seq !== undefined) parts.push(`seq=${entry.seq}`);
  if (entry.reqId !== undefined) parts.push(`reqId=${entry.reqId}`);
  if (entry.meta) {
    const metaStr = Object.entries(entry.meta)
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(' ');
    if (metaStr) parts.push(metaStr);
  }
  if (entry.detail) parts.push(`— ${entry.detail}`);
  return parts.join(' ');
}

/** Renders a full plain-text diagnostic transcript suitable for copy/paste or bug reports. */
export function formatNetLogText(dump: NetLogDump): string {
  const m = dump.matchSnapshot;
  const lines: string[] = [
    `=== Top Shop Host/Net Log (schema v${dump.schemaVersion}) ===`,
    `Exported: ${dump.exportedAt} | Role: ${dump.role} | Room: ${dump.roomCode ?? 'none'} | Peer: ${dump.myPeerId || 'none'} | Seq: ${dump.seq} | Reconnecting: ${dump.reconnecting}`,
    `Match: map=${m.mapId} T${m.turnNumber} (${m.month}/${m.year}) phase=${m.phase} active=${m.activePlayerName} (#${m.activePlayerIndex + 1}) steps=${m.remainingSteps}`,
  ];
  if (dump.rosterSnapshot) {
    const peersText =
      dump.rosterSnapshot.peers.length > 0
        ? dump.rosterSnapshot.peers.map((p) => `${p.id}(${p.name}:${p.connected ? 'up' : 'down'})`).join(', ')
        : 'none';
    lines.push(`Roster: seats=[${dump.rosterSnapshot.seatOwners.join(', ')}] | peers=[${peersText}]`);
  }
  if (dump.droppedCount > 0) {
    lines.push(`Note: ${dump.droppedCount} older entries dropped (buffer cap ${MAX_NET_LOG_ENTRIES}).`);
  }
  lines.push(`--- Events (${dump.entryCount}) ---`);
  for (const entry of dump.entries) {
    lines.push(formatNetLogEntry(entry));
  }
  return lines.join('\n');
}
