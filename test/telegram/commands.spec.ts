import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { type CheckReport, checkSource } from '../../src/check/check-source';
import { LIST_PAGE_SIZE, PENDING_ACTION_TTL_MS, RESERVATION_MS } from '../../src/config';
import { openAlert } from '../../src/db/alerts';
import { getProduct, setProductActive } from '../../src/db/products';
import { insertSnapshot } from '../../src/db/snapshots';
import { getSource, listSourcesWithStore } from '../../src/db/sources';
import { blockStore, getStore } from '../../src/db/stores';
import type { PageFetcher } from '../../src/fetcher';
import { type BotContext, handleUpdate } from '../../src/telegram/commands';
import type { InlineButton } from '../../src/telegram/client';
import { MENU } from '../../src/telegram/menu';
import type { Outcome, Snapshot } from '../../src/db/types';
import { HISTORY_READ_LIMIT } from '../../src/telegram/product-actions';
import { historyMessage } from '../../src/telegram/views/product';
import { NOW, createProduct, createSource, seed } from '../db/helpers';
import partial from '../fixtures/uoou-produto-parcial.html?raw';
import { CHAT_ID, callbackUpdate, fakeBot, messageUpdate } from './helpers';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

/** og:image da fixture parcial. */
const PHOTO =
	'https://adaptive-images.uooucdn.com.br/tr:w-1100,h-1594,c-at_max,pr-true,q-90/a00001-teste00001/pv/00/00/00/00000000000000000000000001.jpg';

function fixtureFetcher(html = partial): PageFetcher {
	return async (url) => ({ requestedUrl: url, finalUrl: url, status: 200, headers: new Headers(), html });
}

/** Bot falso e Checker que roda a checagem aqui mesmo, com a fixture (ou `fetcher`) no lugar da loja. */
function setup(fetcher: PageFetcher = fixtureFetcher()) {
	const telegram = fakeBot();
	const checked: number[] = [];
	const ctx: BotContext = {
		db: env.DB,
		bot: telegram.bot,
		checker: {
			checkOne: (sourceId, now) => {
				checked.push(sourceId);
				return checkSource(env.DB, sourceId, now, { fetcher, random: () => 0.5, notify: telegram.bot.send });
			},
			preview: async () => {
				throw new Error('os testes do /add ficam em add.spec.ts');
			},
			visitSettled: async () => {},
		},
		chatId: CHAT_ID,
		now: NOW,
	};
	return {
		...telegram,
		ctx,
		checked,
		run: (text: string) => handleUpdate(messageUpdate(text), ctx),
		click: (data: string, buttons?: InlineButton[][]) => handleUpdate(callbackUpdate(data, buttons), ctx),
	};
}

/** Uma checagem ok às 09:00 (horário de Brasília): tamanho 42 com 2 unidades, e o estoque baixo abre em silêncio. */
async function checkAtNow(sourceId: number, html = partial) {
	return checkSource(env.DB, sourceId, NOW, { fetcher: fixtureFetcher(html), random: () => 0.5, notify: async () => {} });
}

const BROKEN = partial.replace('id="product-variants"', 'id="outro"');

const BLOCKED: PageFetcher = async (url) => ({ requestedUrl: url, finalUrl: url, status: 429, headers: new Headers(), html: '' });

async function closeStore(storeId: number, since: number) {
	await env.DB.prepare(`UPDATE stores SET status = 'closed', status_since = ?, closed_url = 'https://x/senha' WHERE id = ?`)
		.bind(since, storeId)
		.run();
}

async function count(table: string): Promise<number> {
	const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
	return row?.n ?? 0;
}

describe('ajuda e mensagens sem comando', () => {
	it.each(['/ajuda', '/start', '/AJUDA', '/ajuda@stock_sniffer_bot'])('%s lista os comandos', async (command) => {
		const { run, sent } = setup();
		await run(command);
		expect(sent).toHaveLength(1);
		expect(sent[0].html.split('\n')[0]).toBe('<b>Comandos</b>');
		expect(sent[0].html).toContain('/cancelar: desiste de uma pergunta do bot');
	});

	it('o /ajuda lista os comandos do menu, na mesma ordem', async () => {
		const { run, sent } = setup();
		await run('/ajuda');
		const listed = sent[0].html.split('\n').slice(1, MENU.length + 1);
		expect(listed.map((line) => line.split(':')[0])).toEqual(MENU.map((c) => `/${c.command}`));
	});

	it.each(MENU.map((c) => c.command))('o /%s, que está no menu, tem resposta', async (command) => {
		const { run, sent } = setup();
		await run(`/${command}`);
		expect(sent.length).toBeGreaterThan(0);
		expect(sent[0].html).not.toContain('Comando desconhecido');
	});

	it('texto sem comando e comando desconhecido', async () => {
		const { run, sent } = setup();
		await run('oi');
		await run('');
		await run('/comprar 1');
		expect(sent.map((m) => m.html)).toEqual([
			'Não entendi. O /ajuda mostra os comandos.',
			'Não entendi. O /ajuda mostra os comandos.',
			'Comando desconhecido: /comprar. O /ajuda mostra os comandos.',
		]);
	});
});

