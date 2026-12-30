import type { PageFetcher } from '../fetcher';
import type { StoreAdapter } from '../stores/types';
import type { ClassifiedFailure } from './classify';
import { fetchResult } from './deps';

const EXPECTED = 'BRL';

export interface CurrencyCheck {
	/** A moeda da página, se ela não for o real. */
	foreign: string | null;
	/** Falso quando a página não abriu (a loja bloqueou, por exemplo) ou não diz a moeda. */
	verified: boolean;
}

/** Confere a moeda no HTML da peça (null se a página não abriu). Na plataforma que não troca de moeda, não há o que conferir. */
export function pageCurrency(html: string | null, adapter: StoreAdapter): CurrencyCheck {
	if (!adapter.priceCurrency) return { foreign: null, verified: true };
	const currency = html === null ? null : adapter.priceCurrency(html);
	return { foreign: currency === EXPECTED ? null : currency, verified: currency !== null };
}

/** Busca o HTML da peça para conferir a moeda, na plataforma que troca de moeda conforme o visitante. */
export async function checkCurrency(url: string, adapter: StoreAdapter, fetcher: PageFetcher): Promise<CurrencyCheck> {
	if (!adapter.priceCurrency) return pageCurrency(null, adapter);
	const result = await fetchResult(fetcher, url);
	return pageCurrency('page' in result ? result.page.html : null, adapter);
}

/** Preço em outra moeda não serve: lido como real, viraria uma queda enorme. */
export function currencyFailure(currency: string): ClassifiedFailure {
	return { outcome: 'module_broken', error: { message: `a loja mostrou o preço em ${currency}, e não em real` } };
}
