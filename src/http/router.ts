/**
 * Roteamento HTTP do Worker. São poucas rotas (healthcheck, rotas de teste e,
 * depois, o webhook do Telegram), então um switch simples basta e evita dependência.
 */
import { fetchPage } from '../fetcher';
import { type DevDeps, type DevEnv, handleDev } from './dev';

export type RouterEnv = DevEnv;
export type RouterDeps = DevDeps;

const DEFAULT_DEPS: RouterDeps = { fetcher: fetchPage, now: () => Date.now() };

export async function handleRequest(request: Request, env: RouterEnv, deps: RouterDeps = DEFAULT_DEPS): Promise<Response> {
	const url = new URL(request.url);

	if (request.method === 'GET' && url.pathname === '/health') {
		return Response.json({ ok: true });
	}
	if (url.pathname.startsWith('/dev/')) {
		return handleDev(request, env, url.pathname, deps);
	}

	return new Response('Not Found', { status: 404 });
}
