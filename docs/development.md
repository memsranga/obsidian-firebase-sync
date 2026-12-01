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
  local-storage.ts       device ID and sync index in device-local storage
  firebase.ts            Firebase app, Auth and Firestore setup, connection error check
  ui/
    settings-tab.ts      settings tab with config fields and account status
    sign-in-modal.ts     sign-in dialog with email and password
  firestore-remote.ts    transactional uploads and tombstones
  sync/
    engine.ts            queue, debounce, pending list and local index
    decide.ts            version check decisions
    paths.ts             skip rules, file IDs and ID validation
    hash.ts              SHA-256 through SubtleCrypto
tests/                   unit tests for src/sync
firebase/
  firebase.json          emulator config
  firestore.rules        security rules
  firestore.indexes.json index exemption for the content field
  rules.test.ts          security rule tests
  remote.test.ts         FirestoreRemote tests
docs/
  .vitepress/config.ts   documentation site config
  index.md               site home page
  guide.md               includes README.md
  development.md         this guide
manifest.json            plugin id, name, version and minAppVersion
versions.json            plugin version to minimum Obsidian version
esbuild.config.mjs       bundles src/main.ts into main.js
eslint.config.mts        lint config
```

`src/sync` imports neither `obsidian` nor `firebase`. That keeps the sync logic runnable in Node.js, where Vitest tests it with fakes. `main.ts` connects it to Obsidian, and `firestore-remote.ts` connects it to Firestore.

## Running the plugin in Obsidian

1. Create a test vault in Obsidian.
2. Create the folder `<vault>/.obsidian/plugins/firebase-sync/`.
3. Run `npm run dev`, then copy or symlink `main.js` and `manifest.json` into that folder.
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
- A release is a GitHub release whose tag equals the `version` in `manifest.json`, with `main.js` and `manifest.json` attached. See [Releasing](#releasing).

## Obsidian APIs used

| API                                                                       | Since  | Where                       | Purpose                                                                         |
| ------------------------------------------------------------------------- | ------ | --------------------------- | ------------------------------------------------------------------------------- |
| `Plugin.onload`, `Plugin.onunload`                                        | 0.9.7  | `main.ts`                   | Start and stop the plugin                                                       |
| `Plugin.loadData`, `Plugin.saveData`                                      | 0.9.7  | `main.ts`                   | Read and write settings in `data.json`                                          |
| `Plugin.addSettingTab`                                                    | 0.9.7  | `main.ts`                   | Register the settings tab                                                       |
| `Plugin.registerEvent`                                                    | 0.9.7  | `main.ts`                   | Subscribe to vault events and unsubscribe on unload                             |
| `Plugin.registerDomEvent`                                                 | 0.14.8 | `main.ts`                   | Subscribe to `online`, `focus` and `visibilitychange` and unsubscribe on unload |
| `Workspace.onLayoutReady`                                                 | 0.11.0 | `main.ts`                   | Wait until Obsidian finishes loading the vault                                  |
| `Vault.on('create' \| 'modify' \| 'delete' \| 'rename')`                  | 0.9.7  | `main.ts`                   | Detect note changes                                                             |
| `Vault.getMarkdownFiles`                                                  | 0.9.7  | `main.ts`                   | List notes for the startup scan                                                 |
| `Vault.getFileByPath`                                                     | 1.5.7  | `main.ts`                   | Look up a file by path                                                          |
| `Vault.read`                                                              | 0.9.7  | `main.ts`                   | Read note content                                                               |
| `Vault.getName`                                                           | 0.9.7  | `main.ts`                   | Default vault ID                                                                |
| `Vault.configDir`                                                         | 0.11.1 | `main.ts`, `sync/engine.ts` | Skip the config folder, usually `.obsidian`                                     |
| `Vault.recurseChildren`                                                   | 0.9.7  | `main.ts`                   | Schedule every file in a renamed or deleted folder                              |
| `TFile.stat`                                                              | 0.9.7  | `main.ts`                   | File size and modified time                                                     |
| `TFile`, `TFolder`, `TAbstractFile`                                       | 0.9.7  | `main.ts`                   | Tell files from folders in vault events                                         |
| `App.loadLocalStorage`, `App.saveLocalStorage`                            | 1.8.7  | `local-storage.ts`          | Device-local storage for the device ID and the sync index                       |
| `PluginSettingTab`                                                        | 0.9.7  | `ui/settings-tab.ts`        | Settings tab base class                                                         |
| `Setting` with `setName`, `setDesc`, `setHeading`, `addText`, `addButton` | 0.9.7  | `ui/settings-tab.ts`        | Build the settings UI                                                           |
| `TextComponent.setDisabled`                                               | 1.2.3  | `ui/settings-tab.ts`        | Lock config fields while signed in                                              |
| `Notice`                                                                  | 0.9.7  | `main.ts`                   | Show messages                                                                   |
| `Modal` with `setTitle`, `contentEl`, `onOpen`, `onClose`                 | 0.9.7  | `ui/sign-in-modal.ts`       | Sign-in dialog                                                                  |
| `Plugin.addCommand` with `checkCallback`                                  | 0.9.7  | `main.ts`                   | Sign in command, shown only when signed out                                     |
| `activeDocument`                                                          |        | `main.ts`                   | The document of the focused window, for popout window support                   |

`App.loadLocalStorage` sets `minAppVersion` to 1.8.7. Every other API is older.

## Plugin lifecycle

`onload` does the minimum and defers the rest until the vault is ready.

1. Load settings from `data.json` with `loadData`. If the vault ID is empty, set it to `vault.getName()` and save it. Saving it keeps the ID stable if the vault folder is renamed later.
2. Register the settings tab.
3. In `workspace.onLayoutReady`, register vault events and retry events, then connect to Firebase.

Vault events are registered inside `onLayoutReady` because Obsidian fires a `create` event for every file while it loads the vault. Registering earlier would schedule every note at startup.

`onunload` stops the engine, removes the auth listener and deletes the Firebase app. `registerEvent` and `registerDomEvent` remove the listeners.

## Settings

`data.json` holds `apiKey`, `projectId` and `vaultId`. Obsidian keeps `data.json` in the plugin folder.

`FirebaseSyncSettingTab.display()` rebuilds the tab each time it opens.

- The Firebase project fields come first, without a heading, as the plugin guidelines ask for the main section. The account section has an "Account" heading made with `new Setting(containerEl).setName('Account').setHeading()`.
- Text fields for the API key, project ID and vault ID. Each saves on change. They are disabled while a user is signed in, so the engine never runs with settings that changed under it.
- When signed out, a Sign in button that opens `SignInModal`.
- When signed in, the user's email and a Sign out button.

## Sign-in dialog

`SignInModal` extends `Modal` and builds an email field and a password field with `Setting`. The password field sets `text.inputEl.type = 'password'`.

Above the fields, the dialog states that the email and password belong to the user added in Firebase Authentication, not a Google account. It links to `https://console.firebase.google.com/project/{projectId}/authentication/users`, built from the project ID in settings, or to the console home page when the project ID is empty.

