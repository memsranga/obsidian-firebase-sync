/// <reference types="node" />
import { readFileSync } from 'node:fs';
import {
	assertFails,
	assertSucceeds,
	initializeTestEnvironment,
	type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest';

const ALICE_FILE = 'users/alice/vaults/notes/files/abc';
let env: RulesTestEnvironment;

beforeAll(async () => {
	env = await initializeTestEnvironment({
		projectId: 'demo-firebase-sync',
		firestore: { rules: readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8') },
	});
});

afterAll(async () => {
	await env.cleanup();
});

beforeEach(async () => {
	await env.clearFirestore();
});

describe('Firestore rules', () => {
	it('let a user read and write documents under their own uid', async () => {
		const db = env.authenticatedContext('alice').firestore();
		await assertSucceeds(db.doc(ALICE_FILE).set({ path: 'a.md' }));
		await assertSucceeds(db.doc(ALICE_FILE).get());
	});

	it("deny access to another user's documents", async () => {
		const db = env.authenticatedContext('bob').firestore();
		await assertFails(db.doc(ALICE_FILE).set({ path: 'a.md' }));
		await assertFails(db.doc(ALICE_FILE).get());
	});

	it('deny access when signed out', async () => {
		const db = env.unauthenticatedContext().firestore();
		await assertFails(db.doc(ALICE_FILE).set({ path: 'a.md' }));
		await assertFails(db.doc(ALICE_FILE).get());
	});

	it('deny documents outside users/', async () => {
		const db = env.authenticatedContext('alice').firestore();
		await assertFails(db.doc('shared/abc').set({ path: 'a.md' }));
	});
});
