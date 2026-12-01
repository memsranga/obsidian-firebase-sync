import type { PlanCounts } from '../sync/plan';

export function renderPlan(containerEl: HTMLElement, counts: PlanCounts): void {
	const thisDevice = [
		line(counts.download, 'new note downloaded from Firestore', 'new notes downloaded from Firestore'),
		line(
			counts.replaceLocal,
			'note replaced by a newer copy from Firestore',
			'notes replaced by newer copies from Firestore',
		),
		line(
			counts.trashLocal,
			'note moved to the trash because it was deleted on another device',
			'notes moved to the trash because they were deleted on another device',
		),
	];
	const firestore = [
		line(counts.upload, 'new note uploaded from this device', 'new notes uploaded from this device'),
		line(
			counts.replaceRemote,
			'note replaced by a newer copy from this device',
			'notes replaced by newer copies from this device',
		),
		line(
			counts.deleteRemote,
			'note deleted because it was deleted on this device',
			'notes deleted because they were deleted on this device',
		),
	];
	const same = line(
		counts.unchanged,
		'note is already the same on both sides.',
		'notes are already the same on both sides.',
	);

	if (![...thisDevice, ...firestore].some(Boolean)) {
		containerEl.createEl('p', { text: counts.unchanged > 0 ? `Nothing changes. ${same}` : 'Nothing changes.' });
		return;
	}
	section(containerEl, 'On this device', thisDevice);
	section(containerEl, 'In Firestore', firestore);
	if (counts.replaceLocal > 0) {
		containerEl.createEl('p', {
			text: 'If a replaced note on this device has changes that were not synced yet, its copy is saved in the .trash folder first.',
		});
	}
	if (same) {
		containerEl.createEl('p', { text: same });
	}
}

function section(containerEl: HTMLElement, title: string, lines: (string | null)[]): void {
	const items = lines.filter((text): text is string => text !== null);
	if (items.length === 0) {
		return;
	}
	containerEl.createEl('p').createEl('strong', { text: title });
	const list = containerEl.createEl('ul');
	for (const text of items) {
		list.createEl('li', { text });
	}
}

function line(count: number, one: string, many: string): string | null {
	if (count === 0) {
		return null;
	}
	return `${count} ${count === 1 ? one : many}`;
}
