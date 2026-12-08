/**
 * Envio de mensagens pelo Bot API do Telegram. Não passa pelo `fetchPage`,
 * que é só para as lojas.
 */
import { TELEGRAM_TIMEOUT_MS } from '../config';

export type InlineButton = { text: string; url: string } | { text: string; callbackData: string };

export interface TelegramMessage {
	/** Texto no HTML do Telegram (`parse_mode: HTML`): só algumas tags, e `&`, `<` e `>` escapados. */
	html: string;
	/** Linhas de botões abaixo da mensagem. */
	buttons?: InlineButton[][];
}

/** Manda uma mensagem para o dono do bot. Lança TelegramError se ela não sair. */
export type Notifier = (message: TelegramMessage) => Promise<void>;

/** A mensagem não saiu. O texto nunca traz a URL da API, porque ela contém o token. */
export class TelegramError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'TelegramError';
	}
}

const API_BASE = 'https://api.telegram.org';

interface TelegramConfig {
	token: string;
	chatId: string;
	/** Os testes trocam o fetch e o tempo máximo. */
	fetcher?: typeof fetch;
	timeoutMs?: number;
}

export function telegramNotifier({ token, chatId, fetcher = fetch, timeoutMs = TELEGRAM_TIMEOUT_MS }: TelegramConfig): Notifier {
	return async (message) => {
		const body = {
			chat_id: chatId,
			text: message.html,
			parse_mode: 'HTML',
			link_preview_options: { is_disabled: true },
			...(message.buttons && { reply_markup: { inline_keyboard: message.buttons.map((row) => row.map(toApiButton)) } }),
		};
		// Mesmo cuidado do fetchPage: um timer que dá para cancelar, senão o evento do Durable Object espera por ele.
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), timeoutMs);
		try {
			let response: Response;
			try {
				response = await fetcher(`${API_BASE}/bot${token}/sendMessage`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(body),
					signal: controller.signal,
				});
			} catch {
				// A mensagem do erro original pode trazer a URL, e com ela o token.
				throw new TelegramError(
					controller.signal.aborted ? `o Telegram não respondeu em ${timeoutMs} ms` : 'falha de rede ao falar com o Telegram',
				);
			}
			const result = await response.json<{ ok?: boolean; description?: string }>().catch(() => null);
			if (!response.ok || result?.ok !== true) {
				throw new TelegramError(`o Telegram recusou a mensagem (HTTP ${response.status}): ${result?.description ?? 'sem descrição'}`);
			}
		} finally {
			clearTimeout(timer);
		}
	};
}

function toApiButton(button: InlineButton) {
	return 'url' in button ? { text: button.text, url: button.url } : { text: button.text, callback_data: button.callbackData };
}

/** Notificador com os secrets do Worker. Sem eles, cada envio falha com um erro que diz o que falta. */
export function notifierFromEnv(env: { TELEGRAM_TOKEN?: string; TELEGRAM_CHAT_ID?: string }): Notifier {
	const { TELEGRAM_TOKEN: token, TELEGRAM_CHAT_ID: chatId } = env;
	if (!token || !chatId) {
		return async () => {
			throw new TelegramError('TELEGRAM_TOKEN ou TELEGRAM_CHAT_ID não configurado');
		};
	}
	return telegramNotifier({ token, chatId });
}
