import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createProduct, getProduct } from '../../src/db/products';
import { createStore, getStore, getStoreByDomain } from '../../src/db/stores';
import { NOW } from './helpers';

describe('products', () => {
	it('cria e lê, com preço-alvo opcional', async () => {
		const p = await createProduct(env.DB, { name: 'Bermuda de teste', desiredSize: 'M' }, NOW);
		expect(p).toEqual({ id: p.id, name: 'Bermuda de teste', desiredSize: 'M', targetPriceCents: null, active: true, createdAt: NOW });
		expect(await getProduct(env.DB, p.id)).toEqual(p);

		const comAlvo = await createProduct(env.DB, { name: 'Calça', desiredSize: '42', targetPriceCents: 25000 }, NOW);
		expect(comAlvo.targetPriceCents).toBe(25000);
	});

	it('rejeita preço-alvo zero ou negativo', async () => {
		await expect(createProduct(env.DB, { name: 'X', desiredSize: 'M', targetPriceCents: 0 }, NOW)).rejects.toThrow(/CHECK/);
	});

	it('devolve null para id inexistente', async () => {
		expect(await getProduct(env.DB, 999)).toBeNull();
	});
});

describe('stores', () => {
	it('normaliza o domínio e nasce aberta, sem checagem agendada', async () => {
		const s = await createStore(env.DB, { domain: 'WWW.Loja.com.br', adapterId: 'uoou', name: 'Loja' }, NOW);
		expect(s.domain).toBe('loja.com.br');
		expect(s.status).toBe('open');
		expect(s.statusSince).toBe(NOW);
		expect(s.nextCheckAt).toBeNull();
		expect(s.homeLinkCount).toBeNull();
		expect(await getStore(env.DB, s.id)).toEqual(s);
	});

	it('acha a loja pela URL de um produto, com ou sem www', async () => {
		const s = await createStore(env.DB, { domain: 'loja.com.br', adapterId: 'uoou', name: 'Loja' }, NOW);
		expect((await getStoreByDomain(env.DB, 'https://www.loja.com.br/produto/x?cor=preta'))?.id).toBe(s.id);
		expect((await getStoreByDomain(env.DB, 'loja.com.br'))?.id).toBe(s.id);
		expect(await getStoreByDomain(env.DB, 'outra.com.br')).toBeNull();
	});

	it('não aceita o mesmo domínio duas vezes', async () => {
		await createStore(env.DB, { domain: 'loja.com.br', adapterId: 'uoou', name: 'Loja' }, NOW);
		await expect(
			createStore(env.DB, { domain: 'www.loja.com.br', adapterId: 'uoou', name: 'Loja 2' }, NOW),
		).rejects.toThrow(/UNIQUE/);
	});

	it('rejeita status fora de open/closed', async () => {
		const s = await createStore(env.DB, { domain: 'loja.com.br', adapterId: 'uoou', name: 'Loja' }, NOW);
		await expect(env.DB.prepare(`UPDATE stores SET status = 'paused' WHERE id = ?`).bind(s.id).run()).rejects.toThrow(/CHECK/);
	});
});
