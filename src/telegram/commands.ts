/**
 * Comandos e botões do bot. O update chega aqui já conferido pelo webhook
 * (secret e chat do dono), e as respostas vão para o mesmo chat.
 */
import { PENDING_ACTION_TTL_MS } from '../config';
import { clearPendingAction, getPendingAction, setPendingAction } from '../db/pending';
import { deleteProduct, getProduct, listProducts, setProductActive, setTargetPrice } from '../db/products';
import type { Product } from '../db/types';
import { formatBrl, parsePriceInput } from '../lib/money';
import { askForUrl, handleAddCallback, handleAddText, handleRetryAdd, startAdd } from './add';
import { type PickableCommand, parseCallbackData, pauseButton, resumeButton } from './callbacks';
import { askSizes, askSourceSizes, handleChangeSizesCallback, handleChangeSizesText } from './change-sizes';
import type { InlineButton, TelegramMessage } from './client';
import { type BotContext, type Reply, editButtons, editTextOrSend, sendAll, toList } from './context';
import { handlePanelCallback } from './panel';
import { checkProduct, loadHistories, loadProductViews, loadStatus } from './product-actions';
import { handleSizeCallback } from './size-choice';
import { type BotUpdate, type Command, parseCommand } from './update';
import { text } from './views/common';
import { listPageMessage } from './views/panel';
import {
	checkResultMessage,
	helpMessage,
	historyMessage,
	pickProductMessage,
	productStatusMessage,
	removeConfirmMessage,
} from './views/product';

export type { BotContext };

/** Limite do texto do aviso que aparece depois de tocar num botão. */
const CALLBACK_TEXT_MAX_LENGTH = 200;

/** Botões na escolha de produto. O Telegram aceita uns 100 por mensagem; acima disso, o painel do /lista tem páginas. */
const PICKER_MAX = 50;

export async function handleUpdate(update: BotUpdate, ctx: BotContext): Promise<void> {
	if (update.kind === 'callback') return handleCallback(update, ctx);
	const command = parseCommand(update.text);
	const replies = command ? await runCommand(command, ctx) : await handleText(update.text, ctx);
	await sendAll(ctx.bot, replies);
}

type Handler = (args: string[], ctx: BotContext) => Promise<Reply>;
type ProductHandler = (product: Product, args: string[], ctx: BotContext) => Promise<Reply>;

const COMMANDS: Record<string, Handler> = {
	ajuda: async () => helpMessage(),
	start: async () => helpMessage(),
	add: async (args, ctx) => (args.length === 0 ? askForUrl(ctx) : startAdd(args.join(' '), ctx)),
	lista: list,
	status: withProduct('status', status),
	historico: withProduct('historico', history),
	checar: withProduct('checar', check),
	alvo: withProduct('alvo', target),
	tamanhos: withProduct('tamanhos', (product, _args, ctx) => askSizes(product, ctx)),
	pausar: withProduct('pausar', pause),
	retomar: withProduct('retomar', resume),
	remover: withProduct('remover', async (product) => removeConfirmMessage(product)),
};

export async function runCommand(command: Command, ctx: BotContext): Promise<TelegramMessage[]> {
	console.log({ message: 'comando', command: command.name });
	// Qualquer comando encerra a pergunta que o bot estava esperando responder.
	const hadPending = await clearPendingAction(ctx.db, ctx.chatId, ctx.now);
	if (command.name === 'cancelar') return [text(hadPending ? 'Cancelado.' : 'Nada para cancelar.')];
	const handler = Object.hasOwn(COMMANDS, command.name) ? COMMANDS[command.name] : undefined;
	if (!handler) return [text(`Comando desconhecido: /${command.name}. O /ajuda mostra os comandos.`)];
	return toList(await handler(command.args, ctx));
}

/**
 * Comandos que começam pelo id do produto. Sem o id (o menu do Telegram manda
 * o comando sozinho), o bot mostra um botão por produto.
 */
function withProduct(command: PickableCommand, handler: ProductHandler): Handler {
	return async (args, ctx) => {
		if (args.length === 0) return pickProduct(command, ctx);
		const id = parseId(args[0]);
		if (id === null) return text(`Não entendi o id "${args[0]}". Mande só /${command} para escolher o produto.`);
		const product = await getProduct(ctx.db, id);
		if (!product) return text(`O produto #${id} não existe. Mande só /${command} para escolher o produto.`);
		return handler(product, args.slice(1), ctx);
	};
}

