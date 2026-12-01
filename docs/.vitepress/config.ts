import { defineConfig } from 'vitepress';
import { withMermaid } from 'vitepress-plugin-mermaid';

const repo = 'https://github.com/memsranga/obsidian-firebase-sync';

export default withMermaid(
	defineConfig({
		title: 'Firebase Sync',
		description: 'Upload the Markdown notes in an Obsidian vault to Cloud Firestore in your own Firebase project.',
		base: '/obsidian-firebase-sync/',
		cleanUrls: true,
		vite: {
			optimizeDeps: { include: ['mermaid'] },
		},
		themeConfig: {
			nav: [
				{ text: 'Guide', link: '/guide' },
				{ text: 'Development', link: '/development' },
			],
			sidebar: [
				{ text: 'Guide', link: '/guide' },
				{ text: 'Development', link: '/development' },
			],
			outline: [2, 3],
			search: { provider: 'local' },
			editLink: {
				pattern: `${repo}/edit/main/docs/:path`,
				text: 'Edit this page on GitHub',
			},
			socialLinks: [{ icon: 'github', link: repo }],
			footer: { message: 'Released under the MIT License.' },
		},
	}),
);
