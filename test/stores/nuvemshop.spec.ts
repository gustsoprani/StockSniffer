import { describe, expect, it } from 'vitest';
import { toSourceState } from '../../src/check/source-state';
import { nuvemshop, parseNuvemshop } from '../../src/stores/nuvemshop';
import { detectAdapter } from '../../src/stores/registry';
import { ParseError } from '../../src/stores/types';
import uoouOtherStore from '../fixtures/uoou-produto-outra-loja.html?raw';
import colors from '../fixtures/nuvemshop-cores.html?raw';
import otherOption from '../fixtures/nuvemshop-outra-opcao.html?raw';
import perSizePrices from '../fixtures/nuvemshop-precos-por-tamanho.html?raw';
import productBody from '../fixtures/nuvemshop-produto.html?raw';
import untracked from '../fixtures/nuvemshop-sem-controle.html?raw';
import oneSize from '../fixtures/nuvemshop-tamanho-unico.html?raw';
import showcaseFirst from '../fixtures/nuvemshop-vitrine-antes.html?raw';

/** Troca um trecho da fixture; falha se o trecho não existir, para o teste não passar sem querer. */
function mutate(html: string, from: string | RegExp, to: string): string {
	const out = html.replace(from, to);
	if (out === html) throw new Error(`trecho não encontrado na fixture: ${from}`);
	return out;
}

function expectParseError(html: string, field: string) {
	try {
		parseNuvemshop(html);
	} catch (e) {
		expect(e).toBeInstanceOf(ParseError);
		expect((e as ParseError).field).toBe(field);
		return;
	}
	throw new Error('esperava ParseError');
}

describe('parseNuvemshop: tamanho único', () => {
	it('peça sem opção nenhuma, com uma variante só', () => {
		const s = parseNuvemshop(oneSize);
		expect(s).toMatchObject({ priceCents: 20000, pixPriceCents: 19000 });
		expect(s.sizes).toEqual([{ label: 'Único', available: true, variantId: '9000001' }]);
	});

	it('com o estoque controlado, leva a quantidade', () => {
		expect(parseNuvemshop(mutate(oneSize, '&quot;stock&quot;:null', '&quot;stock&quot;:3')).sizes[0]).toMatchObject({ stock: 3 });
	});

	it('rótulo de opção que sobrou no tema não atrapalha', () => {
		const label = '<form class="js-product-form"><label for="variation_1">Tamanho</label>';
		expect(parseNuvemshop(mutate(oneSize, '<form class="js-product-form">', label)).sizes[0].label).toBe('Único');
	});

	it('mais de uma variante sem opção de tamanho continua recusada', () => {
		expectParseError(productBody.replaceAll('for="variation_', 'for="outra_'), 'tamanhos');
	});
});

