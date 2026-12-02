import { type App, ButtonComponent, Modal, Notice, Setting, TextComponent } from 'obsidian';
import { errorMessage } from '../firebase';
import type { VaultSummary } from '../firestore-vaults';
import type FirebaseSyncPlugin from '../main';
import type { RemoteFile } from '../sync/engine';
import { isValidDocumentId } from '../sync/paths';
import type { SyncPlan } from '../sync/plan';
import { renderProgress } from './progress-view';
import { renderPlan } from './sync-plan-view';

const GUIDE_URL = 'https://memsranga.github.io/obsidian-firebase-sync/guide';

export class SyncDialog extends Modal {
	private generation = 0;
	private setup = false;
	private locked = false;
	private cleanup: (() => void) | null = null;
	private vaults: { uid: string | undefined; list: Promise<VaultSummary[]> } | null = null;

	constructor(
		app: App,
		private readonly plugin: FirebaseSyncPlugin,
		private readonly begin: (dialog: SyncDialog) => void,
	) {
		super(app);
	}

	get inSetup(): boolean {
		return this.setup;
	}

	get isLocked(): boolean {
		return this.locked;
	}

	unlock(): void {
		this.setLocked(false);
	}

	close(): void {
		if (this.locked) {
			return;
		}
		this.cleanup?.();
		this.cleanup = null;
		super.close();
	}

	// Obsidian asks this before the swipe-down gesture closes a dialog on phones.
	canDismiss(): boolean {
		return !this.locked;
	}

	forceClose(): void {
		this.unlock();
		this.close();
	}

	onOpen(): void {
		this.begin(this);
	}

	onClose(): void {
		this.screen('');
	}

	showSetup(): void {
		const { apiKey, projectId } = this.plugin.settings;
		if (!apiKey || !projectId) {
			this.showProject();
		} else if (!this.plugin.currentUser()) {
			this.showAccount();
		} else {
			this.showVault();
		}
	}

	showProject(): void {
		this.screen('Firebase project', true);
		const { contentEl } = this;
		const { settings } = this.plugin;
		const signedIn = this.plugin.currentUser() !== null;
		let apiKey = settings.apiKey;
		let projectId = settings.projectId;

		contentEl.createEl('p', {
			text: 'Copy the apiKey and projectId values from the web app config in your Firebase project settings.',
		});
		contentEl.createEl('p').createEl('a', {
			text: 'Open the project settings in the Firebase console',
			href: consoleUrl(projectId, 'settings/general'),
		});
		new Setting(contentEl).setName('API key').addText((text) =>
			text
				.setValue(apiKey)
				.setDisabled(signedIn)
				.onChange((value) => {
					apiKey = value.trim();
				}),
		);
		new Setting(contentEl).setName('Project ID').addText((text) =>
			text
				.setValue(projectId)
				.setDisabled(signedIn)
				.onChange((value) => {
					projectId = value.trim();
				}),
		);
		if (signedIn) {
			contentEl.createEl('p', { text: 'Sign out to change the project.' });
		}

		this.buttons('create-the-firebase-project', null).addButton((button) =>
			button
				.setButtonText('Continue')
				.setCta()
				.onClick(async () => {
					if (!apiKey || !projectId) {
						new Notice('Enter the API key and project ID.');
						return;
					}
					if (!signedIn) {
						settings.apiKey = apiKey;
						settings.projectId = projectId;
						await this.plugin.saveSettings();
						this.plugin.refreshSettingsTab();
					}
					this.showAccount();
				}),
		);
	}

