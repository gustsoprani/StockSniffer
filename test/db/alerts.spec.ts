import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { type AlertKey, clearAlert, getActiveAlert, openAlert } from '../../src/db/alerts';
import { NOW } from './helpers';

const restock: AlertKey = { subjectType: 'source', subjectId: 1, type: 'restock' };

describe('alerts', () => {
	it('abre uma vez e não repete enquanto estiver ativo', async () => {
		expect(await openAlert(env.DB, restock, '2', NOW)).toBe(true);
		expect(await openAlert(env.DB, restock, '3', NOW + 1)).toBe(false);

		const ativo = await getActiveAlert(env.DB, restock);
		expect(ativo).toMatchObject({ ...restock, value: '2', sentAt: NOW, clearedAt: null });
	});

	it('volta a disparar depois de encerrado', async () => {
		await openAlert(env.DB, restock, null, NOW);
		expect(await clearAlert(env.DB, restock, NOW + 10)).toBe(true);
		expect(await getActiveAlert(env.DB, restock)).toBeNull();
		expect(await clearAlert(env.DB, restock, NOW + 11)).toBe(false);
		expect(await openAlert(env.DB, restock, null, NOW + 20)).toBe(true);
	});

	it('trata assunto e tipo como chaves independentes', async () => {
		expect(await openAlert(env.DB, restock, null, NOW)).toBe(true);
		expect(await openAlert(env.DB, { ...restock, subjectId: 2 }, null, NOW)).toBe(true);
		expect(await openAlert(env.DB, { ...restock, type: 'low_stock' }, null, NOW)).toBe(true);
		expect(await openAlert(env.DB, { subjectType: 'store', subjectId: 1, type: 'store_closed' }, null, NOW)).toBe(true);
	});

	it('rejeita subject_type inválido em vez de ignorar', async () => {
		const invalido = { ...restock, subjectType: 'user' } as unknown as AlertKey;
		await expect(openAlert(env.DB, invalido, null, NOW)).rejects.toThrow(/CHECK/);
	});
});
