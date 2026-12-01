import { afterEach, describe, expect, it, vi } from 'vitest';
import { decideDelete, decideUpload, type RemoteState } from '../src/sync/decide';
import {
	DEBOUNCE_MS,
	type IndexEntry,
	REMOTE_TIMEOUT_MS,
	type LocalVault,
	type Remote,
	SyncEngine,
	type UploadRequest,
} from '../src/sync/engine';
import { sha256Hex } from '../src/sync/hash';

Object.assign(globalThis, { window: globalThis });

const DEVICE_ID = 'device-1';

class FakeVault implements LocalVault {
	configDir = '.obsidian';
	files = new Map<string, string>();

	listPaths(): string[] {
		return [...this.files.keys()];
	}

	stat(path: string): { size: number; mtime: number } | null {
		const content = this.files.get(path);
		return content === undefined ? null : { size: new TextEncoder().encode(content).length, mtime: 1 };
	}

	read(path: string): Promise<string | null> {
		return Promise.resolve(this.files.get(path) ?? null);
	}
}

interface RemoteDoc extends RemoteState {
	content: string;
}

class FakeRemote implements Remote {
	docs = new Map<string, RemoteDoc>();
	calls = 0;
	failWith: Error | null = null;
	hang = false;

	upload(request: UploadRequest): Promise<ReturnType<typeof decideUpload>> {
		this.calls++;
		if (this.hang) {
			return new Promise(() => {});
		}
		if (this.failWith) {
			return Promise.reject(this.failWith);
		}
		const decision = decideUpload(
			this.docs.get(request.path) ?? null,
			request.expectedVersion,
			request.hash,
			DEVICE_ID,
		);
		if (decision.kind === 'write') {
			this.docs.set(request.path, {
				version: decision.version,
				hash: request.hash,
				deleted: false,
				updatedBy: DEVICE_ID,
				content: request.content,
			});
		}
		return Promise.resolve(decision);
	}

	remove(path: string, expectedVersion: number): Promise<ReturnType<typeof decideDelete>> {
		this.calls++;
		if (this.failWith) {
			return Promise.reject(this.failWith);
		}
		const decision = decideDelete(this.docs.get(path) ?? null, expectedVersion, DEVICE_ID);
		if (decision.kind === 'write') {
			this.docs.set(path, {
				version: decision.version,
				hash: null,
				deleted: true,
				updatedBy: DEVICE_ID,
				content: '',
			});
		}
		return Promise.resolve(decision);
	}
}

function setup(entries: Record<string, IndexEntry> = {}) {
	const vault = new FakeVault();
	const remote = new FakeRemote();
	const index = new Map(Object.entries(entries));
	const notices: string[] = [];
	const errors: unknown[] = [];
	const engine = new SyncEngine({
		vault,
		remote,
		index,
		saveIndex: () => {},
		notify: (message) => notices.push(message),
		onError: (error) => errors.push(error),
	});
	return { vault, remote, index, notices, errors, engine };
}

afterEach(() => {
	vi.useRealTimers();
});

