import { type App, PluginSettingTab, Setting } from 'obsidian';
import type FirebaseSyncPlugin from '../main';
import { statusText } from './progress-view';

export class FirebaseSyncSettingTab extends PluginSettingTab {
	private unsubscribe: (() => void) | null = null;

	constructor(
		app: App,
		private readonly plugin: FirebaseSyncPlugin,
	) {
		super(app, plugin);
	}

	refresh(): void {
		if (this.containerEl.isShown()) {
			this.display();
		}
	}

	hide(): void {
		this.stopStatus();
		super.hide();
	}

	display(): void {
		const { containerEl } = this;
		const { settings, activity } = this.plugin;
		const user = this.plugin.currentUser();
		this.stopStatus();
		containerEl.empty();

		new Setting(containerEl)
			.setName('API key')
			.setDesc('The apiKey value from the web app config.')
			.addText((text) =>
				text
					.setValue(settings.apiKey)
					.setDisabled(user !== null)
					.onChange(async (value) => {
						settings.apiKey = value.trim();
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Project ID')
			.setDesc('The projectId value from the web app config.')
			.addText((text) =>
				text
					.setValue(settings.projectId)
					.setDisabled(user !== null)
					.onChange(async (value) => {
						settings.projectId = value.trim();
						await this.plugin.saveSettings();
					}),
			);

		new Setting(containerEl)
			.setName('Remote vault')
			.setDesc(
				createFragment((fragment) => {
					if (settings.vaultId) {
						fragment.appendText('This vault syncs with ');
						fragment.createEl('strong', { text: settings.vaultId });
						fragment.appendText('.');
					} else {
						fragment.appendText(
							user ? 'This vault does not sync yet.' : 'Sign in to choose where this vault syncs.',
						);
					}
				}),
			)
			.addButton((button) =>
				button
					.setButtonText(settings.vaultId ? 'Change' : 'Choose')
					.setDisabled(user === null)
					.onClick(() => this.plugin.openDialog((dialog) => dialog.showVault())),
			);

		if (this.plugin.isRunning()) {
			const sync = new Setting(containerEl)
				.setName('Sync')
				.setDesc(statusText(activity))
				.addButton((button) =>
					button
						.setButtonText('Show progress')
						.onClick(() => this.plugin.openDialog((dialog) => dialog.showProgress())),
				);
			this.unsubscribe = activity.subscribe(() => sync.setDesc(statusText(activity)));
		}

		new Setting(containerEl).setName('Account').setHeading();

		if (user) {
			new Setting(containerEl)
				.setName('Signed in')
				.setDesc(user.email ?? user.uid)
				.addButton((button) => button.setButtonText('Sign out').onClick(() => this.plugin.signOut()));
			return;
		}

		new Setting(containerEl)
			.setName('Not signed in')
			.setDesc(
				createFragment((fragment) => {
					fragment.appendText('Sign in with the user you added in Firebase Authentication, ');
					fragment.createEl('strong', { text: 'not your Google account' });
					fragment.appendText('.');
				}),
			)
			.addButton((button) =>
				button
					.setButtonText('Sign in')
					.setCta()
					.onClick(() => this.plugin.openDialog((dialog) => dialog.showSetup())),
			);
	}

	private stopStatus(): void {
		this.unsubscribe?.();
		this.unsubscribe = null;
	}
}
