import { onAuthStateChanged, signInWithEmailAndPassword, signOut, type User } from 'firebase/auth/web-extension';
import { Notice, Plugin, type TAbstractFile, TFile, TFolder, Vault } from 'obsidian';
import { FirebaseClient, isConnectionError } from './firebase';
import { FirestoreRemote } from './firestore-remote';
import { DeviceLocalStorage } from './local-storage';
import { DEFAULT_SETTINGS, type FirebaseSyncSettings } from './settings';
import { type LocalVault, SyncEngine } from './sync/engine';
import { isValidDocumentId } from './sync/paths';
import { FirebaseSyncSettingTab } from './ui/settings-tab';
import { SignInModal } from './ui/sign-in-modal';

export default class FirebaseSyncPlugin extends Plugin {
	settings: FirebaseSyncSettings = { ...DEFAULT_SETTINGS };
	private client: FirebaseClient | null = null;
	private engine: SyncEngine | null = null;
	private unsubscribeAuth: (() => void) | null = null;
	private settingTab: FirebaseSyncSettingTab | null = null;
	private readonly storage = new DeviceLocalStorage(this.app);

	async onload(): Promise<void> {
		this.settings = { ...DEFAULT_SETTINGS, ...((await this.loadData()) as Partial<FirebaseSyncSettings>) };
		if (!this.settings.vaultId) {
			this.settings.vaultId = this.app.vault.getName();
			await this.saveSettings();
		}
		this.settingTab = new FirebaseSyncSettingTab(this.app, this);
		this.addSettingTab(this.settingTab);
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
		if (!isValidDocumentId(this.settings.vaultId)) {
			new Notice('The vault ID cannot be empty, contain a slash, or be "." or "..".');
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

	private restartEngine(): void {
		this.stopEngine();
		const user = this.currentUser();
		const { projectId, vaultId } = this.settings;
		if (!this.client || !user || !isValidDocumentId(vaultId)) {
			return;
		}
		const scope = { projectId, uid: user.uid, vaultId };
		this.engine = new SyncEngine({
			vault: this.localVault(),
			remote: new FirestoreRemote(this.client.db, user, vaultId, this.storage.deviceId()),
			index: this.storage.loadIndex(scope),
			saveIndex: (entries) => this.storage.saveIndex(scope, entries),
			notify: (message) => new Notice(message),
			onError: (error) => {
				if (!isConnectionError(error)) {
					new Notice(`Firebase Sync could not upload changes. ${errorMessage(error)}`);
				}
			},
		});
		this.engine.start();
	}

	private stopEngine(): void {
		this.engine?.stop();
		this.engine = null;
	}

	private localVault(): LocalVault {
		const { vault } = this.app;
		return {
			configDir: vault.configDir,
			listPaths: () => vault.getMarkdownFiles().map((file) => file.path),
			stat: (path) => vault.getFileByPath(path)?.stat ?? null,
			read: async (path) => {
				const file = vault.getFileByPath(path);
				return file ? vault.read(file) : null;
			},
		};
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
		this.registerDomEvent(window, 'online', () => this.engine?.retry());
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
