import { describe, expect, it } from 'vitest';
import { detectAdapter, findAdapterForUrl, getAdapter } from '../../src/stores/registry';
import categoria from '../fixtures/uoou-categoria.html?raw';
import outraLoja from '../fixtures/uoou-produto-outra-loja.html?raw';

describe('registro de módulos', () => {
	it('acha o módulo pelo id', () => {
		expect(getAdapter('uoou')?.id).toBe('uoou');
		expect(getAdapter('vtex')).toBeUndefined();
	});

	// Nenhum módulo tem domínio fixo: a loja nova é reconhecida pela página (`detectAdapter`).
	it.each(['https://www.loja-uoou.com.br/calca-teste-escura', 'https://www.mercadolivre.com.br/p/x'])(
		'nenhum módulo pelo domínio: %s',
		(url) => {
			expect(findAdapterForUrl(url)).toBeUndefined();
		},
	);
});

describe('productKey', () => {
	const key = (id: string, url: string) => getAdapter(id)?.productKey(url);

	it.each([
		['shopify', 'https://loja.com/products/camisa', 'https://www.loja.com/collections/novidades/products/Camisa/?variant=123'],
		['shopify', 'https://loja.com/products/camisa', 'https://loja.com/en/products/camisa.js'],
		['nuvemshop', 'https://loja.com/produtos/camisa/', 'https://loja.com/produtos/camisa?variant=1'],
		['nuvemshop', 'https://loja.com/produtos/camisa/', 'https://loja.com/pt/produtos/camisa/'],
		['uoou', 'https://loja.com/calca-teste?cor=preto', 'https://loja.com/calca-teste/'],
		['lojaintegrada', 'https://loja.com/bota-teste', 'https://loja.com/Bota-Teste/?x=1'],
	])('%s: %s e %s são a mesma peça', (id, a, b) => {
		expect(key(id, a)).toBe(key(id, b));
	});

	it.each(['shopify', 'nuvemshop', 'uoou', 'lojaintegrada'])('%s: peças diferentes têm chaves diferentes', (id) => {
		const folder = id === 'shopify' ? 'products' : 'produtos';
		expect(key(id, `https://loja.com/${folder}/camisa`)).not.toBe(key(id, `https://loja.com/${folder}/camisa-2`));
		expect(key(id, 'https://loja.com/camisa')).not.toBe(key(id, 'https://loja.com/calca'));
	});
});

describe('detectAdapter', () => {
	it('reconhece a página de produto de outra loja Uoou', () => {
		expect(detectAdapter(outraLoja)?.id).toBe('uoou');
	});

	it.each([
		['página de categoria', categoria],
		['productInfo sem o CDN da Uoou', '<script>window.productInfo = {"name":"x"}</script>'],
		['página qualquer', '<html><body>R$ 99,90</body></html>'],
	])('%s não é reconhecida', (_name, html) => {
		expect(detectAdapter(html)).toBeUndefined();
	});
});