describe('/lista: painel', () => {
	it('sem produtos', async () => {
		const { run, sent } = setup();
		await run('/lista');
		expect(sent).toEqual([{ html: 'Nenhum produto cadastrado.', buttons: [[{ text: 'Atualizar', callbackData: 'ls:0' }]] }]);
	});

	const LEGEND = '🟢 tem · 🔴 esgotou · ⚠️ falha · ⏸️ pausada';

	/** O texto dos botões dos produtos, sem a linha da navegação. */
	const labels = (message: { buttons?: InlineButton[][] }) => message.buttons?.slice(0, -1).map((row) => row[0].text);

	it('uma mensagem só, com o estado e o preço de cada produto no botão, e o Atualizar', async () => {
		const { product, source } = await seed(env.DB);
		await checkAtNow(source.id);
		const other = await createProduct(env.DB, { name: 'Camiseta <nova>', desiredSize: 'M', targetPriceCents: 9990 }, NOW);
		await createSource(
			env.DB,
			{ productId: other.id, storeId: source.storeId, url: 'https://loja-exemplo.com.br/camiseta', sizeLabel: 'M' },
			NOW,
		);

		const { run, sent } = setup();
		await run('/lista');
		expect(sent).toEqual([
			{
				html: `<b>2 produtos</b> · 1 com o seu tamanho\n${LEGEND}`,
				buttons: [
					[{ text: '🟢 Calça de teste · 190,00', callbackData: `pv:${product.id}:0` }],
					[{ text: '⚠️ Camiseta <nova>', callbackData: `pv:${other.id}:0` }],
					[{ text: 'Atualizar', callbackData: 'ls:0' }],
				],
			},
		]);
	});

	it('esgotado, loja fechada e pausado: cada um com o seu símbolo, e nenhum conta como disponível', async () => {
		const { product, source } = await seed(env.DB);
		await checkAtNow(source.id);
		const { run, sent } = setup();

		await env.DB.prepare('UPDATE sources SET available = 0').run();
		await run('/lista');
		expect(sent[0].html.split('\n')[0]).toBe('<b>1 produto</b> · nenhum com o seu tamanho');
		expect(labels(sent[0])).toEqual(['🔴 Calça de teste · 190,00']);

		await env.DB.prepare('UPDATE sources SET available = 1').run();
		await closeStore(source.storeId, NOW - HOUR);
		await run('/lista');
		expect(sent[1].html).toContain('nenhum com o seu tamanho');
		expect(labels(sent[1])).toEqual(['⚠️ Calça de teste · 190,00']);

		// Pausado vale mais que o problema: ninguém está visitando a peça.
		await setProductActive(env.DB, product.id, false, NOW);
		await run('/lista');
		expect(labels(sent[2])).toEqual(['⏸️ Calça de teste · 190,00']);
	});

	it('loja bloqueando o robô: problema na lista, e o /status diz até quando', async () => {
		const { product, source } = await seed(env.DB);
		await checkAtNow(source.id);
		await checkSource(env.DB, source.id, NOW + 10 * MINUTE, { fetcher: BLOCKED, random: () => 0.5 });

		const { run, sent } = setup();
		await run('/lista');
		expect(labels(sent[0])).toEqual(['⚠️ Calça de teste · 190,00']);

		await run(`/status ${product.id}`);
		const lines = sent[1].html.split('\n');
		expect(lines).toContain('Loja bloqueando o robô até 30/11 às 09:40 (1 tentativa bloqueada; última leitura em 30/11 às 09:00)');
		// O relógio do teste está em 09:00, mas o dia é o mesmo: basta a hora.
		expect(lines).toContain('Última tentativa às 09:10: robô bloqueado · próxima às 09:40');
	});

	it('loja em espera por causa de outra peça: a peça lida antes também fica com problema, até a espera acabar', async () => {
		const { source } = await seed(env.DB);
		await checkAtNow(source.id);
		await blockStore(env.DB, source.storeId, { streak: 1, until: NOW + HOUR });
		const s = setup();
		await s.run('/lista');
		s.ctx.now = NOW + HOUR;
		await s.run('/lista');
		expect(s.sent.map(labels)).toEqual([['⚠️ Calça de teste · 190,00'], ['🟢 Calça de teste · 190,00']]);
	});

	it('peça pausada com a espera da loja já vencida: não diz que ela está bloqueando', async () => {
		const { product, source } = await seed(env.DB);
		await checkAtNow(source.id);
		await checkSource(env.DB, source.id, NOW + 10 * MINUTE, { fetcher: BLOCKED, random: () => 0.5 });
		await setProductActive(env.DB, product.id, false, NOW + 11 * MINUTE);

		const { run, sent, ctx } = setup();
		ctx.now = NOW + 24 * HOUR;
		await run(`/status ${product.id}`);
		expect(sent[0].html).toContain('Última tentativa em 30/11 às 09:10: robô bloqueado');
		expect(sent[0].html).not.toContain('bloqueando o robô até');
	});

	it('loja em espera: a outra fonte vencida mostra o fim da espera, não "na fila agora"', async () => {
		const { product, store, source } = await seed(env.DB);
		const other = await createSource(
			env.DB,
			{ productId: product.id, storeId: store.id, url: 'https://www.loja-exemplo.com.br/produto/outra', sizeLabel: 'M' },
			NOW - HOUR,
		);
		await checkSource(env.DB, source.id, NOW - 10 * MINUTE, { fetcher: BLOCKED, random: () => 0.5 });
		expect((await getSource(env.DB, other.id))?.nextCheckAt).toBe(NOW - HOUR);

		const { run, sent } = setup();
		await run(`/status ${product.id}`);
		const nextLines = sent[0].html.split('\n').filter((line) => line.includes('próxima'));
		expect(nextLines).toEqual(['Última tentativa às 08:50: robô bloqueado · próxima às 09:20', 'Ainda não checada · próxima às 09:20']);
	});

	it('última checagem com erro: problema, com o último preço conhecido', async () => {
		const { source } = await seed(env.DB);
		await checkAtNow(source.id);
		await checkSource(env.DB, source.id, NOW + HOUR, { fetcher: fixtureFetcher(BROKEN), random: () => 0.5 });

		const { run, sent } = setup();
		await run('/lista');
		expect(labels(sent[0])).toEqual(['⚠️ Calça de teste · 190,00']);
	});

	it('nome comprido encolhe para o preço caber no botão', async () => {
		const { product, source } = await seed(env.DB);
		await checkAtNow(source.id);
		const { run, sent } = setup();
		for (const name of ['Camiseta oversized preta listra', 'Camiseta oversized preta listras', 'Camiseta oversized de algodão com bolso']) {
			await env.DB.prepare('UPDATE products SET name = ? WHERE id = ?').bind(name, product.id).run();
			await run('/lista');
		}
		const texts = sent.flatMap((m) => labels(m) ?? []);
		expect(texts).toEqual([
			'🟢 Camiseta oversized preta listra · 190,00',
			'🟢 Camiseta oversized preta listr… · 190,00',
			'🟢 Camiseta oversized de algodão… · 190,00',
		]);
	});

	it('peça com dois links: basta um ter o tamanho, e o preço é o menor entre os que têm', async () => {
		const { product, store, source } = await seed(env.DB);
		const other = await createSource(
			env.DB,
			{ productId: product.id, storeId: store.id, url: 'https://www.loja-exemplo.com.br/produto/outra', sizeLabel: '42' },
			NOW,
		);
		await checkAtNow(source.id);
		const set = (id: number, available: number, cents: number, outcome = 'ok') =>
			env.DB.prepare('UPDATE sources SET available = ?, price_cents = ?, pix_price_cents = NULL, last_outcome = ? WHERE id = ?')
				.bind(available, cents, outcome, id)
				.run();
		const s = setup();
		const show = async () => {
			await s.run('/lista');
			return labels(s.sent.at(-1) ?? {})?.[0];
		};

		await set(source.id, 1, 20000);
		await set(other.id, 0, 15000);
		expect(await show()).toBe('🟢 Calça de teste · 200,00');
		await set(other.id, 1, 15000);
		expect(await show()).toBe('🟢 Calça de teste · 150,00');
		await set(source.id, 0, 20000);
		await set(other.id, 0, 15000);
		expect(await show()).toBe('🔴 Calça de teste · 150,00');
		// Esgotada num link e sem leitura no outro: não dá para dizer que esgotou.
		await set(other.id, 0, 15000, 'network_error');
		expect(await show()).toBe('⚠️ Calça de teste · 150,00');
		await env.DB.prepare('UPDATE sources SET active = 0').run();
		expect(await show()).toBe('⏸️ Calça de teste · 150,00');
	});

	it(`${LIST_PAGE_SIZE} produtos por página; os botões trocam a página na mesma mensagem`, async () => {
		const { store, source } = await seed(env.DB);
		// Só esta tem o tamanho, na primeira página: o cabeçalho conta a lista toda em qualquer página.
		await checkAtNow(source.id);
		for (let i = 0; i < 19; i++) {
			const p = await createProduct(env.DB, { name: `Produto ${i} `.padEnd(120, 'x'), desiredSize: 'G' }, NOW);
			await createSource(env.DB, { productId: p.id, storeId: store.id, url: `https://loja-exemplo.com.br/p/${i}`, sizeLabel: 'G' }, NOW);
		}

		const s = setup();
		await s.run('/lista');
		expect(s.sent).toHaveLength(1);
		expect(s.sent[0].html.split('\n')[0]).toBe('<b>20 produtos</b> · 1 com o seu tamanho · página 1 de 3');
		expect(s.sent[0].buttons).toHaveLength(LIST_PAGE_SIZE + 1);
		expect(s.sent[0].buttons?.at(-1)).toEqual([
			{ text: 'Atualizar', callbackData: 'ls:0' },
			{ text: 'Próxima ›', callbackData: 'ls:1' },
		]);

		await s.click('ls:1');
		const second = s.texts[0];
		expect(second.messageId).toBe(50);
		expect(second.message.html.split('\n')[0]).toBe('<b>20 produtos</b> · 1 com o seu tamanho · página 2 de 3');
		expect(second.message.buttons?.[0][0]).toMatchObject({ callbackData: expect.stringMatching(/^pv:\d+:1$/) });
		expect(second.message.buttons?.at(-1)).toEqual([
			{ text: '‹ Anterior', callbackData: 'ls:0' },
			{ text: 'Atualizar', callbackData: 'ls:1' },
			{ text: 'Próxima ›', callbackData: 'ls:2' },
		]);

		// Página que não existe mais (a lista encolheu): mostra a última.
		await s.click('ls:9');
		expect(s.texts[1].message.html.split('\n')[0]).toBe('<b>20 produtos</b> · 1 com o seu tamanho · página 3 de 3');
		expect(s.texts[1].message.buttons).toHaveLength(4 + 1);
		for (const { message } of s.texts) expect(message.html.length).toBeLessThanOrEqual(4096);
		expect(s.sent).toHaveLength(1);
		expect(s.answers).toHaveLength(2);
	});

	it('o produto abre o cartão do /status no lugar, com a foto como prévia e as ações', async () => {
		const { product, source } = await seed(env.DB);
		await checkAtNow(source.id);
		const s = setup();
		await s.run(`/status ${product.id}`);

		await s.click(`pv:${product.id}:1`);
		expect(s.texts).toEqual([
			{
				messageId: 50,
				message: {
					html: s.sent[0].html,
					previewUrl: PHOTO,
					buttons: [
						[{ text: 'Abrir na loja', url: source.url }],
						[
							{ text: 'Checar', callbackData: `pk:${product.id}:1` },
							{ text: 'Histórico', callbackData: `ph:${product.id}:1` },
						],
						[
							{ text: 'Preço-alvo', callbackData: `pa:${product.id}:1` },
							{ text: 'Tamanhos', callbackData: `pt:${product.id}:1` },
						],
						[
							{ text: 'Pausar', callbackData: `pp:${product.id}:1` },
							{ text: 'Remover', callbackData: `pr:${product.id}:1` },
						],
						[{ text: '‹ Voltar', callbackData: 'ls:1' }],
					],
				},
			},
		]);
		expect(s.answers).toEqual([{ callbackId: 'clique-1', text: undefined }]);
	});

	it('Pausar e Retomar no cartão', async () => {
		const { product } = await seed(env.DB);
		const s = setup();
		await s.click(`pp:${product.id}:0`);
		expect((await getProduct(env.DB, product.id))?.active).toBe(false);
		expect(s.texts[0].message.buttons?.[3][0]).toEqual({ text: 'Retomar', callbackData: `pp:${product.id}:0` });
		expect(s.texts[0].message.html).toContain('<b>Loja Exemplo</b> · tamanho 42 · sem preço-alvo · pausado');
		expect(s.answers[0].text).toBe('Pausado: Calça de teste');

		await s.click(`pp:${product.id}:0`);
		expect((await getProduct(env.DB, product.id))?.active).toBe(true);
		expect(s.answers[1].text).toBe('Retomado: Calça de teste');
	});

	it('Checar roda a checagem e mostra o cartão atualizado', async () => {
		const { product, source } = await seed(env.DB);
		const s = setup();
		await s.click(`pk:${product.id}:0`);
		expect(s.checked).toEqual([source.id]);
		expect(s.answers[0].text).toBe('Checando...');
		const lines = s.texts[0].message.html.split('\n');
		// Deu certo: o estoque e o preço estão no cartão logo abaixo, e o topo só confirma o toque.
		expect(lines.slice(0, 3)).toEqual(['<b>Checado agora</b> (30/11 às 09:00)', '', `<b>#${product.id} Calça de teste</b>`]);
		expect(lines).toContain('Checada às 09:00 · próxima às 09:10');
	});

	it('Checar com duas fontes: só a que deu errado ganha uma linha', async () => {
		const { product, source, store } = await seed(env.DB);
		const second = { productId: product.id, storeId: store.id, url: 'https://loja-exemplo.com.br/outra', sizeLabel: '42' };
		await createSource(env.DB, second, NOW);
		const s = setup();
		const { checkOne } = s.ctx.checker;
		s.ctx.checker = {
			...s.ctx.checker,
			checkOne: async (id, now, origin) => {
				if (id !== source.id) throw new Error('sem memória');
				return checkOne(id, now, origin);
			},
		};
		await s.click(`pk:${product.id}:0`);
		expect(s.texts[0].message.html.split('\n').slice(0, 3)).toEqual([
			'<b>Checado agora</b> (30/11 às 09:00)',
			'Loja Exemplo: a checagem falhou (sem memória).',
			'',
		]);
	});

	it.each([
		[
			'salto que espera a segunda leitura',
			{ jump: { type: 'price_drop', confirmed: false } },
			'cartão R$ 200,00 (mudança grande, a confirmar)',
		],
		['alerta que não saiu', { alerts: { types: ['restock'], error: 'HTTP 502' } }, 'O alerta não saiu: HTTP 502'],
	] satisfies Array<[string, Partial<CheckReport>, string]>)(
		'Checar que deu certo, mas com %s: continua detalhado',
		async (_name, extra, detail) => {
			const { product } = await seed(env.DB);
			const s = setup();
			s.ctx.checker = {
				...s.ctx.checker,
				checkOne: async (id, now) => ({
					sourceId: id,
					outcome: 'ok',
					state: { priceCents: 20000, pixPriceCents: null, listPriceCents: null, available: true, stock: 2 },
					snapshotRecorded: false,
					nextCheckAt: now + 3 * MINUTE,
					...extra,
				}),
			};
			await s.click(`pk:${product.id}:0`);
			const top = s.texts[0].message.html.split(`<b>#${product.id}`)[0];
			expect(top).toContain('Loja Exemplo: 2 unidades');
			expect(top).toContain(detail);
		},
	);

	it('Checar com tudo desativado diz que não há o que checar', async () => {
		const { product, source } = await seed(env.DB);
		await env.DB.prepare('UPDATE sources SET active = 0 WHERE id = ?').bind(source.id).run();
		const s = setup();
		await s.click(`pk:${product.id}:0`);
		expect(s.texts[0].message.html.split('\n')[1]).toBe('Nenhuma fonte ativa para checar.');
	});

	it('Checar com a loja bloqueando: visita mesmo assim e diz o que aconteceu', async () => {
		const { product, store } = await seed(env.DB);
		await blockStore(env.DB, store.id, { streak: 2, until: NOW + HOUR });
		const s = setup(BLOCKED);
		await s.click(`pk:${product.id}:0`);
		expect(s.checked).toHaveLength(1);
		const lines = s.texts[0].message.html.split('\n');
		expect(lines[1]).toBe('Loja Exemplo: robô bloqueado (HTTP 429). Próxima checagem: 30/11 às 11:00.');
		expect(lines).toContain('Loja bloqueando o robô até 30/11 às 11:00 (3 tentativas seguidas bloqueadas)');
	});

	it('o cartão aberto sem Checar não mostra resultado', async () => {
		const { product } = await seed(env.DB);
		const s = setup();
		await s.click(`pv:${product.id}:0`);
		expect(s.texts[0].message.html).not.toContain('Checado agora');
	});

	it('Histórico troca pelo histórico, com o Voltar para o cartão', async () => {
		const { product, source } = await seed(env.DB);
		await checkAtNow(source.id);
		const s = setup();
		await s.click(`ph:${product.id}:2`);
		expect(s.texts[0].message.html.split('\n')[0]).toBe(`<b>Histórico: #${product.id} Calça de teste</b>`);
		expect(s.texts[0].message.richHtml).toContain('<table compact striped>');
		expect(s.texts[0].message.buttons).toEqual([[{ text: '‹ Voltar', callbackData: `pv:${product.id}:2` }]]);
	});

	it('Preço-alvo pergunta em mensagem nova, e a resposta grava; o cartão continua no lugar', async () => {
		const { product } = await seed(env.DB);
		const s = setup();
		await s.click(`pa:${product.id}:0`);
		await s.run('189,90');
		expect(s.sent.map((m) => m.html)).toEqual([
			`Qual o preço-alvo de #${product.id} Calça de teste (hoje sem alvo)? Mande o valor, como 189,90, ou off para tirar.`,
			`Preço-alvo de #${product.id} Calça de teste: R$ 189,90. Vale a partir da próxima checagem.`,
		]);
		expect((await getProduct(env.DB, product.id))?.targetPriceCents).toBe(18990);
		expect(s.texts).toEqual([]);
		expect(s.answers).toEqual([{ callbackId: 'clique-1', text: undefined }]);
	});

	it('Tamanhos abre a escolha do /tamanhos em mensagem nova', async () => {
		const { product, source } = await seed(env.DB);
		await checkAtNow(source.id);
		const s = setup();
		await s.click(`pt:${product.id}:0`);
		await s.run('48');
		expect(s.sent[0].buttons?.at(-1)?.map((b) => b.text)).toEqual(['Salvar', 'Cancelar']);
		expect((await getSource(env.DB, source.id))?.sizeLabel).toBe('48');
		expect(s.texts).toEqual([]);
	});

	it('Tamanhos sem nada para escolher encerra a pergunta anterior: o texto seguinte não vira preço-alvo', async () => {
		const { product } = await seed(env.DB);
		const s = setup();
		await s.click(`pa:${product.id}:0`);
		// A peça ainda não foi lida, então não há tamanhos para mostrar.
		await s.click(`pt:${product.id}:0`);
		await s.run('189,90');
		expect(s.sent.at(-1)?.html).toBe('Não entendi. O /ajuda mostra os comandos.');
		expect((await getProduct(env.DB, product.id))?.targetPriceCents).toBeNull();
	});

	it('Remover pede confirmação no lugar; confirmado, apaga e volta para a lista', async () => {
		const { product } = await seed(env.DB);
		const s = setup();
		await s.click(`pr:${product.id}:0`);
		expect(s.texts[0].message.html).toContain(`<b>Remover #${product.id} Calça de teste?</b>`);
		expect(s.texts[0].message.buttons).toEqual([
			[
				{ text: 'Remover', callbackData: `px:${product.id}:0`, style: 'danger' },
				{ text: 'Cancelar', callbackData: `pv:${product.id}:0` },
			],
		]);
		expect(await getProduct(env.DB, product.id)).not.toBeNull();

		await s.click(`px:${product.id}:0`);
		expect(await getProduct(env.DB, product.id)).toBeNull();
		expect(s.texts[1].message.html).toBe('Nenhum produto cadastrado.');
		expect(s.answers[1].text).toBe(`Removido: #${product.id} Calça de teste`);
	});

	it('produto que não existe mais: avisa e mostra a lista', async () => {
		await seed(env.DB);
		const s = setup();
		await s.click('pv:999:0');
		expect(s.answers[0].text).toBe('Esse produto não existe mais.');
		expect(s.texts[0].message.html.split('\n')[0]).toBe('<b>1 produto</b> · nenhum com o seu tamanho');
	});
});

