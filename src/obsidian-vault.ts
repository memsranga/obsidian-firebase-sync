import { type App, normalizePath } from 'obsidian';
import { type FileStat, LocalChangedError, type LocalVault } from './sync/engine';

const TRASH_FOLDER = '.trash';

export class ObsidianVault implements LocalVault {
	constructor(private readonly app: App) {}

	get configDir(): string {
		return this.app.vault.configDir;
	}

	listPaths(): string[] {
		return this.app.vault.getMarkdownFiles().map((file) => file.path);
	}

	stat(path: string): FileStat | null {
		return this.app.vault.getFileByPath(path)?.stat ?? null;
	}

	async read(path: string): Promise<string | null> {
		const file = this.app.vault.getFileByPath(path);
		return file ? this.app.vault.read(file) : null;
	}

	async write(path: string, content: string, expected: string | null): Promise<void> {
		const { vault } = this.app;
		const file = vault.getFileByPath(path);
		if (file) {
			await vault.process(file, (data) => {
				if (data !== expected) {
					throw new LocalChangedError(path);
				}
				return content;
			});
			return;
		}
		if (expected !== null) {
			throw new LocalChangedError(path);
		}
		await this.ensureParentFolder(path);
		await vault.create(path, content);
	}

	async rename(from: string, to: string): Promise<void> {
		const file = this.app.vault.getFileByPath(from);
		if (file) {
			await this.ensureParentFolder(to);
			await this.app.vault.rename(file, to);
		}
	}

	async trash(path: string): Promise<void> {
		const file = this.app.vault.getFileByPath(path);
		if (file) {
			await this.app.fileManager.trashFile(file);
		}
	}

	async backup(path: string, content: string): Promise<string> {
		const { adapter } = this.app.vault;
		if (!(await adapter.exists(TRASH_FOLDER))) {
			await adapter.mkdir(TRASH_FOLDER);
		}
		const name = (path.split('/').pop() ?? path).replace(/\.md$/, '');
		const stamp = localTimestamp(new Date());
		let target = normalizePath(`${TRASH_FOLDER}/${name} ${stamp}.md`);
		for (let copy = 2; await adapter.exists(target); copy++) {
			target = normalizePath(`${TRASH_FOLDER}/${name} ${stamp} ${copy}.md`);
		}
		await adapter.write(target, content);
		return target;
	}

	private async ensureParentFolder(path: string): Promise<void> {
		const segments = path.split('/').slice(0, -1);
		for (let depth = 1; depth <= segments.length; depth++) {
			const folder = segments.slice(0, depth).join('/');
			if (!this.app.vault.getFolderByPath(folder)) {
				await this.app.vault.createFolder(folder);
			}
		}
	}
}

function localTimestamp(date: Date): string {
	const pad = (value: number) => String(value).padStart(2, '0');
	const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
	return `${day} ${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}
