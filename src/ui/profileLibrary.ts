import { isValidAvatarSpec, sanitizeAvatarSpec } from '../config/avatarTypes';
import { PLAYER_COLORS } from '../config/balance';
import { isValidSignatureStore, sanitizeSignatureStore } from '../config/signatureStore';
import { HEX_COLOR_RE } from '../net/protocol';
import type { UserProfile } from './playerProfile';

export const SAVED_PROFILES_STORAGE_KEY = 'shop_saved_profiles_v1';
export const PROFILE_FILE_KIND = 'shop-player-profile';
export const PROFILE_FILE_SCHEMA_VERSION = 1;
export const PROFILE_FILE_SUFFIX = '.shop-profile.json';
export const MAX_SAVED_PROFILES = 32;

const MAX_PROFILE_NAME_LEN = 18;
let profileIdSeq = 0;

export interface SavedPlayerProfile {
  id: string;
  updatedAt: number;
  profile: UserProfile;
}

export interface PlayerProfileFileEnvelope {
  kind: typeof PROFILE_FILE_KIND;
  schemaVersion: typeof PROFILE_FILE_SCHEMA_VERSION;
  exportedAt: string;
  profile: UserProfile;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage;
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function makeProfileId(): string {
  profileIdSeq += 1;
  return `prof_${Date.now().toString(36)}_${profileIdSeq.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

/** Sanitizes a player customization profile without touching any UI/theme preferences. */
export function sanitizeUserProfile(raw: unknown, fallbackIdx = 0): UserProfile | null {
  if (!isPlainRecord(raw)) return null;
  const rawName = typeof raw.name === 'string' ? raw.name.trim().slice(0, MAX_PROFILE_NAME_LEN) : '';
  const name = rawName || 'Player';
  const rawColor = typeof raw.color === 'string' ? raw.color.trim() : '';
  const color = HEX_COLOR_RE.test(rawColor)
    ? rawColor.toLowerCase()
    : PLAYER_COLORS[fallbackIdx % PLAYER_COLORS.length]!;
  const avatar = sanitizeAvatarSpec(raw.avatar, fallbackIdx);
  const sig = sanitizeSignatureStore(raw.signatureStore);
  return {
    name,
    color,
    avatar,
    ...(sig ? { signatureStore: sig } : {}),
  };
}

export function loadSavedProfiles(storage?: Storage | null): SavedPlayerProfile[] {
  const store = getStorage(storage);
  if (!store) return [];
  try {
    const rawText = store.getItem(SAVED_PROFILES_STORAGE_KEY);
    if (!rawText) return [];
    const parsed: unknown = JSON.parse(rawText);
    if (!Array.isArray(parsed)) return [];
    const entries: SavedPlayerProfile[] = [];
    for (const item of parsed) {
      if (!isPlainRecord(item)) continue;
      if (typeof item.id !== 'string' || !item.id.trim()) continue;
      if (typeof item.updatedAt !== 'number' || !Number.isFinite(item.updatedAt)) continue;
      const profile = sanitizeUserProfile(item.profile);
      if (!profile) continue;
      entries.push({ id: item.id, updatedAt: item.updatedAt, profile });
    }
    return entries.sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

export function saveSavedProfiles(
  entries: SavedPlayerProfile[],
  storage?: Storage | null
): { ok: boolean; error?: string } {
  const store = getStorage(storage);
  if (!store) {
    return { ok: false, error: 'Browser storage is unavailable.' };
  }
  try {
    store.setItem(SAVED_PROFILES_STORAGE_KEY, JSON.stringify(entries));
    return { ok: true };
  } catch {
    return {
      ok: false,
      error: 'Browser storage is full — delete an older profile or export to file.',
    };
  }
}

export function addSavedProfile(
  profile: UserProfile,
  storage?: Storage | null
): { ok: boolean; entry?: SavedPlayerProfile; entries: SavedPlayerProfile[]; error?: string } {
  const existing = loadSavedProfiles(storage);
  if (existing.length >= MAX_SAVED_PROFILES) {
    return {
      ok: false,
      entries: existing,
      error: `Profile limit reached (${MAX_SAVED_PROFILES}). Overwrite or delete an existing profile first.`,
    };
  }
  const clean = sanitizeUserProfile(profile);
  if (!clean) {
    return { ok: false, entries: existing, error: 'Invalid player profile data.' };
  }
  const entry: SavedPlayerProfile = {
    id: makeProfileId(),
    updatedAt: Date.now(),
    profile: clean,
  };
  const next = [entry, ...existing];
  const res = saveSavedProfiles(next, storage);
  if (!res.ok) return { ok: false, entries: existing, error: res.error };
  return { ok: true, entry, entries: next };
}

export function updateSavedProfile(
  id: string,
  profile: UserProfile,
  storage?: Storage | null
): { ok: boolean; entry?: SavedPlayerProfile; entries: SavedPlayerProfile[]; error?: string } {
  const existing = loadSavedProfiles(storage);
  const idx = existing.findIndex((e) => e.id === id);
  if (idx < 0) {
    return { ok: false, entries: existing, error: 'Saved profile not found.' };
  }
  const clean = sanitizeUserProfile(profile);
  if (!clean) {
    return { ok: false, entries: existing, error: 'Invalid player profile data.' };
  }
  const updated: SavedPlayerProfile = {
    id,
    updatedAt: Date.now(),
    profile: clean,
  };
  const next = [updated, ...existing.filter((e) => e.id !== id)];
  const res = saveSavedProfiles(next, storage);
  if (!res.ok) return { ok: false, entries: existing, error: res.error };
  return { ok: true, entry: updated, entries: next };
}

export function deleteSavedProfile(
  id: string,
  storage?: Storage | null
): { ok: boolean; entries: SavedPlayerProfile[]; error?: string } {
  const existing = loadSavedProfiles(storage);
  const next = existing.filter((e) => e.id !== id);
  const res = saveSavedProfiles(next, storage);
  if (!res.ok) return { ok: false, entries: existing, error: res.error };
  return { ok: true, entries: next };
}

export function formatProfileFilename(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'player'}${PROFILE_FILE_SUFFIX}`;
}

export function serializeProfileFile(profile: UserProfile): string {
  const clean = sanitizeUserProfile(profile) ?? {
    name: 'Player',
    color: PLAYER_COLORS[0]!,
    avatar: sanitizeAvatarSpec(undefined, 0),
  };
  const envelope: PlayerProfileFileEnvelope = {
    kind: PROFILE_FILE_KIND,
    schemaVersion: PROFILE_FILE_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    profile: clean,
  };
  return JSON.stringify(envelope, null, 2);
}

export function parseProfileFileJson(text: string): { profile?: UserProfile; error?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: 'Invalid JSON file: syntax error.' };
  }
  if (!isPlainRecord(parsed) || parsed.kind !== PROFILE_FILE_KIND) {
    return { error: `Not a valid ${PROFILE_FILE_SUFFIX} profile file.` };
  }
  if (parsed.schemaVersion !== PROFILE_FILE_SCHEMA_VERSION) {
    return { error: 'Unsupported profile file version.' };
  }
  if (!isPlainRecord(parsed.profile)) {
    return { error: 'Profile file is missing player data.' };
  }
  const p = parsed.profile;
  if (typeof p.name !== 'string' || !p.name.trim()) {
    return { error: 'Profile file is missing a player name.' };
  }
  if (typeof p.color !== 'string' || !HEX_COLOR_RE.test(p.color.trim())) {
    return { error: 'Profile file has an invalid player color.' };
  }
  if (!isValidAvatarSpec(p.avatar)) {
    return { error: 'Profile file has invalid standee data.' };
  }
  if (p.signatureStore !== undefined && !isValidSignatureStore(p.signatureStore)) {
    return { error: 'Profile file has invalid Signature Store data.' };
  }
  const clean = sanitizeUserProfile(p);
  if (!clean) {
    return { error: 'Profile file could not be loaded.' };
  }
  return { profile: clean };
}

export function downloadProfileFile(profile: UserProfile): void {
  const blob = new Blob([serializeProfileFile(profile)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = formatProfileFilename(profile.name);
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
