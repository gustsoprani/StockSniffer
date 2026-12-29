import { describe, expect, it } from 'vitest';
import { toSourceState } from '../../src/check/source-state';
import { parseUoou, uoou } from '../../src/stores/uoou';
import { ParseError } from '../../src/stores/types';
import category from '../fixtures/uoou-categoria.html?raw';
import soldOut from '../fixtures/uoou-produto-esgotado.html?raw';
import otherStore from '../fixtures/uoou-produto-outra-loja.html?raw';
import partial from '../fixtures/uoou-produto-parcial.html?raw';
import onDemand from '../fixtures/uoou-produto-sob-encomenda.html?raw';

/** Troca um trecho da fixture; falha se o trecho não existir, para o teste não passar sem querer. */
function mutate(html: string, from: string | RegExp, to: string): string {
	const out = html.replace(from, to);
	if (out === html) throw new Error(`trecho não encontrado na fixture: ${from}`);
	return out;
}

function expectParseError(html: string, field: string) {
	try {
		parseUoou(html);
	} catch (e) {
		expect(e).toBeInstanceOf(ParseError);
		expect((e as ParseError).field).toBe(field);
		return;
	}
	throw new Error('parseUoou deveria ter lançado ParseError');
}

describe('uoou.isProductPage', () => {
	it('reconhece páginas de produto, com ou sem estoque, de lojas diferentes', () => {
		expect(uoou.isProductPage(partial)).toBe(true);
		expect(uoou.isProductPage(soldOut)).toBe(true);
		expect(uoou.isProductPage(otherStore)).toBe(true);
		expect(uoou.isProductPage(onDemand)).toBe(true);
	});

	it('reconhece pelo window.productInfo, mesmo sem JSON-LD de produto (tema de outra loja)', () => {
		expect(uoou.isProductPage(mutate(partial, /<script type="application\/ld\+json">[\s\S]*?<\/script>/, ''))).toBe(true);
	});

	it('não reconhece página de categoria nem HTML vazio', () => {
		expect(uoou.isProductPage(category)).toBe(false);
		expect(uoou.isProductPage('')).toBe(false);
	});
});

describe('parseUoou: produto com parte dos tamanhos em estoque', () => {
	const snap = parseUoou(partial);

	it('lê título e preços', () => {
		expect(snap.title).toBe('PRODUTO DE TESTE');
		expect(snap.priceCents).toBe(20000);
		expect(snap.pixPriceCents).toBe(19000);
		expect(snap.listPriceCents).toBe(23530);
	});

	it('lê a foto principal do og:image', () => {
		expect(snap.imageUrl).toBe(
			'https://adaptive-images.uooucdn.com.br/tr:w-1100,h-1594,c-at_max,pr-true,q-90/a00001-teste00001/pv/00/00/00/00000000000000000000000001.jpg',
		);
	});

	it('sem og:image, sai sem foto e sem erro', () => {
		expect(parseUoou(mutate(partial, /<meta property="og:image"[^>]*>/, '')).imageUrl).toBeUndefined();
	});

	it('ignora preços de cards de outros produtos na mesma página', () => {
		// A fixture tem um card com "De: R$ 322,72" e "R$ 245,26 NO PIX" antes dos slots do produto.
		expect(snap.listPriceCents).not.toBe(32272);
		expect(snap.pixPriceCents).not.toBe(24526);
	});

	it('lê todos os tamanhos, com estoque por tamanho', () => {
		expect(snap.sizes.map((s) => s.label)).toEqual(['36', '38', '40', '42', '44', '46', '48', '50', '52', '54']);
		expect(snap.sizes.find((s) => s.label === '42')).toEqual({ label: '42', available: true, stock: 2, variantId: '9000005' });
		expect(snap.sizes.find((s) => s.label === '48')).toEqual({ label: '48', available: true, stock: 3, variantId: '9000008' });
	});

	it('marca como esgotado o tamanho com variants: []', () => {
		expect(snap.sizes.find((s) => s.label === '44')).toEqual({ label: '44', available: false, stock: 0 });
		expect(snap.sizes.filter((s) => s.available)).toHaveLength(2);
	});

	it('detecta reposição pelo rótulo: o tamanho volta a ter variante e estoque', () => {
		let html = mutate(
			partial,
			'"value":"44","color_hexa":"#000000","image":null,"type":"size","sort":110,"variants":[]',
			'"value":"44","color_hexa":"#000000","image":null,"type":"size","sort":110,"variants":[9000006]',
		);
		html = mutate(html, 'data-variant-id="9000006" data-variant-stock="0"', 'data-variant-id="9000006" data-variant-stock="5"');
		expect(parseUoou(html).sizes.find((s) => s.label === '44')).toEqual({ label: '44', available: true, stock: 5, variantId: '9000006' });
	});

	it('sem promoção, não tem preço "De"', () => {
		const noSale = mutate(partial, /<div id="mainBoxPriceOf" class="box-price-of">[\s\S]*?<\/div>/g, '');
		const s = parseUoou(noSale);
		expect(s.listPriceCents).toBeUndefined();
		expect(s.pixPriceCents).toBe(19000);
	});
});

