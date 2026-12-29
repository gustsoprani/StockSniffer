import type { PageFetcher } from '../fetcher';
import type { StoreAdapter } from '../stores/types';
import type { ClassifiedFailure } from './classify';
import { fetchResult } from './deps';

const EXPECTED = 'BRL';

/** A moeda da página, se ela não for o real. null também quando a página não diz a moeda. */
export function foreignCurrency(html: string, adapter: StoreAdapter): string | null {
	const currency = adapter.priceCurrency?.(html) ?? null;
	return currency === EXPECTED ? null : currency;
}

/**
 * Busca o HTML da peça para conferir a moeda, na plataforma que troca de moeda
 * conforme o visitante. Se a página não abrir (a loja bloqueou, por exemplo),
 * fica sem conferir: a leitura do preço já foi feita e vale.
 */
export async function fetchForeignCurrency(url: string, adapter: StoreAdapter, fetcher: PageFetcher): Promise<string | null> {
	if (!adapter.priceCurrency) return null;
	const result = await fetchResult(fetcher, url);
	return 'page' in result ? foreignCurrency(result.page.html, adapter) : null;
}

/** Preço em outra moeda não serve: lido como real, viraria uma queda enorme. */
export function currencyFailure(currency: string): ClassifiedFailure {
	return { outcome: 'module_broken', error: { message: `a loja mostrou o preço em ${currency}, e não em real` } };
}
