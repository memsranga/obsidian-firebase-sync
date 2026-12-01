import {
	collection,
	doc,
	type Firestore,
	getCountFromServer,
	getDocs,
	query,
	serverTimestamp,
	setDoc,
	where,
} from 'firebase/firestore';

export interface VaultSummary {
	id: string;
	notes: number;
}

export class FirestoreVaults {
	constructor(
		private readonly db: Firestore,
		private readonly uid: string,
	) {}

	async list(): Promise<VaultSummary[]> {
		const vaults = await getDocs(collection(this.db, 'users', this.uid, 'vaults'));
		const summaries = await Promise.all(
			vaults.docs.map(async (vault) => {
				const live = query(this.files(vault.id), where('deleted', '==', false));
				return { id: vault.id, notes: (await getCountFromServer(live)).data().count };
			}),
		);
		return summaries.sort((a, b) => a.id.localeCompare(b.id));
	}

	async ensure(vaultId: string): Promise<void> {
		await setDoc(
			doc(this.db, 'users', this.uid, 'vaults', vaultId),
			{ name: vaultId, openedAt: serverTimestamp() },
			{ merge: true },
		);
	}

	private files(vaultId: string) {
		return collection(this.db, 'users', this.uid, 'vaults', vaultId, 'files');
	}
}
