import { describe, expect, it } from 'vitest';
import { normalizeDomain } from '../../src/lib/domain';

describe('normalizeDomain', () => {
	it.each([
		['loja.com.br', 'loja.com.br'],
		['WWW.Loja.com.br', 'loja.com.br'],
		['https://www.loja.com.br/produto/x?y=1', 'loja.com.br'],
		['https://sub.loja.com.br/', 'sub.loja.com.br'],
	])('%s vira %s', (entrada, esperado) => {
		expect(normalizeDomain(entrada)).toBe(esperado);
	});
});
