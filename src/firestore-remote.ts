import {
	doc,
	type DocumentData,
	type DocumentReference,
	type Firestore,
	runTransaction,
	serverTimestamp,
} from 'firebase/firestore';
import type { User } from 'firebase/auth/web-extension';
import { type Decision, decideDelete, decideUpload, type RemoteState } from './sync/decide';
import type { Remote, UploadRequest } from './sync/engine';
import { fileIdForPath } from './sync/paths';

export class FirestoreRemote implements Remote {
	constructor(
		private readonly db: Firestore,
		private readonly user: Pick<User, 'uid' | 'getIdToken'>,
		private readonly vaultId: string,
		private readonly deviceId: string,
	) {}

	async upload(request: UploadRequest): Promise<Decision> {
		const ref = await this.fileRef(request.path);
		await this.user.getIdToken();
		return runTransaction(this.db, async (transaction) => {
			const snapshot = await transaction.get(ref);
			const decision = decideUpload(
				toRemoteState(snapshot.data()),
				request.expectedVersion,
				request.hash,
				this.deviceId,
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
			return decision;
		});
	}

	async remove(path: string, expectedVersion: number): Promise<Decision> {
		const ref = await this.fileRef(path);
		await this.user.getIdToken();
		return runTransaction(this.db, async (transaction) => {
			const snapshot = await transaction.get(ref);
			const decision = decideDelete(toRemoteState(snapshot.data()), expectedVersion, this.deviceId);
			if (decision.kind === 'write') {
				transaction.set(ref, {
					path,
					content: '',
					hash: null,
					version: decision.version,
					deleted: true,
					deletedAt: serverTimestamp(),
					updatedBy: this.deviceId,
					updatedAt: serverTimestamp(),
				});
			}
			return decision;
		});
	}

	private async fileRef(path: string): Promise<DocumentReference> {
		const fileId = await fileIdForPath(path);
		return doc(this.db, 'users', this.user.uid, 'vaults', this.vaultId, 'files', fileId);
	}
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
	};
}
