# Contributing to Top Shop Prototype

Welcome! Contributions, playtest bug reports, balance feedback, code reviews, and pull requests are always appreciated.

If you are opening the codebase for the first time, start with **[ARCHITECTURE.md](ARCHITECTURE.md)** for the data-flow tour and **[ROADMAP.md](ROADMAP.md)** for current feature status and future ideas.

---

## Getting Started & Local Verification

```bash
npm install        # Install dependencies
npm run dev        # Start Vite dev server (localhost:5173 + LAN host)
npm test           # Run automated Vitest suite (pure Node, ~0.5s)
npm run build      # Type-check (tsc --noEmit) and production bundle to dist/
npm run preview    # Preview the built dist/ bundle locally
```

> **Windows PowerShell note:** Use `npm.cmd` (e.g., `npm.cmd test`, `npm.cmd run build`) if your PowerShell script execution policy blocks `npm.ps1`.

Always run both `npm test` and `npm run build` after making edits and resolve all failures or TypeScript errors before opening a PR.

---

## Core Guardrails & Non-Negotiable Invariants

### 1. Authentic PS1 Default (`SLUS-013.33`)
- All verified PS1 mechanics, economy/Payday math, probabilities, stage layouts, and original US spellings (`Fruits Market`, `Mash Potato`, `Go-Carts`, `Final Sale`) are locked as the default ruleset.
- Any gameplay-altering additions or house rules must live strictly behind opt-in toggles in `MatchConfig` (`src/engine/types.ts` + `src/ui/setupModal.ts`).

### 2. Strict Layer Separation
- **`src/config/`** — Pure static catalogs, probabilities, ASCII stage maps, avatar parts, and walk sound metadata.
- **`src/engine/`** — Pure, deterministic, action-driven state machine (`applyAction(state, action)`). **Must contain zero DOM/browser references** (`window`, `document`, `localStorage`, timers) so the engine stays portable to WebRTC hosts or dedicated Node servers.
- **`src/net/`** — Host-authoritative PeerJS/WebRTC transport, action validation, redaction, and out-of-band sync.
- **`src/ui/` & `src/main.ts`** — DOM, CSS Grid, SVG, synthesized Web Audio, `localStorage`, and keyboard/mouse controls only.

### 3. Multiplayer Credential Privacy
- Guest `clientToken` values are private bearer credentials shared only between the owning guest tab and the host.
- **Never** expose `clientToken` or raw PeerJS `peerId` values in `RoomRoster`, broadcast logs, or UI elements — always map them to host-assigned opaque IDs (`guest_N`).

### 4. Code Clarity & Comment Integrity
- Keep files focused by responsibility (most TypeScript modules sit around ~100–380 lines) and never cram multiple statements onto one line.
- **Preserve existing human-written comments**, `SLUS_013.33` memory-address references, and edge-case notes unless the underlying logic they describe is removed or replaced.

---

## Code Review Guide & Module Stability Tiers (Pre-`1.0.0`)

Before cutting a `1.0.0` release, two gates remain: **(1)** completing a full human code review across the core architecture, and **(2)** replacing all AI-generated placeholder **art and audio** assets (vector art icons/standees and synthesized sound/fanfare effects) with human-made assets.

Because the core feature set is largely in place, modules fall into **three stability tiers** to help reviewers prioritize time:

### Tier 1 — Frozen / Least Likely to Change *(Best Place to Start Reviewing)*
Feature-complete and locked in; should only change to fix bugs or address review findings:

- **Core Pure Engine (`src/engine/`):**
  - Turn, stats, timing & helpers: `rng.ts`, `helpers.ts`, `effectTypes.ts`, `timedEffects.ts`, `turn.ts`, `matchStats.ts`
  - Movement & escalators: `movement.ts`, `movementLanding.ts`, `movePreview.ts`
  - Shops, Bank & Events: `shops.ts`, `shopHelpers.ts`, `shopShopping.ts`, `bank.ts`, `bankEligibility.ts`, `bankHelpers.ts`, `bankShopEffects.ts`, `events.ts`, `eventDraw.ts`, `eventStore.ts`
- **Networking Security & Protocol Core (`src/net/`):**
  - `protocol.ts`, `hostRouter.ts`, `wireState.ts`, `signatureSync.ts`, `guestTransport.ts`, `session.ts`
  - *(Future `Phase 3B` TURN/NAT relay support will only swap ICE server configuration rather than rewriting the router, token isolation, or event redaction.)*
- **Static Catalogs & Map Compiler (`src/config/`):**
  - `maps/builder.ts`, `maps/stagesPart1.ts`, `maps/stagesPart2.ts`, `storesPart1.ts`, `storesPart2.ts`, `areaPools.ts`, `events.ts`, `eventTables.ts`, `bankRewards.ts`, `walkSounds.ts`, `avatarTypes.ts`, `signatureStore.ts`
