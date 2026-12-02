import { describe, expect, it } from 'vitest';
import type { IndexEntry, RemoteFile } from '../src/sync/engine';
import {
	countPlan,
	emptyCounts,
	keepEntriesInRemote,
	type LocalNote,
	needsReview,
	type PlanCounts,
	planSync,
} from '../src/sync/plan';

const ME = 'device-1';
const OTHER = 'device-2';

function remoteFile(path: string, fields: Partial<RemoteFile>): RemoteFile {
	return {
		path,
		content: '',
		hash: 'h-remote',
		version: 2,
		deleted: false,
		mtime: 100,
		updatedBy: OTHER,
		updatedAt: 1,
		...fields,
	};
}

function plan(options: {
	local?: Record<string, LocalNote>;
	remote?: RemoteFile[];
	index?: Record<string, IndexEntry>;
	skipped?: string[];
	remoteIsComplete?: boolean;
}): PlanCounts {
	return countPlan(
		planSync({
			local: { notes: new Map(Object.entries(options.local ?? {})), skipped: new Set(options.skipped ?? []) },
			remote: new Map((options.remote ?? []).map((file) => [file.path, file])),
			index: new Map(Object.entries(options.index ?? {})),
			deviceId: ME,
			now: 1000,
			remoteIsComplete: options.remoteIsComplete ?? true,
		}),
	);
}

function counts(fields: Partial<PlanCounts>): PlanCounts {
	return { ...emptyCounts(), ...fields };
}

describe('planSync on a device connecting for the first time', () => {
	it('downloads remote notes, uploads local notes and matches identical ones', () => {
		expect(
			plan({
				local: { 'local.md': { hash: 'h1', mtime: 1 }, 'same.md': { hash: 'h-remote', mtime: 1 } },
				remote: [remoteFile('remote.md', {}), remoteFile('same.md', {})],
			}),
		).toEqual(counts({ download: 1, upload: 1, unchanged: 1 }));
	});

	it('lets the later copy win when both sides have different content', () => {
		expect(
			plan({
				local: { 'older.md': { hash: 'h1', mtime: 50 }, 'newer.md': { hash: 'h1', mtime: 150 } },
				remote: [remoteFile('older.md', { mtime: 100 }), remoteFile('newer.md', { mtime: 100 })],
			}),
		).toEqual(counts({ replaceLocal: 1, replaceRemote: 1 }));
	});

	it('compares a local note with a remote tombstone by time', () => {
		expect(
			plan({
				local: { 'deleted-later.md': { hash: 'h1', mtime: 50 }, 'edited-later.md': { hash: 'h1', mtime: 150 } },
				remote: [
					remoteFile('deleted-later.md', { deleted: true, hash: null, mtime: 100 }),
					remoteFile('edited-later.md', { deleted: true, hash: null, mtime: 100 }),
				],
			}),
		).toEqual(counts({ trashLocal: 1, upload: 1 }));
	});
});

describe('planSync note names', () => {
	it('lists the path of each note under what will happen to it', () => {
		const result = planSync({
			local: { notes: new Map([['mine.md', { hash: 'h1', mtime: 1 }]]), skipped: new Set() },
			remote: new Map([['theirs.md', remoteFile('theirs.md', {})]]),
			index: new Map(),
			deviceId: ME,
			now: 1000,
			remoteIsComplete: true,
		});

		expect(result).toMatchObject({ download: ['theirs.md'], upload: ['mine.md'], unchanged: [] });
	});
});

describe('planSync on a device that already syncs the vault', () => {
	const index = { 'a.md': { hash: 'h-base', version: 1 } };

	it('replaces an unchanged local note with a newer remote copy', () => {
		expect(
			plan({ local: { 'a.md': { hash: 'h-base', mtime: 1 } }, remote: [remoteFile('a.md', {})], index }),
		).toEqual(counts({ replaceLocal: 1 }));
	});

	it('moves an unchanged local note to the trash for a newer remote tombstone', () => {
		expect(
			plan({
				local: { 'a.md': { hash: 'h-base', mtime: 1 } },
				remote: [remoteFile('a.md', { deleted: true, hash: null })],
				index,
			}),
		).toEqual(counts({ trashLocal: 1 }));
	});

	it('replaces the remote copy when only the local note changed', () => {
		expect(
			plan({
				local: { 'a.md': { hash: 'h-edit', mtime: 1 } },
				remote: [remoteFile('a.md', { version: 1, hash: 'h-base' })],
				index,
			}),
		).toEqual(counts({ replaceRemote: 1 }));
	});

	it('deletes the remote copy when the note was deleted locally', () => {
		expect(plan({ remote: [remoteFile('a.md', { version: 1, hash: 'h-base' })], index })).toEqual(
			counts({ deleteRemote: 1 }),
		);
	});

	it('brings a locally deleted note back when the remote edit is newer than the delete', () => {
		expect(plan({ remote: [remoteFile('a.md', { mtime: 2000 })], index })).toEqual(counts({ download: 1 }));
	});

	it('counts a local edit as replacing Firestore when only changes since the last sync are known', () => {
		expect(plan({ local: { 'a.md': { hash: 'h-edit', mtime: 1 } }, index, remoteIsComplete: false })).toEqual(
			counts({ replaceRemote: 1 }),
		);
	});

	it('ignores notes that are too large to sync', () => {
		expect(plan({ remote: [remoteFile('a.md', {})], index, skipped: ['a.md'] })).toEqual(counts({}));
	});
});

describe('needsReview', () => {
	it('asks for review when more than half of the notes would be replaced or deleted', () => {
		expect(needsReview(counts({ replaceLocal: 3, trashLocal: 3 }), 10)).toBe(true);
		expect(needsReview(counts({ replaceLocal: 3, trashLocal: 2, download: 5 }), 10)).toBe(false);
	});

	it('does not ask for vaults with fewer than 10 notes', () => {
		expect(needsReview(counts({ trashLocal: 9 }), 9)).toBe(false);
	});
});

describe('keepEntriesInRemote', () => {
	it('drops index entries for notes that are not in the remote vault, so they upload again', () => {
		const index = new Map([
			['kept.md', { hash: 'h1', version: 2 }],
			['gone.md', { hash: 'h2', version: 5 }],
		]);
		const remote = [remoteFile('kept.md', { version: 2, hash: 'h1' })];
		const kept = keepEntriesInRemote(index, remote);

		expect([...kept.keys()]).toEqual(['kept.md']);
		expect(
			planSync({
				local: {
					notes: new Map([
						['kept.md', { hash: 'h1', mtime: 1 }],
						['gone.md', { hash: 'h2', mtime: 1 }],
					]),
					skipped: new Set(),
				},
				remote: new Map(remote.map((file) => [file.path, file])),
				index: kept,
				deviceId: ME,
				now: 1000,
				remoteIsComplete: true,
			}),
		).toMatchObject({ upload: ['gone.md'], unchanged: ['kept.md'] });
	});
});
