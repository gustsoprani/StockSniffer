import { describe, expect, it } from 'vitest';
import { type HomeContext, type HomeVerdict, decideHome, homeUrl } from '../../src/check/home';
import { FetchError } from '../../src/fetcher';
import type { FetchedPage, StoreAdapter } from '../../src/stores/types';
import { uoou } from '../../src/stores/uoou';
import { homeHtml } from './home-html';

const DOMAIN = 'loja-exemplo.com.br';
const HOME = homeUrl(DOMAIN);

const SEM_REFERENCIA: HomeContext = { domain: DOMAIN, homeFinalUrl: null, homeTitle: null, homeLinkCount: null };
const COM_REFERENCIA: HomeContext = { domain: DOMAIN, homeFinalUrl: HOME, homeTitle: 'Loja Exemplo', homeLinkCount: 40 };

function page(overrides: Partial<FetchedPage> = {}): FetchedPage {
	return { requestedUrl: HOME, finalUrl: HOME, status: 200, headers: new Headers(), html: homeHtml(40), ...overrides };
}

function decide(p: FetchedPage, store: HomeContext = COM_REFERENCIA, adapter: StoreAdapter = uoou): HomeVerdict {
	return decideHome({ page: p }, store, adapter);
}

describe('decideHome: aberta', () => {
	it('devolve a referência nova: URL final, título e links internos', () => {
		expect(decide(page())).toEqual({ verdict: 'open', home: { finalUrl: HOME, title: 'Loja Exemplo', linkCount: 40 } });
	});

	it('redirecionar só para www ou https continua sendo a home', () => {
		expect(decide(page({ finalUrl: `https://www.${DOMAIN}` })).verdict).toBe('open');
	});

	it('a home que sempre redireciona para o mesmo lugar (guardado na referência) está aberta', () => {
		const store = { ...COM_REFERENCIA, homeFinalUrl: `https://${DOMAIN}/pt-br` };
		expect(decide(page({ finalUrl: `https://${DOMAIN}/pt-br/` }), store).verdict).toBe('open');
	});

	it('sem referência, basta o mínimo de 15 links internos', () => {
		expect(decide(page({ html: homeHtml(15) }), SEM_REFERENCIA).verdict).toBe('open');
	});

	it('com a referência e o mesmo título, 30% dos links ainda é loja aberta', () => {
		expect(decide(page({ html: homeHtml(12) })).verdict).toBe('open');
	});

	it('título novo com os links no nível da referência continua aberta', () => {
		expect(decide(page({ html: homeHtml(28, 'Black Friday | Loja Exemplo') })).verdict).toBe('open');
	});
});

describe('decideHome: fechada', () => {
	it('detectClosed do módulo vale antes de tudo', () => {
		const adapter: StoreAdapter = { ...uoou, detectClosed: (p) => p.html.includes('drop fechado') };
		const verdict = decide(page({ status: 503, html: '<p>drop fechado</p>' }), COM_REFERENCIA, adapter);
		expect(verdict).toEqual({ verdict: 'closed', reason: 'o módulo da loja detectou a loja fechada', finalUrl: HOME });
	});

	it('a home redirecionou para outra página, mesmo com conteúdo de loja', () => {
		const verdict = decide(page({ finalUrl: `https://${DOMAIN}/password` }));
		expect(verdict).toMatchObject({ verdict: 'closed', finalUrl: `https://${DOMAIN}/password` });
	});

	it('401 ou 403 depois de redirecionar é a página de senha', () => {
		expect(decide(page({ status: 401, finalUrl: `https://${DOMAIN}/senha`, html: '<title>Senha</title>' })).verdict).toBe('closed');
	});

	it('status fora de 2xx sem redirecionar, como 404', () => {
		expect(decide(page({ status: 404 }))).toMatchObject({ verdict: 'closed', reason: 'HTTP 404' });
	});

	it('sem referência, menos de 15 links internos', () => {
		expect(decide(page({ html: homeHtml(14) }), SEM_REFERENCIA)).toMatchObject({
			verdict: 'closed',
			reason: '14 links internos, abaixo do mínimo de 15',
		});
	});

	it('com a referência, links abaixo de 30% dela', () => {
		expect(decide(page({ html: homeHtml(11) }))).toMatchObject({ verdict: 'closed', reason: 'links internos caíram de 40 para 11' });
	});

	it('título novo e links abaixo de 70% da referência', () => {
		const verdict = decide(page({ html: homeHtml(27, 'Em breve') }));
		expect(verdict).toMatchObject({ verdict: 'closed', reason: 'o título mudou para "Em breve" e os links internos caíram de 40 para 27' });
	});
});

describe('decideHome: não deu para avaliar', () => {
	it('erro de busca', () => {
		const verdict = decideHome({ error: new FetchError('timeout', 'sem resposta em 15000 ms') }, COM_REFERENCIA, uoou);
		expect(verdict).toEqual({ verdict: 'unknown', reason: 'sem resposta em 15000 ms' });
	});

	it('HTTP 5xx', () => {
		expect(decide(page({ status: 503 }))).toEqual({ verdict: 'unknown', reason: 'HTTP 503' });
	});

	it('desafio anti-robô, mesmo com redirecionamento', () => {
		const desafio = page({ status: 403, finalUrl: `https://${DOMAIN}/cdn-cgi/challenge`, html: '<title>Just a moment...</title>' });
		expect(decide(desafio)).toEqual({ verdict: 'blocked', reason: 'página anti-robô' });
	});

	it('401, 403 ou 429 sem redirecionar é bloqueio de robô, não loja fechada', () => {
		for (const status of [401, 403, 429]) expect(decide(page({ status }))).toEqual({ verdict: 'blocked', reason: `HTTP ${status}` });
		const headers = new Headers({ 'Retry-After': '7200' });
		expect(decide(page({ status: 429, headers }))).toEqual({ verdict: 'blocked', reason: 'HTTP 429', retryAfter: '7200' });
	});
});
