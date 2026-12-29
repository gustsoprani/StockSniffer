import { describe, expect, it } from 'vitest';
import { classify } from '../../src/check/classify';
import { toSourceState } from '../../src/check/source-state';
import { detectAdapter } from '../../src/stores/registry';
import { parseShopify, shopify, shopifyDataUrl } from '../../src/stores/shopify';
import { ParseError } from '../../src/stores/types';
import nuvemshopProduct from '../fixtures/nuvemshop-produto.html?raw';
import colors from '../fixtures/shopify-cores.json?raw';
import soldOut from '../fixtures/shopify-esgotado.json?raw';
import productPage from '../fixtures/shopify-pagina.html?raw';
import productBody from '../fixtures/shopify-produto.json?raw';
import promo from '../fixtures/shopify-promo.json?raw';
import oneSize from '../fixtures/shopify-tamanho-unico.json?raw';

function expectParseError(body: string, field: string) {
	try {
		parseShopify(body);
	} catch (e) {
		expect(e).toBeInstanceOf(ParseError);
		expect((e as ParseError).field).toBe(field);
		return;
	}
	throw new Error('esperava ParseError');
}

/** Troca um campo do JSON da fixture. */
function withJson(body: string, change: (p: Record<string, unknown>) => void): string {
	const p = JSON.parse(body) as Record<string, unknown>;
	change(p);
	return JSON.stringify(p);
}

describe('parseShopify', () => {
	it('lê título, preço, foto e a disponibilidade de cada tamanho, sem quantidade', () => {
		const s = parseShopify(productBody);
		expect(s.title).toBe('PRODUTO DE TESTE');
		expect(s.priceCents).toBe(20000);
		expect(s.listPriceCents).toBeUndefined();
		expect(s.pixPriceCents).toBeUndefined();
		expect(s.imageUrl).toMatch(/^https:\/\/cdn\.shopify\.com\//);
		expect(s.sizes.map((z) => [z.label, z.available])).toEqual([
			['37', false],
			['38', true],
			['39', false],
			['40', true],
			['41', true],
			['42', true],
			['43', true],
			['44', true],
		]);
		expect(s.sizes.every((z) => z.stock === undefined && z.priceCents === undefined)).toBe(true);
	});

	it('promoção num tamanho: cada tamanho leva os seus preços, e o "De" igual ao preço não conta', () => {
		const s = parseShopify(promo);
		expect(s).toMatchObject({ priceCents: 20000, listPriceCents: 23529 });
		expect(s.sizes.map((z) => [z.label, z.priceCents, z.listPriceCents])).toEqual([
			['P', 20000, 23529],
			['M', 23529, undefined],
			['G', 23529, undefined],
			['GG', 23529, undefined],
		]);
		expect(toSourceState(s, 'M')).toMatchObject({ priceCents: 23529, listPriceCents: null, stock: null, available: true });
	});

	it('tudo esgotado', () => {
		const s = parseShopify(soldOut);
		expect(s.priceCents).toBe(20000);
		expect(s.sizes.map((z) => z.label)).toEqual(['S', 'M', 'L', 'XL', '2XL', '3XL']);
		expect(s.sizes.some((z) => z.available)).toBe(false);
		expect(toSourceState(s, '3xl')).toMatchObject({ available: false, stock: null });
	});

	it('produto com várias cores dá ParseError', () => {
		expectParseError(colors, 'cores');
	});

	it('sem opção de tamanho, JSON quebrado ou preço inválido dá ParseError', () => {
		expectParseError(
			withJson(productBody, (p) => {
				(p.options as Array<{ name: string }>)[0].name = 'Title';
			}),
			'tamanhos',
		);
		expectParseError('{"variants": [', 'produto');
		expectParseError(
			withJson(productBody, (p) => {
				(p.variants as Array<{ price: unknown }>)[0].price = '200.00';
			}),
			'produto',
		);
	});
});

describe('parseShopify: tamanho único', () => {
	it('peça sem opção de tamanho, com uma variante só', () => {
		const s = parseShopify(oneSize);
		expect(s.priceCents).toBe(20000);
		expect(s.sizes).toEqual([{ label: 'Único', available: true, variantId: '9000001' }]);
	});

	it('mais de uma variante sem opção de tamanho continua recusada', () => {
		const two = withJson(oneSize, (p) => {
			const [variant] = p.variants as Array<Record<string, unknown>>;
			p.variants = [variant, { ...variant, id: 9000002, option1: 'Outra' }];
		});
		expectParseError(two, 'tamanhos');
	});
});

describe('shopifyDataUrl', () => {
	it.each([
		['https://loja-shopify.com.br/products/produto-teste', 'https://loja-shopify.com.br/products/produto-teste.js'],
		['https://loja.com/products/camisa?variant=123', 'https://loja.com/products/camisa.js'],
		['https://loja.com/collections/novidades/products/camisa', 'https://loja.com/products/camisa.js'],
		['https://loja.com/en/products/camisa/', 'https://loja.com/products/camisa.js'],
		['https://loja.com/products/camisa.json', 'https://loja.com/products/camisa.js'],
		['https://loja.com/pages/sobre', 'https://loja.com/pages/sobre'],
	])('%s vira %s', (url, data) => {
		expect(shopifyDataUrl(url)).toBe(data);
	});
});

describe('shopify (módulo)', () => {
	const page = (body: string, finalUrl = 'https://loja.com/products/camisa.js', status = 200) => ({
		page: { requestedUrl: 'https://loja.com/products/camisa.js', finalUrl, status, headers: new Headers(), html: body },
	});

	it('o /add reconhece a plataforma pela página; páginas de outras plataformas ficam com o módulo delas', () => {
		expect(detectAdapter(productPage)?.id).toBe('shopify');
		expect(detectAdapter(nuvemshopProduct)?.id).toBe('nuvemshop');
	});

	it('lê a moeda no HTML, e null quando ele não diz', () => {
		expect(shopify.priceCurrency?.(productPage)).toBe('BRL');
		expect(shopify.priceCurrency?.('<html></html>')).toBeNull();
	});

	it('o JSON é a página de produto; HTML não é', () => {
		expect(shopify.isProductPage(productBody)).toBe(true);
		expect(shopify.isProductPage(productPage)).toBe(false);
	});

	it('loja com senha (redireciona para /password) fecha direto', () => {
		const closed = classify(page('<html>senha</html>', 'https://loja.com/password'), 'https://loja.com/products/camisa.js', shopify);
		expect(closed).toMatchObject({ outcome: 'store_closed', storeClosedConfirmed: true });
	});

	it('produto removido continua 404', () => {
		expect(
			classify(page('{"error":"Not Found"}', 'https://loja.com/products/camisa.js', 404), 'https://loja.com/products/camisa.js', shopify),
		).toMatchObject({
			outcome: 'product_removed',
		});
	});

	it('disponível ou esgotado, é checado a cada 30 min; depois de um bloqueio, espera 1 h', () => {
		expect(shopify.checkIntervalMs).toBe(30 * 60 * 1000);
		expect(shopify.soldOutIntervalMs).toBe(30 * 60 * 1000);
		expect(shopify.blockWaitMs).toBe(60 * 60 * 1000);
	});
});
