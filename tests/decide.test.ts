import { describe, expect, it } from 'vitest';
import { decideDelete, decideUpload, type RemoteState } from '../src/sync/decide';

const ME = 'device-1';
const OTHER = 'device-2';

function remote(state: Partial<RemoteState>): RemoteState {
	return { version: 1, hash: 'h1', deleted: false, updatedBy: OTHER, mtime: 100, ...state };
}

describe('decideUpload', () => {
	it('creates a new document at version 1', () => {
		expect(decideUpload(null, 0, 'h1', ME, 100)).toEqual({ kind: 'write', version: 1 });
	});

	it('writes the next version when the expected version matches', () => {
		expect(decideUpload(remote({ version: 3 }), 3, 'h2', ME, 50)).toEqual({ kind: 'write', version: 4 });
	});

	it('matches without writing when the remote content is identical', () => {
		expect(decideUpload(remote({ version: 5, hash: 'h2' }), 0, 'h2', ME, 50)).toEqual({
			kind: 'match',
			version: 5,
		});
	});

	it('overwrites a newer version written by this device', () => {
		expect(decideUpload(remote({ version: 4, updatedBy: ME }), 3, 'h2', ME, 50)).toEqual({
			kind: 'write',
			version: 5,
		});
	});

	it('overwrites a newer version from another device when the local copy was modified later', () => {
		expect(decideUpload(remote({ version: 4, mtime: 100 }), 3, 'h2', ME, 101)).toEqual({
			kind: 'write',
			version: 5,
		});
	});

	it('returns remote when another device wrote a newer version that was modified later', () => {
		expect(decideUpload(remote({ version: 4, mtime: 100 }), 3, 'h2', ME, 99)).toEqual({ kind: 'remote' });
	});

	it('returns remote on a tie', () => {
		expect(decideUpload(remote({ version: 4, mtime: 100 }), 3, 'h2', ME, 100)).toEqual({ kind: 'remote' });
	});

	it('brings a note back when it was edited after another device deleted it', () => {
		expect(decideUpload(remote({ version: 2, hash: null, deleted: true, mtime: 100 }), 1, 'h1', ME, 101)).toEqual({
			kind: 'write',
			version: 3,
		});
	});

	it('returns remote when another device deleted the note after the local edit', () => {
		expect(decideUpload(remote({ version: 2, hash: null, deleted: true, mtime: 100 }), 1, 'h1', ME, 99)).toEqual({
			kind: 'remote',
		});
	});
});

describe('decideDelete', () => {
	it('writes a tombstone at the next version', () => {
		expect(decideDelete(remote({ version: 3 }), 3, ME, 50)).toEqual({ kind: 'write', version: 4 });
	});

	it('writes a tombstone over a newer version written by this device', () => {
		expect(decideDelete(remote({ version: 4, updatedBy: ME }), 3, ME, 50)).toEqual({ kind: 'write', version: 5 });
	});

	it('writes a tombstone when the delete happened after the edit on another device', () => {
		expect(decideDelete(remote({ version: 4, mtime: 100 }), 3, ME, 101)).toEqual({ kind: 'write', version: 5 });
	});

	it('returns remote when another device edited the note after the delete', () => {
		expect(decideDelete(remote({ version: 4, mtime: 100 }), 3, ME, 99)).toEqual({ kind: 'remote' });
	});

	it('matches when the remote document is already a tombstone', () => {
		expect(decideDelete(remote({ version: 4, hash: null, deleted: true }), 3, ME, 50)).toEqual({
			kind: 'match',
			version: 4,
		});
	});

	it('matches at version 0 when the remote document does not exist', () => {
		expect(decideDelete(null, 2, ME, 50)).toEqual({ kind: 'match', version: 0 });
	});
});
