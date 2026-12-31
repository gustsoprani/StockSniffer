/**
 * A foto da peça num formato que o Telegram mostra. Algumas lojas citam só a
 * versão `.webp`, que no cartão aparece como arquivo, e guardam a mesma foto em
 * `.jpg` ou `.png`. O módulo diz onde procurar, e a busca só se repete quando a
 * página cita outra foto.
 */
import type { PagePhoto, Source } from '../db/types';
import { FetchError, type PhotoProbe } from '../fetcher';
import type { StoreAdapter } from '../stores/types';

/** `known`: o que a fonte já tem gravado, para não procurar a mesma foto a cada checagem. */
export async function findPhoto(
	pageUrl: string,
	adapter: StoreAdapter,
	exists: PhotoProbe | undefined,
	known?: Pick<Source, 'imageUrl' | 'imagePageUrl'>,
): Promise<PagePhoto> {
	const alternatives = adapter.photoAlternatives?.(pageUrl) ?? [];
	if (!exists || alternatives.length === 0) return { url: pageUrl, pageUrl: null };
	if (known?.imagePageUrl === pageUrl && known.imageUrl !== null) return { url: known.imageUrl, pageUrl };
	try {
		for (const url of alternatives) if (await exists(url)) return { url, pageUrl };
	} catch (e) {
		if (!(e instanceof FetchError)) throw e;
		return { url: pageUrl, pageUrl: null };
	}
	return { url: pageUrl, pageUrl };
}
