/**
 * O que a home diz sobre a loja (seção 7.4 do PROJETO.md). A suspeita vem de uma
 * fonte que redirecionou. Quando a home não mostra a loja aberta, a palavra
 * final é de uma peça (`check-store.ts`).
 */
import { HOME_LINK_DROP_RATIO, HOME_MIN_LINKS, HOME_TITLE_CHANGED_LINK_RATIO } from '../config';
import type { HomeReference, Store } from '../db/types';
import { countInternalLinks, pageTitle } from '../lib/html';
import { isSamePage } from '../lib/url';
import type { StoreAdapter } from '../stores/types';
import { BLOCKED_STATUSES, type FetchResult, isBotChallenge } from './classify';

export type HomeVerdict =
	| { verdict: 'open'; home: HomeReference }
	| {
			verdict: 'closed';
			reason: string;
			finalUrl: string;
			/** Dado pelo `detectClosed` do módulo: dispensa a leitura de uma peça. */
			confirmed?: true;
			/** A página tem cara de home (2xx, com o mínimo de links): vira a referência se uma peça mostrar a loja aberta. */
			home?: HomeReference;
	  }
	/** Não deu para avaliar (rede, 5xx): o estado da loja fica como está. */
	| { verdict: 'unknown'; reason: string }
	/** A home bloqueou o robô: o estado da loja também fica como está. `retryAfter` é o header, como veio. */
	| { verdict: 'blocked'; reason: string; retryAfter?: string };

/** O que a decisão usa da loja: o domínio e a referência guardada. */
export type HomeContext = Pick<Store, 'domain' | 'homeFinalUrl' | 'homeTitle' | 'homeLinkCount'>;

/**
 * Endereço da home. O domínio é guardado sem "www.", e há loja que só responde
 * com ele, então o host vem do link de uma peça (v2.19).
 */
export function homeUrl(domain: string, productUrl?: string): string {
	return `https://${productUrl ? new URL(productUrl).host : domain}/`;
}

/**
 * Decide pela home. As regras valem na ordem em que aparecem. Na ausência de
 * referência, o que conta é o mínimo fixo de links internos: a home que
 * redireciona e tem esse mínimo está aberta, porque algumas redirecionam sempre.
 */
export function decideHome(result: FetchResult, store: HomeContext, adapter: StoreAdapter): HomeVerdict {
	if ('error' in result) return { verdict: 'unknown', reason: result.error.message };

	const { page } = result;
	if (adapter.detectClosed?.(page)) {
		return { verdict: 'closed', reason: 'o módulo da loja detectou a loja fechada', finalUrl: page.finalUrl, confirmed: true };
	}
	const blocked = (reason: string): HomeVerdict => {
		const retryAfter = page.headers.get('retry-after');
		return retryAfter ? { verdict: 'blocked', reason, retryAfter } : { verdict: 'blocked', reason };
	};
	if (isBotChallenge(page)) return blocked('página anti-robô');
	if (page.status >= 500) return { verdict: 'unknown', reason: `HTTP ${page.status}` };

	const is2xx = page.status >= 200 && page.status < 300;
	const title = pageTitle(page.html);
	const linkCount = countInternalLinks(page.html, page.finalUrl, store.domain);
	const home: HomeReference = { finalUrl: page.finalUrl, title, linkCount };
	const closed = (reason: string): HomeVerdict => ({
		verdict: 'closed',
		reason,
		finalUrl: page.finalUrl,
		...(is2xx && linkCount >= HOME_MIN_LINKS && { home }),
	});

	// A home de algumas lojas redireciona sempre (para /pt-br, por exemplo); esse destino fica na referência.
	const knownDestination = store.homeFinalUrl !== null && isSamePage(page.finalUrl, store.homeFinalUrl);
	const redirected = !isSamePage(page.finalUrl, homeUrl(store.domain)) && !knownDestination;
	if (redirected && (store.homeFinalUrl !== null || !is2xx || linkCount < HOME_MIN_LINKS))
		return closed(`a home redirecionou para ${page.finalUrl}`);
	if (BLOCKED_STATUSES.has(page.status)) return blocked(`HTTP ${page.status}`);
	if (!is2xx) return closed(`HTTP ${page.status}`);

	const reference = store.homeLinkCount;
	if (reference === null) {
		if (linkCount < HOME_MIN_LINKS) return closed(`${linkCount} links internos, abaixo do mínimo de ${HOME_MIN_LINKS}`);
	} else {
		if (linkCount < reference * HOME_LINK_DROP_RATIO) return closed(`links internos caíram de ${reference} para ${linkCount}`);
		if (title !== store.homeTitle && linkCount < reference * HOME_TITLE_CHANGED_LINK_RATIO) {
			return closed(`o título mudou para "${title ?? ''}" e os links internos caíram de ${reference} para ${linkCount}`);
		}
	}
	return { verdict: 'open', home };
}