- **Standalone Pure UI Utilities (`src/ui/`):**
  - `stateValidation.ts`, `persistence.ts`, `spatialNav.ts`, `moneyText.ts`, `cashCounter.ts`, `imageCropper.ts`, `colorPicker.ts`

### Tier 2 — Settled Structure, Occasional Playtest Polish
- **Phase Action Panels & Keyboard Controls:** `actionPanel.ts`, `shopPanel.ts`, `deliverPanel.ts`, `bankPanel.ts`, `eventPanel.ts`, `shoesPanel.ts`, `pencilView.ts`, `keyboard.ts`
- **Victory & Awards:** `victoryAwards.ts` *(may get `minNotable` threshold tuning)*, `victoryChart.ts`, `victoryModal.ts`
- **Shell & Modals:** `src/main.ts`, `setupModal.ts`, `themeConfig.ts`, `themeModal.ts`, `homeModal.ts`, `lobbyModal.ts`, `lobbyRoomView.ts`

### Tier 3 — Most Likely to Churn, Refactor, or Be Replaced Before `1.0.0` *(Review Last)*
- **Placeholder Art Assets (`src/config/avatarParts.ts`, `src/ui/avatarSvg.ts`, `src/config/storeVisuals.ts`, icon rendering in `src/ui/storeTileView.ts`, and `createCameraSvg` in `src/ui/avatarModal.ts`):** All AI-generated placeholder SVGs (`16`-animal standees, `32` store/tile/Signature Store icons, and the photo-upload camera icon) will be replaced with human-made art before `1.0.0`. *(Note: CSS/HTML UI visuals—3D pencil prism, striped awnings, confetti, emojis—and dynamic UI/data SVGs in `routeOverlay.ts` & `victoryChart.ts` stay as-is.)*
- **Placeholder Synth Audio & SFX (`src/ui/soundFx.ts`, `src/ui/walkSoundFx.ts`):** All procedural Web Audio SFX, victory fanfares, and novelty walk-shoe sounds will be replaced with human-made audio/music assets before `1.0.0`.
- **Stylesheets (`src/styles.css` + `src/styles/*.css`):** Split into 16 ordered feature stylesheets (`base`, `board`, `tiles`, `hud`, `panels`, `pencil`, `modals`, `fx`, `avatar-studio`, `calendar`, `home-and-inspector`, `mobile`, `choices`, `victory`, `debug`, `themes`) imported via `src/styles.css` so cascade order stays intact while keeping each file focused.
- **Board & FX Renderers (`boardView.ts`, `storeTileView.ts`, `routeOverlay.ts`, `fxOverlay.ts`):** Settled for the CSS-Grid prototype, though these form the swap boundary if a `PixiJS` canvas renderer is ever built later.
- **`src/engine/types.ts` & `src/engine/state.ts`:** Core state is stable, though any opt-in house rule adds a `MatchConfig` field here.

### Recommended Full-Review Order
1. **`src/engine/`** — Rules accuracy (`SLUS_013.33`), state transitions, undo/escalator edge cases, determinism.
2. **`src/net/`** — Trust boundary (`isValidGameAction`, `redactStateForClient`, `clientToken` isolation, disconnect/reconnect recovery).
3. **`src/ui/persistence.ts` & `src/ui/stateValidation.ts`** — Save/load schema validation and resilience against malformed JSON.
4. **`src/ui/` panels & `src/main.ts`** — DOM lifecycle, listener cleanup, keyboard/spatial navigation, light/dark contrast.
5. **`src/styles/` & `src/styles.css`** — Theme variable consistency, cascade order, and responsive mobile/modal/table layouts.

---

## Testing & Pull Request Checklist

- **Pure-Node Vitest Environment:** Tests in `tests/` run directly in Node without `jsdom`. When adding UI behaviors (such as `spatialNav.ts`, `victoryAwards.ts`, `selectChartXTickIndices`, or `themeConfig.ts`), keep the core logic in pure DOM-free helpers so it can be unit tested cleanly.
- **No Node Builtins in Tests:** Keep `tests/` compatible with the project `tsconfig.json` (which has no `@types/node`); use Vite's `import.meta.glob(..., { query: '?raw', import: 'default', eager: true })` if a test needs to inspect source files.

Before submitting a PR, verify:
- [ ] `npm test` passes (all test files green, new logic covered by unit tests).
- [ ] `npm run build` (`tsc --noEmit && vite build`) passes cleanly with zero errors.
- [ ] `src/engine/` remains 100% free of DOM or browser APIs.
- [ ] No `clientToken` or `peerId` values leak into rosters, logs, or UI state.
- [ ] Visual/menu changes work cleanly with **both Dark and Light themes** and **keyboard navigation** (`Arrows`, `1–9`, `Space`/`Enter`, `Esc`).

---

## AI-Assisted Contributions
As noted in [README.md](README.md), this prototype is developed with AI coding and reverse-engineering assistance alongside human design, direction, code review, and playtesting. AI-assisted PRs are welcome as long as you have tested the changes, verified tests and build pass, and understand what the code does.
