import { describe, expect, it } from 'vitest';
import { detectAdapter, findAdapterForUrl, getAdapter } from '../../src/stores/registry';
import categoria from '../fixtures/uoou-categoria.html?raw';
import outraLoja from '../fixtures/uoou-produto-outra-loja.html?raw';

describe('registro de módulos', () => {
	it('acha o módulo pelo id', () => {
		expect(getAdapter('uoou')?.id).toBe('uoou');
		expect(getAdapter('shopify')).toBeUndefined();
	});

	it.each([
		'https://www.loja-uoou.com.br/calca-teste-escura',
		'https://loja-uoou.com.br/calca-teste-escura?cor=preto',
		'https://loja.loja-uoou.com.br/x',
	])('acha a Uoou para %s', (url) => {
		expect(findAdapterForUrl(url)?.id).toBe('uoou');
	});

	it.each(['https://www.mercadolivre.com.br/p/x', 'https://loja-uoou.com.br.golpe.com/x', 'https://notloja-uoou.com.br/x'])(
		'loja não suportada: %s',
		(url) => {
			expect(findAdapterForUrl(url)).toBeUndefined();
		},
	);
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
