import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { checkSource } from '../../src/check/check-source';
import { RESERVATION_MS } from '../../src/config';
import { openAlert } from '../../src/db/alerts';
import { createProduct, getProduct, setProductActive } from '../../src/db/products';
import { createSource, getSource } from '../../src/db/sources';
import type { PageFetcher } from '../../src/fetcher';
import { type BotContext, handleUpdate } from '../../src/telegram/commands';
import type { InlineButton } from '../../src/telegram/client';
import { NOW, seed } from '../db/helpers';
import parcial from '../fixtures/uoou-produto-parcial.html?raw';
import { callbackUpdate, fakeBot, messageUpdate } from './helpers';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

function fixtureFetcher(html = parcial): PageFetcher {
	return async (url) => ({ requestedUrl: url, finalUrl: url, status: 200, headers: new Headers(), html });
}

/** Bot falso e Checker que roda a checagem aqui mesmo, com a fixture no lugar da loja. */
function setup() {
	const telegram = fakeBot();
	const checked: number[] = [];
	const ctx: BotContext = {
		db: env.DB,
		bot: telegram.bot,
		checker: {
			checkOne: (sourceId, now) => {
				checked.push(sourceId);
				return checkSource(env.DB, sourceId, now, { fetcher: fixtureFetcher(), random: () => 0.5, notify: telegram.bot.send });
			},
		},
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
async function checkAtNow(sourceId: number, html = parcial) {
	return checkSource(env.DB, sourceId, NOW, { fetcher: fixtureFetcher(html), random: () => 0.5, notify: async () => {} });
}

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
		expect(sent[0].html).toContain('/alvo &lt;id&gt; &lt;preço&gt;');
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

describe('/lista', () => {
	it('sem produtos', async () => {
		const { run, sent } = setup();
		await run('/lista');
		expect(sent.map((m) => m.html)).toEqual(['Nenhum produto cadastrado.']);
	});

	it('um bloco por produto, com o estado do meu tamanho e a próxima checagem', async () => {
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
		expect(sent).toHaveLength(1);
		expect(sent[0].html).toBe(
			[
				`<b>#${product.id} Calça de teste</b>`,
				'Tamanho 42 · sem preço-alvo',
				'Loja Exemplo: 2 unidades · Pix R$ 282,54 · cartão R$ 297,41',
				'Próxima checagem: 30/11 às 09:10',
				'',
				`<b>#${other.id} Camiseta &lt;nova&gt;</b>`,
				'Tamanho M · alvo R$ 99,90',
				'Loja Exemplo: ainda não checada',
				'Próxima checagem: na fila agora',
			].join('\n'),
		);
	});

	it('loja fechada e produto pausado ficam sem próxima checagem', async () => {
		const { product, source } = await seed(env.DB);
		await checkAtNow(source.id);
		await closeStore(source.storeId, NOW - HOUR);
		await setProductActive(env.DB, product.id, false, NOW);

		const { run, sent } = setup();
		await run('/lista');
		expect(sent[0].html).toBe(
			[
				`<b>#${product.id} Calça de teste</b>`,
				'Tamanho 42 · sem preço-alvo · pausado',
				'Loja Exemplo: loja fechada desde 30/11 às 08:00',
			].join('\n'),
		);
	});

	it('última checagem com problema aparece junto do último estado conhecido', async () => {
		const { source } = await seed(env.DB);
		await checkAtNow(source.id);
		await checkSource(env.DB, source.id, NOW + HOUR, {
			fetcher: fixtureFetcher(parcial.replace('id="product-variants"', 'id="outro"')),
			random: () => 0.5,
		});

		const { run, sent } = setup();
		await run('/lista');
		expect(sent[0].html).toContain(
			'Loja Exemplo: 2 unidades · Pix R$ 282,54 · cartão R$ 297,41 · última checagem: o módulo não conseguiu ler a página',
		);
	});

	it('quebra em várias mensagens quando passa do limite do Telegram', async () => {
		const { store } = await seed(env.DB);
		for (let i = 0; i < 60; i++) {
			const p = await createProduct(env.DB, { name: `Produto ${i} `.padEnd(120, 'x'), desiredSize: 'G' }, NOW);
			await createSource(env.DB, { productId: p.id, storeId: store.id, url: `https://loja-exemplo.com.br/p/${i}`, sizeLabel: 'G' }, NOW);
		}

		const { run, sent } = setup();
		await run('/lista');
		expect(sent.length).toBeGreaterThan(1);
		for (const message of sent) expect(message.html.length).toBeLessThanOrEqual(4096);
		const titles = sent.flatMap((m) => m.html.split('\n').filter((line) => line.startsWith('<b>#')));
		expect(titles).toHaveLength(61);
	});
});

describe('/status', () => {
	it('detalhes da fonte, alertas ativos e os botões', async () => {
		const { product, source } = await seed(env.DB);
		await checkAtNow(source.id);

		const { run, sent } = setup();
		await run(`/status ${product.id}`);
		expect(sent[0].html).toBe(
			[
				`<b>#${product.id} Calça de teste</b>`,
				'Tamanho 42 · sem preço-alvo',
				'Cadastrado em 30/11 às 09:00',
				'',
				'<b>Loja Exemplo</b> · tamanho 42',
				'Pix: R$ 282,54',
				'Cartão: R$ 297,41',
				'De: R$ 349,90',
				'Meu tamanho: 2 unidades',
				'Última checagem: 30/11 às 09:00 (ok)',
				'Próxima checagem: 30/11 às 09:10',
				'Alertas ativos: estoque baixo',
			].join('\n'),
		);
		expect(sent[0].buttons).toEqual([
			[{ text: 'Abrir na loja', url: source.url }],
			[{ text: 'Pausar', callbackData: `pause:${product.id}` }],
		]);
	});

	it('fonte com falha mostra o erro; produto pausado ganha o botão Retomar', async () => {
		const { product, source } = await seed(env.DB);
		await checkSource(env.DB, source.id, NOW, {
			fetcher: fixtureFetcher(parcial.replace('id="product-variants"', 'id="outro"')),
			random: () => 0.5,
		});
		await setProductActive(env.DB, product.id, false, NOW);

		const { run, sent } = setup();
		await run(`/status #${product.id}`);
		const html = sent[0].html;
		expect(html).toContain('Última checagem: 30/11 às 09:00 (o módulo não conseguiu ler a página, 1 falha)');
		expect(html).toMatch(/\nErro: .+/);
		expect(html).not.toContain('Próxima checagem');
		expect(html).not.toContain('Pix:');
		expect(sent[0].buttons?.at(-1)).toEqual([{ text: 'Retomar', callbackData: `resume:${product.id}` }]);
	});

	it('sem id, id inválido ou produto que não existe', async () => {
		const { run, sent } = setup();
		await run('/status');
		await run('/status abc');
		await run('/status 99');
		expect(sent.map((m) => m.html)).toEqual([
			'Faltou o id do produto. Exemplo: /status 1. O /lista mostra os ids.',
			'Faltou o id do produto. Exemplo: /status 1. O /lista mostra os ids.',
			'O produto #99 não existe. O /lista mostra os ids.',
		]);
	});
});

describe('/historico', () => {
	it('últimos registros, do mais novo para o mais antigo, e o menor preço', async () => {
		const { product, source } = await seed(env.DB);
		await checkAtNow(source.id);
		await checkSource(env.DB, source.id, NOW + HOUR, {
			fetcher: fixtureFetcher(parcial.replaceAll('"price":29741', '"price":27990')),
			random: () => 0.5,
		});

		const { run, sent } = setup();
		await run(`/histórico ${product.id}`);
		const lines = sent[0].html.split('\n');
		expect(lines[0]).toBe(`<b>Histórico: #${product.id} Calça de teste</b>`);
		const newer = lines.findIndex((l) => l.startsWith('30/11 às 10:00 · 2 unidades'));
		const older = lines.indexOf('30/11 às 09:00 · 2 unidades · Pix R$ 282,54 · cartão R$ 297,41');
		expect(newer).toBeGreaterThan(0);
		expect(older).toBeGreaterThan(newer);
		expect(lines.at(-1)).toMatch(/^Menor preço desde o início: Pix R\$ [\d.,]+ · cartão R\$ 279,90$/);
	});

	it('fonte sem registros', async () => {
		const { product } = await seed(env.DB);
		const { run, sent } = setup();
		await run(`/historico ${product.id}`);
		expect(sent[0].html).toContain('<b>Loja Exemplo</b> · tamanho 42\nSem registros ainda.');
	});
});

describe('/checar', () => {
	it('adia a fonte, checa pelo Checker e responde com o resultado', async () => {
		const { product, source } = await seed(env.DB);
		const s = setup();
		let nextBeforeCheck: number | undefined;
		const checkOne = s.ctx.checker.checkOne;
		s.ctx.checker = {
			checkOne: async (id, now) => {
				nextBeforeCheck = (await getSource(env.DB, id))?.nextCheckAt;
				return checkOne(id, now);
			},
		};

		await s.run(`/checar ${product.id}`);
		expect(s.checked).toEqual([source.id]);
		expect(nextBeforeCheck).toBe(NOW + RESERVATION_MS);
		expect(s.sent.at(-1)?.html).toBe(
			[
				`<b>Checagem: #${product.id} Calça de teste</b>`,
				'Loja Exemplo: 2 unidades · Pix R$ 282,54 · cartão R$ 297,41. Próxima checagem: 30/11 às 09:10.',
			].join('\n'),
		);
		expect(await getSource(env.DB, source.id)).toMatchObject({ lastCheckedAt: NOW, nextCheckAt: NOW + 10 * MINUTE });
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

	it('valor que falta ou que não é preço', async () => {
		const { product } = await seed(env.DB);
		const { run, sent } = setup();
		await run(`/alvo ${product.id}`);
		await run(`/alvo ${product.id} barato`);
		await run(`/alvo ${product.id} 0`);
		expect(sent.map((m) => m.html)).toEqual([
			`Faltou o preço. Exemplo: /alvo ${product.id} 189,90 (ou /alvo ${product.id} off, para tirar).`,
			'Preço inválido: barato. Exemplos: 189,90, 189 ou R$ 1.189,90.',
			'Preço inválido: 0. Exemplos: 189,90, 189 ou R$ 1.189,90.',
		]);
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
				{ text: 'Remover', callbackData: `remove:${product.id}` },
				{ text: 'Cancelar', callbackData: 'cancel' },
			],
		]);
		expect(await getProduct(env.DB, product.id)).not.toBeNull();

		await s.click(`remove:${product.id}`, s.sent[0].buttons);
		expect(await getProduct(env.DB, product.id)).toBeNull();
		expect(await getSource(env.DB, source.id)).toBeNull();
		expect(await count('snapshots')).toBe(0);
		expect(await count('alerts')).toBe(1);
		expect(await getSource(env.DB, keptSource.id)).not.toBeNull();
		expect(s.edits).toEqual([{ messageId: 50, buttons: [] }]);
		expect(s.answers).toEqual([{ callbackId: 'clique-1', text: 'Removido.' }]);
		expect(s.sent.at(-1)?.html).toBe(`Removido: #${product.id} Calça de teste.`);

		await s.click(`remove:${product.id}`);
		expect(s.answers.at(-1)?.text).toBe('Esse produto não existe mais.');
	});

	it('Cancelar tira os botões', async () => {
		const s = setup();
		await s.click('cancel');
		expect(s.edits).toEqual([{ messageId: 50, buttons: [] }]);
		expect(s.answers).toEqual([{ callbackId: 'clique-1', text: 'Cancelado.' }]);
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
