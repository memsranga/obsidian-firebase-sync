import { describe, expect, it } from 'vitest';
import { decideDelete, decideUpload, type RemoteState } from '../src/sync/decide';

const ME = 'device-1';
const OTHER = 'device-2';

function remote(state: Partial<RemoteState>): RemoteState {
	return { version: 1, hash: 'h1', deleted: false, updatedBy: OTHER, ...state };
}

describe('decideUpload', () => {
	it('creates a new document at version 1', () => {
		expect(decideUpload(null, 0, 'h1', ME)).toEqual({ kind: 'write', version: 1 });
	});

	it('writes the next version when the expected version matches', () => {
		expect(decideUpload(remote({ version: 3 }), 3, 'h2', ME)).toEqual({ kind: 'write', version: 4 });
	});

	it('reports a conflict when another device wrote a newer version', () => {
		expect(decideUpload(remote({ version: 4, hash: 'h3' }), 3, 'h2', ME)).toEqual({ kind: 'conflict' });
	});

	it('reports a conflict when an unknown remote document has different content', () => {
		expect(decideUpload(remote({ version: 2, hash: 'h3' }), 0, 'h2', ME)).toEqual({ kind: 'conflict' });
	});

	it('overwrites a newer version written by this device', () => {
		expect(decideUpload(remote({ version: 4, hash: 'h3', updatedBy: ME }), 3, 'h2', ME)).toEqual({
			kind: 'write',
			version: 5,
		});
	});

	it('matches without writing when the remote content is identical', () => {
		expect(decideUpload(remote({ version: 5, hash: 'h2' }), 0, 'h2', ME)).toEqual({ kind: 'match', version: 5 });
	});

	it('recreates a deleted note over its tombstone', () => {
		expect(decideUpload(remote({ version: 2, hash: null, deleted: true }), 2, 'h1', ME)).toEqual({
			kind: 'write',
			version: 3,
		});
	});
});

describe('decideDelete', () => {
	it('writes a tombstone at the next version', () => {
		expect(decideDelete(remote({ version: 3 }), 3, ME)).toEqual({ kind: 'write', version: 4 });
	});

	it('reports a conflict when another device wrote a newer version', () => {
		expect(decideDelete(remote({ version: 4 }), 3, ME)).toEqual({ kind: 'conflict' });
	});

	it('writes a tombstone over a newer version written by this device', () => {
		expect(decideDelete(remote({ version: 4, updatedBy: ME }), 3, ME)).toEqual({ kind: 'write', version: 5 });
	});

	it('matches when the remote document is already a tombstone', () => {
		expect(decideDelete(remote({ version: 4, hash: null, deleted: true }), 3, ME)).toEqual({
			kind: 'match',
			version: 4,
		});
	});

	it('matches at version 0 when the remote document does not exist', () => {
		expect(decideDelete(null, 2, ME)).toEqual({ kind: 'match', version: 0 });
	});
});
