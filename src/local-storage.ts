import type { App } from 'obsidian';
import type { IndexEntry } from './sync/engine';

const PREFIX = 'firebase-sync-';

export interface IndexScope {
	projectId: string;
	uid: string;
	vaultId: string;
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

	loadIndex(scope: IndexScope): Map<string, IndexEntry> {
		const stored = this.app.loadLocalStorage(indexKey(scope)) as Record<string, IndexEntry> | null;
		return new Map(Object.entries(stored ?? {}));
	}

	saveIndex(scope: IndexScope, entries: Record<string, IndexEntry>): void {
		this.app.saveLocalStorage(indexKey(scope), entries);
	}
}

function indexKey({ projectId, uid, vaultId }: IndexScope): string {
	return `${PREFIX}index:${projectId}:${uid}:${vaultId}`;
}
