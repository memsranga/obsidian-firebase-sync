import type { FileOutcome, SyncStatus } from './engine';

export interface ActivityEntry {
	path: string;
	outcome: FileOutcome;
}

export const MAX_LOG_ENTRIES = 200;

export class SyncActivity {
	status: SyncStatus | null = null;
	error: string | null = null;
	done = 0;
	remaining = 0;
	readonly downloaded = new Set<string>();
	readonly uploaded = new Set<string>();
	readonly deleted = new Set<string>();
	readonly skipped = new Set<string>();
	readonly log: ActivityEntry[] = [];
	private readonly listeners = new Set<() => void>();

	reset(): void {
		this.error = null;
		this.done = 0;
		this.remaining = 0;
		this.downloaded.clear();
		this.uploaded.clear();
		this.deleted.clear();
		this.skipped.clear();
		this.log.length = 0;
		this.changed();
	}

	clear(): void {
		this.status = null;
		this.reset();
	}

	record(path: string, outcome: FileOutcome, remaining: number): void {
		this.done++;
		this.remaining = remaining;
		const kind = outcome.kind === 'trashed' ? 'deleted' : outcome.kind;
		if (kind === 'downloaded' || kind === 'uploaded' || kind === 'deleted' || kind === 'skipped') {
			this[kind].add(path);
		}
		if (kind !== 'unchanged') {
			this.log.push({ path, outcome });
			if (this.log.length > MAX_LOG_ENTRIES) {
				this.log.shift();
			}
		}
		this.changed();
	}

	setStatus(status: SyncStatus, remaining: number): void {
		this.status = status;
		this.remaining = remaining;
		if (status === 'synced') {
			this.error = null;
		}
		this.changed();
	}

	setError(message: string): void {
		this.error = message;
		this.changed();
	}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	private changed(): void {
		for (const listener of this.listeners) {
			listener();
		}
	}
}
