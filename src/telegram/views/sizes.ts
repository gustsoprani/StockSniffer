/** A troca de tamanhos (/tamanhos), e o botão de tamanho que o /add também usa. Funções puras. */
import { escapeHtml } from '../../alerts/messages';
import type { PendingAction, SizeOption } from '../../db/pending';
import type { SourceWithStore } from '../../db/sources';
import type { Product } from '../../db/types';
import { sizeLabelText, splitSizeLabel } from '../../lib/size-label';
import { formatDateTime } from '../../lib/time';
import { changeCancelButton, changeDoneButton, changeSizeButton, changeSizesButton } from '../callbacks';
import type { InlineButton, TelegramMessage } from '../client';
import { productTitle, rows, text } from './common';

type SizeChange = Pick<Extract<PendingAction, { kind: 'change_sizes' }>, 'token' | 'sizes' | 'selected'>;

/** A troca de tamanhos: os vigiados hoje e um botão por tamanho da última leitura, com os de hoje já marcados. */
export function changeSizesMessage(product: Product, source: SourceWithStore, change: SizeChange, readAt: number): TelegramMessage {
	const html = [
		productTitle(product),
		`${escapeHtml(source.store.name)} · hoje: ${escapeHtml(sizeLabelText(source.sizeLabel))}`,
		'',
		`Marque os tamanhos que quer vigiar e toque em Salvar. O estoque é o da leitura de ${formatDateTime(readAt)}.`,
	].join('\n');
	return { html, buttons: changeSizesButtons(change) };
}

export function changeSizesButtons({ token, sizes, selected }: SizeChange): InlineButton[][] {
	const buttons = sizes.map((size, i) => changeSizeButton(token, i, `${selected.includes(i) ? '✓ ' : ''}${sizeButtonText(size)}`));
	return [...rows(buttons, SIZE_BUTTONS_PER_ROW), [changeDoneButton(token), changeCancelButton(token)]];
}

/** Peça com mais de uma loja: os tamanhos são de cada link. */
export function pickSourceMessage(product: Product, sources: readonly SourceWithStore[]): TelegramMessage {
	return {
		html: `${productTitle(product)}\nTrocar os tamanhos em qual loja?`,
		buttons: sources.map((s) => [changeSizesButton(s.id, `${s.store.name}: ${sizeLabelText(s.sizeLabel)}`)]),
	};
}

export function sizesChangedMessage(product: Product, sizeLabel: string): TelegramMessage {
	const article = splitSizeLabel(sizeLabel).length === 1 ? 'o' : 'os';
	const next = product.active ? 'A próxima checagem já usa a escolha nova.' : `A peça está pausada; para voltar, /retomar ${product.id}.`;
	return text(`Pronto: agora o robô vigia ${article} ${sizeLabelText(sizeLabel)} de #${product.id} ${product.name}. ${next}`);
}

/** Os rótulos de tamanho são curtos, então cabem dois botões por linha mesmo com o "esgotado". */
export const SIZE_BUTTONS_PER_ROW = 2;

export function sizeButtonText(size: SizeOption): string {
	if (size.missing) return `${size.label} · fora da página`;
	if (!size.available) return `${size.label} · esgotado`;
	return size.stock === undefined ? size.label : `${size.label} · ${size.stock} un.`;
}