describe('/status', () => {
	it('detalhes da fonte, alertas ativos, foto e botões', async () => {
		const { product, source } = await seed(env.DB);
		await checkAtNow(source.id);

		const { run, sent } = setup();
		await run(`/status ${product.id}`);
		expect(sent[0].html).toBe(
			[
				`<b>#${product.id} Calça de teste</b>`,
				'<b>Loja Exemplo</b> · tamanho 42 · sem preço-alvo',
				'',
				'<b>2 unidades</b>',
				'Pix R$ 190,00 · cartão R$ 200,00',
				'De R$ 235,30',
				'',
				'Checada às 09:00 · próxima às 09:10',
				'Alertas ativos: estoque baixo',
			].join('\n'),
		);
		expect(sent[0].photoUrl).toBe(PHOTO);
		expect(sent[0].buttons).toEqual([
			[
				{ text: 'Abrir na loja', url: source.url },
				{ text: 'Pausar', callbackData: `pause:${product.id}` },
			],
		]);
	});

	it('preço de referência só quando é diferente do preço de agora, e do mesmo tipo dele', async () => {
		const { product, source } = await seed(env.DB);
		await checkAtNow(source.id);
		const { run, sent } = setup();
		const reference = async (set: string) => {
			await env.DB.prepare(`UPDATE sources SET ${set} WHERE id = ?`).bind(source.id).run();
			await run(`/status ${product.id}`);
			return sent
				.at(-1)
				?.html.split('\n')
				.find((line) => line.startsWith('Preço de referência'));
		};
		expect(await reference('anchor_pix_cents = 21000, anchor_card_cents = 22000')).toBe('Preço de referência: R$ 210,00 no Pix');
		expect(await reference('anchor_pix_cents = 19000')).toBeUndefined();
		expect(await reference('pix_price_cents = NULL')).toBe('Preço de referência: R$ 220,00 no cartão');
		expect(await reference('anchor_card_cents = NULL')).toBeUndefined();
	});

	it('com dois links, cada um tem a sua loja e o seu tamanho, e o preço-alvo fica no topo', async () => {
		const { product, store, source } = await seed(env.DB);
		await createSource(
			env.DB,
			{ productId: product.id, storeId: store.id, url: 'https://www.loja-exemplo.com.br/produto/outra', sizeLabel: 'M' },
			NOW,
		);
		await checkAtNow(source.id);
		await env.DB.batch([
			env.DB.prepare('UPDATE products SET target_price_cents = 18000'),
			env.DB.prepare("UPDATE sources SET active = 0 WHERE size_label = 'M'"),
			env.DB.prepare('UPDATE sources SET available = 0, list_price_cents = NULL, pix_price_cents = NULL WHERE id = ?').bind(source.id),
			env.DB.prepare('DELETE FROM alerts'),
		]);
		const { run, sent } = setup();
		await run(`/status ${product.id}`);
		expect(sent[0].html).toBe(
			[
				`<b>#${product.id} Calça de teste</b>`,
				'alvo R$ 180,00',
				'',
				'<b>Loja Exemplo</b> · tamanho 42',
				'<b>Esgotado</b>',
				'Cartão R$ 200,00',
				'',
				'Checada às 09:00 · próxima às 09:10',
				'',
				'<b>Loja Exemplo</b> · tamanho M · fonte pausada',
				'Ainda não checada',
			].join('\n'),
		);
	});

	it('peça vencida na fila', async () => {
		const { product, source } = await seed(env.DB);
		await checkAtNow(source.id);
		const s = setup();
		s.ctx.now = NOW + 10 * MINUTE;
		await s.run(`/status ${product.id}`);
		expect(s.sent[0].html).toContain('Checada às 09:00 · próxima na fila agora');
	});

	it('fonte com falha mostra o erro; produto pausado ganha o botão Retomar', async () => {
		const { product, source } = await seed(env.DB);
		await checkSource(env.DB, source.id, NOW, { fetcher: fixtureFetcher(BROKEN), random: () => 0.5 });
		await setProductActive(env.DB, product.id, false, NOW);

		const { run, sent } = setup();
		await run(`/status #${product.id}`);
		const html = sent[0].html;
		expect(html).toContain('Última tentativa às 09:00: o módulo não conseguiu ler a página, 1 falha\n');
		expect(html).toMatch(/\nErro: .+/);
		expect(html).not.toContain('próxima');
		expect(html).not.toContain('Pix');
		expect(sent[0].photoUrl).toBeUndefined();
		expect(sent[0].buttons?.[0][1]).toEqual({ text: 'Retomar', callbackData: `resume:${product.id}` });
	});

	it('id inválido ou produto que não existe', async () => {
		const { run, sent } = setup();
		await run('/status abc');
		await run('/status 99');
		expect(sent.map((m) => m.html)).toEqual([
			// O Telegram mostra o &quot; como aspas.
			'Não entendi o id &quot;abc&quot;. Mande só /status para escolher o produto.',
			'O produto #99 não existe. Mande só /status para escolher o produto.',
		]);
	});
});

