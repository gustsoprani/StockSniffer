/**
 * Um update que o webhook já conferiu (secret e chat do dono). Roda no Checker,
 * que tem 30 s de CPU: no Worker, com 10 ms, um corte no meio apagaria o
 * comando sem resposta.
 */
import { claimUpdate } from '../db/telegram-updates';
import { errorMessage } from '../lib/error';
import { handleUpdate } from './commands';
import type { BotContext } from './context';
import type { BotUpdate } from './update';
import { text } from './views/common';

/** Roda o comando uma vez só. O erro dele vai para o log e para o chat, e não sobe: com erro, o Telegram mandaria o update de novo. */
export async function receiveUpdate(update: BotUpdate, ctx: BotContext): Promise<void> {
	if (!(await firstDelivery(ctx.db, update.updateId, ctx.now))) {
		console.log({ message: 'update repetido ignorado', updateId: update.updateId });
		return;
	}
	try {
		await handleUpdate(update, ctx);
	} catch (e) {
		const message = errorMessage(e);
		console.error({ message: 'comando falhou', error: message });
		await ctx.bot.send(text(`Deu erro ao processar: ${message}`)).catch(() => {});
	}
}

/**
 * Marca o update como recebido e diz se é a primeira vez. Se o D1 falhar aqui,
 * processa assim mesmo: um comando repetido incomoda menos que um perdido.
 */
async function firstDelivery(db: D1Database, updateId: number, now: number): Promise<boolean> {
	try {
		return await claimUpdate(db, updateId, now);
	} catch (e) {
		console.error({ message: 'registro do update falhou', updateId, error: errorMessage(e) });
		return true;
	}
}