function parseId(arg: string): number | null {
	const match = /^#?(\d{1,9})$/.exec(arg);
	return match ? Number(match[1]) : null;
}

/** Quais produtos aparecem na escolha de cada comando, e a resposta quando não sobra nenhum. Sem entrada, todos. */
const PICK_FILTERS: Partial<Record<PickableCommand, { keep: (p: Product) => boolean; empty: string }>> = {
	pausar: { keep: (p) => p.active, empty: 'Nenhum produto ativo para pausar.' },
	retomar: { keep: (p) => !p.active, empty: 'Nenhum produto pausado.' },
};

async function pickProduct(command: PickableCommand, { db }: BotContext): Promise<Reply> {
	const filter = PICK_FILTERS[command];
	const products = (await listProducts(db)).filter(filter?.keep ?? (() => true));
	if (products.length === 0) return text(filter?.empty ?? 'Nenhum produto cadastrado.');
	return pickProductMessage(command, products.slice(0, PICKER_MAX), Math.max(0, products.length - PICKER_MAX));
}

/** O painel: a primeira página da lista, com um botão por produto. */
async function list(_args: string[], { db, now }: BotContext): Promise<Reply> {
	return listPageMessage(await loadProductViews(db), 0, now);
}

async function status(product: Product, _args: string[], { db, now }: BotContext): Promise<Reply> {
	const { view, alerts } = await loadStatus(db, product);
	return productStatusMessage(view, alerts, now);
}

async function history(product: Product, _args: string[], { db, now }: BotContext): Promise<Reply> {
	return historyMessage(product, await loadHistories(db, product, now));
}

async function check(product: Product, _args: string[], ctx: BotContext): Promise<Reply> {
	return checkResultMessage(product, await checkProduct(product, ctx));
}

/** Sem o valor, pergunta e espera a próxima mensagem (`handleText`). */
async function target(product: Product, args: string[], { db, chatId, now }: BotContext): Promise<Reply> {
	const value = args.join(' ');
	if (value) return (await applyTarget(db, product, value)).reply;
	await setPendingAction(db, chatId, { kind: 'target_price', productId: product.id }, now + PENDING_ACTION_TTL_MS, now);
	const current = product.targetPriceCents === null ? 'hoje sem alvo' : `hoje ${formatBrl(product.targetPriceCents)}`;
	return text(`Qual o preço-alvo de #${product.id} ${product.name} (${current})? Mande o valor, como 189,90, ou off para tirar.`);
}

const REMOVE_TARGET = /^(off|nenhum|tirar|remover)$/i;

async function applyTarget(db: D1Database, product: Product, value: string): Promise<{ ok: boolean; reply: TelegramMessage }> {
	const label = `#${product.id} ${product.name}`;
	if (REMOVE_TARGET.test(value)) {
		await setTargetPrice(db, product.id, null);
		return { ok: true, reply: text(`Preço-alvo de ${label} removido.`) };
	}
	const cents = parsePriceInput(value);
	if (cents === null || cents === 0) return { ok: false, reply: text(`Preço inválido: ${value}. Exemplos: 189,90, 189 ou R$ 1.189,90.`) };
	await setTargetPrice(db, product.id, cents);
	return { ok: true, reply: text(`Preço-alvo de ${label}: ${formatBrl(cents)}. Vale a partir da próxima checagem.`) };
}

/**
 * Texto sem comando: é a resposta à pergunta que o bot fez, se houver uma
 * ainda válida. Resposta inválida mantém a pergunta, para tentar de novo.
 */
/** Link com http(s) no texto: colado sozinho ou compartilhado pelo app da loja, no meio de uma frase. */
const PASTED_LINK = /https?:\/\/\S+/i;

async function handleText(message: string, ctx: BotContext): Promise<TelegramMessage[]> {
	const { db, chatId, now } = ctx;
	const pending = await getPendingAction(db, chatId, now);
	// Link fora de um /add vira um /add com ele. Encerra a pergunta pendente, como qualquer comando.
	if (PASTED_LINK.test(message) && pending?.kind !== 'add_url') return runCommand({ name: 'add', args: [message.trim()] }, ctx);
	if (!pending) return [text('Não entendi. O /ajuda mostra os comandos.')];
	if (pending.kind === 'change_sizes') return [await handleChangeSizesText(message, pending, ctx)];
	if (pending.kind !== 'target_price') return toList(await handleAddText(message, pending, ctx));
	const product = await getProduct(db, pending.productId);
	if (!product) {
		await clearPendingAction(db, chatId, now);
		return [text('Esse produto não existe mais.')];
	}
	const value = message.trim();
	if (!value) return [text('Mande o preço-alvo em texto, como 189,90, ou /cancelar para desistir.')];
	const { ok, reply } = await applyTarget(db, product, value);
	if (!ok) return [text(`Preço inválido: ${value}. Mande de novo, como 189,90, ou /cancelar para desistir.`)];
	await clearPendingAction(db, chatId, now);
	return [reply];
}