describe('fonte com mais de um tamanho', () => {
	/** A fonte da fixture vigiando o 42 (2 unidades) e o 48 (3 unidades), checada às 09:00. */
	async function seedTwoSizes() {
		const seeded = await seed(env.DB);
		await env.DB.prepare("UPDATE sources SET size_label = '42|48' WHERE id = ?").bind(seeded.source.id).run();
		await checkAtNow(seeded.source.id);
		return seeded;
	}

	it('/status e /historico mostram cada tamanho com o seu estoque, sem a soma', async () => {
		const { product } = await seedTwoSizes();
		const s = setup();
		await s.run(`/status ${product.id}`);
		const status = s.sent[0].html.split('\n');
		expect(status).toContain('<b>42 2 unidades · 48 3 unidades</b>');
		expect(status.some((line) => line.startsWith('Meu tamanho:'))).toBe(false);

		await s.run(`/historico ${product.id}`);
		expect(s.sent[1].html).toContain('30/11 às 09:00 · 42 2 unidades · 48 3 unidades · Pix R$ 190,00 · cartão R$ 200,00');
		expect(s.sent[1].richHtml).toContain('<td align="left">42 2 un.<br>48 3 un.</td>');
	});

	it('o /checar mostra cada tamanho', async () => {
		const { product } = await seedTwoSizes();
		const s = setup();
		await s.run(`/checar ${product.id}`);
		expect(s.sent[0].html.split('\n')[1]).toMatch(/^Loja Exemplo: 42 2 unidades · 48 3 unidades · Pix/);
	});
});

