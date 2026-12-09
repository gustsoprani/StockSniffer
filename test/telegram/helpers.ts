import type { InlineButton, TelegramBot, TelegramMessage } from '../../src/telegram/client';
import type { BotUpdate } from '../../src/telegram/update';

/** Bot falso: guarda as mensagens, as respostas aos cliques e as trocas de botões. */
export function fakeBot() {
	const sent: TelegramMessage[] = [];
	const answers: Array<{ callbackId: string; text?: string }> = [];
	const edits: Array<{ messageId: number; buttons: InlineButton[][] }> = [];
	const bot: TelegramBot = {
		send: async (message) => {
			sent.push(message);
		},
		answerCallback: async (callbackId, text) => {
			answers.push({ callbackId, text });
		},
		editButtons: async (messageId, buttons) => {
			edits.push({ messageId, buttons });
		},
	};
	return { bot, sent, answers, edits };
}

/** O chat dos testes: o vitest.config.mts põe TELEGRAM_CHAT_ID = '0'. */
export const CHAT_ID = '0';

export function messageUpdate(text: string): BotUpdate {
	return { kind: 'message', chatId: CHAT_ID, messageId: 1, text };
}

export function callbackUpdate(data: string, buttons: InlineButton[][] = []): BotUpdate {
	return { kind: 'callback', chatId: CHAT_ID, messageId: 50, callbackId: 'clique-1', data, buttons };
}
