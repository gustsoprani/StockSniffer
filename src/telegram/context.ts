/** O que os comandos e o fluxo do /add recebem, e as ajudas de resposta que os dois usam. */
import type { CheckerApi } from '../scheduler/checker';
import type { InlineButton, TelegramBot, TelegramMessage } from './client';

export interface BotContext {
	db: D1Database;
	bot: TelegramBot;
	/**
	 * O /checar e a prévia do /add passam pelo Durable Object, como o Cron: o
	 * parse da página não cabe nos 10 ms de CPU do Worker.
	 */
	checker: Pick<CheckerApi, 'checkOne' | 'preview'>;
	/** Chat do dono. Chave da pergunta que o bot espera responder (`pending_actions`). */
	chatId: string;
	now: number;
	/** Sorteio da variação da próxima checagem no cadastro. Padrão: Math.random. */
	random?: () => number;
}

export type Reply = TelegramMessage | TelegramMessage[];

export function toList(reply: Reply): TelegramMessage[] {
	return Array.isArray(reply) ? reply : [reply];
}

export async function sendAll(bot: TelegramBot, replies: readonly TelegramMessage[]): Promise<void> {
	for (const reply of replies) await bot.send(reply);
}

/**
 * Trocar os botões é só acabamento: se falhar (mensagem antiga demais, ou já
 * com esses botões), a ação já foi feita e o aviso do clique sai do mesmo jeito.
 */
export async function editButtons(bot: TelegramBot, messageId: number, buttons: InlineButton[][]): Promise<void> {
	try {
		await bot.editButtons(messageId, buttons);
	} catch (e) {
		console.warn({ message: 'não deu para trocar os botões', messageId, error: errorMessage(e) });
	}
}

/** A mensagem dos botões passa a dizer o que aconteceu; se não der para editar, o texto vai numa mensagem nova. */
export async function editTextOrSend(bot: TelegramBot, messageId: number, message: TelegramMessage): Promise<void> {
	try {
		await bot.editText(messageId, message);
	} catch (e) {
		console.warn({ message: 'não deu para editar a mensagem', messageId, error: errorMessage(e) });
		await bot.send(message);
	}
}

export function errorMessage(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}
