import {
	collection,
	doc,
	type DocumentData,
	type DocumentReference,
	type Firestore,
	getDocs,
	onSnapshot,
	orderBy,
	query,
	runTransaction,
	serverTimestamp,
	Timestamp,
	where,
} from 'firebase/firestore';
import type { User } from 'firebase/auth/web-extension';
import { type Decision, decideDelete, decideUpload, type RemoteState } from './sync/decide';
import type { Remote, RemoteFile, RemoteListener, RemoteResult, UploadRequest } from './sync/engine';
import { fileIdForPath } from './sync/paths';

export class FirestoreRemote implements Remote {
	constructor(
		private readonly db: Firestore,
		private readonly user: Pick<User, 'uid' | 'getIdToken'>,
		private readonly vaultId: string,
		private readonly deviceId: string,
	) {}

	async upload(request: UploadRequest): Promise<RemoteResult> {
		const ref = await this.fileRef(request.path);
		await this.user.getIdToken();
		return runTransaction(this.db, async (transaction) => {
			const data = (await transaction.get(ref)).data();
			const decision = decideUpload(
				toRemoteState(data),
				request.expectedVersion,
				request.hash,
				this.deviceId,
				request.mtime,
			);
			if (decision.kind === 'write') {
				transaction.set(ref, {
					path: request.path,
					content: request.content,
					hash: request.hash,
					size: request.size,
					mtime: request.mtime,
					version: decision.version,
					deleted: false,
					deletedAt: null,
					updatedBy: this.deviceId,
					updatedAt: serverTimestamp(),
				});
			}
			return toResult(decision, data);
		});
	}

	async remove(path: string, expectedVersion: number, mtime: number): Promise<RemoteResult> {
		const ref = await this.fileRef(path);
		await this.user.getIdToken();
		return runTransaction(this.db, async (transaction) => {
			const data = (await transaction.get(ref)).data();
			const decision = decideDelete(toRemoteState(data), expectedVersion, this.deviceId, mtime);
			if (decision.kind === 'write') {
				transaction.set(ref, {
					path,
					content: '',
					hash: null,
					mtime,
					version: decision.version,
					deleted: true,
					deletedAt: serverTimestamp(),
					updatedBy: this.deviceId,
					updatedAt: serverTimestamp(),
				});
			}
			return toResult(decision, data);
		});
	}

	async listAll(): Promise<RemoteFile[]> {
		await this.user.getIdToken();
		const snapshot = await getDocs(this.files());
		return snapshot.docs.map((file) => toRemoteFile(file.data())).filter((file) => file !== null);
	}

	listen(since: number, listener: RemoteListener): () => void {
		const changes = query(
			this.files(),
			where('updatedAt', '>=', Timestamp.fromMillis(since)),
			orderBy('updatedAt'),
		);
		return onSnapshot(
			changes,
			{ includeMetadataChanges: true },
			(snapshot) => {
				const received: RemoteFile[] = [];
				for (const change of snapshot.docChanges()) {
					if (change.type === 'removed' || change.doc.metadata.hasPendingWrites) {
						continue;
					}
					const file = toRemoteFile(change.doc.data());
					if (file) {
						received.push(file);
					}
				}
				listener.onFiles(received, snapshot.metadata.fromCache);
			},
			(error) => listener.onError(error),
		);
	}

	private files() {
		return collection(this.db, 'users', this.user.uid, 'vaults', this.vaultId, 'files');
	}

	private async fileRef(path: string): Promise<DocumentReference> {
		const fileId = await fileIdForPath(path);
		return doc(this.db, 'users', this.user.uid, 'vaults', this.vaultId, 'files', fileId);
	}
}

function toResult(decision: Decision, data: DocumentData | undefined): RemoteResult {
	if (decision.kind !== 'remote') {
		return decision;
	}
	const file = toRemoteFile(data);
	if (!file) {
		throw new Error('The Firestore document for this note is missing its path or timestamp.');
	}
	return { kind: 'remote', file };
}

function toRemoteState(data: DocumentData | undefined): RemoteState | null {
	if (!data) {
		return null;
	}
	return {
		version: typeof data.version === 'number' ? data.version : 0,
		hash: typeof data.hash === 'string' ? data.hash : null,
		deleted: data.deleted === true,
		updatedBy: typeof data.updatedBy === 'string' ? data.updatedBy : null,
		mtime: typeof data.mtime === 'number' ? data.mtime : 0,
	};
}

function toRemoteFile(data: DocumentData | undefined): RemoteFile | null {
	const state = toRemoteState(data);
	if (!data || !state || typeof data.path !== 'string' || !(data.updatedAt instanceof Timestamp)) {
		return null;
	}
	return {
		path: data.path,
		content: typeof data.content === 'string' ? data.content : '',
		hash: state.hash,
		version: state.version,
		deleted: state.deleted,
		mtime: state.mtime,
		updatedBy: state.updatedBy,
		updatedAt: data.updatedAt.toMillis(),
	};
}
