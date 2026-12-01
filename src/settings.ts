export interface FirebaseSyncSettings {
	apiKey: string;
	projectId: string;
	vaultId: string;
}

export const DEFAULT_SETTINGS: FirebaseSyncSettings = {
	apiKey: '',
	projectId: '',
	vaultId: '',
};
