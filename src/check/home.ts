/**
 * Checagem da home (seção 7.4 do PROJETO.md): decide se a loja está aberta ou
 * fechada. Uma fonte só levanta a suspeita; quem decide é a home.
 */
import { HOME_LINK_DROP_RATIO, HOME_MIN_LINKS, HOME_TITLE_CHANGED_LINK_RATIO } from '../config';
import type { HomeReference, Store } from '../db/types';
import { countInternalLinks, pageTitle } from '../lib/html';
import { isSamePage } from '../lib/url';
import type { StoreAdapter } from '../stores/types';
import { BLOCKED_STATUSES, type FetchResult, isBotChallenge } from './classify';

export type HomeVerdict =
	| { verdict: 'open'; home: HomeReference }
	| { verdict: 'closed'; reason: string; finalUrl: string }
	/** Não deu para avaliar (rede, 5xx): o estado da loja fica como está. */
	| { verdict: 'unknown'; reason: string }
	/** A home bloqueou o robô: o estado também fica, e a loja entra em espera. `retryAfter` é o header, como veio. */
	| { verdict: 'blocked'; reason: string; retryAfter?: string };

/** O que a decisão usa da loja: o domínio e a referência guardada. */
export type HomeContext = Pick<Store, 'domain' | 'homeFinalUrl' | 'homeTitle' | 'homeLinkCount'>;

export function homeUrl(domain: string): string {
	return `https://${domain}/`;
}

/**
 * Decide pela home. As regras valem na ordem em que aparecem. Na ausência de
 * referência, a home aberta precisa de um mínimo fixo de links internos.
 */
export function decideHome(result: FetchResult, store: HomeContext, adapter: StoreAdapter): HomeVerdict {
	if ('error' in result) return { verdict: 'unknown', reason: result.error.message };

	const { page } = result;
	const closed = (reason: string): HomeVerdict => ({ verdict: 'closed', reason, finalUrl: page.finalUrl });

	if (adapter.detectClosed?.(page)) return closed('o módulo da loja detectou a loja fechada');
	const blocked = (reason: string): HomeVerdict => {
		const retryAfter = page.headers.get('retry-after');
		return retryAfter ? { verdict: 'blocked', reason, retryAfter } : { verdict: 'blocked', reason };
	};
	if (isBotChallenge(page)) return blocked('página anti-robô');
	if (page.status >= 500) return { verdict: 'unknown', reason: `HTTP ${page.status}` };

	// A home de algumas lojas redireciona sempre (para /pt-br, por exemplo); esse destino fica na referência.
	const knownDestination = store.homeFinalUrl !== null && isSamePage(page.finalUrl, store.homeFinalUrl);
	if (!isSamePage(page.finalUrl, homeUrl(store.domain)) && !knownDestination) return closed(`a home redirecionou para ${page.finalUrl}`);
	if (BLOCKED_STATUSES.has(page.status)) return blocked(`HTTP ${page.status}`);
	if (page.status < 200 || page.status >= 300) return closed(`HTTP ${page.status}`);

	const title = pageTitle(page.html);
	const linkCount = countInternalLinks(page.html, page.finalUrl, store.domain);
	const reference = store.homeLinkCount;
	if (reference === null) {
		if (linkCount < HOME_MIN_LINKS) return closed(`${linkCount} links internos, abaixo do mínimo de ${HOME_MIN_LINKS}`);
	} else {
		if (linkCount < reference * HOME_LINK_DROP_RATIO) return closed(`links internos caíram de ${reference} para ${linkCount}`);
		if (title !== store.homeTitle && linkCount < reference * HOME_TITLE_CHANGED_LINK_RATIO) {
			return closed(`o título mudou para "${title ?? ''}" e os links internos caíram de ${reference} para ${linkCount}`);
		}
	}
	return { verdict: 'open', home: { finalUrl: page.finalUrl, title, linkCount } };
}