- The Sign in button and the Enter key in the password field call `plugin.signIn(email, password)`. The button is disabled while the request runs.
- A second submit while a request is running is ignored, so pressing Enter repeatedly sends one request.
- On success the dialog closes. On failure `signIn` shows a notice and the dialog stays open.
- The settings tab does not wait for the dialog. The auth listener in `main.ts` calls `settingTab.refresh()` on every sign-in, sign-out and session restore, and `refresh()` redraws the tab only while it is visible.
- The email and password live only in the dialog's fields and are never saved. Firebase Auth keeps the session in IndexedDB.

The `sign-in` command opens the same dialog. Its `checkCallback` returns `false` while a user is signed in, so the command palette shows it only when signed out.

## Device-local storage

The sync index and the device ID must not move between devices. If `.obsidian` is synced by another tool, `data.json` moves with it, so neither value goes there.

`App.saveLocalStorage(key, value)` stores a value in Obsidian's localStorage, scoped to the vault and the device. `DeviceLocalStorage` in `local-storage.ts` owns both keys and their `firebase-sync-` prefix.

- `firebase-sync-device-id` holds a `crypto.randomUUID()` generated on first use.
- `firebase-sync-index:{projectId}:{uid}:{vaultId}` holds the sync index. The key includes the project, user and vault ID, so changing any of them starts a fresh index.

## Vault events

`main.ts` turns vault events into `engine.schedule(path)` calls.

| Event                                  | Scheduled paths                                                          |
| -------------------------------------- | ------------------------------------------------------------------------ |
| `create`, `modify`, `delete` on a file | The file's path                                                          |
| `rename` on a file                     | The new path and `oldPath`                                               |
| Any event on a folder                  | Every file inside the folder and every index entry under the folder path |
| `rename` on a folder                   | Also every index entry under `oldPath`                                   |

The engine decides what to do with a path by looking at the vault, so the event type does not matter. A path that exists is uploaded. A path that is gone but has a live index entry is uploaded as deleted.

## Sync engine

`src/sync/engine.ts` holds the queue. It has four sets of paths.

- `timers` holds paths waiting out the 2-second debounce.
- `dirty` holds paths ready to run.
- `running` holds paths with an upload in progress. At most 8 run at once, and the same path never runs twice at the same time.
- `pending` holds paths that failed or arrived while the engine was paused.

```mermaid
flowchart LR
  event[Vault event] --> timers[timers, 2 s debounce]
  start["start()"] --> dirty
  timers --> dirty[dirty]
  dirty -->|up to 8 at a time| running[running]
  running -->|write or match| index[(index)]
  running -->|conflict| notice[Notice]
  running -->|error| pending[pending]
  dirty -->|while paused| pending
  pending -->|"retry()"| dirty
```

`start()` adds every Markdown file and every live index entry to `dirty`. Notes that match the index cost only a read and a hash, with no network call.

For each path, `reconcile` does the following.

