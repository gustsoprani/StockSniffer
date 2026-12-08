import { describe, expect, it } from 'vitest';
import { parseUoou, uoou } from '../../src/stores/uoou';
import { ParseError } from '../../src/stores/types';
import categoria from '../fixtures/uoou-categoria.html?raw';
import esgotado from '../fixtures/uoou-produto-esgotado.html?raw';
import parcial from '../fixtures/uoou-produto-parcial.html?raw';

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
	it('reconhece páginas de produto, com ou sem estoque', () => {
		expect(uoou.isProductPage(parcial)).toBe(true);
		expect(uoou.isProductPage(esgotado)).toBe(true);
	});

	it('não reconhece página de categoria nem HTML vazio', () => {
		expect(uoou.isProductPage(categoria)).toBe(false);
		expect(uoou.isProductPage('')).toBe(false);
	});
});

describe('parseUoou: produto com parte dos tamanhos em estoque', () => {
	const snap = parseUoou(parcial);

	it('lê título e preços', () => {
		expect(snap.title).toBe('CALÇA DE TESTE ESCURA');
		expect(snap.priceCents).toBe(29741);
		expect(snap.pixPriceCents).toBe(28254);
		expect(snap.listPriceCents).toBe(34990);
	});

	it('lê a foto principal do og:image', () => {
		expect(snap.imageUrl).toBe(
			'https://adaptive-images.uooucdn.com.br/tr:w-1100,h-1594,c-at_max,pr-true,q-90/a00001-teste00001/pv/62/72/8e/8546bfbdc2084556d8313c3abe.jpg',
		);
	});

	it('sem og:image, sai sem foto e sem erro', () => {
		expect(parseUoou(mutate(parcial, /<meta property="og:image"[^>]*>/, '')).imageUrl).toBeUndefined();
	});

	it('ignora preços de cards de outros produtos na mesma página', () => {
		// A fixture tem um card com "De: R$ 479,90" e "R$ 364,72 NO PIX" antes dos slots do produto.
		expect(snap.listPriceCents).not.toBe(47990);
		expect(snap.pixPriceCents).not.toBe(36472);
	});

	it('lê todos os tamanhos, com estoque por tamanho', () => {
		expect(snap.sizes.map((s) => s.label)).toEqual(['36', '38', '40', '42', '44', '46', '48', '50', '52', '54']);
		expect(snap.sizes.find((s) => s.label === '42')).toEqual({ label: '42', available: true, stock: 2, variantId: '3610905' });
		expect(snap.sizes.find((s) => s.label === '48')).toEqual({ label: '48', available: true, stock: 3, variantId: '3610908' });
	});

	it('marca como esgotado o tamanho com variants: []', () => {
		expect(snap.sizes.find((s) => s.label === '44')).toEqual({ label: '44', available: false, stock: 0 });
		expect(snap.sizes.filter((s) => s.available)).toHaveLength(2);
	});

	it('detecta reposição pelo rótulo: o tamanho volta a ter variante e estoque', () => {
		let html = mutate(parcial, '"value":"44","color_hexa":"#000000","image":null,"type":"size","sort":110,"variants":[]', '"value":"44","color_hexa":"#000000","image":null,"type":"size","sort":110,"variants":[3610906]');
		html = mutate(html, 'data-variant-id="3610906" data-variant-stock="0"', 'data-variant-id="3610906" data-variant-stock="5"');
		expect(parseUoou(html).sizes.find((s) => s.label === '44')).toEqual({ label: '44', available: true, stock: 5, variantId: '3610906' });
	});

	it('sem promoção, não tem preço "De"', () => {
		const semPromo = mutate(parcial, /<div id="mainBoxPriceOf" class="box-price-of">[\s\S]*?<\/div>/g, '');
		const s = parseUoou(semPromo);
		expect(s.listPriceCents).toBeUndefined();
		expect(s.pixPriceCents).toBe(28254);
	});
});

describe('parseUoou: produto todo esgotado', () => {
	const snap = parseUoou(esgotado);

	it('lê título e preço, sem Pix nem "De" (a página não tem slots)', () => {
		expect(snap.title).toBe('CALÇA DE TESTE PRETA');
		expect(snap.priceCents).toBe(28041);
		expect(snap.pixPriceCents).toBeUndefined();
		expect(snap.listPriceCents).toBeUndefined();
	});

	it('todos os tamanhos esgotados', () => {
		expect(snap.sizes.map((s) => s.label)).toEqual(['36', '38', '40', '42', '44', '46', '48', '50', '52']);
		expect(snap.sizes.every((s) => !s.available && s.stock === 0)).toBe(true);
	});
});

describe('parseUoou: falhas dizem qual dado faltou', () => {
	it('sem window.productInfo', () => {
		expectParseError(mutate(parcial, 'window.productInfo = ', 'window.outraCoisa = '), 'productInfo');
	});

	it('sem o bloco de estoque', () => {
		expectParseError(mutate(parcial, 'id="product-variants"', 'id="outro-bloco"'), 'estoque');
	});

	it('com o JSON de opções quebrado', () => {
		expectParseError(mutate(parcial, 'data: { options: [{"name":"Cor"', 'data: { options: [{name:"Cor"'), 'opções');
	});

	it('sem grupo de tamanhos', () => {
		let html = mutate(parcial, '"type":"size","sort":2', '"type":"material","sort":2');
		html = mutate(html, '{"name":"Tamanho","id":40232', '{"name":"Material","id":40232');
		expectParseError(html, 'tamanhos');
	});

	it('acha o grupo de tamanhos pelo nome se o type mudar', () => {
		const html = mutate(parcial, '"type":"size","sort":2', '"type":"material","sort":2');
		expect(parseUoou(html).sizes).toHaveLength(10);
	});

	it('tamanho aponta para variante sem estoque declarado', () => {
		expectParseError(mutate(parcial, 'data-variant-id="3610905" data-variant-stock="2"', 'data-variant-id="9999999" data-variant-stock="2"'), 'estoque');
	});

	it('produto com estoque, mas sem slots de preço', () => {
		expectParseError(mutate(parcial, /<div slot="/g, '<div data-slot="'), 'slots de preço');
	});

	it('Pix sem valor', () => {
		expectParseError(mutate(parcial, /<span class="payment-method-value">R\$ 282,54<\/span>/g, ''), 'pix');
	});

	it('página de categoria não é parseável', () => {
		expectParseError(categoria, 'productInfo');
	});
});
