/**
 * Chamadas ao Bot API do Telegram: mensagens para o dono do bot e as respostas
 * do webhook. Não passa pelo `fetchPage`, que é só para as lojas.
 */
import { TELEGRAM_TIMEOUT_MS } from '../config';
import { MENU, type MenuCommand } from './menu';

/** `style: 'danger'` deixa o botão vermelho. Só para o toque que apaga algo e não tem volta. */
export type InlineButton = { text: string; url: string } | { text: string; callbackData: string; style?: 'danger' };

export interface TelegramMessage {
	/** Texto no HTML do Telegram (`parse_mode: HTML`): só algumas tags, e `&`, `<` e `>` escapados. */
	html: string;
	/**
	 * A mesma mensagem com tabela, no formato rico do Telegram: outro conjunto de
	 * tags, começando por um `<p>`. Se o Telegram recusar, vai o `html`.
	 */
	richHtml?: string;
	/** Linhas de botões abaixo da mensagem. */
	buttons?: InlineButton[][];
	/**
	 * Foto acima do texto, por link: o Telegram baixa a imagem. Se ele não
	 * conseguir, ou se o texto não couber numa legenda, a mensagem sai só com o texto.
	 */
	photoUrl?: string;
	/**
	 * Foto como prévia de link, grande e acima do texto. Diferente da `photoUrl`,
	 * a mensagem continua sendo de texto, e por isso dá para editar no lugar (o
	 * painel do /lista). Se o Telegram não montar a prévia, fica só o texto.
	 */
	previewUrl?: string;
	/**
	 * Abre o campo de resposta no celular, com este texto de exemplo (até 64
	 * caracteres). Para perguntas sem botões: o Telegram aceita um ou outro.
	 */
	replyPlaceholder?: string;
	/** Chega sem som nem vibração (`disable_notification`). */
	silent?: boolean;
}

/** Manda uma mensagem para o dono do bot. Lança TelegramError se ela não sair. */
export type Notifier = (message: TelegramMessage) => Promise<void>;

/** A mensagem não saiu. O texto nunca traz a URL da API, porque ela contém o token. */
export class TelegramError extends Error {
	constructor(
		message: string,
		/** Status HTTP, quando o Telegram respondeu. */
		readonly status?: number,
		/** Espera pedida pelo Telegram no limite de envio (429, `parameters.retry_after`), em ms. */
		readonly retryAfterMs?: number,
	) {
		super(message);
		this.name = 'TelegramError';
	}
}

const API_BASE = 'https://api.telegram.org';

/** Limite da legenda de uma foto. O Telegram conta o texto sem as tags, então medir o HTML é uma conta que sobra. */
export const CAPTION_MAX_LENGTH = 1024;

/** O teste local usa o mesmo chat da produção. Sem a marca, um aviso do banco local passaria por um de verdade. */
const TEST_MARK = '[teste] ';

function withMark<T extends { html: string; richHtml?: string }>(message: T, { testing }: TelegramConfig): T {
	if (!testing) return message;
	const { html, richHtml } = message;
	// No formato rico, texto fora de um parágrafo viraria um bloco à parte: a marca entra no primeiro.
	return { ...message, html: `${TEST_MARK}${html}`, ...(richHtml && { richHtml: richHtml.replace(/^<p>/, `<p>${TEST_MARK}`) }) };
}

interface TelegramConfig {
	token: string;
	chatId: string;
	/** Robô de teste: as mensagens começam com TEST_MARK. */
	testing?: boolean;
	/** Os testes trocam o fetch e o tempo máximo. */
	fetcher?: typeof fetch;
	timeoutMs?: number;
}

export function telegramNotifier(config: TelegramConfig): Notifier {
	const { chatId } = config;
	return async (original) => {
		const message = withMark(original, config);
		const markup = replyMarkup(message);
		const silent = message.silent && { disable_notification: true };
		if (message.photoUrl && message.html.length <= CAPTION_MAX_LENGTH) {
			try {
				await callApi(config, 'sendPhoto', {
					chat_id: chatId,
					photo: message.photoUrl,
					caption: message.html,
					parse_mode: 'HTML',
					...markup,
					...silent,
				});
				return;
			} catch (e) {
				// Na foto, o 400 quase sempre é o Telegram sem conseguir baixar a imagem ou sem aceitar o formato.
				// Outros erros (rede, token, limite de envio) também derrubariam o texto, então sobem direto.
				if (!(e instanceof TelegramError && e.status === 400)) throw e;
				console.warn({ message: 'foto recusada pelo Telegram', photoUrl: message.photoUrl, error: e.message });
			}
		}
		await richOrText(
			message,
			(rich) => callApi(config, 'sendRichMessage', { chat_id: chatId, ...rich, ...markup, ...silent }),
			(text) => callApi(config, 'sendMessage', { chat_id: chatId, ...text, ...markup, ...silent }),
		);
	};
}

