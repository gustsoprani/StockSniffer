import { describe, expect, it } from 'vitest';
import { comparableUrl, isSamePage } from '../../src/lib/url';

const PRODUTO = 'https://www.loja-uoou.com.br/calca-teste-escura';

describe('comparableUrl', () => {
	it('fica só com domínio sem "www." e caminho sem barra no fim', () => {
		expect(comparableUrl('https://WWW.Loja-Uoou.com.br/calca/?cor=preta#fotos')).toBe('loja-uoou.com.br/calca');
	});

	it('home vira só o domínio', () => {
		expect(comparableUrl('https://www.loja-uoou.com.br/')).toBe('loja-uoou.com.br');
	});
});

describe('isSamePage', () => {
	it.each([
		['sem www', 'https://loja-uoou.com.br/calca-teste-escura'],
		['com barra no fim', `${PRODUTO}/`],
		['com query', `${PRODUTO}?utm_source=x`],
		['com fragmento', `${PRODUTO}#tamanhos`],
		['em http', 'http://www.loja-uoou.com.br/calca-teste-escura'],
	])('mesma página: %s', (_caso, url) => {
		expect(isSamePage(url, PRODUTO)).toBe(true);
	});

	it.each([
		['home', 'https://www.loja-uoou.com.br/'],
		['outro caminho', 'https://www.loja-uoou.com.br/senha'],
		['outro domínio', 'https://loja-fechada.example/calca-teste-escura'],
	])('outra página: %s', (_caso, url) => {
		expect(isSamePage(url, PRODUTO)).toBe(false);
	});
});
