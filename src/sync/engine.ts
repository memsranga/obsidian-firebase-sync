import { sha256Hex } from './hash';
import { isSafeRemotePath, isSyncablePath, MAX_NOTE_BYTES } from './paths';
import { countPlan, GUARD_MIN_NOTES, needsReview, planSync, type SyncPlan, snapshotLocal } from './plan';

export interface IndexEntry {
	hash: string | null;
	version: number;
}

export interface FileStat {
	size: number;
	mtime: number;
}

export interface LocalVault {
	configDir: string;
	listPaths(): string[];
	stat(path: string): FileStat | null;
	read(path: string): Promise<string | null>;
	write(path: string, content: string, expected: string | null): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	trash(path: string): Promise<void>;
	backup(path: string, content: string): Promise<string>;
}

export interface RemoteFile {
	path: string;
	content: string;
	hash: string | null;
	version: number;
	deleted: boolean;
	mtime: number;
	updatedBy: string | null;
	updatedAt: number;
}

export type RemoteResult = { kind: 'write' | 'match'; version: number } | { kind: 'remote'; file: RemoteFile };

export interface UploadRequest {
	path: string;
	content: string;
	hash: string;
	size: number;
	mtime: number;
	expectedVersion: number;
}

export interface RemoteListener {
	onFiles(files: RemoteFile[], fromCache: boolean): void;
	onError(error: unknown): void;
}

export interface Remote {
	upload(request: UploadRequest): Promise<RemoteResult>;
	remove(path: string, expectedVersion: number, mtime: number): Promise<RemoteResult>;
	listen(since: number, listener: RemoteListener): () => void;
}

export type SyncStatus = 'syncing' | 'pending' | 'synced' | 'offline' | 'error' | 'paused';

export type FileOutcome =
	| { kind: 'unchanged' | 'uploaded' | 'deleted' | 'skipped' }
	| { kind: 'downloaded' | 'trashed'; backupPath: string | null }
	| { kind: 'failed'; error: unknown };

export interface SyncState {
	index: Record<string, IndexEntry>;
	lastSyncedAt: number;
}

export interface SyncEngineOptions {
	vault: LocalVault;
	remote: Remote;
	deviceId: string;
	index: Map<string, IndexEntry>;
	lastSyncedAt: number;
	initialFiles?: RemoteFile[];
	reviewed?: boolean;
	onReview(plan: SyncPlan): void;
	onFile?(path: string, outcome: FileOutcome): void;
	save(state: SyncState): void;
	notify(message: string): void;
	onError(error: unknown): void;
	onStatus(status: SyncStatus): void;
	isConnectionError(error: unknown): boolean;
	now?: () => number;
}

interface LocalFile {
	content: string;
	hash: string;
	size: number;
	mtime: number;
}

export class LocalChangedError extends Error {
	constructor(path: string) {
		super(`${path} changed while Firebase Sync was writing it.`);
	}
}

export const DEBOUNCE_MS = 2000;
export const BATCH_WAIT_MS = 2000;
export const BATCH_MAX_MS = 10_000;
export const SAVE_DELAY_MS = 1000;
export const REMOTE_TIMEOUT_MS = 60_000;
const MAX_CONCURRENT = 8;

export class SyncEngine {
	private readonly dirty = new Set<string>();
	private readonly pending = new Set<string>();
	private readonly running = new Set<string>();
	private readonly incoming = new Map<string, RemoteFile>();
	private readonly applying = new Set<string>();
	private readonly timers = new Map<string, number>();
	private readonly deletedAt = new Map<string, number>();
	private readonly warnedLarge = new Set<string>();
	private saveTimer: number | undefined;
	private batchTimer: number | undefined;
	private batchDeadline: number | undefined;
	private unsubscribe: (() => void) | null = null;
	private lastSyncedAt: number;
	private newestSeen: number;
	private ready = false;
	private holding = true;
	private awaitingReview = false;
	private skipNextReview: boolean;
	private paused = false;
	private stopped = false;
	private networkOnline = true;
	private listenerOffline = false;
	private listenerFailed = false;
	private failure: 'none' | 'offline' | 'error' = 'none';
	private status: SyncStatus | null = null;

