/**
 * Rotas /dev/*, para testar a checagem sem esperar o Cron. Ficam desligadas
 * por padrão; ligar só em teste, com DEV_ROUTES=1 e um DEV_TOKEN.
 */
import { getSource } from '../db/sources';
import { getStore } from '../db/stores';
import { errorMessage } from '../lib/error';
import type { Checker, CheckerApi } from '../scheduler/checker';
import type { Notifier } from '../telegram/client';
import { MIN_SECRET_LENGTH, safeEqual } from './auth';
import { sampleMessages } from './dev-samples';

export interface DevEnv {
	DB: D1Database;
	CHECKER: DurableObjectNamespace<Checker>;
	// Opcionais porque, em produção, só existem durante um teste.
	DEV_ROUTES?: string;
	DEV_TOKEN?: string;
	TELEGRAM_TOKEN?: string;
	TELEGRAM_CHAT_ID?: string;
}

export interface DevDeps {
	checker: CheckerApi;
	now: () => number;
	notify: Notifier;
}

/**
 * POST /dev/check/:id checa a fonte na hora; POST /dev/store/:id checa a home
 * da loja e aplica o resultado; POST /dev/run roda uma execução do agendador,
 * como o Cron; POST /dev/telegram manda as mensagens de exemplo de cada alerta
 * e do painel do /lista (`?photo=<url>` troca a foto do cartão);
 * POST /dev/resumo roda a tarefa diária com o resumo semanal, em qualquer dia.
 * Todas devolvem o resultado em JSON.
 * Com DEV_ROUTES diferente de "1", toda rota /dev/* responde 404; sem o header
 * `Authorization: Bearer <DEV_TOKEN>`, 401.
 */
export async function handleDev(request: Request, env: DevEnv, pathname: string, deps: DevDeps): Promise<Response> {
	if (env.DEV_ROUTES !== '1') return notFound();
	if (!(await isAuthorized(request, env.DEV_TOKEN))) {
		return new Response('Unauthorized', { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } });
	}

	if (pathname === '/dev/run') {
		if (request.method !== 'POST') return methodNotAllowed();
		return Response.json(await deps.checker.runDue(deps.now()));
	}
	if (pathname === '/dev/resumo') {
		if (request.method !== 'POST') return methodNotAllowed();
		return Response.json(await deps.checker.runDaily(deps.now(), true));
	}
	if (pathname === '/dev/telegram') {
		if (request.method !== 'POST') return methodNotAllowed();
		return sendSamples(deps, new URL(request.url).searchParams.get('photo'));
	}

	const match = /^\/dev\/(check|store)\/(\d+)$/.exec(pathname);
	if (!match) return notFound();
	if (request.method !== 'POST') return methodNotAllowed();

	const id = Number(match[2]);
	if (match[1] === 'store') {
		if (!(await getStore(env.DB, id))) return notFound();
		return Response.json(await deps.checker.checkStoreOne(id, deps.now(), 'dev'));
	}
	if (!(await getSource(env.DB, id))) return notFound();
	return Response.json(await deps.checker.checkOne(id, deps.now(), 'dev'));
}

async function isAuthorized(request: Request, token: string | undefined): Promise<boolean> {
	if (!token || token.length < MIN_SECRET_LENGTH) return false;
	return safeEqual(request.headers.get('Authorization') ?? '', `Bearer ${token}`);
}

/**
 * Uma de cada vez, para chegarem na ordem. Para na primeira que falhar. Com
 * `?photo=<url>`, o cartão do painel usa essa foto (só http ou https).
 */
async function sendSamples(deps: DevDeps, photo: string | null): Promise<Response> {
	const messages = sampleMessages(deps.now(), photo && /^https?:\/\//.test(photo) ? photo : undefined);
	for (const [index, message] of messages.entries()) {
		try {
			await deps.notify(message);
		} catch (e) {
			return Response.json({ sent: index, error: errorMessage(e) }, { status: 502 });
		}
	}
	return Response.json({ sent: messages.length });
}

function notFound(): Response {
	return new Response('Not Found', { status: 404 });
}

function methodNotAllowed(): Response {
	return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'POST' } });
}