	showAccount(): void {
		const user = this.plugin.currentUser();
		this.screen(user ? 'Account' : 'Sign in to Firebase', true);
		const { contentEl } = this;

		if (user) {
			new Setting(contentEl)
				.setName('Signed in')
				.setDesc(user.email ?? user.uid)
				.addButton((button) =>
					button.setButtonText('Sign out').onClick(async () => {
						const generation = this.generation;
						await this.plugin.signOut();
						if (generation === this.generation) {
							this.showAccount();
						}
					}),
				);
			this.buttons('configure-the-plugin', () => this.showProject()).addButton((button) =>
				button
					.setButtonText('Continue')
					.setCta()
					.onClick(() => this.showVault()),
			);
			return;
		}

		const intro = contentEl.createEl('p', {
			text: 'Use the email and password of the user you added in Firebase Authentication for this project. ',
		});
		intro.createEl('strong', { text: 'This is not your Google account.' });
		contentEl.createEl('p').createEl('a', {
			text: 'Open the Authentication users in the Firebase console',
			href: consoleUrl(this.plugin.settings.projectId, 'authentication/users'),
		});

		let email = '';
		let password = '';
		let submitting = false;
		let submitButton: ButtonComponent | null = null;
		const submit = async () => {
			if (submitting) {
				return;
			}
			submitting = true;
			submitButton?.setDisabled(true);
			const generation = this.generation;
			const signedIn = await this.plugin.signIn(email, password);
			if (generation !== this.generation) {
				return;
			}
			submitting = false;
			if (!signedIn) {
				submitButton?.setDisabled(false);
				return;
			}
			if (isValidDocumentId(this.plugin.settings.vaultId)) {
				this.showStartup();
			} else {
				this.showVault();
			}
		};

		new Setting(contentEl).setName('Email').addText((text) => {
			text.inputEl.type = 'email';
			text.onChange((value) => {
				email = value.trim();
			});
		});
		new Setting(contentEl).setName('Password').addText((text) => {
			text.inputEl.type = 'password';
			text.onChange((value) => {
				password = value;
			});
			text.inputEl.addEventListener('keydown', (event) => {
				if (event.key === 'Enter') {
					void submit();
				}
			});
		});

		submitButton = new ButtonComponent(this.buttons('configure-the-plugin', () => this.showProject()).controlEl)
			.setButtonText('Sign in')
			.setCta()
			.onClick(() => submit());
	}

	showVault(): void {
		const current = this.plugin.settings.vaultId;
		this.screen(current ? 'Change remote vault' : 'Choose a remote vault', true);
		const { contentEl } = this;

		if (!this.plugin.currentUser()) {
			contentEl.createEl('p', { text: 'Sign in first.' });
			this.buttons('configure-the-plugin', () => this.showAccount());
			return;
		}

		const introEl = contentEl.createEl('p');
		introEl.appendText(current ? 'This vault, ' : 'Choose where this vault, ');
		introEl.createEl('strong', { text: this.app.vault.getName() });
		if (current) {
			introEl.appendText(', syncs with ');
			introEl.createEl('strong', { text: current });
			introEl.appendText('.');
		} else {
			introEl.appendText(', syncs its notes.');
		}

		new Setting(contentEl)
			.setName('Use an existing remote vault')
			.setDesc('Sync with a remote vault that you already have, for example one that another device uses.')
			.addButton((button) => button.setButtonText('Choose').onClick(() => this.showExisting()));
		new Setting(contentEl)
			.setName('Create a new remote vault')
			.setDesc('Start an empty remote vault and upload the notes in this vault to it.')
			.addButton((button) => button.setButtonText('Create').onClick(() => this.showCreate()));

		this.buttons('choosing-a-remote-vault', () => this.showAccount());
	}

