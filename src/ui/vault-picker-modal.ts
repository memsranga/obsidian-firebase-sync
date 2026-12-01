import { type App, Modal, Notice, Setting, type TextComponent } from 'obsidian';
import type { VaultSummary } from '../firestore-vaults';
import type FirebaseSyncPlugin from '../main';
import { isValidDocumentId } from '../sync/paths';
import { renderPlan } from './sync-plan-view';

export class VaultPickerModal extends Modal {
	private generation = 0;
	private vaults: Promise<VaultSummary[]> | null = null;
	private nameInput: TextComponent | null = null;

	constructor(
		app: App,
		private readonly plugin: FirebaseSyncPlugin,
	) {
		super(app);
	}

	onOpen(): void {
		this.showStart();
	}

	onClose(): void {
		this.generation++;
		this.contentEl.empty();
	}

	private listVaults(): Promise<VaultSummary[]> {
		this.vaults ??= this.plugin.listVaults().catch((error: unknown) => {
			this.vaults = null;
			throw error;
		});
		return this.vaults;
	}

	private showStart(): void {
		this.generation++;
		const { contentEl } = this;
		const localName = this.app.vault.getName();
		const current = this.plugin.settings.vaultId;
		contentEl.empty();
		this.setTitle(current ? 'Change remote vault' : 'Choose a remote vault');
		const introEl = contentEl.createEl('p');
		introEl.appendText(current ? 'This vault, ' : 'Choose where this vault, ');
		introEl.createEl('strong', { text: localName });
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
			.addButton((button) => button.setButtonText('Choose').onClick(() => void this.showExisting()));

		new Setting(contentEl)
			.setName('Create a new remote vault')
			.setDesc('Start an empty remote vault and upload the notes in this vault to it.')
			.addButton((button) => button.setButtonText('Create').onClick(() => void this.showCreate()));
	}

	private async showExisting(): Promise<void> {
		const generation = ++this.generation;
		const { contentEl } = this;
		contentEl.empty();
		this.setTitle('Use an existing remote vault');
		const statusEl = contentEl.createEl('p', { text: 'Loading remote vaults…' });
		const listEl = contentEl.createDiv();
		this.addBackButton(contentEl);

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
		const generation = ++this.generation;
		const { contentEl } = this;
		const localName = this.app.vault.getName();
		contentEl.empty();
		this.setTitle('Create a new remote vault');
		contentEl.createEl('p', {
			text: 'The new remote vault starts empty. When you start syncing, the notes in this vault are uploaded to it.',
		});

		let name = '';
		new Setting(contentEl)
			.setName('Name')
			.setDesc('Choose this name on other devices to sync the same notes.')
			.addText((text) => {
				this.nameInput = text.setPlaceholder('Name').onChange((value) => {
					name = value.trim();
				});
			});

		new Setting(contentEl)
			.addButton((button) => button.setButtonText('Back').onClick(() => this.showStart()))
			.addButton((button) =>
				button
					.setButtonText('Create')
					.setCta()
					.onClick(async () => {
						if (!isValidDocumentId(name)) {
							new Notice(
								'Enter a name for the remote vault. It cannot contain a slash, or be "." or "..".',
							);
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
						await this.showPreview(name);
					}),
			);

		try {
			const vaults = await this.listVaults();
			if (generation === this.generation && !name && !vaults.some((vault) => vault.id === localName)) {
				this.nameInput?.setValue(localName);
				name = localName;
			}
		} catch {
			return;
		}
	}

	private async showPreview(vaultId: string): Promise<void> {
		const generation = ++this.generation;
		const { contentEl } = this;
		contentEl.empty();
		this.setTitle(`Sync with ${vaultId}`);
		const statusEl = contentEl.createEl('p', { text: 'Comparing the notes in this vault with the remote vault…' });
		const back = this.addBackButton(contentEl);

		try {
			const preview = await this.plugin.previewVault(vaultId);
			if (generation !== this.generation) {
				return;
			}
			statusEl.setText('When you start syncing, this happens:');
			back.settingEl.remove();
			renderPlan(contentEl, preview.counts);
			new Setting(contentEl)
				.addButton((button) => button.setButtonText('Back').onClick(() => this.showStart()))
				.addButton((button) =>
					button
						.setButtonText('Start sync')
						.setCta()
						.onClick(async () => {
							this.close();
							await this.plugin.startVault(vaultId, preview.files);
						}),
				);
		} catch (error) {
			if (generation === this.generation) {
				statusEl.setText(`Could not compare notes. ${errorMessage(error)}`);
			}
		}
	}

	private addBackButton(containerEl: HTMLElement): Setting {
		return new Setting(containerEl).addButton((button) =>
			button.setButtonText('Back').onClick(() => this.showStart()),
		);
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
