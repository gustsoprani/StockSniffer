/**
 * Roteamento HTTP do Worker. São poucas rotas (healthcheck, webhook do
 * Telegram e rotas de teste), então um switch simples basta e evita dependência.
 */
import { getChecker } from '../scheduler/checker';
import { botFromEnv } from '../telegram/client';
import { type DevDeps, type DevEnv, handleDev } from './dev';
import { WEBHOOK_PATH, type WebhookDeps, type WebhookEnv, handleWebhook } from './webhook';

export type RouterEnv = DevEnv & WebhookEnv;
export type RouterDeps = DevDeps & WebhookDeps;

/** `deps` só nos testes; sem ele, as rotas usam o Checker de verdade, o relógio e o bot. */
export async function handleRequest(request: Request, env: RouterEnv, deps?: RouterDeps): Promise<Response> {
	const url = new URL(request.url);

	if (request.method === 'GET' && url.pathname === '/health') {
		return Response.json({ ok: true });
	}
	if (url.pathname === WEBHOOK_PATH) {
		return handleWebhook(request, env, deps ?? defaultDeps(env));
	}
	if (url.pathname.startsWith('/dev/')) {
		return handleDev(request, env, url.pathname, deps ?? defaultDeps(env));
	}

	return new Response('Not Found', { status: 404 });
}

function defaultDeps(env: RouterEnv): RouterDeps {
	const bot = botFromEnv(env);
	return { checker: getChecker(env), now: () => Date.now(), notify: bot.send, bot };
}
