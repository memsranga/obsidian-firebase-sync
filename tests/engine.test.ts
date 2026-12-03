import { afterEach, describe, expect, it, vi } from 'vitest';
import { decideDelete, decideUpload } from '../src/sync/decide';
import {
	BATCH_MAX_MS,
	BATCH_WAIT_MS,
	DEBOUNCE_MS,
	type FileOutcome,
	type IndexEntry,
	type Remote,
	REMOTE_TIMEOUT_MS,
	type RemoteFile,
	type RemoteListener,
	type RemoteResult,
	SyncEngine,
	type SyncStatus,
	type UploadRequest,
} from '../src/sync/engine';
import { sha256Hex } from '../src/sync/hash';
import { countPlan, type PlanCounts } from '../src/sync/plan';
import { FakeVault } from './fake-vault';

Object.assign(globalThis, { window: globalThis });

const DEVICE_ID = 'device-1';
const OTHER_DEVICE = 'device-2';

interface RemoteDoc {
	version: number;
	hash: string | null;
	deleted: boolean;
	updatedBy: string;
	mtime: number;
	content: string;
	updatedAt: number;
}

class FakeRemote implements Remote {
	docs = new Map<string, RemoteDoc>();
	writes = 0;
	requests = 0;
	failWith: Error | null = null;
	hang = false;
	listener: RemoteListener | null = null;
	listenedSince: number[] = [];
	private clock = 1000;

	upload(request: UploadRequest): Promise<RemoteResult> {
		return this.transact(() => {
			const doc = this.docs.get(request.path) ?? null;
			const decision = decideUpload(doc, request.expectedVersion, request.hash, DEVICE_ID, request.mtime);
			if (decision.kind === 'write') {
				this.store(request.path, {
					version: decision.version,
					hash: request.hash,
					deleted: false,
					updatedBy: DEVICE_ID,
					mtime: request.mtime,
					content: request.content,
				});
			}
			return this.result(request.path, decision);
		});
	}

	remove(path: string, expectedVersion: number, mtime: number): Promise<RemoteResult> {
		return this.transact(() => {
			const decision = decideDelete(this.docs.get(path) ?? null, expectedVersion, DEVICE_ID, mtime);
			if (decision.kind === 'write') {
				this.store(path, {
					version: decision.version,
					hash: null,
					deleted: true,
					updatedBy: DEVICE_ID,
					mtime,
					content: '',
				});
			}
			return this.result(path, decision);
		});
	}

	listen(since: number, listener: RemoteListener): () => void {
		this.listener = listener;
		this.listenedSince.push(since);
		return () => {
			if (this.listener === listener) {
				this.listener = null;
			}
		};
	}

	emit(files: RemoteFile[] = [], fromCache = false): void {
		this.listener?.onFiles(files, fromCache);
	}

	async seed(path: string, content: string): Promise<void> {
		this.store(path, {
			version: 1,
			hash: await sha256Hex(content),
			deleted: false,
			updatedBy: DEVICE_ID,
			mtime: 1,
			content,
		});
	}

	async otherDevice(path: string, content: string | null, mtime: number): Promise<RemoteFile> {
		const previous = this.docs.get(path);
		const doc = this.store(path, {
			version: (previous?.version ?? 0) + 1,
			hash: content === null ? null : await sha256Hex(content),
			deleted: content === null,
			updatedBy: OTHER_DEVICE,
			mtime,
			content: content ?? '',
		});
		return toFile(path, doc);
	}

	private store(path: string, doc: Omit<RemoteDoc, 'updatedAt'>): RemoteDoc {
		const stored = { ...doc, updatedAt: ++this.clock };
		this.docs.set(path, stored);
		this.writes++;
		return stored;
	}

	private result(path: string, decision: ReturnType<typeof decideUpload>): RemoteResult {
		if (decision.kind !== 'remote') {
			return decision;
		}
		const doc = this.docs.get(path);
		if (!doc) {
			throw new Error('missing doc');
		}
		return { kind: 'remote', file: toFile(path, doc) };
	}

	private transact(run: () => RemoteResult): Promise<RemoteResult> {
		this.requests++;
		if (this.hang) {
			return new Promise(() => {});
		}
		if (this.failWith) {
			return Promise.reject(this.failWith);
		}
		return Promise.resolve(run());
	}
}