describe('escolha do produto por botão', () => {
	it('sem o id, mostra um botão por produto; o toque roda o comando', async () => {
		const { product, source, store } = await seed(env.DB);
		await checkAtNow(source.id);
		const other = await createProduct(env.DB, { name: 'Camiseta', desiredSize: 'M' }, NOW);
		await createSource(
			env.DB,
			{ productId: other.id, storeId: store.id, url: 'https://loja-exemplo.com.br/camiseta', sizeLabel: 'M' },
			NOW,
		);

		const s = setup();
		await s.run('/status');
		expect(s.sent).toEqual([
			{
				html: 'Qual produto para o /status?',
				buttons: [
					[{ text: `#${product.id} Calça de teste`, callbackData: `cmd:status:${product.id}` }],
					[{ text: `#${other.id} Camiseta`, callbackData: `cmd:status:${other.id}` }],
				],
			},
		]);

		await s.click(`cmd:status:${product.id}`);
		expect(s.answers).toEqual([{ callbackId: 'clique-1', text: undefined }]);
		expect(s.sent[1].html.split('\n')[0]).toBe(`<b>#${product.id} Calça de teste</b>`);
		expect(s.sent[1].photoUrl).toBe(PHOTO);
	});

	it('/pausar mostra só os ativos; /retomar, só os pausados', async () => {
		const { product, store } = await seed(env.DB);
		const paused = await createProduct(env.DB, { name: 'Pausado', desiredSize: 'M' }, NOW);
		await createSource(
			env.DB,
			{ productId: paused.id, storeId: store.id, url: 'https://loja-exemplo.com.br/pausado', sizeLabel: 'M' },
			NOW,
		);
		await setProductActive(env.DB, paused.id, false, NOW);

		const s = setup();
		await s.run('/pausar');
		await s.run('/retomar');
		expect(s.sent.map((m) => m.buttons)).toEqual([
			[[{ text: `#${product.id} Calça de teste`, callbackData: `cmd:pausar:${product.id}` }]],
			[[{ text: `#${paused.id} Pausado`, callbackData: `cmd:retomar:${paused.id}` }]],
		]);

		await s.click(`cmd:retomar:${paused.id}`);
		expect((await getProduct(env.DB, paused.id))?.active).toBe(true);
		s.sent.length = 0;
		await s.run('/retomar');
		expect(s.sent.map((m) => m.html)).toEqual(['Nenhum produto pausado.']);
	});

	it('sem produtos', async () => {
		const s = setup();
		await s.run('/historico');
		expect(s.sent.map((m) => m.html)).toEqual(['Nenhum produto cadastrado.']);
	});
});

