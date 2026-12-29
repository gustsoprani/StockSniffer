import { describe, expect, it } from 'vitest';
import { cleanProductUrl, comparableUrl, findUrlInText, isSamePage } from '../../src/lib/url';

const PRODUCT_URL = 'https://www.loja-uoou.com.br/calca-teste-escura';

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
		['com barra no fim', `${PRODUCT_URL}/`],
		['com query', `${PRODUCT_URL}?utm_source=x`],
		['com fragmento', `${PRODUCT_URL}#tamanhos`],
		['em http', 'http://www.loja-uoou.com.br/calca-teste-escura'],
	])('mesma página: %s', (_case, url) => {
		expect(isSamePage(url, PRODUCT_URL)).toBe(true);
	});

	it.each([
		['home', 'https://www.loja-uoou.com.br/'],
		['outro caminho', 'https://www.loja-uoou.com.br/senha'],
		['outro domínio', 'https://loja-fechada.example/calca-teste-escura'],
	])('outra página: %s', (_case, url) => {
		expect(isSamePage(url, PRODUCT_URL)).toBe(false);
	});
});

describe('cleanProductUrl', () => {
	it('tira o fragmento e os parâmetros de rastreio, e mantém os outros', () => {
		expect(
			cleanProductUrl('https://www.loja.com.br/produto/calca?utm_source=ig&cor=preto&fbclid=abc&UTM_Medium=x&gclid=1&srsltid=2#galeria'),
		).toBe('https://www.loja.com.br/produto/calca?cor=preto');
	});

	it('sem parâmetros sobrando, sai sem o "?"', () => {
		expect(cleanProductUrl(' https://loja.com.br/produto/calca?utm_campaign=bf ')).toBe('https://loja.com.br/produto/calca');
		expect(cleanProductUrl('https://loja.com.br/produto/calca')).toBe('https://loja.com.br/produto/calca');
	});

	it.each(['', 'calca', 'ftp://loja.com.br/produto', 'javascript:alert(1)', 'https://'])('%j não é link de produto', (raw) => {
		expect(cleanProductUrl(raw)).toBeNull();
	});
});

describe('findUrlInText', () => {
	it('acha o link no meio do texto', () => {
		expect(findUrlInText('Olha essa: https://www.loja.com.br/produto/calca?cor=preto muito boa')).toBe(
			'https://www.loja.com.br/produto/calca?cor=preto',
		);
		expect(findUrlInText('HTTP://loja.com.br/x')).toBe('HTTP://loja.com.br/x');
	});

	it('aceita o link sem "https://"', () => {
		expect(findUrlInText('www.loja.com.br/produto/calca')).toBe('https://www.loja.com.br/produto/calca');
		expect(findUrlInText('essa loja.com.br/produto/calca')).toBe('https://loja.com.br/produto/calca');
	});

	it.each(['', 'quero uma calça', 'loja.com.br', 'R$ 189,90', '189.90'])('%j não tem link', (text) => {
		expect(findUrlInText(text)).toBeNull();
	});
});
