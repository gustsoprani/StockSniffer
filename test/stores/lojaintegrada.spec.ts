import { describe, expect, it } from 'vitest';
import { toSourceState } from '../../src/check/source-state';
import { lojaintegrada, parseLojaIntegrada } from '../../src/stores/lojaintegrada';
import { detectAdapter } from '../../src/stores/registry';
import { ParseError } from '../../src/stores/types';
import soldOutPage from '../fixtures/lojaintegrada-esgotado.html?raw';
import productBody from '../fixtures/lojaintegrada-produto.html?raw';
import promo from '../fixtures/lojaintegrada-promo.html?raw';
import oneSize from '../fixtures/lojaintegrada-tamanho-unico.html?raw';
import nuvemshop from '../fixtures/nuvemshop-produto.html?raw';
import uoouOtherStore from '../fixtures/uoou-produto-outra-loja.html?raw';

/** Troca um trecho da fixture; falha se o trecho não existir, para o teste não passar sem querer. */
function mutate(html: string, from: string | RegExp, to: string): string {
	const out = html.replace(from, to);
	if (out === html) throw new Error(`trecho não encontrado na fixture: ${from}`);
	return out;
}

function expectParseError(html: string, field: string) {
	try {
		parseLojaIntegrada(html);
	} catch (e) {
		expect(e).toBeInstanceOf(ParseError);
		expect((e as ParseError).field).toBe(field);
		return;
	}
	throw new Error('esperava ParseError');
}

const availability = (html: string) => parseLojaIntegrada(html).sizes.map((z) => [z.label, z.available]);

