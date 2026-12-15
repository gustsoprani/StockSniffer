/**
 * Leitura dos updates que o Telegram manda ao webhook. Só os campos que o bot
 * usa; o resto do objeto é ignorado. Funções puras.
 */
import type { InlineButton } from './client';

/** O `updateId` é o número que o Telegram dá a cada update; o webhook usa para não processar o mesmo duas vezes. */
export type BotUpdate =
	| { kind: 'message'; updateId: number; chatId: string; messageId: number; text: string }
	| {
			kind: 'callback';
			updateId: number;
			chatId: string;
			messageId: number;
			callbackId: string;
			data: string;
			/** Os botões da mensagem tocada, para trocar um deles sem montar os outros de novo. */
			buttons: InlineButton[][];
	  };

/** null para o que o bot não trata: outros tipos de update ou um objeto fora do formato. */
export function parseUpdate(body: unknown): BotUpdate | null {
	if (!isObject(body) || typeof body.update_id !== 'number') return null;
	const updateId = body.update_id;

	const message = body.message;
	if (isObject(message)) {
		const chatId = readChatId(message);
		if (chatId === null || typeof message.message_id !== 'number') return null;
		// Foto, figurinha e afins chegam sem texto; o bot responde que não entendeu.
		const text = typeof message.text === 'string' ? message.text : '';
		return { kind: 'message', updateId, chatId, messageId: message.message_id, text };
	}

	const callback = body.callback_query;
	if (isObject(callback)) {
		// Sem a mensagem (antiga demais), não dá para saber o chat; o clique é ignorado.
		const source = callback.message;
		if (!isObject(source) || typeof source.message_id !== 'number') return null;
		const chatId = readChatId(source);
		if (chatId === null || typeof callback.id !== 'string') return null;
		return {
			kind: 'callback',
			updateId,
			chatId,
			messageId: source.message_id,
			callbackId: callback.id,
			data: typeof callback.data === 'string' ? callback.data : '',
			buttons: readButtons(source.reply_markup),
		};
	}

	return null;
}

export interface Command {
	/** Sem a barra, em minúsculas e sem acento: `/Histórico` vira `historico`. */
	name: string;
	args: string[];
}

/** null quando o texto não começa com um comando. */
export function parseCommand(text: string): Command | null {
	// O `@nome_do_bot` só aparece em grupo, mas não custa aceitar.
	const match = /^\/([\p{L}_]+)(?:@\w+)?(?:\s+(.*))?$/su.exec(text.trim());
	if (!match) return null;
	const name = match[1].normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
	const args = match[2]?.trim().split(/\s+/) ?? [];
	return { name, args };
}

function isObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readChatId(message: Record<string, unknown>): string | null {
	const chat = message.chat;
	if (!isObject(chat) || (typeof chat.id !== 'number' && typeof chat.id !== 'string')) return null;
	return String(chat.id);
}

function readButtons(markup: unknown): InlineButton[][] {
	if (!isObject(markup) || !Array.isArray(markup.inline_keyboard)) return [];
	return markup.inline_keyboard.filter(Array.isArray).map((row: unknown[]) =>
		row.filter(isObject).flatMap((b): InlineButton[] => {
			if (typeof b.text !== 'string') return [];
			if (typeof b.url === 'string') return [{ text: b.text, url: b.url }];
			if (typeof b.callback_data === 'string') return [{ text: b.text, callbackData: b.callback_data }];
			return [];
		}),
	);
}
