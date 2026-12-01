import { describe, expect, it } from 'vitest';
import { findAdapterForUrl, getAdapter } from '../../src/stores/registry';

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
