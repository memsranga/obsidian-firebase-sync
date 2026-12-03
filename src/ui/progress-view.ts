import { errorMessage } from '../firebase';
import type { ActivityEntry, SyncActivity } from '../sync/activity';

export function renderProgress(containerEl: HTMLElement, activity: SyncActivity): () => void {
	const statusEl = containerEl.createEl('p');
	const barEl = containerEl.createEl('progress', { cls: 'firebase-sync-progress' });
	const tilesEl = containerEl.createDiv('firebase-sync-tiles');
	const tiles: [string, () => number][] = [
		['Synced', () => activity.synced],
		['Downloaded', () => activity.downloaded.size],
		['Uploaded', () => activity.uploaded.size],
		['Deleted', () => activity.deleted.size],
		['Skipped', () => activity.skipped.size],
		['Remaining', () => activity.remaining],
	];
	const counts = tiles.map(([name]) => {
		const tileEl = tilesEl.createDiv('firebase-sync-tile');
		const countEl = tileEl.createDiv('firebase-sync-tile-count');
		tileEl.createDiv({ cls: 'firebase-sync-tile-name', text: name });
		return countEl;
	});
	const logEl = containerEl.createDiv('firebase-sync-log');

	let frame = 0;
	const draw = () => {
		frame = 0;
		statusEl.setText(statusText(activity));
		const total = activity.done + activity.remaining;
		barEl.max = Math.max(total, 1);
		barEl.value = activity.status === 'synced' ? barEl.max : activity.done;
		tiles.forEach(([, count], index) => counts[index]?.setText(String(count())));

		const atEnd = logEl.scrollTop + logEl.clientHeight >= logEl.scrollHeight - 4;
		logEl.empty();
		for (const entry of activity.log) {
			logEl.createDiv({ text: logText(entry) });
		}
		logEl.toggle(activity.log.length > 0);
		if (atEnd) {
			logEl.scrollTop = logEl.scrollHeight;
		}
	};
	draw();

	const unsubscribe = activity.subscribe(() => {
		frame ||= window.requestAnimationFrame(draw);
	});
	return () => {
		unsubscribe();
		window.cancelAnimationFrame(frame);
	};
}

export function statusText(activity: SyncActivity): string {
	const left = activity.remaining;
	switch (activity.status) {
		case 'pending':
			return 'Changes are waiting to sync.';
		case 'synced':
			return 'Everything is in sync.';
		case 'offline':
			return 'Offline. The remaining changes sync when the connection returns.';
		case 'error':
			return `Sync failed. ${activity.error ? `${activity.error} ` : ''}Select Sync now to try again.`;
		case 'paused':
			return 'Paused because many notes would change. Select Review to see what would change.';
		default:
			return left > 0 ? `Syncing. ${left} ${left === 1 ? 'note' : 'notes'} left.` : 'Syncing.';
	}
}

function logText({ path, outcome }: ActivityEntry): string {
	switch (outcome.kind) {
		case 'downloaded':
			return withBackup(`Downloaded ${path}.`, outcome.backupPath);
		case 'trashed':
			return withBackup(`Moved ${path} to the trash.`, outcome.backupPath);
		case 'uploaded':
			return `Uploaded ${path}.`;
		case 'deleted':
			return `Deleted ${path} from Firestore.`;
		case 'skipped':
			return `Skipped ${path} because it is larger than 1 MB.`;
		case 'failed':
			return `Could not sync ${path}. ${errorMessage(outcome.error)}`;
		default:
			return path;
	}
}

function withBackup(text: string, backupPath: string | null): string {
	return backupPath ? `${text} Your copy is in ${backupPath}.` : text;
}
