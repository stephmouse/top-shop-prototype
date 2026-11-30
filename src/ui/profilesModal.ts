import { isValidCustomImageDataUrl, SPECIES_LABELS } from '../config/avatarTypes';
import { WALK_SOUND_META } from '../config/walkSounds';
import { createAvatarElement } from './avatarSvg';
import { closeActiveColorPickerPopover } from './colorPickerButton';
import { addLobbySection, mk, mkBtn } from './lobbyRoomView';
import type { UserProfile } from './playerProfile';
import {
  addSavedProfile,
  deleteSavedProfile,
  downloadProfileFile,
  formatProfileFilename,
  loadSavedProfiles,
  MAX_SAVED_PROFILES,
  parseProfileFileJson,
  PROFILE_FILE_SUFFIX,
  sanitizeUserProfile,
  updateSavedProfile,
} from './profileLibrary';
import type { SavedPlayerProfile } from './profileLibrary';

export interface ProfilesModalOpenOptions {
  current: UserProfile;
  title?: string;
  onApply: (next: UserProfile) => void;
}

export interface ProfilesModalController {
  el: HTMLElement;
  open: (opts: ProfilesModalOpenOptions) => void;
  close: () => void;
  isOpen: () => boolean;
}

function getProfileSummaryTags(profile: UserProfile): string[] {
  const tags: string[] = [];
  if (isValidCustomImageDataUrl(profile.avatar.customImage)) {
    tags.push('Custom Photo');
  } else {
    tags.push(SPECIES_LABELS[profile.avatar.species] ?? profile.avatar.species);
  }
  const sound = profile.avatar.walkSound;
  if (sound === 'random') {
    tags.push('Shoes: Random');
  } else if (sound && WALK_SOUND_META[sound]) {
    tags.push(`Shoes: ${WALK_SOUND_META[sound].shortChip}`);
  }
  if (profile.signatureStore?.name) {
    tags.push(`★ ${profile.signatureStore.name}`);
  }
  return tags;
}

function renderProfileSummaryCard(
  profile: UserProfile,
  actions?: HTMLElement,
  extraClass = ''
): HTMLElement {
  const card = mk('div', `profile-card${extraClass ? ` ${extraClass}` : ''}`);
  card.style.setProperty('--profile-color', profile.color);

  const main = mk('div', 'profile-card-main');
  const avatarBox = mk('span', 'profile-card-avatar');
  avatarBox.style.borderColor = profile.color;
  avatarBox.appendChild(createAvatarElement(profile.avatar, profile.color));

  const info = mk('div', 'profile-card-info');
  const nameRow = mk('div', 'profile-card-name-row');
  const dot = mk('span', 'profile-color-dot');
  dot.style.backgroundColor = profile.color;
  nameRow.append(dot, mk('span', 'profile-card-name', profile.name));

  const tagsRow = mk('div', 'profile-card-tags');
  for (const tagText of getProfileSummaryTags(profile)) {
    tagsRow.appendChild(
      mk('span', `profile-tag${tagText.startsWith('★') ? ' is-store' : ''}`, tagText)
    );
  }
  info.append(nameRow, tagsRow);
  main.append(avatarBox, info);
  card.appendChild(main);
  if (actions) card.appendChild(actions);
  return card;
}