describe('parseUoou: produto todo esgotado', () => {
	const snap = parseUoou(soldOut);

	it('lê título e preço, sem Pix nem "De" (a página não tem slots)', () => {
		expect(snap.title).toBe('PRODUTO DE TESTE');
		expect(snap.priceCents).toBe(20000);
		expect(snap.pixPriceCents).toBeUndefined();
		expect(snap.listPriceCents).toBeUndefined();
	});

	it('todos os tamanhos esgotados', () => {
		expect(snap.sizes.map((s) => s.label)).toEqual(['36', '38', '40', '42', '44', '46', '48', '50', '52']);
		expect(snap.sizes.every((s) => !s.available && s.stock === 0)).toBe(true);
	});
});

describe('parseUoou: outra loja da plataforma, com outro tema', () => {
	const snap = parseUoou(otherStore);

	it('lê título, preços, foto e estoque', () => {
		expect(snap).toMatchObject({
			title: 'PRODUTO DE TESTE',
			priceCents: 20000,
			pixPriceCents: 19000,
			listPriceCents: 34327,
		});
		expect(snap.imageUrl).toMatch(/^https:\/\/adaptive-images\.uooucdn\.com\.br\//);
	});

	it('aceita rótulo de tamanho duplo, como "M/M"', () => {
		expect(snap.sizes.map((s) => `${s.label}:${s.stock}`)).toEqual(['S/P:3', 'M/M:4', 'L/G:4', 'XL/GG:4']);
		expect(toSourceState(snap, 'm/m')).toMatchObject({ available: true, stock: 4 });
	});
});

describe('parseUoou: venda sob encomenda', () => {
	const snap = parseUoou(onDemand);

	it('variante sob encomenda está disponível mesmo com estoque 0, sem quantidade conhecida', () => {
		expect(snap.sizes.map((s) => s.label)).toEqual(['P', 'M', 'G', 'GG', 'G1', 'G2']);
		expect(snap.sizes.every((s) => s.available && s.stock === undefined)).toBe(true);
		expect(toSourceState(snap, 'G')).toMatchObject({ available: true, stock: null });
	});

	it('loja sem Pix: só o preço do cartão', () => {
		expect(snap).toMatchObject({ title: 'PRODUTO DE TESTE', priceCents: 20000 });
		expect(snap.pixPriceCents).toBeUndefined();
		expect(snap.listPriceCents).toBeUndefined();
	});

	it('sem a marca de sob encomenda, estoque 0 volta a ser esgotado', () => {
		const html = mutate(onDemand, /data-variant-ondemand="1"/g, 'data-variant-ondemand=""');
		expect(parseUoou(html).sizes.every((s) => !s.available && s.stock === 0)).toBe(true);
	});
});

describe('parseUoou: falhas dizem qual dado faltou', () => {
	it('sem window.productInfo', () => {
		expectParseError(mutate(partial, 'window.productInfo = ', 'window.outraCoisa = '), 'productInfo');
	});

	it('sem o bloco de estoque', () => {
		expectParseError(mutate(partial, 'id="product-variants"', 'id="outro-bloco"'), 'estoque');
	});

	it('com o JSON de opções quebrado', () => {
		expectParseError(mutate(partial, 'data: { options: [{"name":"Cor"', 'data: { options: [{name:"Cor"'), 'opções');
	});

	it('sem grupo de tamanhos', () => {
		let html = mutate(partial, '"type":"size","sort":2', '"type":"material","sort":2');
		html = mutate(html, '{"name":"Tamanho","id":9000015', '{"name":"Material","id":9000015');
		expectParseError(html, 'tamanhos');
	});

	it('acha o grupo de tamanhos pelo nome se o type mudar', () => {
		const html = mutate(partial, '"type":"size","sort":2', '"type":"material","sort":2');
		expect(parseUoou(html).sizes).toHaveLength(10);
	});

	it('tamanho aponta para variante sem estoque declarado', () => {
		expectParseError(
			mutate(partial, 'data-variant-id="9000005" data-variant-stock="2"', 'data-variant-id="9999999" data-variant-stock="2"'),
			'estoque',
		);
	});

	it('produto com estoque, mas sem slots de preço', () => {
		expectParseError(mutate(partial, /<div slot="/g, '<div data-slot="'), 'slots de preço');
	});

	it('Pix sem valor', () => {
		expectParseError(mutate(partial, /<span class="payment-method-value">R\$ 190,00<\/span>/g, ''), 'pix');
	});

	it('página de categoria não é parseável', () => {
		expectParseError(category, 'productInfo');
	});

	it('produto com mais de uma cor na mesma página', () => {
		const html = mutate(
			partial,
			'"variants":[9000005,9000008]}]},{"name":"Tamanho"',
			'"variants":[9000005]},{"id":9000099,"presentation":"Cor","value":"Azul","type":"color","variants":[9000008]}]},{"name":"Tamanho"',
		);
		expectParseError(html, 'cores');
	});

	it('loja que só mostra o preço com login', () => {
		expectParseError(mutate(partial, '<html><head>', '<html><head><div class="price-no-show"></div>'), 'preço');
	});
});
