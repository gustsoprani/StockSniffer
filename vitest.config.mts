import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	plugins: [
		cloudflareTest(async () => {
			// Lidas no Node e passadas ao Worker de teste como binding; o setup aplica no D1 local.
			const migrations = await readD1Migrations('./migrations');
			return {
				wrangler: { configPath: './wrangler.jsonc' },
				miniflare: { bindings: { TEST_MIGRATIONS: migrations } },
			};
		}),
	],
	test: {
		setupFiles: ['./test/setup.ts'],
	},
});
