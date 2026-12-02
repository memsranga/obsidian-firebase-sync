import type { PlanKind, SyncPlan } from '../sync/plan';

type ChangeKind = Exclude<PlanKind, 'unchanged'>;

const MAX_NAMES = 500;

const LINES: Record<ChangeKind, [string, string]> = {
	download: ['new note downloaded from Firestore', 'new notes downloaded from Firestore'],
	replaceLocal: ['note replaced by a newer copy from Firestore', 'notes replaced by newer copies from Firestore'],
	trashLocal: [
		'note moved to the trash because it was deleted on another device',
		'notes moved to the trash because they were deleted on another device',
	],
	upload: ['new note uploaded from this device', 'new notes uploaded from this device'],
	replaceRemote: [
		'note replaced by a newer copy from this device',
		'notes replaced by newer copies from this device',
	],
	deleteRemote: [
		'note deleted because it was deleted on this device',
		'notes deleted because they were deleted on this device',
	],
};

export function renderPlan(containerEl: HTMLElement, plan: SyncPlan): void {
	const thisDevice: ChangeKind[] = ['download', 'replaceLocal', 'trashLocal'];
	const firestore: ChangeKind[] = ['upload', 'replaceRemote', 'deleteRemote'];
	const unchanged = plan.unchanged.length;
	const same =
		unchanged === 0
			? null
			: `${unchanged} ${unchanged === 1 ? 'note is' : 'notes are'} already the same on both sides.`;

	if (![...thisDevice, ...firestore].some((kind) => plan[kind].length > 0)) {
		containerEl.createEl('p', { text: same ? `Nothing changes. ${same}` : 'Nothing changes.' });
		return;
	}
	section(containerEl, 'On this device', thisDevice, plan);
	section(containerEl, 'In Firestore', firestore, plan);
	if (plan.replaceLocal.length > 0) {
		containerEl.createEl('p', {
			text: 'If a replaced note on this device has changes that were not synced yet, its copy is saved in the .trash folder first.',
		});
	}
	if (same) {
		containerEl.createEl('p', { text: same });
	}
}

function section(containerEl: HTMLElement, title: string, kinds: ChangeKind[], plan: SyncPlan): void {
	const shown = kinds.filter((kind) => plan[kind].length > 0);
	if (shown.length === 0) {
		return;
	}
	containerEl.createEl('p').createEl('strong', { text: title });
	for (const kind of shown) {
		const paths = plan[kind];
		const [one, many] = LINES[kind];
		const detailsEl = containerEl.createEl('details', { cls: 'firebase-sync-plan' });
		detailsEl.createEl('summary', { text: `${paths.length} ${paths.length === 1 ? one : many}` });
		detailsEl.addEventListener('toggle', () => renderNames(detailsEl, paths), { once: true });
	}
}

function renderNames(detailsEl: HTMLDetailsElement, paths: string[]): void {
	const sorted = [...paths].sort((a, b) => a.localeCompare(b));
	const listEl = detailsEl.createEl('ul');
	for (const path of sorted.slice(0, MAX_NAMES)) {
		listEl.createEl('li', { text: path });
	}
	if (sorted.length > MAX_NAMES) {
		listEl.createEl('li', { text: `And ${sorted.length - MAX_NAMES} more.` });
	}
}
