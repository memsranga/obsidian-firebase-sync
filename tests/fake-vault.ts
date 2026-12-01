import { LocalChangedError, type LocalVault } from '../src/sync/engine';

export class FakeVault implements LocalVault {
	configDir = '.obsidian';
	files = new Map<string, { content: string; mtime: number }>();
	trashed: string[] = [];
	backups: { path: string; content: string }[] = [];
	failWrites: Error | null = null;
	beforeWrite: (() => void) | null = null;

	set(path: string, content: string, mtime = 1): void {
		this.files.set(path, { content, mtime });
	}

	content(path: string): string | undefined {
		return this.files.get(path)?.content;
	}

	listPaths(): string[] {
		return [...this.files.keys()];
	}

	stat(path: string): { size: number; mtime: number } | null {
		const file = this.files.get(path);
		return file ? { size: new TextEncoder().encode(file.content).length, mtime: file.mtime } : null;
	}

	read(path: string): Promise<string | null> {
		return Promise.resolve(this.files.get(path)?.content ?? null);
	}

	write(path: string, content: string, expected: string | null): Promise<void> {
		if (this.failWrites) {
			return Promise.reject(this.failWrites);
		}
		this.beforeWrite?.();
		if ((this.files.get(path)?.content ?? null) !== expected) {
			return Promise.reject(new LocalChangedError(path));
		}
		this.set(path, content, 1000);
		return Promise.resolve();
	}

	rename(from: string, to: string): Promise<void> {
		const file = this.files.get(from);
		if (file) {
			this.files.delete(from);
			this.files.set(to, file);
		}
		return Promise.resolve();
	}

	trash(path: string): Promise<void> {
		this.files.delete(path);
		this.trashed.push(path);
		return Promise.resolve();
	}

	backup(path: string, content: string): Promise<string> {
		this.backups.push({ path, content });
		return Promise.resolve(`.trash/${path}`);
	}
}
