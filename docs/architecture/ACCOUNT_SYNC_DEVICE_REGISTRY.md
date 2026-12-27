# OPEN-VERSE — Account Sync & Silent Device Registry (v2.0.6 foundation)

Status: **foundation shipped, backend adapter pluggable, no CI triggered yet.**

Goal: a user signs in with the **same Google account** on any number of devices
(Windows, macOS, Linux, Android, iOS) and chats, workspaces and active sessions
sync automatically — **zero QR codes, zero pairing prompts, zero "companion"
messaging**. The account silently tracks every signed-in device so future
remote-control / cross-device execution can build on top of this.

---

## 1. Device registry schema (account-scoped)

One row per install, keyed by the Google account subject (`user_id` = `sub`):

| Field | Type | Notes |
|---|---|---|
| `device_id` | UUID | generated **once per install**, persisted in `OPENVERSE_HOME/device.json` |
| `user_id` | string | Google account subject ID (`sub`) |
| `device_name` | string | human-friendly hostname/model, editable later |
| `platform` | enum | `windows` \| `macos` \| `linux` \| `android` \| `ios` |
| `app_version` | string | e.g. `2.0.6` |
| `capabilities` | JSON array | desktop: `["chat","files","shell","browser"]`, mobile: `["chat","voice","notifications"]` |
| `status` | enum | `online` \| `offline` |
| `last_seen_at` | epoch ms | updated by the presence heartbeat |
| `created_at` | epoch ms | set on first sign-in for this install |
| `control_enabled` | boolean | **default `false`** — reserved for explicit future opt-in |

`control_enabled` stays `false`. No remote device control is activated by this
change; the column exists so enabling it later is a data change, not a schema or
migration.

## 2. Storage layout (isolated from Hermes)

Everything lives under `OPENVERSE_HOME`, never `~/.hermes`:

```
<OPENVERSE_HOME>/device.json                 persistent install device_id
<OPENVERSE_HOME>/account-sync/mirror.sqlite  offline-first SQLite cache
```

The mirror is the **local source of truth while offline**; the remote backend is
reconciled when connectivity returns.

## 3. Sync model (silent, offline-first)

- Chat threads, message history and workspace metadata are mirrored keyed by
  `user_id` + `conversation_id` — **not** trapped per-device.
- Local SQLite is the fast offline-first cache. Background sync reconciles
  changes using `updated_at` timestamps (last-writer-wins per conversation).
- On **sign-in**: upsert the current device into the user's registry and start a
  lightweight presence heartbeat (default 60 s).
- On **sign-out**: mark the device `offline` and revoke it from the registry.
- Every network failure **degrades to the local cache** — a backend outage never
  blocks the UI and never loses local data.

## 4. Pluggable backend adapter

`SyncBackendAdapter` is the single seam (`electron/account-sync.ts`):

```ts
interface SyncBackendAdapter {
  upsertDevice(device: RegisteredDevice): Promise<void>
  deleteDevice(userId: string, deviceId: string): Promise<void>
  listDevices(userId: string): Promise<RegisteredDevice[]>
  pushConversations(userId: string, items: SyncedConversation[]): Promise<void>
  pullConversations(userId: string, since: number): Promise<SyncedConversation[]>
}
```

Three implementations ship, selected by `createBackendAdapter()`:

| Adapter | Config | Use |
|---|---|---|
| `local` | none (default) | offline-only, zero accounts, works today |
| `rest` | base URL + bearer token | any self-hosted REST service / Cloudflare Worker |
| `supabase` | project URL + anon key | free-tier hosted sync |

Swapping the backend is a config change — **zero app refactor**.

## 5. IPC contract (renderer never touches SQLite or the network)

Main owns the registry; the renderer asks and watches.

