/**
 * Comandos e botões do bot. O update chega aqui já conferido pelo webhook
 * (secret e chat do dono), e as respostas vão para o mesmo chat.
 */
import { RESERVATION_MS } from '../config';
import { listActiveAlertTypes } from '../db/alerts';
import { deleteProduct, getProduct, listProducts, setProductActive, setTargetPrice } from '../db/products';
import { getPriceHistory, listRecentSnapshots } from '../db/snapshots';
import { type SourceWithStore, listSourcesWithStore, postponeSources } from '../db/sources';
import type { Product } from '../db/types';
import { formatBrl, parseBrl } from '../lib/money';
import type { CheckerApi } from '../scheduler/checker';
import { parseCallbackData, pauseButton, resumeButton } from './callbacks';
import type { InlineButton, TelegramBot, TelegramMessage } from './client';
import { type BotUpdate, type Command, parseCommand } from './update';
import {
	type ProductView,
	type SourceCheck,
	checkResultMessage,
	helpMessage,
	historyMessage,
	productListMessages,
	productStatusMessage,
	removeConfirmMessage,
	text,
} from './views';

export interface BotContext {
	db: D1Database;
	bot: TelegramBot;
	/** O /checar passa pelo Durable Object, como o Cron: o parse da página não cabe nos 10 ms de CPU do Worker. */
	checker: Pick<CheckerApi, 'checkOne'>;
	now: number;
}

/** Registros por fonte no /historico. */
const HISTORY_LIMIT = 10;

/** Limite do texto do aviso que aparece depois de tocar num botão. */
const CALLBACK_TEXT_MAX_LENGTH = 200;

export async function handleUpdate(update: BotUpdate, ctx: BotContext): Promise<void> {
	if (update.kind === 'callback') return handleCallback(update, ctx);
	const command = parseCommand(update.text);
	const replies = command ? await runCommand(command, ctx) : [text('Não entendi. O /ajuda mostra os comandos.')];
	for (const reply of replies) await ctx.bot.send(reply);
}

type Reply = TelegramMessage | TelegramMessage[];
type Handler = (args: string[], ctx: BotContext) => Promise<Reply>;
type ProductHandler = (product: Product, args: string[], ctx: BotContext) => Promise<Reply>;

const COMMANDS: Record<string, Handler> = {
	ajuda: async () => helpMessage(),
	start: async () => helpMessage(),
	lista: list,
	status: withProduct('/status 1', status),
	historico: withProduct('/historico 1', history),
	checar: withProduct('/checar 1', check),
	alvo: withProduct('/alvo 1 189,90', target),
	pausar: withProduct('/pausar 1', pause),
	retomar: withProduct('/retomar 1', resume),
	remover: withProduct('/remover 1', async (product) => removeConfirmMessage(product)),
};

export async function runCommand(command: Command, ctx: BotContext): Promise<TelegramMessage[]> {
	const handler = Object.hasOwn(COMMANDS, command.name) ? COMMANDS[command.name] : undefined;
	if (!handler) return [text(`Comando desconhecido: /${command.name}. O /ajuda mostra os comandos.`)];
	console.log({ message: 'comando', command: command.name });
	const reply = await handler(command.args, ctx);
	return Array.isArray(reply) ? reply : [reply];
}

/** Comandos que começam pelo id do produto. */
function withProduct(example: string, handler: ProductHandler): Handler {
	return async (args, ctx) => {
		const id = parseId(args[0]);
		if (id === null) return text(`Faltou o id do produto. Exemplo: ${example}. O /lista mostra os ids.`);
		const product = await getProduct(ctx.db, id);
		if (!product) return text(`O produto #${id} não existe. O /lista mostra os ids.`);
		return handler(product, args.slice(1), ctx);
	};
}

function parseId(arg: string | undefined): number | null {
	const match = arg === undefined ? null : /^#?(\d{1,9})$/.exec(arg);
	return match ? Number(match[1]) : null;
}

async function list(_args: string[], { db, now }: BotContext): Promise<Reply> {
	const [products, sources] = await Promise.all([listProducts(db), listSourcesWithStore(db)]);
	const byProduct = Map.groupBy(sources, (s) => s.productId);
	const views: ProductView[] = products.map((product) => ({ product, sources: byProduct.get(product.id) ?? [] }));
	return productListMessages(views, now);
}

async function status(product: Product, _args: string[], { db, now }: BotContext): Promise<Reply> {
	const sources = await listSourcesWithStore(db, product.id);
	const alerts = await Promise.all(sources.map(async (s) => [s.id, await listActiveAlertTypes(db, 'source', s.id)] as const));
	return productStatusMessage({ product, sources }, new Map(alerts), now);
}

