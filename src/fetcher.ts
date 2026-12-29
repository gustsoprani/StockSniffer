/**
 * Único ponto de acesso às lojas. O robô se identifica no User-Agent e só vê o
 * que um visitante anônimo vê. Se uma loja bloquear os IPs da Cloudflare, ela
 * fica sem suporte: trocar de IP para contornar o bloqueio está fora do projeto
 * (decisão de 14/12/2026).
 */
import { FETCH_TIMEOUT_MS, MAX_BODY_BYTES, MAX_REDIRECTS, USER_AGENT } from './config';
import type { FetchedPage } from './stores/types';

export type FetchErrorKind = 'timeout' | 'network' | 'redirect' | 'too_large';

/** A busca não chegou a uma resposta final. Respostas 4xx e 5xx não são FetchError: voltam como página. */
export class FetchError extends Error {
	constructor(
		readonly kind: FetchErrorKind,
		message: string,
	) {
		super(message);
		this.name = 'FetchError';
	}
}

/** Assinatura de fetchPage, para quem precisa receber o buscador como parâmetro (testes, plano B). */
export type PageFetcher = (url: string) => Promise<FetchedPage>;

const REQUEST_HEADERS: Record<string, string> = {
	'User-Agent': USER_AGENT,
	Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
	'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Busca uma página como um visitante anônimo, sem cookies, identificado pelo USER_AGENT.
 *
 * Os redirecionamentos são seguidos aqui, e não pelo fetch, para guardar a URL
 * final e limitar os saltos. Lança FetchError em timeout, falha de conexão,
 * redirecionamentos demais, `Location` inválido ou corpo acima de MAX_BODY_BYTES.
 */
export async function fetchPage(url: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<FetchedPage> {
	// Sem AbortSignal.timeout: aquele timer não pode ser cancelado, e num Durable Object o
	// evento só termina quando ele dispara (15 s a mais por checagem, visto em produção).
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	const { signal } = controller;
	const fail = (e: unknown) =>
		signal.aborted
			? new FetchError('timeout', `sem resposta em ${timeoutMs} ms`)
			: new FetchError('network', e instanceof Error ? e.message : String(e));

	try {
		let current = url;
		for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
			let response: Response;
			try {
				response = await fetch(current, { redirect: 'manual', signal, headers: REQUEST_HEADERS });
			} catch (e) {
				throw fail(e);
			}

			const location = response.headers.get('Location');
			if (REDIRECT_STATUSES.has(response.status) && location) {
				// Corpo não lido segura a conexão até o fim da execução.
				await response.body?.cancel();
				try {
					current = new URL(location, current).toString();
				} catch {
					throw new FetchError('redirect', `Location inválido: ${location}`);
				}
				continue;
			}

			let html: string;
			try {
				html = await readBody(response);
			} catch (e) {
				throw e instanceof FetchError ? e : fail(e);
			}
			return { requestedUrl: url, finalUrl: current, status: response.status, headers: response.headers, html };
		}
		throw new FetchError('redirect', `mais de ${MAX_REDIRECTS} redirecionamentos a partir de ${url}`);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * O corpo como texto, contando os bytes enquanto chegam. O `Content-Length` não
 * serve para isso: pode faltar, e numa resposta comprimida é o tamanho menor.
 * Passar do limite é erro, e não corte: uma página pela metade pareceria uma
 * peça sem tamanho ou sem preço.
 */
async function readBody(response: Response): Promise<string> {
	if (!response.body) return '';
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	const parts: string[] = [];
	let bytes = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		bytes += value.byteLength;
		if (bytes > MAX_BODY_BYTES) {
			await reader.cancel();
			throw new FetchError('too_large', `resposta com mais de ${MAX_BODY_BYTES / 1024 / 1024} MB`);
		}
		parts.push(decoder.decode(value, { stream: true }));
	}
	parts.push(decoder.decode());
	return parts.join('');
}