async function pause(product: Product, _args: string[], { db, now }: BotContext): Promise<Reply> {
	const label = `#${product.id} ${product.name}`;
	if (!product.active) return text(`${label} já está pausado.`);
	await setProductActive(db, product.id, false, now);
	return text(`Pausado: ${label}. Para voltar, /retomar ${product.id}.`);
}

async function resume(product: Product, _args: string[], { db, now }: BotContext): Promise<Reply> {
	const label = `#${product.id} ${product.name}`;
	if (product.active) return text(`${label} já está ativo.`);
	await setProductActive(db, product.id, true, now);
	return text(`Retomado: ${label}. As fontes entram na fila agora.`);
}

async function handleCallback(update: Extract<BotUpdate, { kind: 'callback' }>, ctx: BotContext): Promise<void> {
	const { db, bot, now } = ctx;
	const answer = (message?: string) => bot.answerCallback(update.callbackId, message?.slice(0, CALLBACK_TEXT_MAX_LENGTH));
	const action = parseCallbackData(update.data);
	console.log({ message: 'botão', action: action?.action ?? 'desconhecido' });
	if (!action) return answer('Esse botão não faz nada.');
	if (action.action === 'add') return handleAddCallback(update, action, ctx, answer);
	if (action.action === 'retry_add') return handleRetryAdd(update, ctx, answer);
	if (action.action === 'change') return handleChangeSizesCallback(update, action, ctx, answer);
	if (action.action === 'size' || action.action === 'keep') return handleSizeCallback(update, action, ctx, answer);
	if (action.action === 'panel' || action.action === 'panel_list') return handlePanelCallback(update, action, ctx, answer);

	if (action.action === 'dismiss') {
		await editButtons(bot, update.messageId, []);
		return answer('Nada mudou.');
	}

	if (action.action === 'change_sizes') {
		// Sem os botões, a mesma pergunta não abre duas vezes.
		await editButtons(bot, update.messageId, []);
		await answer();
		return sendAll(bot, [await askSourceSizes(action.sourceId, ctx)]);
	}

	if (action.action === 'command') {
		// Responde ao toque antes: o /checar leva uns segundos, e o botão ficaria girando.
		await answer();
		await sendAll(bot, await runCommand({ name: action.command, args: [String(action.productId)] }, ctx));
		return;
	}

	if (action.action === 'cancel') {
		const product = action.productId === undefined ? null : await getProduct(db, action.productId);
		const html = product ? `Remoção de #${product.id} ${product.name} cancelada.` : 'Remoção cancelada.';
		await editTextOrSend(bot, update.messageId, text(html));
		return answer();
	}

	const product = await getProduct(db, action.productId);
	if (!product) return answer('Esse produto não existe mais.');

	switch (action.action) {
		case 'pause':
			if (product.active) await setProductActive(db, product.id, false, now);
			await editButtons(bot, update.messageId, swapButton(update.buttons, update.data, resumeButton(product.id)));
			return answer(`Pausado: ${product.name}`);
		case 'resume':
			if (!product.active) await setProductActive(db, product.id, true, now);
			await editButtons(bot, update.messageId, swapButton(update.buttons, update.data, pauseButton(product.id)));
			return answer(`Retomado: ${product.name}`);
		case 'remove':
			await deleteProduct(db, product.id);
			await editTextOrSend(bot, update.messageId, text(`Removido: #${product.id} ${product.name}.`));
			return answer();
	}
}

/** Troca o botão tocado por outro e mantém os demais (o "Abrir na loja", por exemplo). */
function swapButton(buttons: InlineButton[][], data: string, replacement: InlineButton): InlineButton[][] {
	return buttons.map((row) => row.map((b) => ('callbackData' in b && b.callbackData === data ? replacement : b)));
}