describe('/historico', () => {
	it('últimos registros, do mais novo para o mais antigo, e o menor preço', async () => {
		const { product, source } = await seed(env.DB);
		await checkAtNow(source.id);
		await checkSource(env.DB, source.id, NOW + HOUR, {
			fetcher: fixtureFetcher(partial.replaceAll('"price":20000', '"price":18800')),
			random: () => 0.5,
		});

		const { run, sent } = setup();
		await run(`/histórico ${product.id}`);
		const lines = sent[0].html.split('\n');
		expect(lines[0]).toBe(`<b>Histórico: #${product.id} Calça de teste</b>`);
		const newer = lines.findIndex((l) => l.startsWith('desde 30/11 às 10:00 · 2 unidades'));
		expect(lines.slice(1, 3)).toEqual(['', '<b>Loja Exemplo</b> · tamanho 42']);
		expect(lines.at(-2)).toBe('');
		const older = lines.indexOf('30/11 às 09:00 · 2 unidades · Pix R$ 190,00 · cartão R$ 200,00');
		expect(newer).toBeGreaterThan(0);
		expect(older).toBeGreaterThan(newer);
		expect(lines.at(-1)).toMatch(/^Menor preço: Pix R\$ [\d.,]+ · cartão R\$ 188,00$/);
	});

	describe('períodos', () => {
		const DAY = 24 * HOUR;

		/** Grava um registro por item, do mais antigo para o mais novo: o tamanho 42 com `stock` e o 48 com `other`. */
		async function record(sourceId: number, items: ReadonlyArray<{ at: number; stock: number; other?: number }>) {
			for (const { at, stock, other = 3 } of items) {
				await insertSnapshot(env.DB, {
					sourceId,
					checkedAt: at,
					priceCents: 20000,
					pixPriceCents: null,
					listPriceCents: null,
					available: stock > 0,
					stock: stock > 0 ? stock : null,
					sizes: [
						{ label: '42', available: stock > 0, ...(stock > 0 && { stock }) },
						{ label: '48', available: true, stock: other },
					],
				});
			}
			await setOutcome(sourceId, 'ok');
		}

		/** O resultado da última checagem. */
		async function setOutcome(sourceId: number, outcome: Outcome) {
			await env.DB.prepare('UPDATE sources SET last_outcome = ? WHERE id = ?').bind(outcome, sourceId).run();
		}

		async function periodLines(productId: number): Promise<string[]> {
			const { run, sent } = setup();
			await run(`/historico ${productId}`);
			return sent[0].html.split('\n').filter((line) => line.endsWith('cartão R$ 200,00') && !line.startsWith('Menor'));
		}

		it('dias seguidos iguais viram uma linha; mudanças no mesmo dia ficam separadas, com a hora', async () => {
			const { product, source } = await seed(env.DB);
			await record(source.id, [
				{ at: NOW, stock: 0 },
				{ at: NOW + DAY, stock: 2 },
				{ at: NOW + DAY + HOUR, stock: 0 },
				{ at: NOW + 2 * DAY, stock: 2 },
				// Só o 48 mudou: na tela é o mesmo estado.
				{ at: NOW + 3 * DAY, stock: 2, other: 1 },
				{ at: NOW + 4 * DAY, stock: 2 },
			]);
			expect(await periodLines(product.id)).toEqual([
				'desde 02/12 · 2 unidades · cartão R$ 200,00',
				'01/12 às 10:00 · esgotado · cartão R$ 200,00',
				'01/12 às 09:00 · 2 unidades · cartão R$ 200,00',
				'30/11 às 09:00 · esgotado · cartão R$ 200,00',
			]);
		});

		it('registros iguais no mesmo dia mostram a hora em que o período começou', async () => {
			const { product, source } = await seed(env.DB);
			await record(source.id, [
				{ at: NOW, stock: 2 },
				{ at: NOW + HOUR, stock: 2, other: 1 },
			]);
			expect(await periodLines(product.id)).toEqual(['desde 30/11 às 09:00 · 2 unidades · cartão R$ 200,00']);
		});

		it('peça que não está sendo lida mostra até quando se sabe, e não "desde"', async () => {
			const { product, source, store } = await seed(env.DB);
			await record(source.id, [
				{ at: NOW, stock: 2 },
				{ at: NOW + 2 * DAY, stock: 2 },
			]);
			const known = ['30/11 a 02/12 · 2 unidades · cartão R$ 200,00'];
			const current = ['desde 30/11 · 2 unidades · cartão R$ 200,00'];
			expect(await periodLines(product.id)).toEqual(current);

			await setProductActive(env.DB, product.id, false, NOW);
			expect(await periodLines(product.id)).toEqual(known);
			await setProductActive(env.DB, product.id, true, NOW);
			expect(await periodLines(product.id)).toEqual(current);

			// A leitura suspeita não conta como falha, mas também não diz como a peça está.
			for (const outcome of ['network_error', 'suspect', 'blocked'] as const) {
				await setOutcome(source.id, outcome);
				expect(await periodLines(product.id)).toEqual(known);
			}
			await setOutcome(source.id, 'ok');
			expect(await periodLines(product.id)).toEqual(current);

			await closeStore(store.id, NOW);
			expect(await periodLines(product.id)).toEqual(known);
		});

		it('mostra os 10 períodos mais novos, por mais registros que cada um tenha', async () => {
			const { product, source } = await seed(env.DB);
			const items = Array.from({ length: 24 }, (_, i) => ({ at: NOW + i * DAY, stock: 1 + (Math.floor(i / 2) % 2) }));
			await record(source.id, items);
			const lines = await periodLines(product.id);
			expect(lines).toHaveLength(10);
			expect(lines[0]).toMatch(/^desde 22\/12 /);
			expect(lines[9]).toMatch(/^04\/12 a 05\/12 /);
		});

		it('período que começou antes do que foi lido: não inventa o começo', async () => {
			const { product, source } = await seed(env.DB);
			const days = Array.from({ length: HISTORY_READ_LIMIT + 1 }, (_, i) => ({ at: NOW + (i - HISTORY_READ_LIMIT) * DAY, stock: 2 }));
			await record(source.id, days.slice(1));
			expect(await periodLines(product.id)).toEqual(['desde 23/08 · 2 unidades · cartão R$ 200,00']);
			await record(source.id, days.slice(0, 1));
			expect(await periodLines(product.id)).toEqual(['até 30/11 · 2 unidades · cartão R$ 200,00']);
			await record(source.id, [{ at: NOW + DAY, stock: 0 }]);
			expect(await periodLines(product.id)).toEqual([
				'desde 01/12 às 09:00 · esgotado · cartão R$ 200,00',
				'até 30/11 · 2 unidades · cartão R$ 200,00',
			]);
		});
	});

	describe('tabela', () => {
		const snapshot = (hours: number, overrides: Partial<Snapshot>): Snapshot => ({
			id: 0,
			sourceId: 0,
			checkedAt: NOW + hours * HOUR,
			priceCents: 120000,
			pixPriceCents: null,
			listPriceCents: null,
			available: true,
			stock: null,
			sizes: [],
			...overrides,
		});
		/** As células de cada linha, sem as tags. */
		const cells = (html: string) =>
			[...html.matchAll(/<tr>(.*?)<\/tr>/g)].map(([, row]) => [...row.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/g)].map(([, text]) => text));

		async function history(snapshots: Snapshot[], name = 'Calça de teste') {
			const { product, source } = await seed(env.DB);
			await env.DB.prepare("UPDATE sources SET last_outcome = 'ok'").run();
			const [loaded] = await listSourcesWithStore(env.DB, product.id);
			expect(loaded.id).toBe(source.id);
			const lowest = { lowestPixCents: null, lowestCardCents: 120000, recentPixCents: null, recentCardCents: null };
			return historyMessage({ ...product, id: 7, name }, [{ source: loaded, snapshots, truncated: false, lowest }]);
		}

		it('título, loja, uma linha por período com os preços à direita e o menor preço', async () => {
			const { richHtml = '' } = await history(
				[snapshot(1, { stock: 2, pixPriceCents: 114000 }), snapshot(0, { available: false })],
				'A & B',
			);
			expect(richHtml).toBe(
				[
					'<p><b>Histórico: #7 A &amp; B</b></p><p><b>Loja Exemplo</b> · tamanho 42</p><table compact striped>',
					'<tr><th align="left">Período</th><th align="left">Estoque</th><th align="right">Pix</th><th align="right">Cartão</th></tr>',
					'<tr><td align="left">desde 30/11 às 10:00</td><td align="left">2 un.</td><td align="right">1.140,00</td><td align="right">1.200,00</td></tr>',
					'<tr><td align="left">30/11 às 09:00</td><td align="left">esgotado</td><td align="right">-</td><td align="right">1.200,00</td></tr>',
					'</table><p>Menor preço: cartão R$ 1.200,00</p>',
				].join(''),
			);
		});

		it('loja sem preço no Pix não tem a coluna; sem a contagem, o estoque é "disponível"', async () => {
			expect(cells((await history([snapshot(0, {})])).richHtml ?? '')).toEqual([
				['Período', 'Estoque', 'Cartão'],
				['desde 30/11 às 09:00', 'disponível', '1.200,00'],
			]);
		});

		it('só os 10 períodos mais novos', async () => {
			const snapshots = Array.from({ length: 12 }, (_, i) => snapshot(-i, { stock: 1 + (i % 2) }));
			expect(cells((await history(snapshots)).richHtml ?? '')).toHaveLength(11);
		});

		it('sem nenhum registro, vai só o texto', async () => {
			expect(await history([])).not.toHaveProperty('richHtml');
		});
	});

	it('fonte sem registros', async () => {
		const { product } = await seed(env.DB);
		const { run, sent } = setup();
		await run(`/historico ${product.id}`);
		expect(sent[0].html).toContain('<b>Loja Exemplo</b> · tamanho 42\nSem registros ainda.');
	});
});

