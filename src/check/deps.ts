import { FetchError, type PageFetcher, fetchPage } from '../fetcher';
import type { Notifier } from '../telegram/client';
import type { FetchResult } from './classify';

/** O que as checagens recebem de fora; os testes trocam o buscador e o sorteio. */
export interface CheckDeps {
	fetcher: PageFetcher;
	/** Número em [0, 1), como o Math.random; sorteia a variação do intervalo até a próxima checagem. */
	random: () => number;
	/**
	 * Envio dos alertas. Sem ele, a checagem não avalia alerta nenhum: é o caso
	 * dos testes que não tratam de alerta. O Checker sempre passa o do Telegram.
	 */
	notify?: Notifier;
}

const DEFAULT_DEPS: CheckDeps = { fetcher: fetchPage, random: Math.random };

export function resolveDeps(deps: Partial<CheckDeps>): CheckDeps {
	return { ...DEFAULT_DEPS, ...deps };
}

/** Erro de busca vira resultado; qualquer outro erro é bug e sobe. */
export async function fetchResult(fetcher: PageFetcher, url: string): Promise<FetchResult> {
	try {
		return { page: await fetcher(url) };
	} catch (e) {
		if (e instanceof FetchError) return { error: e };
		throw e;
	}
}