function toFile(path: string, doc: RemoteDoc): RemoteFile {
	const { version, hash, deleted, mtime, content, updatedBy, updatedAt } = doc;
	return { path, version, hash, deleted, mtime, content, updatedBy, updatedAt };
}

function setup(
	entries: Record<string, IndexEntry> = {},
	lastSyncedAt = 0,
	extra: { initialFiles?: RemoteFile[]; reviewed?: boolean } = {},
	remote = new FakeRemote(),
) {
	const vault = new FakeVault();
	const index = new Map(Object.entries(entries));
	const notices: string[] = [];
	const errors: unknown[] = [];
	const statuses: SyncStatus[] = [];
	const saved: { lastSyncedAt: number }[] = [];
	const reviews: PlanCounts[] = [];
	const outcomes = new Map<string, FileOutcome['kind']>();
	const remainingSeen: number[] = [];
	const clock = { now: 5000 };
	const engine = new SyncEngine({
		vault,
		remote,
		deviceId: DEVICE_ID,
		index,
		lastSyncedAt,
		...extra,
		onReview: (plan) => reviews.push(countPlan(plan)),
		onFile: (path, outcome) => {
			outcomes.set(path, outcome.kind);
			remainingSeen.push(engine.remaining());
		},
		save: (state) => saved.push(state),
		notify: (message) => notices.push(message),
		onError: (error) => errors.push(error),
		onStatus: (status) => statuses.push(status),
		isConnectionError: (error) => error instanceof Error && error.message === 'offline',
		now: () => clock.now,
	});
	const start = (files: RemoteFile[] = []) => {
		engine.start();
		remote.emit(files);
	};
	return {
		vault,
		remote,
		index,
		notices,
		errors,
		statuses,
		saved,
		reviews,
		outcomes,
		remainingSeen,
		clock,
		engine,
		start,
	};
}

function last<T>(items: T[]): T | undefined {
	return items[items.length - 1];
}

async function entry(content: string, version: number): Promise<IndexEntry> {
	return { hash: await sha256Hex(content), version };
}

afterEach(() => {
	vi.useRealTimers();
});

