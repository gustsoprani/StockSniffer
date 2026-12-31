import { describe, expect, it } from 'vitest';
import { fictionalize, realLookingValues, sealFixture } from '../../scripts/fixture-rules.mjs';

/** Todas as fixtures commitadas. A pasta raw/, com as páginas completas, fica de fora. */
const FIXTURES: Record<string, string> = import.meta.glob('../fixtures/*.{html,json}', { query: '?raw', import: 'default', eager: true });

describe('fixtures commitadas', () => {
	it('acha as fixtures', () => {
		expect(Object.keys(FIXTURES).length).toBeGreaterThan(15);
	});

	// Se um destes falhar, a fixture tem valor real: gere de novo com o script de redução do módulo.
	it.each(Object.keys(FIXTURES))('%s só tem valores fictícios', (path) => {
		expect(realLookingValues(FIXTURES[path])).toEqual([]);
		expect(fictionalize(FIXTURES[path])).toBe(FIXTURES[path]);
	});
});

describe('fictionalize', () => {
	it('numera os ids na ordem em que aparecem, e o mesmo id recebe o mesmo número', () => {
		const html = [
			'<div slot="7654321"></div><div slot="7654322"></div>',
			'<div id="variant-id-7654322" data-variant-id="7654322"></div>',
			'{"options":[{"id":54321,"variants":[7654321,7654322]}]}',
		].join('\n');
		expect(fictionalize(html)).toBe(
			[
				'<div slot="9000001"></div><div slot="9000002"></div>',
				'<div id="variant-id-9000002" data-variant-id="9000002"></div>',
				'{"options":[{"id":9000003,"variants":[9000001,9000002]}]}',
			].join('\n'),
		);
	});

	it('o preço principal vira R$ 200,00 e os outros mantêm a proporção, em todos os formatos', () => {
		const html = [
			'{"price":15000,"compare_at_price":30000,"compare_at_price_min":0}',
			'<b data-sell-price="150.00">R$ 150,00</b> <s>R$ 3.000,00</s> <i>R$142,50</i>',
			'{&quot;price_number&quot;:150,&quot;price_number_raw&quot;:15000}',
		].join('\n');
		expect(fictionalize(html)).toBe(
			[
				'{"price":20000,"compare_at_price":40000,"compare_at_price_min":0}',
				'<b data-sell-price="200.00">R$ 200,00</b> <s>R$ 4.000,00</s> <i>R$190,00</i>',
				'{&quot;price_number&quot;:200,&quot;price_number_raw&quot;:20000}',
			].join('\n'),
		);
	});

	it('com vitrine antes, o preço principal é o da peça', () => {
		const html =
			'<div data-variants="[{&quot;price_number_raw&quot;:5000}]"></div>' +
			'<div class="js-product-detail" data-variants="[{&quot;price_number_raw&quot;:10000}]"></div>';
		expect(fictionalize(html)).toBe(
			'<div data-variants="[{&quot;price_number_raw&quot;:10000}]"></div>' +
				'<div class="js-product-detail" data-variants="[{&quot;price_number_raw&quot;:20000}]"></div>',
		);
	});

	it('cor vira preto, e as neutras ficam como estão', () => {
		expect(fictionalize('{"color_hexa":"#1a2b3c"}<i style="color:#abc;background:#fff;border-color:#c8c8c8">')).toBe(
			'{"color_hexa":"#000000"}<i style="color:#000000;background:#fff;border-color:#c8c8c8">',
		);
	});

	it('troca nomes, SKU, foto, data e domínio da página da Uoou', () => {
		const out = fictionalize(
			[
				'<!-- Fixture reduzida gerada por scripts/reduce-uoou-fixture.mjs a partir de uoou-peca-inventada.html -->',
				'<title>Peça Inventada | Marca Inventada</title>',
				'<meta property="og:image" content="https://adaptive-images.uooucdn.com.br/tr:w-1/a54321-marcainventada0/pv/ab/cd/ef/0123456789abcdef0123456789.jpg" />',
				'{"@type": "Product", "name": "Peça Inventada", "url": "https://www.marca-inventada.com.br/peca-inventada", "sku": "INV-77"}',
				'window.productInfo = {"name":"Pe\\u00e7a Inventada","variants":[{"id":7654321,"sku":"INV-77","price":15000,"productName":"Pe\\u00e7a Inventada"}]};',
				'{"generatedAt":"2025-03-04 05:06:07","settings":"Marca Inventada"}',
			].join('\n'),
		);
		expect(out).not.toMatch(/inventada|INV-77|54321|0123456789abcdef|2025|15000/i);
		expect(out).toContain('"sku": "SKU-1"');
		expect(out).toContain('"sku":"SKU-1"');
		expect(out).toContain('https://loja.example/produto-teste');
		expect(realLookingValues(out)).toEqual([]);
	});
});

describe('realLookingValues', () => {
	it.each([
		['id num atributo que as regras não conhecem', '<div data-codigo="7654321">', ['7654321']],
		['hash de foto', '<img src="/fotos/0123456789abcdef0123.jpg">', ['0123456789abcdef0123']],
		['data', '{"criado":"2025-03-04"}', ['2025-03-04']],
		['domínio', '<a href="https://www.marca-inventada.com.br/x">', ['www.marca-inventada.com.br']],
		['cor', '{"color_hexa":"#1A2B3C"} <i style="color:#abc">', ['#1A2B3C', '#abc']],
		['cor só com números', '<i style="color:#123456">', ['#123456']],
		['número comprido depois de um #', '<a href="#7654321">', ['7654321']],
	])('acha %s', (_, text, found) => {
		expect(realLookingValues(text)).toEqual(found);
	});

	it('aceita ids da faixa fictícia, preço em centavos, cor neutra e domínio de plataforma', () => {
		const text =
			'<div slot="9000001" style="color:#000000;background:#fff;border-color:#C8c8C8">{"price":123456}<img src="https://cdn.shopify.com/s/files/1/0000/0000/0000/x.jpg">';
		expect(realLookingValues(text)).toEqual([]);
	});

	it('entidade do HTML com número não é cor', () => {
		expect(realLookingValues('&#039;&#123;&#128512;')).toEqual([]);
		expect(fictionalize('&#039;&#123;&#128512;')).toBe('&#039;&#123;&#128512;');
	});

	it('o script não grava a fixture se sobrar valor real', () => {
		expect(() => sealFixture('<div data-codigo="7654321">')).toThrow('7654321');
	});
});
