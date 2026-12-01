import type { App } from 'obsidian';
import type { IndexEntry, SyncState } from './sync/engine';

const PREFIX = 'firebase-sync-';

export interface IndexScope {
	projectId: string;
	uid: string;
	vaultId: string;
}

export interface LoadedState {
	index: Map<string, IndexEntry>;
	lastSyncedAt: number;
}

export class DeviceLocalStorage {
	constructor(private readonly app: App) {}

	deviceId(): string {
		const key = `${PREFIX}device-id`;
		const stored = this.app.loadLocalStorage(key) as string | null;
		if (stored) {
			return stored;
		}
		const id = crypto.randomUUID();
		this.app.saveLocalStorage(key, id);
		return id;
	}

	loadState(scope: IndexScope): LoadedState {
		const index = this.app.loadLocalStorage(scopedKey('index', scope)) as Record<string, IndexEntry> | null;
		const lastSyncedAt = this.app.loadLocalStorage(scopedKey('last-synced', scope)) as number | null;
		return { index: new Map(Object.entries(index ?? {})), lastSyncedAt: lastSyncedAt ?? 0 };
	}

	saveState(scope: IndexScope, state: SyncState): void {
		this.app.saveLocalStorage(scopedKey('index', scope), state.index);
		this.app.saveLocalStorage(scopedKey('last-synced', scope), state.lastSyncedAt);
	}
}

function scopedKey(name: string, { projectId, uid, vaultId }: IndexScope): string {
	return `${PREFIX}${name}:${projectId}:${uid}:${vaultId}`;
}
