import { type App, Modal, Setting } from 'obsidian';
import type { PlanCounts } from '../sync/plan';
import { renderPlan } from './sync-plan-view';

export class ReviewModal extends Modal {
	constructor(
		app: App,
		private readonly counts: PlanCounts,
		private readonly onContinue: () => void,
	) {
		super(app);
	}

	onOpen(): void {
		this.setTitle('Review sync');
		this.contentEl.createEl('p', {
			text: 'This sync would replace or delete more than half of the notes. Check that this is the right remote vault, and that the date and time are right on each device, before you continue.',
		});
		renderPlan(this.contentEl, this.counts);
		new Setting(this.contentEl)
			.addButton((button) => button.setButtonText('Not now').onClick(() => this.close()))
			.addButton((button) =>
				button
					.setButtonText('Continue sync')
					.setCta()
					.onClick(() => {
						this.close();
						this.onContinue();
					}),
			);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
