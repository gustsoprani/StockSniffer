import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { checkSource } from '../../src/check/check-source';
import { previewPage } from '../../src/check/preview';
import { PENDING_ACTION_TTL_MS } from '../../src/config';
import { listActiveAlertTypes } from '../../src/db/alerts';
import { getPendingAction, setPendingAction } from '../../src/db/pending';
import { createTrackedProduct, listProducts } from '../../src/db/products';
import { blockStore, closeStore, getStore, getStoreByDomain } from '../../src/db/stores';
import type { PageFetcher } from '../../src/fetcher';
import { getAdapter } from '../../src/stores/registry';
import { productName } from '../../src/telegram/add';
import type { InlineButton } from '../../src/telegram/client';
import { type BotContext, handleUpdate } from '../../src/telegram/commands';
import { NOW, createProduct, createSource, createStore, getSourceByUrl } from '../db/helpers';
import lojaintegradaPage from '../fixtures/lojaintegrada-produto.html?raw';
import nuvemshopPerSize from '../fixtures/nuvemshop-precos-por-tamanho.html?raw';
import nuvemshopOneSize from '../fixtures/nuvemshop-tamanho-unico.html?raw';
import shopifyPage from '../fixtures/shopify-pagina.html?raw';
import shopifyProduct from '../fixtures/shopify-produto.json?raw';
import category from '../fixtures/uoou-categoria.html?raw';
import partial from '../fixtures/uoou-produto-parcial.html?raw';
import { CHAT_ID, callbackUpdate, fakeBot, messageUpdate } from './helpers';

const MINUTE = 60 * 1000;

const PRODUCT_URL = 'https://www.loja-uoou.com.br/produto/calca-teste-escura';

const PASSWORD_URL = 'https://www.loja-uoou.com.br/senha';

/** og:image da fixture parcial. */
const PHOTO =
	'https://adaptive-images.uooucdn.com.br/tr:w-1100,h-1594,c-at_max,pr-true,q-90/a00001-teste00001/pv/00/00/00/00000000000000000000000001.jpg';

/** Botões da resposta de loja bloqueando o robô. O link fica no "Abrir na loja". */
const BLOCKED_BUTTONS: InlineButton[][] = [
	[
		{ text: 'Tentar de novo', callbackData: 'retry_add' },
		{ text: 'Abrir na loja', url: PRODUCT_URL },
	],
];

const PRICES = 'Pix R$ 190,00 · cartão R$ 200,00';

/** Bot falso e prévia que lê a fixture no lugar da loja, como o Durable Object faria. Com `finalUrl`, a página redireciona. */
function setup(html: string | ((url: string) => string) = partial, status = 200, finalUrl?: string | ((url: string) => string)) {
	const telegram = fakeBot();
	const previewed: string[] = [];
	const adapterIds: Array<string | undefined> = [];
	const fetched: string[] = [];
	const fetcher: PageFetcher = async (url) => {
		fetched.push(url);
		const body = typeof html === 'function' ? html(url) : html;
		const landed = typeof finalUrl === 'function' ? finalUrl(url) : finalUrl;
		return { requestedUrl: url, finalUrl: landed ?? url, status, headers: new Headers(), html: body };
	};
	const ctx: BotContext = {
		db: env.DB,
		bot: telegram.bot,
		checker: {
			checkOne: (sourceId, now) => checkSource(env.DB, sourceId, now, { fetcher, random: () => 0.5 }),
			// Como o Checker.preview: com o id, o módulo da loja; sem ele, o que a página indicar.
			preview: async (url, adapterId) => {
				previewed.push(url);
				adapterIds.push(adapterId);
				return previewPage(url, adapterId === undefined ? undefined : getAdapter(adapterId), fetcher);
			},
			visitSettled: async () => {},
		},
		chatId: CHAT_ID,
		now: NOW,
		random: () => 0.5,
	};
	return {
		...telegram,
		ctx,
		previewed,
		adapterIds,
		fetched,
		run: (text: string) => handleUpdate(messageUpdate(text), ctx),
		click: (data: string, buttons?: InlineButton[][]) => handleUpdate(callbackUpdate(data, buttons), ctx),
	};
}

async function seedUoouStore() {
	return createStore(env.DB, { domain: 'loja-uoou.com.br', adapterId: 'uoou', name: 'Loja Uoou' }, NOW - 1000);
}

/** Marca os tamanhos da prévia (índices) e toca em Continuar. */
async function pickSizes(s: ReturnType<typeof setup>, indices: number[]) {
	const token = tokenOf(s.sent[0].buttons);
	for (const i of indices) await s.click(`add:${token}:${i}`);
	await s.click(`add:${token}:done`);
}

/** A marca do cadastro, lida dos botões da prévia. */
function tokenOf(buttons: InlineButton[][] | undefined): string {
	const data = buttons?.flat().find((b) => 'callbackData' in b)?.callbackData ?? '';
	const match = /^add:([0-9a-f]{8}):/.exec(data);
	if (!match) throw new Error(`sem botão do /add: ${data}`);
	return match[1];
}

async function count(table: string): Promise<number> {
	const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
	return row?.n ?? 0;
}

