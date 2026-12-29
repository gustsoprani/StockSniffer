import { describe, expect, it } from 'vitest';
import { type Classification, classify } from '../../src/check/classify';
import { FetchError } from '../../src/fetcher';
import type { FetchedPage, StoreAdapter } from '../../src/stores/types';
import { uoou } from '../../src/stores/uoou';
import category from '../fixtures/uoou-categoria.html?raw';
import partial from '../fixtures/uoou-produto-parcial.html?raw';

const PRODUCT_URL = 'https://www.loja-uoou.com.br/calca-teste-escura';
const PASSWORD_URL = 'https://www.loja-uoou.com.br/senha';

function page(overrides: Partial<FetchedPage> = {}): FetchedPage {
	return { requestedUrl: PRODUCT_URL, finalUrl: PRODUCT_URL, status: 200, headers: new Headers(), html: partial, ...overrides };
}

function run(p: FetchedPage, adapter: StoreAdapter = uoou): Classification {
	return classify({ page: p }, PRODUCT_URL, adapter);
}

function errorOf(c: Classification) {
	if (c.outcome === 'ok') throw new Error('esperava um resultado diferente de ok');
	return c.error;
}

describe('classify: ok', () => {
	it('página de produto com parse completo', () => {
		const c = run(page());
		expect(c.outcome).toBe('ok');
		if (c.outcome === 'ok') expect(c.snapshot.priceCents).toBe(20000);
	});

	it('redirecionar para a mesma página (sem www, barra, query) continua ok', () => {
		expect(run(page({ finalUrl: 'https://loja-uoou.com.br/calca-teste-escura/?v=1' })).outcome).toBe('ok');
	});
});

describe('classify: module_broken', () => {
	it('marcadores de produto presentes, mas falta dado: diz qual', () => {
		const c = run(page({ html: partial.replace('id="product-variants"', 'id="outro-bloco"') }));
		expect(c.outcome).toBe('module_broken');
		expect(errorOf(c).message).toMatch(/^estoque:/);
	});

	it('erro inesperado no parse também é module_broken', () => {
		const adapter: StoreAdapter = {
			...uoou,
			parse: () => {
				throw new TypeError('x is undefined');
			},
		};
		const c = run(page(), adapter);
		expect(c.outcome).toBe('module_broken');
		expect(errorOf(c).message).toBe('erro inesperado no parse: x is undefined');
	});
});

describe('classify: unknown_page', () => {
	it('sem marcadores e sem redirecionamento; grava status, URL final e título', () => {
		const c = run(page({ html: category }));
		expect(c.outcome).toBe('unknown_page');
		expect(errorOf(c)).toEqual({
			message: 'página sem marcadores de produto',
			status: 200,
			finalUrl: PRODUCT_URL,
			title: 'CALÇAS Loja Uoou',
		});
	});

	it('status fora de 2xx nunca é página de produto, mesmo com os marcadores', () => {
		const c = run(page({ status: 400 }));
		expect(c.outcome).toBe('unknown_page');
		expect(errorOf(c).message).toBe('HTTP 400');
	});
});

describe('classify: store_closed', () => {
	it('suspeita: redirecionou para outra página sem marcadores de produto', () => {
		const c = run(page({ finalUrl: PASSWORD_URL, html: '<title>Acesso restrito</title>' }));
		expect(c.outcome).toBe('store_closed');
		expect(errorOf(c)).toMatchObject({ finalUrl: PASSWORD_URL, title: 'Acesso restrito' });
	});

	it('redirecionou e a página de destino responde 401: loja fechada, não robô bloqueado', () => {
		expect(run(page({ finalUrl: PASSWORD_URL, status: 401, html: '' })).outcome).toBe('store_closed');
	});

	it('detectClosed do módulo vale antes do status', () => {
		const adapter: StoreAdapter = { ...uoou, detectClosed: (p) => p.html.includes('drop fechado') };
		const c = run(page({ status: 503, html: '<p>drop fechado</p>' }), adapter);
		expect(c).toMatchObject({ outcome: 'store_closed', storeClosedConfirmed: true });
		expect(run(page(), adapter).outcome).toBe('ok');
	});

	it('a suspeita pela heurística não vem confirmada', () => {
		const c = run(page({ finalUrl: PASSWORD_URL, html: '<title>Senha</title>' }));
		expect(c.outcome).toBe('store_closed');
		expect(c).not.toHaveProperty('storeClosedConfirmed');
	});
});

describe('classify: product_removed', () => {
	it.each([404, 410])('HTTP %i', (status) => {
		expect(run(page({ status, html: '<title>Não encontrado</title>' })).outcome).toBe('product_removed');
	});

	it('404 depois de redirecionar continua sendo produto removido', () => {
		expect(run(page({ status: 404, finalUrl: 'https://www.loja-uoou.com.br/404' })).outcome).toBe('product_removed');
	});
});

describe('classify: blocked', () => {
	it.each([401, 403, 429])('HTTP %i sem redirecionamento', (status) => {
		expect(run(page({ status, html: '' })).outcome).toBe('blocked');
	});

	it('desafio da Cloudflare pelo header cf-mitigated, mesmo com 503', () => {
		const c = run(page({ status: 503, html: '', headers: new Headers({ 'cf-mitigated': 'challenge' }) }));
		expect(c.outcome).toBe('blocked');
	});

	it.each([
		['desafio', 202, 'challenge'],
		['captcha', 405, 'captcha'],
	])('%s do AWS WAF pelo header x-amzn-waf-action, com HTTP %i', (_name, status, action) => {
		const c = run(page({ status, html: '', headers: new Headers({ 'x-amzn-waf-action': action }) }));
		expect(c).toMatchObject({ outcome: 'blocked', error: { message: 'página anti-robô', status } });
	});

	it('guarda o Retry-After do bloqueio, quando vem', () => {
		const withHeader = run(page({ status: 429, html: '', headers: new Headers({ 'retry-after': '600' }) }));
		expect(withHeader).toMatchObject({ outcome: 'blocked', retryAfter: '600' });
		expect(run(page({ status: 429, html: '' }))).not.toHaveProperty('retryAfter');
	});

	it('desafio da Cloudflare pelo HTML', () => {
		expect(run(page({ html: '<title>Just a moment...</title>' })).outcome).toBe('blocked');
		expect(run(page({ html: '<script>window._cf_chl_opt = {}</script>' })).outcome).toBe('blocked');
	});
});

describe('classify: network_error', () => {
	it('erro da busca (timeout, conexão)', () => {
		const c = classify({ error: new FetchError('timeout', 'sem resposta em 15000 ms') }, PRODUCT_URL, uoou);
		expect(c).toEqual({ outcome: 'network_error', error: { message: 'sem resposta em 15000 ms' } });
	});

	it.each([500, 502, 503])('HTTP %i', (status) => {
		const c = run(page({ status, html: '<title>Erro</title>' }));
		expect(c.outcome).toBe('network_error');
		expect(errorOf(c)).toMatchObject({ message: `HTTP ${status}`, status });
	});
});
