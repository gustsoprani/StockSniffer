import type { LastError, Outcome } from '../db/types';
import type { FetchError } from '../fetcher';
import { pageTitle } from '../lib/html';
import { isSamePage } from '../lib/url';
import { type FetchedPage, ParseError, type ProductSnapshot, type StoreAdapter } from '../stores/types';

/** O que a busca devolveu: a página, ou o erro que impediu de chegar nela. */
export type FetchResult = { page: FetchedPage } | { error: FetchError };

/** Os resultados que saem só da página. A leitura suspeita depende da anterior, e o erro do robô não é da página. */
export type PageFailureOutcome = Exclude<Outcome, 'ok' | 'suspect' | 'robot_error'>;

export interface ClassifiedFailure {
	outcome: PageFailureOutcome;
	error: LastError;
	/** `store_closed` dado pelo `detectClosed` do módulo: dispensa a confirmação pela home. */
	storeClosedConfirmed?: boolean;
	/** Header `Retry-After` de um bloqueio, como veio. */
	retryAfter?: string;
}

export type Classification = { outcome: 'ok'; snapshot: ProductSnapshot } | ClassifiedFailure;

/** Sem redirecionamento, estes status são bloqueio de robô, não loja fechada. */
export const BLOCKED_STATUSES: ReadonlySet<number> = new Set([401, 403, 429]);

/**
 * Decide o resultado de uma checagem. As regras valem na ordem em que
 * aparecem, e a primeira que casar decide.
 */
export function classify(result: FetchResult, productUrl: string, adapter: StoreAdapter): Classification {
	if ('error' in result) return { outcome: 'network_error', error: { message: result.error.message } };

	const { page } = result;
	const fail = (outcome: PageFailureOutcome, message: string): ClassifiedFailure => ({
		outcome,
		error: { message, status: page.status, finalUrl: page.finalUrl, title: pageTitle(page.html) ?? undefined },
	});

	// Antes do status: página de manutenção ou de drop pode vir com 503 ou 403.
	if (adapter.detectClosed?.(page)) {
		return { ...fail('store_closed', 'o módulo da loja detectou a loja fechada'), storeClosedConfirmed: true };
	}
	const blocked = (message: string): ClassifiedFailure => {
		const retryAfter = page.headers.get('retry-after');
		return retryAfter ? { ...fail('blocked', message), retryAfter } : fail('blocked', message);
	};
	// Antes do status: o desafio da Cloudflare costuma vir com 403 ou 503, e o do AWS WAF, com 202 ou 405.
	if (isBotChallenge(page)) return blocked('página anti-robô');
	if (page.status >= 500) return fail('network_error', `HTTP ${page.status}`);
	if (page.status === 404 || page.status === 410) return fail('product_removed', `HTTP ${page.status}`);

	const redirected = !isSamePage(page.finalUrl, productUrl);
	// Com redirecionamento, 401 ou 403 parece mais a página de senha de uma loja fechada que bloqueio de robô.
	if (BLOCKED_STATUSES.has(page.status) && !redirected) return blocked(`HTTP ${page.status}`);

	const is2xx = page.status >= 200 && page.status < 300;
	if (!is2xx || !adapter.isProductPage(page.html)) {
		const what = is2xx ? 'página sem marcadores de produto' : `HTTP ${page.status}`;
		// Suspeita de loja fechada; quem confirma é a checagem da home.
		return redirected ? fail('store_closed', `redirecionou: ${what}`) : fail('unknown_page', what);
	}

	try {
		return { outcome: 'ok', snapshot: adapter.parse(page.html) };
	} catch (e) {
		const message = e instanceof ParseError ? e.message : `erro inesperado no parse: ${(e as Error).message}`;
		return fail('module_broken', message);
	}
}

/**
 * O resultado prova que a loja está aberta: a página é mesmo a de um produto,
 * ainda que o módulo não consiga ler algum dado. Loja fechada não mostra peça.
 */
export function showsStoreOpen(outcome: Outcome | null): boolean {
	return outcome === 'ok' || outcome === 'module_broken';
}

/**
 * Desafio anti-robô da Cloudflare (header `cf-mitigated` ou marcadores da página
 * "Just a moment...") ou do AWS WAF, que manda o header `x-amzn-waf-action` com
 * status 202 (`challenge`) ou 405 (`captcha`).
 */
export function isBotChallenge(page: FetchedPage): boolean {
	if (page.headers.get('cf-mitigated') === 'challenge') return true;
	if (page.headers.has('x-amzn-waf-action')) return true;
	return (
		page.html.includes('window._cf_chl_opt') ||
		/<title>\s*(?:Just a moment\.\.\.|Attention Required! \| Cloudflare)\s*<\/title>/i.test(page.html)
	);
}