describe('/add: prévia', () => {
	it('mostra a foto, os preços e um botão por tamanho, e espera a escolha', async () => {
		await seedUoouStore();
		const s = setup();
		await s.run(`/add ${PRODUCT_URL}?utm_source=instagram#fotos`);

		expect(s.previewed).toEqual([PRODUCT_URL]);
		expect(s.sent).toHaveLength(1);
		const [preview] = s.sent;
		const token = tokenOf(preview.buttons);
		expect(preview).toEqual({
			html: [
				'<b>Produto de teste</b>',
				`Loja Uoou · ${PRICES} · De R$ 235,30`,
				'',
				'Marque o seu tamanho (pode ser mais de um) e toque em Continuar.',
			].join('\n'),
			photoUrl: PHOTO,
			buttons: [
				[
					{ text: '36 · esgotado', callbackData: `add:${token}:0` },
					{ text: '38 · esgotado', callbackData: `add:${token}:1` },
				],
				[
					{ text: '40 · esgotado', callbackData: `add:${token}:2` },
					{ text: '42 · 2 un.', callbackData: `add:${token}:3` },
				],
				[
					{ text: '44 · esgotado', callbackData: `add:${token}:4` },
					{ text: '46 · esgotado', callbackData: `add:${token}:5` },
				],
				[
					{ text: '48 · 3 un.', callbackData: `add:${token}:6` },
					{ text: '50 · esgotado', callbackData: `add:${token}:7` },
				],
				[
					{ text: '52 · esgotado', callbackData: `add:${token}:8` },
					{ text: '54 · esgotado', callbackData: `add:${token}:9` },
				],
				[
					{ text: 'Continuar', callbackData: `add:${token}:done` },
					{ text: 'Cancelar', callbackData: `add:${token}:cancel` },
				],
			],
		});
		expect(await getPendingAction(env.DB, CHAT_ID, NOW)).toMatchObject({
			kind: 'add_size',
			draft: { token, url: PRODUCT_URL },
			selected: [],
		});
		// Nada é gravado antes do fim.
		expect(await count('products')).toBe(0);
		expect(await count('sources')).toBe(0);
	});

	it('/add sem o link (pelo menu) pergunta, e o link vem na mensagem seguinte, mesmo no meio de um texto', async () => {
		const s = setup();
		await s.run('/add');
		expect(s.sent.map((m) => m.html)).toEqual(['Mande o link da peça. Para desistir, /cancelar.']);
		expect(await getPendingAction(env.DB, CHAT_ID, NOW)).toEqual({ kind: 'add_url' });

		await s.run(`Olha essa calça: ${PRODUCT_URL}`);
		expect(s.previewed).toEqual([PRODUCT_URL]);
		// Sem a loja no banco, o nome vem do domínio (a fixture não tem og:site_name).
		expect(s.sent[1].html.split('\n')[1]).toBe(`loja-uoou.com.br · ${PRICES} · De R$ 235,30`);
	});

	it('mensagem sem link pede de novo e continua esperando', async () => {
		const s = setup();
		await s.run('/add');
		await s.run('quero aquela calça');
		await s.run('/add calça');
		expect(s.sent.slice(1).map((m) => m.html)).toEqual([
			'Não achei um link nessa mensagem. Mande o link da peça, ou /cancelar para desistir.',
			'Não achei um link nessa mensagem. Mande o link da peça, ou /cancelar para desistir.',
		]);
		expect(await getPendingAction(env.DB, CHAT_ID, NOW)).toEqual({ kind: 'add_url' });
		expect(s.previewed).toEqual([]);
	});

	it('loja nova vai sem módulo (a página decide); loja já cadastrada, com o módulo gravado nela', async () => {
		const s = setup();
		await s.run(`/add ${PRODUCT_URL}`);
		await createStore(env.DB, { domain: 'outraloja.com.br', adapterId: 'uoou', name: 'Outra Loja' }, NOW);
		await s.run('/add https://outraloja.com.br/produto/calca');
		expect(s.adapterIds).toEqual([undefined, 'uoou']);
		expect(s.sent[1].html.split('\n')[1]).toBe(`Outra Loja · ${PRICES} · De R$ 235,30`);
	});

	it('outra loja Uoou, de domínio desconhecido, é reconhecida pela página e cadastrada com o módulo', async () => {
		const s = setup();
		await s.run('/add https://www.outraloja.com.br/produto/calca');
		expect(s.adapterIds).toEqual([undefined]);
		expect(s.sent[0].html.split('\n')[1]).toBe(`outraloja.com.br · ${PRICES} · De R$ 235,30`);
		await pickSizes(s, [3]);
		await s.run('pular');

		const store = await getStoreByDomain(env.DB, 'outraloja.com.br');
		expect(store).toMatchObject({ adapterId: 'uoou', name: 'outraloja.com.br', status: 'open' });
		expect(await getSourceByUrl(env.DB, 'https://www.outraloja.com.br/produto/calca')).toMatchObject({ storeId: store!.id, stock: 2 });
	});

	it('loja Nuvemshop com preço por tamanho: a prévia diz "a partir de" e o cadastro guarda o preço do meu tamanho', async () => {
		const s = setup(nuvemshopPerSize);
		const url = 'https://loja.exemplo.com.br/produtos/polo/';
		await s.run(`/add ${url}`);
		expect(s.sent[0].html.split('\n')[1]).toBe('loja.exemplo.com.br · a partir de Pix R$ 118,30 · cartão R$ 124,53 · De R$ 288,05');
		await pickSizes(s, [3]);
		expect(s.sent.at(-1)?.html).toContain('Tamanho GG: esgotado · Pix R$ 213,90 · cartão R$ 225,16.');
		await s.run('pular');

		expect(await getStoreByDomain(env.DB, 'loja.exemplo.com.br')).toMatchObject({ adapterId: 'nuvemshop' });
		expect(await getSourceByUrl(env.DB, url)).toMatchObject({
			sizeLabel: 'GG',
			priceCents: 22516,
			listPriceCents: 28805,
			available: false,
		});
	});

	it('loja Shopify desconhecida: reconhece pelo HTML, lê o .js, e a checagem seguinte só busca o .js', async () => {
		const s = setup((url) => (url.endsWith('.js') ? shopifyProduct : shopifyPage));
		const url = 'https://loja.exemplo.com/products/produto-teste';
		await s.run(`/add ${url}`);
		expect(s.fetched).toEqual([url, `${url}.js`]);
		expect(s.sent[0].html.split('\n')[1]).toBe('Loja Shopify · cartão R$ 200,00');
		await pickSizes(s, [5]);
		expect(s.sent.at(-1)?.html).toContain('Tamanho 42: disponível · cartão R$ 200,00.');
		await s.run('pular');

		expect(await getStoreByDomain(env.DB, 'loja.exemplo.com')).toMatchObject({ adapterId: 'shopify', name: 'Loja Shopify' });
		const source = await getSourceByUrl(env.DB, url);
		expect(source).toMatchObject({ sizeLabel: '42', available: true, stock: null, priceCents: 20000 });

		s.fetched.length = 0;
		expect(await s.ctx.checker.checkOne(source!.id, NOW + 30 * MINUTE, 'bot')).toMatchObject({ outcome: 'ok' });
		expect(s.fetched).toEqual([`${url}.js`]);
	});

	it('página de nenhuma plataforma conhecida não entra no banco', async () => {
		const s = setup('<html><head><title>Camiseta</title></head><body>R$ 99,90</body></html>');
		await s.run('/add https://www.outraloja.com.br/produto/camiseta');
		expect(s.sent.map((m) => m.html)).toEqual([
			'A loja outraloja.com.br ainda não é suportada: a página não é de nenhuma plataforma que o bot conhece. Nada foi cadastrado.',
		]);
		expect(await getPendingAction(env.DB, CHAT_ID, NOW)).toBeNull();
		expect(await count('stores')).toBe(0);
	});

	it('domínio desconhecido com a página fora do ar diz o motivo', async () => {
		const s = setup('<html><head><title>Não encontrada</title></head></html>', 404);
		await s.run('/add https://www.outraloja.com.br/produto/camiseta');
		expect(s.sent.map((m) => m.html)).toEqual(['A página não existe. Confira o link (HTTP 404). Nada foi cadastrado.']);
	});

	describe('link que leva a outro domínio, como o de um encurtador', () => {
		const SHORT = 'https://curto.example/abc';

		/** Encurtador que leva a `target`; as outras páginas respondem no próprio endereço. */
		function setupShort(target: string, html: Parameters<typeof setup>[0] = partial) {
			return setup(html, 200, (url) => (url === SHORT ? target : url));
		}

		it('cadastra a loja e a peça do endereço final, sem os parâmetros de rastreio', async () => {
			const s = setupShort('https://www.outraloja.com.br/produto/calca-teste?utm_source=app');
			await s.run(`/add ${SHORT}`);
			await pickSizes(s, [3]);
			await s.run('pular');

			expect(s.previewed).toEqual([SHORT, 'https://www.outraloja.com.br/produto/calca-teste']);
			expect(await getStoreByDomain(env.DB, 'curto.example')).toBeNull();
			const store = await getStoreByDomain(env.DB, 'outraloja.com.br');
			expect(store).toMatchObject({ adapterId: 'uoou', name: 'outraloja.com.br' });
			expect(await getSourceByUrl(env.DB, 'https://www.outraloja.com.br/produto/calca-teste')).toMatchObject({ storeId: store?.id });
		});

		it('loja Shopify: lê os dados do endereço final', async () => {
			const product = 'https://loja.exemplo.com.br/products/produto-teste';
			const s = setupShort(product, (url) => (url.endsWith('.js') ? shopifyProduct : shopifyPage));
			await s.run(`/add ${SHORT}`);
			expect(s.sent[0].html).toContain('Marque o seu tamanho');
			expect(s.fetched).toEqual([SHORT, product, `${product}.js`]);
		});

		it('loja já cadastrada: usa o módulo dela', async () => {
			await seedUoouStore();
			const s = setupShort(PRODUCT_URL);
			await s.run(`/add ${SHORT}`);
			expect(s.adapterIds).toEqual([undefined, 'uoou']);
			expect(s.sent[0].html.split('\n')[1]).toBe(`Loja Uoou · ${PRICES} · De R$ 235,30`);
		});

		it('peça já cadastrada: diz qual é, sem outra visita', async () => {
			const store = await seedUoouStore();
			const product = await createProduct(env.DB, { name: 'Calça', desiredSize: '42' }, NOW);
			await createSource(env.DB, { productId: product.id, storeId: store.id, url: PRODUCT_URL, sizeLabel: '42' }, NOW);
			const s = setupShort(PRODUCT_URL);
			await s.run(`/add ${SHORT}`);
			expect(s.sent[0].html).toContain(`Essa peça já está cadastrada: #${product.id} Calça`);
			expect(s.previewed).toEqual([SHORT]);
		});

		it('loja bloqueando o robô: respeita a espera dela', async () => {
			const store = await seedUoouStore();
			await blockStore(env.DB, store.id, { streak: 3, until: NOW + 90 * MINUTE });
			const s = setupShort(PRODUCT_URL);
			await s.run(`/add ${SHORT}`);
			expect(s.sent[0].html).toContain('A loja Loja Uoou está bloqueando o robô até 30/11 às 10:30.');
			expect(s.previewed).toEqual([SHORT]);
		});

		it('site de fora das plataformas: o nome na resposta é o do endereço final', async () => {
			const s = setupShort('https://www.noticias.example/artigo', '<title>Notícia</title>');
			await s.run(`/add ${SHORT}`);
			expect(s.sent[0].html).toContain('A loja noticias.example ainda não é suportada');
		});

		it('endereço final que leva a outro site de novo: para e pede o link do navegador', async () => {
			const s = setup(partial, 200, (url) => (url === SHORT ? 'https://meio.example/x' : 'https://fim.example/y'));
			await s.run(`/add ${SHORT}`);
			expect(s.sent.map((m) => m.html)).toEqual([
				'Esse link leva a outro site a cada visita. Abra a peça no navegador e mande o endereço que aparecer lá. Nada foi cadastrado.',
			]);
			expect(s.previewed).toHaveLength(2);
			expect(await count('stores')).toBe(0);
		});

		it('o mesmo domínio, com ou sem www, não conta como outro', async () => {
			const s = setup(partial, 200, (url) => url.replace('://outraloja', '://www.outraloja'));
			await s.run('/add https://outraloja.com.br/produto/calca-teste');
			expect(s.previewed).toHaveLength(1);
			expect(s.sent[0].html).toContain('Marque o seu tamanho');
		});
	});

	it('peça já cadastrada, mesmo com parâmetros de rastreio no link', async () => {
		const store = await seedUoouStore();
		const product = await createProduct(env.DB, { name: 'Produto de teste', desiredSize: '42' }, NOW);
		await createSource(env.DB, { productId: product.id, storeId: store.id, url: PRODUCT_URL, sizeLabel: '42' }, NOW);

		const s = setup();
		await s.run(`/add ${PRODUCT_URL}?fbclid=abc`);
		expect(s.sent.map((m) => m.html)).toEqual([
			`Essa peça já está cadastrada: #${product.id} Produto de teste, tamanho 42. O /status ${product.id} mostra os detalhes.`,
		]);
		expect(s.previewed).toEqual([]);

		const [changeButton, keepButton] = s.sent[0].buttons?.[0] ?? [];
		expect(changeButton).toMatchObject({ text: 'Trocar tamanhos', callbackData: expect.stringMatching(/^sizes:\d+$/) });
		await s.click((keepButton as { callbackData: string }).callbackData, s.sent[0].buttons);
		expect(s.edits).toEqual([{ messageId: 50, buttons: [] }]);
		expect(s.answers.at(-1)?.text).toBe('Nada mudou.');
	});

	it.each([
		['uoou', 'https://www.loja.example/calca-teste?cor=preto', 'https://loja.example/calca-teste/'],
		['shopify', 'https://loja.example/products/calca', 'https://www.loja.example/collections/jeans/products/calca?variant=1'],
	])('peça da %s já cadastrada, por outro link', async (adapterId, registered, url) => {
		const store = await createStore(env.DB, { domain: 'loja.example', adapterId, name: 'Loja' }, NOW);
		const product = await createProduct(env.DB, { name: 'Calça', desiredSize: '42' }, NOW);
		await createSource(env.DB, { productId: product.id, storeId: store.id, url: registered, sizeLabel: '42' }, NOW);
		const s = setup();
		await s.run(url);
		expect(s.sent[0].html).toContain(`Essa peça já está cadastrada: #${product.id} Calça`);
		expect(s.previewed).toEqual([]);
	});

	it('página que não diz a moeda: a prévia avisa, logo abaixo do preço', async () => {
		const silent = shopifyPage.replace('"active":"BRL"', '"rate":"1.0"');
		const preview = async (page: string) => {
			const s = setup((url) => (url.endsWith('.js') ? shopifyProduct : page));
			await s.run('https://loja.example/products/calca');
			return s.sent[0].html.split('\n').slice(1, 4);
		};
		const [prices, ...rest] = await preview(silent);
		expect(prices).toContain('cartão R$ 200,00');
		expect(rest).toEqual(['Não consegui conferir se esse preço está em reais. Confira na loja.', '']);
		expect((await preview(shopifyPage)).join()).not.toContain('reais');
	});

	it('peça que a loja renomeou, com o link velho ou o novo: os ids dos tamanhos dizem que é a mesma', async () => {
		await seedUoouStore();
		const s = setup();
		await s.run(PRODUCT_URL);
		await pickSizes(s, [3]);
		await s.run('pular');
		expect(await count('products')).toBe(1);

		s.sent.length = 0;
		await s.run('https://www.loja-uoou.com.br/produto/calca-com-outro-nome');
		expect(s.sent.map((m) => m.html)).toEqual([expect.stringMatching(/^Essa peça já está cadastrada: #1 Produto de teste/)]);
		expect(await getPendingAction(env.DB, CHAT_ID, NOW)).toBeNull();
	});

	it('peça com outros ids na mesma loja abre a prévia', async () => {
		await seedUoouStore();
		const s = setup((url) => (url.endsWith('outra') ? partial.replaceAll('900000', '910000') : partial));
		await s.run(PRODUCT_URL);
		await pickSizes(s, [3]);
		await s.run('pular');
		s.sent.length = 0;
		await s.run('https://www.loja-uoou.com.br/produto/outra');
		expect(s.sent[0].html).toContain('Marque o seu tamanho');
	});

	it('duas peças da Loja Integrada com as mesmas opções de tamanho são duas peças', async () => {
		const other = lojaintegradaPage.replaceAll(/data-produto-id="(\d+)"/g, 'data-produto-id="77$1"');
		const s = setup((url) => (url.endsWith('outra') ? other : lojaintegradaPage));
		await s.run('https://www.loja.example/bota');
		await pickSizes(s, [1]);
		await s.run('pular');
		expect(await count('products')).toBe(1);

		s.sent.length = 0;
		await s.run('https://www.loja.example/outra');
		expect(s.sent[0].html).toContain('Marque o seu tamanho');

		s.sent.length = 0;
		await s.run('https://www.loja.example/bota-com-outro-nome');
		expect(s.sent[0].html).toMatch(/^Essa peça já está cadastrada: #1/);
	});

	describe('loja fechada', () => {
		async function seedClosedStore() {
			const store = await seedUoouStore();
			await closeStore(env.DB, store.id, { closedUrl: PASSWORD_URL, nextCheckAt: NOW - 45 * MINUTE }, NOW - 60 * MINUTE);
			return store;
		}

		it('a página ainda redireciona: diz desde quando ela está fechada', async () => {
			const store = await seedClosedStore();
			const s = setup('<title>Acesso restrito</title>', 200, PASSWORD_URL);
			await s.run(`/add ${PRODUCT_URL}`);
			expect(s.previewed).toEqual([PRODUCT_URL]);
			expect(s.sent.map((m) => m.html)).toEqual(['A loja Loja Uoou está fechada desde 30/11 às 08:00. Tente de novo quando ela reabrir.']);
			expect((await getStore(env.DB, store.id))?.status).toBe('closed');
		});

		it('a peça abre: a loja reabre, com o aviso, e o cadastro segue', async () => {
			const store = await seedClosedStore();
			const s = setup();
			await s.run(`/add ${PRODUCT_URL}`);
			expect(s.sent).toHaveLength(2);
			expect(s.sent[0].html).toContain('<b>Loja reabriu: Loja Uoou</b>');
			expect(s.sent[1].html).toContain('Marque o seu tamanho');
			expect(await getStore(env.DB, store.id)).toMatchObject({ status: 'open', statusSince: NOW, closedUrl: null });
			expect(await getPendingAction(env.DB, CHAT_ID, NOW)).toMatchObject({ kind: 'add_size' });
		});

		it('a página não existe: diz o motivo, e a loja continua fechada', async () => {
			const store = await seedClosedStore();
			const s = setup('', 404);
			await s.run(`/add ${PRODUCT_URL}`);
			expect(s.sent.map((m) => m.html)).toEqual(['A página não existe. Confira o link (HTTP 404). Nada foi cadastrado.']);
			expect((await getStore(env.DB, store.id))?.status).toBe('closed');
		});
	});

	it('loja bloqueando o robô: espera o fim do bloqueio antes de visitar', async () => {
		const store = await seedUoouStore();
		await blockStore(env.DB, store.id, { streak: 3, until: NOW + 90 * MINUTE });
		const s = setup();
		await s.run(`/add ${PRODUCT_URL}`);
		expect(s.sent).toEqual([
			{
				html: 'A loja Loja Uoou está bloqueando o robô até 30/11 às 10:30. Tente de novo depois disso, ou agora.',
				buttons: BLOCKED_BUTTONS,
			},
		]);
		expect(s.previewed).toEqual([]);
	});

	describe('Tentar de novo', () => {
		it('visita a loja mesmo em espera; se ela responde, sai da espera e a prévia abre', async () => {
			const store = await seedUoouStore();
			await blockStore(env.DB, store.id, { streak: 3, until: NOW + 90 * MINUTE });
			const s = setup();
			await s.click('retry_add', BLOCKED_BUTTONS);
			expect(s.previewed).toEqual([PRODUCT_URL]);
			expect(s.edits).toEqual([{ messageId: 50, buttons: [[{ text: 'Abrir na loja', url: PRODUCT_URL }]] }]);
			expect(s.sent[0].html).toContain('Marque o seu tamanho');
			expect(await getStore(env.DB, store.id)).toMatchObject({ blockStreak: 0, blockedUntil: null, lastReadAt: NOW });
		});

		it('se ela ainda bloqueia, a resposta traz o botão de novo, e a espera continua a mesma', async () => {
			const store = await seedUoouStore();
			await blockStore(env.DB, store.id, { streak: 3, until: NOW + 90 * MINUTE });
			const s = setup('', 429);
			await s.click('retry_add', BLOCKED_BUTTONS);
			expect(s.previewed).toHaveLength(1);
			expect(s.sent).toEqual([{ html: 'A loja bloqueou o robô (HTTP 429). Nada foi cadastrado.', buttons: BLOCKED_BUTTONS }]);
			expect(await getStore(env.DB, store.id)).toMatchObject({ blockStreak: 3, blockedUntil: NOW + 90 * MINUTE });
		});

		it('loja desconhecida que bloqueia também ganha o botão', async () => {
			const s = setup('', 403);
			await s.run(`/add ${PRODUCT_URL}`);
			expect(s.sent[0].buttons).toEqual(BLOCKED_BUTTONS);
		});

		it('erro de rede não tira a loja da espera nem ganha o botão', async () => {
			const store = await seedUoouStore();
			await blockStore(env.DB, store.id, { streak: 3, until: NOW + 90 * MINUTE });
			const s = setup('', 503);
			await s.click('retry_add', BLOCKED_BUTTONS);
			expect(s.sent).toEqual([{ html: 'Não consegui abrir a página (HTTP 503). Nada foi cadastrado.' }]);
			expect((await getStore(env.DB, store.id))?.blockStreak).toBe(3);
		});

		it('link encurtado: visita a loja de chegada mesmo em espera', async () => {
			const store = await seedUoouStore();
			await blockStore(env.DB, store.id, { streak: 3, until: NOW + 90 * MINUTE });
			const s = setup(partial, 200, PRODUCT_URL);
			await s.click('retry_add', [[{ text: 'Abrir na loja', url: 'https://curto.example/abc' }]]);
			expect(s.previewed).toEqual(['https://curto.example/abc', PRODUCT_URL]);
			expect(s.sent[0].html).toContain('Marque o seu tamanho');
		});

		it('mensagem sem o link pede ele de novo', async () => {
			const s = setup();
			await s.click('retry_add');
			expect(s.answers.at(-1)?.text).toBe('Não achei o link nesta mensagem. Mande ele de novo.');
			expect(s.previewed).toEqual([]);
		});
	});

	describe('tamanho único', () => {
		it('a prévia já pergunta o preço-alvo, e o cadastro guarda o tamanho único', async () => {
			const s = setup(nuvemshopOneSize);
			const url = 'https://loja.exemplo.com.br/produtos/pingente/';
			await s.run(`/add ${url}`);
			const token = tokenOf(s.sent[0].buttons);
			expect(s.sent).toHaveLength(1);
			expect(s.sent[0]).toMatchObject({
				html: [
					'<b>Produto de teste</b>',
					`loja.exemplo.com.br · ${PRICES}`,
					'',
					`Tamanho único: disponível · ${PRICES}.`,
					'Qual o preço-alvo? O bot avisa quando o preço (no Pix, se a loja tiver) chegar nele. Mande o valor, como 189,90, ou toque em Pular.',
				].join('\n'),
				photoUrl: expect.stringContaining('mitiendanube.com'),
			});
			await s.click(`add:${token}:skip`);
			expect(await getSourceByUrl(env.DB, url)).toMatchObject({ sizeLabel: 'Único', available: true });
			expect(s.sent.at(-1)?.html).toContain('Tamanho único · sem preço-alvo');

			// O link de novo: não há tamanho para trocar.
			await s.run(url);
			expect(s.sent.at(-1)?.html).toContain('tamanho único');
			expect(s.sent.at(-1)?.buttons).toBeUndefined();
		});

		it('tamanho "U" ao lado de outros é um tamanho como os demais, e o bot pergunta', async () => {
			const s = setup();
			const sizes = [
				{ label: 'U', available: true },
				{ label: 'GG', available: true },
			];
			s.ctx.checker.preview = async () => ({
				outcome: 'ok',
				adapterId: 'uoou',
				siteName: 'Loja Uoou',
				snapshot: { title: 'Boné', priceCents: 9000, sizes },
			});
			await s.run(`/add ${PRODUCT_URL}`);
			expect(s.sent[0].html).toContain('Marque o seu tamanho');
		});
	});

	it.each([
		['uma página que não é de produto', category, 'Essa página não parece ser de um produto (página sem marcadores de produto).'],
		[
			'uma página que o módulo não consegue ler',
			partial.replace('id="product-variants"', 'id="outro"'),
			'Não consegui ler os dados da peça (estoque: bloco #product-variants não encontrado).',
		],
	])('%s não entra no banco', async (_name, html, reason) => {
		await seedUoouStore();
		const s = setup(html);
		await s.run(`/add ${PRODUCT_URL}`);
		expect(s.sent.map((m) => m.html)).toEqual([`${reason} Nada foi cadastrado.`]);
		expect(await getPendingAction(env.DB, CHAT_ID, NOW)).toBeNull();
		expect(await count('sources')).toBe(0);
	});

	it('erro na busca pelo Durable Object vira resposta', async () => {
		const s = setup();
		s.ctx.checker = {
			...s.ctx.checker,
			preview: async () => {
				throw new Error('o Durable Object caiu');
			},
		};
		await s.run(`/add ${PRODUCT_URL}`);
		expect(s.sent.map((m) => m.html)).toEqual(['Não consegui abrir a página (o Durable Object caiu). Nada foi cadastrado.']);
	});
});

describe('/add: tamanho, preço-alvo e cadastro', () => {
	/** Prévia, 42 marcado, Continuar e a pergunta do preço-alvo. */
	async function untilTarget() {
		const store = await seedUoouStore();
		const s = setup();
		await s.run(`/add ${PRODUCT_URL}`);
		const token = tokenOf(s.sent[0].buttons);
		await pickSizes(s, [3]);
		return { s, token, store };
	}

	it('o toque marca o tamanho na própria prévia; o Continuar tira os botões e pergunta o preço-alvo', async () => {
		const { s, token } = await untilTarget();
		expect(s.edits).toHaveLength(2);
		expect(s.edits[0].buttons[1][1]).toEqual({ text: '✓ 42 · 2 un.', callbackData: `add:${token}:3` });
		expect(s.edits[1]).toEqual({ messageId: 50, buttons: [] });
		expect(s.answers.map((a) => a.text)).toEqual(['42 marcado', undefined]);
		expect(s.sent[1]).toEqual({
			html: [
				`Tamanho 42: 2 unidades · ${PRICES}.`,
				'Qual o preço-alvo? O bot avisa quando o preço (no Pix, se a loja tiver) chegar nele. Mande o valor, como 189,90, ou toque em Pular.',
			].join('\n'),
			buttons: [
				[
					{ text: 'Pular', callbackData: `add:${token}:skip` },
					{ text: 'Cancelar', callbackData: `add:${token}:cancel` },
				],
			],
		});
		expect(await getPendingAction(env.DB, CHAT_ID, NOW)).toMatchObject({ kind: 'add_target', sizeLabel: '42' });
	});

	it('com o preço-alvo, grava tudo, com a prévia como a primeira checagem', async () => {
		const { s, store } = await untilTarget();
		await s.run('300');

		const [product] = await listProducts(env.DB);
		expect(product).toMatchObject({ name: 'Produto de teste', desiredSize: '42', targetPriceCents: 30000, active: true });
		const source = await getSourceByUrl(env.DB, PRODUCT_URL);
		expect(source).toMatchObject({
			productId: product.id,
			storeId: store.id,
			sizeLabel: '42',
			lastOutcome: 'ok',
			lastCheckedAt: NOW,
			// 2 unidades: estoque baixo, próxima checagem em 10 min, e não logo em seguida.
			nextCheckAt: NOW + 10 * MINUTE,
			priceCents: 20000,
			pixPriceCents: 19000,
			listPriceCents: 23530,
			available: true,
			stock: 2,
			imageUrl: PHOTO,
		});
		expect(await count('snapshots')).toBe(1);
		// O Pix já está abaixo do alvo e o estoque está baixo: os dois nascem ativos, para não saírem na próxima checagem.
		expect(await listActiveAlertTypes(env.DB, 'source', source!.id)).toEqual(new Set(['target_price', 'low_stock']));

		expect(s.sent.at(-1)).toEqual({
			html: [
				'Cadastrado.',
				`<b>#${product.id} Produto de teste</b>`,
				'Tamanho 42 · alvo R$ 300,00',
				`Loja Uoou: 2 unidades · ${PRICES}`,
				'Próxima checagem: 30/11 às 09:10',
				'O preço já está no alvo.',
			].join('\n'),
			buttons: [
				[
					{ text: 'Abrir na loja', url: PRODUCT_URL },
					{ text: 'Pausar', callbackData: `pause:${product.id}` },
				],
			],
		});
		expect(await getPendingAction(env.DB, CHAT_ID, NOW)).toBeNull();
	});

	it('a checagem seguinte compara com a prévia e não repete os alertas', async () => {
		const { s } = await untilTarget();
		await s.run('300');
		const source = await getSourceByUrl(env.DB, PRODUCT_URL);
		const notified: unknown[] = [];
		const report = await checkSource(env.DB, source!.id, NOW + 10 * MINUTE, {
			fetcher: async (url) => ({ requestedUrl: url, finalUrl: url, status: 200, headers: new Headers(), html: partial }),
			random: () => 0.5,
			notify: async (m) => {
				notified.push(m);
			},
		});
		expect(report).toMatchObject({ outcome: 'ok', snapshotRecorded: false });
		expect(notified).toEqual([]);
	});

	it('o botão Pular cadastra sem preço-alvo', async () => {
		const { s, token } = await untilTarget();
		await s.click(`add:${token}:skip`);

		const [product] = await listProducts(env.DB);
		expect(product.targetPriceCents).toBeNull();
		expect(s.sent.at(-1)?.html.split('\n').slice(0, 3)).toEqual([
			'Cadastrado.',
			`<b>#${product.id} Produto de teste</b>`,
			'Tamanho 42 · sem preço-alvo',
		]);
		expect(s.sent.at(-1)?.html).not.toContain('alvo.');
		const source = await getSourceByUrl(env.DB, PRODUCT_URL);
		expect(await listActiveAlertTypes(env.DB, 'source', source!.id)).toEqual(new Set(['low_stock']));
	});

	it('loja que passou a bloquear entre a prévia e o fim: o cartão diz até quando', async () => {
		const { s, token, store } = await untilTarget();
		await blockStore(env.DB, store.id, { streak: 1, until: NOW + 90 * MINUTE });
		await s.click(`add:${token}:skip`);
		expect(s.sent.at(-1)?.html.split('\n')).toContain(`Loja Uoou: 2 unidades · ${PRICES} · loja bloqueando o robô até 30/11 às 10:30`);
	});

	it('loja que fechou entre a prévia e o fim: o cartão diz desde quando', async () => {
		const { s, token, store } = await untilTarget();
		await env.DB.prepare("UPDATE stores SET status = 'closed', status_since = ? WHERE id = ?").bind(NOW, store.id).run();
		await s.click(`add:${token}:skip`);
		expect(s.sent.at(-1)?.html.split('\n')).toContain('Loja Uoou: loja fechada desde 30/11 às 09:00');
	});

	it('"pular" escrito também segue sem alvo; preço inválido pergunta de novo', async () => {
		const { s } = await untilTarget();
		await s.run('barato');
		await s.run('');
		expect(s.sent.slice(2).map((m) => m.html)).toEqual([
			'Preço inválido: barato. Mande o valor, como 189,90, ou pular para seguir sem alvo. Para desistir, /cancelar.',
			'Mande o preço-alvo em texto. Mande o valor, como 189,90, ou pular para seguir sem alvo. Para desistir, /cancelar.',
		]);
		expect(await count('products')).toBe(0);

		await s.run('Pular');
		expect((await listProducts(env.DB))[0].targetPriceCents).toBeNull();
	});

	it('o tamanho pode vir escrito; tamanho que não existe recebe a dica', async () => {
		await seedUoouStore();
		const s = setup();
		await s.run(`/add ${PRODUCT_URL}`);
		await s.run('56');
		expect(s.sent[1].html).toBe(
			'Marque os tamanhos na mensagem com a foto, ou mande escritos, como GG ou GG, XG. Para desistir, /cancelar.',
		);
		await s.run(' 48 ');
		expect(s.sent[2].html.split('\n')[0]).toBe(`Tamanho 48: 3 unidades · ${PRICES}.`);

		// O botão da prévia, tocado depois, já não vale.
		await s.click(`add:${tokenOf(s.sent[0].buttons)}:done`);
		expect(s.answers).toEqual([{ callbackId: 'clique-1', text: 'Esse passo já foi respondido.' }]);
		expect(s.edits).toEqual([{ messageId: 50, buttons: [] }]);
		expect(await getPendingAction(env.DB, CHAT_ID, NOW)).toMatchObject({ kind: 'add_target', sizeLabel: '48' });
	});

	it('peça esgotada no meu tamanho: cadastra com o intervalo de esgotado da Uoou', async () => {
		await seedUoouStore();
		const s = setup();
		await s.run(`/add ${PRODUCT_URL}`);
		await pickSizes(s, [8]);
		expect(s.sent[1].html.split('\n')[0]).toBe(`Tamanho 52: esgotado · ${PRICES}.`);
		await s.run('200');
		expect(await getSourceByUrl(env.DB, PRODUCT_URL)).toMatchObject({ available: false, stock: 0, nextCheckAt: NOW + 30 * MINUTE });
		expect(s.sent.at(-1)?.html).not.toContain('O preço já está no alvo.');
	});

	it('dois tamanhos: marca, desmarca e cadastra uma fonte com os dois', async () => {
		await seedUoouStore();
		const s = setup();
		await s.run(`/add ${PRODUCT_URL}`);
		const token = tokenOf(s.sent[0].buttons);
		await s.click(`add:${token}:done`);
		expect(s.answers.at(-1)?.text).toBe('Marque pelo menos um tamanho.');
		// O Continuar sem tamanho não tira os botões.
		expect(s.edits).toEqual([]);

		await pickSizes(s, [6, 0, 3, 0]);
		expect(s.answers.slice(1, 5).map((a) => a.text)).toEqual(['48 marcado', '36 marcado', '42 marcado', '36 desmarcado']);
		expect(s.sent[1].html.split('\n')[0]).toBe(`Tamanhos 42, 48: 42 2 unidades · 48 3 unidades · ${PRICES}.`);
		await s.run('pular');

		expect(await getSourceByUrl(env.DB, PRODUCT_URL)).toMatchObject({ sizeLabel: '42|48', available: true, stock: 3 });
		expect(s.sent.at(-1)?.html.split('\n')[2]).toBe('Tamanhos 42, 48 · sem preço-alvo');
	});

	it.each(['48 e 42', '42, 48', '42,48', '42 48', '42;  48', '42, e 48'])(
		'os tamanhos também podem vir escritos juntos: "%s"',
		async (message) => {
			await seedUoouStore();
			const s = setup();
			await s.run(`/add ${PRODUCT_URL}`);
			await s.run(message);
			expect(await getPendingAction(env.DB, CHAT_ID, NOW)).toMatchObject({ kind: 'add_target', sizeLabel: '42|48' });
			await s.run('/cancelar');
			await s.run(`/add ${PRODUCT_URL}`);
			await s.run('42, 99');
			expect(s.sent.at(-1)?.html).toContain('Marque os tamanhos na mensagem com a foto');
		},
	);

	it('sem a loja no banco, ela é criada junto, aberta', async () => {
		const s = setup();
		await s.run(`/add ${PRODUCT_URL}`);
		await pickSizes(s, [3]);
		await s.run('pular');
		const store = await getStoreByDomain(env.DB, 'loja-uoou.com.br');
		expect(store).toMatchObject({ name: 'loja-uoou.com.br', adapterId: 'uoou', status: 'open', statusSince: NOW });
		expect(await getSourceByUrl(env.DB, PRODUCT_URL)).toMatchObject({ storeId: store!.id });
	});
});

describe('/add: desistir', () => {
	it('o botão Cancelar encerra sem gravar nada', async () => {
		await seedUoouStore();
		const s = setup();
		await s.run(`/add ${PRODUCT_URL}`);
		const buttons = s.sent[0].buttons;
		await s.click(`add:${tokenOf(buttons)}:cancel`, buttons);
		expect(s.edits).toEqual([{ messageId: 50, buttons: [] }]);
		expect(s.sent.at(-1)?.html).toBe('Cadastro cancelado. Nada foi gravado.');
		expect(await getPendingAction(env.DB, CHAT_ID, NOW)).toBeNull();
		expect(await count('products')).toBe(0);
	});

	it('/cancelar e qualquer outro comando encerram o cadastro; os botões antigos deixam de valer', async () => {
		await seedUoouStore();
		const s = setup();
		await s.run(`/add ${PRODUCT_URL}`);
		const token = tokenOf(s.sent[0].buttons);
		await s.run('/cancelar');
		expect(s.sent.at(-1)?.html).toBe('Cancelado.');

		await s.click(`add:${token}:3`);
		expect(s.answers).toEqual([{ callbackId: 'clique-1', text: 'Esse cadastro já terminou. Para outra peça, /add.' }]);
		expect(s.edits).toEqual([{ messageId: 50, buttons: [] }]);

		await s.run(`/add ${PRODUCT_URL}`);
		await s.run('/lista');
		expect(await getPendingAction(env.DB, CHAT_ID, NOW)).toBeNull();
		expect(await count('products')).toBe(0);
	});

	it('botão de outro cadastro não mexe no atual', async () => {
		await seedUoouStore();
		const s = setup();
		await s.run(`/add ${PRODUCT_URL}`);
		const old = tokenOf(s.sent[0].buttons);
		await s.run(`/add ${PRODUCT_URL}`);
		const current = tokenOf(s.sent[1].buttons);
		expect(current).not.toBe(old);

		await s.click(`add:${old}:cancel`);
		expect(await getPendingAction(env.DB, CHAT_ID, NOW)).toMatchObject({ kind: 'add_size', draft: { token: current } });
	});

	it('depois de 15 min sem resposta, o cadastro expira', async () => {
		await seedUoouStore();
		const s = setup();
		await s.run(`/add ${PRODUCT_URL}`);
		s.ctx.now = NOW + PENDING_ACTION_TTL_MS;
		await s.run('42');
		expect(s.sent.at(-1)?.html).toBe('Não entendi. O /ajuda mostra os comandos.');
	});
});

describe('/add: link colado sem comando', () => {
	it('link sozinho abre a prévia, como /add', async () => {
		await seedUoouStore();
		const s = setup();
		await s.run(PRODUCT_URL);
		expect(s.previewed).toEqual([PRODUCT_URL]);
		expect(s.sent[0].html).toContain('<b>Produto de teste</b>');
	});

	it('link no meio de um texto compartilhado também', async () => {
		await seedUoouStore();
		const s = setup();
		await s.run(`Olha essa calça na Loja Uoou! ${PRODUCT_URL}`);
		expect(s.previewed).toEqual([PRODUCT_URL]);
	});

	it('link durante outra pergunta troca de cadastro', async () => {
		await seedUoouStore();
		const product = await createProduct(env.DB, { name: 'Outra peça', desiredSize: 'M' }, NOW);
		await setPendingAction(env.DB, CHAT_ID, { kind: 'target_price', productId: product.id }, NOW + PENDING_ACTION_TTL_MS, NOW);
		const s = setup();
		await s.run(PRODUCT_URL);
		expect(s.previewed).toEqual([PRODUCT_URL]);
		expect(await getPendingAction(env.DB, CHAT_ID, NOW)).toMatchObject({ kind: 'add_size' });
	});

	it('texto sem link continua sem entender', async () => {
		const s = setup();
		await s.run('oi');
		expect(s.previewed).toEqual([]);
		expect(s.sent.at(-1)?.html).toBe('Não entendi. O /ajuda mostra os comandos.');
	});
});

describe('createTrackedProduct', () => {
	const input = {
		name: 'Calça',
		sizeLabel: '42',
		targetPriceCents: null,
		url: PRODUCT_URL,
		store: { domain: 'www.loja-uoou.com.br', adapterId: 'uoou', name: 'Loja Uoou' },
		check: {
			checkedAt: NOW,
			state: { priceCents: 20000, pixPriceCents: null, listPriceCents: null, available: true, stock: 5 },
			sizes: [{ label: '42', available: true, stock: 5 }],
			imageUrl: null,
			nextCheckAt: NOW + 30 * MINUTE,
			alerts: [],
		},
	};

	it('usa a loja que já existe', async () => {
		const store = await seedUoouStore();
		const productId = await createTrackedProduct(env.DB, input, NOW);
		expect(await getSourceByUrl(env.DB, PRODUCT_URL)).toMatchObject({ productId, storeId: store.id });
		expect(await count('stores')).toBe(1);
		// A prévia leu a página: conta como leitura da loja.
		expect((await getStore(env.DB, store.id))?.lastReadAt).toBe(NOW);
	});

	it('loja nova já nasce com a leitura da prévia e com a home vencida, para guardar a referência', async () => {
		await createTrackedProduct(env.DB, { ...input, check: { ...input.check, checkedAt: NOW - MINUTE } }, NOW);
		expect(await getStoreByDomain(env.DB, 'loja-uoou.com.br')).toMatchObject({ lastReadAt: NOW - MINUTE, nextCheckAt: NOW });

		// A segunda peça da mesma loja não marca a home de novo.
		await env.DB.prepare('UPDATE stores SET next_check_at = NULL').run();
		await createTrackedProduct(env.DB, { ...input, url: `${PRODUCT_URL}-2` }, NOW + MINUTE);
		expect((await getStoreByDomain(env.DB, 'loja-uoou.com.br'))?.nextCheckAt).toBeNull();
	});

	it('com a URL repetida, nada fica gravado, nem o produto', async () => {
		await createTrackedProduct(env.DB, input, NOW);
		await expect(createTrackedProduct(env.DB, { ...input, name: 'Outra' }, NOW)).rejects.toThrow(/UNIQUE/);
		expect((await listProducts(env.DB)).map((p) => p.name)).toEqual(['Calça']);
		expect(await count('snapshots')).toBe(1);
	});
});

describe('pending_actions do /add', () => {
	it('payload de um formato antigo é descartado', async () => {
		await setPendingAction(env.DB, CHAT_ID, { kind: 'add_url' }, NOW + PENDING_ACTION_TTL_MS, NOW);
		await env.DB.prepare(`UPDATE pending_actions SET kind = 'add_size', payload_json = '{"draft":{"url":"x"}}'`).run();
		expect(await getPendingAction(env.DB, CHAT_ID, NOW)).toBeNull();
	});
});

describe('productName', () => {
	it.each([
		['CALÇA DE TESTE ESCURA', 'Calça de teste escura'],
		['  CAMISETA   OVERSIZED ', 'Camiseta oversized'],
		['Calça Teste Escura', 'Calça Teste Escura'],
		['2025', '2025'],
	])('%j vira %j', (title, name) => {
		expect(productName(title)).toBe(name);
	});
});
