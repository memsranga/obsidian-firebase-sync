# Firebase Sync

Upload the Markdown notes in an Obsidian vault to Cloud Firestore in your own Firebase project.

## Status

In development.

## Features

- Stores each note as one Cloud Firestore document in a Firebase project you own.
- Signs in with an email and password through Firebase Authentication.
- Uploads new, edited, renamed and deleted notes while Obsidian is open.
- On launch, uploads the changes made while Obsidian was closed.
- Works offline. Pending changes upload once the device is online and Obsidian is in the foreground.

## Limitations

- The plugin uploads from one device and does not download notes from Firestore. Use one device per vault ID.
- It uploads `.md` files only. It does not upload attachments such as images and PDFs.
- It skips notes larger than 1 MB.
- It does not upload the `.obsidian/` folder, which holds settings, plugins and themes, or the `.trash/` folder.
- Firebase keeps only the latest version of each note. Obsidian's File Recovery core plugin keeps local snapshots.

## Requirements

- A Google account, to create a Firebase project.
- A Firebase project on the Spark or Blaze plan.
- A user account in that project's Firebase Authentication, which you create in the Firebase console.

## Setup

### Create the Firebase project

1. In the [Firebase console](https://console.firebase.google.com/), create a project. Google Analytics is not needed.
2. Under Build, open Authentication, click Get started and enable the Email/Password sign-in provider.
3. In Authentication, open Users and add a user with your email and a password.
4. In Authentication, open Settings, then User actions, and clear "Enable create (sign-up)". If sign-up stays enabled, anyone with your web config can create an account in your project and use its quota.
5. Under Build, open Firestore Database and create a database. Choose Standard edition, keep the database ID `(default)`, pick a location and start in production mode.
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

7. In Firestore, open Indexes, then Single field, and add an exemption for collection ID `files` and field path `content` with every index disabled. The plugin never queries note content, so the exemption saves index storage.
8. Open Project settings, add a Web app and copy its `firebaseConfig` values. Firebase Hosting is not needed.

### Configure the plugin

1. Install and enable Firebase Sync.
2. In the plugin settings, enter the `firebaseConfig` values.
3. Sign in with the email and password from the Firebase project setup.
4. Enter a vault ID. The plugin stores the vault's notes under this ID in Firestore.

## Installation

The plugin is not in the Obsidian community plugin directory yet.

To install manually, copy `main.js`, `manifest.json` and `styles.css` from the latest release into `<vault>/.obsidian/plugins/firebase-sync/`. Then enable Firebase Sync under Settings, Community plugins.

## How it works

- Each note is one Firestore document at `users/{uid}/vaults/{vaultId}/files/{fileId}`. The document holds the note's path, full content, SHA-256 hash and a version number.
- The plugin uploads a note 2 seconds after its last change, if its hash differs from the last uploaded hash.
- The plugin writes only if the document's version matches the version it last uploaded. Otherwise it leaves the document unchanged and shows a notice.
- A deleted note stays in Firestore as a tombstone with its content removed.
- A rename marks the old path as deleted and creates the new one.
- If an upload fails because Firestore is unreachable, the plugin retries when the device reconnects, when Obsidian returns to the foreground, after the next change and on launch.

## Free quota

Firestore Standard edition on the Spark plan includes the following quota per project.

| Resource               | Free quota       |
| ---------------------- | ---------------- |
| Stored data            | 1 GiB            |
| Document reads         | 50,000 per day   |
| Document writes        | 20,000 per day   |
| Document deletes       | 20,000 per day   |
| Outbound data transfer | 10 GiB per month |

Each upload of a note is one read and one write, because the plugin reads the document's version before writing. On the Spark plan, Firestore rejects requests over a quota until the quota resets. See [Firestore pricing](https://firebase.google.com/docs/firestore/pricing) for current limits.

## Network use

The plugin connects only to the Firebase project you configure. It uses these services:

- Firebase Authentication, at `identitytoolkit.googleapis.com` and `securetoken.googleapis.com`, to sign in and refresh the session.
- Cloud Firestore, at `firestore.googleapis.com`, to read and write notes.

For each uploaded note, the plugin sends the path, content, hash, size and modified time. It also sends a device ID. It sends no telemetry and contacts no other service.

## Security

- The Firebase web config is not a secret. Firebase Authentication and the Firestore security rules control access to the data.
- The security rules let each signed-in user read and write only the documents under `users/{uid}`.
- The plugin does not store your password. Firebase Authentication keeps a session token on the device.
- Notes are not end-to-end encrypted. Anyone with access to the Firebase project can read them.

## License

[MIT](LICENSE)

Firebase Sync is not affiliated with or endorsed by Google or Dynalist Inc., the makers of Firebase and Obsidian.
