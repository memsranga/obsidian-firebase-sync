export interface RemoteState {
	version: number;
	hash: string | null;
	deleted: boolean;
	updatedBy: string | null;
	mtime: number;
}

export type Decision = { kind: 'write'; version: number } | { kind: 'match'; version: number } | { kind: 'remote' };

export function decideUpload(
	remote: RemoteState | null,
	expectedVersion: number,
	hash: string,
	deviceId: string,
	mtime: number,
): Decision {
	if (remote && !remote.deleted && remote.hash === hash) {
		return { kind: 'match', version: remote.version };
	}
	if (!remote || canOverwrite(remote, expectedVersion, deviceId, mtime)) {
		return { kind: 'write', version: (remote?.version ?? 0) + 1 };
	}
	return { kind: 'remote' };
}

export function decideDelete(
	remote: RemoteState | null,
	expectedVersion: number,
	deviceId: string,
	mtime: number,
): Decision {
	if (!remote || remote.deleted) {
		return { kind: 'match', version: remote?.version ?? 0 };
	}
	if (canOverwrite(remote, expectedVersion, deviceId, mtime)) {
		return { kind: 'write', version: remote.version + 1 };
	}
	return { kind: 'remote' };
}

function canOverwrite(remote: RemoteState, expectedVersion: number, deviceId: string, mtime: number): boolean {
	return remote.version === expectedVersion || remote.updatedBy === deviceId || mtime > remote.mtime;
}