describe('parseLojaIntegrada', () => {
	it('lê título, preços, foto e a disponibilidade de cada tamanho', () => {
		const s = parseLojaIntegrada(productBody);
		expect(s.title).toBe('Produto de teste');
		expect(s.priceCents).toBe(20000);
		expect(s.pixPriceCents).toBe(19000);
		expect(s.listPriceCents).toBeUndefined();
		expect(s.imageUrl).toMatch(/^https:\/\/cdn\.awsli\.com\.br\//);
		expect(availability(productBody)).toEqual([
			['37', false],
			['38', true],
			['39', false],
			['40', true],
			['41', false],
			['42', true],
			['43', true],
			['44', true],
		]);
		// Sem quantidade na página, e preço igual em todos os tamanhos: fica só no produto.
		expect(s.sizes.every((z) => z.stock === undefined && z.priceCents === undefined)).toBe(true);
	});

	it('o tema repete os blocos para o celular, e cada tamanho aparece uma vez', () => {
		expect(productBody.match(/data-variacao-id="9000003">/g)).toHaveLength(2);
		expect(parseLojaIntegrada(productBody).sizes).toHaveLength(8);
	});

	it('o id do tamanho é o do bloco dele, e não o da opção, que a loja repete em todas as peças', () => {
		const ids = Object.fromEntries(parseLojaIntegrada(productBody).sizes.map((z) => [z.label, z.variantId]));
		expect(ids).toEqual({ '37': '1', '38': '2', '39': '4', '40': '3', '41': '6', '42': '7', '43': '8', '44': '5' });
	});

	it('em promoção, lê o preço "De" e o Pix', () => {
		const s = parseLojaIntegrada(promo);
		expect(s).toMatchObject({ priceCents: 20000, listPriceCents: 28571, pixPriceCents: 19000 });
		expect(availability(promo).filter(([, available]) => available)).toEqual([
			['37', true],
			['38', true],
			['43', true],
			['44', true],
		]);
	});

	it('com tudo esgotado, o preço vem do produto_preco e todos os tamanhos ficam indisponíveis', () => {
		const s = parseLojaIntegrada(soldOutPage);
		expect(s.priceCents).toBe(20000);
		expect(s.listPriceCents).toBeUndefined();
		expect(s.pixPriceCents).toBeUndefined();
		expect(s.sizes.map((z) => z.label)).toEqual(['37', '38', '39', '40', '41', '42', '43', '44']);
		expect(s.sizes.every((z) => !z.available)).toBe(true);
	});

	it('preço de outro produto depois do bloco não vaza para o esgotado', () => {
		const html = mutate(
			soldOutPage,
			'<script type="text/javascript">',
			'<div class="listagem-item"><strong data-sell-price="99.00">R$ 99,00</strong></div>\n<script type="text/javascript">',
		);
		expect(parseLojaIntegrada(html).priceCents).toBe(20000);
	});

	it('com preço diferente por tamanho, cada tamanho à venda leva o seu', () => {
		const html = mutate(productBody, /(data-variacao-id="9000003">[\s\S]*?)data-sell-price="200.00"/, '$1data-sell-price="180.00"');
		const s = parseLojaIntegrada(html);
		expect(s.sizes.find((z) => z.label === '38')).toMatchObject({ available: true, priceCents: 18000 });
		expect(s.sizes.find((z) => z.label === '40')).toMatchObject({ available: true, priceCents: 20000 });
		expect(s.sizes.find((z) => z.label === '37')?.priceCents).toBeUndefined();
		expect(toSourceState(s, '38').priceCents).toBe(18000);
	});

	it('produto com mais de uma grade dá ParseError', () => {
		expectParseError(mutate(productBody, /var grades = \[(\d+)\]/, 'var grades = [$1, 99]'), 'grade');
	});

	it('peça sem grade vira tamanho único, com a disponibilidade do bloco do produto', () => {
		const s = parseLojaIntegrada(oneSize);
		expect(s).toMatchObject({ priceCents: 20000, pixPriceCents: 19000, sizes: [{ label: 'Único', available: true }] });
		const soldOut = oneSize.replaceAll('acoes-produto disponivel', 'acoes-produto indisponivel');
		expect(parseLojaIntegrada(soldOut).sizes).toEqual([{ label: 'Único', available: false, variantId: '1' }]);
		expectParseError(oneSize.replaceAll('data-variacao-id="">', 'data-variacao-id="1">'), 'tamanhos');
	});

	it('sem a variável da grade, sem rótulos ou tamanho sem bloco dá ParseError', () => {
		expectParseError(mutate(productBody, /var grades = \[\d+\]/, 'var outra = 1'), 'tamanhos');
		expectParseError(productBody.replaceAll('data-variacao-nome=', 'data-x='), 'tamanhos');
		expectParseError(productBody.replaceAll('data-variacao-id="9000003">', 'data-variacao-id="1">'), 'tamanhos');
	});

	it('sem og:title ou sem preço nenhum dá ParseError', () => {
		expectParseError(mutate(productBody, 'property="og:title"', 'property="x"'), 'título');
		expectParseError(mutate(soldOutPage, /var produto_preco = [\d.]+;/, ''), 'preço');
	});
});

describe('lojaintegrada (módulo)', () => {
	it('reconhece a página de produto pela meta generator, pelo PRODUTO_ID e pelos blocos', () => {
		expect(lojaintegrada.isProductPage(productBody)).toBe(true);
		expect(lojaintegrada.isProductPage(soldOutPage)).toBe(true);
		expect(lojaintegrada.isProductPage(mutate(productBody, 'content="Loja Integrada"', 'content="Outra"'))).toBe(false);
		expect(lojaintegrada.isProductPage(mutate(productBody, "var PRODUTO_ID = '1';", ''))).toBe(false);
	});

	it('o /add reconhece a plataforma pela página, sem confundir com as outras', () => {
		expect(detectAdapter(productBody)?.id).toBe('lojaintegrada');
		expect(detectAdapter(nuvemshop)?.id).toBe('nuvemshop');
		expect(detectAdapter(uoouOtherStore)?.id).toBe('uoou');
	});

	it('usa os intervalos padrão', () => {
		expect(lojaintegrada.soldOutIntervalMs).toBeUndefined();
		expect(lojaintegrada.checkIntervalMs).toBeUndefined();
	});
});
