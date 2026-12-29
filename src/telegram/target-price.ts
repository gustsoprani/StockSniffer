/** O preço-alvo de um produto: o /alvo, o botão do cartão e a resposta escrita à pergunta dos dois. */
import { PENDING_ACTION_TTL_MS } from '../config';
import { type PendingAction, clearPendingAction, setPendingAction } from '../db/pending';
import { getProduct, setTargetPrice } from '../db/products';
import type { Product } from '../db/types';
import { formatBrl, parsePriceInput } from '../lib/money';
import type { TelegramMessage } from './client';
import type { BotContext } from './context';
import { text } from './views/common';

const REMOVE_TARGET = /^(off|nenhum|tirar|remover)$/i;

/** Uma mensagem que espera o valor: o campo de resposta já vem aberto. */
function question(plain: string): TelegramMessage {
	return { ...text(plain), replyPlaceholder: '189,90, ou off para tirar' };
}

/** Pergunta o valor e espera a próxima mensagem. */
export async function askTarget(product: Product, { db, chatId, now }: BotContext): Promise<TelegramMessage> {
	await setPendingAction(db, chatId, { kind: 'target_price', productId: product.id }, now + PENDING_ACTION_TTL_MS, now);
	const current = product.targetPriceCents === null ? 'hoje sem alvo' : `hoje ${formatBrl(product.targetPriceCents)}`;
	return question(`Qual o preço-alvo de #${product.id} ${product.name} (${current})? Mande o valor, como 189,90, ou off para tirar.`);
}

export async function applyTarget(db: D1Database, product: Product, value: string): Promise<{ ok: boolean; reply: TelegramMessage }> {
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

/** A resposta à pergunta. Valor que não é preço mantém a pergunta, para tentar de novo. */
export async function handleTargetText(
	message: string,
	pending: Extract<PendingAction, { kind: 'target_price' }>,
	{ db, chatId, now }: BotContext,
): Promise<TelegramMessage> {
	const product = await getProduct(db, pending.productId);
	if (!product) {
		await clearPendingAction(db, chatId, now);
		return text('Esse produto não existe mais.');
	}
	const value = message.trim();
	if (!value) return question('Mande o preço-alvo em texto, como 189,90, ou /cancelar para desistir.');
	const { ok, reply } = await applyTarget(db, product, value);
	if (!ok) return question(`Preço inválido: ${value}. Mande de novo, como 189,90, ou /cancelar para desistir.`);
	await clearPendingAction(db, chatId, now);
	return reply;
}
