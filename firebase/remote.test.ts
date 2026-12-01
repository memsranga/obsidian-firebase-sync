/// <reference types="node" />
import { deleteApp, initializeApp } from 'firebase/app';
import { connectFirestoreEmulator, doc, getDoc, getFirestore } from 'firebase/firestore';
import { afterAll, describe, expect, it } from 'vitest';
import { FirestoreRemote } from '../src/firestore-remote';
import { fileIdForPath } from '../src/sync/paths';

const [host = '127.0.0.1', port = '8080'] = (process.env.FIRESTORE_EMULATOR_HOST ?? '').split(':');
const app = initializeApp({ projectId: 'demo-firebase-sync' }, 'remote-test');
const db = getFirestore(app);
connectFirestoreEmulator(db, host, Number(port), { mockUserToken: { user_id: 'alice' } });

let vaultCount = 0;

const alice = { uid: 'alice', getIdToken: () => Promise.resolve('') };

function newVaultId(): string {
	return `vault-${Date.now()}-${vaultCount++}`;
}

function newRemote(vaultId = newVaultId(), deviceId = 'device-1'): { remote: FirestoreRemote; vaultId: string } {
	return { remote: new FirestoreRemote(db, alice, vaultId, deviceId), vaultId };
}

async function readFile(vaultId: string, path: string) {
	const snapshot = await getDoc(doc(db, 'users', 'alice', 'vaults', vaultId, 'files', await fileIdForPath(path)));
	return snapshot.data();
}

function upload(remote: FirestoreRemote, path: string, content: string, expectedVersion: number) {
	return remote.upload({ path, content, hash: `hash-${content}`, size: content.length, mtime: 1, expectedVersion });
}

afterAll(async () => {
	await deleteApp(app);
});

describe('FirestoreRemote', () => {
	it('creates a document keyed by the path hash and increments its version on each upload', async () => {
		const { remote, vaultId } = newRemote();

		expect(await upload(remote, 'Daily/Nov 30.md', 'one', 0)).toEqual({ kind: 'write', version: 1 });
		expect(await upload(remote, 'Daily/Nov 30.md', 'two', 1)).toEqual({ kind: 'write', version: 2 });

		expect(await readFile(vaultId, 'Daily/Nov 30.md')).toMatchObject({
			path: 'Daily/Nov 30.md',
			content: 'two',
			hash: 'hash-two',
			version: 2,
			deleted: false,
			updatedBy: 'device-1',
		});
	});

	it('does not overwrite a newer version written by another device', async () => {
		const { remote: other, vaultId } = newRemote(newVaultId(), 'device-2');
		const { remote } = newRemote(vaultId);
		await upload(remote, 'a.md', 'one', 0);
		await upload(other, 'a.md', 'two', 1);

		expect(await upload(remote, 'a.md', 'stale', 1)).toEqual({ kind: 'conflict' });
		expect(await readFile(vaultId, 'a.md')).toMatchObject({ content: 'two', version: 2, updatedBy: 'device-2' });
	});

	it('overwrites a newer version written by the same device', async () => {
		const { remote, vaultId } = newRemote();
		await upload(remote, 'a.md', 'one', 0);
		await upload(remote, 'a.md', 'two', 1);

		expect(await upload(remote, 'a.md', 'three', 1)).toEqual({ kind: 'write', version: 3 });
		expect(await readFile(vaultId, 'a.md')).toMatchObject({ content: 'three', version: 3 });
	});

	it('replaces a deleted note with a tombstone', async () => {
		const { remote, vaultId } = newRemote();
		await upload(remote, 'a.md', 'one', 0);

		expect(await remote.remove('a.md', 1)).toEqual({ kind: 'write', version: 2 });
		expect(await readFile(vaultId, 'a.md')).toMatchObject({
			path: 'a.md',
			content: '',
			hash: null,
			version: 2,
			deleted: true,
		});
	});
});
