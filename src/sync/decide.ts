export interface RemoteState {
	version: number;
	hash: string | null;
	deleted: boolean;
	updatedBy: string | null;
}

export type Decision = { kind: 'write'; version: number } | { kind: 'match'; version: number } | { kind: 'conflict' };

export function decideUpload(
	remote: RemoteState | null,
	expectedVersion: number,
	hash: string,
	deviceId: string,
): Decision {
	if (remote && !remote.deleted && remote.hash === hash) {
		return { kind: 'match', version: remote.version };
	}
	const current = remote?.version ?? 0;
	if (current !== expectedVersion && remote?.updatedBy !== deviceId) {
		return { kind: 'conflict' };
	}
	return { kind: 'write', version: current + 1 };
}

export function decideDelete(remote: RemoteState | null, expectedVersion: number, deviceId: string): Decision {
	if (!remote || remote.deleted) {
		return { kind: 'match', version: remote?.version ?? 0 };
	}
	if (remote.version !== expectedVersion && remote.updatedBy !== deviceId) {
		return { kind: 'conflict' };
	}
	return { kind: 'write', version: remote.version + 1 };
}
