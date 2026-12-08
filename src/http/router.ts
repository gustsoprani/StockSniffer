/**
 * Roteamento HTTP do Worker. São poucas rotas (healthcheck, rotas de teste e,
 * depois, o webhook do Telegram), então um switch simples basta e evita dependência.
 */
import { getChecker } from '../scheduler/checker';
import { notifierFromEnv } from '../telegram/client';
import { type DevDeps, type DevEnv, handleDev } from './dev';

export type RouterEnv = DevEnv;
export type RouterDeps = DevDeps;

/** `deps` só nos testes; sem ele, as rotas usam o Checker de verdade e o relógio. */
export async function handleRequest(request: Request, env: RouterEnv, deps?: RouterDeps): Promise<Response> {
	const url = new URL(request.url);

	if (request.method === 'GET' && url.pathname === '/health') {
		return Response.json({ ok: true });
	}
	if (url.pathname.startsWith('/dev/')) {
		return handleDev(request, env, url.pathname, deps ?? { checker: getChecker(env), now: () => Date.now(), notify: notifierFromEnv(env) });
	}

	return new Response('Not Found', { status: 404 });
}
