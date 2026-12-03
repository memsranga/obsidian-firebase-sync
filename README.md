# Firebase Sync

Sync the Markdown notes in an Obsidian vault across devices through Cloud Firestore in your own Firebase project.

## Status

In development.

## Features

- Stores each note as one Cloud Firestore document in a Firebase project you own.
- Signs in with an email and password through Firebase Authentication.
- Syncs new, edited, renamed and deleted notes between devices that use the same vault ID, while Obsidian is open.
- On launch, uploads the changes made while Obsidian was closed and downloads the changes made on other devices.
- Works offline. Pending changes sync once the device is online and Obsidian is in the foreground.
- Shows the sync status as an icon in the ribbon. Select the icon to sync now and see what changed.
- Walks through setup in one dialog: Firebase project, sign-in, remote vault, a preview of the first sync and its progress.
- Lists your remote vaults after sign-in, and shows which notes the first sync would download, upload, replace and delete before it starts.
- Pauses and asks before any sync that would replace or delete more than half of the notes.

## Limitations

- When two devices change the same note before syncing, the copy with the later modified time wins. The plugin does not merge the two copies. If the other device's copy wins, the plugin saves the local copy in the vault's `.trash` folder.
- The comparison uses each device's clock. Keep the date and time on each device set automatically.
- A note deleted while Obsidian was closed counts as deleted at the next launch.
- The plugin syncs `.md` files only. It does not sync attachments such as images and PDFs.
- It skips notes larger than 1 MB.
- It does not sync the `.obsidian/` folder, which holds settings, plugins and themes, or the `.trash/` folder.
- On iPhone and iPad, sync runs only while Obsidian is open.
- Do not sync the same vault with another tool, such as iCloud Drive, Obsidian Sync or Syncthing, at the same time.
- Firebase keeps only the latest version of each note. Obsidian's File Recovery core plugin keeps local snapshots.

## Requirements

- A Google account, to create a Firebase project.
- A Firebase project on the Spark or Blaze plan.
- A user in that project's Firebase Authentication, which you add in the Firebase console. This user is separate from your Google account.

## Setup

### Create the Firebase project