| Channel | Direction | Purpose |
|---|---|---|
| `hermes:account-sync:snapshot` | invoke | full snapshot (device list, counts, backend, errors) |
| `hermes:account-sync:heartbeat` | invoke | force a presence tick |
| `hermes:account-sync:reconcile` | invoke | push + pull now |
| `hermes:account-sync:mirror-conversation` | invoke | record a conversation change |
| `hermes:account-sync:list-conversations` | invoke | read the mirror |
| `hermes:account-sync:changed` | main → renderer | broadcast on every state change |

`preload.ts` exposes these as `window.hermesDesktop.accountSync`; the renderer
holds them in a nanostore (`src/store/account-sync.ts`).

## 6. UI — Settings → Account & Devices

Same layout on desktop and mobile:

- list of devices signed into the account: **device name, platform icon, last
  active, `Current device` badge, `Sign out` button**
- **No** "Connected to Host", **no** "Pairing", **no** "companion" banners
  anywhere on the home/chat screen
- entry point: Settings → About → **Account & Devices**

## 7. Guardrails

- Isolation: `OPENVERSE_HOME`, `dev.cn2.openverse`, `openverse://` — zero
  collisions with `hermes-agent`.
- Modular reuse only — no external repo copied.
- No client secrets in the tree; Google Sign-In uses the baked public
  `BAKED_GOOGLE_CLIENT_ID`.
- Token acquisition is runtime-only (`git credential fill`); never persisted,
  never printed.

---

# 8. Task Router — 3-tier capability-aware dispatch (v2.0.6 / v2.1.0)

When a Task is created or run, the router decides **where** it executes. The
registry from §1 is what makes that decision possible; the router is the layer
that reads it and acts.

```
tier 1  this device covers every required capability  -> run locally now
tier 2  an eligible online worker covers them        -> dispatch, stream back
tier 3  neither                                      -> structured status +
                                                        Queue Task / Cancel
```

### 8.1 Classify first (conservative, high precision)

`electron/task-capabilities.ts` is a **pure module** — no Electron, no Node
imports — so main, the renderer and mobile all agree on the same answer.

| Capability | Applies to | Default |
|---|---|---|
| `chat`, `web_search` | every surface | **always local** |
| `files`, `shell`, `browser`, `docker` | desktop only | routed away from mobile |

The classifier is deliberately **conservative**: over-classifying ships a phone
task to another computer for no reason, which is the expensive mistake. Ambiguous
text stays local. An explicit `capabilities.task_capabilities` list widens or
narrows the platform default; `chat` can never be advertised away.

### 8.2 Pick a worker (consent, not inference)

A device is an eligible worker only if **all** hold:

- `status: 'online'` (fresh, from §8.4's registry read)
- `revoked` is not set
- consent: `control_enabled: true` **OR** `capabilities.worker_trusted: true`

Being a desktop is **never** by itself consent. Candidates are ordered
deterministically (score → `last_seen_at` → `device_id`) so two routers pick the
same worker.

### 8.3 Tier 3 — the honest structured status

If no eligible online worker covers the requirements, the router returns
**verbatim** (this string is the contract):

> No online computer found for this task. Queue it for when your desktop comes online?

with exactly two actions: **`Queue Task`** and **`Cancel`**. It never hangs, never
throws into the caller, and never claims the task ran. The registry read is
bounded by a timeout, so a dead backend answers honestly instead of spinning.

`Queue Task` persists to a SQLite `task_queue` under
`<OPENVERSE_HOME>/account-sync/task-queue.sqlite` (separate file from
`mirror.sqlite` on purpose — a routing queue is disposable, conversation history
is not). The queue drains automatically on the presence heartbeat, so "when your
desktop comes online" is a real trigger, not a promise. A queued task whose
requirements are still unmet **stays queued** — never dropped for being early.

### 8.4 Registry read — backend first, mirror second

`AccountSyncService.freshDevices(userId)` is the router's read. It prefers the
live backend and falls back to the local mirror; it **rejects rather than
resolving empty** on failure, because "couldn't reach your computers" and "you
have no other computers" are different answers and only one of them is true.

### 8.5 Transport is pluggable — config, never code

`electron/task-transport.ts` defines one `TaskTransport` interface with three
implementations. Swapping them changes **zero** UI, store or router code:

| Transport | Config | Use |
|---|---|---|
| `rest-polling` (default) | `OPENVERSE_TASK_ROUTER_URL` | free tier today — no always-on server |
| `websocket` | `OPENVERSE_TASK_ROUTER_URL` + kind | a server that can hold a socket |
| `supabase-realtime` | `OPENVERSE_SUPABASE_URL` + `_ANON_KEY` | Supabase Realtime channels |
| `none` | (nothing set) | honest `accepted: false`, never a fake send |

`OPENVERSE_TASK_ROUTER_KIND` selects one; a transport missing what it needs
degrades to `none` rather than throwing at startup. An unconfigured backend also
has no workers, so the task lands in tier 3 with the spec's message.

### 8.6 State authority

Main owns the decision, the queue and the transport. The renderer receives
decisions and progress and offers the two actions; it **never computes a route**,
so a stale window can never disagree with the process that will actually run the
task. Progress is keyed by `conversationId`, so a Task view renders the card for
its own chat only.

### 8.7 IPC contract

| Channel | Direction | Purpose |
|---|---|---|
| `hermes:task-router:route` | invoke | decide only (safe pre-flight hint) |
| `hermes:task-router:submit` | invoke | route, then dispatch on tier 2 |
| `hermes:task-router:queue` | invoke | tier 3, the `Queue Task` action |
| `hermes:task-router:cancel` | invoke | tier 3, the `Cancel` action |
| `hermes:task-router:flush` | invoke | drain the queue now |
| `hermes:task-router:queued-count` | invoke | how many are waiting |
| `hermes:task-router:event` | main → renderer | progress + output stream |

`preload.ts` exposes these as `window.hermesDesktop.taskRouter`; the renderer
holds them in `src/store/task-router.ts`. The card renders in the composer
status stack via `src/components/task-route-card.tsx`.

---

# Files modified / created (this change set)

## A. Desktop startup-crash fix (`hermes-agent/apps/desktop/`) — **3 files modified**

Root cause: commit `8099de6b60` renamed the ambient declarations
`__HERMES_INSTALL_STAMP__` / `__HERMES_PRODUCT_IDENTITY__` →
`__OPENVERSE_*`, but `scripts/bundle-electron-main.mjs` still set the **old**
define keys. The define silently never matched, `product-identity.ts` fell
through to `require('../product-identity.cjs')`, and `files` did not include
that file in `app.asar` → `Cannot find module` on launch, Windows/macOS/Linux.

| File | Change |
|---|---|
| `scripts/bundle-electron-main.mjs` | define keys → `__OPENVERSE_INSTALL_STAMP__`, `__OPENVERSE_PRODUCT_IDENTITY__` |
| `electron-builder.config.cjs` | `files` now includes `product-identity.cjs` (belt-and-braces for the fallback) |
| `scripts/verify-side-by-side-macos.mjs` | same stale define key corrected |

## B. Hermes Agent scoped changes (desktop) — **18 modified, 4 created**

Terminology, themes, updater, account sync — nothing else in Hermes touched.

**Created:**

| File | Purpose |
|---|---|
| `electron/account-sync.ts` | device registry, SQLite mirror, adapter factory, `AccountSyncService` (879 lines) |
| `electron/account-sync-ipc.ts` | IPC registration + broadcast |
| `src/store/account-sync.ts` | nanostore + preload bridge |
| `src/components/account-devices-settings.tsx` | Settings → Account & Devices UI |

**Modified:**

| File | Purpose |
|---|---|
| `electron/main.ts` | create service, register IPC, drive lifecycle off Google sign-in/out |
| `electron/preload.ts` | expose `hermesDesktop.accountSync` |
| `src/global.d.ts` | account-sync typings |
| `src/app/settings/about-settings.tsx` | `account-devices` subpage |
| `src/app/settings/other-subpages.ts` | register subpage |
| `src/app/settings/subpages.ts` | subpage icon |
| `src/app/settings/index.tsx` | `Account & Devices` label |
| `src/themes/presets.ts` | `cosmicTheme` + `slateTheme`; `DEFAULT_SKIN_NAME='cosmic'`; `RETIRED_SKINS` |
| `src/themes/context.tsx` | picker filtered to exactly `cosmic` / `slate` |
| `src/app/settings/appearance-settings.tsx` | theme selector shows only the 2 OPEN-VERSE themes |
| `src/i18n/en.ts` | `Chats`/`Sessions` → **`Tasks`**, `New chat`/`New session` → **`New task`** |
| `src/i18n/redesign/en.ts` | same terminology pass |
| `src/lib/icons.ts`, `src/lib/pixel-icons.ts` | icons for the new subpage |
| `index.html` | Cosmic default boot background `#05070D` |
| `scripts/verify-side-by-side-macos.mjs` | (also in A) |

**Updater:** already wired to
`https://github.com/cn2-dev/open-verse-releases/releases/latest/download`
(`update-feed.cjs` → `STABLE_GITHUB_RELEASE_BASE`), serving `stable.yml` /
`stable-mac.yml` / `stable-linux.yml` + `latest.json`. Settings → About's
checker and the home-screen update popup both read this feed.

## C. Website (`website/`) — committed `09aace1`

- `style.css` + all 7 pages converted to CSS custom properties
- `data-theme="cosmic"` (default) / `data-theme="slate"`, persisted in
  `localStorage`, anti-flash bootstrap in `<head>`
- Theme switcher in the top nav of every page

## D. Mobile (`mobile-shell/`) — see the mobile rebrand commit

- Full-bleed OPEN-VERSE splash → Google Sign-In → app
- AnythingLLM assets/strings removed
- `openverse://` deep-link scheme

## E. Task Router (`hermes-agent/apps/desktop/`) — **5 created, 4 modified**

**Created:**

| File | Purpose |
|---|---|
| `electron/task-capabilities.ts` | pure capability vocabulary, conservative classifier, worker eligibility, deterministic candidate selection |
| `electron/task-transport.ts` | `TaskTransport` + REST-polling / WebSocket / Supabase Realtime / none, env-driven factory |
| `electron/task-router.ts` | 3-tier decision, SQLite `task_queue`, auto-dispatch on heartbeat |
| `electron/task-router-ipc.ts` | IPC registration + event broadcast |
| `electron/task-capabilities.test.ts` | classifier + eligibility + ordering invariants |
| `electron/task-router.test.ts` | all three tiers, verbatim tier-3 contract, queue/cancel/flush, streaming |
| `src/store/task-router.ts` | nanostore mirror, conversation-scoped |
| `src/store/task-router.test.ts` | conversation-scoping boundary |
| `src/components/task-route-card.tsx` | the Task view's card (tier-3 message + `Queue Task`/`Cancel`) |

**Modified:**

| File | Change |
|---|---|
| `electron/main.ts` | construct transport + router, register IPC, flush on heartbeat |
| `electron/preload.ts` | expose `hermesDesktop.taskRouter` |
| `electron/account-sync.ts` | `freshDevices()` registry read, `onHeartbeat()` hook |
| `src/global.d.ts` | router typings |
| `src/app/chat/composer/status-stack/index.tsx` | mount `TaskRouteCard` for the active conversation |

---

## Verification performed before any CI build

1. `tsc --noEmit` / `typecheck` — see the report below for the pre-existing red
   files that are intentionally left untouched.
2. Fresh `pnpm run pack` → `release/win-unpacked/resources/app.asar` inspected:
   contains `product-identity.cjs` **and** the baked identity in the main chunk.
3. Unpacked app launched with zero main-process exceptions.