describe('SyncEngine uploads', () => {
	it('uploads every note after the first remote snapshot and records the version', async () => {
		const { vault, remote, index, engine } = setup();
		vault.set('a.md', 'alpha');
		vault.set('folder/b.md', 'beta');

		engine.start();
		expect(remote.writes).toBe(0);
		remote.emit();

		await vi.waitFor(() => expect(index.size).toBe(2));
		expect(remote.docs.get('folder/b.md')).toMatchObject({ version: 1, content: 'beta' });
		expect(index.get('a.md')).toEqual(await entry('alpha', 1));
	});

	it('does not upload notes whose hash matches the index', async () => {
		const { vault, remote, index, start } = setup({ 'same.md': await entry('same', 1) });
		vault.set('same.md', 'same');
		vault.set('new.md', 'new');

		start();

		await vi.waitFor(() => expect(index.has('new.md')).toBe(true));
		expect(remote.writes).toBe(1);
	});

	it('writes a tombstone with the delete time for a note deleted while Obsidian was closed', async () => {
		const { remote, index, start } = setup({ 'gone.md': { hash: 'old', version: 1 } });
		await remote.upload({ path: 'gone.md', content: 'old', hash: 'old', size: 3, mtime: 1, expectedVersion: 0 });

		start();

		await vi.waitFor(() => expect(index.get('gone.md')).toEqual({ hash: null, version: 2 }));
		expect(remote.docs.get('gone.md')).toMatchObject({ deleted: true, content: '', mtime: 5000 });
	});

	it('keeps the time of a delete made offline, so a later edit on another device wins', async () => {
		vi.useFakeTimers();
		const { vault, remote, clock, engine, start } = setup({ 'a.md': await entry('text', 1) });
		vault.set('a.md', 'text');
		await remote.seed('a.md', 'text');
		start();
		remote.failWith = new Error('offline');

		clock.now = 6000;
		vault.files.delete('a.md');
		engine.schedule('a.md');
		await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
		await remote.otherDevice('a.md', 'edited', 7000);

		clock.now = 9000;
		remote.failWith = null;
		engine.retry();

		await vi.waitFor(() => expect(vault.content('a.md')).toBe('edited'));
		expect(remote.docs.get('a.md')).toMatchObject({ deleted: false, content: 'edited' });
	});

	it('uploads one change after repeated edits settle', async () => {
		vi.useFakeTimers();
		const { vault, remote, start, engine } = setup();
		start();

		for (const content of ['one', 'two', 'three']) {
			vault.set('a.md', content);
			engine.schedule('a.md');
			vi.advanceTimersByTime(DEBOUNCE_MS - 1);
		}
		expect(remote.writes).toBe(0);

		vi.advanceTimersByTime(1);
		await vi.waitFor(() => expect(remote.docs.get('a.md')?.content).toBe('three'));
		expect(remote.writes).toBe(1);
	});

	it('uploads a rename as a tombstone for the old path and a new document', async () => {
		vi.useFakeTimers();
		const { vault, remote, engine, start } = setup({ 'old.md': await entry('text', 1) });
		await remote.upload({
			path: 'old.md',
			content: 'text',
			hash: await sha256Hex('text'),
			size: 4,
			mtime: 1,
			expectedVersion: 0,
		});
		vault.set('new.md', 'text');
		start();

		engine.schedule('old.md');
		engine.schedule('new.md');
		vi.advanceTimersByTime(DEBOUNCE_MS);

		await vi.waitFor(() => {
			expect(remote.docs.get('old.md')).toMatchObject({ deleted: true, version: 2 });
			expect(remote.docs.get('new.md')).toMatchObject({ deleted: false, version: 1, content: 'text' });
		});
	});

	it('reports what happened to each note and how many are left', async () => {
		const { vault, remote, outcomes, engine, start } = setup({
			'same.md': await entry('same', 1),
			'gone.md': await entry('gone', 1),
			'old.md': await entry('old', 1),
		});
		vault.set('same.md', 'same');
		vault.set('new.md', 'new');
		vault.set('old.md', 'old');
		vault.set('big.md', 'x'.repeat(1_000_001));
		await remote.seed('same.md', 'same');
		await remote.seed('gone.md', 'gone');
		await remote.seed('old.md', 'old');
		const files = [
			await remote.otherDevice('theirs.md', 'theirs', 10),
			await remote.otherDevice('old.md', null, 10),
		];

		start(files);
		expect(engine.remaining()).toBe(6);

		await vi.waitFor(() => expect(engine.remaining()).toBe(0));
		expect(Object.fromEntries(outcomes)).toEqual({
			'same.md': 'unchanged',
			'new.md': 'uploaded',
			'gone.md': 'deleted',
			'theirs.md': 'downloaded',
			'old.md': 'trashed',
			'big.md': 'skipped',
		});
		expect(engine.synced()).toBe(3);
	});

	it('counts a finished note as done before reporting it, even when the status does not change', async () => {
		const { vault, remote, remainingSeen, statuses, engine } = setup();
		vault.set('a.md', 'alpha');

		engine.start();
		remote.emit([], true);

		await vi.waitFor(() => expect(remote.docs.size).toBe(1));
		expect(remainingSeen).toEqual([0]);
		expect(last(statuses)).toBe('offline');
	});

	it('skips notes larger than 1 MB and shows a notice', async () => {
		const { vault, remote, notices, start } = setup();
		vault.set('big.md', 'x'.repeat(1_000_001));

		start();

		await vi.waitFor(() => expect(notices).toHaveLength(1));
		expect(notices[0]).toContain('big.md');
		expect(remote.writes).toBe(0);
	});

	it('keeps changes pending after a failed upload and uploads them on retry', async () => {
		const { vault, remote, errors, outcomes, engine, start } = setup();
		vault.set('a.md', 'alpha');
		vault.set('b.md', 'beta');
		remote.failWith = new Error('offline');

		start();

		await vi.waitFor(() => expect(errors).toHaveLength(1));
		expect(remote.docs.size).toBe(0);
		expect([...outcomes.values()]).toContain('failed');

		remote.failWith = null;
		engine.retry();

		await vi.waitFor(() => expect(remote.docs.size).toBe(2));
		expect(errors).toHaveLength(1);
	});

	it('gives up on a Firestore call after the timeout and retries it later', async () => {
		vi.useFakeTimers();
		const { vault, remote, errors, engine, start } = setup();
		vault.set('a.md', 'alpha');
		remote.hang = true;
		start();
		await vi.waitFor(() => expect(remote.requests).toBe(1));

		await vi.advanceTimersByTimeAsync(REMOTE_TIMEOUT_MS);

		expect(errors).toHaveLength(1);
		remote.hang = false;
		engine.retry();
		await vi.waitFor(() => expect(remote.docs.get('a.md')?.content).toBe('alpha'));
	});
});

