import { sha256Hex } from './hash';

export const MAX_NOTE_BYTES = 1_000_000;

export function isSyncablePath(path: string, configDir: string): boolean {
	return path.endsWith('.md') && !path.startsWith(`${configDir}/`) && !path.startsWith('.trash/');
}

export function isSafeRemotePath(path: string, configDir: string): boolean {
	const segments = path.split('/');
	return (
		isSyncablePath(path, configDir) &&
		!path.includes('\\') &&
		segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..')
	);
}

export function fileIdForPath(path: string): Promise<string> {
	return sha256Hex(path.normalize('NFC'));
}

export function isValidDocumentId(id: string): boolean {
	return (
		id.length > 0 &&
		new TextEncoder().encode(id).length <= 1500 &&
		!id.includes('/') &&
		id !== '.' &&
		id !== '..' &&
		!/^__.*__$/.test(id)
	);
}
