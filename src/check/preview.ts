import type { PageFetcher } from '../fetcher';
import { normalizeDomain } from '../lib/domain';
import { metaContent } from '../lib/html';
import { cleanProductUrl } from '../lib/url';
import { detectAdapter } from '../stores/registry';
import type { ProductSnapshot, StoreAdapter } from '../stores/types';
import { type ClassifiedFailure, classify } from './classify';
import { currencyFailure, fetchForeignCurrency, foreignCurrency } from './currency';
import { fetchResult } from './deps';
import { readProduct } from './read-product';

/** A página de uma peça lida antes do cadastro. */
export type Preview =
	| { outcome: 'ok'; adapterId: string; snapshot: ProductSnapshot; siteName: string | null }
	| ClassifiedFailure
	/** A página abriu, mas nenhum módulo reconhece a plataforma. */
	| { outcome: 'unsupported' }
	/** O link levou a outro domínio, como o de um encurtador. `url`: o endereço final, limpo. */
	| { outcome: 'redirected'; url: string };

/** Módulo vazio: com ele, o classify só diz o que dá para saber sem módulo (rede, bloqueio, 404, 5xx). */
const NO_ADAPTER: StoreAdapter = {
	id: '',
	domains: [],
	isProductPage: () => false,
	productKey: (productUrl) => productUrl,
	parse: () => {
		throw new Error('sem módulo');
	},
};

/**
 * Busca e lê a página com as mesmas regras da checagem, sem gravar nada. O
 * `/add` usa isso antes de cadastrar: se o módulo não consegue ler a peça,
 * ela nem entra no banco. Sem `adapter` (loja de domínio desconhecido), o
 * módulo é escolhido pela própria página (`detect`), a não ser que o link leve a
 * outro domínio: a loja é a de lá, e quem chama recomeça com o endereço final.
 */
export async function previewPage(url: string, adapter: StoreAdapter | undefined, fetcher: PageFetcher): Promise<Preview> {
	// Loja conhecida com endereço de dados: os dados primeiro, e o HTML só para conferir a moeda.
	if (adapter?.dataUrl) {
		const preview = await readData(url, adapter, fetcher, null);
		const currency = preview.outcome === 'ok' ? await fetchForeignCurrency(url, adapter, fetcher) : null;
		return currency === null ? preview : currencyFailure(currency);
	}

	const result = await fetchResult(fetcher, url);
	const finalUrl = 'page' in result ? cleanProductUrl(result.page.finalUrl) : null;
	if (!adapter && finalUrl && normalizeDomain(finalUrl) !== normalizeDomain(url)) return { outcome: 'redirected', url: finalUrl };
	const html = 'page' in result ? result.page.html : '';
	const chosen = adapter ?? detectAdapter(html);
	if (!chosen) {
		const failure = classify(result, url, NO_ADAPTER) as ClassifiedFailure;
		// Página que abriu sem marcadores de nenhuma plataforma conhecida (com ou sem redirecionamento).
		return failure.outcome === 'unknown_page' || failure.outcome === 'store_closed' ? { outcome: 'unsupported' } : failure;
	}
	const siteName = metaContent(html, 'og:site_name');
	const currency = foreignCurrency(html, chosen);
	if (currency !== null) return currencyFailure(currency);
	// Plataforma reconhecida pela página, mas os dados vêm de outro endereço: segunda busca.
	if (chosen.dataUrl) return readData(url, chosen, fetcher, siteName);
	const classified = classify(result, url, chosen);
	if (classified.outcome !== 'ok') return classified;
	return { outcome: 'ok', adapterId: chosen.id, snapshot: classified.snapshot, siteName };
}

async function readData(url: string, adapter: StoreAdapter, fetcher: PageFetcher, siteName: string | null): Promise<Preview> {
	const classified = await readProduct(url, adapter, fetcher);
	if (classified.outcome !== 'ok') return classified;
	return { outcome: 'ok', adapterId: adapter.id, snapshot: classified.snapshot, siteName };
}
