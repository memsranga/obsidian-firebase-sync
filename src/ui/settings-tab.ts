import { type App, PluginSettingTab, Setting } from 'obsidian';
import type FirebaseSyncPlugin from '../main';
import { SignInModal } from './sign-in-modal';

export class FirebaseSyncSettingTab extends PluginSettingTab {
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

	display(): void {
		const { containerEl } = this;
		const { settings } = this.plugin;
		const user = this.plugin.currentUser();
		containerEl.empty();

		new Setting(containerEl).setName('Firebase project').setHeading();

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
			.setName('Vault ID')
			.setDesc('Notes are stored under this ID in Firestore.')
			.addText((text) =>
				text
					.setValue(settings.vaultId)
					.setDisabled(user !== null)
					.onChange(async (value) => {
						settings.vaultId = value.trim();
						await this.plugin.saveSettings();
					}),
			);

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
					.onClick(() => {
						new SignInModal(this.app, this.plugin).open();
					}),
			);
	}
}
