import { decideDelete, decideUpload, type RemoteState } from './decide';
import type { IndexEntry, LocalVault, RemoteFile } from './engine';
import { sha256Hex } from './hash';
import { isSyncablePath, MAX_NOTE_BYTES } from './paths';

export interface LocalNote {
	hash: string;
	mtime: number;
}

export interface PlanCounts {
	download: number;
	replaceLocal: number;
	trashLocal: number;
	upload: number;
	replaceRemote: number;
	deleteRemote: number;
	unchanged: number;
}

export type PlanKind = keyof PlanCounts;

export type SyncPlan = Record<PlanKind, string[]>;

export interface LocalSnapshot {
	notes: Map<string, LocalNote>;
	skipped: Set<string>;
}

export interface PlanInput {
	local: LocalSnapshot;
	remote: Map<string, RemoteFile>;
	index: Map<string, IndexEntry>;
	deviceId: string;
	now: number;
	remoteIsComplete: boolean;
	paths?: Iterable<string>;
}

export const GUARD_MIN_NOTES = 10;

export function emptyCounts(): PlanCounts {
	return { download: 0, replaceLocal: 0, trashLocal: 0, upload: 0, replaceRemote: 0, deleteRemote: 0, unchanged: 0 };
}

export function countPlan(plan: SyncPlan): PlanCounts {
	return {
		download: plan.download.length,
		replaceLocal: plan.replaceLocal.length,
		trashLocal: plan.trashLocal.length,
		upload: plan.upload.length,
		replaceRemote: plan.replaceRemote.length,
		deleteRemote: plan.deleteRemote.length,
		unchanged: plan.unchanged.length,
	};
}

export function destructiveCount(counts: PlanCounts): number {
	return counts.replaceLocal + counts.trashLocal + counts.replaceRemote + counts.deleteRemote;
}

export function needsReview(counts: PlanCounts, totalNotes: number): boolean {
	return totalNotes >= GUARD_MIN_NOTES && destructiveCount(counts) * 2 > totalNotes;
}

export function planSync(input: PlanInput): SyncPlan {
	const { local, remote, index } = input;
	const plan: SyncPlan = {
		download: [],
		replaceLocal: [],
		trashLocal: [],
		upload: [],
		replaceRemote: [],
		deleteRemote: [],
		unchanged: [],
	};
	const paths = new Set<string>(input.paths ?? [...local.notes.keys(), ...remote.keys()]);
	if (!input.paths) {
		for (const [path, entry] of index) {
			if (entry.hash !== null) {
				paths.add(path);
			}
		}
	}
	for (const path of paths) {
		if (!local.skipped.has(path)) {
			plan[planPath(input, local.notes.get(path) ?? null, remote.get(path) ?? null, index.get(path))].push(path);
		}
	}
	return plan;
}

function planPath(
	input: PlanInput,
	local: LocalNote | null,
	remote: RemoteFile | null,
	entry: IndexEntry | undefined,
): PlanKind {
	const localHash = local?.hash ?? null;
	const localChanged = localHash !== (entry?.hash ?? null);
	const expectedVersion = entry?.version ?? 0;

	if (remote && remote.version > expectedVersion) {
		const remoteHash = remote.deleted ? null : remote.hash;
		if (remoteHash === localHash) {
			return 'unchanged';
		}
		if (!localChanged) {
			if (remote.deleted) {
				return 'trashLocal';
			}
			return local ? 'replaceLocal' : 'download';
		}
		const state = toState(remote);
		if (local) {
			const decision = decideUpload(state, expectedVersion, local.hash, input.deviceId, local.mtime);
			if (decision.kind === 'match') {
				return 'unchanged';
			}
			if (decision.kind === 'write') {
				return remote.deleted ? 'upload' : 'replaceRemote';
			}
			return remote.deleted ? 'trashLocal' : 'replaceLocal';
		}
		const decision = decideDelete(state, expectedVersion, input.deviceId, input.now);
		if (decision.kind === 'write') {
			return 'deleteRemote';
		}
		return decision.kind === 'remote' ? 'download' : 'unchanged';
	}

	if (!localChanged) {
		return 'unchanged';
	}
	if (!local) {
		return 'deleteRemote';
	}
	const remoteIsLive = remote ? !remote.deleted : !input.remoteIsComplete && entry?.hash != null;
	return remoteIsLive ? 'replaceRemote' : 'upload';
}

function toState(file: RemoteFile): RemoteState {
	return {
		version: file.version,
		hash: file.hash,
		deleted: file.deleted,
		updatedBy: file.updatedBy,
		mtime: file.mtime,
	};
}

export function keepEntriesInRemote(index: Map<string, IndexEntry>, files: RemoteFile[]): Map<string, IndexEntry> {
	const known = new Set(files.map((file) => file.path));
	return new Map([...index].filter(([path]) => known.has(path)));
}

export async function snapshotLocal(vault: LocalVault, paths: Iterable<string>): Promise<LocalSnapshot> {
	const notes = new Map<string, LocalNote>();
	const skipped = new Set<string>();
	for (const path of paths) {
		const stat = isSyncablePath(path, vault.configDir) ? vault.stat(path) : null;
		if (!stat) {
			continue;
		}
		if (stat.size > MAX_NOTE_BYTES) {
			skipped.add(path);
			continue;
		}
		const content = await vault.read(path);
		if (content !== null) {
			notes.set(path, { hash: await sha256Hex(content), mtime: stat.mtime });
		}
	}
	return { notes, skipped };
}