describe('parseNuvemshop', () => {
	it('lê título, preços, foto e estoque de cada tamanho', () => {
		const s = parseNuvemshop(productBody);
		expect(s.title).toBe('Produto de teste');
		expect(s.priceCents).toBe(20000);
		expect(s.pixPriceCents).toBe(19001);
		expect(s.listPriceCents).toBeUndefined();
		expect(s.imageUrl).toMatch(/^https:\/\/acdn-us\.mitiendanube\.com\//);
		expect(s.sizes.map((z) => [z.label, z.available, z.stock])).toEqual([
			['P', true, 2],
			['M', true, 3],
			['G', true, 2],
			['GG', true, 1],
			['XG', false, 0],
		]);
		// Preço igual em todos os tamanhos: fica só no produto.
		expect(s.sizes.every((z) => z.priceCents === undefined)).toBe(true);
	});

	it('com preço diferente por tamanho, cada tamanho leva os seus e o produto fica com o mais barato', () => {
		const s = parseNuvemshop(perSizePrices);
		expect(s.priceCents).toBe(12453);
		expect(s.listPriceCents).toBe(28805);
		const gg = s.sizes.find((z) => z.label === 'GG');
		expect(gg).toMatchObject({ available: false, stock: 0, priceCents: 22516, listPriceCents: 28805, pixPriceCents: 21390 });
	});

	it('o estado do meu tamanho usa os preços dele', () => {
		const state = toSourceState(parseNuvemshop(perSizePrices), 'gg');
		expect(state).toMatchObject({ priceCents: 22516, listPriceCents: 28805, pixPriceCents: 21390, available: false, stock: 0 });
	});

	it('variante sem controle de estoque fica disponível sem quantidade', () => {
		const s = parseNuvemshop(untracked);
		expect(s.sizes.find((z) => z.label === 'M')).toMatchObject({ available: true });
		expect(s.sizes.find((z) => z.label === 'M')?.stock).toBeUndefined();
		expect(toSourceState(s, 'M').stock).toBeNull();
	});

	it.each([0, -3])('à venda com estoque %i: a quantidade é desconhecida, e não "última unidade"', (stock) => {
		// O M da fixture: 3 unidades, à venda.
		const s = parseNuvemshop(mutate(productBody, '&quot;stock&quot;:3', `&quot;stock&quot;:${stock}`));
		const m = s.sizes.find((z) => z.label === 'M');
		expect(m).toMatchObject({ available: true });
		expect(m?.stock).toBeUndefined();
		// Esgotado de verdade continua com zero.
		expect(s.sizes.find((z) => z.label === 'XG')).toMatchObject({ available: false, stock: 0 });
	});

	it('aceita a opção de cor com um valor só', () => {
		expect(parseNuvemshop(untracked).sizes.map((z) => z.label)).toEqual(['PP', 'P', 'M', 'G', 'GG', 'XG', 'G2']);
	});

	it('produto com várias cores ou outra opção com valores diferentes dá ParseError', () => {
		expectParseError(colors, 'cor');
		expectParseError(otherOption, 'desgaste');
	});

	it('aceita a opção de tamanho com o nome Medida', () => {
		const measure = mutate(productBody, '>Tamanho</label>', '>Medida</label>');
		expect(parseNuvemshop(measure)).toEqual(parseNuvemshop(productBody));
	});

	it('sem a opção de tamanho dá ParseError', () => {
		expectParseError(mutate(productBody, '>Tamanho<', '>Modelo<'), 'tamanhos');
	});

	it('sem data-variants ou com JSON quebrado dá ParseError', () => {
		expectParseError(mutate(productBody, 'data-variants="', 'data-x="'), 'variantes');
		expectParseError(mutate(productBody, /data-variants="\[/, 'data-variants="{'), 'variantes');
		expectParseError(mutate(productBody, /&quot;price_number_raw&quot;:\d+/, '&quot;price_number_raw&quot;:null'), 'variantes');
	});

	it('com vitrine de outro produto antes, lê só o bloco do produto da página', () => {
		// A vitrine vem primeiro, com outro data-variants ("Prata / Único", R$ 63,32) e rótulos Cor e Tamanho.
		const s = parseNuvemshop(showcaseFirst);
		expect(s.priceCents).toBe(20000);
		expect(s.sizes.map((z) => [z.label, z.available, z.stock])).toEqual([
			['P', true, 84],
			['M', true, 60],
			['G', true, 92],
			['GG', false, 0],
			['XG', false, 0],
			['2XG', false, 0],
		]);
	});

	it('sem og:title dá ParseError', () => {
		expectParseError(mutate(productBody, 'property="og:title"', 'property="x"'), 'título');
	});
});

describe('nuvemshop (módulo)', () => {
	it('reconhece a página de produto pelo og:type e pelo data-variants', () => {
		expect(nuvemshop.isProductPage(productBody)).toBe(true);
		expect(nuvemshop.isProductPage(mutate(productBody, 'nuvemshop:product', 'website'))).toBe(false);
		expect(nuvemshop.isProductPage(mutate(productBody, 'data-variants="', 'data-x="'))).toBe(false);
	});

	it('o /add reconhece a plataforma pela página, e uma página Uoou continua com a Uoou', () => {
		expect(detectAdapter(productBody)?.id).toBe('nuvemshop');
		expect(detectAdapter(perSizePrices)?.id).toBe('nuvemshop');
		expect(detectAdapter(uoouOtherStore)?.id).toBe('uoou');
	});

	it('procura a foto original no lugar da .webp, primeiro em .jpg', () => {
		expect(nuvemshop.photoAlternatives?.(parseNuvemshop(productBody).imageUrl!)).toEqual([
			'https://acdn-us.mitiendanube.com/stores/000/000/000/products/produto-teste-640-0.jpg',
			'https://acdn-us.mitiendanube.com/stores/000/000/000/products/produto-teste-640-0.png',
		]);
		expect(nuvemshop.photoAlternatives?.('https://cdn.example/foto.jpg')).toEqual([]);
	});
});
