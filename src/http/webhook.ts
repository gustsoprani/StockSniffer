/**
 * Rota do webhook do Telegram: POST /telegram/webhook. O Telegram manda cada
 * mensagem e cada clique em botão para cá, com o header do secret registrado
 * no setWebhook.
 */
import type { CheckerApi } from '../scheduler/checker';
import type { TelegramBot } from '../telegram/client';
import { handleUpdate } from '../telegram/commands';
import { parseUpdate } from '../telegram/update';
import { text } from '../telegram/views';
import { MIN_SECRET_LENGTH, safeEqual } from './auth';

export const WEBHOOK_PATH = '/telegram/webhook';

const SECRET_HEADER = 'X-Telegram-Bot-Api-Secret-Token';

export interface WebhookEnv {
	DB: D1Database;
	TELEGRAM_CHAT_ID?: string;
	// Opcional para o Worker subir sem ele; sem o secret, a rota recusa tudo.
	TELEGRAM_WEBHOOK_SECRET?: string;
}

export interface WebhookDeps {
	checker: Pick<CheckerApi, 'checkOne' | 'preview'>;
	now: () => number;
	bot: TelegramBot;
}

/**
 * Sem o secret certo, 401. Com ele, responde 200 mesmo quando algo dá errado:
 * com outro status, o Telegram manda o mesmo update de novo, e o comando
 * rodaria outra vez. O erro vai para o log e para o chat.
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
		await handleUpdate(update, { db: env.DB, bot: deps.bot, checker: deps.checker, chatId: update.chatId, now: deps.now() });
	} catch (e) {
		const message = e instanceof Error ? e.message : String(e);
		console.error({ message: 'comando falhou', error: message });
		await deps.bot.send(text(`Deu erro ao processar: ${message}`)).catch(() => {});
	}
	return received();
}

function received(): Response {
	return new Response(null, { status: 200 });
}
