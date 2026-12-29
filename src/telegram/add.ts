/**
 * O /add: link da peça, prévia com os tamanhos, preço-alvo e cadastro. Entre
 * um passo e outro, o bot guarda a conversa em `pending_actions`, e um comando
 * qualquer (ou o /cancelar) encerra o cadastro sem gravar nada.
 */
import { sendStoreReopenedAlert } from '../alerts/send';
import { showsStoreOpen } from '../check/classify';
import { planFirstCheck } from '../check/first-check';
import type { Preview } from '../check/preview';
import { findSize, toSourceState } from '../check/source-state';
import { PENDING_ACTION_TTL_MS } from '../config';
import { type AddDraft, type PendingAction, clearPendingAction, getPendingAction, setPendingAction } from '../db/pending';
import { createTrackedProduct, getProduct } from '../db/products';
import { getSourceByUrl, listSourcesWithStore } from '../db/sources';
import { getStoreByDomain, reopenStore } from '../db/stores';
import { normalizeDomain } from '../lib/domain';
import { parsePriceInput } from '../lib/money';
import { joinSizeLabels, sizeLabelText } from '../lib/size-label';
import { formatDateTime } from '../lib/time';
import { cleanProductUrl, findUrlInText } from '../lib/url';
import { findAdapterForUrl, getAdapter } from '../stores/registry';
import type { SizeState } from '../stores/types';
import type { CallbackAction } from './callbacks';
import { type BotContext, type Reply, editButtons, errorMessage, sendAll, toList } from './context';
import type { BotUpdate } from './update';
import { addPreviewMessage, addSizeButtons, addTargetQuestion, addedMessage, previewFailureMessage, text } from './views';

type AddPending = Exclude<PendingAction, { kind: 'target_price' }>;
type DraftPending = Extract<PendingAction, { draft: AddDraft }>;

/** Respostas que seguem sem preço-alvo. */
const SKIP_TARGET = /^(pular|off|nenhum|sem alvo)$/i;

/** O /add sem o link (o menu do Telegram manda o comando sozinho): pergunta e espera a próxima mensagem. */
export async function askForUrl({ db, chatId, now }: BotContext): Promise<Reply> {
	await setPendingAction(db, chatId, { kind: 'add_url' }, now + PENDING_ACTION_TTL_MS, now);
	return text('Mande o link da peça. Para desistir, /cancelar.');
}

/**
 * Do link à prévia. Antes de gravar qualquer coisa, a página é lida pelo
 * Durable Object com o módulo da loja; se não der para ler a peça, nada entra
 * no banco.
 */
export async function startAdd(message: string, ctx: BotContext): Promise<Reply> {
	const { db, chatId, now } = ctx;
	const found = findUrlInText(message);
	const url = found && cleanProductUrl(found);
	if (!url) {
		await setPendingAction(db, chatId, { kind: 'add_url' }, now + PENDING_ACTION_TTL_MS, now);
		return text('Não achei um link nessa mensagem. Mande o link da peça, ou /cancelar para desistir.');
	}
	// Daqui em diante, a conversa só continua se a prévia der certo.
	await clearPendingAction(db, chatId, now);
	return addFromUrl(url, ctx);
}

/** Com `followed`, a URL é a de chegada de um link que levou a outro domínio. */
async function addFromUrl(url: string, ctx: BotContext, followed = false): Promise<Reply> {
	const { db, chatId, now } = ctx;
	const existing = await alreadyRegistered(db, url);
	if (existing) return existing;
	const domain = normalizeDomain(url);
	const store = await getStoreByDomain(db, domain);
	if (store && store.blockedUntil !== null && store.blockedUntil > now) {
		// Visitar antes do fim da espera só insiste no bloqueio.
		return text(`A loja ${store.name} está bloqueando o robô até ${formatDateTime(store.blockedUntil)}. Tente de novo depois disso.`);
	}

	// Loja já cadastrada usa o módulo gravado nela; domínio desconhecido deixa a página dizer a plataforma.
	const adapterId = store?.adapterId ?? findAdapterForUrl(url)?.id;
	let preview: Preview;
	try {
		preview = await ctx.checker.preview(url, adapterId);
	} catch (e) {
		return text(`Não consegui abrir a página (${errorMessage(e)}). Nada foi cadastrado.`);
	}
	if (preview.outcome === 'redirected') {
		// Link encurtado: a loja é a de chegada, que pode já estar cadastrada, fechada ou em espera. Recomeça com ela (v2.20).
		if (!followed) return addFromUrl(preview.url, ctx, true);
		return text(
			'Esse link leva a outro site a cada visita. Abra a peça no navegador e mande o endereço que aparecer lá. Nada foi cadastrado.',
		);
	}
	if (preview.outcome === 'unsupported') {
		return text(`A loja ${domain} ainda não é suportada: a página não é de nenhuma plataforma que o bot conhece. Nada foi cadastrado.`);
	}
	if (store?.status === 'closed') {
		// A home de uma loja fechada sem peça ativa não é checada, então a reabertura pode aparecer primeiro aqui (v2.19).
		if (showsStoreOpen(preview.outcome)) {
			if (await reopenStore(db, store.id, null, now)) {
				await sendStoreReopenedAlert(db, store, store.statusSince, ctx.bot.send, now);
			}
		} else if (preview.outcome === 'store_closed') {
			return text(`A loja ${store.name} está fechada desde ${formatDateTime(store.statusSince)}. Tente de novo quando ela reabrir.`);
		}
	}
	if (preview.outcome !== 'ok') return previewFailureMessage(preview);

	const draft: AddDraft = {
		token: newToken(),
		url,
		domain,
		adapterId: preview.adapterId,
		storeName: store?.name ?? preview.siteName ?? domain,
		snapshot: preview.snapshot,
		checkedAt: now,
	};
	await setPendingAction(db, chatId, { kind: 'add_size', draft, selected: [] }, now + PENDING_ACTION_TTL_MS, now);
	return addPreviewMessage(draft, productName(draft.snapshot.title));
}

