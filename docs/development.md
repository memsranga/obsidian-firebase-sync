# Development guide

This guide covers how to build and test the plugin, which Obsidian and Firebase APIs it uses, and how each part is implemented.

## Prerequisites

- Node.js 22.12 or later.
- Java 21 or later, for the Firestore emulator used by `npm run test:firebase`. With SDKMAN, run `sdk env` in the repository to install or switch to the version in `.sdkmanrc`.
- Obsidian 1.8.7 or later, with a test vault you can delete.

## Commands

```
npm install
npm run dev            # rebuild main.js on every change
npm run build          # type-check with tsc, then build a minified main.js
npm run lint           # ESLint with eslint-plugin-obsidianmd
npm run format         # format with Prettier
npm run format:check   # check formatting, as CI does
npm test               # unit tests in tests/
npm run test:firebase  # security rule and Firestore tests in firebase/, run against the emulator
npm run docs:dev       # documentation site with hot reload
npm run docs:build     # build the documentation site
```

## Project layout

```
src/
  main.ts                plugin lifecycle, commands, vault events and retry triggers
  settings.ts            settings interface and defaults
  local-storage.ts       device ID, sync index and last sync time in device-local storage
  obsidian-vault.ts      LocalVault on the Vault, FileManager and adapter APIs
  firebase.ts            Firebase app, Auth and Firestore setup, connection error check
  ui/
    settings-tab.ts      settings tab with config fields, remote vault, sync status and account
    sync-dialog.ts       step-by-step dialog for setup, the remote vault, review and progress
    sync-plan-view.ts    what a sync would change, with the note names under each count
    progress-view.ts     status line, progress bar, counts and log of a sync
    sync-ribbon.ts       ribbon icon for the sync status
  firestore-remote.ts    transactional uploads and tombstones, changes listener, full fetch
  firestore-vaults.ts    vault list with note counts, vault document
  sync/
    engine.ts            queue, downloads, debounce, pending list, local index and status
    decide.ts            latest-wins decisions
    plan.ts              notes for each kind of change a sync would make, and the review threshold
    activity.ts          what the current sync changed, for the progress view
    paths.ts             skip rules, remote path checks, file IDs and ID validation
    hash.ts              SHA-256 through SubtleCrypto
tests/                   unit tests for src/sync, and the in-memory FakeVault
firebase/
  firebase.json          emulator config
  firestore.rules        security rules
  firestore.indexes.json index exemption for the content field
  rules.test.ts          security rule tests
  remote.test.ts         FirestoreRemote tests
  sync.test.ts           two devices syncing one vault
docs/
  .vitepress/config.ts   documentation site config
  index.md               site home page
  guide.md               includes README.md
  development.md         this guide
styles.css               ribbon icon states, progress counts, log and note lists
manifest.json            plugin id, name, version and minAppVersion
versions.json            plugin version to minimum Obsidian version
esbuild.config.mjs       bundles src/main.ts into main.js
eslint.config.mts        lint config
```

`src/sync` imports neither `obsidian` nor `firebase`. That keeps the sync logic runnable in Node.js, where Vitest tests it with fakes. `obsidian-vault.ts` connects it to the vault, and `firestore-remote.ts` connects it to Firestore.

## Running the plugin in Obsidian

1. Create a test vault in Obsidian.
2. Create the folder `<vault>/.obsidian/plugins/firebase-sync/`.
3. Run `npm run dev`, then copy or symlink `main.js`, `manifest.json` and `styles.css` into that folder.
4. In Obsidian, open Settings, Community plugins, turn off Restricted mode if needed, and enable Firebase Sync.
5. After each rebuild, turn the plugin off and on again, or run the "Reload app without saving" command.

> [!IMPORTANT]
> The folder name must match the `id` in `manifest.json`, which is `firebase-sync`.

### Debugging

- On macOS, open the developer tools with Option+Command+I. Errors from the plugin appear in the Console tab, and `main.js` from `npm run dev` includes an inline source map.
- On iOS and iPadOS 16.4 or later, turn on Web Inspector in Safari's Advanced settings on the device, connect it to a Mac, and inspect Obsidian from Safari's Develop menu on the Mac.

## How an Obsidian plugin is put together

Obsidian loads `main.js` from the plugin folder and instantiates its default export. The class extends `Plugin`.

```ts
export default class FirebaseSyncPlugin extends Plugin {
	async onload(): Promise<void> { ... }
	onunload(): void { ... }
}
```

