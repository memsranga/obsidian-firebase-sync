import { onAuthStateChanged, signInWithEmailAndPassword, signOut, type User } from 'firebase/auth/web-extension';
import { Notice, Plugin, type TAbstractFile, TFile, TFolder, Vault } from 'obsidian';
import { FirebaseClient, isConnectionError } from './firebase';
import { FirestoreRemote } from './firestore-remote';
import { FirestoreVaults, type VaultSummary } from './firestore-vaults';
import { DeviceLocalStorage } from './local-storage';
import { ObsidianVault } from './obsidian-vault';
import { DEFAULT_SETTINGS, type FirebaseSyncSettings } from './settings';
import { type RemoteFile, SyncEngine } from './sync/engine';
import { isValidDocumentId } from './sync/paths';
import { keepEntriesInRemote, type PlanCounts, planSync, snapshotLocal } from './sync/plan';
import { ReviewModal } from './ui/review-modal';
import { FirebaseSyncSettingTab } from './ui/settings-tab';
import { SignInModal } from './ui/sign-in-modal';
import { SyncRibbon } from './ui/sync-ribbon';
import { VaultPickerModal } from './ui/vault-picker-modal';

export interface VaultPreview {
	counts: PlanCounts;
	files: RemoteFile[];
}

interface EngineStart {
	initialFiles: RemoteFile[];
	reviewed: boolean;
}

export default class FirebaseSyncPlugin extends Plugin {
	settings: FirebaseSyncSettings = { ...DEFAULT_SETTINGS };
	private client: FirebaseClient | null = null;
	private engine: SyncEngine | null = null;
	private unsubscribeAuth: (() => void) | null = null;
	private settingTab: FirebaseSyncSettingTab | null = null;
	private ribbon: SyncRibbon | null = null;
	private reviewModal: ReviewModal | null = null;
	private readonly storage = new DeviceLocalStorage(this.app);

