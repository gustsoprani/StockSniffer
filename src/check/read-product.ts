import type { PageFetcher } from '../fetcher';
import type { StoreAdapter } from '../stores/types';
import { type Classification, classify } from './classify';
import { fetchResult } from './deps';

/** Busca a página de uma peça (ou os dados dela, na loja com `dataUrl`) e classifica o que veio, sem gravar nada. */
export async function readProduct(url: string, adapter: StoreAdapter, fetcher: PageFetcher): Promise<Classification> {
	const target = adapter.dataUrl?.(url) ?? url;
	return classify(await fetchResult(fetcher, target), target, adapter);
}