/**
 * Com `richHtml`, tenta o formato rico; sem ele, ou se o Telegram o recusar
 * (400), manda o texto. Outros erros derrubariam o texto também e sobem direto.
 */
async function richOrText(
	message: TelegramMessage,
	sendRich: (content: Record<string, unknown>) => Promise<void>,
	sendText: (content: Record<string, unknown>) => Promise<void>,
): Promise<void> {
	if (message.richHtml) {
		try {
			// Sem a detecção, um nome de peça com cara de link ou de @usuário fica como texto.
			return await sendRich({ rich_message: { html: message.richHtml, skip_entity_detection: true } });
		} catch (e) {
			if (!(e instanceof TelegramError && e.status === 400) || isNotModified(e)) throw e;
			console.warn({ message: 'formato rico recusado pelo Telegram', error: e.message });
		}
	}
	await sendText({ text: message.html, parse_mode: 'HTML', link_preview_options: linkPreview(message) });
}

/** Sem `previewUrl`, nenhuma prévia: os links do texto (a URL da loja no aviso de página desconhecida) não viram cartão. */
function linkPreview({ previewUrl }: Pick<TelegramMessage, 'previewUrl'>) {
	return previewUrl ? { url: previewUrl, prefer_large_media: true, show_above_text: true } : { is_disabled: true };
}

/** A edição pedida não muda nada (o Atualizar do painel sem novidade). O Telegram responde 400, mas não é erro. */
function isNotModified(e: unknown): boolean {
	return e instanceof TelegramError && e.status === 400 && e.message.includes('message is not modified');
}

/** O que o Telegram diz do webhook (`getWebhookInfo`). */
export interface WebhookInfo {
	/** Vazio quando não há webhook configurado. */
	url: string;
	/** Atualizações esperando entrega. */
	pendingUpdateCount: number;
	/** Último erro de entrega ao webhook, em milissegundos (o Telegram manda em segundos). */
	lastErrorAt: number | null;
	lastErrorMessage: string | null;
}

interface WebhookInfoResult {
	url?: string;
	pending_update_count?: number;
	last_error_date?: number;
	last_error_message?: string;
}

export async function getWebhookInfo(config: TelegramConfig): Promise<WebhookInfo> {
	const result = await callApi<WebhookInfoResult>(config, 'getWebhookInfo', {});
	return {
		url: result?.url ?? '',
		pendingUpdateCount: result?.pending_update_count ?? 0,
		lastErrorAt: result?.last_error_date === undefined ? null : result.last_error_date * 1000,
		lastErrorMessage: result?.last_error_message ?? null,
	};
}

/** Troca o menu de comandos que o Telegram abre com a "/". Mandar a mesma lista de novo não muda nada. */
export async function setMyCommands(config: TelegramConfig, commands: readonly MenuCommand[]): Promise<void> {
	await callApi(config, 'setMyCommands', { commands });
}

/** O que o webhook usa do Bot API, sempre no chat do dono. */
export interface TelegramBot {
	send: Notifier;
	/** Responde ao clique num botão. Sem resposta, o Telegram deixa o botão carregando. O texto aparece como um aviso rápido. */
	answerCallback(callbackQueryId: string, text?: string): Promise<void>;
	/** Troca os botões de uma mensagem já enviada. Lista vazia tira todos. */
	editButtons(messageId: number, buttons: InlineButton[][]): Promise<void>;
	/**
	 * Troca o texto de uma mensagem já enviada (só de texto, não de foto). Sem
	 * `buttons`, ela fica sem botões. Editar para o mesmo conteúdo não é erro.
	 */
	editText(messageId: number, message: Omit<TelegramMessage, 'photoUrl'>): Promise<void>;
}

