/**
 * Rota do webhook do Telegram: POST /telegram/webhook. O Telegram manda cada
 * mensagem e cada clique em botão para cá, com o header do secret registrado
 * no setWebhook.
 */
import type { CheckerApi } from '../scheduler/checker';
import { errorMessage } from '../telegram/context';
import { parseUpdate } from '../telegram/update';
import { MIN_SECRET_LENGTH, safeEqual } from './auth';

export const WEBHOOK_PATH = '/telegram/webhook';

const SECRET_HEADER = 'X-Telegram-Bot-Api-Secret-Token';

export interface WebhookEnv {
	TELEGRAM_CHAT_ID?: string;
	// Opcional para o Worker subir sem ele; sem o secret, a rota recusa tudo.
	TELEGRAM_WEBHOOK_SECRET?: string;
}

export interface WebhookDeps {
	checker: Pick<CheckerApi, 'receiveUpdate'>;
	now: () => number;
}

/**
 * Sem o secret certo, 401. Com ele, o Worker só confere o chat e entrega o
 * update ao Checker, que registra e roda o comando. O erro do comando fica lá, e
 * a resposta é 200. Se a entrega falhar (Checker reiniciando num deploy, por
 * exemplo), a resposta é 503, e o Telegram manda o update de novo. O que já
 * estava registrado não roda outra vez.
 */
export async function handleWebhook(request: Request, env: WebhookEnv, deps: WebhookDeps): Promise<Response> {
	if (request.method !== 'POST') return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'POST' } });
	const secret = env.TELEGRAM_WEBHOOK_SECRET;
	if (!secret || secret.length < MIN_SECRET_LENGTH || !(await safeEqual(request.headers.get(SECRET_HEADER) ?? '', secret))) {
		return new Response('Unauthorized', { status: 401 });
	}

	const update = parseUpdate(await request.json().catch(() => null));
	if (!update) return received();
	if (!env.TELEGRAM_CHAT_ID || update.chatId !== env.TELEGRAM_CHAT_ID) {
		// O bot é de uma pessoa só. O id do chat estranho não vai para o log.
		console.warn({ message: 'update de outro chat ignorado' });
		return received();
	}
	try {
		await deps.checker.receiveUpdate(update, deps.now());
	} catch (e) {
		console.error({ message: 'entrega do update falhou', updateId: update.updateId, error: errorMessage(e) });
		return new Response('Service Unavailable', { status: 503 });
	}
	return received();
}

function received(): Response {
	return new Response(null, { status: 200 });
}