	constructor(private readonly options: SyncEngineOptions) {
		this.lastSyncedAt = options.lastSyncedAt;
		this.newestSeen = options.lastSyncedAt;
		this.skipNextReview = options.reviewed ?? false;
	}

	start(): void {
		for (const file of sortTombstonesFirst(this.options.initialFiles ?? [])) {
			this.receive(file);
		}
		this.listen(this.newestSeen);
	}

	syncNow(): void {
		this.restart(true);
	}

	catchUp(): void {
		this.restart(false);
	}

	approve(): void {
		if (this.stopped || !this.awaitingReview) {
			return;
		}
		this.awaitingReview = false;
		this.holding = false;
		this.pump();
	}

	setNetworkOnline(online: boolean): void {
		this.networkOnline = online;
		if (online) {
			this.retry();
		} else {
			this.emitStatus();
		}
	}

	schedule(path: string): void {
		if (this.stopped) {
			return;
		}
		if (this.options.vault.stat(path)) {
			this.deletedAt.delete(path);
		} else if (!this.deletedAt.has(path)) {
			this.deletedAt.set(path, this.now());
		}
		window.clearTimeout(this.timers.get(path));
		this.timers.set(
			path,
			window.setTimeout(() => {
				this.timers.delete(path);
				this.dirty.add(path);
				this.retry();
			}, DEBOUNCE_MS),
		);
		this.emitStatus();
	}

	scheduleFolder(folderPath: string): void {
		const prefix = `${folderPath}/`;
		for (const path of this.options.index.keys()) {
			if (path.startsWith(prefix)) {
				this.schedule(path);
			}
		}
	}

	retry(): void {
		if (this.stopped) {
			return;
		}
		if (this.listenerFailed) {
			this.listen(this.lastSyncedAt);
		}
		this.paused = false;
		for (const path of this.pending) {
			this.dirty.add(path);
		}
		this.pending.clear();
		this.pump();
	}

	synced(): number {
		let live = 0;
		for (const entry of this.options.index.values()) {
			if (entry.hash !== null) {
				live++;
			}
		}
		return live;
	}

	remaining(): number {
		return new Set([...this.dirty, ...this.running, ...this.pending]).size;
	}

	stop(): void {
		this.stopped = true;
		this.unsubscribe?.();
		this.unsubscribe = null;
		for (const timer of this.timers.values()) {
			window.clearTimeout(timer);
		}
		this.timers.clear();
		this.clearBatch();
		if (this.saveTimer !== undefined) {
			window.clearTimeout(this.saveTimer);
			this.save();
		}
	}

	private restart(scanLocal: boolean): void {
		if (this.stopped) {
			return;
		}
		this.failure = 'none';
		this.awaitingReview = false;
		this.listen(this.lastSyncedAt, scanLocal);
		this.retry();
	}

	private listen(since: number, scanLocal = true): void {
		this.unsubscribe?.();
		this.clearBatch();
		this.listenerFailed = false;
		this.holding = true;
		let first = true;
		const begin = () => {
			first = false;
			this.ready = true;
			if (scanLocal) {
				this.scanLocal();
			}
			void this.review([...this.dirty, ...this.pending, ...this.incoming.keys()]);
		};
		this.unsubscribe = this.options.remote.listen(since, {
			onFiles: (files, fromCache) => {
				if (this.stopped) {
					return;
				}
				this.listenerOffline = fromCache;
				const reconnected = !fromCache && this.failure === 'offline' && this.paused;
				if (!fromCache && (this.failure === 'offline' || !this.paused)) {
					this.failure = 'none';
				}
				let queued = false;
				for (const file of sortTombstonesFirst(files)) {
					queued = this.receive(file) || queued;
				}
				if (first) {
					begin();
				} else if (queued && (this.batchDeadline !== undefined || !this.holding)) {
					this.collect();
				} else {
					this.pump();
				}
				if (reconnected) {
					this.retry();
				}
			},
			onError: (error) => {
				if (this.stopped) {
					return;
				}
				this.listenerFailed = true;
				this.fail(error);
				if (first) {
					begin();
				} else {
					this.pump();
				}
			},
		});
		this.emitStatus();
	}