- `manifest.json` gives the plugin `id`, `name`, `version`, `minAppVersion`, `description` and `isDesktopOnly`. This plugin sets `isDesktopOnly` to `false`, so it runs on mobile and cannot use Node.js or Electron APIs.
- `esbuild.config.mjs` bundles `src/main.ts` and every dependency, including Firebase, into one CommonJS file. It leaves `obsidian`, `electron` and the CodeMirror packages external because Obsidian provides them at runtime.
- `versions.json` maps each plugin version to the minimum Obsidian version it needs. `npm version` runs `version-bump.mjs`, which updates `manifest.json` and `versions.json`.
- A release is a GitHub release whose tag equals the `version` in `manifest.json`, with `main.js`, `manifest.json` and `styles.css` attached. See [Releasing](#releasing).

## Obsidian APIs used

| API                                                                                    | Since  | Where                | Purpose                                                                     |
| -------------------------------------------------------------------------------------- | ------ | -------------------- | --------------------------------------------------------------------------- |
| `Plugin.onload`, `Plugin.onunload`                                                     | 0.9.7  | `main.ts`            | Start and stop the plugin                                                   |
| `Plugin.loadData`, `Plugin.saveData`                                                   | 0.9.7  | `main.ts`            | Read and write settings in `data.json`                                      |
| `Plugin.addSettingTab`                                                                 | 0.9.7  | `main.ts`            | Register the settings tab                                                   |
| `Plugin.registerEvent`                                                                 | 0.9.7  | `main.ts`            | Subscribe to vault events and unsubscribe on unload                         |
| `Plugin.registerDomEvent`                                                              | 0.14.8 | `main.ts`            | Subscribe to network, focus and visibility events and unsubscribe on unload |
| `Workspace.onLayoutReady`                                                              | 0.11.0 | `main.ts`            | Wait until Obsidian finishes loading the vault                              |
| `Vault.on('create' \| 'modify' \| 'delete' \| 'rename')`                               | 0.9.7  | `main.ts`            | Detect note changes                                                         |
| `Vault.getMarkdownFiles`                                                               | 0.9.7  | `obsidian-vault.ts`  | List notes for the startup scan                                             |
| `Vault.getFileByPath`, `Vault.getFolderByPath`                                         | 1.5.7  | `obsidian-vault.ts`  | Look up a file or folder by path                                            |
| `Vault.read`                                                                           | 0.9.7  | `obsidian-vault.ts`  | Read note content                                                           |
| `Vault.process`                                                                        | 1.1.0  | `obsidian-vault.ts`  | Overwrite a note with a downloaded copy                                     |
| `Vault.create`, `Vault.createFolder`                                                   | 1.4.0  | `obsidian-vault.ts`  | Create a downloaded note and its folders                                    |
| `Vault.rename`                                                                         | 0.9.11 | `obsidian-vault.ts`  | Rename a local note to the letter case of the downloaded path               |
| `FileManager.trashFile`                                                                | 1.6.6  | `obsidian-vault.ts`  | Delete a note removed on another device, following the user's trash setting |
| `DataAdapter.exists`, `DataAdapter.mkdir`, `DataAdapter.write`                         | 0.9.7  | `obsidian-vault.ts`  | Save the losing local copy in `.trash`                                      |
| `Vault.getName`                                                                        | 0.9.7  | `ui/sync-dialog.ts`  | Default name for a new remote vault                                         |
| `Vault.configDir`                                                                      | 0.11.1 | `obsidian-vault.ts`  | Skip the config folder, usually `.obsidian`                                 |
| `Vault.recurseChildren`                                                                | 0.9.7  | `main.ts`            | Schedule every file in a renamed or deleted folder                          |
| `TFile.stat`                                                                           | 0.9.7  | `obsidian-vault.ts`  | File size and modified time                                                 |
| `TFile`, `TFolder`, `TAbstractFile`                                                    | 0.9.7  | `main.ts`            | Tell files from folders in vault events                                     |
| `App.loadLocalStorage`, `App.saveLocalStorage`                                         | 1.8.7  | `local-storage.ts`   | Device-local storage for the device ID and the sync index                   |
| `PluginSettingTab`                                                                     | 0.9.7  | `ui/settings-tab.ts` | Settings tab base class                                                     |
| `Setting` with `setName`, `setDesc`, `setHeading`, `addText`, `addButton`              | 0.9.7  | `ui/settings-tab.ts` | Build the settings UI                                                       |
| `TextComponent.setDisabled`                                                            | 1.2.3  | `ui/settings-tab.ts` | Lock config fields while signed in                                          |
| `Notice`                                                                               | 0.9.7  | `main.ts`            | Show messages                                                               |
| `Modal` with `setTitle`, `contentEl`, `onOpen`, `onClose`                              | 0.9.7  | `ui/sync-dialog.ts`  | Setup, review and progress dialog                                           |
| `Plugin.addCommand` with `checkCallback`                                               | 0.9.7  | `main.ts`            | Sign in, Choose remote vault and Sync now commands                          |
| `Plugin.addRibbonIcon`                                                                 | 0.9.7  | `main.ts`            | Sync status, setup and progress                                             |
| `setIcon`, `getIcon`, `setTooltip`                                                     | 1.5.7  | `ui/sync-ribbon.ts`  | Change the ribbon icon and tooltip for each status                          |
| `Setting` with `addButton`, `addText`, `controlEl`; `ButtonComponent`, `TextComponent` | 0.9.7  | `ui/sync-dialog.ts`  | Dialog steps, and buttons and fields that a step updates after a request    |
| `createFragment`                                                                       |        | `ui/settings-tab.ts` | Bold text inside a setting description                                      |
| `activeDocument`                                                                       |        | `main.ts`            | The document of the focused window, for popout window support               |

`App.loadLocalStorage` sets `minAppVersion` to 1.8.7. Every other API is older. `ButtonComponent.setDestructive` and the declarative settings API need 1.13, so the review dialog uses `setCta()` and the settings tab uses `display()`.

## Plugin lifecycle

`onload` does the minimum and defers the rest until the vault is ready.

1. Load settings from `data.json` with `loadData`. An empty vault ID means no remote vault is chosen yet. The engine does not start until one is chosen in `SyncDialog`.
2. Register the settings tab.
3. In `workspace.onLayoutReady`, register vault events and retry events, then connect to Firebase.

Vault events are registered inside `onLayoutReady` because Obsidian fires a `create` event for every file while it loads the vault. Registering earlier would schedule every note at startup.

`onunload` stops the engine, removes the auth listener and deletes the Firebase app. `registerEvent` and `registerDomEvent` remove the listeners.

## Settings

`data.json` holds `apiKey`, `projectId` and `vaultId`. Obsidian keeps `data.json` in the plugin folder.

`FirebaseSyncSettingTab.display()` rebuilds the tab each time it opens.

- The Firebase project fields come first, without a heading, as the plugin guidelines ask for the main section. The account section has an "Account" heading made with `new Setting(containerEl).setName('Account').setHeading()`.
- Text fields for the API key and project ID. Each saves on change. They are disabled while a user is signed in, so the engine never runs with settings that changed under it.
- A **Remote vault** row that names the remote vault this vault syncs with. Its **Change** button, or **Choose** when none is chosen, opens `SyncDialog` at the remote vault step. The button is disabled while signed out.
- While the engine runs, a **Sync** row with the status text from `progress-view.ts`. It subscribes to `SyncActivity` while the tab is visible, and `hide()` unsubscribes. **Show progress** opens the progress step.
- When signed out, a Sign in button that opens `SyncDialog` at the first step that needs input.
- When signed in, the user's email and a Sign out button.

## Sync dialog

`SyncDialog` extends `Modal`. Each step empties `contentEl`, sets the title and draws its rows, then a row with **Back**, **Help** and the main button. **Help** opens the matching section of the guide on the documentation site. A generation counter goes up on every step and on close, so a slow request cannot draw over a later step.

`showSetup()` starts at the first step that needs input.

1. **Firebase project.** API key and project ID fields and a link to the project settings in the Firebase console. **Continue** saves them and redraws the settings tab. The fields are read-only while signed in.
2. **Sign in.** Email and password fields. The step states that the email and password belong to the user added in Firebase Authentication, not a Google account, and links to `https://console.firebase.google.com/project/{projectId}/authentication/users`. **Sign in** and the Enter key in the password field call `plugin.signIn(email, password)`. A second submit while a request runs is ignored. On failure `signIn` shows a notice and the step stays open. When signed in, the step shows the email and a **Sign out** button instead.
3. **Remote vault.** Two options, **Use an existing remote vault** and **Create a new remote vault**, each with its own screen. See [Vault picker](#vault-picker).
4. **Preview.** What the first sync would change. **Start sync** calls `startVault()` and moves to the progress step.
5. **Progress.** See [Progress](#progress).

`showStartup()` is the progress view with a short note that notes can be edited once the sync finishes. It locks the dialog while the status is anything other than `synced`, `offline` or `error`. While locked, `close()` does nothing, so Escape, the close button and a click outside the dialog cannot close it. `canDismiss()` returns `false`, which Obsidian checks before the swipe-down gesture closes a dialog on phones. A CSS class hides the close button, named `.modal-close-button` or `.modal-header-button` depending on the Obsidian version. An unlocked `close()` removes the progress listeners first, so the status cannot lock a dialog that is already closing. At `synced` it shows **Done**. At `offline` or `error` it shows **Sync now** and **Continue**. At `pending` it shows **Sync now** while it stays locked. A review that arrives while the dialog is locked replaces the progress view. **Continue sync** returns to it, and **Not now** unlocks and closes the dialog. `forceClose()` closes it on unload.

After a sign-in, the dialog moves to the startup step if a remote vault is already chosen, and to the remote vault step otherwise. The email and password live only in the dialog's fields and are never saved. Firebase Auth keeps the session in IndexedDB.

`main.ts` keeps one dialog open at a time, and opens no other dialog while one is locked.

| Trigger                                                      | Step                                                                                                                                                                            |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Obsidian launch with a remote vault set up                   | `showStartup()`. If no user signs in, it unlocks and moves to `showSetup()`.                                                                                                    |
| Return to the foreground after at least 60 seconds hidden    | `catchUp()`, then `showStartup()` unless a setup step is open                                                                                                                   |
| Ribbon icon or **Sync now** while no engine runs             | `showSetup()`                                                                                                                                                                   |
| Ribbon icon or **Sync now** while a review is waiting        | `showReview(plan)`                                                                                                                                                              |
| Ribbon icon or **Sync now** otherwise                        | `syncNow()` unless already syncing, then `showProgress()`                                                                                                                       |
| `onReview` from the engine                                   | `showReview(plan)` in the open dialog if it is locked. Otherwise a new dialog, unless the open one is on a setup step. Then the plan waits in `reviewPlan` for the ribbon icon. |
| **Sign in** command and setting                              | `showSetup()`                                                                                                                                                                   |
| **Choose remote vault** command and **Remote vault** setting | `showVault()`                                                                                                                                                                   |
| **Show progress** setting                                    | `showProgress()`                                                                                                                                                                |

The settings tab does not wait for the dialog. The auth listener in `main.ts` calls `settingTab.refresh()` on every sign-in, sign-out and session restore, and `refresh()` redraws the tab only while it is visible.

The `sign-in` command's `checkCallback` returns `false` while a user is signed in, so the command palette shows it only when signed out.

## Device-local storage

The sync index and the device ID must not move between devices. If `.obsidian` is synced by another tool, `data.json` moves with it, so neither value goes there.

`App.saveLocalStorage(key, value)` stores a value in Obsidian's localStorage, scoped to the vault and the device. `DeviceLocalStorage` in `local-storage.ts` owns both keys and their `firebase-sync-` prefix.

- `firebase-sync-device-id` holds a `crypto.randomUUID()` generated on first use.
- `firebase-sync-index:{projectId}:{uid}:{vaultId}` holds the sync index. The key includes the project, user and vault ID, so changing any of them starts a fresh index.
- `firebase-sync-last-synced:{projectId}:{uid}:{vaultId}` holds the newest server `updatedAt` the device has applied, in milliseconds. It starts at 0, so a new device downloads every document once.

## Vault events

`main.ts` turns vault events into `engine.schedule(path)` calls.

| Event                                  | Scheduled paths                                                          |
| -------------------------------------- | ------------------------------------------------------------------------ |
| `create`, `modify`, `delete` on a file | The file's path                                                          |
| `rename` on a file                     | The new path and `oldPath`                                               |
| Any event on a folder                  | Every file inside the folder and every index entry under the folder path |
| `rename` on a folder                   | Also every index entry under `oldPath`                                   |

The engine decides what to do with a path by looking at the vault, so the event type does not matter. A path that exists is uploaded. A path that is gone but has a live index entry is uploaded as deleted.

The plugin's own writes also fire vault events. The engine updates the index before each write, so the scheduled check finds the new hash already in the index and does nothing.

## Sync engine

`src/sync/engine.ts` holds the queue. One path is handled by one `reconcile` call at a time, whether the change came from the vault or from Firestore.

- `timers` holds paths waiting out the 2-second debounce.
- `incoming` holds the newest downloaded `RemoteFile` for each path that has not been applied yet.
- `dirty` holds paths ready to run.
- `running` holds paths in progress. At most 8 run at once, and the same path never runs twice at the same time.
- `pending` holds paths that failed or arrived while the engine was paused.

```mermaid
flowchart LR
  event[Vault event] --> timers[timers, 2 s debounce]
  listener[Firestore listener] --> incoming[incoming]
  incoming --> dirty
  timers --> dirty[dirty]
  dirty -->|up to 8 at a time| running[running]
  running -->|write, match or download| index[(index)]
  running -->|error| pending[pending]
  dirty -->|while paused| pending
  pending -->|"retry()"| dirty
```

`start()` opens a listener on documents with `updatedAt` at or after `lastSyncedAt`. When the first snapshot arrives, from the server or from the cache, the engine also adds every Markdown file and every live index entry to `dirty`. Notes that match the index cost only a read and a hash, with no network call.

The listener skips documents whose version is not newer than the index entry. That covers the plugin's own uploads coming back. It also skips paths that fail `isSafeRemotePath`, such as paths with `..` segments or inside the config folder. Within one snapshot, tombstones are queued before other changes.

For each path, `reconcile` does the following.

1. Take the queued download for the path, if it is newer than the index entry.
2. Read and hash the local file. Skip files over 1,000,000 bytes, with a notice once per session.
3. The local note changed if its hash differs from the index hash. A missing file with a live index entry counts as changed. `schedule()` stores the time it first finds a path missing, and the tombstone uses that time on every retry. A note deleted while Obsidian was closed gets the time of the startup scan.
4. If a download is queued and the local note did not change, apply the download.
5. If a download is queued with the same content as the local note, record its version without writing.
6. If the local note changed, upload it or upload a tombstone. `FirestoreRemote` applies the latest-wins rule inside the transaction. If the remote copy wins, it returns that copy and the engine applies it, keeping the local copy as a backup.
7. Record the result in the index.

Applying a download:

- If the local copy lost, `LocalVault.backup` saves it as `.trash/{name} {YYYY-MM-DD HH-mm-ss}.md` and a notice names the file.
- The index entry is updated before the write. If the write fails, the previous entry is restored, so a failed download never looks like a local delete.
- A tombstone moves the local note to the trash with `FileManager.trashFile`.
- A new note whose path matches a local note when letter case is ignored renames the local note first. If the local note's content differs from the download, it is backed up first.
- Other notes are written with `Vault.process`, or created with `Vault.create` along with any missing folders. `LocalVault.write` takes the content the engine read. If the file no longer has that content, because you typed during the request, it throws `LocalChangedError` and writes nothing. The engine then runs the path again without pausing.
- The notice about a backup appears only after the write succeeds.

`lastSyncedAt` advances to the newest `updatedAt` received, but only when no download is queued or being applied. A failed download goes back into `incoming`, so the saved time never skips it.

The index and `lastSyncedAt` are saved 1 second after the last change and again when the engine stops.

### Review before large changes

`listen()` holds the queue until the first snapshot has been checked. `pump()` does nothing while `holding` is set, so no upload or download runs during the check.

On the first snapshot, the engine adds every local note to `dirty` and calls `review()` with every path in `dirty`, `pending` and `incoming`. Later snapshots that queue a download start a batch. The engine holds until no snapshot has arrived for `BATCH_WAIT_MS` (2 seconds), or `BATCH_MAX_MS` (10 seconds) after the batch started. It then calls `review()` with the queued paths if they are more than half of the notes, and otherwise releases the hold. A bulk change on another device arrives as many small snapshots, because that device uploads each note in its own transaction, so the batch lets the check see all of them.

`review()` reads and hashes those notes with `snapshotLocal`, then counts what the sync would do with `planSync`. `planSync` reuses `decideUpload` and `decideDelete`, so its counts follow the same latest-wins rule as the sync. If `needsReview` reports that replacements and deletions on either side are more than half of the notes, the engine sets the `paused` status and calls `onReview(plan)` with the note paths for each kind of change. `main.ts` keeps the plan in `reviewPlan` and opens the review step of `SyncDialog`. **Continue sync** calls `approveReview()`, which clears `reviewPlan` and calls `approve()` to release the hold, then shows the progress step. **Not now** closes the dialog and leaves the hold in place. The ribbon icon opens the review again. **Sync now** in the progress step clears `reviewPlan` and runs the check again, and the engine calls `onReview` again if it still fails.

The check is skipped for vaults with fewer than 10 notes, measured as the larger of the local note count and the live index entries. It is also skipped for the first snapshot after **Start sync**, because the user has just seen the same plan. The engine gets `reviewed: true` and `initialFiles` from `startVault()` for that.

`SyncEngine.syncNow()` clears the error state, reopens the listener from `lastSyncedAt`, scans every local note again and retries pending paths. `SyncEngine.catchUp()` does the same without the scan of every local note, because vault events already track local edits while the engine runs. `main.ts` resets `SyncActivity` and calls it from the ribbon icon, the **Sync now** command and the progress step.

Firestore reconnects a listener by itself after a lost connection. A listener that stops with an error, such as an expired session, stays stopped, so `retry()` reopens it on the next trigger.

### Status

The engine reports a `SyncStatus` through `onStatus` whenever it changes. `ui/sync-ribbon.ts` maps it to an icon, a tooltip and a CSS class from `styles.css`.

| Status    | When                                                                                                                                           | Icon                   |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| `offline` | The window is offline, the listener is serving from the cache, or the last error was a lost connection                                         | `cloud-off`            |
| `error`   | The last request failed for another reason, or the listener stopped with an error. It clears after the next successful note or server snapshot | `cloud-alert`, red     |
| `paused`  | A large change is waiting for review                                                                                                           | `circle-pause`         |
| `syncing` | Before the first snapshot, or while paths are running or ready to run                                                                          | `refresh-cw`, spinning |
| `pending` | Changes are waiting for the debounce or for a retry                                                                                            | `cloud-upload`         |
| `synced`  | Nothing is waiting                                                                                                                             | `cloud-check`, green   |

`main.ts` shows `signed-out` or `choose-vault` with a plain `cloud` icon while no engine runs. `SyncRibbon` falls back to an older icon name when `getIcon` does not know a newer one.

### Progress

The engine reports each finished path through `onFile(path, outcome)`. The outcome is `unchanged`, `downloaded`, `trashed`, `uploaded`, `deleted`, `skipped` or `failed`. `downloaded` and `trashed` carry the backup path when the local copy was saved in `.trash`. `remaining()` counts the paths in `dirty`, `running` and `pending`.

`SyncActivity` in `src/sync/activity.ts` collects them for one sync. `main.ts` resets it when the engine starts and on **Sync now**, and passes it every outcome, status and error message, with `remaining()` and `synced()`. It counts each note once per kind and keeps the latest 200 changes as a log. `unchanged` outcomes count toward progress but are not logged. A reset keeps the status and the synced count, because the engine reports a status only when it changes. `clear()`, called when the engine stops, empties those too.

`renderProgress` in `ui/progress-view.ts` draws:

- A status line from `statusText`, which the settings tab also uses.
- A `<progress>` bar of finished paths over finished plus remaining paths. It is full when the status is `synced`.
- Counts of synced, downloaded, uploaded, deleted and skipped notes, and the remaining paths. Synced is `SyncEngine.synced()`, the number of live index entries, so it shows the whole vault even after a catch-up that checks no notes.
- The log, kept scrolled to the end unless the user scrolled up.

It redraws at most once per animation frame through `SyncActivity.subscribe`, and returns a function that unsubscribes. The dialog calls it when it moves to another step or closes. The progress step's buttons are **Review** while a review is waiting, **Sync now**, which is disabled while syncing, and **Done**.

### Failures and retries

When any request fails, the engine pauses. The failed path and every path still in `dirty` move to `pending`, and `onError` runs once for that pause. `main.ts` shows a notice unless `isConnectionError` in `firebase.ts` matches the error. It matches the codes `unavailable` and `auth/network-request-failed`, which mean the connection is down.

`retry()` unpauses the engine and moves `pending` back to `dirty`. A server snapshot that clears a lost-connection failure calls it, because no other event may follow when Firestore reconnects by itself. These events call it too.

- The window `online` event, through `setNetworkOnline(true)`. The `offline` event calls `setNetworkOnline(false)`.
- The window `focus` event.
- `visibilitychange` when the document becomes visible. If it was hidden for at least 60 seconds, `main.ts` calls `catchUp()` and opens the startup dialog instead, because Firestore may have missed changes while the app was suspended. It leaves an open setup step in place.
- The end of every debounce, which covers the next local change.

The engine does not poll. Each Firestore call has a 60-second timeout, so a call that never settles cannot hold one of the 8 running slots forever.

### Timers

The engine uses `window.setTimeout` and `window.clearTimeout` instead of the global functions. The `obsidianmd/prefer-window-timers` lint rule requires it, so timers keep working in Obsidian's popout windows. The unit tests set `globalThis.window = globalThis` so the same code runs in Node.js.

## Version check

`src/sync/decide.ts` decides what an upload or delete does, given the Firestore document, the version in the index, this device's ID and the local modified time. For a delete, the modified time is the time of the delete. Firestore runs the decision inside a transaction.

Upload:

| Firestore document                                                | Result                                       |
| ----------------------------------------------------------------- | -------------------------------------------- |
| Exists, not deleted, same content hash                            | `match`. Record its version without writing. |
| Missing, or its version equals the index version                  | `write` the next version.                    |
| Version differs, written by this device                           | `write` the next version.                    |
| Version differs, written by another device, older `mtime`         | `write` the next version.                    |
| Version differs, written by another device, same or newer `mtime` | `remote`. Apply the Firestore copy locally.  |

Delete:

| Firestore document                                                | Result                                      |
| ----------------------------------------------------------------- | ------------------------------------------- |
| Missing or already deleted                                        | `match`. Record its version, or 0.          |
| Version equals the index version                                  | `write` a tombstone at the next version.    |
| Version differs, written by this device                           | `write` a tombstone at the next version.    |
| Version differs, written by another device, older `mtime`         | `write` a tombstone at the next version.    |
| Version differs, written by another device, same or newer `mtime` | `remote`. Apply the Firestore copy locally. |

The same-device rule covers a write that reached Firestore when the index was not updated. That happens when the reply is lost, the engine stops mid-upload, or the app closes before the index is saved. Overwriting a version this device wrote cannot lose a change from another device.

A tie goes to the Firestore copy. Documents and tombstones written by 0.1.0 have no tombstone `mtime` and count as 0.

## Firebase

### Client setup

`src/firebase.ts` creates a named app, `firebase-sync`, from `apiKey` and `projectId`. Email and password sign-in and Firestore need only those two values.

```ts
this.app = initializeApp(config, 'firebase-sync');
this.auth = initializeAuth(this.app, { persistence: indexedDBLocalPersistence });
this.db = getFirestore(this.app);
```

- `initializeAuth` with `indexedDBLocalPersistence` keeps the session in IndexedDB, so it survives an app restart. The plugin never stores the password.
- Changing the API key or project ID deletes the app with `deleteApp` and creates a new one at the next sign-in.

> [!IMPORTANT]
> Import Auth from `firebase/auth/web-extension`, not `firebase/auth`. The default build bundles loaders for reCAPTCHA and `apis.google.com` scripts, used by phone and popup sign-in. Obsidian's developer policies do not allow loading remote code, and the `web-extension` build leaves those loaders out.

### Auth state

`onAuthStateChanged` restarts the engine whenever a user signs in or out, including when Obsidian restores the session at launch.

Before each transaction, `FirestoreRemote` calls `user.getIdToken()`. If the token expired while the device was offline, this call fails right away with `auth/network-request-failed`, and the engine pauses until a retry trigger.

### Uploads

`src/firestore-remote.ts` implements the engine's `Remote` interface with `runTransaction`.

```ts
return runTransaction(this.db, async (transaction) => {
	const data = (await transaction.get(ref)).data();
	const decision = decideUpload(
		toRemoteState(data),
		request.expectedVersion,
		request.hash,
		this.deviceId,
		request.mtime,
	);
	if (decision.kind === 'write') {
		transaction.set(ref, {
			path,
			content,
			hash,
			size,
			mtime,
			version,
			deleted: false,
			deletedAt: null,
			updatedBy,
			updatedAt: serverTimestamp(),
		});
	}
	return toResult(decision, data);
});
```

Firestore reruns the function if the document changes during the transaction, so the decision always uses the latest document. When the decision is `remote`, `upload` and `remove` return the document they read as a `RemoteFile`, so the engine can apply it without another read.

Each upload costs one read and one write. A tombstone replaces the document with `content: ''`, `hash: null`, `deleted: true`, `deletedAt` and `mtime` set to the time of the delete.

### Downloads

`FirestoreRemote.listen(since, listener)` runs this query with `onSnapshot` and `includeMetadataChanges: true`:

```ts
query(files, where('updatedAt', '>=', Timestamp.fromMillis(since)), orderBy('updatedAt'));
```

- `>=` instead of `>` means a document written in the same millisecond as `since` is not missed. The engine skips the repeat because its version is not newer than the index.
- Firestore's automatic index on `updatedAt` covers the query, so no composite index is needed.
- Each snapshot passes the added and modified documents to `onFiles`, along with `snapshot.metadata.fromCache`. Documents with pending local writes and documents without a server `updatedAt` are skipped.
- `fromCache` is `true` while Firestore cannot reach the server. The engine reports `offline` from it, so no polling is needed.
- Firestore reads each document in the first snapshot, then one document per later change.

### Vault picker

The remote vault step of `SyncDialog` has two options, **Use an existing remote vault** and **Create a new remote vault**. Each opens its own screen, then both lead to the same preview. The dialog loads the vault list once per signed-in user and reuses it on both screens.

1. **List.** `FirestoreVaults.list()` reads `users/{uid}/vaults` and runs `getCountFromServer` on `files` where `deleted == false` for each vault. Firestore lists only documents that exist, and notes are stored in a subcollection, so `restartEngine()` writes `users/{uid}/vaults/{vaultId}` with `name` and `openedAt` each time it starts the engine. The UI calls these remote vaults, as Obsidian Sync does. The name field on the create screen defaults to `Vault.getName()` unless a remote vault with that ID is listed, and **Create** refuses an ID that is already listed.
2. **Preview.** `previewVault()` reads every document with `FirestoreRemote.listAll()`, takes a local snapshot and the stored index for that vault, and runs `planSync` with `remoteIsComplete: true`. `planSync` returns the note paths for each kind of change, and `countPlan` turns them into counts. `renderPlan` in `ui/sync-plan-view.ts` writes each count as a sentence grouped under **On this device** and **In Firestore**, hides zero counts and says **Nothing changes** when everything matches. Each sentence is a `<details>` element. Opening it lists the sorted note paths, up to 500, and the list is built on the first open. Both the preview and **Start sync** drop index entries for notes that are not in the remote vault, using `keepEntriesInRemote`. A note whose remote copy was deleted from the Firebase console then uploads again instead of looking synced. **Start sync** saves the vault ID and starts the engine with those documents as `initialFiles`. The engine applies them first and opens its listener from their newest `updatedAt`, so the first sync reads each document only once.

The dialog moves to this step after a sign-in when no vault is chosen. The **Remote vault** setting, the **Choose remote vault** command and the ribbon icon open it too. Devices that already have a vault ID in `data.json` keep syncing without it.

### Document paths

```
users/{uid}/vaults/{vaultId}/files/{fileId}
```

`fileId` is the SHA-256 hex of the note's path in NFC form. Firestore document IDs cannot contain `/`, and NFC gives one ID for both Unicode forms of a name such as `Café.md`. The document's `path` field keeps the path as Obsidian reports it.

### Security rules and indexes

`firebase/firestore.rules` lets a signed-in user read and write only under `users/{their uid}`. Every other path is denied by default.

`firebase/firestore.indexes.json` exempts the `content` field of the `files` collection group from indexing. The plugin never queries content.

The README setup steps paste the same rules and create the same exemption in the Firebase console. Keep them in sync with these files.

## Tests

### Unit tests

`tests/` covers `src/sync` with an in-memory `FakeVault` and `FakeRemote`. `FakeRemote` uses the same `decideUpload` and `decideDelete` functions as `FirestoreRemote`.

- `decide.test.ts` covers each row of the version check tables, including ties.
- `plan.test.ts` covers the counts for a first connection and for a vault that already syncs, the note paths for each kind of change, latest-wins cases, skipped notes and the review threshold.
- `activity.test.ts` covers counting each note once per kind, the log limit and clearing the last error.
- `paths.test.ts` covers skip rules, remote path checks, NFC file IDs and vault ID validation.
- `engine.test.ts` covers uploads, downloads, latest-wins cases with backups, delete against edit, first sync, the plugin's own changes coming back, letter case renames, unsafe remote paths, `lastSyncedAt`, every status, the review hold for downloads, local deletes and batches spread over several snapshots, the longest batch wait, text typed during a download, the vault picker's initial files, the outcome reported for each note and `remaining()`, catching up without a local scan, retrying after Firestore reconnects, pausing and retrying, and the timeout. `FakeRemote.emit` stands in for a listener snapshot, and `FakeRemote.otherDevice` writes as a second device. Debounce, batch and timeout tests use `vi.useFakeTimers()`. Tests wait for results with `vi.waitFor`.

### Emulator tests

`npm run test:firebase` runs `firebase-tools` 15 through `npx`, so it is not a dev dependency. It starts the Firestore emulator with `firebase emulators:exec` under the demo project `demo-firebase-sync`, then runs Vitest on `firebase/`.

- `rules.test.ts` uses `@firebase/rules-unit-testing` to check that a user can reach their own documents, and that other users, signed-out clients and paths outside `users/` are denied.
- `remote.test.ts` runs the real `FirestoreRemote` against the emulator. It connects with `connectFirestoreEmulator(db, host, port, { mockUserToken: { user_id: 'alice' } })`, so requests pass the security rules as user `alice`. It checks document fields, version increments, latest-wins results in both directions, tombstones with their delete time, that the listener returns only documents changed since the given time, that `listAll` includes tombstones, and that `FirestoreVaults.list` returns only vaults with a vault document, with their count of live notes.

- `sync.test.ts` runs two `SyncEngine`s with different device IDs on one vault ID, each with its own `FakeVault` and a real `FirestoreRemote`. It checks that new notes, edits and deletes reach the other device, and that the later of two concurrent edits wins on both devices with the earlier one backed up. It uses real timers and listeners, so it takes a few seconds.

The test files run one at a time, because `rules.test.ts` clears the emulator between tests.

CI runs these tests in the `emulator` job of `.github/workflows/ci.yml` with Temurin 25. Keep its `java-version` in step with the major version in `.sdkmanrc`.

## Releasing

1. Run `npm version patch`, `npm version minor` or `npm version major`. It updates `package.json`, `manifest.json` and `versions.json`, commits them and creates a tag with the bare version, such as `1.0.1`. `.npmrc` sets `tag-version-prefix=""` because Obsidian looks up the release by the exact version.
2. To raise the minimum Obsidian version, change `minAppVersion` in `manifest.json` before step 1, so `versions.json` records it.
3. Run `git push --follow-tags`.
4. `.github/workflows/release.yml` runs on the tag. It fails if the tag does not match `manifest.json`, then builds, runs the unit tests, attests `main.js`, `manifest.json` and `styles.css` with build provenance, and creates a draft release with all three files attached.
5. Review the draft release on GitHub, add release notes and publish it. Obsidian only offers published releases.

> [!IMPORTANT]
> The community directory reads `manifest.json` from the default branch. Push the version commit to `main` before or with the tag.

## Documentation site

The documentation site is built with VitePress from `docs/` and published to GitHub Pages at https://memsranga.github.io/obsidian-firebase-sync/.

- `docs/index.md` is the home page, with a hero section and feature cards set in its frontmatter.
- `docs/guide.md` includes `README.md`, so the README is the only copy of the user guide.
- `docs/.vitepress/config.ts` sets the nav, sidebar, local search, edit links and the Mermaid plugin.

```
npm run docs:dev      # serve the site with hot reload at http://localhost:5173/obsidian-firebase-sync/
npm run docs:build    # build into docs/.vitepress/dist, failing on dead links
npm run docs:preview  # serve the built site
```

`.github/workflows/docs.yml` builds the site and deploys it to GitHub Pages on every push to `main` that changes `docs/`, `README.md` or the dependencies. It can also be run by hand from the Actions tab.

> [!IMPORTANT]
> Under Settings, Pages, set the source to GitHub Actions once before the first deploy.

When writing docs:

- Use GitHub-style alerts such as `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]` and `> [!CAUTION]`, and Mermaid code blocks. Both render on GitHub and on the site.
- Use absolute URLs for links in `README.md`. The same file renders at the repository root on GitHub and at `/guide` on the site, so relative links break in one of the two places.
- `npm run docs:build` fails on a dead link, so run it before pushing.

## Lint, format and type-check notes

- Prettier formats every file that `.gitignore` and `.prettierignore` do not exclude. It reads `.editorconfig` for tabs and a width of 4, and `.prettierrc.json` sets single quotes and 120-character lines. CI runs `npm run format:check`.

- `eslint-plugin-obsidianmd` enforces Obsidian's review rules. Two rules applied here. `prefer-window-timers` asks for `window.setTimeout`, and `prefer-active-doc` asks for `activeDocument`.
- `npm run lint` runs with `--max-warnings 0`, so a warning fails lint and CI. Warnings from `eslint-plugin-obsidianmd` include `no-nodejs-modules`, which catches Node.js imports that break the plugin on mobile.
- `settings-tab/prefer-setting-definitions` is turned off in `eslint.config.mts`. It asks for `getSettingDefinitions()`, which needs Obsidian 1.13, and the plugin supports 1.8.7. Turn it back on when `minAppVersion` reaches 1.13.
- TypeScript 6 no longer includes `@types/node` by default. `tsconfig.json` leaves it out, so plugin code cannot use Node.js APIs by accident. Files that need Node.js types, such as `eslint.config.mts` and the emulator tests, start with `/// <reference types="node" />`.
- `tsconfig.json` uses `"moduleResolution": "bundler"`, which TypeScript 6 needs and which resolves Firebase's subpath exports such as `firebase/auth/web-extension`.

## Mobile constraints

> [!WARNING]
> Plugin code cannot use Node.js or Electron APIs such as `fs`, `path`, `crypto` from Node.js or `Buffer`. They do not exist on iOS and Android.

- Files go through the Vault API, hashing through `crypto.subtle`, and network calls through the Firebase SDK.
- iOS suspends Obsidian in the background, so uploads run only while it is open. The startup scan uploads changes made while it was closed.
- Firestore uses its default in-memory cache. The plugin keeps its own index.
