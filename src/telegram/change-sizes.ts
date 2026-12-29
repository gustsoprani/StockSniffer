/**
 * Troca dos tamanhos vigiados de uma peça já cadastrada: o /tamanhos e o botão
 * do aviso de peça repetida. Mantém o histórico, o preço-alvo e o número da
 * peça. Os tamanhos vêm da última leitura guardada, então a loja não recebe
 * visita.
 */
import { findSize } from '../check/source-state';
import { PENDING_ACTION_TTL_MS } from '../config';
import { type PendingAction, type SizeOption, clearPendingAction, getPendingAction, setPendingAction } from '../db/pending';
import { getProduct } from '../db/products';
import { getLatestSnapshot } from '../db/snapshots';
import { type SourceWithStore, changeSourceSize, getSource, listSourcesWithStore } from '../db/sources';
import type { Product } from '../db/types';
import { joinSizeLabels, sameSizeLabel, splitSizeLabel } from '../lib/size-label';
import type { CallbackAction } from './callbacks';
import type { TelegramMessage } from './client';
import { type BotContext, editButtons, editTextOrSend } from './context';
import { newToken, sizesInText, toggleIndex } from './size-input';
import type { BotUpdate } from './update';
import { text } from './views/common';
import { changeSizesButtons, changeSizesMessage, pickSourceMessage, sizesChangedMessage } from './views/sizes';

type ChangePending = Extract<PendingAction, { kind: 'change_sizes' }>;

/** O /tamanhos com o número da peça. Com uma loja só, vai direto para os tamanhos. */
export async function askSizes(product: Product, ctx: BotContext): Promise<TelegramMessage> {
	const sources = await listSourcesWithStore(ctx.db, product.id);
	if (sources.length === 0) return text(`#${product.id} ${product.name} não tem nenhum link cadastrado.`);
	return sources.length === 1 ? startChange(product, sources[0], ctx) : pickSourceMessage(product, sources);
}

/** O toque num "Trocar tamanhos", que já diz de qual fonte é. */
export async function askSourceSizes(sourceId: number, ctx: BotContext): Promise<TelegramMessage> {
	const source = await getSource(ctx.db, sourceId);
	const product = source && (await getProduct(ctx.db, source.productId));
	const withStore = product && (await listSourcesWithStore(ctx.db, product.id)).find((s) => s.id === sourceId);
	return withStore ? startChange(product, withStore, ctx) : text('Esse produto não existe mais.');
}

async function startChange(product: Product, source: SourceWithStore, { db, chatId, now }: BotContext): Promise<TelegramMessage> {
	const latest = await getLatestSnapshot(db, source.id);
	if (!latest) {
		return text(
			`Ainda não li os tamanhos de #${product.id} ${product.name}. Tente de novo depois da primeira checagem (/checar ${product.id}).`,
		);
	}
	const watched = splitSizeLabel(source.sizeLabel);
	const missing = watched.filter((label) => findSize(latest.sizes, label) === undefined);
	// O tamanho vigiado que não está na página entra na lista, já marcado, para não sair da fonte sem ninguém pedir.
	const sizes: SizeOption[] = [...latest.sizes, ...missing.map((label) => ({ label, available: false, missing: true }))];
	if (sizes.length === 1) return text(`#${product.id} ${product.name} só tem um tamanho na página, e ele já está sendo vigiado.`);
	const selected = sizes.flatMap(({ label }, i) => (watched.some((w) => sameSizeLabel(w, label)) ? [i] : []));
	const pending: ChangePending = { kind: 'change_sizes', token: newToken(), sourceId: source.id, sizes, selected };
	await setPendingAction(db, chatId, pending, now + PENDING_ACTION_TTL_MS, now);
	return changeSizesMessage(product, source, pending, latest.checkedAt);
}

/** Toque num botão da troca. Como no /add, só valem os da conversa em andamento. */
export async function handleChangeSizesCallback(
	update: Extract<BotUpdate, { kind: 'callback' }>,
	action: Extract<CallbackAction, { action: 'change' }>,
	ctx: BotContext,
	answer: (message?: string) => Promise<void>,
): Promise<void> {
	const { db, bot, chatId, now } = ctx;
	const pending = await getPendingAction(db, chatId, now);
	if (pending?.kind !== 'change_sizes' || pending.token !== action.token) {
		await editButtons(bot, update.messageId, []);
		return answer('Essa troca já terminou. Para começar outra, /tamanhos.');
	}

	if (typeof action.choice === 'number') {
		const size = pending.sizes[action.choice];
		if (!size) return answer();
		const selected = toggleIndex(pending.selected, action.choice);
		await setPendingAction(db, chatId, { ...pending, selected }, now + PENDING_ACTION_TTL_MS, now);
		await editButtons(bot, update.messageId, changeSizesButtons({ ...pending, selected }));
		return answer(`${size.label} ${selected.includes(action.choice) ? 'marcado' : 'desmarcado'}`);
	}

	if (action.choice === 'cancel') {
		await clearPendingAction(db, chatId, now);
		await editTextOrSend(bot, update.messageId, text('Troca cancelada. Os tamanhos continuam os mesmos.'));
		return answer();
	}
	if (pending.selected.length === 0) return answer('Marque pelo menos um tamanho.');
	// Responde ao toque antes: se a peça estiver sendo visitada, a troca espera a visita acabar.
	await answer();
	const labels = pending.sizes.filter((_, i) => pending.selected.includes(i)).map((s) => s.label);
	await editTextOrSend(bot, update.messageId, await saveSizes(pending, labels, ctx));
}

/** Os tamanhos escritos no lugar dos toques: a lista escrita é a que passa a valer. */
export async function handleChangeSizesText(message: string, pending: ChangePending, ctx: BotContext): Promise<TelegramMessage> {
	const labels = sizesInText(pending.sizes, message);
	if (!labels) return text('Marque os tamanhos na mensagem com os botões, ou mande escritos, como GG ou GG, XG. Para desistir, /cancelar.');
	return saveSizes(pending, labels, ctx);
}

async function saveSizes(pending: ChangePending, labels: string[], { db, checker, chatId, now }: BotContext): Promise<TelegramMessage> {
	await clearPendingAction(db, chatId, now);
	// A visita em andamento começou com os tamanhos antigos e gravaria o estado deles por cima da troca.
	await checker.visitSettled(pending.sourceId);
	const source = await getSource(db, pending.sourceId);
	const product = source && (await getProduct(db, source.productId));
	if (!product) return text('Esse produto não existe mais.');
	const watched = splitSizeLabel(source.sizeLabel);
	const same = labels.length === watched.length && labels.every((label) => watched.some((w) => sameSizeLabel(w, label)));
	if (same) return text('Nada mudou: esses tamanhos já estavam sendo vigiados.');
	const sizeLabel = joinSizeLabels(labels);
	await changeSourceSize(db, source, sizeLabel, now);
	console.log({ message: 'tamanho trocado', sourceId: source.id });
	return sizesChangedMessage(product, sizeLabel);
}
