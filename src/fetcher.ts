/**
 * Único ponto de acesso às lojas. O robô se identifica no User-Agent e só vê o
 * que um visitante anônimo vê. Se uma loja bloquear os IPs da Cloudflare, ela
 * fica sem suporte: o robô não troca de IP para contornar bloqueio.
 */
import { FETCH_TIMEOUT_MS, MAX_BODY_BYTES, MAX_REDIRECTS, PHOTO_MAX_BYTES, PHOTO_TIMEOUT_MS, USER_AGENT } from './config';
import { errorMessage } from './lib/error';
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

/** Assinatura de photoExists, também para os testes. */
export type PhotoProbe = (url: string) => Promise<boolean>;

const REQUEST_HEADERS: Record<string, string> = {
	'User-Agent': USER_AGENT,
	Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
	'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Roda `run` com um tempo máximo. O `fail` dá o FetchError certo para um erro: o do tempo que acabou ou o da rede. */
async function withTimeout<T>(timeoutMs: number, run: (signal: AbortSignal, fail: (e: unknown) => FetchError) => Promise<T>): Promise<T> {
	// Sem AbortSignal.timeout: aquele timer não pode ser cancelado, e num Durable Object o
	// evento só termina quando ele dispara (15 s a mais por checagem, visto em produção).
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	const { signal } = controller;
	try {
		return await run(signal, (e) =>
			signal.aborted ? new FetchError('timeout', `sem resposta em ${timeoutMs} ms`) : new FetchError('network', errorMessage(e)),
		);
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Busca uma página como um visitante anônimo, sem cookies, identificado pelo USER_AGENT.
 *
 * Os redirecionamentos são seguidos aqui, e não pelo fetch, para guardar a URL
 * final e limitar os saltos. Lança FetchError em timeout, falha de conexão,
 * redirecionamentos demais, `Location` inválido ou corpo acima de MAX_BODY_BYTES.
 */
export function fetchPage(url: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<FetchedPage> {
	return withTimeout(timeoutMs, async (signal, fail) => {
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
	});
}

/**
 * Diz se há uma foto neste endereço que o Telegram mostra: `.jpg` ou `.png` até
 * PHOTO_MAX_BYTES. Pergunta com HEAD, sem baixar a foto. Um 4xx é não: a CDN da
 * Nuvemshop, por exemplo, responde 403 ao formato que não tem. Lança FetchError
 * se não dá para saber: sem resposta, 5xx ou limite de visitas (429).
 */
export function photoExists(url: string, timeoutMs = PHOTO_TIMEOUT_MS): Promise<boolean> {
	return withTimeout(timeoutMs, async (signal, fail) => {
		let response: Response;
		try {
			response = await fetch(url, { method: 'HEAD', redirect: 'manual', signal, headers: { ...REQUEST_HEADERS, Accept: 'image/*' } });
		} catch (e) {
			throw fail(e);
		}
		const { status, headers } = response;
		if (status >= 500 || status === 429) throw new FetchError('network', `HTTP ${status}`);
		const type = headers.get('Content-Type') ?? '';
		return status === 200 && /^image\/(?:jpeg|png)\b/i.test(type) && Number(headers.get('Content-Length')) <= PHOTO_MAX_BYTES;
	});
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
