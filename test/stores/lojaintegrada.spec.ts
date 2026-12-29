import { describe, expect, it } from 'vitest';
import { toSourceState } from '../../src/check/source-state';
import { lojaintegrada, parseLojaIntegrada } from '../../src/stores/lojaintegrada';
import { detectAdapter } from '../../src/stores/registry';
import { ParseError } from '../../src/stores/types';
import esgotado from '../fixtures/lojaintegrada-esgotado.html?raw';
import produto from '../fixtures/lojaintegrada-produto.html?raw';
import promo from '../fixtures/lojaintegrada-promo.html?raw';
import unico from '../fixtures/lojaintegrada-tamanho-unico.html?raw';
import nuvemshop from '../fixtures/nuvemshop-produto.html?raw';
import uoouOutraLoja from '../fixtures/uoou-produto-outra-loja.html?raw';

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
		const s = parseLojaIntegrada(produto);
		expect(s.title).toBe('Produto de teste');
		expect(s.priceCents).toBe(20000);
		expect(s.pixPriceCents).toBe(19000);
		expect(s.listPriceCents).toBeUndefined();
		expect(s.imageUrl).toMatch(/^https:\/\/cdn\.awsli\.com\.br\//);
		expect(availability(produto)).toEqual([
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
		expect(produto.match(/data-variacao-id="9000003">/g)).toHaveLength(2);
		expect(parseLojaIntegrada(produto).sizes).toHaveLength(8);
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
		const s = parseLojaIntegrada(esgotado);
		expect(s.priceCents).toBe(20000);
		expect(s.listPriceCents).toBeUndefined();
		expect(s.pixPriceCents).toBeUndefined();
		expect(s.sizes.map((z) => z.label)).toEqual(['37', '38', '39', '40', '41', '42', '43', '44']);
		expect(s.sizes.every((z) => !z.available)).toBe(true);
	});

	it('preço de outro produto depois do bloco não vaza para o esgotado', () => {
		const html = mutate(
			esgotado,
			'<script type="text/javascript">',
			'<div class="listagem-item"><strong data-sell-price="99.00">R$ 99,00</strong></div>\n<script type="text/javascript">',
		);
		expect(parseLojaIntegrada(html).priceCents).toBe(20000);
	});

	it('com preço diferente por tamanho, cada tamanho à venda leva o seu', () => {
		const html = mutate(produto, /(data-variacao-id="9000003">[\s\S]*?)data-sell-price="200.00"/, '$1data-sell-price="180.00"');
		const s = parseLojaIntegrada(html);
		expect(s.sizes.find((z) => z.label === '38')).toMatchObject({ available: true, priceCents: 18000 });
		expect(s.sizes.find((z) => z.label === '40')).toMatchObject({ available: true, priceCents: 20000 });
		expect(s.sizes.find((z) => z.label === '37')?.priceCents).toBeUndefined();
		expect(toSourceState(s, '38').priceCents).toBe(18000);
	});

	it('produto com mais de uma grade dá ParseError', () => {
		expectParseError(mutate(produto, /var grades = \[(\d+)\]/, 'var grades = [$1, 99]'), 'grade');
	});

	it('peça sem grade vira tamanho único, com a disponibilidade do bloco do produto', () => {
		const s = parseLojaIntegrada(unico);
		expect(s).toMatchObject({ priceCents: 20000, pixPriceCents: 19000, sizes: [{ label: 'Único', available: true }] });
		const soldOut = unico.replaceAll('acoes-produto disponivel', 'acoes-produto indisponivel');
		expect(parseLojaIntegrada(soldOut).sizes).toEqual([{ label: 'Único', available: false }]);
		expectParseError(unico.replaceAll('data-variacao-id="">', 'data-variacao-id="1">'), 'tamanhos');
	});

	it('sem a variável da grade, sem rótulos ou tamanho sem bloco dá ParseError', () => {
		expectParseError(mutate(produto, /var grades = \[\d+\]/, 'var outra = 1'), 'tamanhos');
		expectParseError(produto.replaceAll('data-variacao-nome=', 'data-x='), 'tamanhos');
		expectParseError(produto.replaceAll('data-variacao-id="9000003">', 'data-variacao-id="1">'), 'tamanhos');
	});

	it('sem og:title ou sem preço nenhum dá ParseError', () => {
		expectParseError(mutate(produto, 'property="og:title"', 'property="x"'), 'título');
		expectParseError(mutate(esgotado, /var produto_preco = [\d.]+;/, ''), 'preço');
	});
});

describe('lojaintegrada (módulo)', () => {
	it('reconhece a página de produto pela meta generator, pelo PRODUTO_ID e pelos blocos', () => {
		expect(lojaintegrada.isProductPage(produto)).toBe(true);
		expect(lojaintegrada.isProductPage(esgotado)).toBe(true);
		expect(lojaintegrada.isProductPage(mutate(produto, 'content="Loja Integrada"', 'content="Outra"'))).toBe(false);
		expect(lojaintegrada.isProductPage(mutate(produto, "var PRODUTO_ID = '1';", ''))).toBe(false);
	});

	it('o /add reconhece a plataforma pela página, sem confundir com as outras', () => {
		expect(detectAdapter(produto)?.id).toBe('lojaintegrada');
		expect(detectAdapter(nuvemshop)?.id).toBe('nuvemshop');
		expect(detectAdapter(uoouOutraLoja)?.id).toBe('uoou');
	});

	it('usa os intervalos padrão', () => {
		expect(lojaintegrada.soldOutIntervalMs).toBeUndefined();
		expect(lojaintegrada.checkIntervalMs).toBeUndefined();
	});
});
