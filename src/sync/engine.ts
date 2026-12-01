import type { Decision } from './decide';
import { sha256Hex } from './hash';
import { isSyncablePath, MAX_NOTE_BYTES } from './paths';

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
}

export interface UploadRequest {
	path: string;
	content: string;
	hash: string;
	size: number;
	mtime: number;
	expectedVersion: number;
}

export interface Remote {
	upload(request: UploadRequest): Promise<Decision>;
	remove(path: string, expectedVersion: number): Promise<Decision>;
}

export interface SyncEngineOptions {
	vault: LocalVault;
	remote: Remote;
	index: Map<string, IndexEntry>;
	saveIndex(entries: Record<string, IndexEntry>): void;
	notify(message: string): void;
	onError(error: unknown): void;
}

export const DEBOUNCE_MS = 2000;
export const SAVE_DELAY_MS = 1000;
export const REMOTE_TIMEOUT_MS = 60_000;
const MAX_CONCURRENT = 8;

export class SyncEngine {
	private readonly dirty = new Set<string>();
	private readonly pending = new Set<string>();
	private readonly running = new Set<string>();
	private readonly timers = new Map<string, number>();
	private readonly warnedLarge = new Set<string>();
	private saveTimer: number | undefined;
	private paused = false;
	private stopped = false;

	constructor(private readonly options: SyncEngineOptions) {}

	start(): void {
		for (const path of this.options.vault.listPaths()) {
			this.dirty.add(path);
		}
		for (const [path, entry] of this.options.index) {
			if (entry.hash !== null) {
				this.dirty.add(path);
			}
		}
		this.pump();
	}

	schedule(path: string): void {
		if (this.stopped) {
			return;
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
		this.paused = false;
		for (const path of this.pending) {
			this.dirty.add(path);
		}
		this.pending.clear();
		this.pump();
	}

	stop(): void {
		this.stopped = true;
		for (const timer of this.timers.values()) {
			window.clearTimeout(timer);
		}
		this.timers.clear();
		if (this.saveTimer !== undefined) {
			window.clearTimeout(this.saveTimer);
			this.saveIndex();
		}
	}

	private pump(): void {
		if (this.stopped) {
			return;
		}
		for (const path of this.dirty) {
			if (this.paused) {
				this.pending.add(path);
				this.dirty.delete(path);
			} else if (this.running.size >= MAX_CONCURRENT) {
				return;
			} else if (!this.running.has(path)) {
				this.dirty.delete(path);
				void this.run(path);
			}
		}
	}

	private async run(path: string): Promise<void> {
		this.running.add(path);
		try {
			await this.reconcile(path);
		} catch (error) {
			this.pending.add(path);
			if (!this.paused && !this.stopped) {
				this.paused = true;
				this.options.onError(error);
			}
		} finally {
			this.running.delete(path);
			this.pump();
		}
	}

	private async reconcile(path: string): Promise<void> {
		const { vault, remote, index } = this.options;
		const entry = index.get(path);
		const expectedVersion = entry?.version ?? 0;
		const stat = isSyncablePath(path, vault.configDir) ? vault.stat(path) : null;

		if (!stat) {
			if (entry && entry.hash !== null) {
				this.record(path, null, await withTimeout(remote.remove(path, expectedVersion)));
			}
			return;
		}

		if (stat.size > MAX_NOTE_BYTES) {
			if (!this.warnedLarge.has(path)) {
				this.warnedLarge.add(path);
				this.options.notify(`Firebase Sync skipped ${path} because it is larger than 1 MB.`);
			}
			return;
		}

		const content = await vault.read(path);
		if (content === null) {
			return;
		}
		const hash = await sha256Hex(content);
		if (entry?.hash === hash) {
			return;
		}
		const decision = await withTimeout(
			remote.upload({ path, content, hash, size: stat.size, mtime: stat.mtime, expectedVersion }),
		);
		this.record(path, hash, decision);
	}

	private record(path: string, hash: string | null, decision: Decision): void {
		if (this.stopped) {
			return;
		}
		if (decision.kind === 'conflict') {
			this.options.notify(
				`Firebase Sync skipped ${path} because its copy in Firestore changed after the last upload.`,
			);
			return;
		}
		this.options.index.set(path, { hash, version: decision.version });
		this.saveTimer ??= window.setTimeout(() => this.saveIndex(), SAVE_DELAY_MS);
	}

	private saveIndex(): void {
		this.saveTimer = undefined;
		this.options.saveIndex(Object.fromEntries(this.options.index));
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