export function telegramBot(config: TelegramConfig): TelegramBot {
	return {
		send: telegramNotifier(config),
		answerCallback: (callbackQueryId, text) =>
			callApi(config, 'answerCallbackQuery', { callback_query_id: callbackQueryId, ...(text && { text }) }),
		editButtons: (messageId, buttons) =>
			callApi(config, 'editMessageReplyMarkup', { chat_id: config.chatId, message_id: messageId, reply_markup: inlineKeyboard(buttons) }),
		editText: (messageId, message) => {
			const edit = (content: Record<string, unknown>) =>
				callApi(config, 'editMessageText', {
					chat_id: config.chatId,
					message_id: messageId,
					...content,
					reply_markup: inlineKeyboard(message.buttons ?? []),
				});
			return richOrText(withMark(message, config), edit, edit).catch((e: unknown) => {
				if (!isNotModified(e)) throw e;
			});
		},
	};
}

type ApiMethod =
	| 'sendMessage'
	| 'sendRichMessage'
	| 'sendPhoto'
	| 'answerCallbackQuery'
	| 'editMessageReplyMarkup'
	| 'editMessageText'
	| 'getWebhookInfo'
	| 'setMyCommands';

/** Chama um método do Bot API e devolve o `result` da resposta. */
async function callApi<T = void>(
	{ token, fetcher = fetch, timeoutMs = TELEGRAM_TIMEOUT_MS }: TelegramConfig,
	method: ApiMethod,
	body: Record<string, unknown>,
): Promise<T> {
	// Mesmo cuidado do fetchPage: um timer que dá para cancelar, senão o evento do Durable Object espera por ele.
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), timeoutMs);
	try {
		let response: Response;
		try {
			response = await fetcher(`${API_BASE}/bot${token}/${method}`, {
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
		const result = await response
			.json<{ ok?: boolean; description?: string; result?: T; parameters?: { retry_after?: unknown } }>()
			.catch(() => null);
		if (!response.ok || result?.ok !== true) {
			const retryAfter = result?.parameters?.retry_after;
			throw new TelegramError(
				`o Telegram recusou a mensagem (HTTP ${response.status}): ${result?.description ?? 'sem descrição'}`,
				response.status,
				typeof retryAfter === 'number' && retryAfter > 0 ? retryAfter * 1000 : undefined,
			);
		}
		return result.result as T;
	} finally {
		clearTimeout(timer);
	}
}

function replyMarkup({ buttons, replyPlaceholder }: TelegramMessage) {
	if (buttons) return { reply_markup: inlineKeyboard(buttons) };
	return replyPlaceholder && { reply_markup: { force_reply: true, input_field_placeholder: replyPlaceholder } };
}

function inlineKeyboard(buttons: InlineButton[][]) {
	return { inline_keyboard: buttons.map((row) => row.map(toApiButton)) };
}

function toApiButton(button: InlineButton) {
	if ('url' in button) return { text: button.text, url: button.url };
	return { text: button.text, callback_data: button.callbackData, ...(button.style && { style: button.style }) };
}

type TelegramEnv = { TELEGRAM_TOKEN?: string; TELEGRAM_CHAT_ID?: string; DEV_ROUTES?: string };

/** Notificador com os secrets do Worker. Sem eles, cada envio falha com um erro que diz o que falta. */
export function notifierFromEnv(env: TelegramEnv): Notifier {
	return botFromEnv(env).send;
}

/** O webhook, consultado com os secrets do Worker. Sem eles, falha com um erro que diz o que falta. */
export async function webhookInfoFromEnv(env: TelegramEnv): Promise<WebhookInfo> {
	return getWebhookInfo(requireConfig(env));
}

/** Põe o MENU no Telegram, com os secrets do Worker. */
export async function updateMenuFromEnv(env: TelegramEnv): Promise<void> {
	await setMyCommands(requireConfig(env), MENU);
}

function requireConfig({ TELEGRAM_TOKEN: token, TELEGRAM_CHAT_ID: chatId }: TelegramEnv): TelegramConfig {
	if (!token || !chatId) throw new TelegramError('TELEGRAM_TOKEN ou TELEGRAM_CHAT_ID não configurado');
	return { token, chatId };
}

/** Bot com os secrets do Worker. Sem eles, cada chamada falha com um erro que diz o que falta. */
export function botFromEnv(env: TelegramEnv): TelegramBot {
	const { TELEGRAM_TOKEN: token, TELEGRAM_CHAT_ID: chatId } = env;
	if (!token || !chatId) {
		const missing = async () => {
			throw new TelegramError('TELEGRAM_TOKEN ou TELEGRAM_CHAT_ID não configurado');
		};
		return { send: missing, answerCallback: missing, editButtons: missing, editText: missing };
	}
	return telegramBot({ token, chatId, testing: env.DEV_ROUTES === '1' });
}
