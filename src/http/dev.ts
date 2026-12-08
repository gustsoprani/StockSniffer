/**
 * Rotas /dev/*, para testar a checagem sem esperar o Cron. Ficam desligadas
 * por padrão; ligar só em teste, com DEV_ROUTES=1 e um DEV_TOKEN.
 */
import type { CheckReport } from '../check/check-source';
import type { StoreCheckReport } from '../check/check-store';
import { getSource } from '../db/sources';
import { getStore } from '../db/stores';
import type { Checker } from '../scheduler/checker';
import type { RunReport } from '../scheduler/run';
import type { Notifier } from '../telegram/client';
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

/** O que as rotas usam do Checker. Os testes trocam por uma versão que roda no próprio teste. */
export interface CheckerApi {
	checkOne(sourceId: number, now: number): Promise<CheckReport>;
	checkStoreOne(storeId: number, now: number): Promise<StoreCheckReport>;
	runDue(now: number): Promise<RunReport>;
}

export interface DevDeps {
	checker: CheckerApi;
	now: () => number;
	notify: Notifier;
}

/** Token curto é recusado, para um valor de exemplo não abrir a rota. */
const MIN_TOKEN_LENGTH = 32;

/**
 * POST /dev/check/:id checa a fonte na hora; POST /dev/store/:id checa a home
 * da loja e aplica o resultado; POST /dev/run roda uma execução do agendador,
 * como o Cron; POST /dev/telegram manda as mensagens de exemplo de cada alerta.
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
	if (pathname === '/dev/telegram') {
		if (request.method !== 'POST') return methodNotAllowed();
		return sendSamples(deps);
	}

	const match = /^\/dev\/(check|store)\/(\d+)$/.exec(pathname);
	if (!match) return notFound();
	if (request.method !== 'POST') return methodNotAllowed();

	const id = Number(match[2]);
	if (match[1] === 'store') {
		if (!(await getStore(env.DB, id))) return notFound();
		return Response.json(await deps.checker.checkStoreOne(id, deps.now()));
	}
	if (!(await getSource(env.DB, id))) return notFound();
	return Response.json(await deps.checker.checkOne(id, deps.now()));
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

/** Uma de cada vez, para chegarem na ordem. Para na primeira que falhar. */
async function sendSamples(deps: DevDeps): Promise<Response> {
	const messages = sampleMessages(deps.now());
	for (const [index, message] of messages.entries()) {
		try {
			await deps.notify(message);
		} catch (e) {
			return Response.json({ sent: index, error: e instanceof Error ? e.message : String(e) }, { status: 502 });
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
