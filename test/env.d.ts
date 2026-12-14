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
