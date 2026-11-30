declare namespace Cloudflare {
	interface Env {
		/** Migrações do D1, injetadas pelo vitest.config.mts só nos testes. */
		TEST_MIGRATIONS: import('cloudflare:test').D1Migration[];
	}
}
