/// <reference types="node" />
import { deleteApp, initializeApp } from 'firebase/app';
import { connectFirestoreEmulator, getFirestore } from 'firebase/firestore';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { FirestoreRemote } from '../src/firestore-remote';
import { SyncEngine } from '../src/sync/engine';
import { FakeVault } from '../tests/fake-vault';

Object.assign(globalThis, { window: globalThis });

const [host = '127.0.0.1', port = '8080'] = (process.env.FIRESTORE_EMULATOR_HOST ?? '').split(':');
const app = initializeApp({ projectId: 'demo-firebase-sync' }, 'sync-test');
const db = getFirestore(app);
connectFirestoreEmulator(db, host, Number(port), { mockUserToken: { user_id: 'alice' } });

const alice = { uid: 'alice', getIdToken: () => Promise.resolve('') };
const wait = { timeout: 15_000, interval: 100 };
const engines: SyncEngine[] = [];
let vaultCount = 0;

function device(deviceId: string, vaultId: string) {
	const vault = new FakeVault();
	const notices: string[] = [];
	const errors: unknown[] = [];
	const engine = new SyncEngine({
		vault,
		remote: new FirestoreRemote(db, alice, vaultId, deviceId),
		deviceId,
		index: new Map(),
		lastSyncedAt: 0,
		save: () => {},
		notify: (message) => notices.push(message),
		onError: (error) => errors.push(error),
		onStatus: () => {},
		isConnectionError: () => false,
		onReview: () => {},
	});
	engines.push(engine);
	return { vault, engine, notices, errors };
}

function twoDevices() {
	const vaultId = `two-devices-${Date.now()}-${vaultCount++}`;
	return { mac: device('mac', vaultId), phone: device('phone', vaultId) };
}

afterEach(() => {
	for (const engine of engines.splice(0)) {
		engine.stop();
	}
});

afterAll(async () => {
	await deleteApp(app);
});

describe('two devices syncing one vault', () => {
	it('sends new notes, edits and deletes from one device to the other', async () => {
		const { mac, phone } = twoDevices();
		mac.vault.set('Daily/2026-12-01.md', 'first');
		mac.engine.start();
		phone.engine.start();

		await vi.waitFor(() => expect(phone.vault.content('Daily/2026-12-01.md')).toBe('first'), wait);

		phone.vault.set('Daily/2026-12-01.md', 'edited on the phone', 2000);
		phone.engine.schedule('Daily/2026-12-01.md');
		await vi.waitFor(() => expect(mac.vault.content('Daily/2026-12-01.md')).toBe('edited on the phone'), wait);

		mac.vault.files.delete('Daily/2026-12-01.md');
		mac.engine.schedule('Daily/2026-12-01.md');
		await vi.waitFor(() => expect(phone.vault.trashed).toEqual(['Daily/2026-12-01.md']), wait);

		expect(mac.vault.backups).toHaveLength(0);
		expect(phone.vault.backups).toHaveLength(0);
		expect([...mac.errors, ...phone.errors]).toEqual([]);
	}, 30_000);

	it('keeps the later edit on both devices and backs up the earlier one', async () => {
		const { mac, phone } = twoDevices();
		mac.vault.set('a.md', 'base');
		mac.engine.start();
		phone.engine.start();
		await vi.waitFor(() => expect(phone.vault.content('a.md')).toBe('base'), wait);

		mac.vault.set('a.md', 'earlier edit on the mac', 5000);
		phone.vault.set('a.md', 'later edit on the phone', 6000);
		phone.engine.schedule('a.md');

		await vi.waitFor(() => {
			expect(mac.vault.content('a.md')).toBe('later edit on the phone');
			expect(phone.vault.content('a.md')).toBe('later edit on the phone');
		}, wait);
		expect(mac.vault.backups).toEqual([{ path: 'a.md', content: 'earlier edit on the mac' }]);
		expect(phone.vault.backups).toHaveLength(0);
	}, 30_000);
});
