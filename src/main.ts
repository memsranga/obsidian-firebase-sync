import { onAuthStateChanged, signInWithEmailAndPassword, signOut, type User } from 'firebase/auth/web-extension';
import { Notice, Plugin, type TAbstractFile, TFile, TFolder, Vault } from 'obsidian';
import { errorMessage, FirebaseClient, isConnectionError } from './firebase';
import { FirestoreRemote } from './firestore-remote';
import { FirestoreVaults, type VaultSummary } from './firestore-vaults';
import { DeviceLocalStorage } from './local-storage';
import { ObsidianVault } from './obsidian-vault';
import { DEFAULT_SETTINGS, type FirebaseSyncSettings } from './settings';
import { SyncActivity } from './sync/activity';
import { type RemoteFile, SyncEngine } from './sync/engine';
import { isValidDocumentId } from './sync/paths';
import { keepEntriesInRemote, planSync, type SyncPlan, snapshotLocal } from './sync/plan';
import { FirebaseSyncSettingTab } from './ui/settings-tab';
import { SyncDialog } from './ui/sync-dialog';
import { SyncRibbon } from './ui/sync-ribbon';

const RESUME_SYNC_MS = 60_000;

export interface VaultPreview {
	plan: SyncPlan;
	files: RemoteFile[];
}

interface EngineStart {
	initialFiles: RemoteFile[];
	reviewed: boolean;
}

export default class FirebaseSyncPlugin extends Plugin {
	settings: FirebaseSyncSettings = { ...DEFAULT_SETTINGS };
	readonly activity = new SyncActivity();
	reviewPlan: SyncPlan | null = null;
	private client: FirebaseClient | null = null;
	private engine: SyncEngine | null = null;
	private unsubscribeAuth: (() => void) | null = null;
	private settingTab: FirebaseSyncSettingTab | null = null;
	private ribbon: SyncRibbon | null = null;
	private dialog: SyncDialog | null = null;
	private hiddenAt: number | null = null;
	private readonly storage = new DeviceLocalStorage(this.app);

	async onload(): Promise<void> {
		this.settings = { ...DEFAULT_SETTINGS, ...((await this.loadData()) as Partial<FirebaseSyncSettings>) };
		this.settingTab = new FirebaseSyncSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);
		this.ribbon = new SyncRibbon(this.addRibbonIcon('cloud', 'Firebase Sync', () => this.openSync()));
		this.ribbon.set('signed-out');
		this.addCommand({
			id: 'sign-in',
			name: 'Sign in',
			checkCallback: (checking) => {
				if (this.currentUser()) {
					return false;
				}
				if (!checking) {
					this.openDialog((dialog) => dialog.showSetup());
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
					this.openDialog((dialog) => dialog.showVault());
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
					this.openSync();
				}
				return true;
			},
		});
		this.app.workspace.onLayoutReady(() => {
			this.registerVaultEvents();
			this.registerRetryEvents();
			if (this.isConfigured()) {
				this.openDialog((dialog) => dialog.showStartup());
			}
			void this.connect();
		});
	}

	onunload(): void {
		this.dialog?.forceClose();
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

	isRunning(): boolean {
		return this.engine !== null;
	}

	openDialog(begin: (dialog: SyncDialog) => void): void {
		if (this.dialog?.isLocked) {
			return;
		}
		this.dialog?.close();
		this.dialog = new SyncDialog(this.app, this, begin);
		this.dialog.open();
	}

	openSync(): void {
		const plan = this.reviewPlan;
		if (!this.engine) {
			this.openDialog((dialog) => dialog.showSetup());
		} else if (plan) {
			this.openDialog((dialog) => dialog.showReview(plan));
		} else {
			if (this.activity.status !== 'syncing') {
				this.syncNow();
			}
			this.openDialog((dialog) => dialog.showProgress());
		}
	}

	syncNow(): void {
		if (this.engine) {
			this.reviewPlan = null;
			this.activity.reset();
			this.engine.syncNow();
		}
	}

	private catchUp(): void {
		if (this.engine) {
			this.reviewPlan = null;
			this.activity.reset();
			this.engine.catchUp();
		}
	}

	refreshSettingsTab(): void {
		this.settingTab?.refresh();
	}

	approveReview(): void {
		this.reviewPlan = null;
		this.engine?.approve();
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
		const plan = planSync({
			local: await snapshotLocal(vault, vault.listPaths()),
			remote: new Map(files.map((file) => [file.path, file])),
			index: keepEntriesInRemote(index, files),
			deviceId,
			now: Date.now(),
			remoteIsComplete: true,
		});
		return { plan, files };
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
			if (this.dialog?.isLocked) {
				this.dialog.unlock();
				this.dialog.showSetup();
			}
			return;
		}
		if (!isValidDocumentId(vaultId)) {
			this.ribbon?.set('choose-vault');
			return;
		}
		const scope = { projectId, uid: user.uid, vaultId };
		const state = this.storage.loadState(scope);
		const deviceId = this.storage.deviceId();
		this.activity.reset();
		const counts = () => ({ remaining: engine.remaining(), synced: engine.synced() });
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
				this.activity.setError(errorMessage(error));
				if (!isConnectionError(error)) {
					new Notice(`Firebase Sync could not sync. ${errorMessage(error)}`);
				}
			},
			onStatus: (status) => {
				this.ribbon?.set(status);
				this.activity.setStatus(status, counts());
			},
			onFile: (path, outcome) => this.activity.record(path, outcome, counts()),
			onReview: (plan) => {
				this.reviewPlan = plan;
				if (this.dialog?.isLocked) {
					this.dialog.showReview(plan);
				} else if (!this.dialog?.inSetup) {
					this.openDialog((dialog) => dialog.showReview(plan));
				}
			},
			isConnectionError,
		});
		this.engine = engine;
		engine.start();
		if (!navigator.onLine) {
			engine.setNetworkOnline(false);
		}
		new FirestoreVaults(this.client.db, user.uid).ensure(vaultId).catch(() => {});
	}

	private stopEngine(): void {
		this.engine?.stop();
		this.engine = null;
		this.reviewPlan = null;
		this.activity.clear();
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
			if (activeDocument.visibilityState === 'hidden') {
				this.hiddenAt = Date.now();
				return;
			}
			const away = this.hiddenAt === null ? 0 : Date.now() - this.hiddenAt;
			this.hiddenAt = null;
			if (this.engine && away >= RESUME_SYNC_MS) {
				this.catchUp();
				if (!this.dialog?.inSetup) {
					this.openDialog((dialog) => dialog.showStartup());
				}
			} else {
				this.engine?.retry();
			}
		});
	}

	private isConfigured(): boolean {
		const { apiKey, projectId, vaultId } = this.settings;
		return apiKey !== '' && projectId !== '' && isValidDocumentId(vaultId);
	}
}