async function history(product: Product, _args: string[], { db }: BotContext): Promise<Reply> {
	const sources = await listSourcesWithStore(db, product.id);
	const histories = await Promise.all(
		sources.map(async (source) => {
			const [snapshots, lowest] = await Promise.all([listRecentSnapshots(db, source.id, HISTORY_LIMIT), getPriceHistory(db, source.id)]);
			return { source, snapshots, lowest };
		}),
	);
	return historyMessage(product, histories);
}

/**
 * Checa as fontes ativas do produto agora, uma de cada vez. Os alertas saem
 * como numa checagem do Cron. Fonte de loja fechada fica de fora: a página
 * daria a de bloqueio, e quem cuida da loja fechada é a checagem da home.
 */
async function check(product: Product, _args: string[], { db, checker, now }: BotContext): Promise<Reply> {
	const sources = (await listSourcesWithStore(db, product.id)).filter((s) => s.active);
	const open = sources.filter((s) => s.store.status === 'open');
	await postponeSources(
		db,
		open.map((s) => s.id),
		now + RESERVATION_MS,
	);
	const checks: SourceCheck[] = [];
	for (const source of sources) {
		checks.push(await checkNow(source, checker, now));
	}
	return checkResultMessage(product, checks);
}

async function checkNow(source: SourceWithStore, checker: BotContext['checker'], now: number): Promise<SourceCheck> {
	if (source.store.status === 'closed') return { source, skipped: 'store_closed' };
	try {
		return { source, report: await checker.checkOne(source.id, now) };
	} catch (e) {
		return { source, error: errorMessage(e) };
	}
}

const REMOVE_TARGET = /^(off|nenhum|tirar|remover)$/i;

async function target(product: Product, args: string[], { db }: BotContext): Promise<Reply> {
	const value = args.join(' ');
	const label = `#${product.id} ${product.name}`;
	if (!value) return text(`Faltou o preço. Exemplo: /alvo ${product.id} 189,90 (ou /alvo ${product.id} off, para tirar).`);
	if (REMOVE_TARGET.test(value)) {
		await setTargetPrice(db, product.id, null);
		return text(`Preço-alvo de ${label} removido.`);
	}
	const cents = parsePrice(value);
	if (cents === null || cents === 0) return text(`Preço inválido: ${value}. Exemplos: 189,90, 189 ou R$ 1.189,90.`);
	await setTargetPrice(db, product.id, cents);
	return text(`Preço-alvo de ${label}: ${formatBrl(cents)}. Vale a partir da próxima checagem.`);
}

/** Como o parseBrl, mas aceita "189.90": no celular é fácil digitar ponto no lugar da vírgula. */
function parsePrice(value: string): number | null {
	const normalized = value.replace(/^(R\$\s*)?(\d+)\.(\d{2})$/, '$1$2,$3');
	try {
		return parseBrl(normalized);
	} catch {
		return null;
	}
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
	const answer = (message: string) => bot.answerCallback(update.callbackId, message.slice(0, CALLBACK_TEXT_MAX_LENGTH));
	const action = parseCallbackData(update.data);
	console.log({ message: 'botão', action: action?.action ?? 'desconhecido' });
	if (!action) return answer('Esse botão não faz nada.');

	if (action.action === 'cancel') {
		await editButtons(bot, update.messageId, []);
		return answer('Cancelado.');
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
			await editButtons(bot, update.messageId, []);
			await answer('Removido.');
			await bot.send(text(`Removido: #${product.id} ${product.name}.`));
			return;
	}
}

/** Troca o botão tocado por outro e mantém os demais (o "Abrir na loja", por exemplo). */
function swapButton(buttons: InlineButton[][], data: string, replacement: InlineButton): InlineButton[][] {
	return buttons.map((row) => row.map((b) => ('callbackData' in b && b.callbackData === data ? replacement : b)));
}

/**
 * Trocar os botões é só acabamento: se falhar (mensagem antiga demais, ou já
 * com esses botões), a ação já foi feita e o aviso do clique sai do mesmo jeito.
 */
async function editButtons(bot: TelegramBot, messageId: number, buttons: InlineButton[][]): Promise<void> {
	try {
		await bot.editButtons(messageId, buttons);
	} catch (e) {
		console.warn({ message: 'não deu para trocar os botões', messageId, error: errorMessage(e) });
	}
}

function errorMessage(e: unknown): string {
	return e instanceof Error ? e.message : String(e);
}
