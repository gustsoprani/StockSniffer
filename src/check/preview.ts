import type { PageFetcher } from '../fetcher';
import { metaContent } from '../lib/html';
import type { ProductSnapshot, StoreAdapter } from '../stores/types';
import { type ClassifiedFailure, classify } from './classify';
import { fetchResult } from './deps';

/** A página de uma peça lida antes do cadastro. */
export type Preview = { outcome: 'ok'; snapshot: ProductSnapshot; siteName: string | null } | ClassifiedFailure;

/**
 * Busca e lê a página com as mesmas regras da checagem, sem gravar nada. O
 * `/add` usa isso antes de cadastrar: se o módulo não consegue ler a peça,
 * ela nem entra no banco.
 */
export async function previewPage(url: string, adapter: StoreAdapter, fetcher: PageFetcher): Promise<Preview> {
	const result = await fetchResult(fetcher, url);
	const classified = classify(result, url, adapter);
	if (classified.outcome !== 'ok') return classified;
	// Com o resultado ok, a busca trouxe a página.
	const html = 'page' in result ? result.page.html : '';
	return { outcome: 'ok', snapshot: classified.snapshot, siteName: metaContent(html, 'og:site_name') };
}
