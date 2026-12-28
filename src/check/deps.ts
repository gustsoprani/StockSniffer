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

/**
 * Headers da resposta que vão para o log da checagem. Medem o cache da loja
 * (`age`, `cache-control`, `cf-cache-status`, `x-cache`), mostram se ela está
 * atrás da Cloudflare (`server`, `cf-ray`), onde todos os Workers saem pelo
 * mesmo IP, e se o AWS WAF segurou o robô (`x-amzn-waf-action`). A medição de
 * 21 a 28/12/2026 não mostrou se a CDN limpa o cache quando o estoque muda,
 * então eles continuam no log.
 */
export const LOGGED_HEADERS = ['age', 'cache-control', 'cf-cache-status', 'x-cache', 'server', 'cf-ray', 'x-amzn-waf-action'] as const;

/** Só os `LOGGED_HEADERS` presentes. Sem nenhum, `undefined`. */
export function loggedHeaders(headers: Headers): Record<string, string> | undefined {
	const picked = Object.fromEntries(LOGGED_HEADERS.flatMap((name) => (headers.has(name) ? [[name, headers.get(name)!]] : [])));
	return Object.keys(picked).length > 0 ? picked : undefined;
}
