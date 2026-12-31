declare namespace Cloudflare {
	interface Env {
		/** Migrações do D1, injetadas pelo vitest.config.mts só nos testes. */
		TEST_MIGRATIONS: import('cloudflare:test').D1Migration[];
	}
}

/** Fixtures HTML importadas como texto pelo Vite (`import html from './x.html?raw'`). */
declare module '*.html?raw' {
	const content: string;
	export default content;
}

/** Fixtures JSON (Shopify) importadas como texto, para o parser receber o corpo como veio da loja. */
declare module '*.json?raw' {
	const content: string;
	export default content;
}

/** Migração importada como texto, para a trava ler o que está no disco. */
declare module '*.sql?raw' {
	const content: string;
	export default content;
}

/** `import.meta.glob` do Vite, só com a forma usada nos testes: o conteúdo de cada arquivo como texto. */
interface ImportMeta {
	glob(pattern: string | string[], options: { query: '?raw'; import: 'default'; eager: true }): Record<string, string>;
}