	private async review(paths: string[]): Promise<void> {
		this.emitStatus();
		const total = this.totalNotes();
		if (this.skipNextReview || total < GUARD_MIN_NOTES) {
			this.skipNextReview = false;
			this.release();
			return;
		}
		try {
			const { vault, index, deviceId } = this.options;
			const plan = planSync({
				local: await snapshotLocal(vault, paths),
				remote: this.incoming,
				index,
				deviceId,
				now: this.now(),
				remoteIsComplete: false,
				paths,
			});
			if (this.stopped) {
				return;
			}
			if (needsReview(countPlan(plan), total)) {
				this.awaitingReview = true;
				this.emitStatus();
				this.options.onReview(plan);
				return;
			}
		} catch (error) {
			this.fail(error);
		}
		this.release();
	}

	private collect(): void {
		this.holding = true;
		window.clearTimeout(this.batchTimer);
		this.batchTimer = window.setTimeout(() => this.endBatch(), BATCH_WAIT_MS);
		this.batchDeadline ??= window.setTimeout(() => this.endBatch(), BATCH_MAX_MS);
		this.emitStatus();
	}

	private endBatch(): void {
		this.clearBatch();
		const paths = [...this.incoming.keys()];
		if (paths.length * 2 > this.totalNotes()) {
			void this.review(paths);
		} else {
			this.release();
		}
	}

	private clearBatch(): void {
		window.clearTimeout(this.batchTimer);
		window.clearTimeout(this.batchDeadline);
		this.batchTimer = undefined;
		this.batchDeadline = undefined;
	}

	private release(): void {
		this.holding = false;
		this.pump();
	}

	private totalNotes(): number {
		return Math.max(this.synced(), this.options.vault.listPaths().length);
	}

	private receive(file: RemoteFile): boolean {
		this.newestSeen = Math.max(this.newestSeen, file.updatedAt);
		if (!isSafeRemotePath(file.path, this.options.vault.configDir)) {
			return false;
		}
		const entry = this.options.index.get(file.path);
		if (entry && entry.version >= file.version) {
			return false;
		}
		const queued = this.incoming.get(file.path);
		if (!queued || queued.version < file.version) {
			this.incoming.set(file.path, file);
		}
		this.dirty.add(file.path);
		return true;
	}

	private scanLocal(): void {
		for (const path of this.options.vault.listPaths()) {
			this.dirty.add(path);
		}
		for (const [path, entry] of this.options.index) {
			if (entry.hash !== null) {
				this.dirty.add(path);
			}
		}
	}

	private pump(): void {
		if (this.stopped) {
			return;
		}
		if (this.holding) {
			this.emitStatus();
			return;
		}
		for (const path of this.dirty) {
			if (this.paused) {
				this.pending.add(path);
				this.dirty.delete(path);
			} else if (this.running.size >= MAX_CONCURRENT) {
				break;
			} else if (!this.running.has(path)) {
				this.dirty.delete(path);
				void this.run(path);
			}
		}
		this.advanceLastSynced();
		this.emitStatus();
	}

