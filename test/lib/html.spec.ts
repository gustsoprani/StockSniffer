import { describe, expect, it } from 'vitest';
import { findJsonLdProduct, jsonLdBlocks, readBalancedDiv, readBalancedJson } from '../../src/lib/html';

describe('readBalancedJson', () => {
	it('para no fechamento certo, ignorando chaves dentro de strings', () => {
		const src = 'var x = {"a":"}{","b":[1,{"c":"\\"]"}]}; resto';
		const start = src.indexOf('{');
		expect(JSON.parse(readBalancedJson(src, start))).toEqual({ a: '}{', b: [1, { c: '"]' }] });
	});

	it('lê arrays', () => {
		expect(readBalancedJson('x: [1,[2,3]], y', 3)).toBe('[1,[2,3]]');
	});

	it('falha sem fechamento ou sem { [ na posição', () => {
		expect(() => readBalancedJson('{"a":1', 0)).toThrow(/sem fechamento/);
		expect(() => readBalancedJson('abc', 0)).toThrow(/esperava/);
	});
});

describe('readBalancedDiv', () => {
	it('inclui divs aninhadas e para no fechamento do div de fora', () => {
		const src = '<div id="a"><div><div></div></div><span>x</span></div><div id="b"></div>';
		expect(readBalancedDiv(src, 0)).toBe('<div id="a"><div><div></div></div><span>x</span></div>');
	});
});

describe('JSON-LD', () => {
	it('ignora blocos quebrados', () => {
		const html =
			'<script type="application/ld+json">{quebrado</script><script type="application/ld+json">{"@type":"WebSite"}</script>';
		expect(jsonLdBlocks(html)).toEqual([{ '@type': 'WebSite' }]);
	});

	it('acha Product solto, em array ou dentro de @graph', () => {
		const solto = '<script type="application/ld+json">{"@type":"Product","name":"A"}</script>';
		const array = '<script type="application/ld+json">[{"@type":"WebSite"},{"@type":"Product","name":"B"}]</script>';
		const graph = '<script type="application/ld+json">{"@graph":[{"@type":["Product","Thing"],"name":"C"}]}</script>';
		expect(findJsonLdProduct(solto)?.name).toBe('A');
		expect(findJsonLdProduct(array)?.name).toBe('B');
		expect(findJsonLdProduct(graph)?.name).toBe('C');
		expect(findJsonLdProduct('<script type="application/ld+json">{"@type":"WebSite"}</script>')).toBeNull();
	});
});
