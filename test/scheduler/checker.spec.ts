import { createScheduledController } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DAILY_CRON } from '../../src/config';
import { createProduct } from '../../src/db/products';
import { createSource, getSource } from '../../src/db/sources';
import { createStore } from '../../src/db/stores';
import type { Source } from '../../src/db/types';
import worker from '../../src/index';
import { getChecker } from '../../src/scheduler/checker';
import { NOW } from '../db/helpers';
import parcial from '../fixtures/uoou-produto-parcial.html?raw';

// Domínio reservado (RFC 2606): se o fetch falso falhar, a busca não chega a loja nenhuma.
const URL_PRODUTO = 'https://loja.example/produto/calca';

let source: Source;
let fetchSpy: MockInstance<typeof fetch>;

beforeEach(async () => {
	// O Durable Object roda no mesmo isolate dos testes, então ele também usa este fetch.
	fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(parcial, { status: 200 }));
	const store = await createStore(env.DB, { domain: 'loja.example', adapterId: 'uoou', name: 'Loja' }, NOW);
	const product = await createProduct(env.DB, { name: 'Calça', desiredSize: '42' }, NOW);
	source = await createSource(env.DB, { productId: product.id, storeId: store.id, url: URL_PRODUTO, sizeLabel: '42' }, NOW);
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('Checker (Durable Object)', () => {
	it('checkOne checa a fonte e devolve o resultado', async () => {
		const report = await getChecker(env).checkOne(source.id, NOW);
		expect(report).toMatchObject({ sourceId: source.id, outcome: 'ok', state: { priceCents: 29741 } });
		expect(fetchSpy).toHaveBeenCalledOnce();
	});

	it('runDue registra cada checagem no log', async () => {
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		await getChecker(env).runDue(NOW);
		expect(log).toHaveBeenCalledWith(
			expect.objectContaining({ message: 'checagem', sourceId: source.id, outcome: 'ok', nextCheckInMin: expect.any(Number) }),
		);
	});

	it('os alertas saem pelo Telegram com os secrets do Worker; o envio que falha vai para o log de erro', async () => {
		// Preço-alvo acima do preço: avisa já na primeira checagem.
		await env.DB.prepare('UPDATE products SET target_price_cents = 30000').run();
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.spyOn(console, 'log').mockImplementation(() => {});
		await getChecker(env).runDue(NOW);

		// Os testes usam um token falso (vitest.config.mts), e o fetch falso devolve HTML em vez do JSON do Telegram.
		// A fixture tem foto, então o alerta sai pelo sendPhoto.
		expect(fetchSpy).toHaveBeenCalledWith('https://api.telegram.org/bottelegram-token-de-teste/sendPhoto', expect.anything());
		expect(error).toHaveBeenCalledWith(
			expect.objectContaining({
				message: 'alerta',
				sourceId: source.id,
				types: ['target_price'],
				error: expect.stringContaining('recusou'),
			}),
		);
	});

	it('preview lê a página com o módulo da loja e não grava nada', async () => {
		const url = 'https://www.loja-uoou.com.br/produto/calca';
		expect(await getChecker(env).preview(url, 'uoou')).toMatchObject({
			outcome: 'ok',
			adapterId: 'uoou',
			snapshot: { title: 'CALÇA DE TESTE ESCURA', priceCents: 29741 },
			siteName: null,
		});
		// Sem o módulo, a página diz a plataforma.
		expect(await getChecker(env).preview('https://loja-nova.example/produto/calca')).toMatchObject({ outcome: 'ok', adapterId: 'uoou' });
		expect(fetchSpy).toHaveBeenCalledTimes(2);
		expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM sources').first('n')).toBe(1);
	});

	it('runDue sem fonte vencida não checa nada', async () => {
		expect(await getChecker(env).runDue(NOW - 1)).toEqual({ stores: [], checked: [], errors: [] });
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});

describe('scheduled', () => {
	it('o cron diário roda a tarefa diária e não checa lojas', async () => {
		fetchSpy.mockImplementation(async (input) => {
			const url = String(input instanceof Request ? input.url : input);
			if (url.endsWith('/getWebhookInfo'))
				return Response.json({ ok: true, result: { url: 'https://example.com/hook', pending_update_count: 0 } });
			return Response.json({ ok: true, result: {} });
		});
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(console, 'error').mockImplementation(() => {});

		await worker.scheduled(createScheduledController({ scheduledTime: Date.now(), cron: DAILY_CRON }), env);

		const urls = fetchSpy.mock.calls.map(([input]) => String(input instanceof Request ? input.url : input));
		expect(urls.some((u) => u.endsWith('/getWebhookInfo'))).toBe(true);
		expect(urls).not.toContain(URL_PRODUTO);
		expect(log.mock.calls.map(([line]) => line)).toContainEqual(expect.objectContaining({ message: 'resumo' }));
	});

	it('o Cron roda uma execução do agendador no Checker', async () => {
		await worker.scheduled(createScheduledController({ scheduledTime: Date.now(), cron: '* * * * *' }), env);

		expect(fetchSpy).toHaveBeenCalledOnce();
		expect(await getSource(env.DB, source.id)).toMatchObject({ lastOutcome: 'ok', priceCents: 29741 });
	});
});
