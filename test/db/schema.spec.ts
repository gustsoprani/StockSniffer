import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { seed } from './helpers';

describe('migrações', () => {
	it('cria todas as tabelas', async () => {
		const { results } = await env.DB.prepare(
			`SELECT name FROM sqlite_master
			 WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'
			 ORDER BY name`,
		).all<{ name: string }>();
		expect(results.map((r) => r.name)).toEqual([
			'alerts',
			'd1_migrations',
			'pending_actions',
			'products',
			'snapshots',
			'sources',
			'stores',
			'telegram_updates',
		]);
	});

	it('cada teste começa com o banco vazio (1/2: grava)', async () => {
		await seed(env.DB);
		const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM sources').first<{ n: number }>();
		expect(row?.n).toBe(1);
	});

	it('cada teste começa com o banco vazio (2/2: confere)', async () => {
		const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM sources').first<{ n: number }>();
		expect(row?.n).toBe(0);
	});
});