/** Creates the reusable modal for saving, overwriting, importing, exporting, and loading player profiles. */
export function createProfilesModal(): ProfilesModalController {
  let visible = false;
  let currentProfile: UserProfile | null = null;
  let modalTitle = 'Player Profiles';
  let applyCb: ((next: UserProfile) => void) | null = null;
  let confirmOverwriteId: string | null = null;
  let confirmDeleteId: string | null = null;

  const backdrop = Object.assign(mk('div', 'setup-backdrop profiles-backdrop'), { hidden: true });
  const modal = mk('div', 'setup-modal profiles-modal');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  backdrop.appendChild(modal);

  const statusEl = Object.assign(mk('div', 'setup-status'), { hidden: true });
  const titleEl = mk('h2', 'setup-title', modalTitle);
  const bodyEl = mk('div', 'lobby-body profiles-body');
  const fileInput = Object.assign(document.createElement('input'), {
    type: 'file',
    accept: '.json,application/json',
    hidden: true,
  });

  const close = () => {
    visible = false;
    backdrop.hidden = true;
    applyCb = null;
    confirmOverwriteId = null;
    confirmDeleteId = null;
  };

  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) close();
  });

  const showStatus = (message: string, isError = false) => {
    statusEl.textContent = message;
    statusEl.className = `setup-status${isError ? ' is-error' : ''}`;
    statusEl.hidden = !message;
  };

  const header = mk('div', 'setup-header');
  header.append(titleEl, mkBtn('Close (Esc)', close));
  modal.append(header, statusEl, bodyEl, fileInput);

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseProfileFileJson(text);
      if (!parsed.profile) {
        showStatus(parsed.error ?? 'Could not read profile file.', true);
        return;
      }
      const added = addSavedProfile(parsed.profile);
      if (!added.ok) {
        showStatus(added.error ?? 'Could not save imported profile.', true);
        return;
      }
      confirmOverwriteId = null;
      confirmDeleteId = null;
      showStatus(`Imported ${parsed.profile.name}! Click Load to apply.`);
      renderBody();
    } catch {
      showStatus('Failed to read selected file.', true);
    }
  });

  function renderBody(): void {
    bodyEl.innerHTML = '';
    const active = currentProfile;

    if (active) {
      const curSec = addLobbySection('Current Customization');
      curSec.appendChild(renderProfileSummaryCard(active, undefined, 'is-current'));

      const curActions = mk('div', 'setup-btn-row');
      curActions.append(
        mkBtn(
          '+ Save as New',
          () => {
            confirmOverwriteId = null;
            confirmDeleteId = null;
            const res = addSavedProfile(active);
            if (!res.ok) {
              showStatus(res.error ?? 'Could not save profile.', true);
              return;
            }
            showStatus(`Saved "${res.entry!.profile.name}" to browser cache.`);
            renderBody();
          },
          'primary'
        ),
        mkBtn(`Export ${PROFILE_FILE_SUFFIX}`, () => {
          downloadProfileFile(active);
          showStatus(`Downloaded ${formatProfileFilename(active.name)}.`);
        }),
        mkBtn('Import File…', () => fileInput.click())
      );
      curSec.appendChild(curActions);
      bodyEl.appendChild(curSec);
    }

    const entries: SavedPlayerProfile[] = loadSavedProfiles();
    const listSec = addLobbySection(`Saved Profiles (${entries.length} / ${MAX_SAVED_PROFILES})`);
    if (entries.length === 0) {
      listSec.appendChild(
        mk(
          'div',
          'setup-muted',
          'No saved profiles yet. Save your current customization above or import a .shop-profile.json file.'
        )
      );
    } else {
      const list = mk('div', 'profiles-list');
      for (const entry of entries) {
        const actions = mk('div', 'profile-card-actions');
        const isOverwriting = confirmOverwriteId === entry.id;
        const isDeleting = confirmDeleteId === entry.id;

        const loadBtn = mkBtn(
          'Load',
          () => {
            const cb = applyCb;
            const loaded = sanitizeUserProfile(entry.profile);
            close();
            if (cb && loaded) cb(loaded);
          },
          'primary'
        );

        const overwriteBtn = mkBtn(
          isOverwriting ? 'Confirm Overwrite?' : 'Overwrite',
          () => {
            if (!active) return;
            if (!isOverwriting) {
              confirmOverwriteId = entry.id;
              confirmDeleteId = null;
              renderBody();
              return;
            }
            confirmOverwriteId = null;
            const res = updateSavedProfile(entry.id, active);
            if (!res.ok) {
              showStatus(res.error ?? 'Could not overwrite profile.', true);
              return;
            }
            showStatus(`Updated saved profile "${res.entry!.profile.name}".`);
            renderBody();
          },
          isOverwriting ? 'primary' : ''
        );
        overwriteBtn.title = 'Overwrite this saved profile with your current customization';

        const exportBtn = mkBtn('Export', () => {
          downloadProfileFile(entry.profile);
          showStatus(`Downloaded ${formatProfileFilename(entry.profile.name)}.`);
        });
        exportBtn.title = `Download ${formatProfileFilename(entry.profile.name)}`;

        const deleteBtn = mkBtn(
          isDeleting ? 'Confirm Delete?' : 'Delete',
          () => {
            if (!isDeleting) {
              confirmDeleteId = entry.id;
              confirmOverwriteId = null;
              renderBody();
              return;
            }
            confirmDeleteId = null;
            const res = deleteSavedProfile(entry.id);
            if (!res.ok) {
              showStatus(res.error ?? 'Could not delete profile.', true);
              return;
            }
            showStatus(`Deleted "${entry.profile.name}".`);
            renderBody();
          },
          isDeleting ? 'is-danger' : ''
        );

        actions.append(loadBtn, overwriteBtn, exportBtn, deleteBtn);
        list.appendChild(renderProfileSummaryCard(entry.profile, actions));
      }
      listSec.appendChild(list);
    }
    bodyEl.appendChild(listSec);
  }

  return {
    el: backdrop,
    open: (opts) => {
      closeActiveColorPickerPopover();
      currentProfile = sanitizeUserProfile(opts.current) ?? opts.current;
      modalTitle = opts.title ?? 'Player Profiles';
      titleEl.textContent = modalTitle;
      applyCb = opts.onApply;
      confirmOverwriteId = null;
      confirmDeleteId = null;
      showStatus('');
      visible = true;
      backdrop.hidden = false;
      renderBody();
    },
    close,
    isOpen: () => visible,
  };
}