	showStartup(): void {
		this.screen('Sync progress');
		const { activity } = this.plugin;
		this.contentEl.createEl('p', {
			text: 'Firebase Sync is bringing this vault up to date. You can edit notes once it finishes.',
		});
		const stopDrawing = renderProgress(this.contentEl.createDiv(), activity);

		const { controlEl } = this.buttons('ribbon-icon', null);
		const syncButton = new ButtonComponent(controlEl)
			.setButtonText('Sync now')
			.onClick(() => this.plugin.syncNow());
		const doneButton = new ButtonComponent(controlEl).setCta().onClick(() => this.close());
		const update = () => {
			const { status } = activity;
			const stuck = status === 'offline' || status === 'error';
			const finished = stuck || status === 'synced';
			this.setLocked(!finished);
			syncButton.buttonEl.toggle(stuck || status === 'pending');
			doneButton.setButtonText(stuck ? 'Continue' : 'Done');
			doneButton.buttonEl.toggle(finished);
		};
		update();
		const unsubscribe = activity.subscribe(update);
		this.cleanup = () => {
			stopDrawing();
			unsubscribe();
		};
	}

	showReview(plan: SyncPlan): void {
		const fromStartup = this.locked;
		this.screen('Review sync');
		this.contentEl.createEl('p', {
			text: 'This sync would replace or delete more than half of the notes. Check that this is the right remote vault, and that the date and time are right on each device, before you continue.',
		});
		renderPlan(this.contentEl, plan);
		this.buttons('review-before-large-changes', null)
			.addButton((button) => button.setButtonText('Not now').onClick(() => this.forceClose()))
			.addButton((button) =>
				button
					.setButtonText('Continue sync')
					.setCta()
					.onClick(() => {
						this.plugin.approveReview();
						if (fromStartup) {
							this.showStartup();
						} else {
							this.showProgress();
						}
					}),
			);
	}

	showProgress(): void {
		this.screen('Sync progress');
		const { activity } = this.plugin;
		const stopDrawing = renderProgress(this.contentEl.createDiv(), activity);

		const { controlEl } = this.buttons('ribbon-icon', null);
		const reviewButton = new ButtonComponent(controlEl).setButtonText('Review').onClick(() => {
			const plan = this.plugin.reviewPlan;
			if (plan) {
				this.showReview(plan);
			}
		});
		const syncButton = new ButtonComponent(controlEl)
			.setButtonText('Sync now')
			.onClick(() => this.plugin.syncNow());
		new ButtonComponent(controlEl)
			.setButtonText('Done')
			.setCta()
			.onClick(() => this.close());
		const updateButtons = () => {
			reviewButton.buttonEl.toggle(this.plugin.reviewPlan !== null);
			syncButton.setDisabled(activity.status === 'syncing');
		};
		updateButtons();
		const unsubscribe = activity.subscribe(updateButtons);
		this.cleanup = () => {
			stopDrawing();
			unsubscribe();
		};
	}

	private async showExisting(): Promise<void> {
		const generation = this.screen('Use an existing remote vault', true);
		const { contentEl } = this;
		const statusEl = contentEl.createEl('p', { text: 'Loading remote vaults…' });
		const listEl = contentEl.createDiv();
		this.buttons('choosing-a-remote-vault', () => this.showVault());

		try {
			const vaults = await this.listVaults();
			if (generation !== this.generation) {
				return;
			}
			if (vaults.length === 0) {
				statusEl.setText('You have no remote vaults yet. Go back and create one.');
				return;
			}
			statusEl.remove();
			for (const vault of vaults) {
				const notes = `${vault.notes} ${vault.notes === 1 ? 'note' : 'notes'}.`;
				const current = vault.id === this.plugin.settings.vaultId ? ' This vault syncs with it now.' : '';
				new Setting(listEl)
					.setName(vault.id)
					.setDesc(notes + current)
					.addButton((button) =>
						button.setButtonText('Choose').onClick(() => void this.showPreview(vault.id)),
					);
			}
		} catch (error) {
			if (generation === this.generation) {
				statusEl.setText(`Could not load remote vaults. ${errorMessage(error)}`);
			}
		}
	}

