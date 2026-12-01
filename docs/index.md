---
layout: home

hero:
    name: Firebase Sync
    text: Obsidian notes in your own Firestore
    tagline: An Obsidian plugin that syncs the Markdown notes in a vault across devices through Cloud Firestore in a Firebase project you own.
    actions:
        - theme: brand
          text: Set up
          link: /guide#setup
        - theme: alt
          text: Development guide
          link: /development
        - theme: alt
          text: GitHub
          link: https://github.com/memsranga/obsidian-firebase-sync

features:
    - title: One document per note
      details: Each note is a Firestore document with its path, content, SHA-256 hash and version number.
    - title: Sync across devices
      details: Changes from other devices arrive while Obsidian is open. When both sides changed a note, the later edit wins and the other copy goes to the trash.
    - title: Offline editing
      details: Edits save to the vault as usual. Pending changes sync when the device reconnects or the Obsidian window regains focus. A ribbon icon shows the sync status.
    - title: Your own Firebase project
      details: Runs on the Spark plan with no billing account. Security rules limit each user to their own documents.
---
