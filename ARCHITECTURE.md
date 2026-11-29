# Architecture & Code Tour

Top Shop Prototype is a zero-framework TypeScript + Vite web application built around **four strict layers** with one-way data flow. Nearly every module is small and single-purpose (~100–380 lines), making it easy to jump into any subsystem independently.

---

## High-Level Data Flow

```text
User Input (Click / Keyboard / Remote Guest)
        │
        ▼
   GameAction  ──►  src/engine/ (Pure, DOM-free deterministic reducer)
                           │
                           ▼
                    Next GameState  ──►  src/net/ (Host broadcasts redacted STATE_SYNC)
                           │
                           ▼
                     src/ui/ (DOM/CSS Grid/SVG renderer + prevState → nextState FX & SFX diff)
```

---

## Directory & Layer Map

### 1. Composition Root — `src/main.ts`
Bootstraps the app without any UI framework:
- Loads stored theme preferences and auto-saved match state (`localStorage`).
- Instantiates `soundFx`, `netSession` (`PeerJS` multiplayer coordinator), `moveDriver` (210ms escalator auto-slides and click-to-walk auto-stepping), `renderer`, and `modals`.
- Provides the `dispatch(action)` boundary: locally runs `applyAction(state, action)` directly; as an online Guest sends the action to the Host and waits for an authoritative `STATE_SYNC`.

### 2. Static Game Data & PS1 Catalogs — `src/config/`
All tunable numbers, authentic US `SLUS-013.33` strings/tables, and stage layouts stay out of engine logic:
- **`balance.ts`** — Pencil faces (`1`–`8`, `E`), shop capacities by chain level (`[3, 4, 5, 6]`), liquidation/buyout multipliers, match defaults.
- **`storesPart1.ts`, `storesPart2.ts`, `stores.ts`, `areaPools.ts`** — Full 44-store / 264-item catalog and 11 official segment pools.
- **`maps/builder.ts`, `maps/stagesPart1.ts`, `maps/stagesPart2.ts`, `maps/index.ts`** — ASCII-grid stage definitions compiled into tile graphs, hallways, escalators (`byEntryDir`), elevators, and store segments for all 10 PS1 stages.
- **`events.ts`, `eventTables.ts`** — All 55 Event cards, rank/net-worth rubber-banding weight tables, and monthly seasonal sales.
- **`bankRewards.ts`** — All 53 Bank Point Exchange definitions.
- **`signatureStore.ts`, `avatarTypes.ts`, `avatarParts.ts`, `walkSounds.ts`, `storeVisuals.ts`** — Custom Signature Store icons/templates, 16-animal vector standee parts, walk shoe SFX presets, and storefront visual metadata.

### 3. Pure Deterministic Engine — `src/engine/`
**Strict invariant:** `src/engine/` has **zero** DOM/browser references (`window`, `document`, `localStorage`) so the same reducer can run locally, in a WebRTC host browser, or on a headless Node server.
- **`types.ts` & `actions.ts`** — Canonical `GameState`, `MatchConfig`, `Player`, `Shop`, `Tile`, and every `GameAction` across phases (`ROLL_PENCIL`, `CHOOSE_DIRECTION`, `STEPPING`, `ESCALATOR_RIDE`, `BANK_MENU`, `SHOP_BUY_SLOT`, `SHOP_DELIVER`, `SHOP_BUY_RIVAL`, `EVENT_PICK`, `GAME_OVER`, etc.).
- **`state.ts`** — `createInitialGameState(...)` and the top-level `applyAction(state, action)` dispatcher.
- **`rng.ts` & `helpers.ts`** — Deterministic seeded PRNG and board/asset lookup utilities.
- **`movement.ts`, `movementLanding.ts`, `movePreview.ts`** — Pencil rolls, independent horizontal/vertical direction locking, escalator auto-slides, 1-step & move-reset undo history, Payday triggers, and click-to-walk reachable target calculation.
- **`shops.ts`, `shopHelpers.ts`, `shopShopping.ts`** — Store opening, adjacent L1–L4 chain merging, segment exclusivity, deliveries, rival shopping + `2×` Cash Back, buyouts, and negative-cash liquidation.
- **`bank.ts`, `bankEligibility.ts`, `bankHelpers.ts`, `bankShopEffects.ts`** — Bank Payday payout math and all 53 Point Exchange effects.
- **`events.ts`, `eventDraw.ts`, `eventStore.ts`, `effectTypes.ts`, `timedEffects.ts`** — 3-card event draw & reveal, card effects, interactive lot/store prompts, and round-based timed effect windows.
- **`turn.ts` & `matchStats.ts`** — Standings/tiebreakers, bankruptcy/target-assets/99-pt victory resolution, monthly asset snapshots, and per-player match telemetry.

### 4. Serverless Online P2P Networking — `src/net/`
Host-authoritative star topology built on `PeerJS` (`WebRTC` data channels):
- **`protocol.ts`** — Wire message types, runtime `isValidGameAction` validator, and `redactStateForClient` (replaces unflipped Event cards with `hidden_0..2` so guests cannot inspect face-down draws).
- **`hostRouter.ts`** — Pure, unit-tested host message router. Keeps bearer `clientToken`s private between each guest and host; broadcast `RoomRoster` snapshots only expose opaque public IDs (`guest_N`).
- **`session.ts` & `guestTransport.ts`** — PeerJS host/guest lifecycle, `?room=` invite codes, reconnect handling, live 3D pencil spin broadcasts, and turn pings.
- **`wireState.ts`, `avatarSync.ts`, `signatureSync.ts`** — Strips mid-game stats/history from per-turn `STATE_SYNC` packets (restoring them on `GAME_OVER`), and syncs custom images/standees and Signature Store specs out-of-band.

