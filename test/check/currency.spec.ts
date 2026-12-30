import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { checkSource } from '../../src/check/check-source';
import { previewPage } from '../../src/check/preview';
import { getSource } from '../../src/db/sources';
import { FetchError, type PageFetcher } from '../../src/fetcher';
import { shopify } from '../../src/stores/shopify';
import type { Notifier } from '../../src/telegram/client';
import { NOW, createProduct, createSource, createStore } from '../db/helpers';
import productPage from '../fixtures/shopify-pagina.html?raw';
import productBody from '../fixtures/shopify-produto.json?raw';

const MINUTE = 60 * 1000;
const PRODUCT_URL = 'https://loja.example/products/produto-teste';
const IN_DOLLARS = productPage.replace('"active":"BRL"', '"active":"USD"');
/** O preço do JSON cai de R$ 200,00 para 36,00, como se a loja passasse a mostrar em dólar. */
const DOLLAR_PRICE = productBody.replaceAll('"price": 20000', '"price": 3600');

/** Loja falsa: o JSON no `.js` e o HTML no link da peça. O HTML pode não abrir. */
function shop(json: string, html: string | FetchError) {
	const fetched: string[] = [];
	const fetcher: PageFetcher = async (url) => {
		fetched.push(url);
		if (!url.endsWith('.js') && html instanceof FetchError) throw html;
		const headers = new Headers({ age: url.endsWith('.js') ? '1' : '999' });
		return { requestedUrl: url, finalUrl: url, status: 200, headers, html: url.endsWith('.js') ? json : (html as string) };
	};
	return { fetcher, fetched };
}

describe('moeda na prévia', () => {
	it('loja nova com o preço em outra moeda é recusada antes de ler os dados', async () => {
		const { fetcher, fetched } = shop(productBody, IN_DOLLARS);
		expect(await previewPage(PRODUCT_URL, undefined, fetcher)).toEqual({
			outcome: 'module_broken',
			error: { message: 'a loja mostrou o preço em USD, e não em real' },
		});
		expect(fetched).toEqual([PRODUCT_URL]);
	});

	it('loja já cadastrada: lê os dados e confere a moeda no HTML', async () => {
		const real = shop(productBody, productPage);
		expect(await previewPage(PRODUCT_URL, shopify, real.fetcher)).toMatchObject({ outcome: 'ok', snapshot: { priceCents: 20000 } });
		expect(real.fetched).toEqual([`${PRODUCT_URL}.js`, PRODUCT_URL]);
		expect(await previewPage(PRODUCT_URL, shopify, shop(productBody, IN_DOLLARS).fetcher)).toMatchObject({ outcome: 'module_broken' });
	});

	it.each([
		['não abre', new FetchError('timeout', 'sem resposta')],
		['não diz a moeda', '<html></html>'],
	])('o HTML que %s não impede o cadastro, e a prévia diz que a moeda ficou sem conferir', async (_name, html) => {
		expect(await previewPage(PRODUCT_URL, shopify, shop(productBody, html).fetcher)).toMatchObject({
			outcome: 'ok',
			currencyUnverified: true,
		});
		expect(await previewPage(PRODUCT_URL, shopify, shop(productBody, productPage).fetcher)).not.toHaveProperty('currencyUnverified');
	});

	it('loja nova: a página que não diz a moeda também fica sem conferir', async () => {
		const silent = productPage.replace('"active":"BRL"', '"rate":"1.0"');
		expect(silent).not.toBe(productPage);
		expect(await previewPage(PRODUCT_URL, undefined, shop(productBody, silent).fetcher)).toMatchObject({
			outcome: 'ok',
			currencyUnverified: true,
		});
		expect(await previewPage(PRODUCT_URL, undefined, shop(productBody, productPage).fetcher)).not.toHaveProperty('currencyUnverified');
	});

	it('sem os dados da peça, não gasta a busca do HTML', async () => {
		const { fetcher, fetched } = shop('<html>bloqueio</html>', productPage);
		expect((await previewPage(PRODUCT_URL, shopify, fetcher)).outcome).not.toBe('ok');
		expect(fetched).toEqual([`${PRODUCT_URL}.js`]);
	});
});