	private async run(path: string): Promise<void> {
		this.running.add(path);
		this.emitStatus();
		let outcome: FileOutcome | null = null;
		try {
			const result = await this.reconcile(path);
			outcome = result.outcome;
			if (!this.paused && (result.contacted || this.failure === 'error')) {
				this.failure = 'none';
			}
		} catch (error) {
			if (error instanceof LocalChangedError) {
				this.dirty.add(path);
				return;
			}
			this.pending.add(path);
			outcome = { kind: 'failed', error };
			if (!this.paused && !this.stopped) {
				this.paused = true;
				this.fail(error);
			}
		} finally {
			this.running.delete(path);
			if (outcome) {
				this.report(path, outcome);
			}
			this.pump();
		}
	}

	private report(path: string, outcome: FileOutcome): void {
		if (!this.stopped) {
			this.options.onFile?.(path, outcome);
		}
	}

	private fail(error: unknown): void {
		this.failure = this.options.isConnectionError(error) ? 'offline' : 'error';
		this.options.onError(error);
	}

	private async reconcile(path: string): Promise<{ outcome: FileOutcome; contacted: boolean }> {
		const { remote, index } = this.options;
		const entry = index.get(path);
		const incoming = this.takeIncoming(path, entry);
		try {
			const local = await this.readLocal(path);
			if (local === 'skip') {
				return { outcome: { kind: 'skipped' }, contacted: false };
			}
			const localHash = local?.hash ?? null;
			const localChanged = localHash !== (entry?.hash ?? null);

			if (incoming) {
				if (!localChanged) {
					return { outcome: await this.apply(incoming, local, false), contacted: false };
				}
				if ((incoming.deleted ? null : incoming.hash) === localHash) {
					this.record(path, localHash, incoming.version);
					return { outcome: { kind: 'unchanged' }, contacted: false };
				}
			}
			if (!localChanged) {
				return { outcome: { kind: 'unchanged' }, contacted: false };
			}

			const expectedVersion = entry?.version ?? 0;
			const result = local
				? await withTimeout(
						remote.upload({
							path,
							content: local.content,
							hash: local.hash,
							size: local.size,
							mtime: local.mtime,
							expectedVersion,
						}),
					)
				: await withTimeout(remote.remove(path, expectedVersion, this.deletedAt.get(path) ?? this.now()));
			this.deletedAt.delete(path);
			if (result.kind === 'remote') {
				return { outcome: await this.apply(result.file, local, true), contacted: true };
			}
			this.record(path, localHash, result.version);
			if (result.kind === 'match') {
				return { outcome: { kind: 'unchanged' }, contacted: true };
			}
			return { outcome: { kind: local ? 'uploaded' : 'deleted' }, contacted: true };
		} catch (error) {
			if (incoming && !this.incoming.has(path)) {
				this.incoming.set(path, incoming);
			}
			throw error;
		} finally {
			this.applying.delete(path);
		}
	}

	private takeIncoming(path: string, entry: IndexEntry | undefined): RemoteFile | undefined {
		const file = this.incoming.get(path);
		this.incoming.delete(path);
		if (!file || (entry && entry.version >= file.version)) {
			return undefined;
		}
		this.applying.add(path);
		return file;
	}

	private async apply(file: RemoteFile, local: LocalFile | null, localChanged: boolean): Promise<FileOutcome> {
		const { vault, index } = this.options;
		if (this.stopped) {
			return { kind: 'unchanged' };
		}
		const backupPath = localChanged && local ? await vault.backup(file.path, local.content) : null;
		const previous = index.get(file.path);
		this.record(file.path, file.deleted ? null : file.hash, file.version);
		try {
			if (file.deleted) {
				if (local) {
					await vault.trash(file.path);
				}
			} else {
				const expected = local ? local.content : await this.adoptCaseVariant(file);
				await vault.write(file.path, file.content, expected);
			}
		} catch (error) {
			if (previous) {
				index.set(file.path, previous);
			} else {
				index.delete(file.path);
			}
			this.scheduleSave();
			throw error;
		}
		if (backupPath) {
			this.options.notify(
				`Firebase Sync replaced ${file.path} with a newer copy from another device. Your copy is in ${backupPath}.`,
			);
		}
		if (file.deleted) {
			return local ? { kind: 'trashed', backupPath } : { kind: 'unchanged' };
		}
		return { kind: 'downloaded', backupPath };
	}

