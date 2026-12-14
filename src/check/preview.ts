import type { PageFetcher } from '../fetcher';
import { metaContent } from '../lib/html';
import { detectAdapter } from '../stores/registry';
import type { ProductSnapshot, StoreAdapter } from '../stores/types';
import { type ClassifiedFailure, classify } from './classify';
import { fetchResult } from './deps';

/** A página de uma peça lida antes do cadastro. */
export type Preview =
	| { outcome: 'ok'; adapterId: string; snapshot: ProductSnapshot; siteName: string | null }
	| ClassifiedFailure
	/** A página abriu, mas nenhum módulo reconhece a plataforma. */
	| { outcome: 'unsupported' };

/** Módulo vazio: com ele, o classify só diz o que dá para saber sem módulo (rede, bloqueio, 404, 5xx). */
const NO_ADAPTER: StoreAdapter = {
	id: '',
	domains: [],
	isProductPage: () => false,
	parse: () => {
		throw new Error('sem módulo');
	},
};

/**
 * Busca e lê a página com as mesmas regras da checagem, sem gravar nada. O
 * `/add` usa isso antes de cadastrar: se o módulo não consegue ler a peça,
 * ela nem entra no banco. Sem `adapter` (loja de domínio desconhecido), o
 * módulo é escolhido pela própria página (`detect`).
 */
export async function previewPage(url: string, adapter: StoreAdapter | undefined, fetcher: PageFetcher): Promise<Preview> {
	// Loja conhecida com endereço de dados: uma busca só, como na checagem.
	if (adapter?.dataUrl) return readData(url, adapter, fetcher, null);

	const result = await fetchResult(fetcher, url);
	const html = 'page' in result ? result.page.html : '';
	const chosen = adapter ?? detectAdapter(html);
	if (!chosen) {
		const failure = classify(result, url, NO_ADAPTER) as ClassifiedFailure;
		// Página que abriu sem marcadores de nenhuma plataforma conhecida (com ou sem redirecionamento).
		return failure.outcome === 'unknown_page' || failure.outcome === 'store_closed' ? { outcome: 'unsupported' } : failure;
	}
	const siteName = metaContent(html, 'og:site_name');
	// Plataforma reconhecida pela página, mas os dados vêm de outro endereço: segunda busca.
	if (chosen.dataUrl) return readData(url, chosen, fetcher, siteName);
	const classified = classify(result, url, chosen);
	if (classified.outcome !== 'ok') return classified;
	return { outcome: 'ok', adapterId: chosen.id, snapshot: classified.snapshot, siteName };
}

async function readData(url: string, adapter: StoreAdapter, fetcher: PageFetcher, siteName: string | null): Promise<Preview> {
	const target = adapter.dataUrl!(url);
	const classified = classify(await fetchResult(fetcher, target), target, adapter);
	if (classified.outcome !== 'ok') return classified;
	return { outcome: 'ok', adapterId: adapter.id, snapshot: classified.snapshot, siteName };
}
