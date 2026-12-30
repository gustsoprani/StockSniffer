/** As telas do /add: prévia, preço-alvo, fim do cadastro e recusas. Funções puras. */
import { escapeHtml } from '../../alerts/messages';
import type { ClassifiedFailure } from '../../check/classify';
import type { AddDraft } from '../../db/pending';
import type { SourceWithStore } from '../../db/sources';
import type { Product, Source, SourceState } from '../../db/types';
import { formatBrl } from '../../lib/money';
import { isOneSizeLabel, sizeLabelText, splitSizeLabel } from '../../lib/size-label';
import { formatDateTime } from '../../lib/time';
import { addCancelButton, addDoneButton, addSizeButton, addSkipButton, changeSizesButton, dismissButton } from '../callbacks';
import type { InlineButton, TelegramMessage } from '../client';
import {
	type ProductView,
	activeBlock,
	capitalize,
	isScheduled,
	mySizesText,
	nextVisitAt,
	pricesText,
	productButtons,
	productLine,
	productTitle,
	rows,
	sizeText,
	text,
	when,
} from './common';
import { SIZE_BUTTONS_PER_ROW, sizeButtonText } from './sizes';

/** Prévia do /add: foto, nome, preços e um botão por tamanho, que marca e desmarca. */
export function addPreviewMessage(draft: AddDraft, productName: string): TelegramMessage {
	const html = `${addPreviewHeader(draft, productName)}\n\nMarque o seu tamanho (pode ser mais de um) e toque em Continuar.`;
	return withDraftPhoto(draft, { html, buttons: addSizeButtons(draft, []) });
}

/** Prévia da peça de tamanho único, que já traz a pergunta do preço-alvo. */
export function addOneSizeMessage(draft: AddDraft, productName: string, state: SourceState): TelegramMessage {
	const question = addTargetQuestion(draft.token, draft.snapshot.sizes[0].label, state);
	return withDraftPhoto(draft, { ...question, html: `${addPreviewHeader(draft, productName)}\n\n${question.html}` });
}

function withDraftPhoto({ snapshot }: AddDraft, message: TelegramMessage): TelegramMessage {
	return snapshot.imageUrl ? { ...message, photoUrl: snapshot.imageUrl } : message;
}

/** Nome da peça, loja, preços e, se for o caso, o aviso da moeda. */
function addPreviewHeader(draft: AddDraft, productName: string): string {
	const { snapshot } = draft;
	const prices = [pricesText({ priceCents: snapshot.priceCents, pixPriceCents: snapshot.pixPriceCents ?? null })];
	// Preço por tamanho: o do produto é o mais barato, e o do tamanho escolhido aparece na pergunta do alvo.
	if (snapshot.sizes.some((s) => s.priceCents !== undefined)) prices[0] = `a partir de ${prices[0]}`;
	if (snapshot.listPriceCents !== undefined) prices.push(`De ${formatBrl(snapshot.listPriceCents)}`);
	const lines = [`<b>${escapeHtml(productName)}</b>`, `${escapeHtml(draft.storeName)} · ${prices.join(' · ')}`];
	if (draft.currencyUnverified) lines.push('Não consegui conferir se esse preço está em reais. Confira na loja.');
	return lines.join('\n');
}

/** Botões da prévia, com ✓ nos tamanhos marcados. */
export function addSizeButtons({ snapshot, token }: AddDraft, selected: readonly number[]): InlineButton[][] {
	const sizeButtons = snapshot.sizes.map((size, i) =>
		addSizeButton(token, i, `${selected.includes(i) ? '✓ ' : ''}${sizeButtonText(size)}`),
	);
	return [...rows(sizeButtons, SIZE_BUTTONS_PER_ROW), [addDoneButton(token), addCancelButton(token)]];
}

export function addTargetQuestion(token: string, sizeLabel: string, state: SourceState): TelegramMessage {
	return {
		html: [
			`${escapeHtml(capitalize(sizeLabelText(sizeLabel)))}: ${sizesText(sizeLabel, state)} · ${pricesText(state)}.`,
			'Qual o preço-alvo? O bot avisa quando o preço (no Pix, se a loja tiver) chegar nele. Mande o valor, como 189,90, ou toque em Pular.',
		].join('\n'),
		buttons: [[addSkipButton(token), addCancelButton(token)]],
	};
}

/** Situação dos tamanhos escolhidos; com mais de um, cada um com a sua. */
function sizesText(sizeLabel: string, state: SourceState): string {
	if (splitSizeLabel(sizeLabel).length === 1) return sizeText(state.available, state.stock);
	return escapeHtml(mySizesText(state.available, state.stock, state.sizes));
}

/** Fim do /add: o cartão do produto, sem a foto, que já veio na prévia. */
export function addedMessage(view: ProductView, now: number, onTarget: boolean): TelegramMessage {
	const lines = ['Cadastrado.', productBlock(view, now)];
	if (onTarget) lines.push('O preço já está no alvo.');
	return { html: lines.join('\n'), buttons: productButtons(view) };
}

/** A leitura que acabou de cadastrar a peça e, se a loja estiver fechada ou em espera, por que a próxima demora. */
function sourceSummary(s: SourceWithStore, now: number): string {
	if (s.store.status === 'closed') return `loja fechada desde ${formatDateTime(s.store.statusSince)}`;
	const blockedUntil = activeBlock(s.store, now);
	return [
		escapeHtml(mySizesText(s.available ?? false, s.stock, s.mySizes)),
		...(s.priceCents === null ? [] : [pricesText({ priceCents: s.priceCents, pixPriceCents: s.pixPriceCents })]),
		...(blockedUntil === null ? [] : [`loja bloqueando o robô até ${formatDateTime(blockedUntil)}`]),
	].join(' · ');
}

function productBlock(view: ProductView, now: number): string {
	const sourceLines = view.sources.map((s) => `${escapeHtml(s.store.name)}: ${sourceSummary(s, now)}`);
	const next = nextCheckAt(view);
	return [
		productTitle(view.product),
		productLine(view.product),
		...sourceLines,
		...(next !== null ? [`Próxima checagem: ${when(next, now)}`] : []),
	].join('\n');
}

function nextCheckAt(view: ProductView): number | null {
	const times = view.sources.filter((s) => isScheduled(view.product, s)).map(nextVisitAt);
	return times.length > 0 ? Math.min(...times) : null;
}

/** O link é de uma peça que já está no banco. Peça de tamanho único não tem o que trocar. */
export function alreadyRegisteredMessage(product: Product, source: Source): TelegramMessage {
	const message = text(
		`Essa peça já está cadastrada: #${product.id} ${product.name}, ${sizeLabelText(source.sizeLabel)}. O /status ${product.id} mostra os detalhes.`,
	);
	return isOneSizeLabel(source.sizeLabel) ? message : { ...message, buttons: [[changeSizesButton(source.id), dismissButton()]] };
}

const PREVIEW_FAILURES: Record<ClassifiedFailure['outcome'], string> = {
	network_error: 'Não consegui abrir a página',
	blocked: 'A loja bloqueou o robô',
	product_removed: 'A página não existe. Confira o link',
	unknown_page: 'Essa página não parece ser de um produto',
	store_closed: 'A loja parece fechada',
	module_broken: 'Não consegui ler os dados da peça',
};

export function previewFailureMessage(failure: ClassifiedFailure): TelegramMessage {
	return text(`${PREVIEW_FAILURES[failure.outcome]} (${failure.error.message}). Nada foi cadastrado.`);
}