describe('/checar', () => {
	it('adia a fonte, checa pelo Checker, guarda a foto e responde com o resultado', async () => {
		const { product, source } = await seed(env.DB);
		const s = setup();
		let nextBeforeCheck: number | undefined;
		const checkOne = s.ctx.checker.checkOne;
		s.ctx.checker = {
			...s.ctx.checker,
			checkOne: async (id, now, origin) => {
				expect(origin).toBe('bot');
				nextBeforeCheck = (await getSource(env.DB, id))?.nextCheckAt;
				return checkOne(id, now, origin);
			},
		};

		await s.run(`/checar ${product.id}`);
		expect(s.checked).toEqual([source.id]);
		expect(nextBeforeCheck).toBe(NOW + RESERVATION_MS);
		expect(s.sent.at(-1)?.html).toBe(
			[
				`<b>Checagem: #${product.id} Calça de teste</b>`,
				'Loja Exemplo: 2 unidades · Pix R$ 190,00 · cartão R$ 200,00. Próxima checagem: 30/11 às 09:10.',
			].join('\n'),
		);
		expect(await getSource(env.DB, source.id)).toMatchObject({ lastCheckedAt: NOW, nextCheckAt: NOW + 10 * MINUTE, imageUrl: PHOTO });
	});

	it('salto de valor esperando a segunda leitura: a resposta diz que ainda falta confirmar', async () => {
		const { product } = await seed(env.DB);
		const s = setup();
		s.ctx.checker = {
			...s.ctx.checker,
			checkOne: async (id, now) => ({
				sourceId: id,
				outcome: 'ok',
				state: { priceCents: 20000, pixPriceCents: 9990, listPriceCents: null, available: true, stock: 2 },
				snapshotRecorded: false,
				nextCheckAt: now + 3 * MINUTE,
				jump: { type: 'price_drop', confirmed: false },
			}),
		};
		await s.run(`/checar ${product.id}`);
		expect(s.sent.at(-1)?.html.split('\n')[1]).toBe(
			'Loja Exemplo: 2 unidades · Pix R$ 99,90 · cartão R$ 200,00 (mudança grande, a confirmar). Próxima checagem: 30/11 às 09:03.',
		);
	});

	it('loja fechada fica de fora; erro do Checker vira uma linha da resposta', async () => {
		const { product, store } = await seed(env.DB);
		await createSource(
			env.DB,
			{ productId: product.id, storeId: store.id, url: 'https://loja-exemplo.com.br/outra', sizeLabel: '42' },
			NOW,
		);
		const s = setup();
		s.ctx.checker = {
			...s.ctx.checker,
			checkOne: async () => {
				throw new Error('o Durable Object caiu');
			},
		};
		await s.run(`/checar ${product.id}`);
		expect(s.sent[0].html.split('\n').slice(1)).toEqual([
			'Loja Exemplo: a checagem falhou (o Durable Object caiu).',
			'Loja Exemplo: a checagem falhou (o Durable Object caiu).',
		]);

		await closeStore(store.id, NOW - HOUR);
		s.sent.length = 0;
		await s.run(`/checar ${product.id}`);
		expect(s.sent[0].html.split('\n').slice(1)).toEqual([
			'Loja Exemplo: loja fechada desde 30/11 às 08:00. A home é checada a cada 15 min.',
			'Loja Exemplo: loja fechada desde 30/11 às 08:00. A home é checada a cada 15 min.',
		]);
	});

	it('loja bloqueando o robô: o /checar visita mesmo assim, e a resposta tira a loja da espera', async () => {
		const { product, store, source } = await seed(env.DB);
		await blockStore(env.DB, store.id, { streak: 2, until: NOW + HOUR });
		const s = setup();
		await s.run(`/checar ${product.id}`);
		expect(s.checked).toEqual([source.id]);
		expect(s.sent[0].html.split('\n')[1]).toBe(
			'Loja Exemplo: 2 unidades · Pix R$ 190,00 · cartão R$ 200,00. Próxima checagem: 30/11 às 09:10.',
		);
		expect(await getStore(env.DB, store.id)).toMatchObject({ blockStreak: 0, blockedUntil: null, lastReadAt: NOW });
	});

	it('se a loja bloquear no toque, as outras fontes dela ficam de fora', async () => {
		const { product, store, source } = await seed(env.DB);
		await createSource(
			env.DB,
			{ productId: product.id, storeId: store.id, url: 'https://www.loja-exemplo.com.br/produto/outra', sizeLabel: 'M' },
			NOW,
		);
		const s = setup(BLOCKED);
		await s.run(`/checar ${product.id}`);
		expect(s.checked).toEqual([source.id]);
		expect(s.sent[0].html.split('\n').slice(1)).toEqual([
			'Loja Exemplo: robô bloqueado (HTTP 429). Próxima checagem: 30/11 às 09:30.',
			'Loja Exemplo: não visitada, a loja acabou de bloquear o robô. Próxima tentativa em 30/11 às 09:30.',
		]);
	});

	it('produto sem fonte ativa', async () => {
		const { product, source } = await seed(env.DB);
		await env.DB.prepare('UPDATE sources SET active = 0 WHERE id = ?').bind(source.id).run();
		const s = setup();
		await s.run(`/checar ${product.id}`);
		expect(s.checked).toEqual([]);
		expect(s.sent[0].html).toBe(`<b>Checagem: #${product.id} Calça de teste</b>\nNenhuma fonte ativa para checar.`);
	});
});

