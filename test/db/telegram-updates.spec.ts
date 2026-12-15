import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { claimUpdate, pruneUpdates } from '../../src/db/telegram-updates';
import { NOW } from './helpers';

const DAY = 24 * 60 * 60 * 1000;

describe('claimUpdate', () => {
	it('só a primeira entrega de cada update passa', async () => {
		expect(await claimUpdate(env.DB, 100, NOW)).toBe(true);
		expect(await claimUpdate(env.DB, 100, NOW + 1000)).toBe(false);
		expect(await claimUpdate(env.DB, 101, NOW + 1000)).toBe(true);
	});
});

describe('pruneUpdates', () => {
	it('apaga só os recebidos antes do corte', async () => {
		await claimUpdate(env.DB, 1, NOW - 3 * DAY);
		await claimUpdate(env.DB, 2, NOW - DAY);
		expect(await pruneUpdates(env.DB, NOW - 2 * DAY)).toBe(1);
		// O apagado pode voltar a ser registrado; o que ficou continua barrado.
		expect(await claimUpdate(env.DB, 1, NOW)).toBe(true);
		expect(await claimUpdate(env.DB, 2, NOW)).toBe(false);
	});
});
