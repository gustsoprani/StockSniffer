import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { type AlertKey, applyAlertChanges, clearAlert, getActiveAlert, listActiveAlertTypes, openAlert } from '../../src/db/alerts';
import { NOW } from './helpers';

const restock: AlertKey = { subjectType: 'source', subjectId: 1, type: 'restock' };

describe('alerts', () => {
	it('abre uma vez e não repete enquanto estiver ativo', async () => {
		expect(await openAlert(env.DB, restock, '2', NOW)).toBe(true);
		expect(await openAlert(env.DB, restock, '3', NOW + 1)).toBe(false);

		const activeAlert = await getActiveAlert(env.DB, restock);
		expect(activeAlert).toMatchObject({ ...restock, value: '2', sentAt: NOW, clearedAt: null });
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
		const invalidKey = { ...restock, subjectType: 'user' } as unknown as AlertKey;
		await expect(openAlert(env.DB, invalidKey, null, NOW)).rejects.toThrow(/CHECK/);
	});
});

describe('listActiveAlertTypes e applyAlertChanges', () => {
	const subject = { subjectType: 'source', subjectId: 1 } as const;

	it('abre e encerra de uma vez; abrir o que já está ativo não faz nada', async () => {
		await openAlert(env.DB, { ...subject, type: 'low_stock' }, '2', NOW);
		await applyAlertChanges(
			env.DB,
			subject,
			{
				open: [
					{ type: 'target_price', value: '19000' },
					{ type: 'low_stock', value: '1' },
				],
				clear: ['source_failing'],
			},
			NOW + 1,
		);
		expect(await listActiveAlertTypes(env.DB, 'source', 1)).toEqual(new Set(['low_stock', 'target_price']));
		expect(await getActiveAlert(env.DB, { ...subject, type: 'low_stock' })).toMatchObject({ value: '2', sentAt: NOW });

		await applyAlertChanges(env.DB, subject, { open: [], clear: ['low_stock'] }, NOW + 2);
		expect(await listActiveAlertTypes(env.DB, 'source', 1)).toEqual(new Set(['target_price']));
		expect(await listActiveAlertTypes(env.DB, 'source', 2)).toEqual(new Set());
	});

	it('sem mudanças, não vai ao banco', async () => {
		await expect(applyAlertChanges(env.DB, subject, { open: [], clear: [] }, NOW)).resolves.toBeUndefined();
	});
});
