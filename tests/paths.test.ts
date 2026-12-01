import { describe, expect, it } from 'vitest';
import { fileIdForPath, isSafeRemotePath, isSyncablePath, isValidDocumentId } from '../src/sync/paths';

describe('isSyncablePath', () => {
	it('accepts Markdown files anywhere in the vault', () => {
		expect(isSyncablePath('Note.md', '.obsidian')).toBe(true);
		expect(isSyncablePath('Daily/2026-11-30.md', '.obsidian')).toBe(true);
	});

	it('rejects other file types', () => {
		expect(isSyncablePath('image.png', '.obsidian')).toBe(false);
		expect(isSyncablePath('Note.md.bak', '.obsidian')).toBe(false);
	});

	it('rejects the config folder and the trash folder', () => {
		expect(isSyncablePath('.obsidian/notes.md', '.obsidian')).toBe(false);
		expect(isSyncablePath('.config/notes.md', '.config')).toBe(false);
		expect(isSyncablePath('.trash/Old.md', '.obsidian')).toBe(false);
	});
});

describe('isSafeRemotePath', () => {
	it('accepts syncable paths inside the vault', () => {
		expect(isSafeRemotePath('Daily/2026-12-01.md', '.obsidian')).toBe(true);
	});

	it('rejects paths that leave the vault or have empty, dot or backslash segments', () => {
		for (const path of [
			'../outside.md',
			'a/../b.md',
			'./a.md',
			'/abs.md',
			'a//b.md',
			'a\\b.md',
			'.obsidian/x.md',
		]) {
			expect(isSafeRemotePath(path, '.obsidian')).toBe(false);
		}
	});
});

describe('fileIdForPath', () => {
	it('returns the same ID for composed and decomposed forms of a path', async () => {
		const composed = 'Caf\u00e9.md';
		const decomposed = 'Cafe\u0301.md';
		expect(await fileIdForPath(decomposed)).toBe(await fileIdForPath(composed));
	});

	it('returns a 64-character hex ID with no slashes', async () => {
		expect(await fileIdForPath('Daily/Nov 30.md')).toMatch(/^[0-9a-f]{64}$/);
	});
});

describe('isValidDocumentId', () => {
	it('accepts a vault name', () => {
		expect(isValidDocumentId('My Vault')).toBe(true);
	});

	it('rejects IDs that Firestore does not allow', () => {
		for (const id of ['', 'a/b', '.', '..', '__vault__', 'x'.repeat(1501)]) {
			expect(isValidDocumentId(id)).toBe(false);
		}
	});
});
