import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { checkSource } from '../../src/check/check-source';
import { previewPage } from '../../src/check/preview';
import { createProduct } from '../../src/db/products';
import { createSource, getSource } from '../../src/db/sources';
import { createStore } from '../../src/db/stores';
import { FetchError, type PageFetcher } from '../../src/fetcher';
import { shopify } from '../../src/stores/shopify';
import { NOW } from '../db/helpers';
import pagina from '../fixtures/shopify-pagina.html?raw';
import produto from '../fixtures/shopify-produto.json?raw';

const MINUTE = 60 * 1000;
const URL_PRODUTO = 'https://loja.example/products/produto-teste';
const EM_DOLAR = pagina.replace('"active":"BRL"', '"active":"USD"');
/** O preço do JSON cai de R$ 200,00 para 36,00, como se a loja passasse a mostrar em dólar. */
const PRECO_EM_DOLAR = produto.replaceAll('"price": 20000', '"price": 3600');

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
		const { fetcher, fetched } = shop(produto, EM_DOLAR);
		expect(await previewPage(URL_PRODUTO, undefined, fetcher)).toEqual({
			outcome: 'module_broken',
			error: { message: 'a loja mostrou o preço em USD, e não em real' },
		});
		expect(fetched).toEqual([URL_PRODUTO]);
	});

	it('loja já cadastrada: lê os dados e confere a moeda no HTML', async () => {
		const real = shop(produto, pagina);
		expect(await previewPage(URL_PRODUTO, shopify, real.fetcher)).toMatchObject({ outcome: 'ok', snapshot: { priceCents: 20000 } });
		expect(real.fetched).toEqual([`${URL_PRODUTO}.js`, URL_PRODUTO]);
		expect(await previewPage(URL_PRODUTO, shopify, shop(produto, EM_DOLAR).fetcher)).toMatchObject({ outcome: 'module_broken' });
	});

	it.each([
		['não abre', new FetchError('timeout', 'sem resposta')],
		['não diz a moeda', '<html></html>'],
	])('o HTML que %s não impede o cadastro', async (_name, html) => {
		expect(await previewPage(URL_PRODUTO, shopify, shop(produto, html).fetcher)).toMatchObject({ outcome: 'ok' });
	});

	it('sem os dados da peça, não gasta a busca do HTML', async () => {
		const { fetcher, fetched } = shop('<html>bloqueio</html>', pagina);
		expect((await previewPage(URL_PRODUTO, shopify, fetcher)).outcome).not.toBe('ok');
		expect(fetched).toEqual([`${URL_PRODUTO}.js`]);
	});
});

describe('moeda no salto de preço', () => {
	/** Fonte já checada a R$ 200,00. */
	async function seedChecked() {
		const store = await createStore(env.DB, { domain: 'loja.example', adapterId: 'shopify', name: 'Loja' }, NOW);
		const product = await createProduct(env.DB, { name: 'Bota', desiredSize: '42' }, NOW);
		const source = await createSource(env.DB, { productId: product.id, storeId: store.id, url: URL_PRODUTO, sizeLabel: '42' }, NOW);
		await check(source.id, NOW, shop(produto, pagina));
		return source.id;
	}

	const check = (id: number, now: number, { fetcher }: ReturnType<typeof shop>) =>
		checkSource(env.DB, id, now, { fetcher, random: () => 0.5 });

	it('preço em outra moeda vira falha na segunda leitura, sem gravar o preço', async () => {
		const id = await seedChecked();
		const first = shop(PRECO_EM_DOLAR, EM_DOLAR);
		expect(await check(id, NOW + 30 * MINUTE, first)).toMatchObject({ jump: { type: 'price_drop', confirmed: false } });
		expect(first.fetched).toEqual([`${URL_PRODUTO}.js`]);

		const second = shop(PRECO_EM_DOLAR, EM_DOLAR);
		const report = await check(id, NOW + 33 * MINUTE, second);
		expect(report).toMatchObject({
			outcome: 'module_broken',
			error: { message: 'a loja mostrou o preço em USD, e não em real' },
			snapshotRecorded: false,
			// O log mostra os headers da leitura dos dados, e não os do HTML.
			headers: { age: '1' },
		});
		expect(second.fetched).toEqual([`${URL_PRODUTO}.js`, URL_PRODUTO]);
		expect(await getSource(env.DB, id)).toMatchObject({ priceCents: 20000, failCount: 1, lastOutcome: 'module_broken' });

		// De volta ao real, a leitura vale na hora.
		expect(await check(id, NOW + 50 * MINUTE, shop(produto, pagina))).toMatchObject({ outcome: 'ok', state: { priceCents: 20000 } });
		expect(await getSource(env.DB, id)).toMatchObject({ failCount: 0, jumpSeenAt: null });
	});

	it('alta que veio de outra moeda também vira falha', async () => {
		const id = await seedChecked();
		const inPesos = shop(produto.replaceAll('"price": 20000', '"price": 9000000'), pagina.replace('"active":"BRL"', '"active":"ARS"'));
		expect(await check(id, NOW + 30 * MINUTE, inPesos)).toMatchObject({ jump: { type: 'price_rise', confirmed: false } });
		expect(await check(id, NOW + 33 * MINUTE, inPesos)).toMatchObject({
			outcome: 'module_broken',
			error: { message: 'a loja mostrou o preço em ARS, e não em real' },
		});
		expect((await getSource(env.DB, id))?.priceCents).toBe(20000);
	});

	it('queda de verdade, em real, vale na segunda leitura', async () => {
		const id = await seedChecked();
		await check(id, NOW + 30 * MINUTE, shop(PRECO_EM_DOLAR, pagina));
		expect(await check(id, NOW + 33 * MINUTE, shop(PRECO_EM_DOLAR, pagina))).toMatchObject({
			outcome: 'ok',
			jump: { type: 'price_drop', confirmed: true },
		});
		expect((await getSource(env.DB, id))?.priceCents).toBe(3600);
	});

	it('peça que esgota inteira não gasta a busca do HTML', async () => {
		const id = await seedChecked();
		const soldOut = produto.replaceAll('"available": true', '"available": false');
		await check(id, NOW + 30 * MINUTE, shop(soldOut, pagina));
		const second = shop(soldOut, pagina);
		expect(await check(id, NOW + 33 * MINUTE, second)).toMatchObject({ outcome: 'ok', jump: { type: 'sold_out', confirmed: true } });
		expect(second.fetched).toEqual([`${URL_PRODUTO}.js`]);
	});
});
