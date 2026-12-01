import { type App, type ButtonComponent, Modal, Setting } from 'obsidian';
import type FirebaseSyncPlugin from '../main';

export class SignInModal extends Modal {
	private email = '';
	private password = '';
	private submitButton: ButtonComponent | null = null;
	private submitting = false;

	constructor(
		app: App,
		private readonly plugin: FirebaseSyncPlugin,
	) {
		super(app);
	}

	onOpen(): void {
		this.setTitle('Sign in to Firebase');

		const intro = this.contentEl.createEl('p', {
			text: 'Use the email and password of the user you added in Firebase Authentication for this project. ',
		});
		intro.createEl('strong', { text: 'This is not your Google account.' });
		this.contentEl.createEl('p').createEl('a', {
			text: 'Open the Authentication users in the Firebase console',
			href: authenticationUsersUrl(this.plugin.settings.projectId),
		});

		new Setting(this.contentEl).setName('Email').addText((text) => {
			text.inputEl.type = 'email';
			text.onChange((value) => {
				this.email = value.trim();
			});
		});

		new Setting(this.contentEl).setName('Password').addText((text) => {
			text.inputEl.type = 'password';
			text.onChange((value) => {
				this.password = value;
			});
			text.inputEl.addEventListener('keydown', (event) => {
				if (event.key === 'Enter') {
					void this.submit();
				}
			});
		});

		new Setting(this.contentEl).addButton((button) => {
			this.submitButton = button;
			button
				.setButtonText('Sign in')
				.setCta()
				.onClick(() => this.submit());
		});
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private async submit(): Promise<void> {
		if (this.submitting) {
			return;
		}
		this.submitting = true;
		this.submitButton?.setDisabled(true);
		const signedIn = await this.plugin.signIn(this.email, this.password);
		this.submitting = false;
		this.submitButton?.setDisabled(false);
		if (signedIn) {
			this.close();
		}
	}
}

function authenticationUsersUrl(projectId: string): string {
	const base = 'https://console.firebase.google.com';
	return projectId ? `${base}/project/${encodeURIComponent(projectId)}/authentication/users` : base;
}
