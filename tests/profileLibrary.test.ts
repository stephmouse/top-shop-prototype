import { describe, expect, it } from 'vitest';
import { createSpeciesPreset } from '../src/config/avatarTypes';
import type { SignatureStoreSpec } from '../src/config/signatureStore';
import type { UserProfile } from '../src/ui/playerProfile';
import {
  addSavedProfile,
  deleteSavedProfile,
  formatProfileFilename,
  loadSavedProfiles,
  MAX_SAVED_PROFILES,
  parseProfileFileJson,
  PROFILE_FILE_KIND,
  PROFILE_FILE_SCHEMA_VERSION,
  SAVED_PROFILES_STORAGE_KEY,
  serializeProfileFile,
  updateSavedProfile,
} from '../src/ui/profileLibrary';

function createMockStorage(failOnSet = false): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => {
      map.delete(key);
    },
    setItem: (key, value) => {
      if (failOnSet) {
        throw new Error('QuotaExceededError');
      }
      map.set(key, value);
    },
  };
}

function makeRichProfile(): UserProfile {
  const signatureStore: SignatureStoreSpec = {
    name: 'Starlight Emporium',
    iconId: 'sparkles',
    accent: '#facc15',
    itemNames: ['Glow Pin', 'Star Soda', 'Comet Lamp', 'Orbit Jacket', 'Nova Charm', 'Crown Box'],
  };
  return {
    name: 'Alice',
    color: '#9b59b6',
    avatar: {
      ...createSpeciesPreset('fox'),
      primaryColor: '#ea580c',
      secondaryColor: '#fff7ed',
      hairColor: '#1e293b',
      eyeColor: '#2563eb',
      hair: 'medium_bangs',
      eyeStyle: 'starry',
      accessory: 'crown',
      walkSound: 'poot',
      customImage: 'data:image/png;base64,' + 'A'.repeat(40),
    },
    signatureStore,
  };
}

describe('profileLibrary', () => {
  it('saves, loads, explicitly updates, and deletes profiles in local storage', () => {
    const store = createMockStorage();
    const alice = makeRichProfile();
    const bob: UserProfile = {
      name: 'Bob',
      color: '#3498db',
      avatar: { ...createSpeciesPreset('dragon'), walkSound: 'boing' },
    };

    const addedAlice = addSavedProfile(alice, store);
    expect(addedAlice.ok).toBe(true);
    expect(addedAlice.entries).toHaveLength(1);

    const addedBob = addSavedProfile(bob, store);
    expect(addedBob.ok).toBe(true);
    expect(loadSavedProfiles(store).map((e) => e.profile.name)).toContain('Alice');
    expect(loadSavedProfiles(store)).toHaveLength(2);

    const updatedAlice: UserProfile = {
      ...alice,
      name: 'Alice V2',
      color: '#14b8a6',
      avatar: { ...alice.avatar, walkSound: 'jingle' },
    };
    const overwritten = updateSavedProfile(addedAlice.entry!.id, updatedAlice, store);
    expect(overwritten.ok).toBe(true);
    expect(overwritten.entry!.profile.name).toBe('Alice V2');
    expect(overwritten.entry!.profile.color).toBe('#14b8a6');
    expect(overwritten.entry!.profile.avatar.walkSound).toBe('jingle');

    // Explicit overwrite mutates in-place without duplicating entries
    expect(loadSavedProfiles(store)).toHaveLength(2);

    const deleted = deleteSavedProfile(addedBob.entry!.id, store);
    expect(deleted.ok).toBe(true);
    expect(deleted.entries).toHaveLength(1);
    expect(deleted.entries[0]!.id).toBe(addedAlice.entry!.id);
  });

  it('enforces MAX_SAVED_PROFILES and surfaces storage quota errors cleanly', () => {
    const fullStore = createMockStorage();
    const base = makeRichProfile();
    for (let i = 0; i < MAX_SAVED_PROFILES; i++) {
      expect(addSavedProfile({ ...base, name: `Player ${i + 1}` }, fullStore).ok).toBe(true);
    }
    const overflow = addSavedProfile({ ...base, name: 'Extra' }, fullStore);
    expect(overflow.ok).toBe(false);
    expect(overflow.error).toContain(`${MAX_SAVED_PROFILES}`);

    const quotaStore = createMockStorage(true);
    const failed = addSavedProfile(base, quotaStore);
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain('full');
  });

  it('formats brand-neutral .shop-profile.json filenames', () => {
    expect(formatProfileFilename('Alice!')).toBe('alice.shop-profile.json');
    expect(formatProfileFilename('  Cool Cat 99  ')).toBe('cool-cat-99.shop-profile.json');
    expect(formatProfileFilename('***')).toBe('player.shop-profile.json');
  });

  it('round-trips full player customization JSON files cleanly and uses neutral keys', () => {
    const alice = makeRichProfile();
    const json = serializeProfileFile(alice);
    const envelope = JSON.parse(json) as Record<string, unknown>;
    expect(envelope.kind).toBe(PROFILE_FILE_KIND);
    expect(envelope.schemaVersion).toBe(PROFILE_FILE_SCHEMA_VERSION);
    expect(json).not.toContain('top-shop');
    expect(SAVED_PROFILES_STORAGE_KEY).not.toContain('top_shop');

    const parsed = parseProfileFileJson(json);
    expect(parsed.error).toBeUndefined();
    expect(parsed.profile).toEqual(alice);
  });

  it('rejects malformed, wrong-kind, or invalid profile JSON files', () => {
    expect(parseProfileFileJson('{bad').error).toContain('syntax error');
    expect(parseProfileFileJson(JSON.stringify({ kind: 'other', schemaVersion: 1 })).error).toContain(
      '.shop-profile.json'
    );
    expect(
      parseProfileFileJson(JSON.stringify({ kind: PROFILE_FILE_KIND, schemaVersion: 99, profile: {} })).error
    ).toContain('version');

    const valid = JSON.parse(serializeProfileFile(makeRichProfile())) as {
      kind: string;
      schemaVersion: number;
      profile: Record<string, unknown>;
    };

    expect(
      parseProfileFileJson(
        JSON.stringify({ ...valid, profile: { ...valid.profile, color: 'not-hex' } })
      ).error
    ).toContain('color');

    expect(
      parseProfileFileJson(
        JSON.stringify({ ...valid, profile: { ...valid.profile, avatar: { species: 'alien' } } })
      ).error
    ).toContain('standee');

    expect(
      parseProfileFileJson(
        JSON.stringify({ ...valid, profile: { ...valid.profile, signatureStore: { name: '' } } })
      ).error
    ).toContain('Signature Store');
  });
});