1. In the [Firebase console](https://console.firebase.google.com/), create a project. Google Analytics is not needed.
2. In the console menu, open Authentication, click Get started and enable the Email/Password sign-in provider.
3. In Authentication, open Users and add a user with an email and a password. The plugin signs in as this user. It is separate from the Google account you use to open the Firebase console.
4. In Authentication, open Settings, then User actions, and clear "Enable create (sign-up)". If sign-up stays enabled, anyone with your web config can create an account in your project and use its quota.
5. In the console menu, open Firestore and create a database. Choose Standard edition, keep the database ID `(default)`, pick a location and start in production mode.
6. In Firestore, open Rules, replace the existing rules with the rules below and click Publish.

    ```
    rules_version = '2';
    service cloud.firestore {
      match /databases/{database}/documents {
        match /users/{uid}/{document=**} {
          allow read, write: if request.auth != null && request.auth.uid == uid;
        }
      }
    }
    ```

7. In Firestore, open Indexes, select Automatic at the top right, and add an exemption for collection ID `files` and field path `content` with every index disabled. The plugin never queries note content, so the exemption saves index storage.
8. Open Project settings, add a Web app and copy the `apiKey` and `projectId` values from its `firebaseConfig`. Firebase Hosting is not needed.

### Configure the plugin

1. Install and enable Firebase Sync.
2. Select the Firebase Sync icon in the ribbon. A dialog walks through the setup. The **Sign in** button in the plugin settings and the **Firebase Sync: Sign in** command open the same dialog.
3. Enter the API key and project ID, then select **Continue**.
4. Enter the email and password of the user from step 3 of the Firebase project setup, then select **Sign in**.
5. Choose a remote vault. A remote vault is the copy of your notes in Firestore.
    - **Use an existing remote vault** lists your remote vaults. Select **Choose** next to one.
    - **Create a new remote vault** asks for a name and starts an empty remote vault. The name defaults to the Obsidian vault's name, unless a remote vault with that name already exists.
6. Review the changes the first sync would make, then select **Start sync**.
7. The dialog shows the progress of the first sync. You can close it while it runs.

> [!IMPORTANT]
> Sign in with the Firebase Authentication user you added to your project, **not your Google account**. Manage that user at `https://console.firebase.google.com/project/<project-id>/authentication/users`, replacing `<project-id>` with your project ID. The sign-in dialog links to this page.

Repeat these steps on each device, and choose the same remote vault on every device that should share the notes. Later launches start syncing without asking again.

The plugin settings show which remote vault this vault syncs with. To switch, select **Change** next to **Remote vault**, or run **Firebase Sync: Choose remote vault**. To change the API key or project ID, sign out first.

## Installation

The plugin is not in the Obsidian community plugin directory yet.

To install manually, copy `main.js`, `manifest.json` and `styles.css` from the latest release into `<vault>/.obsidian/plugins/firebase-sync/`. Then enable Firebase Sync under Settings, Community plugins.

## How it works

- Each note is one Firestore document at `users/{uid}/vaults/{vaultId}/files/{fileId}`. The `fileId` is the SHA-256 hash of the note's path. The document holds the note's path, full content, SHA-256 hash of the content and a version number.
- The plugin uploads a note 2 seconds after its last change, if its hash differs from the last synced hash.
- While Obsidian is open, the plugin listens for documents changed since the last sync. It applies them once no change has arrived for 2 seconds, or after 10 seconds while changes keep arriving. If the local note has not changed since the last sync, the plugin overwrites it with the downloaded copy.
- If both copies changed, the one with the later modified time wins. A tie goes to the copy in Firestore.
- A deleted note stays in Firestore as a tombstone with its content removed and the time of the delete. Other devices move their copy to the trash, following Obsidian's **Deleted files** setting.
- A rename marks the old path as deleted and creates the new one. If a downloaded path differs from a local note's path only in letter case, the plugin renames the local note.
- If a request fails, the plugin keeps the change and retries when the device reconnects, when the Obsidian window regains focus, after the next change and on launch. Failures other than a lost connection show a notice.
- When Obsidian launches, and when it returns after at least a minute in the background, a dialog shows the sync progress and stays open until the sync finishes. This keeps you from editing an old copy of a note before the newer copy downloads. If the device is offline or the sync fails, select **Continue** to keep working, and the changes sync later.

### Choosing a remote vault

After you choose an existing remote vault or name a new one, the plugin compares every note in it with the notes in this vault and shows the result.

On this device:

- New notes downloaded from Firestore
- Notes replaced by newer copies from Firestore
- Notes moved to the trash because they were deleted on another device

In Firestore:

- New notes uploaded from this device
- Notes replaced by newer copies from this device
- Notes deleted because they were deleted on this device

Lines with nothing to count are hidden. Select a line to list its notes. It also shows how many notes already match. Nothing changes until you select **Start sync**. The first sync then uses the notes downloaded for the comparison instead of reading them again.

A remote vault appears in the list once any device has started syncing it with this version of the plugin.

### Review before large changes

Before each sync on launch, after **Sync now**, and when a large batch of changes arrives from another device, the plugin counts what the sync would change. If it would replace or delete more than half of the notes, sync pauses and shows the same list as the first sync. Select **Continue sync** to go ahead, or **Not now** to keep it paused. Vaults with fewer than 10 notes are not checked. Deleting notes on this device while Obsidian is open does not trigger the check.

### Ribbon icon

| Icon                     | Meaning                                                                         |
| ------------------------ | ------------------------------------------------------------------------------- |
| Green cloud with a check | Synced                                                                          |
| Spinning arrows          | Syncing                                                                         |
| Cloud with an arrow      | Changes are waiting to sync                                                     |
| Cloud with a slash       | Offline. Changes sync when the connection returns.                              |
| Red cloud with an alert  | Sync failed. Select the icon to try again.                                      |
| Pause icon               | Paused for review. Select the icon to review.                                   |
| Plain cloud              | Signed out or no remote vault chosen. Select the icon to sign in or choose one. |

Selecting the icon, or running **Firebase Sync: Sync now**, retries pending changes, downloads changes since the last sync and checks every local note again. It also opens the progress of that sync:

- A status line and a progress bar.
- How many notes are in sync, how many were downloaded, uploaded, deleted and skipped, and how many are left.
- A list of the latest changes, including notes skipped because they are larger than 1 MB, errors, and the backups of local copies that lost.

Close the dialog at any time. Sync continues, and the ribbon icon shows its status. **Show progress** next to **Sync** in the plugin settings opens it again.

## Free quota

Firestore Standard edition on the Spark plan includes the following quota per project.

| Resource               | Free quota       |
| ---------------------- | ---------------- |
| Stored data            | 1 GiB            |
| Document reads         | 50,000 per day   |
| Document writes        | 20,000 per day   |
| Document deletes       | 20,000 per day   |
| Outbound data transfer | 10 GiB per month |

Each upload of a note is one read and one write, because the plugin reads the document's version before writing. Each change downloaded by another device is one read. Choosing a remote vault reads every document in it once, and the first sync reuses them. Listing remote vaults reads each vault document and runs one count query per remote vault. On the Spark plan, Firestore rejects requests over a quota until the quota resets. See [Firestore pricing](https://firebase.google.com/docs/firestore/pricing) for current limits.

## Network use

The plugin connects only to the Firebase project you configure. It uses these services:

- Firebase Authentication, at `identitytoolkit.googleapis.com` and `securetoken.googleapis.com`, to sign in and refresh the session.
- Cloud Firestore, at `firestore.googleapis.com`, to read and write notes.

For each uploaded note, the plugin sends the path, content, hash, size and modified time. It also sends a device ID. It downloads the same fields for notes changed on other devices. It sends no telemetry and contacts no other service.

## Security

- The Firebase web config is not a secret. Firebase Authentication and the Firestore security rules control access to the data.
- The security rules let each signed-in user read and write only the documents under `users/{uid}`.
- The plugin does not store your password. Firebase Authentication keeps a session token on the device.

> [!CAUTION]
> Notes are not end-to-end encrypted. Anyone with access to the Firebase project can read them.

## Development

Requirements are Node.js 22.12 or later, and Java 21 or later for the Firestore emulator. With SDKMAN, run `sdk env` in the repository to use the Java version in `.sdkmanrc`.

```
npm install
npm run dev            # rebuild main.js on every change
npm run build          # type-check and build main.js
npm run lint           # ESLint with eslint-plugin-obsidianmd
npm run format         # format with Prettier
npm test               # unit tests in tests/
npm run test:firebase  # security rule and Firestore tests in firebase/, run against the emulator
npm run docs:dev       # documentation site with hot reload
```

To try a build, copy `main.js`, `manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/firebase-sync/` in a test vault.

The [development guide](https://memsranga.github.io/obsidian-firebase-sync/development) covers the Obsidian and Firebase APIs the plugin uses and how each part works.

## License

[MIT](https://github.com/memsranga/obsidian-firebase-sync/blob/main/LICENSE)

`main.js` bundles the [Firebase JavaScript SDK](https://github.com/firebase/firebase-js-sdk), which is licensed under the [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0). Its license notices are kept in `main.js`.

Firebase Sync is not affiliated with or endorsed by Google or Dynalist Inc., the makers of Firebase and Obsidian.
