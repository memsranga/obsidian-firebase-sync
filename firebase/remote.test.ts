/// <reference types="node" />
import { deleteApp, initializeApp } from 'firebase/app';
import { connectFirestoreEmulator, doc, getDoc, getFirestore } from 'firebase/firestore';
import { afterAll, describe, expect, it } from 'vitest';
import { FirestoreRemote } from '../src/firestore-remote';
import { FirestoreVaults } from '../src/firestore-vaults';
import type { RemoteFile } from '../src/sync/engine';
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

function upload(remote: FirestoreRemote, path: string, content: string, expectedVersion: number, mtime = 1) {
	return remote.upload({ path, content, hash: `hash-${content}`, size: content.length, mtime, expectedVersion });
}

function nextFiles(remote: FirestoreRemote, since: number, count: number): Promise<RemoteFile[]> {
	return new Promise((resolve, reject) => {
		const received: RemoteFile[] = [];
		const stop = remote.listen(since, {
			onFiles: (files, fromCache) => {
				if (fromCache) {
					return;
				}
				received.push(...files);
				if (received.length >= count) {
					stop();
					resolve(received);
				}
			},
			onError: (error) => {
				stop();
				reject(error instanceof Error ? error : new Error(String(error)));
			},
		});
	});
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

	it('returns the remote copy when another device wrote a version modified later', async () => {
		const { remote: other, vaultId } = newRemote(newVaultId(), 'device-2');
		const { remote } = newRemote(vaultId);
		await upload(remote, 'a.md', 'one', 0, 1);
		await upload(other, 'a.md', 'two', 1, 200);

		const result = await upload(remote, 'a.md', 'stale', 1, 100);

		expect(result).toMatchObject({
			kind: 'remote',
			file: { path: 'a.md', content: 'two', version: 2, mtime: 200 },
		});
		expect(await readFile(vaultId, 'a.md')).toMatchObject({ content: 'two', version: 2, updatedBy: 'device-2' });
	});

	it('overwrites a version from another device when the local copy was modified later', async () => {
		const { remote: other, vaultId } = newRemote(newVaultId(), 'device-2');
		const { remote } = newRemote(vaultId);
		await upload(remote, 'a.md', 'one', 0, 1);
		await upload(other, 'a.md', 'two', 1, 200);

		expect(await upload(remote, 'a.md', 'three', 1, 300)).toEqual({ kind: 'write', version: 3 });
		expect(await readFile(vaultId, 'a.md')).toMatchObject({ content: 'three', version: 3, mtime: 300 });
	});

	it('replaces a deleted note with a tombstone that keeps the delete time', async () => {
		const { remote, vaultId } = newRemote();
		await upload(remote, 'a.md', 'one', 0);

		expect(await remote.remove('a.md', 1, 500)).toEqual({ kind: 'write', version: 2 });
		expect(await readFile(vaultId, 'a.md')).toMatchObject({
			path: 'a.md',
			content: '',
			hash: null,
			version: 2,
			deleted: true,
			mtime: 500,
		});
	});

	it('lists only documents changed since the given server time', async () => {
		const { remote } = newRemote();
		await upload(remote, 'old.md', 'old', 0);
		const [first] = await nextFiles(remote, 0, 1);
		if (!first) {
			throw new Error('no file received');
		}
		await new Promise((resolve) => setTimeout(resolve, 5));
		await upload(remote, 'new.md', 'new', 0);

		const files = await nextFiles(remote, first.updatedAt + 1, 1);

		expect(files.map((file) => file.path)).toEqual(['new.md']);
		expect(files[0]).toMatchObject({ content: 'new', hash: 'hash-new', version: 1, deleted: false });
	});

	it('returns every document in the vault, including tombstones', async () => {
		const { remote } = newRemote();
		await upload(remote, 'a.md', 'one', 0);
		await upload(remote, 'b.md', 'two', 0);
		await remote.remove('b.md', 1, 5);

		const files = await remote.listAll();

		expect(files.map((file) => [file.path, file.deleted]).sort()).toEqual([
			['a.md', false],
			['b.md', true],
		]);
	});
});

describe('FirestoreVaults', () => {
	it('lists vaults that have a vault document, with their count of live notes', async () => {
		const vaults = new FirestoreVaults(db, 'alice');
		const { remote, vaultId } = newRemote();
		await upload(remote, 'a.md', 'one', 0);
		await upload(remote, 'b.md', 'two', 0);
		await remote.remove('b.md', 1, 5);
		const { remote: unlisted, vaultId: unlistedId } = newRemote();
		await upload(unlisted, 'c.md', 'three', 0);

		await vaults.ensure(vaultId);
		const listed = await vaults.list();

		expect(listed).toContainEqual({ id: vaultId, notes: 1 });
		expect(listed.map((vault) => vault.id)).not.toContain(unlistedId);
	});
});
