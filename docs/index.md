---
layout: home

hero:
    name: Firebase Sync
    text: Obsidian notes in your own Firestore
    tagline: An Obsidian plugin that uploads the Markdown notes in a vault to Cloud Firestore in a Firebase project you own.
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
    - title: Version-checked uploads
      details: Uploads run in a Firestore transaction and do not overwrite a newer version written by another device.
    - title: Offline editing
      details: Edits save to the vault as usual. Pending changes upload when the device reconnects or the Obsidian window regains focus.
    - title: Your own Firebase project
      details: Runs on the Spark plan with no billing account. Security rules limit each user to their own documents.
---