	private async showCreate(): Promise<void> {
		const generation = this.screen('Create a new remote vault', true);
		const { contentEl } = this;
		const localName = this.app.vault.getName();
		contentEl.createEl('p', {
			text: 'The new remote vault starts empty. When you start syncing, the notes in this vault are uploaded to it.',
		});

		let name = '';
		const nameSetting = new Setting(contentEl)
			.setName('Name')
			.setDesc('Choose this name on other devices to sync the same notes.');
		const nameText = new TextComponent(nameSetting.controlEl).setPlaceholder('Name').onChange((value) => {
			name = value.trim();
		});

		this.buttons('choosing-a-remote-vault', () => this.showVault()).addButton((button) =>
			button
				.setButtonText('Create')
				.setCta()
				.onClick(async () => {
					const generation = this.generation;
					if (!isValidDocumentId(name)) {
						new Notice('Enter a name for the remote vault. It cannot contain a slash, or be "." or "..".');
						return;
					}
					try {
						if ((await this.listVaults()).some((vault) => vault.id === name)) {
							new Notice(
								`A remote vault named ${name} already exists. Go back and choose it under Use an existing remote vault.`,
							);
							return;
						}
					} catch (error) {
						new Notice(`Could not check your remote vaults. ${errorMessage(error)}`);
						return;
					}
					if (generation === this.generation) {
						await this.showPreview(name);
					}
				}),
		);

		try {
			const vaults = await this.listVaults();
			if (generation === this.generation && !name && !vaults.some((vault) => vault.id === localName)) {
				nameText.setValue(localName);
				name = localName;
			}
		} catch {
			return;
		}
	}

	private async showPreview(vaultId: string): Promise<void> {
		const generation = this.screen(`Sync with ${vaultId}`, true);
		const { contentEl } = this;
		const statusEl = contentEl.createEl('p', { text: 'Comparing the notes in this vault with the remote vault…' });
		const planEl = contentEl.createDiv();
		let files: RemoteFile[] | null = null;
		const startButton = new ButtonComponent(
			this.buttons('choosing-a-remote-vault', () => this.showVault()).controlEl,
		)
			.setButtonText('Start sync')
			.setCta()
			.setDisabled(true)
			.onClick(async () => {
				if (!files) {
					return;
				}
				startButton.setDisabled(true);
				const generation = this.generation;
				await this.plugin.startVault(vaultId, files);
				if (generation === this.generation) {
					this.showProgress();
				}
			});

		try {
			const preview = await this.plugin.previewVault(vaultId);
			if (generation !== this.generation) {
				return;
			}
			files = preview.files;
			statusEl.setText('When you start syncing, this happens:');
			renderPlan(planEl, preview.plan);
			startButton.setDisabled(false);
		} catch (error) {
			if (generation === this.generation) {
				statusEl.setText(`Could not compare notes. ${errorMessage(error)}`);
			}
		}
	}

	private listVaults(): Promise<VaultSummary[]> {
		const uid = this.plugin.currentUser()?.uid;
		if (this.vaults && this.vaults.uid === uid) {
			return this.vaults.list;
		}
		const list = this.plugin.listVaults().catch((error: unknown) => {
			if (this.vaults?.list === list) {
				this.vaults = null;
			}
			throw error;
		});
		this.vaults = { uid, list };
		return list;
	}

	private setLocked(locked: boolean): void {
		this.locked = locked;
		this.modalEl.toggleClass('firebase-sync-locked', locked);
	}

	private screen(title: string, setup = false): number {
		this.setup = setup;
		this.cleanup?.();
		this.cleanup = null;
		this.contentEl.empty();
		this.setTitle(title);
		return ++this.generation;
	}

	private buttons(help: string, back: (() => void) | null): Setting {
		const setting = new Setting(this.contentEl);
		if (back) {
			setting.addButton((button) => button.setButtonText('Back').onClick(back));
		}
		return setting.addButton((button) =>
			button.setButtonText('Help').onClick(() => {
				window.open(`${GUIDE_URL}#${help}`);
			}),
		);
	}
}

function consoleUrl(projectId: string, page: string): string {
	return `https://console.firebase.google.com/project/${projectId ? encodeURIComponent(projectId) : '_'}/${page}`;
}
