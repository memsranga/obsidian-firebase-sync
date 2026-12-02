import { getIcon, setIcon, setTooltip } from 'obsidian';
import type { SyncStatus } from '../sync/engine';

export type RibbonStatus = SyncStatus | 'signed-out' | 'choose-vault';

const STATES: Record<RibbonStatus, { icons: string[]; label: string }> = {
	synced: { icons: ['cloud-check', 'cloud'], label: 'Synced. Select to sync now.' },
	syncing: { icons: ['refresh-cw'], label: 'Syncing. Select to see the progress.' },
	pending: {
		icons: ['cloud-upload', 'upload-cloud', 'cloud'],
		label: 'Changes waiting to sync. Select to sync now.',
	},
	offline: { icons: ['cloud-off'], label: 'Offline. Changes sync when the connection returns.' },
	error: { icons: ['cloud-alert', 'alert-circle'], label: 'Sync failed. Select to try again.' },
	paused: {
		icons: ['circle-pause', 'pause-circle', 'pause'],
		label: 'Paused because many notes would change. Select to review.',
	},
	'choose-vault': { icons: ['cloud'], label: 'No remote vault chosen. Select to choose one.' },
	'signed-out': { icons: ['cloud'], label: 'Signed out. Select to sign in.' },
};

export class SyncRibbon {
	constructor(private readonly el: HTMLElement) {}

	set(status: RibbonStatus): void {
		const state = STATES[status];
		setIcon(this.el, state.icons.find((id) => getIcon(id) !== null) ?? 'cloud');
		setTooltip(this.el, `Firebase Sync: ${state.label}`);
		for (const name of Object.keys(STATES)) {
			this.el.removeClass(`firebase-sync-${name}`);
		}
		this.el.addClass(`firebase-sync-${status}`);
	}
}