	private async adoptCaseVariant(file: RemoteFile): Promise<string | null> {
		const { vault } = this.options;
		const lower = file.path.toLowerCase();
		const match = vault.listPaths().find((other) => other !== file.path && other.toLowerCase() === lower);
		if (!match) {
			return null;
		}
		const content = await vault.read(match);
		if (content !== null && (await sha256Hex(content)) !== file.hash) {
			const backupPath = await vault.backup(match, content);
			this.options.notify(
				`Firebase Sync renamed ${match} to ${file.path}. Your previous copy is in ${backupPath}.`,
			);
		}
		await vault.rename(match, file.path);
		return content;
	}

	private async readLocal(path: string): Promise<LocalFile | null | 'skip'> {
		const { vault } = this.options;
		const stat = isSyncablePath(path, vault.configDir) ? vault.stat(path) : null;
		if (!stat) {
			return null;
		}
		if (stat.size > MAX_NOTE_BYTES) {
			if (!this.warnedLarge.has(path)) {
				this.warnedLarge.add(path);
				this.options.notify(`Firebase Sync skipped ${path} because it is larger than 1 MB.`);
			}
			return 'skip';
		}
		const content = await vault.read(path);
		if (content === null) {
			return null;
		}
		return { content, hash: await sha256Hex(content), size: stat.size, mtime: stat.mtime };
	}

	private record(path: string, hash: string | null, version: number): void {
		if (this.stopped) {
			return;
		}
		this.options.index.set(path, { hash, version });
		this.scheduleSave();
	}

	private advanceLastSynced(): void {
		if (this.incoming.size === 0 && this.applying.size === 0 && this.newestSeen > this.lastSyncedAt) {
			this.lastSyncedAt = this.newestSeen;
			this.scheduleSave();
		}
	}

	private scheduleSave(): void {
		if (!this.stopped) {
			this.saveTimer ??= window.setTimeout(() => this.save(), SAVE_DELAY_MS);
		}
	}

	private save(): void {
		this.saveTimer = undefined;
		this.options.save({ index: Object.fromEntries(this.options.index), lastSyncedAt: this.lastSyncedAt });
	}

	private emitStatus(): void {
		if (this.stopped) {
			return;
		}
		let status: SyncStatus;
		if (!this.networkOnline || this.listenerOffline || this.failure === 'offline') {
			status = 'offline';
		} else if (this.failure === 'error' || this.listenerFailed) {
			status = 'error';
		} else if (this.awaitingReview) {
			status = 'paused';
		} else if (!this.ready || this.holding || this.running.size > 0 || this.dirty.size > 0) {
			status = 'syncing';
		} else if (this.timers.size > 0 || this.pending.size > 0 || this.incoming.size > 0) {
			status = 'pending';
		} else {
			status = 'synced';
		}
		if (status !== this.status) {
			this.status = status;
			this.options.onStatus(status);
		}
	}

	private now(): number {
		return this.options.now?.() ?? Date.now();
	}
}

function withTimeout<T>(promise: Promise<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		const timer = window.setTimeout(
			() => reject(new Error('Firestore did not respond within 60 seconds.')),
			REMOTE_TIMEOUT_MS,
		);
		promise.then(
			(value) => {
				window.clearTimeout(timer);
				resolve(value);
			},
			(error: unknown) => {
				window.clearTimeout(timer);
				reject(error instanceof Error ? error : new Error(String(error)));
			},
		);
	});
}

function sortTombstonesFirst(files: RemoteFile[]): RemoteFile[] {
	return [...files].sort((a, b) => Number(b.deleted) - Number(a.deleted));
}