1. If the path is not a syncable `.md` file, or the file is gone, upload a delete when the index has a live entry for it.
2. If the file is larger than 1,000,000 bytes, show a notice once per session and stop.
3. Read the file and hash it. If the hash equals the index hash, stop.
4. Upload it with the index version as the expected version.
5. On `write` or `match`, update the index entry. On `conflict`, show a notice and leave the index alone.

The index is saved 1 second after the last change and again when the engine stops.

### Failures and retries

When any upload fails, the engine pauses. The failed path and every path still in `dirty` move to `pending`, and `onError` runs once for that pause. `main.ts` shows a notice unless `isConnectionError` in `firebase.ts` matches the error. It matches the codes `unavailable` and `auth/network-request-failed`, which mean the connection is down.

`retry()` unpauses the engine and moves `pending` back to `dirty`. These events call it.

- The window `online` event.
- The window `focus` event.
- `visibilitychange` when the document becomes visible.
- The end of every debounce, which covers the next local change.

The engine does not poll. Each Firestore call has a 60-second timeout, so a call that never settles cannot hold one of the 8 running slots forever.

### Timers

The engine uses `window.setTimeout` and `window.clearTimeout` instead of the global functions. The `obsidianmd/prefer-window-timers` lint rule requires it, so timers keep working in Obsidian's popout windows. The unit tests set `globalThis.window = globalThis` so the same code runs in Node.js.

## Version check

`src/sync/decide.ts` decides what an upload or delete does, given the Firestore document, the version in the index and this device's ID. Firestore runs the decision inside a transaction.

Upload:

| Firestore document                                  | Result                                       |
| --------------------------------------------------- | -------------------------------------------- |
| Exists, not deleted, same content hash              | `match`. Record its version without writing. |
| Version equals the index version, or 0 when missing | `write` the next version.                    |
| Version differs, written by this device             | `write` the next version.                    |
| Version differs, written by another device          | `conflict`. Leave it unchanged.              |

Delete:

| Firestore document                         | Result                                   |
| ------------------------------------------ | ---------------------------------------- |
| Missing or already deleted                 | `match`. Record its version, or 0.       |
| Version equals the index version           | `write` a tombstone at the next version. |
| Version differs, written by this device    | `write` a tombstone at the next version. |
| Version differs, written by another device | `conflict`. Leave it unchanged.          |

The same-device rule covers a write that reached Firestore when the index was not updated. That happens when the reply is lost, the engine stops mid-upload, or the app closes before the index is saved. Overwriting a version this device wrote cannot lose a change from another device.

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
	const snapshot = await transaction.get(ref);
	const decision = decideUpload(toRemoteState(snapshot.data()), request.expectedVersion, request.hash, this.deviceId);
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
	return decision;
});
```

Firestore reruns the function if the document changes during the transaction, so the decision always uses the latest document.

Each upload costs one read and one write. A tombstone replaces the document with `content: ''`, `hash: null`, `deleted: true` and `deletedAt`.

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

- `decide.test.ts` covers each row of the version check tables.
- `paths.test.ts` covers skip rules, NFC file IDs and vault ID validation.
- `engine.test.ts` covers startup uploads, unchanged notes, deletes, renames, debounce, conflicts, large files, pausing and retrying, and the timeout. Debounce and timeout tests use `vi.useFakeTimers()`. Tests wait for results with `vi.waitFor`.

### Emulator tests

`npm run test:firebase` runs `firebase-tools` 15 through `npx`, so it is not a dev dependency. It starts the Firestore emulator with `firebase emulators:exec` under the demo project `demo-firebase-sync`, then runs Vitest on `firebase/`.

- `rules.test.ts` uses `@firebase/rules-unit-testing` to check that a user can reach their own documents, and that other users, signed-out clients and paths outside `users/` are denied.
- `remote.test.ts` runs the real `FirestoreRemote` against the emulator. It connects with `connectFirestoreEmulator(db, host, port, { mockUserToken: { user_id: 'alice' } })`, so requests pass the security rules as user `alice`. It checks document fields, version increments, conflicts between devices, same-device overwrites and tombstones.

The test files run one at a time, because `rules.test.ts` clears the emulator between tests.

CI runs these tests in the `emulator` job of `.github/workflows/ci.yml` with Temurin 25. Keep its `java-version` in step with the major version in `.sdkmanrc`.

## Releasing

1. Run `npm version patch`, `npm version minor` or `npm version major`. It updates `package.json`, `manifest.json` and `versions.json`, commits them and creates a tag with the bare version, such as `1.0.1`. `.npmrc` sets `tag-version-prefix=""` because Obsidian looks up the release by the exact version.
2. To raise the minimum Obsidian version, change `minAppVersion` in `manifest.json` before step 1, so `versions.json` records it.
3. Run `git push --follow-tags`.
4. `.github/workflows/release.yml` runs on the tag. It fails if the tag does not match `manifest.json`, then builds, runs the unit tests, attests `main.js` and `manifest.json` with build provenance, and creates a draft release with both files attached.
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
