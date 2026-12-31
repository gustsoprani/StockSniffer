import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
	plugins: [
		cloudflareTest(async () => {
			// Lidas no Node e passadas ao Worker de teste como binding; o setup aplica no D1 local.
			const migrations = await readD1Migrations('./migrations');
			return {
				wrangler: { configPath: './wrangler.jsonc' },
				miniflare: {
					// Só nos testes: o Vitest procura este módulo do Node em cada arquivo, e sem ele a saída enche de aviso.
					compatibilityFlags: ['enable_nodejs_inspector_module'],
					// Os do .dev.vars são de verdade; com estes, nenhum teste fala com o bot real.
					bindings: {
						TEST_MIGRATIONS: migrations,
						TELEGRAM_TOKEN: 'telegram-token-de-teste',
						TELEGRAM_CHAT_ID: '0',
						// No .dev.vars costuma ser 1, e no CI não existe: sem fixar, as mensagens sairiam diferentes.
						DEV_ROUTES: '0',
					},
				},
			};
		}),
	],
	test: {
		setupFiles: ['./test/setup.ts'],
	},
});