	async onload(): Promise<void> {
		this.settings = { ...DEFAULT_SETTINGS, ...((await this.loadData()) as Partial<FirebaseSyncSettings>) };
		this.settingTab = new FirebaseSyncSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);
		this.ribbon = new SyncRibbon(this.addRibbonIcon('cloud', 'Firebase Sync', () => this.syncNow()));
		this.ribbon.set('signed-out');
		this.addCommand({
			id: 'sign-in',
			name: 'Sign in',
			checkCallback: (checking) => {
				if (this.currentUser()) {
					return false;
				}
				if (!checking) {
					new SignInModal(this.app, this).open();
				}
				return true;
			},
		});
		this.addCommand({
			id: 'choose-vault',
			name: 'Choose remote vault',
			checkCallback: (checking) => {
				if (!this.currentUser()) {
					return false;
				}
				if (!checking) {
					new VaultPickerModal(this.app, this).open();
				}
				return true;
			},
		});
		this.addCommand({
			id: 'sync-now',
			name: 'Sync now',
			checkCallback: (checking) => {
				if (!this.engine) {
					return false;
				}
				if (!checking) {
					this.engine.syncNow();
				}
				return true;
			},
		});
		this.app.workspace.onLayoutReady(() => {
			this.registerVaultEvents();
			this.registerRetryEvents();
			void this.connect();
		});
	}

	onunload(): void {
		void this.disconnect();
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}

	currentUser(): User | null {
		return this.client?.auth.currentUser ?? null;
	}

	async signIn(email: string, password: string): Promise<boolean> {
		if (!this.settings.apiKey || !this.settings.projectId) {
			new Notice('Enter the API key and project ID in the plugin settings first.');
			return false;
		}
		await this.connect();
		if (!this.client) {
			return false;
		}
		try {
			await signInWithEmailAndPassword(this.client.auth, email, password);
			if (!isValidDocumentId(this.settings.vaultId)) {
				new VaultPickerModal(this.app, this).open();
			}
			return true;
		} catch (error) {
			new Notice(`Sign-in failed. ${errorMessage(error)}`);
			return false;
		}
	}

	async signOut(): Promise<void> {
		if (this.client) {
			await signOut(this.client.auth);
		}
	}

	syncNow(): void {
		if (this.engine) {
			this.engine.syncNow();
		} else if (this.currentUser()) {
			new VaultPickerModal(this.app, this).open();
		} else {
			new SignInModal(this.app, this).open();
		}
	}

	async listVaults(): Promise<VaultSummary[]> {
		const { client, user } = this.signedIn();
		await user.getIdToken();
		return new FirestoreVaults(client.db, user.uid).list();
	}

	async previewVault(vaultId: string): Promise<VaultPreview> {
		const { client, user } = this.signedIn();
		const deviceId = this.storage.deviceId();
		const files = await new FirestoreRemote(client.db, user, vaultId, deviceId).listAll();
		const vault = new ObsidianVault(this.app);
		const { index } = this.storage.loadState({ projectId: this.settings.projectId, uid: user.uid, vaultId });
		const counts = planSync({
			local: await snapshotLocal(vault, vault.listPaths()),
			remote: new Map(files.map((file) => [file.path, file])),
			index: keepEntriesInRemote(index, files),
			deviceId,
			now: Date.now(),
			remoteIsComplete: true,
		});
		return { counts, files };
	}

	async startVault(vaultId: string, files: RemoteFile[]): Promise<void> {
		const { user } = this.signedIn();
		const scope = { projectId: this.settings.projectId, uid: user.uid, vaultId };
		const state = this.storage.loadState(scope);
		this.storage.saveState(scope, {
			index: Object.fromEntries(keepEntriesInRemote(state.index, files)),
			lastSyncedAt: state.lastSyncedAt,
		});
		this.settings.vaultId = vaultId;
		await this.saveSettings();
		this.restartEngine({ initialFiles: files, reviewed: true });
		this.settingTab?.refresh();
	}

	private signedIn(): { client: FirebaseClient; user: User } {
		const user = this.currentUser();
		if (!this.client || !user) {
			throw new Error('Sign in first.');
		}
		return { client: this.client, user };
	}

	private async connect(): Promise<void> {
		const { apiKey, projectId } = this.settings;
		const config = this.client?.config;
		if (config && config.apiKey === apiKey && config.projectId === projectId) {
			return;
		}
		await this.disconnect();
		if (!apiKey || !projectId) {
			return;
		}
		this.client = new FirebaseClient({ apiKey, projectId });
		this.unsubscribeAuth = onAuthStateChanged(this.client.auth, () => {
			this.restartEngine();
			this.settingTab?.refresh();
		});
	}

	private async disconnect(): Promise<void> {
		this.stopEngine();
		this.unsubscribeAuth?.();
		this.unsubscribeAuth = null;
		const client = this.client;
		this.client = null;
		await client?.dispose();
	}

	private restartEngine(start?: EngineStart): void {
		this.stopEngine();
		const user = this.currentUser();
		const { projectId, vaultId } = this.settings;
		if (!this.client || !user) {
			return;
		}
		if (!isValidDocumentId(vaultId)) {
			this.ribbon?.set('choose-vault');
			return;
		}
		const scope = { projectId, uid: user.uid, vaultId };
		const state = this.storage.loadState(scope);
		const deviceId = this.storage.deviceId();
		const engine = new SyncEngine({
			vault: new ObsidianVault(this.app),
			remote: new FirestoreRemote(this.client.db, user, vaultId, deviceId),
			deviceId,
			index: state.index,
			lastSyncedAt: state.lastSyncedAt,
			initialFiles: start?.initialFiles,
			reviewed: start?.reviewed,
			save: (next) => this.storage.saveState(scope, next),
			notify: (message) => new Notice(message),
			onError: (error) => {
				if (!isConnectionError(error)) {
					new Notice(`Firebase Sync could not sync. ${errorMessage(error)}`);
				}
			},
			onStatus: (status) => this.ribbon?.set(status),
			onReview: (counts) => this.showReview(engine, counts),
			isConnectionError,
		});
		this.engine = engine;
		engine.start();
		if (!navigator.onLine) {
			engine.setNetworkOnline(false);
		}
		new FirestoreVaults(this.client.db, user.uid).ensure(vaultId).catch(() => {});
	}

	private showReview(engine: SyncEngine, counts: PlanCounts): void {
		this.reviewModal?.close();
		this.reviewModal = new ReviewModal(this.app, counts, () => engine.approve());
		this.reviewModal.open();
	}

	private stopEngine(): void {
		this.engine?.stop();
		this.engine = null;
		this.reviewModal?.close();
		this.reviewModal = null;
		this.ribbon?.set('signed-out');
	}

	private registerVaultEvents(): void {
		const { vault } = this.app;
		this.registerEvent(vault.on('create', (file) => this.scheduleFile(file)));
		this.registerEvent(vault.on('modify', (file) => this.scheduleFile(file)));
		this.registerEvent(vault.on('delete', (file) => this.scheduleFile(file)));
		this.registerEvent(
			vault.on('rename', (file, oldPath) => {
				this.scheduleFile(file);
				if (file instanceof TFolder) {
					this.engine?.scheduleFolder(oldPath);
				} else {
					this.engine?.schedule(oldPath);
				}
			}),
		);
	}

	private scheduleFile(file: TAbstractFile): void {
		const engine = this.engine;
		if (!engine) {
			return;
		}
		if (file instanceof TFolder) {
			engine.scheduleFolder(file.path);
			Vault.recurseChildren(file, (child) => {
				if (child instanceof TFile) {
					engine.schedule(child.path);
				}
			});
		} else {
			engine.schedule(file.path);
		}
	}

	private registerRetryEvents(): void {
		this.registerDomEvent(window, 'online', () => this.engine?.setNetworkOnline(true));
		this.registerDomEvent(window, 'offline', () => this.engine?.setNetworkOnline(false));
		this.registerDomEvent(window, 'focus', () => this.engine?.retry());
		this.registerDomEvent(activeDocument, 'visibilitychange', () => {
			if (activeDocument.visibilityState === 'visible') {
				this.engine?.retry();
			}
		});
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