describe('/alvo', () => {
	it.each([
		['189,90', 18990],
		['189.90', 18990],
		['189', 18900],
		['R$ 1.189,90', 118990],
	])('/alvo 1 %s grava %i centavos', async (value, cents) => {
		const { product } = await seed(env.DB);
		const { run, sent } = setup();
		await run(`/alvo ${product.id} ${value}`);
		expect((await getProduct(env.DB, product.id))?.targetPriceCents).toBe(cents);
		expect(sent[0].html).toMatch(/^Preço-alvo de #\d+ Calça de teste: R\$ [\d.,]+\. Vale a partir da próxima checagem\.$/);
	});

	it('off tira o alvo', async () => {
		const { product } = await seed(env.DB);
		const { run, sent } = setup();
		await run(`/alvo ${product.id} 189`);
		await run(`/alvo ${product.id} off`);
		expect((await getProduct(env.DB, product.id))?.targetPriceCents).toBeNull();
		expect(sent[1].html).toBe(`Preço-alvo de #${product.id} Calça de teste removido.`);
	});

	it('valor que não é preço', async () => {
		const { product } = await seed(env.DB);
		const { run, sent } = setup();
		await run(`/alvo ${product.id} barato`);
		await run(`/alvo ${product.id} 0`);
		expect(sent.map((m) => m.html)).toEqual([
			'Preço inválido: barato. Exemplos: 189,90, 189 ou R$ 1.189,90.',
			'Preço inválido: 0. Exemplos: 189,90, 189 ou R$ 1.189,90.',
		]);
		expect((await getProduct(env.DB, product.id))?.targetPriceCents).toBeNull();
	});

	it('sem o valor, pergunta e espera a próxima mensagem; resposta inválida pergunta de novo', async () => {
		const { product } = await seed(env.DB);
		const s = setup();
		await s.run(`/alvo ${product.id}`);
		await s.run('barato');
		// Foto ou figurinha: chega sem texto.
		await s.run('');
		await s.run('189,90');
		await s.run('199,90');
		expect(s.sent.map((m) => m.html)).toEqual([
			`Qual o preço-alvo de #${product.id} Calça de teste (hoje sem alvo)? Mande o valor, como 189,90, ou off para tirar.`,
			'Preço inválido: barato. Mande de novo, como 189,90, ou /cancelar para desistir.',
			'Mande o preço-alvo em texto, como 189,90, ou /cancelar para desistir.',
			`Preço-alvo de #${product.id} Calça de teste: R$ 189,90. Vale a partir da próxima checagem.`,
			// Respondida a pergunta, texto solto volta a não ser entendido.
			'Não entendi. O /ajuda mostra os comandos.',
		]);
		expect((await getProduct(env.DB, product.id))?.targetPriceCents).toBe(18990);
		// O campo de resposta abre nas perguntas, e não na confirmação.
		const open = '189,90, ou off para tirar';
		expect(s.sent.map((m) => m.replyPlaceholder)).toEqual([open, open, open, undefined, undefined]);
	});

	it('pela escolha por botão também pergunta o valor', async () => {
		const { product } = await seed(env.DB);
		const s = setup();
		await s.click(`cmd:alvo:${product.id}`);
		await s.run('off');
		expect(s.sent.map((m) => m.html)).toEqual([
			`Qual o preço-alvo de #${product.id} Calça de teste (hoje sem alvo)? Mande o valor, como 189,90, ou off para tirar.`,
			`Preço-alvo de #${product.id} Calça de teste removido.`,
		]);
	});

	it('outro comando ou /cancelar encerram a pergunta', async () => {
		const { product } = await seed(env.DB);
		const s = setup();
		await s.run(`/alvo ${product.id}`);
		await s.run(`/historico ${product.id}`);
		await s.run('189,90');
		await s.run(`/alvo ${product.id}`);
		await s.run('/cancelar');
		await s.run('/cancelar');
		expect(s.sent.slice(2).map((m) => m.html)).toEqual([
			'Não entendi. O /ajuda mostra os comandos.',
			`Qual o preço-alvo de #${product.id} Calça de teste (hoje sem alvo)? Mande o valor, como 189,90, ou off para tirar.`,
			'Cancelado.',
			'Nada para cancelar.',
		]);
		expect((await getProduct(env.DB, product.id))?.targetPriceCents).toBeNull();
	});

	it('a pergunta expira', async () => {
		const { product } = await seed(env.DB);
		const s = setup();
		await s.run(`/alvo ${product.id}`);
		s.ctx.now = NOW + PENDING_ACTION_TTL_MS;
		await s.run('189,90');
		expect(s.sent.at(-1)?.html).toBe('Não entendi. O /ajuda mostra os comandos.');
		expect((await getProduct(env.DB, product.id))?.targetPriceCents).toBeNull();
	});
});

describe('/pausar e /retomar', () => {
	it('pausa, avisa se já estava pausado e, ao retomar, põe as fontes na fila', async () => {
		const { product, source } = await seed(env.DB);
		await checkAtNow(source.id);
		const s = setup();

		await s.run(`/pausar ${product.id}`);
		await s.run(`/pausar ${product.id}`);
		expect((await getProduct(env.DB, product.id))?.active).toBe(false);

		s.ctx.now = NOW + 2 * MINUTE;
		await s.run(`/retomar ${product.id}`);
		await s.run(`/retomar ${product.id}`);
		expect((await getProduct(env.DB, product.id))?.active).toBe(true);
		expect((await getSource(env.DB, source.id))?.nextCheckAt).toBe(NOW + 2 * MINUTE);

		expect(s.sent.map((m) => m.html)).toEqual([
			`Pausado: #${product.id} Calça de teste. Para voltar, /retomar ${product.id}.`,
			`#${product.id} Calça de teste já está pausado.`,
			`Retomado: #${product.id} Calça de teste. As fontes entram na fila agora.`,
			`#${product.id} Calça de teste já está ativo.`,
		]);
	});
});

describe('/remover e botões', () => {
	it('/remover pede confirmação, e o botão apaga produto, fontes, histórico e alertas', async () => {
		const { product, source, store } = await seed(env.DB);
		await checkAtNow(source.id);
		const kept = await createProduct(env.DB, { name: 'Fica', desiredSize: 'P' }, NOW);
		const keptSource = await createSource(
			env.DB,
			{ productId: kept.id, storeId: store.id, url: 'https://loja-exemplo.com.br/fica', sizeLabel: 'P' },
			NOW,
		);
		await openAlert(env.DB, { subjectType: 'source', subjectId: keptSource.id, type: 'low_stock' }, '1', NOW);
		expect(await count('alerts')).toBe(2);

		const s = setup();
		await s.run(`/remover ${product.id}`);
		expect(s.sent[0].html).toContain(`<b>Remover #${product.id} Calça de teste?</b>`);
		expect(s.sent[0].buttons).toEqual([
			[
				{ text: 'Remover', callbackData: `remove:${product.id}`, style: 'danger' },
				{ text: 'Cancelar', callbackData: `cancel:${product.id}` },
			],
		]);
		expect(await getProduct(env.DB, product.id)).not.toBeNull();

		await s.click(`remove:${product.id}`, s.sent[0].buttons);
		expect(await getProduct(env.DB, product.id)).toBeNull();
		expect(await getSource(env.DB, source.id)).toBeNull();
		expect(await count('snapshots')).toBe(0);
		expect(await count('alerts')).toBe(1);
		expect(await getSource(env.DB, keptSource.id)).not.toBeNull();
		// A própria mensagem da confirmação passa a dizer o que aconteceu, sem botões.
		expect(s.texts).toEqual([{ messageId: 50, message: { html: `Removido: #${product.id} Calça de teste.` } }]);
		expect(s.answers).toEqual([{ callbackId: 'clique-1', text: undefined }]);
		expect(s.sent).toHaveLength(1);

		await s.click(`remove:${product.id}`);
		expect(s.answers.at(-1)?.text).toBe('Esse produto não existe mais.');
	});

	it('Cancelar troca a confirmação por "cancelada"', async () => {
		const { product } = await seed(env.DB);
		const s = setup();
		await s.click(`cancel:${product.id}`);
		// Botão de antes desta versão, sem o id.
		await s.click('cancel');
		expect(s.texts).toEqual([
			{ messageId: 50, message: { html: `Remoção de #${product.id} Calça de teste cancelada.` } },
			{ messageId: 50, message: { html: 'Remoção cancelada.' } },
		]);
		expect(await getProduct(env.DB, product.id)).not.toBeNull();
	});

	it('se não der para editar a mensagem, o resultado vai numa mensagem nova', async () => {
		const { product } = await seed(env.DB);
		const s = setup();
		s.ctx.bot = {
			...s.ctx.bot,
			editText: async () => {
				throw new Error('o Telegram recusou a mensagem (HTTP 400): Bad Request: message to edit not found');
			},
		};
		await s.click(`remove:${product.id}`);
		expect(s.sent.map((m) => m.html)).toEqual([`Removido: #${product.id} Calça de teste.`]);
	});

	it('Pausar vira Retomar na mesma mensagem, e o Abrir na loja continua', async () => {
		const { product, source } = await seed(env.DB);
		const link = { text: 'Abrir na loja', url: source.url };
		const s = setup();

		await s.click(`pause:${product.id}`, [[link, { text: 'Pausar', callbackData: `pause:${product.id}` }]]);
		expect((await getProduct(env.DB, product.id))?.active).toBe(false);
		expect(s.edits.at(-1)).toEqual({ messageId: 50, buttons: [[link, { text: 'Retomar', callbackData: `resume:${product.id}` }]] });
		expect(s.answers.at(-1)?.text).toBe('Pausado: Calça de teste');

		await s.click(`resume:${product.id}`, s.edits.at(-1)?.buttons);
		expect((await getProduct(env.DB, product.id))?.active).toBe(true);
		expect(s.edits.at(-1)).toEqual({ messageId: 50, buttons: [[link, { text: 'Pausar', callbackData: `pause:${product.id}` }]] });
		expect(s.answers.at(-1)?.text).toBe('Retomado: Calça de teste');
		expect(s.sent).toEqual([]);
	});

	it('se trocar os botões falhar, a ação vale e o clique é respondido', async () => {
		const { product } = await seed(env.DB);
		const s = setup();
		s.ctx.bot = {
			...s.ctx.bot,
			editButtons: async () => {
				throw new Error('o Telegram recusou a mensagem (HTTP 400): Bad Request: message is not modified');
			},
		};
		await s.click(`pause:${product.id}`);
		expect((await getProduct(env.DB, product.id))?.active).toBe(false);
		expect(s.answers).toEqual([{ callbackId: 'clique-1', text: 'Pausado: Calça de teste' }]);
	});

	it('botão desconhecido', async () => {
		const s = setup();
		await s.click('comprar:1');
		expect(s.answers).toEqual([{ callbackId: 'clique-1', text: 'Esse botão não faz nada.' }]);
	});
});
