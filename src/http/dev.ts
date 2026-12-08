/**
 * Rotas /dev/*, para testar a checagem sem esperar o Cron. Ficam desligadas
 * por padrão; ligar só em teste, com DEV_ROUTES=1 e um DEV_TOKEN.
 */
import { checkSource } from '../check/check-source';
import { getSource } from '../db/sources';
import type { PageFetcher } from '../fetcher';

/** Opcionais porque, em produção, só existem durante um teste. */
export interface DevEnv {
	DB: D1Database;
	DEV_ROUTES?: string;
	DEV_TOKEN?: string;
}

export interface DevDeps {
	fetcher: PageFetcher;
	now: () => number;
}

/** Token curto é recusado, para um valor de exemplo não abrir a rota. */
const MIN_TOKEN_LENGTH = 32;

/**
 * POST /dev/check/:id checa a fonte na hora e devolve o resultado em JSON.
 * Com DEV_ROUTES diferente de "1", toda rota /dev/* responde 404; sem o header
 * `Authorization: Bearer <DEV_TOKEN>`, 401.
 */
export async function handleDev(request: Request, env: DevEnv, pathname: string, deps: DevDeps): Promise<Response> {
	if (env.DEV_ROUTES !== '1') return notFound();
	if (!(await isAuthorized(request, env.DEV_TOKEN))) {
		return new Response('Unauthorized', { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } });
	}

	const match = /^\/dev\/check\/(\d+)$/.exec(pathname);
	if (!match) return notFound();
	if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'POST' } });

	const sourceId = Number(match[1]);
	if (!(await getSource(env.DB, sourceId))) return notFound();
	return Response.json(await checkSource(env.DB, sourceId, deps.now(), deps.fetcher));
}

/**
 * Compara o header com o token em tempo constante. O timingSafeEqual exige
 * entradas do mesmo tamanho, então compara o SHA-256 dos dois.
 */
async function isAuthorized(request: Request, token: string | undefined): Promise<boolean> {
	if (!token || token.length < MIN_TOKEN_LENGTH) return false;
	const [received, expected] = await Promise.all([sha256(request.headers.get('Authorization') ?? ''), sha256(`Bearer ${token}`)]);
	return crypto.subtle.timingSafeEqual(received, expected);
}

function sha256(text: string): Promise<ArrayBuffer> {
	return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
}

function notFound(): Response {
	return new Response('Not Found', { status: 404 });
}