describe('SyncEngine downloads', () => {
	it('overwrites an unchanged local note with a newer remote copy without uploading it again', async () => {
		vi.useFakeTimers();
		const { vault, remote, index, start } = setup({ 'a.md': await entry('old', 1) });
		await remote.seed('a.md', 'old');
		vault.set('a.md', 'old');
		start();
		await vi.waitFor(() => expect(remote.listener).not.toBeNull());
		const file = await remote.otherDevice('a.md', 'new', 10);
		const writes = remote.writes;

		remote.emit([file]);
		await vi.advanceTimersByTimeAsync(BATCH_WAIT_MS - 1);
		expect(vault.content('a.md')).toBe('old');
		await vi.advanceTimersByTimeAsync(1);

		await vi.waitFor(() => expect(vault.content('a.md')).toBe('new'));
		expect(index.get('a.md')).toEqual(await entry('new', file.version));
		expect(remote.writes).toBe(writes);
		expect(vault.backups).toHaveLength(0);
	});

	it('creates a note that exists only in Firestore', async () => {
		const { vault, remote, start } = setup();
		const file = await remote.otherDevice('folder/new.md', 'hello', 10);

		start([file]);

		await vi.waitFor(() => expect(vault.content('folder/new.md')).toBe('hello'));
	});

	it('moves an unchanged local note to the trash when another device deleted it', async () => {
		const { vault, remote, index, start } = setup({ 'a.md': await entry('text', 1) });
		await remote.seed('a.md', 'text');
		vault.set('a.md', 'text');
		const file = await remote.otherDevice('a.md', null, 10);

		start([file]);

		await vi.waitFor(() => expect(vault.trashed).toEqual(['a.md']));
		expect(index.get('a.md')).toEqual({ hash: null, version: file.version });
		expect(vault.backups).toHaveLength(0);
	});

	it('keeps a copy of the local edit and takes the remote copy when the remote one is newer', async () => {
		const { vault, remote, notices, start } = setup({ 'a.md': await entry('base', 1) });
		await remote.seed('a.md', 'base');
		vault.set('a.md', 'local edit', 100);
		const file = await remote.otherDevice('a.md', 'remote edit', 200);

		start([file]);

		await vi.waitFor(() => expect(vault.content('a.md')).toBe('remote edit'));
		expect(vault.backups).toEqual([{ path: 'a.md', content: 'local edit' }]);
		expect(notices[0]).toContain('a.md');
		expect(remote.docs.get('a.md')?.content).toBe('remote edit');
	});

	it('uploads the local edit when it is newer than the remote copy', async () => {
		const { vault, remote, index, start } = setup({ 'a.md': await entry('base', 1) });
		await remote.seed('a.md', 'base');
		vault.set('a.md', 'local edit', 300);
		const file = await remote.otherDevice('a.md', 'remote edit', 200);

		start([file]);

		await vi.waitFor(() =>
			expect(remote.docs.get('a.md')).toMatchObject({ content: 'local edit', updatedBy: DEVICE_ID }),
		);
		expect(vault.content('a.md')).toBe('local edit');
		expect(index.get('a.md')).toEqual(await entry('local edit', file.version + 1));
		expect(vault.backups).toHaveLength(0);
	});

	it('removes the note when another device deleted it after the local edit', async () => {
		const { vault, remote, start } = setup({ 'a.md': await entry('base', 1) });
		await remote.seed('a.md', 'base');
		vault.set('a.md', 'local edit', 100);
		const file = await remote.otherDevice('a.md', null, 200);

		start([file]);

		await vi.waitFor(() => expect(vault.trashed).toEqual(['a.md']));
		expect(vault.backups).toEqual([{ path: 'a.md', content: 'local edit' }]);
	});

	it('brings the note back when it was edited after another device deleted it', async () => {
		const { vault, remote, start } = setup({ 'a.md': await entry('base', 1) });
		await remote.seed('a.md', 'base');
		vault.set('a.md', 'local edit', 300);
		const file = await remote.otherDevice('a.md', null, 200);

		start([file]);

		await vi.waitFor(() =>
			expect(remote.docs.get('a.md')).toMatchObject({ deleted: false, content: 'local edit' }),
		);
		expect(vault.trashed).toHaveLength(0);
	});

	it('records a note with the same content on first sync without writing', async () => {
		const { vault, remote, index, start } = setup();
		vault.set('a.md', 'same');
		const file = await remote.otherDevice('a.md', 'same', 10);
		const writes = remote.writes;

		start([file]);

		const expected = await entry('same', file.version);
		await vi.waitFor(() => expect(index.get('a.md')).toEqual(expected));
		expect(remote.writes).toBe(writes);
		expect(vault.backups).toHaveLength(0);
	});

	it('does not overwrite text typed while the remote copy was on its way', async () => {
		const { vault, remote, start } = setup({ 'a.md': await entry('base', 1) });
		await remote.seed('a.md', 'base');
		vault.set('a.md', 'local edit', 100);
		vault.beforeWrite = () => {
			vault.beforeWrite = null;
			vault.set('a.md', 'local edit and more', 300);
		};

		start([await remote.otherDevice('a.md', 'remote edit', 200)]);

		await vi.waitFor(() => expect(remote.docs.get('a.md')?.content).toBe('local edit and more'));
		expect(vault.content('a.md')).toBe('local edit and more');
	});

	it('ignores its own changes when they come back through the listener', async () => {
		const { vault, remote, index, start } = setup();
		vault.set('a.md', 'alpha');
		start();
		await vi.waitFor(() => expect(index.get('a.md')?.version).toBe(1));
		const doc = remote.docs.get('a.md');
		if (!doc) {
			throw new Error('missing doc');
		}

		remote.emit([toFile('a.md', doc)]);
		await new Promise((resolve) => setTimeout(resolve, 10));

		expect(vault.content('a.md')).toBe('alpha');
		expect(vault.files.get('a.md')?.mtime).toBe(1);
	});

	it('renames a local note whose path differs only in letter case', async () => {
		const { vault, remote, start } = setup({ 'Note.md': await entry('text', 1) });
		vault.set('Note.md', 'text');
		const file = await remote.otherDevice('note.md', 'text', 10);

		start([file]);

		await vi.waitFor(() => expect(vault.content('note.md')).toBe('text'));
		expect(vault.files.has('Note.md')).toBe(false);
		expect(vault.backups).toHaveLength(0);
	});

	it('keeps a copy of a different note whose path differs only in letter case before renaming it', async () => {
		const { vault, remote, start } = setup({ 'Note.md': await entry('mine', 1) });
		vault.set('Note.md', 'mine');
		const file = await remote.otherDevice('note.md', 'theirs', 10);

		start([file]);

		await vi.waitFor(() => expect(vault.content('note.md')).toBe('theirs'));
		expect(vault.backups).toEqual([{ path: 'Note.md', content: 'mine' }]);
	});

	it('ignores remote paths outside the syncable notes', async () => {
		const { vault, remote, start } = setup();
		const files = await Promise.all([
			remote.otherDevice('../outside.md', 'x', 10),
			remote.otherDevice('.obsidian/plugins.md', 'x', 10),
			remote.otherDevice('a/./b.md', 'x', 10),
		]);

		start(files);
		await new Promise((resolve) => setTimeout(resolve, 10));

		expect(vault.files.size).toBe(0);
	});

	it('saves the newest server time once every received change is applied', async () => {
		vi.useFakeTimers();
		const { remote, saved, start } = setup({}, 500);
		const file = await remote.otherDevice('a.md', 'hello', 10);

		start([file]);
		await vi.advanceTimersByTimeAsync(2000);

		expect(remote.listenedSince).toEqual([500]);
		expect(last(saved)?.lastSyncedAt).toBe(file.updatedAt);
	});

	it('catches up with remote changes without checking every local note again', async () => {
		const { vault, remote, outcomes, engine, start } = setup();
		vault.set('a.md', 'alpha');
		start();
		await vi.waitFor(() => expect(outcomes.get('a.md')).toBe('uploaded'));
		outcomes.clear();
		const file = await remote.otherDevice('b.md', 'beta', 10);

		engine.catchUp();
		remote.emit([file]);

		await vi.waitFor(() => expect(vault.content('b.md')).toBe('beta'));
		await vi.waitFor(() => expect(engine.remaining()).toBe(0));
		expect([...outcomes.keys()]).toEqual(['b.md']);
	});

	it('restarts the listener from the last sync time when syncing now', async () => {
		vi.useFakeTimers();
		const { remote, engine, start } = setup({}, 500);
		const file = await remote.otherDevice('a.md', 'hello', 10);
		start([file]);
		await vi.advanceTimersByTimeAsync(2000);

		engine.syncNow();

		expect(remote.listenedSince).toEqual([500, file.updatedAt]);
	});
});

