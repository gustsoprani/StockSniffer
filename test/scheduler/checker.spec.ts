import { createScheduledController, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DAILY_CRON } from '../../src/config';
import { getSource } from '../../src/db/sources';
import type { Source } from '../../src/db/types';
import worker from '../../src/index';
import { Checker, getChecker } from '../../src/scheduler/checker';
import { MENU } from '../../src/telegram/menu';
import { NOW, brokenDb, createProduct, createSource, createStore } from '../db/helpers';
import { HOUR, MINUTE } from '../report/helpers';
import { messageUpdate } from '../telegram/helpers';
import nuvemshop from '../fixtures/nuvemshop-produto.html?raw';
import partial from '../fixtures/uoou-produto-parcial.html?raw';

// Domínio reservado (RFC 2606): se o fetch falso falhar, a busca não chega a loja nenhuma.
const PRODUCT_URL = 'https://loja.example/produto/calca';

let source: Source;
let fetchSpy: MockInstance<typeof fetch>;

beforeEach(async () => {
	// O Durable Object roda no mesmo isolate dos testes, então ele também usa este fetch.
	fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(partial, { status: 200 }));
	const store = await createStore(env.DB, { domain: 'loja.example', adapterId: 'uoou', name: 'Loja' }, NOW);
	const product = await createProduct(env.DB, { name: 'Calça', desiredSize: '42' }, NOW);
	source = await createSource(env.DB, { productId: product.id, storeId: store.id, url: PRODUCT_URL, sizeLabel: '42' }, NOW);
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe('Checker (Durable Object)', () => {
	it('checkOne checa a fonte, devolve o resultado e registra no log quem pediu', async () => {
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		const report = await getChecker(env).checkOne(source.id, NOW, 'bot');
		expect(report).toMatchObject({ sourceId: source.id, outcome: 'ok', state: { priceCents: 20000 } });
		expect(fetchSpy).toHaveBeenCalledOnce();
		expect(log).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ message: 'checagem', origin: 'bot', sourceId: source.id, outcome: 'ok' }),
		);
	});

	it('o alerta que sai pelo Checar também vai para o log, com a origem', async () => {
		await env.DB.prepare('UPDATE products SET target_price_cents = 30000').run();
		fetchSpy.mockImplementation(async (input) =>
			String(input instanceof Request ? input.url : input).startsWith('https://api.telegram.org/')
				? Response.json({ ok: true, result: {} })
				: new Response(partial),
		);
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		await getChecker(env).checkOne(source.id, NOW, 'bot');
		expect(log).toHaveBeenCalledWith(
			expect.objectContaining({ message: 'alerta', origin: 'bot', sourceId: source.id, types: 'target_price' }),
		);
	});

	it('lista sai como texto no log, para dar para filtrar no painel', async () => {
		await env.DB.prepare("UPDATE sources SET size_label = '42|XGG|99'").run();
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		await getChecker(env).checkOne(source.id, NOW, 'dev');
		expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'checagem', missingSizes: 'XGG, 99' }));

		// Treze horas depois, nem a peça nem a loja foram lidas de novo, e o Telegram não diz como está o webhook.
		fetchSpy.mockImplementation(async (input) => Response.json({ ok: !String(input).endsWith('/getWebhookInfo'), result: {} }));
		await getChecker(env).runDaily(NOW + 13 * HOUR, false);
		expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'resumo', problems: 'stale, store_unread, webhook_unknown' }));
	});

	it('checkStoreOne registra a visita à home no log', async () => {
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		await getChecker(env).checkStoreOne(source.storeId, NOW, 'dev');
		expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'loja', origin: 'dev', storeId: source.storeId }));
	});

	it('runDue registra cada checagem no log', async () => {
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		await getChecker(env).runDue(NOW);
		expect(log).toHaveBeenCalledWith(
			expect.objectContaining({
				message: 'checagem',
				origin: 'cron',
				sourceId: source.id,
				outcome: 'ok',
				nextCheckInMin: expect.any(Number),
			}),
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
				types: 'target_price',
				error: expect.stringContaining('recusou'),
			}),
		);
	});

	it('preview lê a página com o módulo da loja e não grava nada', async () => {
		const url = 'https://www.loja-uoou.com.br/produto/calca';
		expect(await getChecker(env).preview(url, 'uoou')).toMatchObject({
			outcome: 'ok',
			adapterId: 'uoou',
			snapshot: { title: 'PRODUTO DE TESTE', priceCents: 20000 },
			siteName: null,
		});
		// Sem o módulo, a página diz a plataforma.
		expect(await getChecker(env).preview('https://loja-nova.example/produto/calca')).toMatchObject({ outcome: 'ok', adapterId: 'uoou' });
		expect(fetchSpy).toHaveBeenCalledTimes(2);
		expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM sources').first('n')).toBe(1);
	});

	it('na Nuvemshop, a prévia e a checagem trocam a .webp pela foto que o Telegram mostra', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const asked: string[] = [];
		fetchSpy.mockImplementation(async (input, init) => {
			if (init?.method !== 'HEAD') return new Response(nuvemshop);
			asked.push(String(input));
			return new Response(null, { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
		});
		const url = 'https://loja-nova.example/produtos/peca';
		const jpg = 'https://acdn-us.mitiendanube.com/stores/000/000/000/products/produto-teste-640-0.jpg';
		expect(await getChecker(env).preview(url)).toMatchObject({ outcome: 'ok', snapshot: { imageUrl: jpg } });

		const store = await createStore(env.DB, { domain: 'loja-nova.example', adapterId: 'nuvemshop', name: 'Loja nova' }, NOW);
		const target = { productId: source.productId, storeId: store.id, url, sizeLabel: 'G' };
		const { id } = await createSource(env.DB, target, NOW);
		await getChecker(env).checkOne(id, NOW, 'dev');
		expect((await getSource(env.DB, id))?.imageUrl).toBe(jpg);
		expect(asked).toEqual([jpg, jpg]);
	});

	it('runDue dá o sinal de vida só nos minutos múltiplos de 10, e a falha espera a segunda conferência', async () => {
		const watcher = 'https://vigia.example/uuid-de-teste';
		const watchedEnv = { ...env, HEALTHCHECK_URL: watcher };
		fetchSpy.mockImplementation(async (input) => new Response(String(input).startsWith(watcher) ? 'OK' : partial));
		vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		// O alerta preso não se resolve com a checagem, então a falha continua lá nas conferências seguintes.
		await env.DB.prepare('UPDATE sources SET notify_attempts = 5, next_check_at = ?')
			.bind(NOW + 9 * HOUR)
			.run();

		// Uma instância nova por minuto, como em produção: entre um Cron e outro, o objeto sai da memória.
		await runInDurableObject(getChecker(env), async (_, state) => {
			for (let minute = 0; minute <= 20; minute++) {
				await new Checker(state, watchedEnv).runDue(NOW + minute * MINUTE);
			}
		});

		expect(fetchSpy.mock.calls.map(([input]) => String(input))).toEqual([watcher, `${watcher}/fail`, `${watcher}/fail`]);
	});

	describe('Telegram recusando mensagens', () => {
		const watcher = 'https://vigia.example/uuid-de-teste';
		/** NOW é segunda às 9h em Brasília: a tarefa diária manda o resumo. */
		let telegramUp: boolean;
		let messages: string[];
		let pings: string[];

		beforeEach(async () => {
			telegramUp = false;
			messages = [];
			pings = [];
			fetchSpy.mockImplementation(async (input, init) => {
				const url = String(input);
				if (url.startsWith(watcher)) {
					pings.push(url === watcher ? 'ok' : 'fail');
					return new Response('OK');
				}
				if (url.endsWith('/getWebhookInfo')) return Response.json({ ok: true, result: { url: 'https://example.com/hook' } });
				if (!url.startsWith('https://api.telegram.org/')) return new Response(partial);
				if (!telegramUp) return Response.json({ ok: false, description: 'Unauthorized' }, { status: 401 });
				if (url.endsWith('/setMyCommands')) return Response.json({ ok: true, result: true });
				messages.push(JSON.parse(String(init?.body)).text);
				return Response.json({ ok: true, result: {} });
			});
			for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
			await env.DB.prepare('UPDATE sources SET last_checked_at = ?, next_check_at = ?')
				.bind(NOW, NOW + 11 * HOUR)
				.run();
		});

		/** Uma instância nova por chamada, como em produção. `from` e `to` em minutos depois de NOW. */
		async function cron(from: number, to: number) {
			await runInDurableObject(getChecker(env), async (_, state) => {
				const watched = { ...env, HEALTHCHECK_URL: watcher };
				for (let minute = from; minute <= to; minute += 10) await new Checker(state, watched).runDue(NOW + minute * MINUTE);
			});
		}
		const daily = (at: number) => runInDurableObject(getChecker(env), (_, state) => new Checker(state, env).runDaily(at));

		it('o vigia recebe falha a partir da segunda chamada, até a mensagem sair na tentativa de hora em hora', async () => {
			expect(await daily(NOW)).toMatchObject({ sent: 'none', unsent: 'weekly' });
			await cron(10, 50);
			expect(pings).toEqual(['ok', 'fail', 'fail', 'fail', 'fail']);

			telegramUp = true;
			await cron(60, 80);
			expect(pings.slice(5)).toEqual(['ok', 'ok', 'ok']);
			expect(messages).toEqual([expect.stringContaining('<b>Resumo da semana</b>')]);
		});

		it('o resumo de segunda continua sendo resumo se só sair na terça, e sai uma vez', async () => {
			await daily(NOW);
			telegramUp = true;
			const tuesday = NOW + 24 * HOUR;
			await env.DB.prepare('UPDATE sources SET last_checked_at = ?, next_check_at = ?')
				.bind(tuesday, tuesday + 11 * HOUR)
				.run();
			expect(await daily(tuesday)).toMatchObject({ sent: 'weekly' });
			expect(await daily(tuesday + MINUTE)).toMatchObject({ sent: 'none' });
			expect(messages).toHaveLength(1);
		});

		it('sem mensagem diária parada, um aviso curto mostra que o Telegram voltou', async () => {
			await env.DB.prepare('UPDATE products SET target_price_cents = 30000').run();
			await runInDurableObject(getChecker(env), (_, state) => new Checker(state, env).checkOne(source.id, NOW, 'dev'));
			await env.DB.prepare('UPDATE sources SET next_check_at = ?')
				.bind(NOW + 11 * HOUR)
				.run();
			telegramUp = true;
			await cron(10, 50);
			expect(messages).toEqual([]);
			await cron(60, 130);
			expect(messages).toEqual(['O Telegram voltou a aceitar meus avisos. Ele recusou o de 30/11 às 09:00.']);
			expect(pings.at(-1)).toBe('ok');
		});

		it('um alerta que sai limpa a falha', async () => {
			await env.DB.prepare('UPDATE products SET target_price_cents = 30000').run();
			const check = (at: number) =>
				runInDurableObject(getChecker(env), (_, state) => new Checker(state, env).checkOne(source.id, at, 'dev'));
			await check(NOW);
			telegramUp = true;
			await check(NOW + 2 * MINUTE);
			await cron(10, 90);
			expect(new Set(pings)).toEqual(new Set(['ok']));
			expect(messages).toHaveLength(1);
		});
	});

	describe('conferência diária que para num erro', () => {
		const watcher = 'https://vigia.example/uuid-de-teste';
		const TUESDAY = NOW + 24 * HOUR;
		/** A consulta que só a conferência diária faz. */
		const dailyBreaks = brokenDb(env.DB, (sql) => sql.includes("subject_type = 'source' AND type = ?"));
		let messages: string[];
		let pings: string[];

		beforeEach(() => {
			messages = [];
			pings = [];
			fetchSpy.mockImplementation(async (input, init) => {
				const url = String(input);
				if (url.startsWith(watcher)) {
					pings.push(url === watcher ? 'ok' : String(init?.body));
					return new Response('OK');
				}
				if (url.endsWith('/getWebhookInfo')) return Response.json({ ok: true, result: { url: 'https://example.com/hook' } });
				if (!url.startsWith('https://api.telegram.org/')) return new Response(partial);
				if (url.endsWith('/setMyCommands')) return Response.json({ ok: true, result: true });
				messages.push(JSON.parse(String(init?.body)).text.split('\n')[0]);
				return Response.json({ ok: true, result: {} });
			});
			for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
		});

		/** A peça falha sem que o alerta tenha saído: a conferência tem o que contar, e o vigia não. */
		async function seedFailing(at: number) {
			await env.DB.prepare("UPDATE sources SET last_outcome = 'unknown_page', fail_count = 3, last_checked_at = ?, next_check_at = ?")
				.bind(at, at + 23 * HOUR)
				.run();
		}

		/** Uma instância nova por chamada, como em produção. `from` e `to` em minutos depois de `start`. */
		async function cron(start: number, from: number, to: number, db = env.DB) {
			const watched = { ...env, DB: db, HEALTHCHECK_URL: watcher };
			await runInDurableObject(getChecker(env), async (_, state) => {
				for (let minute = from; minute <= to; minute += 10) await new Checker(state, watched).runDue(start + minute * MINUTE);
			});
		}
		const daily = (at: number, db = env.DB) =>
			runInDurableObject(getChecker(env), (_, state) => new Checker(state, { ...env, DB: db }).runDaily(at));

		it.each([
			['num dia comum, sai a conferência', TUESDAY, '<b>Robô com problema</b>'],
			['na segunda, sai o resumo', NOW, expect.stringContaining('<b>Resumo da semana</b>')],
		])('às 9h lança erro e, às 10h, é refeita: %s', async (_, nine, message) => {
			await seedFailing(nine);
			await expect(daily(nine, dailyBreaks)).rejects.toThrow('D1 fora do ar');
			await cron(nine, 10, 50);
			expect(messages).toEqual([]);
			await cron(nine, 60, 130);
			expect(messages).toEqual([message]);
			expect(new Set(pings)).toEqual(new Set(['ok']));
		});

		it('se ela continua dando erro, o vigia fica sabendo', async () => {
			await seedFailing(TUESDAY);
			await expect(daily(TUESDAY, dailyBreaks)).rejects.toThrow();
			await cron(TUESDAY, 10, 80, dailyBreaks);
			// A segunda tentativa é às 10h; a falha vai na segunda conferência seguida que a acha.
			expect(pings).toEqual([...Array(6).fill('ok'), 'a conferência diária não saiu', 'a conferência diária não saiu']);
			expect(messages).toEqual([]);
		});

		it('a conferência de domingo refeita na madrugada de segunda não vira o resumo', async () => {
			const sunday = NOW - 24 * HOUR;
			await seedFailing(sunday);
			await expect(daily(sunday, dailyBreaks)).rejects.toThrow();
			// 16 h depois das 9h de domingo: 1h de segunda.
			await cron(sunday, 16 * 60, 16 * 60);
			expect(messages).toEqual(['<b>Robô com problema</b>']);
		});
	});

	describe('loja bloqueando o robô há mais de 12 h', () => {
		const watcher = 'https://vigia.example/uuid-de-teste';
		let calls: string[];

		beforeEach(async () => {
			calls = [];
			fetchSpy.mockImplementation(async (input, init) => {
				const url = String(input);
				calls.push(url.startsWith('https://api.telegram.org/') ? JSON.parse(String(init?.body)).text.split('\n')[0] : url);
				return url === watcher ? new Response('OK') : Response.json({ ok: true, result: {} });
			});
			for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {});
			await env.DB.prepare('UPDATE stores SET block_streak = 7, blocked_until = ?, last_read_at = ?')
				.bind(NOW + HOUR, NOW - 13 * HOUR)
				.run();
		});

		const runDue = (minute: number, db = env.DB) => {
			const watched = { ...env, DB: db, HEALTHCHECK_URL: watcher };
			return runInDurableObject(getChecker(env), (_, state) => new Checker(state, watched).runDue(NOW + minute * MINUTE));
		};

		it('o aviso sai junto do sinal de vida, uma vez', async () => {
			const log = vi.spyOn(console, 'log').mockImplementation(() => {});
			await runDue(1);
			expect(calls).toEqual([]);
			await runDue(10);
			await runDue(20);
			expect(calls).toEqual(['<b>Loja bloqueando o robô: Loja</b>', watcher, watcher]);
			expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: 'alerta', storeId: source.storeId, types: 'store_blocked' }));
		});

		it('um erro nele não cala o sinal de vida', async () => {
			const db = brokenDb(env.DB, (sql) => sql.includes('COUNT(DISTINCT s.product_id)'));
			await runDue(10, db);
			expect(calls).toEqual([watcher]);
		});
	});

	it('Checar no meio da visita do Cron: uma busca, um alerta e um registro no histórico', async () => {
		await env.DB.prepare('UPDATE products SET target_price_cents = 30000').run();
		const page = Promise.withResolvers<void>();
		const visited: string[] = [];
		const messages: string[] = [];
		fetchSpy.mockImplementation(async (input) => {
			const url = String(input instanceof Request ? input.url : input);
			if (url.startsWith('https://api.telegram.org/')) {
				messages.push(url);
				return Response.json({ ok: true, result: {} });
			}
			visited.push(url);
			await page.promise;
			return new Response(partial);
		});
		const log = vi.spyOn(console, 'log').mockImplementation(() => {});
		const checker = getChecker(env);

		const cron = checker.runDue(NOW);
		await vi.waitFor(() => expect(visited).toHaveLength(1));
		const tap = checker.checkOne(source.id, NOW + 1000, 'bot');
		await vi.waitFor(() => expect(log).toHaveBeenCalledWith({ message: 'visita aproveitada', origin: 'bot', sourceId: source.id }));
		page.resolve();

		const [run, report] = await Promise.all([cron, tap]);
		expect(report).toMatchObject({ sourceId: source.id, outcome: 'ok', alerts: { types: ['target_price'] } });
		expect(run.checked).toEqual([report]);
		expect(visited).toEqual([PRODUCT_URL]);
		expect(messages).toHaveLength(1);
		expect(await env.DB.prepare('SELECT COUNT(*) AS n FROM snapshots').first('n')).toBe(1);
		expect(log.mock.calls.filter(([line]) => line.message === 'checagem')).toHaveLength(1);

		// Depois que a visita acaba, um novo toque visita a loja de novo.
		await checker.checkOne(source.id, NOW + MINUTE, 'bot');
		expect(visited).toHaveLength(2);
	});

	it('visitSettled espera a visita em andamento gravar', async () => {
		const page = Promise.withResolvers<void>();
		fetchSpy.mockImplementation(async () => {
			await page.promise;
			return new Response(partial);
		});
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const checker = getChecker(env);
		const visit = checker.checkOne(source.id, NOW, 'dev');
		await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalled());
		const settled = checker
			.visitSettled(source.id)
			.then(async () => env.DB.prepare('SELECT last_checked_at AS at FROM sources').first('at'));
		page.resolve();
		expect(await settled).toBe(NOW);
		await visit;
	});

	it('duas visitas à home da mesma loja ao mesmo tempo viram uma', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const checker = getChecker(env);
		const [a, b] = await Promise.all([
			checker.checkStoreOne(source.storeId, NOW, 'dev'),
			checker.checkStoreOne(source.storeId, NOW, 'dev'),
		]);
		expect(a).toEqual(b);
		expect(fetchSpy.mock.calls.filter(([input]) => new URL(String(input)).pathname === '/')).toHaveLength(1);
	});

	it('o comando do Telegram roda no Checker e responde no chat', async () => {
		const bodies: string[] = [];
		fetchSpy.mockImplementation(async (input, init) => {
			if (String(input).endsWith('/sendMessage')) bodies.push(String(init?.body));
			return Response.json({ ok: true, result: {} });
		});
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const checker = getChecker(env);
		await checker.receiveUpdate(messageUpdate('/lista'), NOW);
		await checker.receiveUpdate(messageUpdate('/lista'), NOW);
		expect(bodies).toHaveLength(1);
		expect(bodies[0]).toContain('Calça');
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
		expect(urls).not.toContain(PRODUCT_URL);
		expect(log.mock.calls.map(([line]) => line)).toContainEqual(expect.objectContaining({ message: 'resumo' }));
		// O menu do bot vai junto, com a tabela inteira.
		const menu = fetchSpy.mock.calls.filter(([input]) => String(input).endsWith('/setMyCommands'));
		expect(menu.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{ commands: MENU }]);
	});

	it('o menu recusado pelo Telegram não derruba a tarefa diária', async () => {
		fetchSpy.mockImplementation(async (input) => {
			const url = String(input);
			if (url.endsWith('/setMyCommands')) return Response.json({ ok: false, description: 'BOT_COMMAND_INVALID' }, { status: 400 });
			return Response.json({ ok: true, result: { url: 'https://example.com/hook', pending_update_count: 0 } });
		});
		vi.spyOn(console, 'log').mockImplementation(() => {});
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		await env.DB.prepare('UPDATE sources SET last_checked_at = ?, next_check_at = ?')
			.bind(NOW, NOW + HOUR)
			.run();

		expect(await getChecker(env).runDaily(NOW)).toMatchObject({ sent: 'weekly' });
		expect(error).toHaveBeenCalledExactlyOnceWith({
			message: 'menu do Telegram não foi atualizado',
			error: expect.stringContaining('BOT_COMMAND_INVALID'),
		});
	});

	it('o Cron roda uma execução do agendador no Checker', async () => {
		await worker.scheduled(createScheduledController({ scheduledTime: Date.now(), cron: '* * * * *' }), env);

		expect(fetchSpy).toHaveBeenCalledOnce();
		expect(await getSource(env.DB, source.id)).toMatchObject({ lastOutcome: 'ok', priceCents: 20000 });
	});
});
