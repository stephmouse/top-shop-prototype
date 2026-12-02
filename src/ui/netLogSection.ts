import type { GameState } from '../engine/types';
import { buildNetLogDump, formatNetLogEntry, formatNetLogText } from '../net/netLog';
import type { NetLogDump } from '../net/netLog';
import type { MultiplayerSession } from '../net/session';

export interface NetLogSectionOptions {
  netSession: MultiplayerSession;
  getState: () => GameState;
  onStatus?: (message: string, isError?: boolean) => void;
  compact?: boolean;
}

/** Copies plain text to the system clipboard with a textarea fallback for non-HTTPS LAN tabs. */
export async function copyDiagnosticText(text: string): Promise<boolean> {
  try {
    if (typeof window !== 'undefined' && window.isSecureContext !== false && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* Fall back to textarea selection copy */
  }
  try {
    if (typeof document === 'undefined') return false;
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
    document.body.appendChild(area);
    const prevFocus = document.activeElement as HTMLElement | null;
    try {
      area.focus();
      area.select();
      area.setSelectionRange(0, text.length);
      return document.execCommand('copy');
    } finally {
      area.remove();
      prevFocus?.focus?.({ preventScroll: true });
    }
  } catch {
    /* Clipboard unavailable */
  }
  return false;
}

/** Triggers a browser file download for a diagnostic JSON or plain-text dump. */
export function downloadDiagnosticFile(filename: string, content: string, mime: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Builds a token-free diagnostic snapshot for the active or recently disconnected session. */
export function buildSessionLogDump(netSession: MultiplayerSession, state: GameState): NetLogDump {
  return buildNetLogDump({
    log: netSession.getNetLog(),
    role: netSession.getRole(),
    roomCode: netSession.getRoomCode(),
    myPeerId: netSession.getMyPeerId(),
    seq: netSession.getSeq(),
    reconnecting: netSession.isReconnecting(),
    state,
    roster: netSession.getRoster(),
  });
}

function makeFileStamp(roomCode: string | null): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `top-shop-netlog-${roomCode || 'offline'}-${stamp}`;
}

function formatSummaryLabel(netSession: MultiplayerSession): string {
  const c = netSession.getNetLog().getSummaryCounts();
  const base = `Host / Network Log (${c.total} event${c.total === 1 ? '' : 's'}`;
  const flags: string[] = [];
  if (c.warnings > 0) flags.push(`${c.warnings} warn`);
  if (c.errors > 0) flags.push(`${c.errors} err`);
  return flags.length > 0 ? `${base} · ${flags.join(' · ')})` : `${base})`;
}

function makeActionBtn(label: string, onClick: () => void, cls = ''): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  if (cls) btn.className = cls;
  btn.textContent = label;
  btn.addEventListener('click', onClick);
  return btn;
}

/** Renders either a compact export row (Debug Drawer) or a collapsible live viewer (Online Lobby). */
export function createNetLogSection(options: NetLogSectionOptions): HTMLElement {
  const { netSession, getState, onStatus, compact = false } = options;

  const copyDump = () => {
    const dump = buildSessionLogDump(netSession, getState());
    void copyDiagnosticText(formatNetLogText(dump)).then((ok) => {
      onStatus?.(
        ok ? `Copied ${dump.entryCount} diagnostic log entries!` : 'Clipboard blocked — use Download JSON / TXT.',
        !ok
      );
    });
  };
  const downloadJson = () => {
    const dump = buildSessionLogDump(netSession, getState());
    downloadDiagnosticFile(`${makeFileStamp(dump.roomCode)}.json`, JSON.stringify(dump, null, 2), 'application/json');
    onStatus?.(`Downloaded JSON log (${dump.entryCount} entries).`);
  };
  const downloadTxt = () => {
    const dump = buildSessionLogDump(netSession, getState());
    downloadDiagnosticFile(`${makeFileStamp(dump.roomCode)}.txt`, formatNetLogText(dump), 'text/plain;charset=utf-8');
    onStatus?.(`Downloaded text log (${dump.entryCount} entries).`);
  };

  if (compact) {
    const wrap = document.createElement('div');
    wrap.className = 'net-log-compact';
    const summary = document.createElement('div');
    summary.className = 'setup-muted';
    const syncCompactSummary = () => {
      summary.textContent = formatSummaryLabel(netSession);
    };
    syncCompactSummary();
    const row = document.createElement('div');
    row.className = 'debug-grid-3';
    row.append(
      makeActionBtn('Copy Log', copyDump),
      makeActionBtn('JSON Dump', downloadJson),
      makeActionBtn('TXT Dump', downloadTxt)
    );
    const clearRow = document.createElement('div');
    clearRow.className = 'setup-btn-row';
    clearRow.appendChild(
      makeActionBtn('Clear Log', () => {
        netSession.getNetLog().clear();
        syncCompactSummary();
      })
    );
    wrap.append(summary, row, clearRow);
    return wrap;
  }

  const details = document.createElement('details');
  details.className = 'net-log-details';
  const summaryEl = document.createElement('summary');
  summaryEl.className = 'net-log-summary';
  const viewer = document.createElement('div');
  viewer.className = 'net-log-viewer';

  const renderViewer = () => {
    summaryEl.textContent = `📋 ${formatSummaryLabel(netSession)}`;
    viewer.innerHTML = '';
    const entries = netSession.getNetLog().getEntries();
    if (entries.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'setup-muted';
      empty.textContent = 'No network events recorded yet.';
      viewer.appendChild(empty);
      return;
    }
    for (let i = entries.length - 1; i >= 0; i--) {
      const entry = entries[i]!;
      const line = document.createElement('div');
      line.className = `net-log-line${entry.level === 'warn' ? ' is-warn' : entry.level === 'error' ? ' is-error' : ''}`;
      line.textContent = formatNetLogEntry(entry);
      viewer.appendChild(line);
    }
  };

  const controls = document.createElement('div');
  controls.className = 'setup-btn-row net-log-controls';
  controls.append(
    makeActionBtn('Copy Log', copyDump, 'primary'),
    makeActionBtn('Download JSON', downloadJson),
    makeActionBtn('Download TXT', downloadTxt),
    makeActionBtn('Refresh', renderViewer),
    makeActionBtn('Clear', () => {
      netSession.getNetLog().clear();
      renderViewer();
      onStatus?.('Cleared network log buffer.');
    })
  );

  renderViewer();
  details.addEventListener('toggle', () => {
    if (details.open) renderViewer();
  });
  details.append(summaryEl, controls, viewer);
  return details;
}