/** Texto enquanto o /add espera uma resposta: o link, o tamanho escrito ou o preço-alvo. */
export async function handleAddText(message: string, pending: AddPending, ctx: BotContext): Promise<Reply> {
	switch (pending.kind) {
		case 'add_url':
			return startAdd(message, ctx);
		case 'add_size': {
			const labels = sizesInText(pending.draft.snapshot.sizes, message);
			if (!labels) {
				return text('Marque os tamanhos na mensagem com a foto, ou mande escritos, como GG ou GG, XG. Para desistir, /cancelar.');
			}
			return chooseSizes(pending.draft, labels, ctx);
		}
		case 'add_target': {
			const value = message.trim();
			if (SKIP_TARGET.test(value)) return finishAdd(pending.draft, pending.sizeLabel, null, ctx);
			const cents = parsePriceInput(value);
			if (cents === null || cents === 0) {
				const shown = value ? `Preço inválido: ${value}.` : 'Mande o preço-alvo em texto.';
				return text(`${shown} Mande o valor, como 189,90, ou pular para seguir sem alvo. Para desistir, /cancelar.`);
			}
			return finishAdd(pending.draft, pending.sizeLabel, cents, ctx);
		}
	}
}

/**
 * Toque num botão do /add. Só valem os botões do cadastro em andamento (a
 * marca no `callback_data`) e do passo atual; o resto perde os botões.
 */
export async function handleAddCallback(
	update: Extract<BotUpdate, { kind: 'callback' }>,
	action: Extract<CallbackAction, { action: 'add' }>,
	ctx: BotContext,
	answer: (message?: string) => Promise<void>,
): Promise<void> {
	const { db, bot, chatId, now } = ctx;
	const pending = await getPendingAction(db, chatId, now);
	const current = pending && 'draft' in pending && pending.draft.token === action.token ? pending : null;
	if (!current) {
		await editButtons(bot, update.messageId, []);
		return answer('Esse cadastro já terminou. Para outra peça, /add.');
	}

	if (current.kind === 'add_size' && typeof action.choice === 'number') {
		return toggleSize(current, action.choice, update.messageId, ctx, answer);
	}
	if (current.kind === 'add_size' && action.choice === 'done' && current.selected.length === 0) {
		return answer('Marque pelo menos um tamanho.');
	}

	const step = nextStep(current, action.choice, ctx);
	if (!step) {
		// Botão de um passo que já passou: o tamanho escrito no lugar do toque, por exemplo.
		await editButtons(bot, update.messageId, []);
		return answer('Esse passo já foi respondido.');
	}
	// Sem os botões, um segundo toque não repete o passo.
	await editButtons(bot, update.messageId, []);
	await answer(step.notice);
	await sendAll(bot, toList(await step.run()));
}

type Step = { notice?: string; run: () => Promise<Reply> };

/** O que o toque faz no passo atual; null se o botão é de um passo que já passou. */
function nextStep(current: DraftPending, choice: number | 'done' | 'skip' | 'cancel', ctx: BotContext): Step | null {
	const { draft } = current;
	if (choice === 'cancel') {
		return {
			run: async () => {
				await clearPendingAction(ctx.db, ctx.chatId, ctx.now);
				return text('Cadastro cancelado. Nada foi gravado.');
			},
		};
	}
	if (choice === 'skip') {
		return current.kind === 'add_target' ? { run: () => finishAdd(draft, current.sizeLabel, null, ctx) } : null;
	}
	if (choice !== 'done' || current.kind !== 'add_size') return null;
	const labels = current.selected.map((i) => draft.snapshot.sizes[i]?.label).filter((l): l is string => l !== undefined);
	return labels.length > 0 ? { run: () => chooseSizes(draft, labels, ctx) } : null;
}