describe('SyncEngine', () => {
	it('uploads every note on start and records the version', async () => {
		const { vault, remote, index, engine } = setup();
		vault.files.set('a.md', 'alpha');
		vault.files.set('folder/b.md', 'beta');

		engine.start();

		await vi.waitFor(() => expect(index.size).toBe(2));
		expect(remote.docs.get('folder/b.md')).toMatchObject({ version: 1, content: 'beta' });
		expect(index.get('a.md')).toEqual({ hash: await sha256Hex('alpha'), version: 1 });
	});

	it('does not upload notes whose hash matches the index', async () => {
		const { vault, remote, index, engine } = setup({ 'same.md': { hash: await sha256Hex('same'), version: 1 } });
		vault.files.set('same.md', 'same');
		vault.files.set('new.md', 'new');

		engine.start();

		await vi.waitFor(() => expect(index.has('new.md')).toBe(true));
		expect(remote.calls).toBe(1);
	});

	it('writes a tombstone for a note deleted while Obsidian was closed', async () => {
		const { remote, index, engine } = setup({ 'gone.md': { hash: 'old', version: 2 } });
		remote.docs.set('gone.md', { version: 2, hash: 'old', deleted: false, updatedBy: DEVICE_ID, content: 'old' });

		engine.start();

		await vi.waitFor(() => expect(index.get('gone.md')).toEqual({ hash: null, version: 3 }));
		expect(remote.docs.get('gone.md')).toMatchObject({ version: 3, deleted: true, content: '' });
	});

	it('uploads one change after repeated edits settle', async () => {
		vi.useFakeTimers();
		const { vault, remote, engine } = setup();
		engine.start();

		for (const content of ['one', 'two', 'three']) {
			vault.files.set('a.md', content);
			engine.schedule('a.md');
			vi.advanceTimersByTime(DEBOUNCE_MS - 1);
		}
		expect(remote.calls).toBe(0);

		vi.advanceTimersByTime(1);
		await vi.waitFor(() => expect(remote.docs.get('a.md')?.content).toBe('three'));
		expect(remote.calls).toBe(1);
	});

	it('uploads a rename as a tombstone for the old path and a new document', async () => {
		vi.useFakeTimers();
		const hash = await sha256Hex('text');
		const { vault, remote, engine } = setup({ 'old.md': { hash, version: 1 } });
		remote.docs.set('old.md', { version: 1, hash, deleted: false, updatedBy: DEVICE_ID, content: 'text' });
		vault.files.set('new.md', 'text');
		engine.start();

		engine.schedule('old.md');
		engine.schedule('new.md');
		vi.advanceTimersByTime(DEBOUNCE_MS);

		await vi.waitFor(() => {
			expect(remote.docs.get('old.md')).toMatchObject({ deleted: true, version: 2 });
			expect(remote.docs.get('new.md')).toMatchObject({ deleted: false, version: 1, content: 'text' });
		});
	});

	it('leaves the remote document unchanged and shows a notice when another device wrote a newer version', async () => {
		const { vault, remote, index, notices, engine } = setup({ 'a.md': { hash: 'h1', version: 1 } });
		remote.docs.set('a.md', { version: 2, hash: 'h2', deleted: false, updatedBy: 'device-2', content: 'remote' });
		vault.files.set('a.md', 'local');

		engine.start();

		await vi.waitFor(() => expect(notices).toHaveLength(1));
		expect(notices[0]).toContain('a.md');
		expect(remote.docs.get('a.md')).toMatchObject({ version: 2, content: 'remote' });
		expect(index.get('a.md')).toEqual({ hash: 'h1', version: 1 });
	});

	it('skips notes larger than 1 MB and shows a notice', async () => {
		const { vault, remote, notices, engine } = setup();
		vault.files.set('big.md', 'x'.repeat(1_000_001));

		engine.start();

		await vi.waitFor(() => expect(notices).toHaveLength(1));
		expect(notices[0]).toContain('big.md');
		expect(remote.calls).toBe(0);
	});

	it('keeps changes pending after a failed upload and uploads them on retry', async () => {
		const { vault, remote, errors, engine } = setup();
		vault.files.set('a.md', 'alpha');
		vault.files.set('b.md', 'beta');
		remote.failWith = new Error('offline');

		engine.start();

		await vi.waitFor(() => expect(errors).toHaveLength(1));
		expect(remote.docs.size).toBe(0);

		remote.failWith = null;
		engine.retry();

		await vi.waitFor(() => expect(remote.docs.size).toBe(2));
		expect(errors).toHaveLength(1);
	});

	it('gives up on a Firestore call after the timeout and retries it later', async () => {
		vi.useFakeTimers();
		const { vault, remote, errors, engine } = setup();
		vault.files.set('a.md', 'alpha');
		remote.hang = true;
		engine.start();
		await vi.waitFor(() => expect(remote.calls).toBe(1));

		vi.advanceTimersByTime(REMOTE_TIMEOUT_MS);

		await vi.waitFor(() => expect(errors).toHaveLength(1));
		remote.hang = false;
		engine.retry();
		await vi.waitFor(() => expect(remote.docs.get('a.md')?.content).toBe('alpha'));
	});
});