describe('SyncEngine status', () => {
	it('stays in error after a listener failure until the listener restarts on the next retry', async () => {
		const { vault, remote, statuses, engine, start } = setup();
		vault.set('a.md', 'alpha');
		start();
		await vi.waitFor(() => expect(last(statuses)).toBe('synced'));

		remote.listener?.onError(new Error('unauthenticated'));
		expect(last(statuses)).toBe('error');
		await remote.otherDevice('c.md', 'gamma', 10);
		expect(remote.listenedSince).toHaveLength(1);

		engine.retry();
		remote.emit();

		expect(remote.listenedSince).toHaveLength(2);
		await vi.waitFor(() => expect(last(statuses)).toBe('synced'));
	});

	it('returns to synced when a download that failed to write succeeds on retry', async () => {
		const { vault, remote, statuses, engine, start } = setup();
		vault.failWrites = new Error('disk full');
		start([await remote.otherDevice('a.md', 'alpha', 10)]);
		await vi.waitFor(() => expect(last(statuses)).toBe('error'));

		vault.failWrites = null;
		engine.retry();

		await vi.waitFor(() => expect(vault.content('a.md')).toBe('alpha'));
		expect(last(statuses)).toBe('synced');
	});

	it('reports syncing until the first snapshot, then synced when idle', async () => {
		const { vault, remote, statuses, engine } = setup();
		vault.set('a.md', 'alpha');

		engine.start();
		expect(statuses).toEqual(['syncing']);
		remote.emit();

		await vi.waitFor(() => expect(last(statuses)).toBe('synced'));
	});

	it('reports pending while a change waits for the debounce', () => {
		vi.useFakeTimers();
		const { statuses, engine, start } = setup();
		start();

		engine.schedule('a.md');

		expect(last(statuses)).toBe('pending');
	});

	it('reports offline while the listener serves from the cache and when the network is down', async () => {
		const { remote, statuses, engine, start } = setup();
		start();
		await vi.waitFor(() => expect(last(statuses)).toBe('synced'));

		remote.emit([], true);
		expect(last(statuses)).toBe('offline');
		remote.emit([], false);
		expect(last(statuses)).toBe('synced');

		engine.setNetworkOnline(false);
		expect(last(statuses)).toBe('offline');
	});

	it('retries the waiting changes when Firestore reconnects after a lost connection', async () => {
		const { vault, remote, statuses, start } = setup();
		vault.set('a.md', 'alpha');
		remote.failWith = new Error('offline');
		start();
		await vi.waitFor(() => expect(last(statuses)).toBe('offline'));

		remote.failWith = null;
		remote.emit([], true);
		remote.emit([], false);

		await vi.waitFor(() => expect(remote.docs.size).toBe(1));
		expect(last(statuses)).toBe('synced');
	});

	it('reports offline after a connection error and error after any other failure', async () => {
		const { vault, remote, statuses, engine, start } = setup();
		vault.set('a.md', 'alpha');
		remote.failWith = new Error('offline');
		start();
		await vi.waitFor(() => expect(last(statuses)).toBe('offline'));

		remote.failWith = new Error('permission-denied');
		engine.syncNow();
		remote.emit();
		await vi.waitFor(() => expect(last(statuses)).toBe('error'));

		remote.failWith = null;
		engine.syncNow();
		remote.emit();
		await vi.waitFor(() => expect(last(statuses)).toBe('synced'));
	});
});

