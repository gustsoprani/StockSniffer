import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

describe('GET /health', () => {
	it('responde ok', async () => {
		const response = await exports.default.fetch('https://example.com/health');
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ ok: true });
	});

	it('devolve 404 para rota desconhecida', async () => {
		const response = await exports.default.fetch('https://example.com/qualquer');
		expect(response.status).toBe(404);
	});
});
