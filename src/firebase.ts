import { deleteApp, type FirebaseApp, FirebaseError, initializeApp } from 'firebase/app';
import { type Auth, indexedDBLocalPersistence, initializeAuth } from 'firebase/auth/web-extension';
import { type Firestore, getFirestore } from 'firebase/firestore';

const CONNECTION_ERROR_CODES = new Set(['unavailable', 'auth/network-request-failed']);

export interface FirebaseConfig {
	apiKey: string;
	projectId: string;
}

export class FirebaseClient {
	readonly app: FirebaseApp;
	readonly auth: Auth;
	readonly db: Firestore;

	constructor(readonly config: FirebaseConfig) {
		this.app = initializeApp(config, 'firebase-sync');
		this.auth = initializeAuth(this.app, {
			persistence: indexedDBLocalPersistence,
		});
		this.db = getFirestore(this.app);
	}

	dispose(): Promise<void> {
		return deleteApp(this.app);
	}
}

export function isConnectionError(error: unknown): boolean {
	return error instanceof FirebaseError && CONNECTION_ERROR_CODES.has(error.code);
}

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