### 5. DOM Rendering, Input, Audio & Modals — `src/ui/` + `src/styles/`
- **Orchestration & Diff-Driven FX:** `gameRenderer.ts` coordinates HUD, board, action panel, and log renders, passing `(prevState, nextState)` to `stateDiff.ts` to drive `fxOverlay.ts` popups/animations and `soundFx.ts` / `walkSoundFx.ts` retro Web Audio SFX identically for local and remote turns.
- **Board & Map Overlays:** `boardView.ts` + `storeTileView.ts` + `routeOverlay.ts`. Note that `boardView.ts` constructs the CSS Grid stage once per map load and patches tile classes/tokens in place so CSS transitions and hover previews never flicker.
- **Action Panels & Keyboard Navigation:** `actionPanel.ts` delegates to phase panels (`pencilView.ts`, `shopPanel.ts`, `deliverPanel.ts`, `bankPanel.ts`, `eventPanel.ts`, `shoesPanel.ts`) using shared controls (`choiceUi.ts`). `keyboard.ts` + `spatialNav.ts` provide movement holds, `1–9`/`0/S`/`Q`/`U`/`Esc` shortcuts, universal `Space`/`Enter` primary confirm, and 2D row-aware arrow navigation.
- **Theming & End-of-Match Analytics:** `themeConfig.ts` + `themeModal.ts` derive WCAG AA dark/light & color-blind palette tokens; `victoryModal.ts`, `victoryChart.ts`, and `victoryAwards.ts` render the celebration banner, SVG Net Worth trajectory chart, curated outlier-driven per-player Match Awards columns, and 3-tab standings table.
- **Setup, Lobby, Save/Load & Debug Tools:** `homeModal.ts`, `setupModal.ts`, `lobbyModal.ts`, `persistence.ts`, `stateValidation.ts`, and a non-blocking right debug drawer (`debugDrawer.ts`, `debugActions.ts`).

---

## Anatomy of a Turn (Quick Trace)
1. **Spin / Roll:** Player clicks the 3D pencil or hits `Space` (`keyboard.ts` → `pencilView.ts` → `dispatch({ type: 'ROLL_PENCIL', chosenFace })`).
2. **Reduce:** `applyAction` in `src/engine/state.ts` transitions `ROLL_PENCIL` → `CHOOSE_DIRECTION` or `STEPPING` (or `EVENT_PICK` on `E`), immutably returning the next `GameState`.
3. **Sync (if Online):** Host broadcasts a redacted `STATE_SYNC` via `wireState.ts`; Guests receive it and step forward cleanly.
4. **Render + FX:** `gameRenderer.ts` patches `boardView.ts`, rebuilds `actionPanel.ts`, and feeds `(prevState, nextState)` to `stateDiff.ts`, triggering step hops, escalator glides, coin popups, and synthesized SFX.

---

## Contributor Cookbook ("Where Do I Go to Change X?")

| Task | Primary Files |
| :--- | :--- |
| Tune a store price, item probability, or default rule | `src/config/balance.ts`, `src/config/storesPart1.ts`, `src/config/storesPart2.ts`, `src/config/events.ts`, `src/config/bankRewards.ts` |
| Add a new stage/map | `src/config/maps/stagesPart*.ts` + register in `src/config/maps/index.ts` |
| Add an opt-in house rule | Add field to `MatchConfig` in `src/engine/types.ts` → enforce in `src/engine/` → expose toggle in `src/ui/setupModal.ts` |
| Add or tune a Match Award superlative | `AWARD_SPECS` and outlier weights in `src/ui/victoryAwards.ts` |
| Add a keyboard shortcut or adjust menu nav | `src/ui/keyboard.ts`, `src/ui/spatialNav.ts`, `src/ui/choiceUi.ts` |
| Speed up manual UI testing | Unlock the right-docked Debug Drawer in `src/ui/debugDrawer.ts` (`?debug=1` or developer unlock) |

---

## Key Conventions & Things to Know Upfront
- **Pure-Node Test Environment (`tests/`):** Vitest runs in Node **without `jsdom`**. Keep pure logic (engine transitions, spatial navigation math, award selection, chart tick spacing, theme token math) cleanly separated from DOM manipulation so it stays trivial to unit test.
- **Persistent vs. Rebuilt UI Regions:** `boardView.ts` patches existing DOM tiles/tokens in-place per stage; `actionPanel.ts` rebuilds its body per state change. Keep any ephemeral per-screen UI state inside the panel's own closure or external helpers like `boardPickState.ts`.
- **Modular Stylesheets (`src/styles.css` + `src/styles/*.css`):** `src/styles.css` serves as an ordered `@import` barrel over 16 focused feature stylesheets (`base`, `board`, `tiles`, `hud`, `panels`, `pencil`, `modals`, `fx`, `avatar-studio`, `calendar`, `home-and-inspector`, `mobile`, `choices`, `victory`, `debug`, `themes`), preserving cascade order while theme variables derive dynamically onto `:root` via `themeConfig.ts`.
- **Multiplayer Credential Privacy:** Never log, broadcast, or display `clientToken` or PeerJS `peerId` values in `RoomRoster` or UI state; always use `guest_N`.
- **Windows PowerShell:** Use `npm.cmd test` and `npm.cmd run build` if script execution policy blocks `npm.ps1`.