describe('moeda no salto de preço', () => {
	/** Fonte já checada a R$ 200,00. */
	async function seedChecked() {
		const store = await createStore(env.DB, { domain: 'loja.example', adapterId: 'shopify', name: 'Loja' }, NOW);
		const product = await createProduct(env.DB, { name: 'Bota', desiredSize: '42' }, NOW);
		const source = await createSource(env.DB, { productId: product.id, storeId: store.id, url: PRODUCT_URL, sizeLabel: '42' }, NOW);
		await check(source.id, NOW, shop(productBody, productPage));
		return source.id;
	}

	const check = (id: number, now: number, { fetcher }: ReturnType<typeof shop>, notify?: Notifier) =>
		checkSource(env.DB, id, now, { fetcher, random: () => 0.5, ...(notify && { notify }) });

	it('preço em outra moeda vira falha na segunda leitura, sem gravar o preço', async () => {
		const id = await seedChecked();
		const first = shop(DOLLAR_PRICE, IN_DOLLARS);
		expect(await check(id, NOW + 30 * MINUTE, first)).toMatchObject({ jump: { type: 'price_drop', confirmed: false } });
		expect(first.fetched).toEqual([`${PRODUCT_URL}.js`]);

		const second = shop(DOLLAR_PRICE, IN_DOLLARS);
		const report = await check(id, NOW + 33 * MINUTE, second);
		expect(report).toMatchObject({
			outcome: 'module_broken',
			error: { message: 'a loja mostrou o preço em USD, e não em real' },
			snapshotRecorded: false,
			// O log mostra os headers da leitura dos dados, e não os do HTML.
			headers: { age: '1' },
		});
		expect(second.fetched).toEqual([`${PRODUCT_URL}.js`, PRODUCT_URL]);
		expect(await getSource(env.DB, id)).toMatchObject({ priceCents: 20000, failCount: 1, lastOutcome: 'module_broken' });

		// De volta ao real, a leitura vale na hora.
		expect(await check(id, NOW + 50 * MINUTE, shop(productBody, productPage))).toMatchObject({
			outcome: 'ok',
			state: { priceCents: 20000 },
		});
		expect(await getSource(env.DB, id)).toMatchObject({ failCount: 0, jumpSeenAt: null });
	});

	it('alta que veio de outra moeda também vira falha', async () => {
		const id = await seedChecked();
		const inPesos = shop(
			productBody.replaceAll('"price": 20000', '"price": 9000000'),
			productPage.replace('"active":"BRL"', '"active":"ARS"'),
		);
		expect(await check(id, NOW + 30 * MINUTE, inPesos)).toMatchObject({ jump: { type: 'price_rise', confirmed: false } });
		expect(await check(id, NOW + 33 * MINUTE, inPesos)).toMatchObject({
			outcome: 'module_broken',
			error: { message: 'a loja mostrou o preço em ARS, e não em real' },
		});
		expect((await getSource(env.DB, id))?.priceCents).toBe(20000);
	});

	it.each([
		['não abre', new FetchError('timeout', 'sem resposta')],
		['é a de bloqueio, sem a moeda', '<html>Access denied</html>'],
	])('com a página que %s, o salto espera 1 h por uma que diga a moeda', async (_name, html) => {
		const id = await seedChecked();
		const blocked = shop(DOLLAR_PRICE, html);
		const held = { outcome: 'ok', jump: { type: 'price_drop', confirmed: false }, snapshotRecorded: false };
		expect(await check(id, NOW + 30 * MINUTE, blocked)).toMatchObject(held);
		// Já se repetiu, e a próxima visita volta ao intervalo normal.
		const second = await check(id, NOW + 33 * MINUTE, blocked);
		expect(second).toMatchObject(held);
		expect(second.nextCheckAt).toBeGreaterThan(NOW + 50 * MINUTE);
		expect(await check(id, NOW + 89 * MINUTE, blocked)).toMatchObject(held);
		expect(await getSource(env.DB, id)).toMatchObject({ priceCents: 20000, failCount: 0, jumpSeenAt: NOW + 30 * MINUTE });

		// No fim do prazo, vale a leitura do momento, e o alerta diz que a moeda ficou sem conferir.
		const sent: string[] = [];
		const last = await check(id, NOW + 90 * MINUTE, blocked, async ({ html }) => void sent.push(html));
		expect(last).toMatchObject({ jump: { type: 'price_drop', confirmed: true } });
		expect(sent).toEqual([expect.stringContaining('\nNão consegui conferir a moeda desse preço.')]);
		expect((await getSource(env.DB, id))?.priceCents).toBe(3600);
	});

	it('a página que volta a abrir em dólar durante a espera vira falha', async () => {
		const id = await seedChecked();
		const blocked = shop(DOLLAR_PRICE, new FetchError('timeout', 'sem resposta'));
		await check(id, NOW + 30 * MINUTE, blocked);
		await check(id, NOW + 33 * MINUTE, blocked);
		expect(await check(id, NOW + 63 * MINUTE, shop(DOLLAR_PRICE, IN_DOLLARS))).toMatchObject({ outcome: 'module_broken' });
		expect((await getSource(env.DB, id))?.priceCents).toBe(20000);
	});

	it('queda de verdade, em real, vale na segunda leitura', async () => {
		const id = await seedChecked();
		const sent: string[] = [];
		const notify: Notifier = async ({ html }) => void sent.push(html);
		await check(id, NOW + 30 * MINUTE, shop(DOLLAR_PRICE, productPage), notify);
		expect(await check(id, NOW + 33 * MINUTE, shop(DOLLAR_PRICE, productPage), notify)).toMatchObject({
			outcome: 'ok',
			jump: { type: 'price_drop', confirmed: true },
		});
		expect(sent).toHaveLength(1);
		expect(sent[0]).not.toContain('moeda');
		expect((await getSource(env.DB, id))?.priceCents).toBe(3600);
	});

	it('peça que esgota inteira não gasta a busca do HTML', async () => {
		const id = await seedChecked();
		const soldOut = productBody.replaceAll('"available": true', '"available": false');
		await check(id, NOW + 30 * MINUTE, shop(soldOut, productPage));
		const second = shop(soldOut, productPage);
		expect(await check(id, NOW + 33 * MINUTE, second)).toMatchObject({ outcome: 'ok', jump: { type: 'sold_out', confirmed: true } });
		expect(second.fetched).toEqual([`${PRODUCT_URL}.js`]);
	});
});
