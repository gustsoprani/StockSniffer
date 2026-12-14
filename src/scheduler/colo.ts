/**
 * Página da própria Cloudflare que devolve, em texto, os dados da conexão. A
 * linha `colo=` é o data center de onde a busca saiu, o mesmo das buscas às lojas.
 */
export const TRACE_URL = 'https://www.cloudflare.com/cdn-cgi/trace';

/** Data center (código IATA, como `GRU`) da linha `colo=` do trace, ou `null`. */
export function parseColo(trace: string): string | null {
	const match = /^colo=([A-Z]{3})$/m.exec(trace);
	return match ? match[1] : null;
}

/**
 * De qual data center saem as buscas desta instância. Serve só para o log, então
 * erro, resposta estranha ou demora maior que `timeoutMs` viram `null`.
 */
export async function lookupColo(fetcher: typeof fetch = fetch, timeoutMs = 3000): Promise<string | null> {
	try {
		const response = await fetcher(TRACE_URL, { signal: AbortSignal.timeout(timeoutMs) });
		return response.ok ? parseColo(await response.text()) : null;
	} catch {
		return null;
	}
}