/** Marca ou desmarca o tamanho e troca só os botões da prévia; o cadastro segue no Continuar. */
async function toggleSize(
	current: Extract<DraftPending, { kind: 'add_size' }>,
	index: number,
	messageId: number,
	{ db, bot, chatId, now }: BotContext,
	answer: (message?: string) => Promise<void>,
): Promise<void> {
	const size = current.draft.snapshot.sizes[index];
	if (!size) return answer();
	const marked = !current.selected.includes(index);
	const selected = marked ? [...current.selected, index].sort((a, b) => a - b) : current.selected.filter((i) => i !== index);
	await setPendingAction(db, chatId, { kind: 'add_size', draft: current.draft, selected }, now + PENDING_ACTION_TTL_MS, now);
	await editButtons(bot, messageId, addSizeButtons(current.draft, selected));
	return answer(`${size.label} ${marked ? 'marcado' : 'desmarcado'}`);
}

/**
 * Tamanhos escritos na mensagem: o texto inteiro como um rótulo (para "38,5"),
 * senão separados por vírgula, ponto e vírgula, espaço ou "e". Null se algum não existir.
 */
function sizesInText(sizes: SizeState[], message: string): string[] | null {
	const whole = findSize(sizes, message);
	if (whole) return [whole.label];
	const parts = message.split(/\s+(?:e\s+)?|[,;]+/i).filter((p) => p !== '');
	const found = parts.map((p) => findSize(sizes, p));
	if (found.length === 0 || found.some((s) => s === undefined)) return null;
	// Na ordem da página e sem repetir.
	return sizes.filter((s) => found.includes(s)).map((s) => s.label);
}

async function chooseSizes(draft: AddDraft, labels: string[], { db, chatId, now }: BotContext): Promise<Reply> {
	const sizeLabel = joinSizeLabels(labels);
	await setPendingAction(db, chatId, { kind: 'add_target', draft, sizeLabel }, now + PENDING_ACTION_TTL_MS, now);
	return addTargetQuestion(draft.token, sizeLabel, toSourceState(draft.snapshot, sizeLabel));
}

/** Grava tudo de uma vez, com a prévia como a primeira checagem da fonte. */
async function finishAdd(draft: AddDraft, sizeLabel: string, targetPriceCents: number | null, ctx: BotContext): Promise<Reply> {
	const { db, chatId, now } = ctx;
	await clearPendingAction(db, chatId, now);
	const existing = await alreadyRegistered(db, draft.url);
	if (existing) return existing;

	const adapter = getAdapter(draft.adapterId);
	const first = planFirstCheck({
		snapshot: draft.snapshot,
		sizeLabel,
		targetPriceCents,
		checkedAt: draft.checkedAt,
		random: ctx.random ?? Math.random,
		soldOutIntervalMs: adapter?.soldOutIntervalMs,
		checkIntervalMs: adapter?.checkIntervalMs,
	});
	const productId = await createTrackedProduct(
		db,
		{
			name: productName(draft.snapshot.title),
			sizeLabel,
			targetPriceCents,
			url: draft.url,
			store: { domain: draft.domain, adapterId: draft.adapterId, name: draft.storeName },
			check: {
				checkedAt: draft.checkedAt,
				state: first.state,
				sizes: draft.snapshot.sizes,
				imageUrl: draft.snapshot.imageUrl ?? null,
				nextCheckAt: first.nextCheckAt,
				alerts: first.alerts,
			},
		},
		now,
	);
	console.log({ message: 'produto cadastrado', productId });
	const [product, sources] = await Promise.all([getProduct(db, productId), listSourcesWithStore(db, productId)]);
	if (!product) throw new Error(`produto ${productId} sumiu logo depois do cadastro`);
	return addedMessage({ product, sources }, now, first.onTarget);
}

async function alreadyRegistered(db: D1Database, url: string): Promise<Reply | null> {
	const source = await getSourceByUrl(db, url);
	if (!source) return null;
	const product = await getProduct(db, source.productId);
	const label = product ? `#${product.id} ${product.name}` : `#${source.productId}`;
	return text(
		`Essa peça já está cadastrada: ${label}, ${sizeLabelText(source.sizeLabel)}. O /status ${source.productId} mostra os detalhes.`,
	);
}

/** Lojas costumam escrever o nome em maiúsculas; no bot, ele fica só com a primeira letra maiúscula. */
export function productName(title: string): string {
	const name = title.replace(/\s+/g, ' ').trim();
	if (name !== name.toLocaleUpperCase('pt-BR')) return name;
	const lower = name.toLocaleLowerCase('pt-BR');
	return lower.charAt(0).toLocaleUpperCase('pt-BR') + lower.slice(1);
}

/** Marca curta do cadastro, para o `callback_data`. */
function newToken(): string {
	return [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
