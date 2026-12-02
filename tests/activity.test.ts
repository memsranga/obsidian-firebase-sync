import { describe, expect, it } from 'vitest';
import { MAX_LOG_ENTRIES, SyncActivity } from '../src/sync/activity';

describe('SyncActivity', () => {
	it('counts each note once per kind and logs only changes', () => {
		const activity = new SyncActivity();

		activity.record('a.md', { kind: 'uploaded' }, 3);
		activity.record('a.md', { kind: 'uploaded' }, 2);
		activity.record('b.md', { kind: 'trashed', backupPath: null }, 1);
		activity.record('c.md', { kind: 'unchanged' }, 0);

		expect(activity.done).toBe(4);
		expect(activity.remaining).toBe(0);
		expect([...activity.uploaded]).toEqual(['a.md']);
		expect([...activity.deleted]).toEqual(['b.md']);
		expect(activity.log.map((entry) => entry.path)).toEqual(['a.md', 'a.md', 'b.md']);
	});

	it('keeps only the latest log entries', () => {
		const activity = new SyncActivity();

		for (let i = 0; i <= MAX_LOG_ENTRIES; i++) {
			activity.record(`n${i}.md`, { kind: 'downloaded', backupPath: null }, 0);
		}

		expect(activity.log).toHaveLength(MAX_LOG_ENTRIES);
		expect(activity.log[0]?.path).toBe('n1.md');
	});

	it('keeps the current status when a new sync starts, because the engine reports only changes', () => {
		const activity = new SyncActivity();
		activity.setStatus('offline', 3);
		activity.record('a.md', { kind: 'uploaded' }, 2);

		activity.reset();

		expect(activity.status).toBe('offline');
		expect(activity.done).toBe(0);
		expect(activity.uploaded.size).toBe(0);
	});

	it('clears the last error once everything is synced', () => {
		const activity = new SyncActivity();
		activity.setError('permission-denied');

		activity.setStatus('synced', 0);

		expect(activity.error).toBeNull();
	});
});