describe('SyncEngine review', () => {
	async function vaultOf(count: number) {
		const entries: Record<string, IndexEntry> = {};
		for (let i = 0; i < count; i++) {
			entries[`n${i}.md`] = await entry(`note ${i}`, 1);
		}
		return entries;
	}

	it('pauses before replacing more than half of the notes and applies them after approval', async () => {
		const entries = await vaultOf(10);
		const { vault, remote, reviews, statuses, engine } = setup(entries);
		for (let i = 0; i < 10; i++) {
			vault.set(`n${i}.md`, `note ${i}`);
			await remote.seed(`n${i}.md`, `note ${i}`);
		}
		const files = await Promise.all(
			[0, 1, 2, 3, 4, 5].map((i) => remote.otherDevice(`n${i}.md`, `changed ${i}`, 10)),
		);

		engine.start();
		remote.emit(files);

		await vi.waitFor(() => expect(reviews).toHaveLength(1));
		expect(reviews[0]).toMatchObject({ replaceLocal: 6, unchanged: 4 });
		expect(last(statuses)).toBe('paused');
		expect(vault.content('n0.md')).toBe('note 0');

		engine.approve();

		await vi.waitFor(() => expect(vault.content('n5.md')).toBe('changed 5'));
		expect(last(statuses)).not.toBe('paused');
	});

	it('pauses before deleting most notes from Firestore after they disappeared locally', async () => {
		const { remote, reviews, start } = setup(await vaultOf(12));

		start();

		await vi.waitFor(() => expect(reviews).toHaveLength(1));
		expect(reviews[0]).toMatchObject({ deleteRemote: 12 });
		expect(remote.writes).toBe(0);
	});

	it('does not pause for vaults with fewer than 10 notes', async () => {
		const { remote, reviews, start } = setup(await vaultOf(9));
		for (let i = 0; i < 9; i++) {
			await remote.seed(`n${i}.md`, `note ${i}`);
		}

		start();

		await vi.waitFor(() => expect([...remote.docs.values()].every((doc) => doc.deleted)).toBe(true));
		expect(reviews).toHaveLength(0);
	});

	it('applies the files from the vault picker without asking again and listens from their newest time', async () => {
		const remote = new FakeRemote();
		const files = await Promise.all(
			Array.from({ length: 12 }, (_, i) => remote.otherDevice(`n${i}.md`, `remote ${i}`, 10)),
		);
		const { vault, reviews, engine } = setup({}, 0, { initialFiles: files, reviewed: true }, remote);
		for (let i = 0; i < 12; i++) {
			vault.set(`n${i}.md`, `local ${i}`, 1);
		}

		engine.start();
		remote.emit();

		await vi.waitFor(() => expect(vault.content('n11.md')).toBe('remote 11'));
		expect(reviews).toHaveLength(0);
		expect(remote.listenedSince).toEqual([Math.max(...files.map((file) => file.updatedAt))]);
	});

	it('pauses for a large batch of changes that arrives over several snapshots', async () => {
		vi.useFakeTimers();
		const entries = await vaultOf(10);
		const { vault, remote, reviews, statuses, start } = setup(entries);
		for (let i = 0; i < 10; i++) {
			vault.set(`n${i}.md`, `note ${i}`);
			await remote.seed(`n${i}.md`, `note ${i}`);
		}
		start();
		await vi.waitFor(() => expect(last(statuses)).toBe('synced'));

		for (let i = 0; i < 7; i++) {
			remote.emit([await remote.otherDevice(`n${i}.md`, null, 10)]);
			await vi.advanceTimersByTimeAsync(BATCH_WAIT_MS / 2);
		}
		await vi.advanceTimersByTimeAsync(BATCH_WAIT_MS);

		await vi.waitFor(() => expect(reviews).toHaveLength(1));
		expect(reviews[0]).toMatchObject({ trashLocal: 7 });
		expect(vault.trashed).toHaveLength(0);
	});

	it('applies changes that keep arriving once the longest wait has passed', async () => {
		vi.useFakeTimers();
		const { vault, remote, start } = setup();
		start();
		const step = BATCH_WAIT_MS / 2;

		for (let i = 0; i < BATCH_MAX_MS / step; i++) {
			expect(vault.content('a.md')).toBeUndefined();
			remote.emit([await remote.otherDevice('a.md', `edit ${i}`, 10 + i)]);
			await vi.advanceTimersByTimeAsync(step);
		}

		expect(vault.content('a.md')).toBe(`edit ${BATCH_MAX_MS / step - 1}`);
	});
});
